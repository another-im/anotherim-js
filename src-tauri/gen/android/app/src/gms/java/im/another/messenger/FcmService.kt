package im.another.messenger

import android.util.Log
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

/**
 * The gms build's FCM service: apushd's high-priority data messages
 * (push/fcm: `apushEncrypted`, `apushKind`) and Firebase's new tokens. A
 * push goes the UnifiedPush push's way from the body on
 * (PushServiceImpl.deliver: the summary opened with the same key, a call
 * rung, the connect-on-push job or the summary); a high-priority message
 * may start that job from the background. A new token is kept and the
 * page registers again (PushServiceImpl.fcmToken).
 */
class FcmService : FirebaseMessagingService() {
  override fun onMessageReceived(message: RemoteMessage) {
    // That one came, its kind and whether it is sealed: never what it says.
    val data = message.data
    Log.i(PushServiceImpl.TAG, "fcm: received, kind ${data["apushKind"]?.ifEmpty { null } ?: "-"}, enc ${!data["apushEncrypted"].isNullOrEmpty()}, priority ${message.priority}")
    // A wake (apushd's keepalive for a session the server holds): nothing
    // to show, but the backend that should hold that session looks at it.
    val body = PushRoute.fcmBody(data) ?: return PushServiceImpl.wake(this)
    PushServiceImpl.deliver(this, body, fcm = true)
  }

  override fun onNewToken(token: String) {
    PushServiceImpl.fcmToken(this, token)
  }
}
