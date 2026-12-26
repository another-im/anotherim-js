package im.another.messenger

import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.PowerManager
import android.util.Log
import org.json.JSONObject
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * When the messages' tier closes again, and when it opens again by itself.
 *
 * Kraken-style (open without the fingerprint while the task is in
 * Recents, the fingerprint after a swipe or a kill), and closed while the
 * phone is locked too (silently reopened at the unlock, so Android guards
 * them while the phone is locked, but each unlock reloads the app's
 * page.").
 *
 * The messages' tier of the store opens with K2, which PresenceUnlock.kt
 * releases only through BiometricPrompt, at the app's start (the page's
 * storage gate, `open-main`). From then on, while the app's task lives,
 * coming back asks nothing.
 *
 * The phone locks (the screen goes off over a secure keyguard, [Event.LOCKED]):
 * an open split store's tier closes (`storage close_main`: the stores of
 * the messages shut, K2 dropped from libtacky's memory, every account
 * connected again in its call tier, where what comes is sealed for the main
 * tier and the archive is walked for what the server kept), whether or not
 * a copy for the silent reopen is held (the tier is never left open
 * behind the lock). Kotlin keeps a copy
 * of K2 wrapped under a Keystore key that the Keystore refuses while the
 * phone is locked (Relock.kt; made when K2 last opened the messages, in
 * memory only). The phone unlocked (ACTION_USER_PRESENT; the screen on
 * with no keyguard locked, as within the phone's own lock delay; the
 * activity in front with no keyguard locked): the biometrics are looked at
 * first (EnrolmentProbe), then the copy opens the messages again without a
 * prompt ([reopen]), the page reloads into them, and a new copy is made
 * for the next lock. Where no copy is held (the Keystore would not make
 * one, the phone locked while K2 was opening the tier) the page is told
 * (`__anotherDeviceLocked('fingerprint')`) and the unlock asks for the
 * fingerprint. A call answered over the lock screen reopens nothing: the
 * keyguard is still locked under it, and the Keystore would refuse the
 * copy anyway.
 *
 * Every lock, reopen and close runs on one worker, in the order heard, and
 * the lock looks at the store itself (`storage info`) when its turn comes:
 * a screen-off heard while a reopen is still running closes the tier the
 * reopen has just opened, and an open through the fingerprint
 * that ends with the phone already locked is closed again ([opened]). The
 * page publishes its drafts before the close goes (`deviceLockFlushed`,
 * at most [flushWaitMs]).

 * It closes for good, the copy dropped, so that the next open needs the
 * fingerprint, when:
 * - the task goes: swiped from Recents (Service.onTaskRemoved of the
 *   connected or the call service, the activity finishing for good), or,
 *   where neither was heard, a fresh window in a process whose earlier
 *   one is gone ([freshTask]), before its page shows anything;
 * - the person asks (the page's "Lock now", the bridge's lockNow);
 * - the phone's biometrics change while it is open (EnrolmentProbe: a key
 *   the Keystore invalidates when a fingerprint or face is enrolled or
 *   removed, looked at as the activity comes to the front and the phone
 *   is unlocked, before any reopen);
 * - on a phone with no secure screen lock, as the app leaves the
 *   foreground (onStop): nothing else stands between the open messages
 *   and whoever holds the phone, and `setUnlockedDeviceRequired` means
 *   nothing there, so no copy is ever made. Not for an activity the app
 *   started itself (a file picker, the camera: [launchedOwn]).
 * A process that dies (killed, a reboot) loses K2 and the copy with its
 * memory: nothing of K2 is kept anywhere but sealed under the Keystore key
 * that only a BiometricPrompt of the app's own opens. A close libtacky
 * holds back for a call or a transfer under way it carries out by itself
 * once that ends; an unlock before then calls it off.
 *
 * What the Keystore itself enforces, whatever this process does: K2's
 * sealing key (PresenceUnlock.KeystoreSealer) needs a fresh
 * BiometricPrompt for every use and `setUnlockedDeviceRequired(true)`;
 * the copy's key (Relock) needs no prompt but `setUnlockedDeviceRequired(true)`,
 * so behind the lock screen the wrapped copy cannot be opened, not even by
 * this live process; K1 (DeviceUnlock) has neither, on purpose, so calls
 * and the push job's call tier work over the lock screen. That holds for
 * the Keystore's blobs, not for the heap: K2 travels to libtacky as base64
 * in JVM strings and JSON (DeviceUnlock.unlockArgs), which are immutable
 * and released, not zeroed, so copies of it may linger in freed memory of
 * this process until it is reused;
 * the byte arrays Kotlin holds are zeroed. While the tier is open its keys
 * are in libtacky's memory, which no Keystore flag reaches: there the
 * phone's secure lock screen (and Android's process isolation) is the
 * guard, and since the tier closes as the phone locks, that is only while
 * the phone is in use.
 *
 * A close libtacky holds back for a call or a transfer under way
 * (`pending`) leaves the store `unlocked` until the call ends; meanwhile
 * [closeHeld] is set and the page treats the store as closed
 * (`deviceClosePending`): a fresh window -- the launcher, the call's
 * notice after the task was swiped away -- gets the fingerprint prompt,
 * not the messages, while the call goes on in its own notice.
 * The prompt then calls the held close off ([DeviceUnlock.openMain]).
 *
 * The screen going off over a secure keyguard seals the chats' notices
 * that show messages (ShellNotifications.sealAll): the lock screen never shows a message's words.
 * A call answered over the lock screen goes on behind the keyguard with
 * its notice while the messages are open (MainActivity.overLockForCall:
 * never the window over a lock with the tier open or unknown, [showsOverLock]).
 *
 * Registered once per process on the application context, from the
 * activity's creation. The requests go off the main thread
 * (NativeCalls.request blocks until the backend answers), on one worker,
 * so a close, the enrolment's look and a reopen come in the order heard.
 */
object DeviceLock {
  private const val TAG = "anotherim"

  /** `storage close_main`'s arguments: close now (or once a transfer ends), or call a held close off. */
  const val CLOSE = "{}"
  const val CANCEL = "{\"cancel\":true}"

  @Volatile private var watching = false
  private val worker = Executors.newSingleThreadExecutor { r -> Thread(r, "anotherim-device-lock").apply { isDaemon = true } }

  /** Whether a close was asked for as the app left the foreground of a phone with no secure lock ([Event.BACKGROUND]). */
  @Volatile private var closedAway = false

  /**
   * The app itself started another activity (a file picker, the camera,
   * the system's battery dialog: MainActivity.startActivityForResult), so
   * the onStop that follows is the app's own errand, not the person
   * leaving: on a phone with no secure lock the messages stay open for it,
   * or the page would reload under the picker and lose what it asked for.
   * Cleared at the next [front].
   */
  @Volatile var launchedOwn = false

  /** Whether an activity of this process was created before ([created]). */
  @Volatile var hadActivity = false
    private set

  /**
   * A close only the person undoes was asked (the phone's lock, the task
   * gone, Lock now, the biometrics changed) and libtacky holds it back for
   * a call or a transfer under way, the store still `unlocked`: the page
   * treats the store as closed meanwhile ([closePending], the header).
   * Cleared by an open through K2 ([opened], the silent reopen) and as soon
   * as the page reads a status that is not `unlocked` (the close done).
   */
  @Volatile var closeHeld = false

  /**
   * How long a close waits for the page to have published the words being
   * typed (`deviceLockFlushed`) before it goes anyway: a page in the
   * background may run no script.
   */
  @Volatile var flushWaitMs = 1_000L

  @Volatile private var flushLatch: CountDownLatch? = null

  /**
   * The number of the close whose drafts [flushLatch] waits for, handed to
   * the page with `__anotherDeviceLocked` and back with `deviceLockFlushed`:
   * a late answer to an earlier close counts down nothing of a later one.
   */
  @Volatile private var flushSeq = 0

  /** Everything handed to the worker so far done (src/test). */
  internal fun drain() {
    worker.submit {}.get(10, TimeUnit.SECONDS)
  }

  /** The page published its drafts for close [seq] (the bridge's deviceLockFlushed): that close, if it still waits, goes. */
  @Synchronized
  fun flushed(seq: Int) {
    if (seq == flushSeq) flushLatch?.countDown()
  }

  /** A new close's latch and number; the earlier one's late answer no longer counts. */
  @Synchronized
  private fun armFlush(wait: Boolean): Pair<CountDownLatch?, Int> {
    flushSeq++
    flushLatch = if (wait) CountDownLatch(1) else null
    return flushLatch to flushSeq
  }

  /**
   * Whether the page is to treat a store whose `storage status` is
   * [status] as closed: `unlocked` while a close is held back ([closeHeld]);
   * any other status means the close was carried out (or nothing is open),
   * and the hold is forgotten.
   */
  fun closePending(status: String): Boolean {
    if (status != "unlocked") {
      closeHeld = false
      return false
    }
    return closeHeld
  }

  /** What happened. */
  enum class Event {
    /** The activity came to the front (onResume). */
    FRONT,

    /** The activity left the foreground (onStop). */
    BACKGROUND,

    /** The task was removed: swiped from Recents, or the activity finished for good. */
    TASK_REMOVED,

    /** The phone's biometric enrolment changed while the messages were open. */
    ENROLMENT_CHANGED,

    /** The person asked ("Lock now"). */
    LOCK_NOW,

    /** The phone locked: the screen went off over a secure keyguard. */
    LOCKED,
  }

  /** What one event asks of libtacky. */
  enum class Step { NONE, CLOSE, CANCEL }

  /**
   * The step for [event] on a phone whose keyguard is [secure] or not;
   * [closedAway]: a close was asked as the app left the foreground;
   * [ownErrand]: the app itself started the activity now in front
   * ([launchedOwn]). Pure.
   */
  fun decide(event: Event, secure: Boolean, closedAway: Boolean = false, ownErrand: Boolean = false): Step = when (event) {
    Event.TASK_REMOVED, Event.ENROLMENT_CHANGED, Event.LOCK_NOW -> Step.CLOSE
    // The phone locked: closed behind a secure lock, a copy for the silent
    // reopen held or not (the copy decides only whether the unlock needs
    // the fingerprint).
    Event.LOCKED -> if (secure) Step.CLOSE else Step.NONE
    // No secure lock screen: nothing else guards the open messages. A
    // secure one guards them: open while the task lives (the header).
    Event.BACKGROUND -> if (secure || ownErrand) Step.NONE else Step.CLOSE
    // Back in front before a held close (a call, a transfer) was carried out: called off.
    Event.FRONT -> if (closedAway) Step.CANCEL else Step.NONE
  }

  /**
   * Whether an activity created now, [restored] from a saved state or not,
   * means the task it had is gone: a fresh window in a process whose
   * earlier one was there ([hadBefore]) can only follow a task that was
   * removed or finished (a window the system took for memory, or one
   * recreated, comes back with its saved state). The net under
   * onTaskRemoved, which Android calls only on a running service, and
   * under onDestroy, which a swipe may skip. Pure.
   */
  fun freshTask(hadBefore: Boolean, restored: Boolean): Boolean = hadBefore && !restored

  /**
   * Whether the messages open again by themselves now: they were closed
   * for the phone's lock ([closedForLock]), a copy is [held], the keyguard
   * is [secure] and no longer [keyguardLocked] (a call answered over the
   * lock screen is not the phone unlocked). Pure.
   */
  fun reopens(closedForLock: Boolean, held: Boolean, secure: Boolean, keyguardLocked: Boolean): Boolean =
    closedForLock && held && secure && !keyguardLocked

  /** The answer `open-main` gives an open store: the close was still held back (a call), and is called off. */
  const val NOT_LOCKED = "storage is not locked"

  /**
   * Whether the person has the phone: the screen on ([interactive]) and no
   * keyguard locked. The page's storage gate holds its fingerprint prompt
   * from the screen going off until this is so (`__anotherScreenOff`,
   * `__anotherScreenUnlocked`, the bridge's `deviceAway`): a prompt put up
   * with the screen off, as a page reloads within the phone's lock delay,
   * fails and is the gate's one, where it should come by itself. Pure.
   */
  fun present(keyguardLocked: Boolean, interactive: Boolean): Boolean = interactive && !keyguardLocked

  /**
   * What the store says of the messages' tier, for the window over the
   * keyguard ([showsOverLock]): [OPEN], [CLOSED] (`call`, `locked`),
   * [NO_BACKEND] (none started yet in this process: nothing has opened the
   * store, the page is the gate) or [UNKNOWN] (a backend that gave no
   * status: busy past the shell's wait, an error, a reply not understood).
   */
  enum class Tier { OPEN, CLOSED, NO_BACKEND, UNKNOWN }

  /** The error app.rs `backend_send` gives with no backend at all. */
  const val NO_BACKEND_ERROR = "backend is not running"

  /**
   * Whether the app's window may show over the keyguard: for a call, and
   * only while the messages' tier is known closed -- the store says so, or
   * no backend runs yet (an Answer from a cold start). Never on no answer:
   * the window over a locked phone is the whole app. Pure.
   */
  fun showsOverLock(inCall: Boolean, tier: Tier): Boolean =
    inCall && (tier == Tier.CLOSED || tier == Tier.NO_BACKEND)

  /** How long after the window first went over the keyguard it asks the store's status once more, for a cold start's race, and how often it asks while the store gives no answer (MainActivity.overLockForCall); otherwise the store's events say. */
  const val REASK_MS = 2_000L

  /**
   * The messages' tier from a `storage status` reply: [Tier.OPEN] for
   * everything but `call` and `locked` -- `unlocked`, and as well
   * `plaintext`, `pending-*`: a store that is not split, or not encrypted
   * at all, has no tier closed, and once the gate opened it the page is
   * the whole app. [Tier.NO_BACKEND] for [NO_BACKEND_ERROR];
   * [Tier.UNKNOWN] for any other error or no status. Pure.
   */
  fun tier(reply: String): Tier = when (val answer = DeviceUnlock.answer(reply)) {
    is String -> if (answer == "call" || answer == "locked") Tier.CLOSED else Tier.OPEN
    is DeviceUnlock.Failed -> if (answer.error == NO_BACKEND_ERROR) Tier.NO_BACKEND else Tier.UNKNOWN
    else -> Tier.UNKNOWN
  }

  /**
   * The messages' tier ([tier]), told to [then] from the worker thread;
   * no answer stays [Tier.UNKNOWN], which never keeps the window over the
   * keyguard (MainActivity asks again while the call is up).
   */
  fun mainTier(then: (Tier) -> Unit) {
    worker.execute {
      val reply = NativeCalls.requestOrError("storage", "status", "{}")
      then(tier(reply))
    }
  }

  /** The screen's lock and unlock heard, once per process (MainActivity, HeadlessSession.begin); the receiver lives as long as the process. */
  @Synchronized
  fun watch(context: Context) {
    if (watching) return
    watching = true
    val app = context.applicationContext
    val filter = IntentFilter().apply {
      addAction(Intent.ACTION_SCREEN_OFF)
      addAction(Intent.ACTION_SCREEN_ON)
      addAction(Intent.ACTION_USER_PRESENT)
    }
    // System broadcasts: no export flag needed, and none other reach it.
    app.registerReceiver(object : BroadcastReceiver() {
      override fun onReceive(ctx: Context, intent: Intent) {
        when (intent.action) {
          Intent.ACTION_SCREEN_OFF -> {
            // The gate's prompt waits for the person ([present]); before the
            // close below, so the page reloaded by it waits too.
            MainActivity.page?.page("window.__anotherScreenOff && window.__anotherScreenOff()")
            // The lock screen never shows a message's words (header).
            if (secure(ctx)) ShellNotifications.sealAll(ctx, forLock = true)
            // The keyguard may lock while the screen is off: not over it with the tier open.
            if (CallsShell.get(ctx).coordinator.hasCalls()) MainActivity.page?.overLockForCall()
            // The messages close; the unlock opens them again (header).
            onEvent(ctx, Event.LOCKED)
          }
          Intent.ACTION_SCREEN_ON -> {
            // The keyguard locked while the screen was dark: the shortcuts held back go before anyone unlocks.
            if (secure(ctx) && keyguardLocked(ctx)) ChatShortcuts.keyguardLocked(ctx)
            // Back within the phone's lock delay: no keyguard came, and no
            // USER_PRESENT will (unlocked() unseals).
            unlocked(ctx)
          }
          Intent.ACTION_USER_PRESENT -> {
            ShellNotifications.present()
            // The chats' shortcuts, gone with the lock, back with the person (ChatShortcuts).
            ChatShortcuts.reopen(ctx)
            unlocked(ctx)
          }
          else -> Unit
        }
      }
    }, filter)
  }

  private fun secure(context: Context): Boolean =
    context.getSystemService(KeyguardManager::class.java)?.isDeviceSecure == true

  private fun keyguardLocked(context: Context): Boolean =
    context.getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == true

  /** The screen is off (it may lock any moment within the phone's lock delay) or the keyguard is locked. */
  fun away(context: Context): Boolean =
    !present(keyguardLocked(context), context.getSystemService(PowerManager::class.java)?.isInteractive != false)

  /**
   * MainActivity.onCreate: a fresh window in a process that had one closes
   * the messages ([freshTask]) before the page can show them.
   */
  fun created(context: Context, restored: Boolean) {
    val before = hadActivity
    hadActivity = true
    if (freshTask(before, restored)) {
      // The windows of the task that is gone, whether or not their onStop came.
      shown.clear()
      Log.i(TAG, "a new window after the task was gone: the messages close")
      onEvent(context, Event.TASK_REMOVED)
    }
  }

  /** The activity came to the front (MainActivity.onResume). */
  fun front(context: Context) {
    launchedOwn = false
    onEvent(context, Event.FRONT)
    unlocked(context)
  }

  /** The windows of ours on screen, between their onStart and onStop (main thread). */
  private val shown = java.util.Collections.newSetFromMap(java.util.WeakHashMap<Context, Boolean>())

  /** A window of ours came on screen (MainActivity's and AppHostActivity's onStart). */
  fun started(activity: Context) {
    shown.add(activity)
  }

  /**
   * A window of ours left the screen (onStop): the app left the foreground,
   * unless another of ours is up: an app's window starts, and is in front
   * ([front]), before the main one under it stops.
   */
  fun background(context: Context) {
    shown.remove(context)
    if (shown.isNotEmpty()) return
    onEvent(context, Event.BACKGROUND)
  }

  /** The task is gone (Service.onTaskRemoved, the activity finishing for good). */
  fun taskRemoved(context: Context) {
    onEvent(context, Event.TASK_REMOVED)
  }

  /** "Lock now" (the page's Privacy card, through the bridge's lockNow): closed at once. */
  fun lockNow(context: Context) {
    onEvent(context, Event.LOCK_NOW)
  }

  /**
   * The phone may be unlocked (ACTION_USER_PRESENT, the screen on, the
   * activity in front): the biometrics are looked at (EnrolmentProbe: a
   * change closes the messages and drops the copy), and only then, with no
   * keyguard locked, the messages closed for the lock open again ([reopen]).
   */
  fun unlocked(context: Context) {
    val app = context.applicationContext
    // The person has the phone: the gate's prompt held since the screen
    // went off comes now, unless the silent reopen below opens the messages.
    if (!away(app)) {
      // The person has the phone with no keyguard up: the notices show words
      // again and the chats' shortcuts come back, whether or not a keyguard
      // was dismissed (USER_PRESENT comes only then).
      ShellNotifications.present()
      ChatShortcuts.reopen(app)
      MainActivity.page?.page("window.__anotherScreenUnlocked && window.__anotherScreenUnlocked()")
    }
    // No secure lock screen: no biometric to change, no copy, and the messages close as the app leaves anyway.
    if (!secure(app)) return
    worker.execute {
      if (EnrolmentProbe.changed(app)) {
        Log.i(TAG, "the phone's biometrics changed: the messages close")
        onEvent(app, Event.ENROLMENT_CHANGED)
        return@execute
      }
      if (reopens(Relock.closedForLock, Relock.held(), secure(app), keyguardLocked(app))) reopen(app)
    }
  }

  /**
   * The messages closed for the lock, opened again with the copy of K2
   * (Relock.take, no prompt): `unlock {mainKey}` from `call` (DeviceUnlock.openMain),
   * a close libtacky still held back called off instead; a new copy made
   * for the next lock. The page is told `__anotherRelock(opened)` either
   * way: on false (the copy gone or refused) its gate asks for the
   * fingerprint as after any close. On the worker.
   */
  private fun reopen(app: Context) {
    // The page's gate keeps waiting from the copy's take to the answer (Relock.reopening).
    Relock.reopening = true
    try {
      reopenWithCopy(app)
    } finally {
      Relock.reopening = false
    }
  }

  /** How many more times [reopen] looks at a copy the Keystore refused under a keyguard that still read locked. */
  const val REOPEN_TRIES = 5

  private fun reopenWithCopy(app: Context) {
    var k2 = Relock.take(app)
    // The keyguard still read locked as the unlock was told (the Keystore
    // refused, the copy kept): looked at again a few times, rather than
    // leaving the page to give up and ask for the fingerprint.
    var tries = 0
    while (k2 == null && Relock.held() && tries++ < REOPEN_TRIES) {
      Thread.sleep(Relock.retryMs)
      if (!reopens(Relock.closedForLock, Relock.held(), secure(app), keyguardLocked(app))) break
      k2 = Relock.take(app)
    }
    if (k2 == null) {
      // Still locked: the copy waits for the next unlock.
      if (Relock.held()) return
      Relock.closedForLock = false
      Relock.reopening = false
      MainActivity.page?.page("window.__anotherRelock && window.__anotherRelock(false)")
      return
    }
    var opened = false
    try {
      val request = DeviceUnlock.Request { module, method, args -> NativeCalls.requestOrError(module, method, args) }
      // held: an `unlocked` store (the close still held back for a call)
      // goes through DeviceUnlock.callOff, which opens the tier with this
      // K2 where the close was carried out between the status read and the
      // cancel, rather than
      // counting a closed tier as opened.
      val err = DeviceUnlock.openMain(app, request, DeviceUnlock.MainKey { use -> use(k2) }, held = true)
      opened = err.isEmpty()
      if (!opened) Log.w(TAG, "the messages did not open again at the unlock: $err")
      if (opened) {
        // Before the lock's flag goes: the page's gate never sees neither.
        Relock.reopenedAt = Relock.clock()
        closeHeld = false
        Relock.keep(app, k2)
      }
    } finally {
      k2.fill(0)
      Relock.closedForLock = false
    }
    Log.i(TAG, if (opened) "the phone unlocked: the messages open again" else "the phone unlocked: the messages wait for the fingerprint")
    // Before the page looks again: opened, reopenedAt keeps it waiting; not, it asks.
    Relock.reopening = false
    MainActivity.page?.page("window.__anotherRelock && window.__anotherRelock($opened)")
    // The phone locked again while the tier was opening: closed again now, with the copy just made
    // when the Keystore still let it be made, else for the fingerprint.
    if (opened && secure(app) && away(app)) lock(app)
  }

  /**
   * K2 has just opened the messages through Kotlin (the fingerprint's
   * `open-main`, `on`, `split`, encryption by default: MainActivity.presence):
   * a held close is called off by it, and where the phone locked while the
   * prompt's answer was on its way (a power press before the copy was
   * made) the tier closes again at once, rather than staying open behind
   * the lock with no copy.
   */
  fun opened(context: Context, mark: Int = fingerprintCloses) {
    closeHeld = false
    val app = context.applicationContext
    if (!secure(app)) return
    worker.execute {
      if (away(app)) lock(app)
      // The phone locked between the open and the copy: that lock found no copy and closed for
      // the fingerprint, so the copy made after it would never be taken.
      if (fingerprintCloses != mark && !Relock.closedForLock) Relock.drop()
    }
  }

  /**
   * How many times [lock] closed the tier with no copy held (for the
   * fingerprint). Read before K2 opens the messages and handed to [opened]
   * after the copy is made ([Relock.keep]): a change means a lock came in
   * between.
   */
  @Volatile var fingerprintCloses = 0
    private set

  /**
   * The phone locked ([Event.LOCKED]), on the worker, so after any reopen
   * or close heard before it: an open split store closes, silently
   * reopened at the unlock where a copy of K2 is held, else for the
   * fingerprint, and the page is told which. Nothing where it is closed
   * already (`call`, `locked`), or has no tier to close (plaintext,
   * unsplit). A store whose `storage info` does not answer is closed all
   * the same (libtacky refuses a close it cannot do).
   */
  private fun lock(app: Context) {
    // Closed for the lock already (the screen off again before an unlock).
    if (Relock.closedForLock) return
    val info = DeviceUnlock.answer(NativeCalls.requestOrError("storage", "info", "{}"))
    if (info is JSONObject && (info.optString("status") != "unlocked" || !DeviceUnlock.isSplit(info))) return
    val silent = Relock.held()
    if (silent) Relock.closedForLock = true
    else {
      fingerprintCloses++
      Log.i(TAG, "the phone locked with no copy of the messages' key: they close for the fingerprint")
    }
    close(app, CLOSE, if (silent) "relock" else "fingerprint", flush = true, forLock = true)
  }

  private fun onEvent(context: Context, event: Event) {
    val app = context.applicationContext
    val step = decide(event, secure(app), closedAway, launchedOwn)
    when (event) {
      Event.FRONT -> closedAway = false
      Event.BACKGROUND -> closedAway = step == Step.CLOSE
      else -> Unit
    }
    if (event == Event.LOCKED) {
      // On the worker, where it sees the store as any reopen under way leaves it.
      if (step == Step.CLOSE) worker.execute { lock(app) }
      return
    }
    if (step == Step.CLOSE) {
      // Closed for good: the next open needs the fingerprint. In order on
      // the worker, after anything heard before.
      Relock.closedForLock = false
      worker.execute { Relock.drop() }
    }
    when (step) {
      Step.NONE -> Unit
      // The page publishes its drafts first, but not for a window already gone.
      Step.CLOSE -> send(app, CLOSE, kindOf(event), held = event != Event.BACKGROUND, flush = event != Event.TASK_REMOVED, tell = event == Event.LOCK_NOW)
      Step.CANCEL -> send(app, CANCEL)
    }
  }

  /**
   * The kind the page is told for a close [event] asks (`__anotherDeviceLocked`):
   * `away` (left the foreground of a phone with no secure lock) and
   * `enrolment` (the biometrics changed) come back to the same task, so
   * the page keeps the chat on screen for the reload, as for the phone's
   * lock (`relock`, `fingerprint`); the task gone and Lock now say "" and
   * the chat list shows. Pure.
   */
  fun kindOf(event: Event): String = when (event) {
    Event.BACKGROUND -> "away"
    Event.ENROLMENT_CHANGED -> "enrolment"
    else -> ""
  }

  private fun send(context: Context, args: String, kind: String = "", held: Boolean = false, flush: Boolean = false, tell: Boolean = false) {
    if (args == CLOSE) {
      // At once, not behind the worker: a swiped process may not live long.
      ShellNotifications.sealAll(context)
      worker.execute { close(context, args, kind, flush, held, tell) }
      return
    }
    worker.execute {
      val reply = NativeCalls.requestOrError("storage", "close_main", args)
      if (reply.contains("\"error\"")) Log.i(TAG, "storage close_main $args: $reply")
    }
  }

  /**
   * On the worker: the page told (`__anotherDeviceLocked(kind, seq)`: `relock`
   * keeps the chat on screen for the silent reopen, `fingerprint` says the
   * unlock will ask, [kindOf] for the other closes), given up to [flushWaitMs] to publish its drafts when
   * [flush], then `storage close_main`. A close libtacky holds back
   * (`closed` false: a call, a transfer) sets [closeHeld] when [held].
   */
  private fun close(context: Context, args: String, kind: String, flush: Boolean, held: Boolean = true, tell: Boolean = false, forLock: Boolean = false) {
    ShellNotifications.sealAll(context, forLock)
    // No app (AppHostActivity) stays on screen over closed messages.
    AppHosts.closeAll()
    val page = MainActivity.page
    val (latch, seq) = armFlush(flush && page != null)
    page?.page("window.__anotherDeviceLocked && window.__anotherDeviceLocked(" + JSONObject.quote(kind) + ", $seq)")
    if (latch != null) {
      try {
        if (!latch.await(flushWaitMs, TimeUnit.MILLISECONDS)) Log.i(TAG, "the page did not say its drafts were out; the messages close anyway")
      } catch (_: InterruptedException) {
        Thread.currentThread().interrupt()
      }
    }
    synchronized(this) { if (flushSeq == seq) flushLatch = null }
    val reply = NativeCalls.requestOrError("storage", "close_main", args)
    if (reply.contains("\"error\"")) Log.i(TAG, "storage close_main $args: $reply")
    if (held && heldBack(reply)) {
      closeHeld = true
      // Asked by the person with the page in front (Lock now): the chats go
      // behind the gate now, and the page says the close waits for the
      // call.
      if (tell) MainActivity.page?.page("window.__anotherCloseHeld && window.__anotherCloseHeld(" + JSONObject.quote(pendingOf(reply)) + ")")
    }
  }

  /** What holds a close back, from `close_main`'s reply: `call`, `transfer`, or "". Pure. */
  fun pendingOf(reply: String): String = (DeviceUnlock.answer(reply) as? JSONObject)?.optString("pending", "") ?: ""

  /** Whether `close_main`'s reply says the close waits (`closed` 0: a call or a transfer under way). Pure. */
  fun heldBack(reply: String): Boolean {
    val ok = DeviceUnlock.answer(reply) as? JSONObject ?: return false
    return when (val c = ok.opt("closed")) {
      is Boolean -> !c
      is Number -> c.toInt() == 0
      is String -> c == "0" || c == "false"
      else -> false
    }
  }
}
