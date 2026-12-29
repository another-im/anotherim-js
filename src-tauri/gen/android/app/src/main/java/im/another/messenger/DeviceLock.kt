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
 * Recents, the fingerprint after a swipe or a kill), and closed too once
 * the phone has been locked for an hour ([LockHour]; the owner,
 * 2026-12-29), silently reopened at the unlock.
 *
 * Within the hour the messages stay open behind the lock: the unlock finds
 * the page as it was left, no reload, no room left. What the lock itself
 * does it does at once, hour or not: the notices sealed and the chats'
 * shortcuts gone ([ShellNotifications.sealAll]), sounds stopped
 * (`__anotherScreenOff`), and no window of the app over the keyguard but
 * the native call screen (IncomingCallActivity), which has no page.
 *
 * The messages' tier of the store opens with K2, which PresenceUnlock.kt
 * releases only through BiometricPrompt, at the app's start (the page's
 * storage gate, `open-main`). From then on, while the app's task lives,
 * coming back asks nothing.
 *
 * The phone locked an hour ago (the screen went off over a secure keyguard,
 * [Event.LOCKED]; [look] is asked by the timers, the screen on, the unlock
 * and every wake): an open split store's tier closes (`storage close_main`: the stores of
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
 * the lock looks at the store itself (`storage info`) when its turn comes.
 * An open that ends with the phone already locked has what is left of that
 * lock's hour. A close libtacky holds back at the hour's end (a call, a
 * transfer) or refuses is asked for again ([tryHeld]). The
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
 * guard, for the hour after the lock as while the phone is in use.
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

  /** Whether this process watches the lock at all: a new one, started by an alarm of the last, has nothing open. */
  val watched: Boolean get() = watching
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

  /** The hour over at the unlock and the close not carried out yet: the page draws nothing of the chats ([due]). */
  @Volatile private var late = false

  /** When this process last knew the person to have the phone, by [LockHour.clock]; 0 not yet. Moved on by [tick] while the app is out of sight. */
  @Volatile private var lastHere = 0L

  /** How often [tick] looks, and the silence beyond it that says the process was frozen meanwhile. */
  const val TICK_MS = 20_000L
  const val TICK_GAP_MS = 25_000L

  private val main by lazy { android.os.Handler(android.os.Looper.getMainLooper()) }
  private var ticking: Runnable? = null

  /** Since when, and until when to leave it, a close at the hour's end is held back or refused; null for none (the worker's). */
  @Volatile private var heldSince: Long? = null
  @Volatile private var heldNext = 0L
  private var heldTries = 0
  /** [shut] left the store without its call tier, or may have: no call rings until a look opens it. */
  @Volatile private var callsShut = false
  private var shutTold = false

  /** A close held back is looked at again after a twelfth of the hour, each time twice as long; after half an hour what holds it is ended ([shut]). */
  val heldLookMs: Long get() = LockHour.lengthMs / 12
  val heldMaxMs: Long get() = LockHour.lengthMs / 2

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
    // The phone locked: closed behind a secure lock once the hour is over
    // ([look]), a copy for the silent reopen held or not (the copy decides
    // only whether the unlock needs the fingerprint).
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
   * Whether a call answered now would have the messages open behind a locked
   * phone, as far as this process knows without asking the store: the camera
   * stays off then, for nobody sees what it sends.
   */
  fun openBehindLock(context: Context): Boolean = secure(context) && keyguardLocked(context) && LiveNotices.open

  /**
   * The messages' tier for a call's screen, told to [then] on the main
   * thread within [TIER_WAIT_MS], [Tier.UNKNOWN] for a store that has not
   * answered by then. Off the worker, which a close may hold.
   */
  fun tierSoon(then: (Tier) -> Unit) {
    val main = android.os.Handler(android.os.Looper.getMainLooper())
    var told = false
    val once = { t: Tier -> if (!told) { told = true; then(t) } }
    main.postDelayed({ once(Tier.UNKNOWN) }, TIER_WAIT_MS)
    Thread({
      val t = tier(NativeCalls.requestOrError("storage", "status", "{}"))
      main.post { once(t) }
    }, "anotherim-tier").start()
  }

  const val TIER_WAIT_MS = 1_500L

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
    LockHour.debugLength(app)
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
            if (secure(ctx)) {
              ShellNotifications.sealAll(ctx, forLock = true)
              AppHosts.hush()
            }
            // The keyguard may lock while the screen is off: not over it with the tier open.
            if (CallsShell.get(ctx).coordinator.hasCalls()) MainActivity.page?.overLockForCall()
            // The messages close in an hour (header).
            onEvent(ctx, Event.LOCKED)
          }
          Intent.ACTION_SCREEN_ON -> {
            // The keyguard locked while the screen was dark: the shortcuts held back go before anyone unlocks.
            if (secure(ctx) && keyguardLocked(ctx)) ChatShortcuts.keyguardLocked(ctx)
            look(ctx)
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

  fun keyguardLocked(context: Context): Boolean =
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
    if (LockHour.since == null) lastHere = LockHour.clock()
    if (shown.isNotEmpty()) return
    if (secure(context)) {
      LockHour.armAway(context)
      tick(context)
    }
    onEvent(context, Event.BACKGROUND)
  }

  /**
   * Out of sight of an unlocked phone: [lastHere] moved on every [TICK_MS]
   * while the person has the phone, by the main thread's own clock, which
   * wakes nothing and stands still in a process Android has frozen. So a
   * lock heard with a tick just before it is counted from itself, and one
   * after a longer silence from the last tick ([lockedAt]). A lock found
   * here is one this process was frozen through. Ends with the lock, and
   * with a window of ours back on screen.
   */
  private fun tick(context: Context) {
    val app = context.applicationContext
    ticking?.let { main.removeCallbacks(it) }
    val r = object : Runnable {
      override fun run() {
        if (LockHour.since != null || shown.isNotEmpty()) return
        if (!away(app)) lastHere = LockHour.clock()
        else if (keyguardLocked(app)) {
          look(app)
          return
        }
        main.postDelayed(this, TICK_MS)
      }
    }
    ticking = r
    main.postDelayed(r, TICK_MS)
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
    // Hour over with no timer having run (a sleeping phone): the close goes
    // first, before the reopen, and the page draws nothing meanwhile ([due]).
    val over = secure(app) && LockHour.due()
    val wasLocked = LockHour.since != null
    if (over) late = true
    // The person has the phone: the gate's prompt held since the screen
    // went off comes now, unless the silent reopen below opens the messages.
    if (!away(app)) {
      lastHere = LockHour.clock()
      LockHour.end()
      LockHour.disarm(app)
      heldSince = null
      if (shown.isEmpty() && hadActivity && secure(app)) {
        LockHour.armAway(app)
        tick(app)
      }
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
      if (over) lock(app)
      if (EnrolmentProbe.changed(app)) {
        Log.i(TAG, "the phone's biometrics changed: the messages close")
        onEvent(app, Event.ENROLMENT_CHANGED)
        return@execute
      }
      if (reopens(Relock.closedForLock, Relock.held(), secure(app), keyguardLocked(app))) reopen(app)
      // Open all through: the words sealed at the lock come back into the notices.
      else if (wasLocked && !away(app)) LiveNotices.unsealed(app)
    }
  }

  /**
   * The app came to itself (a timer of [LockHour], the screen on, a push,
   * the keepalive): the messages close if the phone has been locked for the
   * hour. A lock this process never heard of (frozen in the background,
   * where Android keeps only the newest of the screen's broadcasts) counts
   * from when the person was last seen here, and seals the notices now.
   * Whether the close is under way for it; [after] runs once it is done.
   */
  fun look(context: Context): Boolean {
    val app = context.applicationContext
    if (!secure(app)) return false
    if (LockHour.since == null && keyguardLocked(app)) {
      ShellNotifications.sealAll(app, forLock = true)
      onEvent(app, Event.LOCKED)
    }
    if (!LockHour.due()) {
      // A shut call tier is not waited for: a push's look tries it before the push is taken.
      if (heldSince == null || !LockHour.over() || (LockHour.clock() < heldNext && !callsShut)) return false
      worker.execute { tryHeld(app) }
      return true
    }
    // Asked again when its turn comes: an unlock may have come between, whose close and reopen are done by then.
    worker.execute { if (LockHour.due()) lock(app) }
    return true
  }

  /** An alarm that found the hour not over: the next one, while there is a tier open to close. */
  fun lookAgain(context: Context) {
    val app = context.applicationContext
    val away = shown.isEmpty()
    // The phone in somebody's hands, in another app: a lock from here on counts from now.
    if (LockHour.since == null && !away(app)) lastHere = LockHour.clock()
    worker.execute {
      if (LockHour.over()) {
        // Carried out, or held back and looked at again at its own time.
        if (heldSince != null) LockHour.armIn(app, (heldNext - LockHour.clock()).coerceAtLeast(1_000L))
        return@execute
      }
      if (!closable()) return@execute
      if (LockHour.since != null) LockHour.arm(app) else if (away) LockHour.armAway(app)
    }
  }

  /** `then` on the worker, after every lock, close and reopen heard so far. */
  fun after(then: () -> Unit) {
    worker.execute { then() }
  }

  /**
   * [view], a window's page back on screen, is not drawn while the messages
   * are still to close for an hour that is over (a sleeping phone ran no
   * timer): the close ends the app's windows and reloads the main page,
   * which covers itself from its own first look on (ui/src/state/device-lock.ts
   * `#coverIfDue`). Every [COVER_LOOK_MS], while [alive]. On the main thread.
   */
  fun coverIfDue(view: android.view.View, alive: () -> Boolean) {
    if (!due()) {
      if (view.alpha == 0f) view.alpha = 1f
      return
    }
    view.alpha = 0f
    view.postDelayed({ if (alive()) coverIfDue(view, alive) }, COVER_LOOK_MS)
  }

  const val COVER_LOOK_MS = 50L

  /** Whether the messages are about to close for an hour that is over: the page, in sight again, draws nothing until this is false or it reloads. */
  fun due(): Boolean = late || LockHour.due()

  /**
   * When the phone locked, for a lock heard at [now]: then, or, from a
   * process that was frozen meanwhile and hears of it late ([mayFreeze]:
   * nothing of ours on screen, no service running; and no [tick] for
   * [TICK_GAP_MS]), when the person was last known here ([lastHere], 0
   * never), the earliest it can have been. Pure.
   */
  fun lockedAt(now: Long, lastHere: Long, mayFreeze: Boolean): Long =
    if (mayFreeze && lastHere in 1..now && now - lastHere > TICK_GAP_MS) lastHere else now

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
    // The phone locked again while the tier was opening: that lock's hour runs over it.
    if (opened && secure(app) && away(app)) lockedMeanwhile(app)
  }

  /**
   * K2 has just opened the messages through Kotlin (the fingerprint's
   * `open-main`, `on`, `split`, encryption by default: MainActivity.presence):
   * a held close is called off by it, and where the phone locked while the
   * prompt's answer was on its way (a power press before the copy was
   * made) that lock's hour runs over it.
   */
  fun opened(context: Context, mark: Int = fingerprintCloses) {
    closeHeld = false
    val app = context.applicationContext
    if (!secure(app)) return
    worker.execute {
      if (away(app)) lockedMeanwhile(app)
      // The phone locked between the open and the copy: that lock found no copy and closed for
      // the fingerprint, so the copy made after it would never be taken.
      if (fingerprintCloses != mark && !Relock.closedForLock) Relock.drop()
    }
  }

  /** On the worker: the tier has just opened with the phone locked already. Closed if that hour is over, else the timers set, which a lock over a closed tier did not need. */
  private fun lockedMeanwhile(app: Context) {
    if (LockHour.since == null) LockHour.begin(LockHour.clock())
    if (LockHour.over()) lock(app) else LockHour.arm(app)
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
   * The phone has been locked for the hour, on the worker, so after any reopen
   * or close heard before it: an open split store closes, silently
   * reopened at the unlock where a copy of K2 is held, else for the
   * fingerprint, and the page is told which. Nothing where it is closed
   * already (`call`, `locked`), or has no tier to close (plaintext,
   * unsplit). A store whose `storage info` does not answer is closed all
   * the same (libtacky refuses a close it cannot do).
   */
  private fun lock(app: Context) {
    var stays = false
    try {
      stays = lockNowOver(app)
    } finally {
      LockHour.carriedOut()
      late = false
    }
    if (stays && LockHour.over()) {
      heldTries = 0
      callsShut = false
      shutTold = false
      heldSince = LockHour.clock()
      holdOn(app)
    }
  }

  /** On the worker: the next look at a close held back. */
  private fun holdOn(app: Context) {
    val wait = minOf(heldLookMs shl heldTries.coerceAtMost(4), heldMaxMs)
    heldTries++
    heldNext = LockHour.clock() + wait
    LockHour.armIn(app, wait)
  }

  /**
   * On the worker, behind the lock: a close at the hour's end was held back
   * (a call, a transfer) or refused. libtacky makes a held one by itself as
   * soon as nothing is in its way; here it is asked for again, and after
   * [heldMaxMs] what may hold it for ever is ended ([shut]): one transfer
   * after another, or one ring after another, which anybody can send.
   * Never a call that is up, and its time does not count: the half hour
   * begins anew at every look that finds one.
   */
  private fun tryHeld(app: Context) {
    val from = heldSince ?: return
    if (!LockHour.over()) return
    if (!closable()) {
      if (callsShut) openCalls(app) else heldSince = null
      return
    }
    // Come early, for the call tier alone ([look]).
    if (LockHour.clock() < heldNext) return
    val reply = NativeCalls.requestOrError("storage", "close_main", CLOSE)
    if (!heldBack(reply) && !reply.contains("\"error\"")) {
      heldSince = null
      return
    }
    val calls = CallsShell.get(app).coordinator
    val pending = pendingOf(reply)
    val callUp = pending == "call" && (GroupCallService.running || !runCatching { calls.onlyRings() }.getOrDefault(false))
    if (callUp) {
      // Not where the unlock has just ended the hold.
      synchronized(this) { if (heldSince != null) heldSince = LockHour.clock() }
      heldTries = 0
    } else if (pending.isNotEmpty() && LockHour.clock() - from >= heldMaxMs) return shut(app)
    holdOn(app)
  }

  /**
   * On the worker: the whole store locked, which ends every transfer and
   * ring, and its call tier opened again at once with the device's key (K1,
   * as at a start: calls and pushes go on). The unlock opens the messages
   * as after any close. What came of it is read from the store, not from
   * the answers (a lock not answered in time may still be carried out):
   * still open, it is shut again at a later look; without its call tier,
   * that is opened at the next one ([openCalls]).
   */
  private fun shut(app: Context) {
    Log.i(TAG, "the messages were held open too long after the hour: the store shut, its call tier opened again")
    val request = DeviceUnlock.Request { module, method, args -> NativeCalls.requestOrError(module, method, args) }
    val reply = NativeCalls.requestOrError("storage", "lock", "{}")
    if (reply.contains("\"error\"")) Log.w(TAG, "storage lock: $reply")
    val err = DeviceUnlock.open(app, request)
    if (err.isNotEmpty()) Log.w(TAG, "the call tier did not open again: $err")
    callsShut = true
    when (val status = DeviceUnlock.answer(NativeCalls.requestOrError("storage", "status", "{}"))) {
      "call" -> heldOver(app)
      "locked" -> {
        toldShut(app)
        heldTries = 0
        holdOn(app)
      }
      else -> {
        Log.w(TAG, "the messages are not shut yet: ${(status as? DeviceUnlock.Failed)?.error ?: status}")
        holdOn(app)
      }
    }
  }

  /** On the worker: the store found closed after a [shut] that did not end well; its call tier opened if it is not. */
  private fun openCalls(app: Context) {
    toldShut(app)
    if (DeviceUnlock.answer(NativeCalls.requestOrError("storage", "status", "{}")) == "locked") {
      val err = DeviceUnlock.open(app) { module, method, args -> NativeCalls.requestOrError(module, method, args) }
      if (err.isNotEmpty()) {
        Log.w(TAG, "the call tier did not open again: $err")
        return holdOn(app)
      }
    }
    heldOver(app)
  }

  /** On the worker: [shut] is done, the call tier open. */
  private fun heldOver(app: Context) {
    toldShut(app)
    callsShut = false
    heldSince = null
  }

  /** The messages are shut: the notices and the page told, once for each hold. */
  private fun toldShut(app: Context) {
    if (shutTold) return
    shutTold = true
    closeHeld = false
    // libtacky says `main` only of its own close; here the notices and the page are told.
    LiveNotices.closed(app)
    MainActivity.page?.page("window.__anotherMessagesShut && window.__anotherMessagesShut()")
  }

  /** The close at the hour's end; whether the messages are still open after it, held back or refused. */
  private fun lockNowOver(app: Context): Boolean {
    // Closed for the lock already (the screen off again before an unlock).
    if (Relock.closedForLock) return false
    val info = DeviceUnlock.answer(NativeCalls.requestOrError("storage", "info", "{}"))
    if (info is JSONObject && (info.optString("status") != "unlocked" || !DeviceUnlock.isSplit(info))) return false
    val silent = Relock.held()
    if (silent) Relock.closedForLock = true
    else {
      fingerprintCloses++
      Log.i(TAG, "the phone locked with no copy of the messages' key: they close for the fingerprint")
    }
    val reply = close(app, CLOSE, if (silent) "relock" else "fingerprint", flush = true, forLock = true)
    return heldBack(reply) || reply.contains("\"error\"")
  }

  /** On the worker: whether there is a tier the hour's end would close; true where the store does not say. */
  private fun closable(): Boolean {
    val info = DeviceUnlock.answer(NativeCalls.requestOrError("storage", "info", "{}")) as? JSONObject ?: return true
    return info.optString("status") == "unlocked" && DeviceUnlock.isSplit(info)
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
      if (step != Step.CLOSE) return
      val mayFreeze = shown.isEmpty() && !ConnectedService.running && !CallService.running && !GroupCallService.running
      LockHour.begin(lockedAt(LockHour.clock(), lastHere, mayFreeze))
      // On the worker, where it sees the store as any reopen under way leaves it.
      worker.execute {
        if (LockHour.due()) lock(app)
        else if (LockHour.since != null && !LockHour.over() && closable()) LockHour.arm(app)
      }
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
  private fun close(context: Context, args: String, kind: String, flush: Boolean, held: Boolean = true, tell: Boolean = false, forLock: Boolean = false): String {
    Log.i(TAG, "the messages close (${kind.ifEmpty { "for good" }})")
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
    return reply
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
