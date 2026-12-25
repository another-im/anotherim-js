package im.another.messenger

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

/**
 * Google push's service: apushd's high-priority data messages
 * (push/fcm: `apushEncrypted`, `apushKind`) and Firebase's new tokens. A
 * push goes the UnifiedPush push's way from the body on
 * (PushServiceImpl.deliver: the summary opened with the same key, a call
 * rung, the connect-on-push job or the summary); a high-priority message
 * may start that job from the background. A new token is kept and the
 * page registers again (PushServiceImpl.fcmToken).
 */
class FcmService : FirebaseMessagingService() {
  /**
   * A push or a new token may start the process, with nothing of ours run
   * before it: Firebase started here renews the token if it needs it. The
   * push itself needs no Firebase, so one that comes when Google push is no
   * longer the way is delivered all the same.
   */
  override fun onCreate() {
    super.onCreate()
    runCatching { Fcm.start(this) }.onFailure { PushLog.warn("fcm: Firebase did not start: $it") }
  }

  override fun onMessageReceived(message: RemoteMessage) {
    // That one came, its kind and whether it is sealed: never what it says.
    val data = message.data
    PushServiceImpl.heard(this)
    PushLog.say("fcm: received, kind ${data["apushKind"]?.ifEmpty { null } ?: "-"}, enc ${!data["apushEncrypted"].isNullOrEmpty()}, priority ${message.priority}")
    // A wake (apushd's keepalive for a session the server holds): nothing
    // to show, but the backend that should hold that session looks at it.
    // One with an envelope may be for the encrypted rooms on mentions only: deliver opens it.
    val body = PushRoute.fcmBody(data) ?: PushRoute.wakeBody(data) ?: return PushServiceImpl.wake(this)
    PushServiceImpl.deliver(this, body, fcm = true, sentAt = message.sentTime)
  }

  /**
   * FCM dropped messages it held for this phone (over 100 pending while it
   * was away, or past their time to live): a catch-up fetches them (H7).
   */
  override fun onDeletedMessages() {
    PushLog.say("fcm: messages were dropped on the way")
    PushServiceImpl.heard(this)
    PushServiceImpl.missed(this)
  }

  override fun onNewToken(token: String) {
    PushServiceImpl.fcmToken(this, token)
  }
}
