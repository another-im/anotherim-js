package im.another.messenger

import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.util.Log
import java.util.concurrent.Executors

/**
 * When the messages' tier closes again (the user, 2026-10-27: "If Android
 * protects - let's act like Kraken app. While it is "Open" - shown in
 * Recents - it opens without fprint. When it closes - i.e. swipe from
 * recents or killed - needs fprint too").
 *
 * The messages' tier of the store opens with K2, which PresenceUnlock.kt
 * releases only through BiometricPrompt, at the app's start (the page's
 * storage gate, `open-main`). From then on it stays open while the app's
 * task lives: through the screen going off, the phone locking and any time
 * in the background, with every account connected in full, so what comes
 * is stored readable as at any other time and coming back asks nothing.
 * What protects the open messages meanwhile is the phone's own secure
 * screen lock; the recents thumbnail shows nothing where screenshot
 * protection is on (FLAG_SECURE, state/screen-protect.ts).
 *
 * It closes (`storage close_main`: the stores of the messages shut, K2
 * dropped from memory, every account connected again in its call tier,
 * where what comes is sealed for the main tier and the archive is walked
 * for what the server kept) when:
 * - the task goes: swiped from Recents (Service.onTaskRemoved of the
 *   connected or the call service, the activity finishing for good), or,
 *   where neither was heard, a fresh window in a process whose earlier
 *   one is gone ([freshTask]), before its page shows anything;
 * - the person asks (the page's "Lock now", the bridge's lockNow);
 * - the phone's biometrics change while it is open (EnrolmentProbe: a key
 *   the Keystore invalidates when a fingerprint or face is enrolled or
 *   removed, looked at as the activity comes to the front and the phone
 *   is unlocked);
 * - on a phone with no secure screen lock, as the app leaves the
 *   foreground (onStop): nothing else stands between the open messages
 *   and whoever holds the phone. Not for an activity the app started
 *   itself (a file picker, the camera: [launchedOwn]).
 * A process that dies (killed, a reboot) loses K2 with its memory: nothing
 * of it is kept anywhere but sealed under the Keystore key that only a
 * BiometricPrompt of the app's own opens, and the next start's gate asks
 * for it. A close libtacky holds back for a call or a transfer under way
 * it carries out by itself once that ends.
 *
 * What the Keystore itself enforces, whatever this process does: K2's
 * sealing key (PresenceUnlock.KeystoreSealer) needs a fresh
 * BiometricPrompt for every use and `setUnlockedDeviceRequired(true)`,
 * so behind the lock screen not even this live process can unwrap K2 again;
 * K1 (DeviceUnlock) has neither, on purpose, so calls and the push job's
 * call tier work over the lock screen. While the tier is open its keys are
 * in libtacky's memory, which no Keystore flag reaches: there the phone's
 * secure lock screen (and Android's process isolation) is the guard.
 *
 * Before this (2026-10-25 to 2026-10-27) the tier closed whenever the
 * phone locked, from 2026-10-27 a minute after the screen went off over a
 * secure keyguard (the "grace"), and every fingerprint unlock of the phone
 * was followed by the app's own prompt.
 *
 * The screen going off over a secure keyguard still seals the chats'
 * notices that show messages (ShellNotifications.sealAll; the audit of
 * 2026-10-26, finding 3): the lock screen never shows a message's words.
 * A call answered over the lock screen while the messages are open goes on
 * behind the keyguard with its notice (MainActivity.overLockForCall:
 * never the window over a lock with the tier open, [showsOverLock]).
 *
 * Registered once per process on the application context, from the
 * activity's creation. The requests go off the main thread
 * (NativeCalls.request blocks until the backend answers).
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
  @Volatile private var hadActivity = false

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

  /** Whether the app's window may show over the keyguard: for a call, and only while the messages' tier is closed. */
  fun showsOverLock(inCall: Boolean, mainOpen: Boolean): Boolean = inCall && !mainOpen

  /** How long the window over the keyguard waits before it asks the store's status again (MainActivity.overLockForCall). */
  const val REASK_MS = 2_000L

  /**
   * Whether the messages are open, from a `storage status` reply: true for
   * everything but `call` and `locked` -- `unlocked`, and as well
   * `plaintext`, `pending-*` (the audit of 2026-10-27, finding 1): a store
   * that is not split, or not encrypted at all, has no tier closed, and
   * once the gate opened it the page is the whole app. null where the
   * backend gave no status (not up yet, an error): not open, and to be
   * asked again.
   */
  fun isOpen(reply: String): Boolean? {
    val status = DeviceUnlock.answer(reply) as? String ?: return null
    return status != "call" && status != "locked"
  }

  /**
   * Whether the messages are open ([isOpen]), told to [then] from the
   * worker thread; no answer counts as closed: the window then stays over
   * the keyguard, and MainActivity asks again while the call is up.
   */
  fun mainOpen(then: (Boolean) -> Unit) {
    worker.execute {
      val reply = NativeCalls.requestOrError("storage", "status", "{}")
      then(isOpen(reply) == true)
    }
  }

  fun watch(context: Context) {
    if (watching) return
    watching = true
    val app = context.applicationContext
    val filter = IntentFilter().apply {
      addAction(Intent.ACTION_SCREEN_OFF)
      addAction(Intent.ACTION_USER_PRESENT)
    }
    // System broadcasts: no export flag needed, and none other reach it.
    app.registerReceiver(object : BroadcastReceiver() {
      override fun onReceive(ctx: Context, intent: Intent) {
        when (intent.action) {
          Intent.ACTION_SCREEN_OFF -> {
            // The lock screen never shows a message's words (header).
            if (secure(ctx)) ShellNotifications.sealAll(ctx)
            // The keyguard may lock while the screen is off: not over it with the tier open.
            if (CallsShell.get(ctx).coordinator.hasCalls()) MainActivity.page?.overLockForCall()
          }
          Intent.ACTION_USER_PRESENT -> {
            ShellNotifications.present()
            checkEnrolment(ctx)
          }
          else -> Unit
        }
      }
    }, filter)
  }

  private fun secure(context: Context): Boolean =
    context.getSystemService(KeyguardManager::class.java)?.isDeviceSecure == true

  /**
   * MainActivity.onCreate: a fresh window in a process that had one closes
   * the messages ([freshTask]) before the page can show them.
   */
  fun created(context: Context, restored: Boolean) {
    val before = hadActivity
    hadActivity = true
    if (freshTask(before, restored)) {
      Log.i(TAG, "a new window after the task was gone: the messages close")
      onEvent(context, Event.TASK_REMOVED)
    }
  }

  /** The activity came to the front (MainActivity.onResume). */
  fun front(context: Context) {
    launchedOwn = false
    onEvent(context, Event.FRONT)
    checkEnrolment(context)
  }

  /** The activity left the foreground (MainActivity.onStop). */
  fun background(context: Context) {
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

  /** The biometrics changed since the probe was made (EnrolmentProbe): closed, and the probe made again. */
  fun checkEnrolment(context: Context) {
    val app = context.applicationContext
    // No secure lock screen: no biometric to change, and the messages close as the app leaves anyway.
    if (!secure(app)) return
    worker.execute {
      if (EnrolmentProbe.changed(app)) {
        Log.i(TAG, "the phone's biometrics changed: the messages close")
        onEvent(app, Event.ENROLMENT_CHANGED)
      }
    }
  }

  private fun onEvent(context: Context, event: Event) {
    val step = decide(event, secure(context), closedAway, launchedOwn)
    when (event) {
      Event.FRONT -> closedAway = false
      Event.BACKGROUND -> closedAway = step == Step.CLOSE
      else -> Unit
    }
    when (step) {
      Step.NONE -> Unit
      Step.CLOSE -> send(context, CLOSE)
      Step.CANCEL -> send(context, CANCEL)
    }
  }

  private fun send(context: Context, args: String) {
    if (args == CLOSE) {
      ShellNotifications.sealAll(context)
      MainActivity.page?.page("window.__anotherDeviceLocked && window.__anotherDeviceLocked()")
    }
    worker.execute {
      val reply = NativeCalls.requestOrError("storage", "close_main", args)
      if (reply.contains("\"error\"")) Log.i(TAG, "storage close_main $args: $reply")
    }
  }
}
