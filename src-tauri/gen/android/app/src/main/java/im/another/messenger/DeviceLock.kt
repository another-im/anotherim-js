package im.another.messenger

import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import java.util.concurrent.Executors

/**
 * The messages lock with the phone (the user, 2026-10-25: "cold start -
 * fingerprint", like the Kraken app, then "When the app starts - its
 * required. When the phone locks - I guess it's required too"). There is no
 * app lock of the page's own any more: the messages' tier of the store opens
 * with K2, which PresenceUnlock.kt releases only through BiometricPrompt,
 * at every start (the page's storage gate, `open-main`) -- and here, when
 * the phone locks, the shell asks libtacky to close that tier again
 * (`storage close_main`): the stores of the messages shut and K2 dropped,
 * the accounts kept connected in the call tier, so a call still rings over
 * the lock screen, and what arrives meanwhile kept sealed for the main tier
 * and filed when it opens again. The page reloads on libtacky's `storage
 * <Locked> -reason main`, and its gate puts the prompt up once the activity
 * is in front with the phone unlocked; `__anotherDeviceLocked` arms that
 * prompt again where the tier was closed already. Switching away from the
 * app and back asks nothing.
 *
 * "Locks" is the screen going off over a secure keyguard
 * (ACTION_SCREEN_OFF with KeyguardManager.isDeviceSecure): Android tells
 * no app the moment the keyguard itself locks, which a "lock after 30 s"
 * setting may put after the screen went dark, so the screen going off is
 * the nearest word and the safe side of it.
 *
 * Not at once, though (the user, 2026-10-27: "I should use fingerprint
 * twice ... we should lock the app db only after some time passed after
 * screen lock event"): K2 is sealed under a per-use Keystore key
 * (PresenceUnlock: `setUserAuthenticationParameters(0, ...)`), which only a
 * BiometricPrompt of the app's own can authorise, never the fingerprint
 * that unlocked the phone; so a tier closed at the screen going off asked
 * for a second fingerprint right after the first. The close now waits
 * [graceMs] (60 s) after the screen went off and is called off when the
 * person is back first: the phone unlocked (ACTION_USER_PRESENT), or the
 * screen on again over a keyguard that never locked. An unlock within the
 * grace finds the chats as they were, with nothing to re-open; past it the
 * tier closes (a screen still dark then is closed whether or not its
 * keyguard has locked yet, as the screen going off always closed it) and
 * the next unlock asks for K2 once, as before. The timer
 * (a main-looper Handler) does not run while the CPU sleeps, so the screen
 * coming on over the locked keyguard closes the tier right away when the
 * grace is over, before anyone can unlock. The notices are sealed at once
 * as the screen goes off, not at the close: what the lock screen shows is
 * private from the first second. The trade-off: for up to [graceMs] after
 * the screen went off the messages' stores stay open in memory behind the
 * keyguard, and a call answered over the lock screen in
 * that minute goes on behind the keyguard with its notice instead of over
 * it (MainActivity.overLockForCall: never the window over a lock with the
 * tier open). Not:
 * - on a phone with no secure screen lock, whose K2 is released without a
 *   prompt (PresenceUnlock.hardware false): nothing would ask for it again;
 * - at the screen going off while a call is up (CallCoordinator.hasCalls):
 *   the proximity sensor turns the screen off at every ear, and a close
 *   held back until the call ended would lock the messages in front of the
 *   person who just hung up. The proximity sensor never locks the keyguard,
 *   though, so during a call the keyguard is the word (the audit of
 *   2026-10-26, finding 4): locked already as the screen goes off (a power
 *   button that locks at once), or locked as the screen comes on again
 *   (ACTION_SCREEN_ON), it closes them as any lock does. libtacky holds
 *   that close until the call has ended (close_main refuses to drop the
 *   clients a call runs on), and meanwhile the window is not shown over
 *   the keyguard while the tier is open (MainActivity.overLockForCall,
 *   [showsOverLock]): the call goes on behind the lock screen with its
 *   notice, the chats stay behind the phone's own lock.
 * A close libtacky holds back for a transfer or a call under way it carries
 * out as soon as that ends; the phone unlocked first (ACTION_USER_PRESENT)
 * calls it off: the person is back.
 *
 * At every close the chats' notices that show messages are sealed
 * (ShellNotifications.sealAll; the audit of 2026-10-26, finding 3): the
 * words read before the lock do not stay on the lock screen.
 *
 * Registered once per process on the application context, from the
 * activity's creation, so it outlives the activity while the backend runs
 * on (the background service); a process started by a push alone has only
 * the call tier open and nothing to close. The requests go off the main
 * thread (NativeCalls.request blocks until the backend answers).
 */
object DeviceLock {
  private const val TAG = "anotherim"

  /** `storage close_main`'s arguments: close now (or once a transfer ends), or call a held close off. */
  const val CLOSE = "{}"
  const val CANCEL = "{\"cancel\":true}"

  @Volatile private var watching = false
  private val worker = Executors.newSingleThreadExecutor { r -> Thread(r, "anotherim-device-lock").apply { isDaemon = true } }

  /** How long the messages stay open after the screen went off over a secure keyguard (see the header). */
  const val GRACE_MS = 60_000L

  @Volatile var graceMs = GRACE_MS

  /** The internal action of the grace's timer, for [decide]. */
  const val GRACE_OVER = "im.another.messenger.GRACE_OVER"

  /**
   * When ([SystemClock.elapsedRealtime], which counts deep sleep) the screen
   * went off with a close to follow; null when none is waiting.
   */
  @Volatile private var pendingSince: Long? = null

  /** The grace's timer, while one runs. */
  @Volatile private var timer: Pair<Handler, Runnable>? = null

  /** What one broadcast (or the grace's timer) asks of the shell. */
  enum class Step {
    /** Nothing. */
    NONE,

    /** The screen went off: seal the notices now, close the tier once the grace is over. */
    ARM,

    /** The person is back before the close: the waiting close is dropped, libtacky asked nothing. */
    DISARM,

    /** `storage close_main {}`, now. */
    CLOSE,

    /** `storage close_main {cancel}`: the phone unlocked, a held close is called off. */
    CANCEL,
  }

  /**
   * Whether the screen going off closes the messages: a secure keyguard,
   * and no call up (after the grace, [decide]'s ARM) -- or a call up and
   * the keyguard locked already, which the proximity sensor never does (at
   * once).
   */
  fun closesOnScreenOff(secure: Boolean, inCall: Boolean, keyguardLocked: Boolean = false): Boolean =
    secure && (!inCall || keyguardLocked)

  /**
   * The step for an intent's action (or [GRACE_OVER]) at [now], given
   * when the screen went off with a close waiting ([since], null for none)
   * and whether the screen is on ([interactive], PowerManager's word).
   * Pure: [onEvent] keeps [pendingSince] by its answer.
   */
  fun decide(
    action: String?, secure: Boolean, inCall: Boolean, keyguardLocked: Boolean, since: Long?, now: Long,
    interactive: Boolean = false, grace: Long = graceMs,
  ): Step {
    val over = since != null && now - since >= grace
    return when (action) {
      Intent.ACTION_SCREEN_OFF -> when {
        !secure -> if (since == null) Step.NONE else Step.DISARM
        // During a call the keyguard is the word, as before: the ear turns
        // the screen off, a locked keyguard closes them now (held by
        // libtacky until the call ends).
        inCall -> if (keyguardLocked) Step.CLOSE else Step.NONE
        else -> Step.ARM
      }
      Intent.ACTION_SCREEN_ON -> when {
        secure && inCall && keyguardLocked -> Step.CLOSE
        since == null -> Step.NONE
        // On again before the keyguard locked: the person never left.
        !keyguardLocked -> Step.DISARM
        // The timer slept with the CPU: closed before anyone can unlock.
        over && secure -> Step.CLOSE
        else -> Step.NONE
      }
      Intent.ACTION_USER_PRESENT -> Step.CANCEL
      GRACE_OVER -> when {
        since == null || !over -> Step.NONE
        !secure -> Step.DISARM
        // Still dark, or back on over the lock: closed. A screen still off
        // over a keyguard set to lock later is closed too, as the screen
        // going off always did: nothing tells an app when it locks.
        keyguardLocked || !interactive -> Step.CLOSE
        // On and unlocked (the screen-on broadcast should have said so).
        else -> Step.DISARM
      }
      else -> Step.NONE
    }
  }

  /** What to ask libtacky for an intent's action right now; null for none (an ARM asks later). */
  fun requestFor(action: String?, secure: Boolean, inCall: Boolean, keyguardLocked: Boolean = false): String? =
    when (decide(action, secure, inCall, keyguardLocked, null, 0)) {
      Step.CLOSE -> CLOSE
      Step.CANCEL -> CANCEL
      else -> null
    }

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
      addAction(Intent.ACTION_SCREEN_ON)
      addAction(Intent.ACTION_USER_PRESENT)
    }
    // System broadcasts: no export flag needed, and none other reach it.
    app.registerReceiver(object : BroadcastReceiver() {
      override fun onReceive(ctx: Context, intent: Intent) {
        val inCall = CallsShell.get(ctx).coordinator.hasCalls()
        // The keyguard may lock while the screen is off: not over it with the tier open.
        if (inCall && intent.action == Intent.ACTION_SCREEN_OFF) MainActivity.page?.overLockForCall()
        if (intent.action == Intent.ACTION_USER_PRESENT) ShellNotifications.present()
        onEvent(ctx, intent.action, inCall)
      }
    }, filter)
  }

  /** One broadcast, or the grace's timer: the step [decide] gives, carried out. */
  private fun onEvent(context: Context, action: String?, inCall: Boolean) {
    val km = context.getSystemService(KeyguardManager::class.java)
    val now = SystemClock.elapsedRealtime()
    val since = pendingSince
    val interactive = context.getSystemService(PowerManager::class.java)?.isInteractive != false
    when (decide(action, km?.isDeviceSecure == true, inCall, km?.isKeyguardLocked == true, since, now, interactive)) {
      Step.NONE -> Unit
      Step.ARM -> {
        // The lock screen private from the first second; the close later.
        ShellNotifications.sealAll(context)
        if (since == null) {
          pendingSince = now
          val app = context.applicationContext
          val handler = Handler(Looper.getMainLooper())
          val run = Runnable { onEvent(app, GRACE_OVER, CallsShell.get(app).coordinator.hasCalls()) }
          timer = handler to run
          handler.postDelayed(run, graceMs)
        }
      }
      Step.DISARM -> disarm()
      Step.CLOSE -> {
        disarm()
        send(context, CLOSE)
      }
      Step.CANCEL -> {
        disarm()
        send(context, CANCEL)
      }
    }
  }

  private fun disarm() {
    pendingSince = null
    timer?.let { (h, r) -> h.removeCallbacks(r) }
    timer = null
  }

  /**
   * The last call over (MainActivity's calls listener): a phone that was
   * locked during it, and whose screen never came on over the keyguard
   * since, closes the messages now. libtacky's held close, when one was
   * asked for, has done so already; asking again is answered "closed".
   */
  fun callsOver(context: Context) {
    if (!watching) return
    val km = context.getSystemService(KeyguardManager::class.java) ?: return
    if (km.isDeviceSecure && km.isKeyguardLocked) {
      disarm()
      send(context, CLOSE)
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
