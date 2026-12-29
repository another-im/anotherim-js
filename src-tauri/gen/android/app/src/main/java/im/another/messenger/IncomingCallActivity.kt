package im.another.messenger

import android.Manifest
import android.animation.ValueAnimator
import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.Ringtone
import android.media.RingtoneManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.text.TextUtils
import android.util.Base64
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.animation.DecelerateInterpolator
import android.widget.Chronometer
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.Space
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.activity.OnBackPressedCallback
import androidx.core.content.ContextCompat
import androidx.core.graphics.drawable.RoundedBitmapDrawableFactory
import org.json.JSONObject
import java.util.concurrent.Executors

/**
 * The incoming call over a locked or dark screen: the ringing
 * notification's full-screen intent (CallNotifier), which the system starts
 * when the screen is off or locked, as the phone app's own call screen. Who
 * is calling, Answer, Decline, nothing else; it needs no backend and no
 * page, so it is up the moment the push or the propose arrives. The
 * caller's picture is asked of the backend ([loadAvatar]) and replaces
 * their initial when it comes; a backend that is not up, or has none, leaves
 * the initial. With the app's notifications off there is no ringing
 * notification and CallNotifier starts this screen directly: it then rings
 * and vibrates itself, as the system's ringer mode allows. Answer
 * starts MainActivity on the call (CallNotifier.ACTION_ANSWER, which asks
 * for the microphone and answers through the backend); Decline tells the
 * coordinator. It goes by itself when the ringing ends however it ends --
 * answered on another device, retracted, timed out.
 *
 * Answered on a locked phone whose messages are open (within the hour after
 * the lock, DeviceLock), or whose store gives no answer, the call stays on
 * this screen ([behindLock]): who, how long, Mute, Speaker, Hang up, and
 * Open, which asks the phone for its lock and then opens the app on the
 * call. MainActivity never comes over the keyguard then
 * (DeviceLock.showsOverLock): its window is the whole app. This one has no
 * page, no name but the caller's and no way into the app but through the
 * phone's lock. Another call's ring takes it meanwhile and gives it back
 * ([leave]).
 */
class IncomingCallActivity : AppCompatActivity() {
  private lateinit var key: String
  private lateinit var shell: CallsShell
  /** The call answered stays on this screen: the phone is locked over open messages (see the header). */
  private var behindLock = false
  /** Answer was pressed and the store is asked which screen follows. */
  private var deciding = false
  private var unlockHeard: BroadcastReceiver? = null
  private val onChange: () -> Unit = {
    if (behindLock) showOngoing()
    else if (shell.coordinator.ringing(key) == null && !deciding) {
      // Answered by the system (a headset, a car, a watch): this screen is
      // up, so it may start the app's where the app in the background may
      // not -- the same hand-off as its own Answer.
      val call = shown
      if (shell.coordinator.takeHandOff(key) && call != null) choose(call) else leave()
    }
  }
  private var ringtone: Ringtone? = null
  private var vibrating = false
  /** The ringing call on the screen, for the hand-off of a system's answer. */
  private var shown: CallCoordinator.Ringing? = null
  /** The view showing the picture of `avatarFor`, while the activity shows that call. */
  private var avatarView: ImageView? = null
  private var avatarFor = ""
  /** The ring's ripple while it runs. */
  private var ripple: ValueAnimator? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    setShowWhenLocked(true)
    setTurnScreenOn(true)
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    // Screenshot protection, as the main window has it (MainActivity.setSecure).
    if (AppHosts.secure) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    onBackPressedDispatcher.addCallback(this, noBack)
    shell = CallsShell.get(this)
    key = intent.getStringExtra(CallNotifier.EXTRA_KEY) ?: ""
    val ringing = shell.coordinator.ringing(key)
    if (ringing == null) {
      // A headset answered it on the locked phone (CallNotifier.handOff), or this screen is made again.
      if (locked(this) && shell.coordinator.ongoing(key) != null) {
        shell.coordinator.addListener(onChange)
        stay()
      } else finish()
      return
    }
    shown = ringing
    setContentView(view(ringing))
    shell.coordinator.addListener(onChange)
    if (!ShellNotifications.allowed(this)) ring()
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    if (behindLock) under = key
    setIntent(intent)
    key = intent.getStringExtra(CallNotifier.EXTRA_KEY) ?: key
    val ringing = shell.coordinator.ringing(key)
    ripple?.cancel()
    shown = ringing
    deciding = false
    if (ringing != null) {
      // Another call rings over the one on this screen: its Answer ends that one (CallCoordinator.endOthers).
      behindLock = false
      noBack.isEnabled = false
      setContentView(view(ringing))
    } else if (locked(this) && shell.coordinator.ongoing(key) != null) stay()
    else {
      // Over before it came to this screen: back to the call it would have taken it from.
      behindLock = false
      leave()
    }
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    // Laid out for the screen's height (faceDp): again as the phone turns.
    if (behindLock) showOngoing()
  }

  /**
   * [call] answered here, or by the system just now: the screen it goes on
   * on. MainActivity, as ever, on an unlocked phone and over a lock with the
   * messages known closed; this screen otherwise. The microphone not allowed
   * yet is asked for by MainActivity, behind the phone's lock.
   */
  private fun choose(call: CallCoordinator.Ringing) {
    if (deciding) return
    deciding = true
    screenFor(this) { native ->
      if (isDestroyed || isFinishing) return@screenFor
      val c = shell.coordinator
      val answered = c.answeredHere(call.key)
      if (!answered && c.ringing(call.key) == null) {
        finish()
        return@screenFor
      }
      val mayTalk = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
      if (!native) {
        startActivity(CallNotifier.answerIntent(this, call))
        finish()
      } else if (mayTalk || answered) {
        behindLock = true
        deciding = false
        if (!answered) c.answerBehindLock(call.key)
        stay()
      } else {
        // Still ringing: Answer again once the phone is unlocked, or the app asks.
        deciding = false
        unlockThen { startActivity(CallNotifier.answerIntent(this, call)); finish() }
      }
    }
  }

  /**
   * Back on the call that is up does nothing: the lock screen may show no
   * notice of it (a quiet one), and Hang up is here.
   */
  private val noBack = object : OnBackPressedCallback(false) {
    override fun handleOnBackPressed() = Unit
  }

  /** The call up on this screen, until it ends or the phone is unlocked. */
  private fun stay() {
    behindLock = true
    noBack.isEnabled = true
    silence()
    // A phone's call screen goes dark by itself.
    window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    if (unlockHeard == null) {
      val r = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = toApp()
      }
      registerReceiver(r, IntentFilter(Intent.ACTION_USER_PRESENT))
      unlockHeard = r
    }
    showOngoing()
  }

  /**
   * The ring on this screen is over, given up or declined: gone, but back to
   * a call that is up behind the lock, whose screen the ring took (the one
   * it has, [stay]).
   */
  private fun leave() {
    if (isFinishing || behindLock) return
    val up = if (shell.coordinator.ongoing(key) != null) key else shell.coordinator.upBeside(key)
    if (up == null || !locked(this)) return finish()
    if (up == under) return backTo(up)
    // The ring came to a new screen: the call's own is this one only over open messages.
    if (deciding) return
    deciding = true
    val over = key
    screenFor(this) { native ->
      // Another ring took the screen while the store was asked: it is that one's.
      if (isDestroyed || isFinishing || key != over) return@screenFor
      deciding = false
      if (shell.coordinator.ringing(key) != null) return@screenFor
      if (native && shell.coordinator.ongoing(up) != null) backTo(up) else finish()
    }
  }

  private fun backTo(up: String) {
    under = null
    key = up
    setIntent(ongoingIntent(this, up))
    stay()
  }

  /** The call that was up on this screen as another's ring took it ([onNewIntent]). */
  private var under: String? = null

  /** The phone is unlocked: the app on the call. */
  private fun toApp() {
    if (!behindLock || isFinishing || locked(this)) return
    shell.coordinator.ongoing(key)?.let { startActivity(CallNotifier.openIntent(this, it)) }
    finish()
  }

  /** The phone's own lock asked for, and `then` with it open; a phone left locked stays on this screen. */
  private fun unlockThen(then: () -> Unit) {
    val km = getSystemService(KeyguardManager::class.java) ?: return
    if (!km.isKeyguardLocked) return then()
    km.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
      override fun onDismissSucceeded() {
        if (!isDestroyed && !isFinishing && !locked(this@IncomingCallActivity)) then()
      }
    })
  }

  private fun showOngoing() {
    val call = shell.coordinator.ongoing(key)
    if (call == null) {
      finish()
      return
    }
    ripple?.cancel()
    ripple = null
    setContentView(ongoingView(call))
    // The system's bars are told to the first view only; this one takes its place.
    window.decorView.requestApplyInsets()
  }

  override fun onDestroy() {
    super.onDestroy()
    ripple?.cancel()
    ripple = null
    silence()
    unlockHeard?.let { unregisterReceiver(it) }
    unlockHeard = null
    if (::shell.isInitialized) shell.coordinator.removeListener(onChange)
  }

  override fun finish() {
    silence()
    super.finish()
  }

  /** The ringtone and the vibration the notification would have played, as the ringer mode allows. */
  private fun ring() {
    val am = getSystemService(Context.AUDIO_SERVICE) as? AudioManager
    val mode = am?.ringerMode ?: AudioManager.RINGER_MODE_NORMAL
    if (mode == AudioManager.RINGER_MODE_SILENT) return
    if (mode == AudioManager.RINGER_MODE_NORMAL) {
      ringtone = runCatching {
        RingtoneManager.getRingtone(this, RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE))?.apply {
          audioAttributes = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build()
          isLooping = true
          play()
        }
      }.onFailure { Log.w(NativeCalls.TAG, "the ringtone would not play: ${it.message}") }.getOrNull()
    }
    @Suppress("DEPRECATION")
    val vibrator = getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
    if (vibrator?.hasVibrator() == true) {
      vibrator.vibrate(VibrationEffect.createWaveform(longArrayOf(0, 1000, 1000), 0))
      vibrating = true
    }
  }

  private fun silence() {
    ringtone?.let { runCatching { it.stop() } }
    ringtone = null
    if (vibrating) {
      @Suppress("DEPRECATION")
      (getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator)?.cancel()
      vibrating = false
    }
  }

  /** Whether this screen rings by itself (tests). */
  internal val ringsItself: Boolean get() = ringtone != null || vibrating

  /**
   * The page's call screen (ui/src/views/call-view.ts) drawn natively, so the
   * ring over the lock screen and the call the page shows once answered are
   * one screen, in one style: the
   * theme's ground washed with the caller's colour, along the top the name
   * and one status line, the face large in the middle with the ripple the
   * page draws while a call rings, and along the bottom the page's row of
   * round buttons -- Decline red on the left, Answer green on the right --
   * each labelled under its disc. The colours are the page's
   * (ui/src/styles/theme.css), Night or Day as the system is.
   */
  private fun view(call: CallCoordinator.Ringing): View {
    val status = TextView(this).apply { text = getString(if (call.video) R.string.call_incoming_video else R.string.call_incoming) }
    return screen(call, status, ringing = true)
  }

  /** The call that is up ([behindLock]): the same screen with its time and the call's own buttons. */
  private fun ongoingView(call: CallCoordinator.Ongoing): View {
    val status: TextView = if (call.connected) {
      Chronometer(this).apply {
        base = SystemClock.elapsedRealtime() - (System.currentTimeMillis() - call.startedAt).coerceAtLeast(0)
        start()
      }
    } else TextView(this).apply { text = getString(R.string.call_connecting) }
    return screen(CallCoordinator.Ringing(key, call.acc, call.peer, call.video, call.sid), status, ringing = false, muted = call.muted)
  }

  private fun palette(): Palette =
    if ((resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES) NIGHT else DAY

  private fun screen(call: CallCoordinator.Ringing, status: TextView, ringing: Boolean, muted: Boolean = false): View {
    val dp = resources.displayMetrics.density
    val pal = palette()
    val name = call.peer.ifEmpty { getString(R.string.call_unknown) }
    val root = FrameLayout(this).apply {
      background = GradientDrawable(
        GradientDrawable.Orientation.TOP_BOTTOM,
        intArrayOf(blend(tint(name), pal.ground, 0.62f), blend(tint(name), pal.ground, 0.82f), pal.ground),
      )
      fitsSystemWindows = true
    }
    // The band: the name, and under it the status line.
    val band = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
      setPadding((24 * dp).toInt(), (20 * dp).toInt(), (24 * dp).toInt(), 0)
    }
    band.addView(TextView(this).apply {
      text = name
      tag = TAG_NAME
      setTextColor(pal.ink)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 24f)
      typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
      gravity = Gravity.CENTER
      maxLines = 1
      ellipsize = TextUtils.TruncateAt.END
    })
    band.addView(status.apply {
      tag = TAG_STATUS
      setTextColor(pal.inkDim)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
      gravity = Gravity.CENTER
      setPadding(0, (4 * dp).toInt(), 0, 0)
    })
    if (call.acc.isNotEmpty()) {
      band.addView(TextView(this).apply {
        text = call.acc
        setTextColor(pal.inkDim)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
        gravity = Gravity.CENTER
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.MIDDLE
        setPadding(0, (2 * dp).toInt(), 0, 0)
      })
    }
    root.addView(band, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.TOP))
    // The face in the middle, with the ripple of a ringing call.
    val face = faceDp(resources.configuration.screenHeightDp)
    val size = (face * dp).toInt()
    val center = FrameLayout(this).apply { clipChildren = false; clipToPadding = false }
    val ripple = View(this).apply {
      background = GradientDrawable().apply {
        shape = GradientDrawable.OVAL
        setStroke((2 * dp).toInt(), pal.ink)
      }
      alpha = 0f
      importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    center.addView(ripple, FrameLayout.LayoutParams(size, size, Gravity.CENTER))
    center.addView(avatar(call, face), FrameLayout.LayoutParams(size, size, Gravity.CENTER))
    root.addView(center, FrameLayout.LayoutParams(size * 2, size * 2, Gravity.CENTER))
    if (ringing) pulse(ripple)
    // The row: Decline, Answer; of a call that is up, its own.
    val row = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER
      setPadding(0, 0, 0, (28 * dp).toInt())
    }
    if (!ringing) {
      val off = blend(pal.ink, pal.ground, 0.85f)
      val speaker = shell.audio.route() == "speaker"
      fun toggle(label: Int, glyph: Int, on: Boolean, action: String, press: () -> Unit) =
        button(getString(label), glyph, if (on) pal.ink else off, if (on) pal.ground else pal.ink, pal.ink, action, press).apply { isSelected = on }
      row.addView(toggle(if (muted) R.string.call_unmute else R.string.call_mute, if (muted) R.drawable.ic_call_mic_off else R.drawable.ic_call_mic, muted, ACTION_MUTE) {
        shell.coordinator.setMuted(!muted)
      })
      row.addView(toggle(R.string.call_speaker, R.drawable.ic_call_speaker, speaker, ACTION_SPEAKER) {
        shell.audio.setSpeaker(!speaker)
        showOngoing()
      })
      row.addView(toggle(R.string.call_open, R.drawable.ic_call_unlock, false, ACTION_OPEN) { unlockThen { toApp() } })
      row.addView(button(getString(R.string.call_hang_up), R.drawable.ic_call_screen_decline, pal.negative, pal.onNegative, pal.ink, ACTION_HANG_UP) {
        shell.coordinator.systemDisconnect(key)
      })
      // Four on the narrowest phone too.
      for (i in 0 until row.childCount) row.getChildAt(i).layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
      root.addView(row, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM))
      return root
    }
    row.addView(button(getString(R.string.call_decline), R.drawable.ic_call_screen_decline, pal.negative, pal.onNegative, pal.ink, ACTION_DECLINE) {
      shell.coordinator.decline(key)
      leave()
    })
    row.addView(Space(this), LinearLayout.LayoutParams((48 * dp).toInt(), 0))
    row.addView(button(getString(R.string.call_answer), R.drawable.ic_call_screen_answer, pal.positive, Color.WHITE, pal.ink, ACTION_ANSWER) {
      choose(call)
    })
    root.addView(row, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM))
    return root
  }

  /** The page's ripple from the avatar while a call rings (call-view.ts .ring--pulse): 2 s, scale 1 to 1.45, fading; none with animations off. */
  private fun pulse(ring: View) {
    if (!ValueAnimator.areAnimatorsEnabled()) return
    ValueAnimator.ofFloat(0f, 1f).apply {
      duration = 2000
      repeatCount = ValueAnimator.INFINITE
      interpolator = DecelerateInterpolator()
      addUpdateListener {
        val f = it.animatedValue as Float
        ring.scaleX = 1f + 0.45f * f
        ring.scaleY = 1f + 0.45f * f
        ring.alpha = 0.45f * (1f - f)
      }
      start()
      ripple = this
    }
  }

  /** The caller's initial in a circle, and over it their picture once the backend gives it. */
  private fun avatar(call: CallCoordinator.Ringing, face: Int): View {
    val frame = FrameLayout(this)
    val name = call.peer.ifEmpty { getString(R.string.call_unknown) }
    frame.addView(TextView(this).apply {
      text = initial(name)
      setTextColor(Color.WHITE)
      setTextSize(TypedValue.COMPLEX_UNIT_DIP, face * 0.38f)
      gravity = Gravity.CENTER
      background = GradientDrawable().apply {
        shape = GradientDrawable.OVAL
        setColor(tint(name))
      }
      importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
    val image = ImageView(this).apply {
      tag = TAG_FACE
      visibility = View.GONE
      scaleType = ImageView.ScaleType.CENTER_CROP
      importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    frame.addView(image, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
    avatarView = image
    val wanted = call.acc + "\u001f" + call.peer
    avatarFor = wanted
    if (call.acc.isNotEmpty() && call.peer.isNotEmpty()) {
      val loader = loadAvatar
      avatars.execute {
        val bytes = runCatching { loader(call.acc, call.peer) }.getOrNull() ?: return@execute
        // Big enough for the screen behind the call, never the whole of a huge one (SmallBitmap).
        val bitmap = runCatching { SmallBitmap.decode(bytes, SCREEN_AVATAR_PX) }.getOrNull() ?: return@execute
        main.post {
          if (isDestroyed || avatarFor != wanted) return@post
          val view = avatarView ?: return@post
          view.setImageDrawable(RoundedBitmapDrawableFactory.create(resources, bitmap).apply { isCircular = true })
          view.visibility = View.VISIBLE
        }
      }
    }
    return frame
  }

  /** One of the page's round buttons (call-view.ts .cbtn): a 56 dp disc with its glyph, the label under it. */
  private fun button(label: String, glyph: Int, disc: Int, onDisc: Int, ink: Int, action: String, onClick: () -> Unit): View {
    val dp = resources.displayMetrics.density
    return LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
      tag = action
      isClickable = true
      isFocusable = true
      contentDescription = label
      minimumWidth = (72 * dp).toInt()
      setOnClickListener { onClick() }
      addView(ImageView(this@IncomingCallActivity).apply {
        setImageResource(glyph)
        imageTintList = ColorStateList.valueOf(onDisc)
        scaleType = ImageView.ScaleType.CENTER
        background = GradientDrawable().apply {
          shape = GradientDrawable.OVAL
          setColor(disc)
        }
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
      }, LinearLayout.LayoutParams((DISC_DP * dp).toInt(), (DISC_DP * dp).toInt()))
      addView(TextView(this@IncomingCallActivity).apply {
        text = label
        setTextColor(ink)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
        gravity = Gravity.CENTER
        setPadding(0, (6 * dp).toInt(), 0, 0)
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        // Its own width: filling the button's it was cut at 72 dp with the system's large words.
      }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT))
    }
  }

  /** The page's colours (ui/src/styles/theme.css), Night and Day. */
  private class Palette(val ground: Int, val ink: Int, val inkDim: Int, val positive: Int, val negative: Int, val onNegative: Int)

  companion object {
    /** The page's avatar on the call screen (call-view.ts .ring aim-avatar) and its discs (.cbtn .disc). */
    private const val AVATAR_DP = 136

    /**
     * The face's size on a screen `height` dp high: the page's, or on a phone
     * on its side what the name above it and the row of buttons below leave
     * (issue #341), as the page's own call screen does it.
     */
    fun faceDp(height: Int): Int = if (height <= 0) AVATAR_DP else (height - 260).coerceIn(56, AVATAR_DP)

    /** The caller's picture is decoded at most this long ([AVATAR_DP] on the densest screens). */
    private const val SCREEN_AVATAR_PX = 576
    private const val DISC_DP = 56

    /** The views' tags, for tests and accessibility checks. */
    const val TAG_NAME = "name"
    const val TAG_STATUS = "status"
    const val TAG_FACE = "face"
    const val ACTION_DECLINE = "reject"
    const val ACTION_ANSWER = "accept"
    const val ACTION_MUTE = "mute"
    const val ACTION_SPEAKER = "speaker"
    const val ACTION_OPEN = "open"
    const val ACTION_HANG_UP = "hangup"

    private fun locked(context: Context): Boolean =
      context.getSystemService(KeyguardManager::class.java)?.let { it.isDeviceSecure && it.isKeyguardLocked } == true

    /**
     * Which screen a call answered now goes on on, told on the main thread:
     * true for this one ([behindLock]). False on a phone not locked and,
     * over the lock, where the messages are known closed or no backend runs
     * yet: MainActivity, which is then the gate and nothing more.
     */
    fun screenFor(context: Context, then: (Boolean) -> Unit) {
      if (!locked(context)) return then(false)
      DeviceLock.tierSoon { tier -> then(locked(context) && !DeviceLock.showsOverLock(true, tier)) }
    }

    /** This screen on the call under `key` that was answered already. */
    fun ongoingIntent(context: Context, key: String): Intent =
      Intent(context, IncomingCallActivity::class.java).putExtra(CallNotifier.EXTRA_KEY, key)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)

    private val NIGHT = Palette(0xFF121212.toInt(), 0xFFE9E9E9.toInt(), 0xFFA3A3A3.toInt(), 0xFF4EC27B.toInt(), 0xFFF26D6D.toInt(), 0xFF121212.toInt())
    private val DAY = Palette(0xFFFFFFFF.toInt(), 0xFF1B1B1B.toInt(), 0xFF696969.toInt(), 0xFF28874E.toInt(), 0xFFD93025.toInt(), 0xFFFFFFFF.toInt())

    /** `a` mixed into `b`, `t` of the way to `b`. */
    fun blend(a: Int, b: Int, t: Float): Int {
      fun ch(shift: Int) = (((a shr shift) and 0xFF) * (1 - t) + ((b shr shift) and 0xFF) * t).toInt() and 0xFF
      return (0xFF shl 24) or (ch(16) shl 16) or (ch(8) shl 8) or ch(0)
    }

    private val main = Handler(Looper.getMainLooper())
    private val avatars = Executors.newSingleThreadExecutor { r -> Thread(r, "anotherim-call-avatar") }

    /**
     * The picture of `jid` for `acc`, as image bytes, or null for none: the
     * backend's `avatar metadata` hash, then that hash's `avatar data`.
     * Called off the main thread; a test puts its own in.
     */
    @Volatile
    var loadAvatar: (String, String) -> ByteArray? = { acc, jid -> backendAvatar(acc, jid) }

    fun backendAvatar(acc: String, jid: String): ByteArray? {
      val meta = JSONObject(NativeCalls.requestOrError("avatar", "metadata", JSONObject().put("acc", acc).put("jid", jid).toString()))
      val hash = meta.optJSONObject("ok")?.optString("hash").orEmpty()
      if (hash.isEmpty()) return null
      val data = JSONObject(NativeCalls.requestOrError("avatar", "data", JSONObject().put("acc", acc).put("hash", hash).toString()))
      val b64 = data.optString("ok").filterNot { it.isWhitespace() }
      if (b64.isEmpty()) return null
      return Base64.decode(b64, Base64.DEFAULT)
    }

    /** The first letter of a name or JID, upper case; "?" for none. */
    fun initial(name: String): String {
      val first = name.trim().firstOrNull { it.isLetterOrDigit() } ?: return "?"
      return first.uppercaseChar().toString()
    }

    /** A steady colour for a name, from a few that take white text. */
    fun tint(name: String): Int = TINTS[(name.hashCode() and 0x7fffffff) % TINTS.size]

    private val TINTS = intArrayOf(
      0xFF3A6EA5.toInt(), 0xFF2E7D5B.toInt(), 0xFF8E4A9E.toInt(), 0xFFB0523B.toInt(), 0xFF5A5FA8.toInt(), 0xFF1F7A8C.toInt(),
    )
  }
}
