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
 * - while a call is up (CallCoordinator.hasCalls): the proximity sensor
 *   turns the screen off at every ear, and a close held back until the call
 *   ended would lock the messages in front of the person who just hung up.
 *   A phone locked during a call keeps them open until it next locks.
 * A close libtacky holds back for a transfer under way it carries out as
 * soon as that ends; the phone unlocked first (ACTION_USER_PRESENT) calls
 * it off: the person is back.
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

  /** Whether the screen going off closes the messages: a secure keyguard, and no call up. */
  fun closesOnScreenOff(secure: Boolean, inCall: Boolean): Boolean = secure && !inCall

  /** What to ask libtacky for an intent's action; null for none. */
  fun requestFor(action: String?, secure: Boolean, inCall: Boolean): String? =
    when (action) {
      Intent.ACTION_SCREEN_OFF -> if (closesOnScreenOff(secure, inCall)) CLOSE else null
      Intent.ACTION_USER_PRESENT -> CANCEL
      else -> null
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
        val secure = ctx.getSystemService(KeyguardManager::class.java)?.isDeviceSecure == true
        val inCall = CallsShell.get(ctx).coordinator.hasCalls()
        val args = requestFor(intent.action, secure, inCall) ?: return
        if (args == CLOSE) MainActivity.page?.page("window.__anotherDeviceLocked && window.__anotherDeviceLocked()")
        worker.execute {
          val reply = NativeCalls.requestOrError("storage", "close_main", args)
          if (reply.contains("\"error\"")) Log.i(TAG, "storage close_main $args: $reply")
        }
      }
    }, filter)
  }
}
