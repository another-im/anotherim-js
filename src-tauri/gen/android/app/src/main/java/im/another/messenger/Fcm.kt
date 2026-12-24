package im.another.messenger

import android.content.Context
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailabilityLight
import com.google.firebase.messaging.FirebaseMessaging

/**
 * FCM in the gms build: Firebase's token for apushd's FCM module (the one
 * its disco names, state/push.ts FCM_NS), taken only when PushRoute picks FCM (no distributor installed,
 * Play services there, and the reader picked Google's push). The manifest turns Firebase's automatic token off,
 * so a phone that pushes through a distributor never registers with Google
 * at all; [fetch] turns it on, which also keeps the token renewed
 * (FcmService.onNewToken), and [stop] off again.
 */
object Fcm {
  fun available(context: Context): Boolean =
    GoogleApiAvailabilityLight.getInstance().isGooglePlayServicesAvailable(context) == ConnectionResult.SUCCESS

  /** The token, to PushServiceImpl.fcmToken (or why not, to fcmFailed). */
  fun fetch(context: Context) {
    val app = context.applicationContext
    val fm = FirebaseMessaging.getInstance()
    fm.isAutoInitEnabled = true
    fm.token.addOnCompleteListener { task ->
      val token = if (task.isSuccessful) task.result else null
      if (token.isNullOrEmpty()) PushServiceImpl.fcmFailed(task.exception?.message ?: "FCM gave no token")
      else PushServiceImpl.fcmToken(app, token)
    }
  }

  fun stop(context: Context) {
    if (!available(context)) return
    val fm = FirebaseMessaging.getInstance()
    fm.isAutoInitEnabled = false
    fm.deleteToken()
  }
}
