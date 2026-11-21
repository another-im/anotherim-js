package im.another.messenger

import org.json.JSONObject

/**
 * Which way the server's pushes reach this phone, apart from Android so the
 * JVM tests can read it (PushRouteTest). In order:
 *
 * 1. **UnifiedPush**, whenever a distributor is installed: the user's own
 *    choice of carrier, in either build (PushServiceImpl);
 * 2. **FCM**, in the gms build where Google Play services are there and
 *    the reader picked Google's push (`google`, the delivery step's "Use
 *    Google push"; never picked for them, the egress audit of 2026-11-12,
 *    L4) (Fcm.kt, FcmService.kt): the module apushd's disco names under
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

  fun choose(distributors: List<String>, playServices: Boolean, google: Boolean): Way = when {
    distributors.isNotEmpty() -> Way.UNIFIEDPUSH
    playServices && google -> Way.FCM
    else -> Way.NONE
  }

  /** Whether Google's push is there to pick: Play services, and no distributor, which would win. */
  fun googleOffered(distributors: List<String>, playServices: Boolean): Boolean = distributors.isEmpty() && playServices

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
   * (push_android.rs). Null for a wake-up, which has nothing to show; the
   * next push or the app's next start connects anyway.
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
