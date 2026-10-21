package im.another.messenger

import org.json.JSONObject

/**
 * Which way the server's pushes reach this phone, apart from Android so the
 * JVM tests can read it (PushRouteTest). In order:
 *
 * 1. **UnifiedPush**, whenever a distributor is installed: the user's own
 *    choice of carrier, in either build (PushServiceImpl);
 * 2. **FCM**, in the gms build where Google Play services are there
 *    (Fcm.kt, FcmService.kt): the module apushd's disco names under
 *    `urn:tacky:push:fcm:0`, which the page finds (state/push.ts FCM_NS);
 *    a server whose apushd names none is no service, and the page offers
 *    the "connected" service as for 3;
 * 3. **none**: nothing wakes the app, and the page offers the "connected"
 *    service instead (ConnectedService, docs/delivery.md).
 *
 * The free build has no Google code at all, so for it 2 never holds.
 */
object PushRoute {
  enum class Way(val word: String) { UNIFIEDPUSH("unifiedpush"), FCM("fcm"), NONE("") }

  fun choose(distributors: List<String>, playServices: Boolean): Way = when {
    distributors.isNotEmpty() -> Way.UNIFIEDPUSH
    playServices -> Way.FCM
    else -> Way.NONE
  }

  /**
   * An FCM data message (apushd's push/fcm: `apushEncrypted`, and
   * `apushKind` `voip` for a call, `wake` for the server's keepalive) as the
   * body a UnifiedPush push decrypts to (`{"v":2,"kind","t","enc"}`), which
   * PushCrypto.open reads. No tag: one token serves every account, and the
   * sealed summary names the account (push_android.rs). Null for a
   * wake-up, which has nothing to show; the next push or the app's next
   * start connects anyway.
   */
  fun fcmBody(data: Map<String, String>): ByteArray? {
    val kind = data["apushKind"] ?: ""
    if (kind == "wake") return null
    val body = JSONObject().put("v", 2).put("kind", if (kind == "voip") "call" else "message").put("t", "")
    data["apushEncrypted"]?.takeIf { it.isNotEmpty() }?.let { body.put("enc", it) }
    return body.toString().toByteArray()
  }
}
