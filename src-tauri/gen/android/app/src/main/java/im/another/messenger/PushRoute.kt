package im.another.messenger

import org.json.JSONObject

/**
 * Which way the server's pushes reach this phone, apart from Android so the
 * JVM tests can read it (PushRouteTest). In order:
 *
 * 1. **UnifiedPush**, through the distributor PushRegistration.pick
 *    settles on, or the one the reader is asked to pick: the user's own
 *    choice of carrier, in either build (PushServiceImpl);
 * 2. **FCM**, in the gms build where Google Play services are there and
 *    the reader picked Google's push (`google`, the delivery step's "Use
 *    Google push"; never picked for them) (Fcm.kt, FcmService.kt): the module apushd's disco names under
 *    `https://ns.another.im/push/fcm/0`, which the page finds (state/push.ts FCM_NS);
 *    a server whose apushd names none is no service, and the page offers
 *    the "connected" service as for 3;
 * 3. **none**: nothing wakes the app, and the page offers the "connected"
 *    service instead (ConnectedService, docs/delivery.md).
 *
 * The free build has no Google code at all, so for it 2 never holds.
 */
object PushRoute {
  enum class Way(val word: String) { UNIFIEDPUSH("unifiedpush"), FCM("fcm"), NONE("") }

  fun choose(pick: PushRegistration.Pick): Way = when (pick) {
    is PushRegistration.Pick.Use, is PushRegistration.Pick.Ask -> Way.UNIFIEDPUSH
    PushRegistration.Pick.Google -> Way.FCM
    PushRegistration.Pick.None -> Way.NONE
  }

  /**
   * Whether Google's push is there to pick: Play services, and no
   * distributor settled on, which would win (one to be picked among
   * several, or only chat apps' ones, leaves Google's offered beside them).
   */
  fun googleOffered(pick: PushRegistration.Pick, playServices: Boolean): Boolean = playServices && pick !is PushRegistration.Pick.Use

  /**
   * Whether pushes go through Google by themselves once the distributor in
   * use is gone (uninstalled; forge #267): the build has Google's push and
   * Play services are there ([play]), nothing else is left to take over
   * ([left] is [PushRegistration.Pick.None]: no other push app, so this is
   * not a choice between Google and a distributor), the gone one was not
   * the reader's own pick ([picked]), they never turned Google's push off
   * ([declined]), and push is on (not [off]). Otherwise they are asked, as
   * before.
   */
  fun fallBackToGoogle(left: PushRegistration.Pick, play: Boolean, picked: Boolean, declined: Boolean, off: Boolean): Boolean =
    left == PushRegistration.Pick.None && play && !picked && !declined && !off

  /**
   * An FCM data message (apushd's push/fcm: `apushEncrypted`, and
   * `apushKind` `voip` for a call, `wake` for the server's keepalive, `read`
   * for a chat read on another device, `callend` for a call answered or
   * declined elsewhere or given up by its caller) as the body a UnifiedPush push
   * decrypts to (`{"v":2,"kind","t","enc"}`), which PushCrypto.open reads.
   * The tag is apushd's `apushTag` where the registration gave one (the
   * public App Server's contentless push for an account on another server,
   * whose summary is not sealed and names no account), else none: one token
   * serves every account, and the sealed summary names the account
   * (push_android.rs). Null for a wake-up, which has nothing to show: it
   * wakes or nudges the running backend instead (PushServiceImpl.wake).
   */
  fun fcmBody(data: Map<String, String>): ByteArray? {
    val kind = data["apushKind"] ?: ""
    if (kind == "wake") return null
    val word = when (kind) {
      "voip" -> "call"
      "read" -> "read"
      "callend" -> "callend"
      else -> "message"
    }
    val body = JSONObject().put("v", 2).put("kind", word).put("t", data["apushTag"] ?: "")
    data["apushEncrypted"]?.takeIf { it.isNotEmpty() }?.let { body.put("enc", it) }
    return body.toString().toByteArray()
  }

  /**
   * Whether a push's body (apushd's Web Push body, or [fcmBody]'s) is a
   * read push, `kind: read` in the clear: it never shows anything, even
   * when its envelope does not open (a key made again) or names no chat,
   * where the summary alone would make it a "New message".
   */
  fun isRead(content: ByteArray): Boolean = kindIs(content, "read")

  /**
   * Whether a push's body is a call's end (`kind: callend` in the clear,
   * mod_apush's): it never shows anything, even when its envelope does not
   * open -- a "New message" for it would be a notice for nothing.
   */
  fun isCallEnd(content: ByteArray): Boolean = kindIs(content, "callend")

  private fun kindIs(content: ByteArray, kind: String): Boolean =
    try {
      JSONObject(String(content)).optString("kind") == kind
    } catch (_: org.json.JSONException) {
      false
    }
}
