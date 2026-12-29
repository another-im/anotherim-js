package im.another.messenger

import android.graphics.Canvas
import android.graphics.ColorFilter
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.drawable.Drawable
import android.Manifest
import android.app.KeyguardManager
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.provider.Settings
import android.util.Log
import android.view.InputDevice
import android.view.KeyCharacterMap
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.MimeTypeMap
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import org.json.JSONObject
import java.io.File
import java.lang.ref.WeakReference
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.graphics.ColorUtils
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  private var webView: WebView? = null
  private val bars = BarsDrawable()
  /** A notice tapped before the page was up: handed over when it asks (takeActivation); the process's, so a window recreated meanwhile (a renderer gone) still has it. */
  private val pendingActivation get() = activation
  /** An xmpp: or a Telegram link the activity was opened with, until the page takes it (takeDeepLink). */
  private val pendingDeepLink = AtomicReference<String?>(null)
  /** The OAuth sign-in's way back from the browser (OAUTH_REDIRECT?…), until the page takes it (takeOAuthRedirect). */
  private val pendingOAuth = AtomicReference<String?>(null)
  /** What another app shared with us, copied in and waiting for the page (ShareInbox; the process's, for every window). */
  private val shares by lazy { ShareInbox.of(cacheDir) }
  /** Pictures of a tray out in the phone's editor (PictureEdits; the process's too). */
  private val edits by lazy { PictureEdits.of(cacheDir, shares) }
  private val askNotifications = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
    page("window.__anotherNotificationPermission && window.__anotherNotificationPermission(" + (if (granted) "true" else "false") + ")")
  }
  /** The native call surface (docs/android-calls.md): the coordinator, the notifications, the call's audio. */
  private val calls by lazy { CallsShell.get(this) }
  /** The files Save and Share are handing out (FileHandout), staged under the cache. */
  private val handout by lazy { FileHandout(cacheDir) }
  /** The presence prompt's texts, from the page (deviceUnlockPrompt); the defaults serve an old page. */
  @Volatile private var promptTitle = "another.im"
  @Volatile private var promptSubtitle = ""
  /** The fingerprint prompt's button that leaves for the app's PIN, from the page (pinWords). */
  @Volatile private var pinNegative = "PIN"
  /** Fingerprint prompts (`pin open-bio`, `check-bio`) asked for and not yet answered. */
  private val bioQueued = java.util.concurrent.atomic.AtomicInteger(0)
  /**
   * A call answered on the native surface before the page was up: the sid to show when it asks (takeCallOpen).
   * These hand-overs are set on the UI thread and taken on the WebView's bridge thread: atomic.
   */
  private val pendingCallOpen = AtomicReference<CallOpen?>(null)
  /** What to do once the microphone (and camera) permission dialog has been answered. */
  private var afterCallPermissions: ((Boolean) -> Unit)? = null
  private val askCallPermissions = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { granted ->
    val then = afterCallPermissions
    afterCallPermissions = null
    // Empty is a cancellation (a dialog dismissed, or a second request the
    // platform refused while one was up), never a grant: all{} of nothing is true.
    then?.invoke(granted.isNotEmpty() && granted.values.all { it })
  }
  /** What to do once the location permission dialog has been answered. */
  private var afterLocationPermission: ((Boolean) -> Unit)? = null
  private val askLocationPermission = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { granted ->
    val then = afterLocationPermission
    afterLocationPermission = null
    // Approximate is enough for a shared place: either grant goes.
    then?.invoke(granted.values.any { it })
  }
  /** The phone's picture editor (editPicture). Registered last: a restored window finds each by its order. */
  private val pictureEditor = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r -> pictureEdited(r.resultCode == RESULT_OK, r.data) }
  /** Shown over the lock screen only while a call is answered here; back to normal when none is left. */
  private val callsChanged: () -> Unit = {
    val now = calls.coordinator.hasCalls()
    if (!now) overLock(false)
  }

  /** The page's start watched from the shell (BootWatch): its looks, on the main thread. */
  private val bootHandler by lazy { Handler(Looper.getMainLooper()) }
  /** The spinner over a window whose page has drawn nothing yet, and the screen of a page given up on (BootWatch). */
  private val bootCover by lazy { BootCover(this) }
  /** The number of the look under way: an answer or a timeout of an earlier one counts for nothing. */
  private var bootAsk = 0

  /** The re-ask of the store's tier for a call (DeviceLock.REASK_MS): once after the window first went over the keyguard, for the cold start's race, and while the store gives no answer. */
  private val reaskHandler by lazy { Handler(Looper.getMainLooper()) }
  private val reask = Runnable { if (!isDestroyed) overLockForCall() }

  /** Whether the window is shown over the keyguard now ([overLock]). */
  private var overLocked = false

  private fun overLock(show: Boolean) {
    overLocked = show
    if (!show) reaskHandler.removeCallbacks(reask)
    setShowWhenLocked(show)
    setTurnScreenOn(show)
  }

  /**
   * Over the keyguard for a call, and only while the messages' tier is
   * known closed: the window over a
   * locked phone is the page, the whole app, and with the tier open every chat
   * could be opened from it. With the tier closed (status `call`: the
   * phone locked before the call, or the tier closed since) the page is
   * the gate with the call drawn over it, which is all a locked phone
   * shows. With it open the call goes on behind the keyguard, its ongoing
   * notice there, and the window comes back once the phone is unlocked.
   * Never at once and never on no answer (N-1): the store's status is
   * asked off the main thread first, and the window goes over the
   * keyguard only on `call`/`locked`, or where no backend runs yet (an
   * Answer from a cold start: nothing has opened the store, the page is
   * the gate). A backend that gives no status (busy, an error) leaves the
   * window behind the keyguard and is asked again every
   * DeviceLock.REASK_MS while the call is up. Asked again whenever the
   * screen goes off during a call (DeviceLock), the only moment the
   * keyguard can lock. While the window is over the keyguard it is asked
   * again on the store's own word, `storage <Unlocked>`, `<Locked>` or
   * `<MigrationComplete>` forwarded by native_calls.rs ([storageChanged]),
   * once DeviceLock.REASK_MS after the first ask for a cold start's race,
   * and at once after every deviceUnlock answer: the gate may open the
   * store meanwhile -- an unsplit store opens with K1 alone, without a
   * prompt; the window leaves the keyguard as soon as the store says the
   * messages are open. The asking stops when the window leaves the
   * keyguard on a known open tier or the last call ends.
   */
  fun overLockForCall(first: Boolean = false) {
    reaskHandler.removeCallbacks(reask)
    if (!calls.coordinator.hasCalls()) {
      overLock(false)
      return
    }
    DeviceLock.mainTier { tier ->
      runOnUiThread {
        if (isDestroyed) return@runOnUiThread
        val inCall = calls.coordinator.hasCalls()
        val show = DeviceLock.showsOverLock(inCall, tier)
        overLock(show)
        if (show && first) reaskHandler.postDelayed(reask, DeviceLock.REASK_MS)
        else if (inCall && tier == DeviceLock.Tier.UNKNOWN) reaskHandler.postDelayed(reask, DeviceLock.REASK_MS)
      }
    }
  }

  /** The store's own word (NativeCalls, `storage.*`): over the keyguard for a call, the status asked again. */
  fun storageChanged() {
    if (!isDestroyed && overLocked) overLockForCall()
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    // HOME and TMPDIR for the backend, before any native thread (NativeEnv).
    NativeEnv.prepare(this)
    // A WebView too old for the page (WebViewFloor): a screen that says so and where to update
    // it, instead of a blank window. The Tauri side still comes up with
    // super.onCreate, which an Activity must call, and goes with finish().
    val engine = WebViewFloor.current()
    if (engine != null && WebViewFloor.tooOld(engine.second)) {
      Log.w(TAG, "Android System WebView ${engine.second} (${engine.first}) is under ${WebViewFloor.MIN_MAJOR}: the update screen instead")
      super.onCreate(savedInstanceState)
      startActivity(WebViewUpdateActivity.intent(this, engine.first, engine.second))
      finish()
      return
    }
    enableEdgeToEdge()
    // The webrtc media backend, before the backend starts (super.onCreate
    // brings the Rust side up); once per process, a push's headless run
    // may have loaded it already (MediaLibrary).
    MediaLibrary.load(this)
    // The native call surface, before the backend starts: Rust hands its
    // call events to NativeCalls from the first frame on (native_calls.rs),
    // and they go to the coordinator CallsShell holds.
    NativeCalls.attach()
    calls.coordinator.addListener(callsChanged)
    // The backend's own start (the interpreter, its packages, the store
    // opened locked) is what the page's first answer waits for, and on a
    // phone it takes seconds: begun here, on a thread of its own, it runs
    // while Tauri builds the app and the WebView loads the page, and the
    // setup adopts it (headless.rs). After the media library and the call
    // surface, which the backend needs from its start.
    try {
      HeadlessBackend.startEarly(dataDir.absolutePath, cacheDir.absolutePath)
    } catch (e: UnsatisfiedLinkError) {
      Log.w(TAG, "no early backend: ${e.message}")
    }
    // wry reads the extras on its own way up, outside takeIntent's catch: ones
    // that cannot be read here (Android 11 and 12 throw) go first.
    try {
      intent.removeExtra(WRY_ACTIVITY_ID)
      intent.extras?.isEmpty
    } catch (e: RuntimeException) {
      Log.w(TAG, "an intent's extras that could not be read were dropped: $e")
      intent.replaceExtras(null as Bundle?)
    }
    // The Rust side's window outlived the last activity (onDestroy): this one takes it over by its id.
    keptWindow?.let { if (savedInstanceState == null) intent.putExtra(WRY_ACTIVITY_ID, it) }
    keptWindow = null
    super.onCreate(savedInstanceState)
    current = WeakReference(this)
    // When the messages close again (DeviceLock.kt): heard for the life of
    // the process from here on; a fresh window after the task was gone
    // closes them before its page shows anything.
    // A window made again in the same process: protected before the page has read the setting.
    if (AppHosts.secure) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    DeviceLock.watch(this)
    DeviceLock.created(this, restored = savedInstanceState != null)
    // An app's chrome (AppHostActivity) talks to this page through AppHosts.
    AppHosts.toPage = { label, message ->
      page("window.__anotherAppHostMessage && window.__anotherAppHostMessage(" + JSONObject.quote(label) + "," + JSONObject.quote(message) + ")")
    }
    AppHosts.logToPage = { label, level, line ->
      page("window.__anotherAppHostLog && window.__anotherAppHostLog(" + JSONObject.quote(label) + "," + JSONObject.quote(level) + "," + JSONObject.quote(line) + ")")
    }
    AppHosts.closedToPage = { label ->
      page("window.__anotherAppHostClosed && window.__anotherAppHostClosed(" + JSONObject.quote(label) + ")")
    }
    // Killed under the picture editor, the window comes back for its return;
    // a fresh one has no editor to wait for. Before any share is copied in,
    // which removes what it does not know.
    shareWork.execute { if (savedInstanceState != null) edits.restore() else edits.clear() }
    if (savedInstanceState == null) Thread({ SavedFiles.rescueBackups(applicationContext) }, "anotherim-backups").start()
    shareWork.execute { FileHandout.pruneOld(cacheDir) }
    // Once: not again for a window recreated (a renderer gone, a
    // configuration change) or brought back from Recents, which hand the
    // intent that opened it a second time -- an Answer, a link, a chat.
    if (savedInstanceState == null && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0) takeIntent(intent)
    NetworkWatch.start(this)
    // A keyboard that is also a touchpad (the BlackBerry KEY2's) kept from
    // scrolling the chat while the person types (KeyboardTouchpad).
    KeyboardTouchpad.watch(this)

    // Edge to edge is the rule for an app targeting Android 16, so the
    // window runs under the status bar, the navigation bar and the keyboard.
    // The page is not laid out for that, so the content view is padded off all three and
    // the bands left bare are painted here in the colours the page asks for
    // (ShellBridge.setSystemBars; state/theme.ts sends them): the header's
    // surface above, the composer's or the list's below, as a Material app
    // would colour its own bars. The keyboard is an inset like the others,
    // which is what makes the composer rise above it.
    val content = findViewById<View>(android.R.id.content)
    content.background = bars
    ViewCompat.setOnApplyWindowInsetsListener(content) { v, insets ->
      val bounds = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime()
      )
      v.setPadding(bounds.left, bounds.top, bounds.right, bounds.bottom)
      bars.insets = bounds
      bars.invalidateSelf()
      WindowInsetsCompat.CONSUMED
    }

    // Back: the page first (a menu, a sheet, the open chat -- state/shell.ts
    // says what a step back is), the launcher only when the page had
    // nothing to leave. The Tauri activity registers no handler of its own
    // (handleBackNavigation = false), so without this the system would
    // finish the activity: a swipe in a chat would close the app.
    // moveTaskToBack keeps the process, and the backend in it, alive.
    // At the chat list's root the page turns this off (setBackHandled) and the system's own back
    // applies: on Android 12+ a root launcher activity goes to the
    // background, as moveTaskToBack did, and 15/16 animate the predictive
    // back-to-home, which a callback that is always on never let them.
    onBackPressedDispatcher.addCallback(this, backCallback)
    // Something alive over the window's bare colour until the page draws
    // (BootWatch); wry's WebView, when it comes, is shown again under it.
    bootCover.show()
  }

  private val padGuard get() = KeyboardTouchpad.guard

  /**
   * A physical key is typing (KeyboardTouchpad.key); an Alt or Shift
   * pressed alone before it counts as held (StickyMeta), else the key goes
   * on as before.
   */
  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    val virtual = event.deviceId == KeyCharacterMap.VIRTUAL_KEYBOARD || event.device?.isVirtual != false
    if (event.action == KeyEvent.ACTION_DOWN) padGuard.key(event.source, virtual, event.keyCode)
    val physical = !virtual && event.source and InputDevice.SOURCE_KEYBOARD == InputDevice.SOURCE_KEYBOARD
    val meta = StickyMeta.keys.key(event.action, event.keyCode, event.repeatCount, event.metaState, physical) { code, m ->
      event.keyCharacterMap?.get(code, m) ?: 0
    }
    if (meta == event.metaState) return super.dispatchKeyEvent(event)
    return super.dispatchKeyEvent(
      KeyEvent(event.downTime, event.eventTime, event.action, event.keyCode, event.repeatCount, meta, event.deviceId, event.scanCode, event.flags, event.source)
    )
  }

  /** The window's focus gone: a one-time Alt or Shift is not for wherever typing goes on. */
  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (!hasFocus) StickyMeta.keys.clear()
  }

  /** Touches: the keyboard's pad dropped while typing (KeyboardTouchpad), the screen's always through. */
  override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
    // A tap (another field, a button): a one-time Alt or Shift was not for it.
    if (ev.actionMasked == MotionEvent.ACTION_DOWN && ev.source and InputDevice.SOURCE_TOUCHSCREEN == InputDevice.SOURCE_TOUCHSCREEN) StickyMeta.keys.clear()
    return when (padGuard.motion(ev.actionMasked, ev.source, ev.deviceId, ev.buttonState)) {
      KeyboardTouchpad.Verdict.PASS -> super.dispatchTouchEvent(ev)
      KeyboardTouchpad.Verdict.DROP -> true
      KeyboardTouchpad.Verdict.CANCEL -> {
        val cancel = MotionEvent.obtain(ev)
        cancel.action = MotionEvent.ACTION_CANCEL
        super.dispatchTouchEvent(cancel)
        cancel.recycle()
        true
      }
    }
  }

  /** Scrolls and hovers (a touchpad's, a mouse's): as touches. */
  override fun dispatchGenericMotionEvent(ev: MotionEvent): Boolean =
    if (padGuard.motion(ev.actionMasked, ev.source, ev.deviceId, ev.buttonState) == KeyboardTouchpad.Verdict.PASS) super.dispatchGenericMotionEvent(ev) else true

  /** The page's back, on until the page says it has nothing to close (setBackHandled). */
  private val backCallback = object : OnBackPressedCallback(true) {
    override fun handleOnBackPressed() {
      val wv = webView
      if (wv == null) {
        moveTaskToBack(true)
        return
      }
      wv.evaluateJavascript("(typeof window.__anotherBack === 'function' && window.__anotherBack()) ? 1 : 0") { result ->
        if (result != "1") moveTaskToBack(true)
      }
    }
  }

  // Liveness, as the Qt client's Android side does it (LIVENESS §6a, §9):
  // coming back in front pokes the session (`conn network_changed`: a
  // waiting reconnect dials now, a live stream is probed and replaced if
  // the sleep killed it) and says the user is looking (`conn set_active 1`,
  // XEP-0352); going away says they are not. Whether there is a network at
  // all (`conn set_online`: without one the session holds as `offline`
  // instead of burning attempts: no "cannot resolve hostname" in red, no
  // reconnect attempts every 5 s in the background) is NetworkWatch's to say, from
  // Kotlin to the backend for the life of the process, the background
  // included, where Android blocks the app's network while the default
  // network stays up. Only where its callback could not be registered does
  // the resume hand the page ConnectivityManager's answer instead.
  override fun onResume() {
    super.onResume()
    inFront = true
    MentionNotices.front(this)
    // In front, the page draws a ringing call itself; away, the native
    // surface does (CallCoordinator.inFront).
    calls.coordinator.inFront = true
    // Over the lock screen no longer than a call is here: an answer that
    // came to nothing (the permission dialog in between, the call gone)
    // tells no listener.
    callsChanged()
    // A call rang while the system withheld the lock screen (Android 14+):
    // offered once, now that the app is open, unlocked and no call is going.
    FullScreenOffer.maybeShow(this, calls.coordinator.hasCalls())
    // The backend hears it from Kotlin (NetworkWatch.foreground); the page's
    // hook is the fallback for a process whose network callback could not
    // be registered, and then carries the network flag too.
    if (NetworkWatch.watching) NetworkWatch.foreground(true)
    else page("window.__anotherResumed && window.__anotherResumed(" + NetworkWatch.hasInternet(this) + ")")
    // The background path (ConnectedService.kt): the service the user asked
    // for, if the system took it down, and the page's word on the status --
    // this is also how the exemption dialog's answer reaches it, since the
    // dialog is another activity and the answer is only readable afterwards.
    ConnectedService.onResume(this)
    // Back in front: a close held since the app went away on a phone with
    // no secure lock is called off; the biometrics are looked at (DeviceLock).
    DeviceLock.front(this)
    // A distributor may have been installed or removed while the app was
    // away: listed again when the page next asks, which the line below makes it do.
    PushServiceImpl.forgetDistributors()
    page("window.__anotherBackgroundChanged && window.__anotherBackgroundChanged(" + ConnectedService.status(this) + ")")
    // In front: the page is looked at in a while, and not left black (BootWatch).
    boots.resumed()
    lookAtBoot(BootWatch.FIRST_ASK_MS)
  }

  override fun onPause() {
    super.onPause()
    inFront = false
    // Out of sight a page runs no script: no look until it is back.
    bootAsk++
    bootHandler.removeCallbacksAndMessages(null)
    calls.coordinator.inFront = false
    if (NetworkWatch.watching) NetworkWatch.foreground(false)
    else page("window.__anotherPaused && window.__anotherPaused()")
  }

  override fun onStart() {
    super.onStart()
    DeviceLock.started(this)
    coverIfDue()
  }

  /** Back on screen with the phone's hour over and the messages not closed yet: the page is not drawn until they are. */
  private fun coverIfDue() {
    DeviceLock.coverIfDue(webView ?: return) { !isDestroyed }
  }

  /** Out of sight: on a phone with no secure lock the messages close (DeviceLock). */
  override fun onStop() {
    super.onStop()
    // The notices to come are not the page's: who was removed in it is no contact in them.
    ChatFaces.check(this)
    DeviceLock.background(this)
  }

  /**
   * Every activity the app starts goes through here (startActivity and the
   * result launchers included): the onStop it brings is the app's own
   * errand, not the person leaving (DeviceLock.launchedOwn).
   */
  override fun startActivityForResult(intent: Intent, requestCode: Int, options: Bundle?) {
    DeviceLock.launchedOwn = true
    super.startActivityForResult(intent, requestCode, options)
  }

  /** Set for good as a finished activity ends with a service holding the process ([onDestroy]). */
  private var windowStays = false

  override fun isChangingConfigurations(): Boolean = windowStays || super.isChangingConfigurations()

  override fun onDestroy() {
    // Finished for good (swiped from Recents, or given up on), not
    // recreated: the messages close with the task (DeviceLock).
    if (isFinishing && !isChangingConfigurations) {
      DeviceLock.taskRemoved(this)
      shareWork.execute { edits.clear() }
      // The last window's end ends the Tauri app and the process with it
      // (tao: std::process::exit), the call and the kept connection too. A
      // call or "Stay connected" holds the process: wry and tao are told of
      // a configuration change, as a recreated window's end is, and keep
      // their window, which the next activity takes over (onCreate).
      if (CallService.wanted || GroupCallService.wanted || ConnectedService.running) {
        windowStays = true
        keptWindow = id
        Log.i(TAG, "the window is gone, a service holds the process: the app stays up")
      }
    }
    super.onDestroy()
    // No configuration change after all: the page must not run on without its window.
    if (windowStays) {
      webView?.let {
        (it.parent as? ViewGroup)?.removeView(it)
        it.destroy()
      }
      webView = null
    }
    reaskHandler.removeCallbacks(reask)
    bootHandler.removeCallbacksAndMessages(null)
    calls.coordinator.removeListener(callsChanged)
    if (current?.get() === this) current = null
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    takeIntent(intent)
  }

  /**
   * What the activity was started or brought up for: a notice's tap
   * (ShellNotifications.ACTION_OPEN: the chat to open, to the page now or
   * when it is up), Answer on a ringing call (CallNotifier.ACTION_ANSWER),
   * or the ongoing call's notification (ACTION_OPEN_CALL, a group call's
   * ACTION_OPEN_GROUP) -- those only from the shell itself (ShellIntents) -- an xmpp: link, or what
   * another app shares from its share sheet (receiveShare).
   */
  private fun takeIntent(intent: Intent?) {
    // The activity is exported: whatever another app put in the intent (a
    // Bundle where a Uri belongs, a Parcelable it cannot unparcel) is no
    // reason to take the process down, with the backend and any call in it.
    try {
      takeIntentAsGiven(intent)
    } catch (e: RuntimeException) {
      Log.w(TAG, "an intent that could not be read was dropped: $e")
    }
  }

  private fun takeIntentAsGiven(intent: Intent?) {
    val action = intent?.action ?: return
    if (action in OWN_ACTIONS && !ShellIntents.trusted(this, intent)) {
      Log.w(TAG, "$action without the shell's token: ignored")
      return
    }
    when (action) {
      ShellNotifications.ACTION_OPEN -> {
        val what = JSONObject()
          .put("acc", intent.getStringExtra(ShellNotifications.EXTRA_ACC) ?: "")
          .put("jid", intent.getStringExtra(ShellNotifications.EXTRA_JID) ?: "")
        pendingActivation.set(what)
        // The tapped notice is gone (auto-cancel): the group summary follows it.
        ShellNotifications.tapped(this, what.optString("acc"), what.optString("jid"))
        page("window.__anotherActivate && window.__anotherActivate(" + JSONObject.quote(what.optString("acc")) + "," + JSONObject.quote(what.optString("jid")) + ")")
      }
      Intent.ACTION_VIEW -> {
        // An xmpp: or a Telegram link from elsewhere: kept for the page, which is told one
        // waits and takes it (ui/src/state/os-links.ts); what it means is
        // the page's to decide, and anything that acts for the user asks.
        val uri = intent.dataString ?: return
        // The server's sign-in page sending the browser back (ui/src/state/oauth-signin.ts):
        // the page reads the state, the code or the token out of it.
        if (uri.startsWith("$OAUTH_REDIRECT?", ignoreCase = true) && uri.length <= 8192) {
          pendingOAuth.set(uri)
          page("window.__anotherOAuthRedirect && window.__anotherOAuthRedirect()")
          return
        }
        if (!Links.forPage(uri)) return
        pendingDeepLink.set(uri)
        page("window.__anotherDeepLink && window.__anotherDeepLink()")
      }
      CallNotifier.ACTION_ANSWER -> answerCall(intent)
      CallNotifier.ACTION_OPEN_CALL -> openCall(intent.getStringExtra(CallNotifier.EXTRA_ACC) ?: "", intent.getStringExtra(CallNotifier.EXTRA_SID) ?: "", answered = false)
      // A page still loading reads the calls we are in itself, and shows them (group-call-shell.ts).
      CallNotifier.ACTION_OPEN_GROUP -> page(
        "window.__anotherGroupCallOpen && window.__anotherGroupCallOpen(" + JSONObject.quote(intent.getStringExtra(CallNotifier.EXTRA_ACC) ?: "") + "," +
          JSONObject.quote(intent.getStringExtra(CallNotifier.EXTRA_JID) ?: "") + ")",
      )
      Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE -> receiveShare(intent)
    }
  }

  /**
   * A share from another app's share sheet (ShareInbox): its words, and its
   * streams copied into the cache off the UI thread straight away, while
   * the sender's read grant (FLAG_GRANT_READ_URI_PERMISSION, on the intent
   * or its ClipData) holds; then the page is told one waits, an earlier
   * share it never took removed. A chat picked in the direct-share row
   * (EXTRA_SHORTCUT_ID, ChatShortcuts.sharedTo) is opened with the share
   * in its composer, else the page asks which (ui/src/state/share-in.ts);
   * nothing is sent without the user.
   */
  private fun receiveShare(intent: Intent) {
    val streams = ArrayList<String>()
    if (intent.action == Intent.ACTION_SEND) {
      streamExtra(intent)?.let { streams.add(it.toString()) }
    } else {
      streamsExtra(intent)?.forEach { streams.add(it.toString()) }
    }
    // A sender that puts its files only in the ClipData.
    if (streams.isEmpty()) {
      val clip = intent.clipData
      if (clip != null) for (i in 0 until clip.itemCount) clip.getItemAt(i).uri?.let { streams.add(it.toString()) }
    }
    val request = ShareInbox.request(
      intent.action,
      intent.getCharSequenceExtra(Intent.EXTRA_TEXT),
      intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT),
      streams,
      packageName,
      ownProvider = { authority -> ownsProvider(authority) },
      handedOut = ShareInbox.handedOut,
    ) ?: return
    // The intent's own type stands in for a stream's only when it names one type.
    val given = intent.type?.takeIf { !it.contains('*') } ?: ""
    shareWork.execute {
      // Sent to a chat's own target in the share sheet's direct-share row (ChatShortcuts).
      val to = ChatShortcuts.sharedTo(this, intent)
      val share = try {
        shares.take(request, request.uris.map { sourceOf(Uri.parse(it), given) }, to?.first ?: "", to?.second ?: "", ShareThumbs::of)
      } catch (e: Exception) {
        Log.w(TAG, "a share could not be copied in: $e")
        null
      } ?: return@execute
      shares.offer(share)
      page("window.__anotherShare && window.__anotherShare()")
    }
  }

  /** Whether the authority is a provider of this package's, whatever its name (ShareInbox.accepts). */
  private fun ownsProvider(authority: String): Boolean =
    packageManager.resolveContentProvider(authority, 0)?.packageName == packageName

  @Suppress("DEPRECATION")
  private fun streamExtra(intent: Intent): Uri? =
    if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
    else intent.getParcelableExtra(Intent.EXTRA_STREAM) as? Uri

  /** EXTRA_STREAM's list: its Uris only, whatever else a sender put in it (before 33 the list is not checked). */
  @Suppress("DEPRECATION")
  private fun streamsExtra(intent: Intent): List<Uri>? =
    if (Build.VERSION.SDK_INT >= 33) intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)?.filterIsInstance<Uri>()
    else intent.getParcelableArrayListExtra<android.os.Parcelable>(Intent.EXTRA_STREAM)?.filterIsInstance<Uri>()

  /**
   * A shared content:// URI as ShareInbox copies it: the sender's display
   * name (OpenableColumns.DISPLAY_NAME, as it is, Unicode and all; else the
   * URI's last segment), its type from the provider, else the intent's,
   * else by the name's extension, and the stream to read. On the copying
   * thread: a provider may take its time to answer.
   */
  private fun sourceOf(uri: Uri, given: String): ShareInbox.Source {
    val resolver = contentResolver
    var name = ""
    try {
      resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
        if (c.moveToFirst()) {
          val i = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
          if (i >= 0 && !c.isNull(i)) name = c.getString(i) ?: ""
        }
      }
    } catch (e: Exception) {
      Log.w(TAG, "a shared file's name could not be read: $e")
    }
    if (name.isEmpty()) name = uri.lastPathSegment ?: ""
    var mime = try {
      resolver.getType(uri) ?: ""
    } catch (_: Exception) {
      ""
    }
    if (mime.isEmpty()) mime = given
    if (mime.isEmpty()) {
      val ext = name.substringAfterLast('.', "").lowercase()
      if (ext.isNotEmpty()) mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: ""
    }
    return ShareInbox.Source(name, mime) { resolver.openInputStream(uri) }
  }

  /**
   * The picture editor returned (PictureEdits.finish): with a URI of its
   * own, taken only from another app's provider as a share's is
   * (ShareInbox.accepts), or having written into the file it was granted,
   * whose URI some give back. The grant is taken back, and the page told:
   * the one that asked, or a newer one that a tray waits. On a thread of
   * its own: an editor's provider that never answers holds up nothing else.
   */
  private fun pictureEdited(ok: Boolean, data: Intent?) {
    val uri = try {
      if (ok) data?.data ?: data?.clipData?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.uri else null
    } catch (e: RuntimeException) {
      Log.w(TAG, "the picture editor's answer could not be read: $e")
      null
    }
    val asked = edits.awaited()
    // Begun behind the share work: a killed process's tray is read back there first (onCreate).
    shareWork.execute { Thread({ takeBack(asked ?: edits.awaited(), ok, uri?.toString()) }, "anotherim-edited").start() }
  }

  private fun takeBack(asked: PictureEdits.Session?, ok: Boolean, uri: String?) {
    if (asked == null) return
    val granted = pictureUri(edits.granted(asked))
    val returned: (() -> java.io.InputStream?)? = uri?.takeIf { it != granted.toString() }?.let { u ->
      {
        if (!ShareInbox.accepts(u, packageName) { ownsProvider(it) }) throw java.io.IOException("not another app's file")
        // Opened as it was checked: from its text, as a share's.
        contentResolver.openInputStream(Uri.parse(u))
      }
    }
    try {
      val s = edits.finish(ok, asked, returned) ?: return
      ShellLog.info("picture editor: ${s.result}")
      if (s.orphan) page("window.__anotherShare && window.__anotherShare()")
      else page("window.__anotherEdited && window.__anotherEdited(" + JSONObject.quote(s.id) + ")")
    } finally {
      revokeUriPermission(granted, EDIT_GRANT)
    }
  }

  private fun pictureUri(file: File): Uri = FileProvider.getUriForFile(this, "$packageName.shared", file)

  /**
   * Answer from the notification or the lock-screen activity: when the call
   * still rings, the window shows over the lock screen for it, the
   * microphone (and the camera for a video call) is asked for where it was
   * never granted, and the coordinator answers through the backend -- even
   * when the permission was refused: the backend then says what it could
   * not open, which is better than a caller who hears ringing for ever.
   */
  private fun answerCall(intent: Intent) {
    val key = intent.getStringExtra(CallNotifier.EXTRA_KEY) ?: return
    val video = intent.getBooleanExtra(CallNotifier.EXTRA_VIDEO, false)
    // Ringing: answered here, after the microphone is asked for. Answered
    // already by the system (a headset, a car, a watch: CallCoordinator
    // .systemAnswer hands it here): only shown, over the lock screen as well.
    val ringing = calls.coordinator.ringing(key) != null
    if (!ringing && !calls.coordinator.answeredHere(key)) return
    // Over the lock screen the storage gate prompts for nothing (the
    // presence key needs an unlocked phone): an older shell's page learns
    // it from here, a newer one asks deviceLocked.
    if (getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == true) {
      page("window.__anotherOverLockScreen && window.__anotherOverLockScreen()")
    }
    // Up over a locked phone (the permission dialog too) once the store's
    // tier says it is closed, never before (overLockForCall).
    overLockForCall(first = true)
    ensureCallPermissions(video) { if (ringing) calls.coordinator.answer(key) else calls.coordinator.reopen(key) }
  }

  /** RECORD_AUDIO, and CAMERA for video, asked for where missing; then `then(all granted)`. On the UI thread. */
  private fun ensureCallPermissions(video: Boolean, then: (Boolean) -> Unit) {
    val wanted = listOfNotNull(Manifest.permission.RECORD_AUDIO, if (video) Manifest.permission.CAMERA else null)
      .filter { ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED }
    if (wanted.isEmpty()) {
      then(true)
      return
    }
    afterCallPermissions?.invoke(false)
    afterCallPermissions = then
    askCallPermissions.launch(wanted.toTypedArray())
  }

  /**
   * `acc`'s call `sid` is to be shown: to the page now (`__anotherCallOpen`),
   * or when it is up (takeCallOpen). `answered`: just answered on the native
   * surface, so the page ends its other calls (its one-call rule).
   */
  fun openCall(acc: String, sid: String, answered: Boolean) {
    pendingCallOpen.set(CallOpen(acc, sid, answered))
    page(
      "window.__anotherCallOpen && window.__anotherCallOpen(" + JSONObject.quote(sid) + "," + JSONObject.quote(acc) + "," +
        (if (answered) "true" else "false") + ")",
    )
  }

  /** `acc`'s video call `sid` was answered behind the lock with our camera off: the page turns it on once it is in sight. */
  fun callCameraAway(acc: String, sid: String) =
    page("window.__anotherCallCameraAway && window.__anotherCallCameraAway(" + JSONObject.quote(acc) + "," + JSONObject.quote(sid) + ")")

  /**
   * One fix for the attach menu's Location (ui/src/state/content.ts
   * `locate`): the location permission asked for where it was never
   * granted, then the platform's current location from the best enabled
   * provider (fused, GPS, network). The WebView's own geolocation is
   * wry's WebChromeClient's to answer, which grants nothing, so the shell
   * does it natively. Answered through `__anotherLocation({lat, lon,
   * accuracy})` or `{error: denied|off|none}`. On the UI thread.
   */
  fun locate() {
    val wanted = arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
    val have = wanted.any { ContextCompat.checkSelfPermission(this, it) == PackageManager.PERMISSION_GRANTED }
    if (have) {
      currentFix()
      return
    }
    afterLocationPermission?.invoke(false)
    afterLocationPermission = { ok -> if (ok) currentFix() else locationAnswer(JSONObject().put("error", "denied")) }
    askLocationPermission.launch(wanted)
  }

  @android.annotation.SuppressLint("MissingPermission")
  private fun currentFix() {
    val lm = getSystemService(android.location.LocationManager::class.java)
    val providers = listOfNotNull(
      if (Build.VERSION.SDK_INT >= 31) android.location.LocationManager.FUSED_PROVIDER else null,
      android.location.LocationManager.GPS_PROVIDER,
      android.location.LocationManager.NETWORK_PROVIDER,
    )
    val provider = providers.firstOrNull { runCatching { lm?.isProviderEnabled(it) == true }.getOrDefault(false) }
    if (lm == null || provider == null) {
      locationAnswer(JSONObject().put("error", "off"))
      return
    }
    try {
      lm.getCurrentLocation(provider, android.os.CancellationSignal(), mainExecutor) { loc ->
        if (loc == null) locationAnswer(JSONObject().put("error", "none"))
        else locationAnswer(
          JSONObject().put("lat", loc.latitude).put("lon", loc.longitude)
            .put("accuracy", if (loc.hasAccuracy()) loc.accuracy.toDouble() else 0.0)
        )
      }
    } catch (e: Exception) {
      Log.w(TAG, "no location: " + e.message)
      locationAnswer(JSONObject().put("error", "none"))
    }
  }

  private fun locationAnswer(answer: JSONObject) {
    page("window.__anotherLocation && window.__anotherLocation(" + answer.toString() + ")")
  }

  /** Where the call's sound goes (CallAudio), and where it could go, to the page. */
  fun audioRoute(route: String, routes: List<String> = emptyList()) {
    val list = org.json.JSONArray(routes).toString()
    page("window.__anotherCallAudioRoute && window.__anotherCallAudioRoute(" + JSONObject.quote(route) + "," + list + ")")
  }

  /** Run a statement in the page, on its thread; nothing when there is no page yet. */
  fun page(script: String) {
    val wv = webView ?: return
    runOnUiThread { wv.evaluateJavascript(script, null) }
  }

  /** The connector's word on the registration, to the page (state/push.ts, `__anotherPushEndpoint`). */
  fun pushEndpoint(status: JSONObject) {
    page("window.__anotherPushEndpoint && window.__anotherPushEndpoint(" + status.toString() + ")")
  }

  /** FCM gave a new token: the page registers its accounts again (state/push.ts, `__anotherPushChanged`). */
  fun pushChanged() {
    page("window.__anotherPushChanged && window.__anotherPushChanged()")
  }

  // wry calls this before the page is loaded (setWebView, then loadUrl), so
  // the bridge is in the page's window from its first script on.
  override fun onWebViewCreate(webView: WebView) {
    this.webView = webView
    // A new page (a renderer recreated) is asked until it says otherwise.
    backCallback.isEnabled = true
    pageDrawn = false
    webView.addJavascriptInterface(ShellBridge(), "AndroidShell")
    RendererGuard.wrap(webView, ::rendererGone)
    // wry puts the WebView in the window right after this (setContentView),
    // which takes the cover away: put back on the next turn, until the page draws.
    bootHandler.post { if (!isDestroyed && webView === this.webView && !pageDrawn) bootCover.show() }
  }

  /** Whether the page has said it drew its shell (or the gate) since the WebView was made (ShellBridge.bootPhase). */
  @Volatile private var pageDrawn = false

  /**
   * A look at the page's start (BootWatch) in [delayMs]: asked
   * `__anotherBoot()`, given [BootWatch.ANSWER_MS] to answer, and what it
   * said (or that it said nothing) acted on ([actOnBoot]).
   */
  private fun lookAtBoot(delayMs: Long) {
    val ask = ++bootAsk
    bootHandler.postDelayed({
      if (ask != bootAsk || isDestroyed || !inFront) return@postDelayed
      val wv = webView
      if (wv == null) {
        actOnBoot(boots.verdict(hasPage = false, answer = null), "")
        return@postDelayed
      }
      var answered = false
      try {
        wv.evaluateJavascript(BootWatch.ASK) { reply ->
          if (ask != bootAsk || answered) return@evaluateJavascript
          answered = true
          val said = BootWatch.parse(reply)
          actOnBoot(boots.verdict(hasPage = true, answer = said), said)
        }
      } catch (e: RuntimeException) {
        Log.w(TAG, "the page could not be asked how its start goes: $e")
      }
      bootHandler.postDelayed({
        if (ask != bootAsk || answered || isDestroyed) return@postDelayed
        answered = true
        actOnBoot(boots.verdict(hasPage = true, answer = null), null)
      }, BootWatch.ANSWER_MS)
    }, delayMs)
  }

  /** What [BootWatch.verdict] said, done; [said] the page's answer (null: none), for the log. */
  private fun actOnBoot(action: BootWatch.Action, said: String?) {
    val what = when (said) {
      null -> "no answer within ${BootWatch.ANSWER_MS} ms"
      "" -> "no page of ours"
      else -> said
    }
    when (action) {
      BootWatch.Action.NONE -> {
        if (said == BootWatch.READY) bootCover.hide()
      }
      BootWatch.Action.ASK_AGAIN -> lookAtBoot(BootWatch.AGAIN_MS)
      BootWatch.Action.RELOAD -> {
        ShellLog.warn("boot watch: the page is not up in front ($what, last phase '$lastPhase'); reloading it")
        reloadPage()
        lookAtBoot(BootWatch.FIRST_ASK_MS)
      }
      BootWatch.Action.RECREATE -> {
        ShellLog.warn("boot watch: the window has no page in front (last phase '$lastPhase'); recreating it")
        recreate()
      }
      BootWatch.Action.GIVE_UP -> {
        ShellLog.warn("boot watch: the page did not come up after ${BootWatch.Policy.MAX} tries ($what, last phase '$lastPhase'); the shell's own screen")
        showStuck()
      }
    }
  }

  /** The app's page loaded again in the WebView there is: reloaded where it is the app's, loaded afresh where it is not (blank, an error page). */
  private fun reloadPage() {
    val wv = webView ?: return
    pageDrawn = false
    lastPhase = ""
    bootCover.show()
    if (RendererGuard.ownPage(wv.url)) wv.reload() else wv.loadUrl(APP_URL)
  }

  /**
   * The shell's own screen over a page it gave up on (BootWatch, a renderer
   * that keeps dying): one line and Retry, which counts afresh and builds
   * the window again (recreate: wry's WebView and the page anew). Never
   * finish(): the window's end ends the Tauri app and the process with it,
   * the backend, its sessions and any call; and closes the messages as the
   * task's end does (DeviceLock).
   */
  private fun showStuck() {
    bootCover.stuck(getString(R.string.window_stuck), getString(R.string.window_retry)) {
      boots.policy.forget()
      renderers.forget()
      bootCover.hide()
      ShellLog.info("boot watch: Retry; the window is built again")
      recreate()
    }
  }

  /**
   * The page's renderer is gone (RendererGuard): the dead WebView out of the
   * window and destroyed, as Chromium asks, and the activity recreated --
   * wry builds a new WebView and loads the page again, the backend and its
   * sessions untouched. A renderer that keeps dying is given up on
   * (RendererGuard.Policy): the shell's own screen with Retry (showStuck),
   * never finish(), whose end would take the process down with the window.
   */
  private fun rendererGone(view: WebView, crashed: Boolean) {
    Log.w(TAG, "the page's renderer is gone (" + (if (crashed) "crashed" else "killed, most likely for memory") + "); recreating the window")
    if (webView === view) webView = null
    (view.parent as? ViewGroup)?.removeView(view)
    view.destroy()
    pageDrawn = false
    ShellLog.warn("the page's renderer is gone (" + (if (crashed) "crashed" else "killed") + ", last phase '$lastPhase')")
    if (renderers.recover()) recreate() else {
      ShellLog.warn("the renderer died ${RendererGuard.Policy.MAX + 1} times in a minute; the shell's own screen, the app stays running")
      showStuck()
    }
  }

  /** The last phase of its start the page reported (ShellBridge.bootPhase), for the shell's lines. */
  @Volatile private var lastPhase = ""

  /** What the page may ask of the shell; kept through R8 by proguard-rules.pro. */
  inner class ShellBridge {
    // -- the page's start (BootWatch) -------------------------------------------

    /**
     * How far the page's start got (ui/src/boot-watch.ts): `splash` once
     * index.html's spinner is painted (public/boot-guard.js), `script`,
     * `shell` once the shell (or the gate) is drawn, `ready` once the store
     * answered. From `splash` (or, from a page without it, `shell`) on the
     * cover goes: one spinner at a time (forge #263).
     */
    @JavascriptInterface
    fun bootPhase(phase: String) {
      val p = phase.take(40)
      lastPhase = p
      Log.d(TAG, "page start: $p")
      if (BootWatch.drawn(p)) {
        pageDrawn = true
        runOnUiThread { bootCover.hide() }
      }
    }

    // -- notices (state/notifications.ts, AndroidNotifier) --------------------

    @JavascriptInterface
    fun notificationsAllowed(): Boolean = ShellNotifications.allowed(this@MainActivity)

    /** Ask for POST_NOTIFICATIONS; the answer comes as `__anotherNotificationPermission(granted)`. */
    @JavascriptInterface
    fun requestNotifications() {
      if (Build.VERSION.SDK_INT >= 33) {
        runOnUiThread { askNotifications.launch(Manifest.permission.POST_NOTIFICATIONS) }
      } else {
        page("window.__anotherNotificationPermission && window.__anotherNotificationPermission(" + ShellNotifications.allowed(this@MainActivity) + ")")
      }
    }

    /**
     * A chat's message, read: `text` the message, `sender` a room member's
     * nick ("" in a 1:1), `unread` the chat's count, `quiet` shown without
     * sound (the throttle's catch-up, state/notifications.ts), `silent` the
     * message was sent quietly (`notify <Notify>`): the quiet channel;
     * `ids` the message's id and archive id, one a line, which a push for
     * the same message is matched against (PushNotices.told); `row` its id
     * (libtacky's Message.id, "" not known), which Mark as read reads up
     * to; `icon` the chat's picture as a `data:` URL,
     * "" for none (NoticeActions, ChatShortcuts); `at` the message's stamp
     * in ms (0 not known), by which one a push or an earlier notice told of
     * does not ring again (NoticeMarks).
     */
    @JavascriptInterface
    fun notify(key: String, title: String, text: String, acc: String, jid: String, unread: Int, sender: String, quiet: Boolean, silent: Boolean, ids: String, row: String, icon: String, at: Double) {
      ShellNotifications.showMessage(
        this@MainActivity, key, title, text, acc, jid, sender, unread, quiet, quietChannel = silent, ids = PushNotices.idsOf(ids),
        row = row, icon = icon, ts = if (at.isFinite() && at > 0) at.toLong() else 0L,
      )
    }

    /**
     * The recent chats as the system's conversations (ChatShortcuts,
     * ui/src/state/shell-shortcuts.ts): `[{acc, jid, name, avatar}]` JSON,
     * newest first, `avatar` a `data:` URL or "".
     */
    @JavascriptInterface
    fun chatShortcuts(json: String) = ChatShortcuts.publish(this@MainActivity, json)

    /**
     * A message that came while the messages were locked with the phone
     * (state/notifications.ts, libtacky's `notify <Sealed>`): who and how
     * many since the lock, never what (ShellNotifications.showLocked);
     * `ids` as [notify]'s; `at` the message's stamp in ms (0 not known),
     * which a read elsewhere must reach to withdraw the notice (NoticeMarks).
     */
    @JavascriptInterface
    fun notifyLocked(key: String, title: String, body: String, acc: String, jid: String, count: Int, quiet: Boolean, silent: Boolean, ids: String, at: Double) {
      ShellNotifications.showLocked(
        this@MainActivity, key, title, body, acc, jid, count, quiet, quietChannel = silent, ids = PushNotices.idsOf(ids),
        ts = if (at.isFinite() && at > 0) at.toLong() else 0L,
      )
    }

    @JavascriptInterface
    fun withdraw(key: String) = ShellNotifications.withdraw(this@MainActivity, key)

    /** The backend caught up with a room's messages (MentionNotices.caughtUp). */
    @JavascriptInterface
    fun roomCaughtUp(acc: String, jid: String) = MentionNotices.caughtUp(this@MainActivity, acc, jid)

    /** The chat on the page, by its notice's key, "" for none: "Somebody was mentioned" goes for it (MentionNotices). */
    @JavascriptInterface
    fun chatOpened(key: String) = MentionNotices.opened(this@MainActivity, key)

    /** The xmpp: or Telegram link the app was opened with, once, or "". */
    @JavascriptInterface
    fun takeDeepLink(): String {
      return pendingDeepLink.getAndSet(null) ?: ""
    }

    /** The OAuth redirect the browser came back with, once, or "". */
    @JavascriptInterface
    fun takeOAuthRedirect(): String {
      return pendingOAuth.getAndSet(null) ?: ""
    }

    // -- a share from another app (state/share-in.ts, ShareInbox) --------------

    /**
     * What another app shared: `{id, text, subject, files: [{path, name,
     * mime, size, preview?, thumb?, duration?}], skipped}` JSON, or "".
     * The same share at every ask until the page settles it (shareTaken,
     * shareDiscard), so a page that reloads before it asked which chat
     * finds it again (ShareInbox.waiting).
     */
    @JavascriptInterface
    fun takeShare(): String = (shares.waiting() ?: edits.waiting())?.toJson()?.toString() ?: ""

    /** The share is in a chat's composer now: no longer handed out; its files stay till shareDiscard. */
    @JavascriptInterface
    fun shareTaken(id: String) {
      shares.taken(id)
      edits.settle(id)
    }

    /** What is left of the share removed: its files sent (moved out by `file_adopt`) or dropped from the tray, or it was cancelled. */
    @JavascriptInterface
    fun shareDiscard(id: String) = edits.discard(id)

    // -- a picture edited before it is sent (state/picture-edit.ts, PictureEdits) --

    /** Whether an app on the phone edits pictures of type `mime`: the tray's Edit button. */
    @JavascriptInterface
    fun canEditPicture(mime: String): Boolean =
      try {
        val ask = Intent(Intent.ACTION_EDIT).setDataAndType(Uri.parse("content://$packageName.shared/shared/picture"), FileHandout.cleanMime(mime))
        packageManager.queryIntentActivities(ask, PackageManager.MATCH_DEFAULT_ONLY).any { it.activityInfo?.exported == true }
      } catch (e: RuntimeException) {
        false
      }

    /**
     * The tray `{acc, jid, at, files: [{id | path, name, mime}]}`, each file
     * a hand-out (`fileBegin`) or one the shell holds, with the picture at
     * `at` opened in the phone's editor: ACTION_EDIT, that one file granted
     * to read and write. `edit:<id>`, or `error:<why>`; what came of it is
     * announced by `__anotherEdited(id)` and read by `takeEdited`.
     */
    @JavascriptInterface
    fun editPicture(json: String): String {
      val s: PictureEdits.Session
      val uri: Uri
      val taken = ArrayList<File>()
      try {
        val o = JSONObject(json)
        val files = o.getJSONArray("files")
        val outbox = File(applicationInfo.dataDir, "outbox")
        val sources = (0 until files.length()).map { files.getJSONObject(it) }.map { f ->
          val name = f.optString("name")
          val mime = f.optString("mime")
          val id = f.optString("id")
          if (id.isNotEmpty()) PictureEdits.Source(handout.take(id).file.also { taken.add(it) }, name, mime, move = true)
          else PictureEdits.Source(PictureEdits.own(f.getString("path"), cacheDir, outbox) ?: throw java.io.IOException("not a file of the tray"), name, mime, move = false)
        }
        s = edits.begin(o.getString("acc"), o.getString("jid"), o.getInt("at"), sources)
        uri = pictureUri(edits.granted(s))
      } catch (e: Exception) {
        // Taken from the hand-outs, so no fileAbort of the page's removes them.
        taken.forEach { it.delete() }
        return fileFailed("edit", e)
      }
      val answer = onUiWait {
        pictureEditor.launch(
          Intent(Intent.ACTION_EDIT)
            .setDataAndType(uri, s.mime)
            .putExtra(MediaStore.EXTRA_OUTPUT, uri)
            .addFlags(EDIT_GRANT),
        )
        "edit:${s.id}"
      }
      if (answer.startsWith("error:")) edits.discard(s.id)
      return answer
    }

    /** What the editor of session `id` gave: `{result: edited|same|none|failed, file?}` JSON, or "". */
    @JavascriptInterface
    fun takeEdited(id: String): String = edits.answer(id)

    /** A page started: a tray whose editor another page opened comes to it as a share (`__anotherShare`). */
    @JavascriptInterface
    fun pictureEditsLeft() {
      edits.pageGone()
      shareWork.execute { if (edits.pageStarted()) page("window.__anotherShare && window.__anotherShare()") }
    }

    /** The notice tapped to open the app, once: `{"acc","jid"}` JSON, or "". */
    @JavascriptInterface
    fun takeActivation(): String {
      return pendingActivation.getAndSet(null)?.toString() ?: ""
    }

    /**
     * The system's clock, `h23` or `h12` (Settings' "Use 24-hour format",
     * else the locale's), which every time the page writes follows
     * (ui/src/views/format.ts `hourCycle`).
     */
    @JavascriptInterface
    fun hourCycle(): String = if (android.text.format.DateFormat.is24HourFormat(this@MainActivity)) "h23" else "h12"

    /** Whether the default network is metered now, for the auto-download's Wi-Fi rule (state/metered.ts). */
    @JavascriptInterface
    fun metered(): Boolean = NetworkWatch.metered(this@MainActivity)

    /**
     * Whether NetworkWatch tells the backend the network itself: then the
     * page does not say its WebView's online/offline as well (state/shell.ts
     * pageWatchesNetwork) -- one sender of `set_online`, not two out of step.
     */
    @JavascriptInterface
    fun networkWatched(): Boolean = NetworkWatch.watching

    // -- push (state/push.ts, the Android environment) -------------------------

    @JavascriptInterface
    fun pushStatus(): String = PushServiceImpl.status(this@MainActivity).toString()

    /**
     * The reader picked the way pushes come (state/delivery.ts pushThrough):
     * `google`, or a UnifiedPush distributor's package; the new pushStatus.
     * The page registers again.
     */
    @JavascriptInterface
    fun pushThrough(way: String): String {
      if (way == "google") PushServiceImpl.chooseGoogle(this@MainActivity) else PushServiceImpl.chooseDistributor(this@MainActivity, way)
      return PushServiceImpl.status(this@MainActivity).toString()
    }

    /**
     * Register with the distributor, or with FCM (PushRoute); the endpoint
     * or the token comes as `__anotherPushEndpoint(status)`, an error the
     * same way. On the push thread, never the main one: the connector asks
     * the package manager and its database (PushRegistration).
     */
    @JavascriptInterface
    fun pushRegister(vapid: String) {
      pushWork.execute {
        val err = PushServiceImpl.register(this@MainActivity, vapid)
        if (err != null) {
          pushEndpoint(JSONObject().put("endpoint", "").put("error", err))
        } else {
          // Registered before: the distributor may say nothing new, so the
          // page hears what is known now and again if the endpoint changes.
          val known = PushServiceImpl.status(this@MainActivity)
          if (known.optString("endpoint").isNotEmpty() || known.optString("token").isNotEmpty()) pushEndpoint(known)
        }
      }
    }

    @JavascriptInterface
    fun pushMap(tag: String, acc: String) {
      val last = PushCrypto.map(PushCrypto.keysPath(this@MainActivity), tag, acc)
      if (acc.isEmpty()) PushTargets.forgetTag(this@MainActivity, tag)
      if (last) Leaving.letGo(this@MainActivity)
    }

    /**
     * An account's registration as the page declared it (state/push.ts,
     * `{acc, service, node, options, muteLists, tag, via}`): kept, so a new
     * token or endpoint is declared from here while no page is up
     * (PushTargets, PushServiceImpl.moved).
     */
    @JavascriptInterface
    fun pushRegistered(json: String) {
      PushTargets.remember(this@MainActivity, json)
      pushWork.execute { runCatching { PushServiceImpl.settle(this@MainActivity) }.onFailure { PushLog.warn("push: the other way not let go: $it") } }
    }

    /** The page withdrew the account's registration and has no new one yet: not declared again from here (PushTargets.forget). */
    @JavascriptInterface
    fun pushWithdrawn(acc: String) {
      PushTargets.forget(this@MainActivity, acc)
    }

    /**
     * The account's muted chats, `[{"jid","until","mentions"}]`, replacing
     * the list before (PushMutes, state/shell-mutes.ts): what a push for
     * one of them becomes while no page is up. A chat muted outright loses
     * the notice it already has.
     */
    @JavascriptInterface
    fun pushMutes(acc: String, json: String) {
      PushMutes.save(this@MainActivity, acc, json)
      val rules = PushMutes.parse(json)
      ShellNotifications.withdrawWhere(this@MainActivity) { key -> PushMutes.silenced(rules, acc, key) }
    }

    /**
     * `acc`'s name as the page shows it, "" for none (AccountNames,
     * state/shell-account-names.ts): what a push naming no chat calls the
     * account while no page is up.
     */
    @JavascriptInterface
    fun accountName(acc: String, name: String) = AccountNames.save(this@MainActivity, acc, name)

    /**
     * `acc` was removed on this phone: what the shell keeps of it goes, its
     * notices and its chats' shortcuts with it (Leaving). Said again at the
     * next start when something of its was left (ui/src/state/account-files.ts).
     */
    @JavascriptInterface
    fun accountGone(acc: String) = Leaving.account(this@MainActivity, acc)

    /** The store was started over (the page's storage.ts): the same of every account. */
    @JavascriptInterface
    fun storeGone() = Leaving.everyone(this@MainActivity)

    @JavascriptInterface
    fun pushUnregister() {
      pushWork.execute { PushServiceImpl.unregister(this@MainActivity) }
    }

    /** The reader turned push off on this device (state/push.ts, Settings' Push switch). */
    @JavascriptInterface
    fun pushOff(): Boolean = PushServiceImpl.isOff(this@MainActivity)

    /** Push off (`true`) or on again, kept (PushServiceImpl.setOff). */
    @JavascriptInterface
    fun pushSetOff(off: Boolean) = PushServiceImpl.setOff(this@MainActivity, off)

    // -- calls (state/native-calls.ts, docs/android-calls.md) -----------------
    // The call's life reaches Kotlin from the backend (native_calls.rs); the
    // page says only what the backend does not: that it answered a call
    // itself, and which way the sound should go.

    /** The page's own Answer: the ringing is over, the ongoing notification goes up. */
    @JavascriptInterface
    fun callAccepted(sid: String) {
      calls.onMain { calls.coordinator.pageAccepted(sid) }
    }

    /** As [callAccepted], with the account: two of ours may share a sid. */
    @JavascriptInterface
    fun callAcceptedOn(acc: String, sid: String) {
      calls.onMain { calls.coordinator.pageAccepted(acc, sid) }
    }

    /** The speaker on or off; the route that resulted (`earpiece`, `speaker`, `wired`, `bluetooth`). */
    @JavascriptInterface
    fun callSpeaker(on: Boolean): String = calls.audio.setSpeaker(on)

    @JavascriptInterface
    fun callAudioRoute(): String = calls.audio.route()

    /** Send the sound to `route` (`earpiece`, `speaker`, `wired`, `bluetooth`, "" for the system's choice); the route that resulted. */
    @JavascriptInterface
    fun callSetRoute(route: String): String = calls.audio.setRoute(route)

    /** The routes there are to pick now, comma-separated, in the picker's order. */
    @JavascriptInterface
    fun callAudioRoutes(): String = calls.audio.routes().joinToString(",")

    /** The page muted or unmuted our microphone: the ongoing notification's Mute follows. */
    @JavascriptInterface
    fun callMuted(muted: Boolean) {
      calls.onMain { calls.coordinator.pageMuted(muted) }
    }

    /** The page's name for the group call held in `jid`, for its notice. */
    @JavascriptInterface
    fun groupCallNamed(acc: String, jid: String, name: String) {
      calls.onMain { calls.coordinator.groupNamed(acc, jid, name) }
    }

    /** The call answered on the native surface before the page was up, once: its sid, or "". */
    @JavascriptInterface
    fun takeCallOpen(): String {
      return pendingCallOpen.getAndSet(null)?.sid ?: ""
    }

    /** As [takeCallOpen], with the account and whether it was just answered: `{"acc","sid","answered"}`, or "". */
    @JavascriptInterface
    fun takeCallOpenFull(): String {
      val o = pendingCallOpen.getAndSet(null) ?: return ""
      return JSONObject().put("acc", o.acc).put("sid", o.sid).put("answered", o.answered).toString()
    }

    /** Ask for the microphone (and the camera); answered as `__anotherCallPermission(granted)`. */
    @JavascriptInterface
    fun requestCallPermissions(video: Boolean) {
      runOnUiThread {
        ensureCallPermissions(video) { granted ->
          page("window.__anotherCallPermission && window.__anotherCallPermission(" + (if (granted) "true" else "false") + ")")
        }
      }
    }

    // -- the keyboard's touchpad (state/keyboard-pad.ts, KeyboardTouchpad) -----

    /** Whether this device has a keyboard that is also a touchpad: Settings shows the switch only then. */
    @JavascriptInterface
    fun keyboardPad(): Boolean = padGuard.present

    /** The switch, "Ignore keyboard touchpad while typing" (on until the page says otherwise). */
    @JavascriptInterface
    fun setKeyboardPadGuard(on: Boolean) {
      padGuard.enabled = on
    }

    /** Text went into a field (an IME that takes the hardware keys sends no key events). */
    @JavascriptInterface
    fun typed() = padGuard.typed()

    /**
     * Whether a step back is the page's now (state/shell.ts backMayChange):
     * false at the chat list's root (Back.enabled says when that is taken).
     */
    @JavascriptInterface
    fun setBackHandled(handled: Boolean) {
      runOnUiThread { backCallback.isEnabled = Back.enabled(handled, Build.VERSION.SDK_INT) }
    }

    /**
     * Screenshot protection, the page's switch (state/screen-protect.ts):
     * the window is FLAG_SECURE, so the
     * recent-apps card shows nothing of the chats and screenshots are
     * refused.
     */
    @JavascriptInterface
    fun setSecure(on: Boolean) {
      // The app windows (AppHostActivity) follow, those opened later too.
      AppHosts.secure = on
      runOnUiThread {
        if (on) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
      }
    }

    /** A secret to the clipboard (OpenPGP's backup code), marked sensitive: the system's overlay (13 on) does not show it. */
    @JavascriptInterface
    fun copySensitive(text: String) {
      runOnUiThread {
        val clip = ClipData.newPlainText("", text)
        // ClipDescription.EXTRA_IS_SENSITIVE, read by older systems' keyboards under the same name.
        clip.description.extras = android.os.PersistableBundle().apply { putBoolean("android.content.extra.IS_SENSITIVE", true) }
        getSystemService(android.content.ClipboardManager::class.java).setPrimaryClip(clip)
      }
    }

    // -- the app host (AppHosts, AppHostActivity; CONTRACT.md) -----------------

    /** An xdc instance's files, `{instance, files: [{name, mime, data}]}`: "" when kept, else why not. */
    @JavascriptInterface
    fun appHostFiles(json: String): String = AppHosts.putFiles(json) ?: ""

    /**
     * Open the app window of `{instance, kind, title, url?}` (or bring up the
     * one open): `{"label": ...}`, or `{"error": ...}`.
     */
    @JavascriptInterface
    fun appHostOpen(json: String): String {
      val (e, error) = AppHosts.open(json)
      if (e == null) return JSONObject().put("error", error).toString()
      runOnUiThread {
        val a = e.activity
        if (a != null) startActivity(Intent(this@MainActivity, AppHostActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT).putExtra("label", e.label))
        else AppHostActivity.start(this@MainActivity, e.label)
      }
      return JSONObject().put("label", e.label).toString()
    }

    /** A message to an app's chrome: "" when sent or kept for it, else why not. */
    @JavascriptInterface
    fun appHostSend(label: String, message: String): String = AppHosts.send(label, message) ?: ""

    @JavascriptInterface
    fun appHostClose(label: String) = AppHosts.close(label)

    /** An app's own storage deleted (its message deleted): "" when done, else why not (its window is open). */
    @JavascriptInterface
    fun appHostForget(instance: String): String = AppHosts.forget(instance) ?: ""

    /** Every app's storage deleted (Start over); the app windows close. */
    @JavascriptInterface
    fun appHostForgetAll() = AppHosts.forgetAll()

    /**
     * The screen kept on while a voice or video note records
     * (state/keep-screen-on.ts): the screen timeout would otherwise turn
     * it off and the phone's lock end the recording.
     */
    @JavascriptInterface
    fun keepScreenOn(on: Boolean) {
      runOnUiThread {
        if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      }
    }

    /**
     * "Lock now" (the page's Privacy card, state/device-lock.ts): the
     * messages close at once (DeviceLock.lockNow), the chats' notices
     * sealed, and the page reloads into the gate on libtacky's `storage
     * <Locked> -reason main`.
     */
    @JavascriptInterface
    fun lockNow() = DeviceLock.lockNow(this@MainActivity)

    /**
     * Whether the messages were closed for the phone's lock and open again
     * by themselves at the unlock (Relock, DeviceLock): the reloaded gate
     * shows "Opening…" instead of the fingerprint prompt, until
     * `__anotherRelock(opened)` says how it went.
     */
    @JavascriptInterface
    fun deviceRelockPending(): Boolean = Relock.pending()

    /**
     * The page published the words being typed after `__anotherDeviceLocked`:
     * the close waiting for it goes now (DeviceLock.flushed).
     */
    @JavascriptInterface
    fun deviceLockFlushed(seq: Int) = DeviceLock.flushed(seq)

    /**
     * Whether the page is to treat a store whose `storage status` is
     * [status] as closed: a close only the person undoes is held back by
     * libtacky for a call or a transfer (DeviceLock.closePending). The gate then asks for the fingerprint,
     * and `open-main` calls the held close off.
     */
    @JavascriptInterface
    fun deviceClosePending(status: String): Boolean = DeviceLock.closePending(status)

    // -- unlock with this device (state/storage.ts, DeviceUnlock.kt, PresenceUnlock.kt) --

    /** Whether this device keeps a sealed store key; the store's `device` slot is the other half. */
    @JavascriptInterface
    fun deviceUnlockSaved(): Boolean = DeviceUnlock.saved(this@MainActivity)

    /**
     * Whether the presence key (K2, the main tier's) is released by this
     * phone's hardware only to the person: false where no secure lock
     * screen exists, and the page then says the lock is not
     * hardware-enforced here.
     *
     * False also means that no prompt is ever shown for K2 on this phone:
     * `open-main`, `split` and `on` then release it without asking anyone,
     * and DeviceLock closes the messages whenever the app leaves the
     * foreground (the keyguard is not secure). Cheap to call as often as the page likes:
     * PresenceUnlock.hardware keeps the Keystore's answer for the process
     * once a key exists, and drops it on `off` and on every new key; ask
     * again after `on` or `split`, which may have made the key.
     */
    @JavascriptInterface
    fun deviceUnlockHardware(): Boolean = PresenceUnlock.hardware(this@MainActivity)

    /**
     * Whether the keyguard is up right now (KeyguardManager.isKeyguardLocked):
     * the page's synchronous question before it prompts on its own, since
     * the activity may be shown over the lock screen for a call and K2's
     * Keystore key refuses a locked device anyway.
     * `__anotherOverLockScreen` and [takeOverLockScreen] only say that a
     * call was answered over the lock screen, once; this says what is so now.
     */
    @JavascriptInterface
    fun deviceLocked(): Boolean = getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == true

    /**
     * Whether the screen is off or the keyguard locked (DeviceLock.away):
     * the page asks, where it thinks the screen locked, as it loads and as
     * it is seen again, in case `__anotherScreenUnlocked` came while it was
     * reloading (state/device-lock.ts).
     */
    @JavascriptInterface
    fun deviceAway(): Boolean = DeviceLock.away(this@MainActivity)

    /**
     * Whether the messages close now because the phone was locked for an
     * hour (DeviceLock.due): the page, in sight again, draws nothing of the
     * chats until it reloads or this is false.
     */
    @JavascriptInterface
    fun deviceLockDue(): Boolean = DeviceLock.due()

    /**
     * The texts the next presence prompt shows, in the page's language
     * (its i18n has them, res/values does not); kept until changed. An old
     * page that never calls this gets "another.im" and no subtitle.
     */
    @JavascriptInterface
    fun deviceUnlockPrompt(title: String, subtitle: String) {
      promptTitle = title.ifEmpty { "another.im" }
      promptSubtitle = subtitle
    }

    /**
     * `on`, `off`, `open`, `open-main`, `open-main-credential` (the same
     * through the PIN, pattern or password alone) or `split`, answered as
     * `__anotherDeviceUnlock(error)`, "" when done. Off the main thread and
     * the page's: the Keystore, the prompt and the backend's reply all take
     * a moment, and deviceWork keeps the actions in order. The requests go
     * to the backend from Kotlin, so neither key enters the page.
     *
     * The split vault: `open` is K1
     * alone and lands a split store in `call` (still ""); `open-main` and
     * `split` release K2 through one BiometricPrompt, and `on` does too on
     * a split store (DeviceUnlock.turnOn reads `storage info` first). A
     * prompt the person backed out of answers `cancelled`
     * (PresenceUnlock.CANCELLED), a prompt or Keystore that failed an
     * UnlockFailure word (`unlock:stuck`, `unlock:lockout`, ...), which the
     * page puts in plain words; everything else is libtacky's own.
     */
    @JavascriptInterface
    fun deviceUnlock(action: String) {
      deviceWork.execute {
        val request = deviceRequest()
        val err = when (action) {
          "on" -> DeviceUnlock.turnOn(this@MainActivity, request, presence(make = true))
          "off" -> DeviceUnlock.turnOff(this@MainActivity, request)
          "open" -> DeviceUnlock.open(this@MainActivity, request)
          "open-main" -> DeviceUnlock.openMain(this@MainActivity, request, presence(make = false), DeviceLock.closeHeld)
          // The screen lock alone, when the fingerprint service is stuck or locked out (forge #303).
          "open-main-credential" -> DeviceUnlock.openMain(this@MainActivity, request, presence(make = false, credentialOnly = true), DeviceLock.closeHeld)
          "split" -> DeviceUnlock.split(request, presence(make = true), null)
          else -> "unknown action $action"
        }
        deviceUnlockAnswer(action, err)
      }
    }

    /**
     * Split the store with K2, made or released through the prompt, and the
     * passphrase as the main tier's escrow slot when the page has it ("" is
     * none): `storage split {passphrase, mainKey}`. Answered as
     * `__anotherDeviceUnlock(error)` like [deviceUnlock].
     */
    @JavascriptInterface
    fun deviceUnlockSplit(passphrase: String) {
      deviceWork.execute {
        val err = DeviceUnlock.split(deviceRequest(), presence(make = true), passphrase.ifEmpty { null })
        deviceUnlockAnswer("split", err)
      }
    }

    /**
     * Encryption on by default: encrypt the plaintext
     * store with a new K1 as its only slot, then split it with K2 through
     * one prompt (DeviceUnlock.encrypt). Not over the lock screen, where K2
     * cannot be had: the store is encrypted in one tier then and the gate
     * splits it at a later start. Answered as `__anotherDeviceUnlock(error)`
     * like [deviceUnlock]; a cancelled prompt is still "" (encrypted).
     */
    @JavascriptInterface
    fun deviceUnlockEncrypt() {
      deviceWork.execute {
        val locked = getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == true
        val err = DeviceUnlock.encrypt(this@MainActivity, deviceRequest(), if (locked) null else presence(make = true))
        deviceUnlockAnswer("encrypt", err)
      }
    }

    /**
     * Database encryption off: the store written back
     * out as plaintext, then the keys that opened it forgotten
     * (DeviceUnlock.decrypt), the silent reopen's copy of K2 with them.
     * Answered as `__anotherDeviceUnlock(error)` like [deviceUnlock]; on a
     * refusal the store stays encrypted and every key is kept.
     */
    @JavascriptInterface
    fun deviceUnlockDecrypt() {
      deviceWork.execute {
        val err = DeviceUnlock.decrypt(this@MainActivity, deviceRequest())
        if (err.isEmpty()) Relock.drop()
        deviceUnlockAnswer("decrypt", err)
      }
    }

    /**
     * "Is it you?" before the page does something the holder of the
     * unlocked phone should not do alone (PresenceCheck: a fingerprint or
     * the screen lock, no key released), with the page's words. Answered
     * as `__anotherPresence(id, error)` with the id the page asked under:
     * "" yes, `cancelled`, `no-lock` on a phone with no secure lock screen,
     * `busy` while another prompt is up, or `error:<why>`.
     */
    @JavascriptInterface
    fun confirmPresence(id: String, title: String, subtitle: String) {
      fun answer(err: String) =
        page("window.__anotherPresence && window.__anotherPresence(" + JSONObject.quote(id) + "," + JSONObject.quote(err) + ")")
      // A thread of its own: the prompt waits for a person, and deviceWork's
      // queue is the storage gate's, which must not wait behind it. One
      // prompt at a time: a question asked while one is up (a page reloaded
      // under its prompt) is told so, under its own id, and never left
      // without an answer; the prompt's answer goes to the id it was asked for.
      if (!presenceAsking.compareAndSet(false, true)) {
        answer("busy")
        return
      }
      Thread({
        val err = try {
          val secure = getSystemService(KeyguardManager::class.java)?.isDeviceSecure == true
          PresenceCheck.confirm(secure, PresenceCheck.askerFor(this@MainActivity), title, subtitle)
        } catch (e: RuntimeException) {
          "error:${e.message ?: e.javaClass.simpleName}"
        } finally {
          presenceAsking.set(false)
        }
        answer(err)
      }, "anotherim-presence").start()
    }

    // -- the app PIN (docs/android-pin.md, PinGate.kt, PinUnlock.kt) -------------

    /**
     * JSON: `set` (a PIN wrap is kept), `biometrics` (a fingerprint wrap
     * is), `canBiometrics` (a strong fingerprint or face is enrolled),
     * `wait` (ms until a PIN may be tried), `fails`, `min`, `max`.
     */
    @JavascriptInterface
    fun pinState(): String = PinGate.state(this@MainActivity, strongBiometrics())

    /** The words of the button that leaves the fingerprint prompt for the PIN. */
    @JavascriptInterface
    fun pinWords(negative: String) {
      pinNegative = negative.ifEmpty { "PIN" }
    }

    /**
     * `create` (a: the PIN, b: "1" for the fingerprint too),
     * `create-credential` (the same, the kept key released by the screen
     * lock alone), `open` (a), `open-bio`, `check` (a) and `check-bio`
     * (opened and let go, PinGate.check), `change` (a: the old PIN or "" for the fingerprint, b: the
     * new), `bio-on` (a), `bio-off` (a); answered as `__anotherDeviceUnlock(error)`
     * like [deviceUnlock], on the same queue. The PIN comes from the page's
     * own keypad and goes no further than PinUnlock; it is never logged.
     */
    @JavascriptInterface
    fun pin(action: String, a: String, b: String) {
      // The PIN does not wait behind a fingerprint prompt, shown or stuck: that one answers `cancelled` first.
      // One still queued behind other work goes as soon as it is asked for.
      val bio = action == "open-bio" || action == "check-bio"
      if (bio) bioQueued.incrementAndGet()
      if (action == "open" || action == "check") {
        if (bioQueued.get() > 0) PresenceUnlock.SystemPrompt.dismissNext() else PresenceUnlock.SystemPrompt.dismiss()
      }
      deviceWork.execute {
        val ctx = this@MainActivity
        val request = deviceRequest()
        // A lock between the open and the copy drops the copy (DeviceLock.opened).
        val mark = DeviceLock.fingerprintCloses
        fun keepOpened(k2: ByteArray) {
          Relock.keep(ctx, k2)
          DeviceLock.opened(ctx, mark)
        }
        val err = try {
          when (action) {
            "create" -> PinGate.create(ctx, request, a, presence(make = false), if (b == "1" && strongBiometrics()) fingerprint() else null) { k2 -> keepOpened(k2) }
            "create-credential" -> PinGate.create(ctx, request, a, presence(make = false, credentialOnly = true), if (b == "1" && strongBiometrics()) fingerprint() else null) { k2 -> keepOpened(k2) }
            "open" -> PinGate.open(ctx, request, a, DeviceLock.closeHeld) { k2 -> keepOpened(k2) }
            "open-bio" -> PinGate.openBio(ctx, request, presence(make = false, biometricOnly = true), DeviceLock.closeHeld)
            "check" -> PinGate.check(ctx, a)
            // Not presence(): it keeps a copy for the silent reopen, and nothing is opened here.
            "check-bio" -> PinGate.checkBio(ctx) { use ->
              PresenceUnlock.withKey(ctx, PresenceUnlock.SystemPrompt(ctx, negative = pinNegative), promptTitle, promptSubtitle, use)
            }
            "change" -> PinGate.change(ctx, a, b, presence(make = false, biometricOnly = true))
            "bio-on" -> if (strongBiometrics()) PinGate.biometricsOn(ctx, a, fingerprint()) else UnlockFailure.NO_BIOMETRICS
            "bio-off" -> PinGate.biometricsOff(ctx, a)
            else -> "unknown action $action"
          }
        } catch (e: Exception) {
          Log.w(PinGate.TAG, "$action failed: ${e.javaClass.simpleName}")
          UnlockFailure.fromKeystore(e)
        }
        // The action and its answer, never its arguments (the device lane reads this: tools/android-device/pin.sh).
        if (bio && bioQueued.decrementAndGet() <= 0) PresenceUnlock.SystemPrompt.keepNext()
        Log.i(PinGate.TAG, "pin $action: ${err.ifEmpty { "done" }}")
        deviceUnlockAnswer("pin $action", err)
      }
    }

    /** Whether a strong fingerprint or face is enrolled and usable now. */
    private fun strongBiometrics(): Boolean = try {
      getSystemService(android.hardware.biometrics.BiometricManager::class.java)
        ?.canAuthenticate(android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG) ==
        android.hardware.biometrics.BiometricManager.BIOMETRIC_SUCCESS
    } catch (e: Exception) {
      false
    }

    /** The fingerprint wrap of a K2 in hand, through one biometrics-only prompt. */
    private fun fingerprint() = PinGate.Biometrics { k2 ->
      PresenceUnlock.adopt(this@MainActivity, PresenceUnlock.SystemPrompt(this@MainActivity, negative = pinNegative), promptTitle, promptSubtitle, k2)
    }

    /** Whether the store's device key (K1) is sealed by StrongBox; false where it is not, or where Android cannot tell (11). */
    @JavascriptInterface
    fun deviceUnlockStrongBox(): Boolean = DeviceUnlock.strongBox()

    private fun deviceRequest() = DeviceUnlock.Request { module, method, args -> NativeCalls.requestOrError(module, method, args) }

    /**
     * K2 through one prompt with the page's texts: made when this phone
     * keeps none that opens ([make], for `on` and `split`), else only the
     * kept one (`open-main`: a missing key is an error, never a new one);
     * [credentialOnly]: the screen lock alone.
     */
    private fun presence(make: Boolean, credentialOnly: Boolean = false, biometricOnly: Boolean = false): DeviceUnlock.MainKey {
      val prompt = PresenceUnlock.SystemPrompt(this@MainActivity, credentialOnly, negative = if (biometricOnly) pinNegative else "")
      val title = promptTitle
      val subtitle = promptSubtitle
      // K2 just opened the messages: a copy kept for the silent reopen at
      // the next unlock (Relock, DeviceLock; behind a secure lock only),
      // and closed again at once where the phone locked meanwhile
      // (DeviceLock.opened).
      return DeviceUnlock.MainKey { use ->
        val andKeep: (ByteArray) -> String = { k2 ->
          // A lock between the open and the copy drops the copy (DeviceLock.opened).
          val mark = DeviceLock.fingerprintCloses
          use(k2).also {
            if (it.isEmpty()) {
              Relock.keep(this@MainActivity, k2)
              DeviceLock.opened(this@MainActivity, mark)
            }
          }
        }
        // With a PIN set nothing here makes a new K2: the PIN's wrap would open nothing.
        if (PinGate.mayMakeKey(this@MainActivity, make)) PresenceUnlock.turnOnWith(this@MainActivity, prompt, title, subtitle, andKeep)
        else PresenceUnlock.withKey(this@MainActivity, prompt, title, subtitle, andKeep)
      }
    }

    private fun deviceUnlockAnswer(action: String, err: String) {
      if (err.isNotEmpty()) Log.w(DeviceUnlock.TAG, "$action: $err")
      // The store may have opened: over the keyguard for a call, ask now.
      runOnUiThread { if (!isDestroyed && overLocked) overLockForCall() }
      page("window.__anotherDeviceUnlock && window.__anotherDeviceUnlock(" + JSONObject.quote(err) + ")")
    }

    // -- the background path (state/delivery.ts, ConnectedService.kt) ---------

    /** JSON: `exempt` (from battery optimisation), `service` (the foreground service is wanted), `stay` (the answer), `autostart` (VendorAutostart.offer). */
    @JavascriptInterface
    fun backgroundStatus(): String = ConnectedService.status(this@MainActivity)

    /**
     * The system's own "let this app run in the background" dialog
     * (ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, which the manifest asks
     * leave for). Nothing is faked: the answer is whatever the user tells the
     * system, read back on resume and sent as `__anotherBackgroundChanged`.
     * A device without the dialog (some vendors' builds) gets the battery
     * settings page instead, where the same choice is made by hand. Not
     * while the app is exempt already: the dialog would only confuse.
     */
    @JavascriptInterface
    fun requestBatteryExemption() {
      if (ConnectedService.exempt(this@MainActivity)) return
      runOnUiThread {
        val ask = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).setData(Uri.parse("package:$packageName"))
        try {
          startActivity(ask)
        } catch (_: ActivityNotFoundException) {
          try {
            startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
          } catch (e: ActivityNotFoundException) {
            Log.w(ConnectedService.TAG, "no battery settings to open: $e")
          }
        }
      }
    }

    /** Whether a ringing call may be drawn over the lock screen (Android 14 asks). */
    @JavascriptInterface
    fun callsFullScreenAllowed(): Boolean = CallNotifier.fullScreenAllowed(this@MainActivity)

    /** Open the system's setting for it; false where there is none. */
    @JavascriptInterface
    fun requestFullScreenCalls(): Boolean = CallNotifier.requestFullScreen(this@MainActivity)

    /** Keep the foreground "connected" service running, or stop it; kept across starts. */
    @JavascriptInterface
    fun setConnectedService(on: Boolean) {
      runOnUiThread { ConnectedService.set(this@MainActivity, on) }
    }

    /** The vendor's autostart switch, or the app's page in the system's settings (VendorAutostart). */
    @JavascriptInterface
    fun openAutostart() {
      runOnUiThread { VendorAutostart.open(this@MainActivity) }
    }

    /** The reader's answer to staying connected, `yes`, `no` or '' to be asked again (Background.KEY_STAY); read back in backgroundStatus. */
    @JavascriptInterface
    fun setStayConnected(answer: String) = ConnectedService.setStay(this@MainActivity, answer)

    // -- the log (views/sheets/log-view.ts) -----------------------------------

    /**
     * "Open as text file": the log's text (the backend's `log read`, at most
     * 2 MiB) written to cache/logs (LogExport, the earlier exports removed)
     * and opened with whatever views text/plain; where nothing does, the
     * share sheet titled shareTitle, so it can go to someone. Answers `view`,
     * `share`, or `error:<why>`; nothing is thrown into the page.
     */
    @JavascriptInterface
    fun openLog(text: String, shareTitle: String): String {
      // The file on this, the bridge's, thread: up to 2 MiB is no work for
      // the UI thread. The activity is started there (onUiWait) and the page
      // answered once that start has been tried, so `view` and `share` say
      // what happened.
      val uri: Uri
      val name: String
      try {
        val file = LogExport.write(cacheDir, text)
        uri = FileProvider.getUriForFile(this@MainActivity, "$packageName.logs", file)
        name = file.name
      } catch (e: Exception) {
        ShellLog.warn("log export failed", e)
        return "error:" + (e.message ?: e.javaClass.simpleName)
      }
      return onUiWait { openText(uri, name, shareTitle) }
    }

    // -- Save and Share (state/android-files.ts) -------------------------------

    // A file the page hands out: begun, its base64 appended in pieces under
    // 1 MiB of text (FileHandout says why), then saved to Downloads or
    // shared. Each answers "" or a value, or `error:<why>` (`error:too-large`
    // past FileHandout.MAX_BYTES); nothing is thrown into the page. The file
    // work runs on this, the bridge's, thread; the share's start on the UI
    // thread (onUiWait). What failed is written to the log too (fileFailed):
    // the page's toast alone told nothing of why (forge #284).

    /** `error:<why>` for the page, and the exception in the log, by the hand-out step it broke. */
    private fun fileFailed(step: String, e: Exception): String {
      ShellLog.warn("file $step failed", e)
      return "error:" + (e.message ?: e.javaClass.simpleName)
    }

    /** A new hand-out of `name` typed `mime`: its id, or `error:<why>`. */
    @JavascriptInterface
    fun fileBegin(name: String, mime: String): String =
      try {
        handout.begin(name, mime)
      } catch (e: Exception) {
        fileFailed("begin", e)
      }

    @JavascriptInterface
    fun fileAppend(id: String, base64: String): String =
      try {
        handout.append(id, base64)
        ""
      } catch (e: FileHandout.TooLarge) {
        "error:too-large"
      } catch (e: Exception) {
        fileFailed("append", e)
      }

    @JavascriptInterface
    fun fileAbort(id: String) = handout.abort(id)

    /** Hand-out `id` is a file of a chat of `acc`'s (FileHandout.ownedBy). */
    @JavascriptInterface
    fun fileOf(id: String, acc: String) = handout.ownedBy(id, acc)

    /**
     * A file the backend left in the transfer folder (`file export`), as a
     * hand-out by its path, never its bytes (FileHandout.adopt): its id, or
     * `error:<why>`.
     */
    @JavascriptInterface
    fun fileAdopt(path: String, name: String, mime: String): String =
      try {
        handout.adopt(path, name, mime)
      } catch (e: Exception) {
        fileFailed("adopt", e)
      }

    /**
     * The day's log file whole, with its pieces moved aside and the days
     * before it, as a hand-out (FileHandout.adoptLog), for the log's Open and Send in
     * Settings: its id, or `error:<why>`. Only a day's log in the app's own
     * data. Absent before 0.10.1: the page sends the last 2 MiB instead.
     */
    @JavascriptInterface
    fun fileFromLog(path: String, name: String): String =
      try {
        handout.adoptLog(path, name, File(applicationInfo.dataDir))
      } catch (e: Exception) {
        fileFailed("log", e)
      }

    /**
     * Into the public Downloads folder (SavedFiles), announced by a notice
     * titled `notice` that opens it: `saved:<the name Downloads gave it>`.
     */
    @JavascriptInterface
    fun saveFile(id: String, notice: String): String {
      val s = try {
        handout.take(id)
      } catch (e: Exception) {
        return fileFailed("take", e)
      }
      return try {
        val (uri, name) = SavedFiles.toDownloads(this@MainActivity, s.file, s.name, s.mime)
        SavedFiles.announce(this@MainActivity, uri, name, s.mime, notice)
        "saved:$name"
      } catch (e: Exception) {
        fileFailed("save to Downloads", e)
      } finally {
        s.file.delete()
      }
    }

    /** ACTION_SEND with the file's content:// URI, through a chooser titled `title`: `share`. */
    @JavascriptInterface
    fun shareFile(id: String, title: String): String = handOver(id, title, view = false)

    /**
     * Open (the bubble menu's): ACTION_VIEW with the file's content:// URI,
     * for whatever views its type; where nothing does, the share sheet
     * titled `title`, as the log's "Open as text file". `view` or `share`.
     */
    @JavascriptInterface
    fun openFile(id: String, title: String): String = handOver(id, title, view = true)

    // -- location (the attach menu's, state/content.ts) ----------------------------

    /** One location fix for the page (MainActivity.locate), answered through `__anotherLocation`. */
    @JavascriptInterface
    fun locate() {
      runOnUiThread { this@MainActivity.locate() }
    }

    // -- links (state/links.ts) -------------------------------------------------

    /**
     * A link in the page (a message's address, one of its own), to the
     * browser or mail app the user chose: ACTION_VIEW, BROWSABLE, in a task
     * of its own, so the WebView never loads it. Only what Links.openable
     * takes. Answers `view`, or `error:<why>` (`error:no-app` when nothing
     * opens it); the start is tried on the UI thread (onUiWait).
     */
    @JavascriptInterface
    fun openLink(url: String): String {
      if (!Links.openable(url)) return "error:not a link"
      val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
        .addCategory(Intent.CATEGORY_BROWSABLE)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      // A t.me page while the user has this app open them (TelegramWebLinks):
      // to the browser, not round to ourselves.
      if (packageManager.resolveActivity(intent, PackageManager.MATCH_DEFAULT_ONLY)?.activityInfo?.packageName == packageName) {
        intent.selector = Intent(Intent.ACTION_VIEW, Uri.fromParts("https", "", null)).addCategory(Intent.CATEGORY_BROWSABLE)
      }
      return onUiWait {
        try {
          startActivity(intent)
          "view"
        } catch (_: ActivityNotFoundException) {
          "error:no-app"
        }
      }
    }

    /**
     * This app among those the system offers for Telegram's links, or no
     * more (ui/src/state/telegram-handler.ts): the manifest's aliases, off
     * in every install until an account is linked to Telegram and the user
     * said yes. t.me's pages only from Android 12, where they stay the
     * browser's until the user adds them in the app's settings there;
     * before it every one of them would ask which app.
     */
    @JavascriptInterface
    fun telegramLinks(on: Boolean): String =
      try {
        for ((name, wanted) in listOf("TelegramLinks" to on, "TelegramWebLinks" to (on && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S))) {
          packageManager.setComponentEnabledSetting(
            ComponentName(packageName, "${MainActivity::class.java.`package`!!.name}.$name"),
            if (wanted) PackageManager.COMPONENT_ENABLED_STATE_ENABLED else PackageManager.COMPONENT_ENABLED_STATE_DEFAULT,
            PackageManager.DONT_KILL_APP,
          )
        }
        "ok"
      } catch (e: RuntimeException) {
        "error:$e"
      }

    // -- the bars (state/theme.ts) --------------------------------------------

    @JavascriptInterface
    fun setSystemBars(top: String, bottom: String) {
      val t = parseColor(top) ?: return
      val b = parseColor(bottom) ?: return
      runOnUiThread {
        bars.top = t
        bars.bottom = b
        bars.invalidateSelf()
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        controller.isAppearanceLightStatusBars = ColorUtils.calculateLuminance(t) > 0.5
        controller.isAppearanceLightNavigationBars = ColorUtils.calculateLuminance(b) > 0.5
      }
    }
  }

  /**
   * A staged file (FileHandout) into cache/shared, the earlier share's file
   * removed, and out through SharedFileProvider: viewed by whatever views
   * its type (`view`; the share sheet where nothing does) or sent through
   * the chooser titled `title` (`share`). Called on the bridge's thread;
   * the start happens on the UI thread and this waits for it (onUiWait).
   */
  private fun handOver(id: String, title: String, view: Boolean): String {
    val uri: Uri
    val s: FileHandout.Staged
    try {
      s = handout.take(id)
      val file = try {
        handout.toShared(s)
      } catch (e: Exception) {
        s.file.delete()
        throw e
      }
      uri = FileProvider.getUriForFile(this, "$packageName.shared", file)
    } catch (e: Exception) {
      ShellLog.warn("file hand-over failed", e)
      return "error:" + (e.message ?: e.javaClass.simpleName)
    }
    return onUiWait { startHandOver(uri, s, title, view) }
  }

  /**
   * `start` on the UI thread, as Android wants an activity started, waited
   * for from the bridge's thread (never the UI thread, which never waits on
   * it, so this cannot deadlock) for up to OPEN_WAIT_MS: what it answered,
   * `error:<why>` for what it threw, or that the window did not answer.
   */
  private fun onUiWait(start: () -> String): String {
    val answer = AtomicReference("error:the window did not answer")
    val done = CountDownLatch(1)
    runOnUiThread {
      answer.set(
        try {
          start()
        } catch (e: Exception) {
          ShellLog.warn("start on the UI thread failed", e)
          "error:" + (e.message ?: e.javaClass.simpleName)
        },
      )
      done.countDown()
    }
    done.await(OPEN_WAIT_MS, TimeUnit.MILLISECONDS)
    return answer.get()
  }

  /** handOver's start, on the UI thread: `view` or `share`. */
  private fun startHandOver(uri: Uri, s: FileHandout.Staged, title: String, view: Boolean): String {
    // A package a sender named is never handed to the installer from here,
    // as the desktop's Open leaves a program saved and not run (open.rs).
    if (view && !FileHandout.isPackage(s.name, s.mime)) {
      try {
        startActivity(
          Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, s.mime)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION),
        )
        return "view"
      } catch (_: ActivityNotFoundException) {
        // Nothing views the type: offer it instead.
      }
    }
    val send = Intent(Intent.ACTION_SEND)
      .setType(s.mime)
      .putExtra(Intent.EXTRA_STREAM, uri)
      .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    // The chooser passes the grant on only for a URI in the clip.
    send.clipData = ClipData.newRawUri(s.name, uri)
    // This app among the targets (the log sent on to a chat): let back in once.
    ShareInbox.handedOut.add(uri.toString())
    startActivity(Intent.createChooser(send, title))
    return "share"
  }

  /** ACTION_VIEW on a text file's URI, else ACTION_SEND through a chooser: `view` or `share`. On the UI thread. */
  private fun openText(uri: Uri, name: String, shareTitle: String): String {
    val view = Intent(Intent.ACTION_VIEW)
      .setDataAndType(uri, "text/plain")
      .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    if (view.resolveActivity(packageManager) != null) {
      try {
        startActivity(view)
        return "view"
      } catch (_: ActivityNotFoundException) {
        // Resolved and then gone: share instead.
      }
    }
    val send = Intent(Intent.ACTION_SEND)
      .setType("text/plain")
      .putExtra(Intent.EXTRA_STREAM, uri)
      .putExtra(Intent.EXTRA_SUBJECT, name)
      .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    // The chooser passes the grant on only for a URI in the clip.
    send.clipData = ClipData.newRawUri(name, uri)
    ShareInbox.handedOut.add(uri.toString())
    startActivity(Intent.createChooser(send, shareTitle))
    return "share"
  }

  /** The bands around the padded content: the top one in the header's colour, the bottom one in the pane's. */
  private class BarsDrawable : Drawable() {
    var insets: Insets = Insets.NONE
    var top: Int = 0xFF17212B.toInt()
    var bottom: Int = 0xFF0E1621.toInt()
    private val paint = Paint()

    override fun draw(canvas: Canvas) {
      val r = bounds
      paint.color = top
      canvas.drawRect(r.left.toFloat(), r.top.toFloat(), r.right.toFloat(), (r.bottom - insets.bottom).toFloat(), paint)
      paint.color = bottom
      canvas.drawRect(r.left.toFloat(), (r.bottom - insets.bottom).toFloat(), r.right.toFloat(), r.bottom.toFloat(), paint)
    }

    override fun setAlpha(alpha: Int) {}
    override fun setColorFilter(colorFilter: ColorFilter?) {}
    @Deprecated("Deprecated in Java")
    override fun getOpacity(): Int = PixelFormat.OPAQUE
  }

  companion object {
    const val TAG = "anotherim-shell"

    /**
     * The OAuth sign-in's redirect (RFC 8252 §7.1, a private scheme with a
     * dot): the app's id-to-be, which anotherim-server's OAuth guard allows.
     */
    const val OAUTH_REDIRECT = "im.another.messenger:/oauth"

    /** Renderer deaths recovered from, across the activity's recreations. */
    private val renderers = RendererGuard.Policy()

    /** The page's start watched (BootWatch), across the activity's recreations, so a recreate loop is counted too. */
    private val boots = BootWatch { android.os.SystemClock.elapsedRealtime() }

    /** A notice tapped before the page was up (pendingActivation): kept across a recreated window. */
    private val activation = AtomicReference<JSONObject?>(null)

    /** The app's page, for a WebView that has none (BootWatch's reload): Tauri's origin on Android. */
    const val APP_URL = "http://tauri.localhost/"

    /** wry's name for the id an activity is made with (WryActivity.kt ACTIVITY_ID_KEY). */
    private const val WRY_ACTIVITY_ID = "__wryActivityId"

    /** The id of the Rust side's window while it waits for its next activity ([onDestroy]); null when it has one, or went. */
    private var keptWindow: Int? = null

    /** The process-wide state above, as a fresh process has it (src/test). */
    internal fun forgetProcessState() {
      keptWindow = null
      activation.set(null)
      boots.policy.forget()
      boots.resumed()
      renderers.forget()
    }

    /** The UnifiedPush connector's calls from the bridge, in order, off the main thread. */
    internal val pushWork = Executors.newSingleThreadExecutor { r -> Thread(r, "anotherim-push") }

    /** A share's streams copied in (MainActivity.takeShare), in order, off the main thread. */
    private val shareWork = Executors.newSingleThreadExecutor { r -> Thread(r, "anotherim-share") }

    /** What the picture editor may do with the one file it is given. */
    private const val EDIT_GRANT = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION

    /** The device key's actions from the bridge, in order, off the main thread. */
    private val deviceWork = Executors.newSingleThreadExecutor { r -> Thread(r, "anotherim-deviceunlock") }
    /** Whether a presence prompt is up: one at a time (confirmPresence). */
    private val presenceAsking = java.util.concurrent.atomic.AtomicBoolean(false)

    /** The actions only the shell's own intents may carry (ShellIntents). */
    private val OWN_ACTIONS = setOf(ShellNotifications.ACTION_OPEN, CallNotifier.ACTION_ANSWER, CallNotifier.ACTION_OPEN_CALL, CallNotifier.ACTION_OPEN_GROUP)

    /** How long the bridge waits for the UI thread to try a start before answering the page (onUiWait). */
    private const val OPEN_WAIT_MS = 5000L

    /** The activity while one exists, for the push service to reach the page. */
    private var current: WeakReference<MainActivity>? = null
    val page: MainActivity? get() = current?.get()

    /** Resumed: the live session shows its own notices, a push shows none. */
    @Volatile
    var inFront: Boolean = false

    /** A CSS hex colour (#rgb, #rrggbb, #rrggbbaa) as ARGB; anything else is refused. */
    fun parseColor(css: String): Int? {
      val s = css.trim().removePrefix("#")
      val hex = when (s.length) {
        3 -> s.map { "$it$it" }.joinToString("")
        6 -> s
        8 -> s.substring(0, 6)
        else -> return null
      }
      // Hex digits only: toLongOrNull takes a sign too, so #-12345 was a colour.
      if (!hex.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }) return null
      val rgb = hex.toLongOrNull(16) ?: return null
      return (0xFF000000L or rgb).toInt()
    }
  }
}

/**
 * When the shell's back callback is on: while the page has something to close, and always before
 * Android 12, where the system's back finishes even a root launcher
 * activity and so would close the messages with the task (DeviceLock):
 * there the page is asked and the app moved back by hand, as before.
 */
object Back {
  fun enabled(pageHandles: Boolean, sdk: Int): Boolean = pageHandles || sdk < 31
}

/** A call to show once the page asks (MainActivity.takeCallOpen): whose, which, and whether it was just answered. */
data class CallOpen(val acc: String, val sid: String, val answered: Boolean)

