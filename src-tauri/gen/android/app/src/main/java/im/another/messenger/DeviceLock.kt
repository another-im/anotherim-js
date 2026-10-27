package im.another.messenger

import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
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
 * the nearest word and the safe side of it. Not:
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

  /**
   * Whether the screen going off closes the messages: a secure keyguard,
   * and no call up -- or a call up and the keyguard locked already, which
   * the proximity sensor never does.
   */
  fun closesOnScreenOff(secure: Boolean, inCall: Boolean, keyguardLocked: Boolean = false): Boolean =
    secure && (!inCall || keyguardLocked)

  /** What to ask libtacky for an intent's action; null for none. */
  fun requestFor(action: String?, secure: Boolean, inCall: Boolean, keyguardLocked: Boolean = false): String? =
    when (action) {
      Intent.ACTION_SCREEN_OFF -> if (closesOnScreenOff(secure, inCall, keyguardLocked)) CLOSE else null
      // The screen back on during a call over a locked keyguard: the phone
      // was locked while the screen was off, not just held to an ear.
      Intent.ACTION_SCREEN_ON -> if (secure && inCall && keyguardLocked) CLOSE else null
      Intent.ACTION_USER_PRESENT -> CANCEL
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
        val km = ctx.getSystemService(KeyguardManager::class.java)
        val secure = km?.isDeviceSecure == true
        val inCall = CallsShell.get(ctx).coordinator.hasCalls()
        // The keyguard may lock while the screen is off: not over it with the tier open.
        if (inCall && intent.action == Intent.ACTION_SCREEN_OFF) MainActivity.page?.overLockForCall()
        if (intent.action == Intent.ACTION_USER_PRESENT) ShellNotifications.present()
        val args = requestFor(intent.action, secure, inCall, km?.isKeyguardLocked == true) ?: return
        send(ctx, args)
      }
    }, filter)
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
    if (km.isDeviceSecure && km.isKeyguardLocked) send(context, CLOSE)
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
