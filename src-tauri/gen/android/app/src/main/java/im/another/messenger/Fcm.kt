package im.another.messenger

import android.content.Context
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailabilityLight
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.messaging.FirebaseMessaging

/**
 * Google push: Firebase's token for apushd's FCM module (the one its disco
 * names, state/push.ts FCM_NS). Nothing of Firebase runs otherwise: the
 * manifest takes out the provider that starts it with every process
 * (FirebaseInitProvider), and [start] starts it only while Google push is
 * the way pushes come (PushServiceImpl.viaGoogle) -- when the page registers
 * ([fetch]), and as a push or a new token comes into a process of its own
 * (FcmService). Starting it with the automatic token on, which [fetch]
 * turns on and [stop] off, also renews a token that needs it
 * (FcmService.onNewToken).
 */
object Fcm {
  /**
   * Whether Google push can be used: Play services there, and this apk built
   * with the Firebase project's file (app/build.gradle.kts). Asks the phone
   * alone, never the network. One being updated by the store is there.
   */
  fun available(context: Context): Boolean =
    FirebaseOptions.fromResource(context) != null &&
      GoogleApiAvailabilityLight.getInstance().isGooglePlayServicesAvailable(context).let {
        it == ConnectionResult.SUCCESS || it == ConnectionResult.SERVICE_UPDATING
      }

  /** Whether Firebase runs in this process. */
  fun started(context: Context): Boolean = FirebaseApp.getApps(context).isNotEmpty()

  /** Firebase, while Google push is the way; whether it runs now. */
  fun start(context: Context): Boolean {
    if (!PushServiceImpl.viaGoogle(context)) return false
    return started(context) || FirebaseApp.initializeApp(context.applicationContext) != null
  }

  /** The token, to PushServiceImpl.fcmToken (or why not, to fcmFailed). */
  fun fetch(context: Context) {
    val app = context.applicationContext
    if (!start(app)) return PushServiceImpl.fcmFailed("Google push cannot be used here")
    val fm = FirebaseMessaging.getInstance()
    fm.isAutoInitEnabled = true
    fm.token.addOnCompleteListener { task ->
      val token = if (task.isSuccessful) task.result else null
      if (token.isNullOrEmpty()) PushServiceImpl.fcmFailed(task.exception?.message ?: "FCM gave no token")
      else PushServiceImpl.fcmToken(app, token)
    }
  }

  /**
   * Google push is no longer the way: the token deleted and the renewal
   * off, then Firebase itself closed, unless it is the way again by then.
   * Where no token was ever had and Firebase does not run there is nothing
   * to stop, and it is not started for that.
   */
  fun stop(context: Context) {
    val app = context.applicationContext ?: context
    val had = !PushServiceImpl.fcmPrefs(app).getString("token", "").isNullOrEmpty()
    if (!started(app) && !had) return
    if (!started(app) && (!available(app) || FirebaseApp.initializeApp(app) == null)) return
    val firebase = FirebaseApp.getInstance()
    val fm = FirebaseMessaging.getInstance()
    fm.isAutoInitEnabled = false
    fm.deleteToken().addOnCompleteListener {
      if (PushServiceImpl.viaGoogle(app)) return@addOnCompleteListener
      runCatching { firebase.delete() }
      PushLog.say("FCM: the token deleted, Firebase closed")
    }
  }
}
