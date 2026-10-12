package im.another.messenger

import android.content.Context

/**
 * FCM in the free build: there is none. This build carries no Google code
 * (no Firebase, no Play services), so it stays installable from F-Droid, and
 * PushRoute never picks FCM here: a distributor, or the "connected" service.
 * The gms build's Fcm.kt, in src/gms, is the real one.
 */
object Fcm {
  fun available(context: Context): Boolean = false

  fun fetch(context: Context) = PushServiceImpl.fcmFailed("this build has no Google services")

  fun stop(context: Context) {}
}
