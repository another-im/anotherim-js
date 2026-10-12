package im.another.messenger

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
    val body = PushRoute.fcmBody(message.data) ?: return
    PushServiceImpl.deliver(this, body)
  }

  override fun onNewToken(token: String) {
    PushServiceImpl.fcmToken(this, token)
  }
}
