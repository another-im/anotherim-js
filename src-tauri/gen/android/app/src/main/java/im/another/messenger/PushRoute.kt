package im.another.messenger

import org.json.JSONObject

/**
 * Which way the server's pushes reach this phone, apart from Android so the
 * JVM tests can read it (PushRouteTest). PushRegistration.pick settles it:
 *
 * - **UnifiedPush**, through a distributor such as ntfy (PushServiceImpl);
 * - **Google push** (FCM), where Play services are there (Fcm.kt,
 *   FcmService.kt): the module apushd's disco names under
 *   `https://ns.another.im/push/fcm/0`, which the page finds (state/push.ts
 *   FCM_NS); a server whose apushd names none is no service;
 * - **none**: nothing wakes the app, and the page asks whether to stay
 *   connected instead (ConnectedService, docs/delivery.md).
 */
object PushRoute {
  enum class Way(val word: String) { UNIFIEDPUSH("unifiedpush"), FCM("fcm"), NONE("") }

  fun choose(pick: PushRegistration.Pick): Way = when (pick) {
    is PushRegistration.Pick.Use, PushRegistration.Pick.Ask -> Way.UNIFIEDPUSH
    PushRegistration.Pick.Google -> Way.FCM
    PushRegistration.Pick.None -> Way.NONE
  }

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
   * A `wake` that carries an envelope, in [fcmBody]'s shape: apushd passes
   * no word of a sealed wake (https://ns.another.im/push/sealed/0) on to
   * Google, so only the summary tells one from the keepalive's. Null for
   * any other push, and for a wake with nothing in it.
   */
  fun wakeBody(data: Map<String, String>): ByteArray? {
    val enc = data["apushEncrypted"]
    if (data["apushKind"] != "wake" || enc.isNullOrEmpty()) return null
    return JSONObject().put("v", 2).put("kind", "wake").put("t", data["apushTag"] ?: "").put("enc", enc).toString().toByteArray()
  }

  /**
   * Whether a push's body is a wake's: [wakeBody]'s, or the sealed one a
   * push app brings (apushd's `{"v":2,"kind":"sealed","t","enc"}`). Its
   * summary alone says whether it is for the encrypted rooms; one that says
   * otherwise shows nothing, and one that does not open is read for.
   */
  fun isWake(content: ByteArray): Boolean = kindIs(content, "wake") || kindIs(content, "sealed")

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
