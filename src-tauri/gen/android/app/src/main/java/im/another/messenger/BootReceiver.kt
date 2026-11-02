package im.another.messenger

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * "Stay connected" after a reboot or an update of this app (the shell audit
 * of 2026-11-02, android-5): either one left the service down until the
 * user opened the app, and with no push distributor nothing arrived until
 * then. BOOT_COMPLETED and MY_PACKAGE_REPLACED start the service when the
 * user asked for it (Background.startsOn); the service, finding no
 * activity, connects through the headless backend (ConnectedService). The
 * phone is past its first unlock by then (this app is not direct-boot
 * aware), so the device's key can open the store as a push's run does,
 * and a split store opens to the call tier only, sealed.
 */
class BootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent?) {
    val app = context.applicationContext
    if (!Background.startsOn(intent?.action, ConnectedService.wanted(app))) return
    Log.i(ConnectedService.TAG, "${intent?.action}: starting the connected service")
    try {
      ConnectedService.start(app)
    } catch (e: Exception) {
      // The system refused the start from here after all: the next time the
      // app is opened, its resume starts the service as before.
      Log.w(ConnectedService.TAG, "no start from ${intent?.action}: $e")
    }
  }
}
