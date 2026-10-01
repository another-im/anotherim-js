package im.another.desktop

import org.json.JSONObject

/**
 * The words of a push's notices, apart from Android's notification classes so
 * the JVM tests can read them (PushNoticesTest). A push never carries a
 * message's text: what PushCrypto.open hands back is the sender, the count
 * and the kind (push_notice.rs words the title and "3 new messages"), and
 * the group summary lists the chats with pending notices by those alone:
 * "3 new messages from alice", "1 new message from bob". English, as the
 * shell's other notices are.
 */
object PushNotices {
  /** One notice in the group: a push's (count >= 1) or the page's own (count 0). */
  data class Pending(val key: String, val title: String, val count: Int)

  /** A push as PushServiceImpl shows it. */
  data class Push(val acc: String, val jid: String, val call: Boolean, val title: String, val body: String, val count: Int) {
    /** The page's key for the chat (state/notifications.ts keyFor): its own notice replaces this one. */
    val key: String get() = "$acc\u001f$jid"
  }

  /** The group summary: shown when two or more chats have notices. */
  data class Summary(val title: String, val text: String, val lines: List<String>)

  fun newMessages(count: Int): String = if (count <= 1) "1 new message" else "$count new messages"

  /** PushCrypto.open's JSON: `{"acc","jid","kind","title","body","count"}`. */
  fun fromOpen(out: JSONObject): Push {
    val count = out.optInt("count", 1).coerceAtLeast(1)
    val jid = out.optString("jid")
    val call = out.optString("kind") == "voip"
    // The body is push_notice.rs's count or the generic words; a JSON from
    // anything else is not trusted to be: with a sender it is the count again.
    val body = when {
      call -> out.optString("body")
      jid.isNotEmpty() -> newMessages(count)
      else -> out.optString("body").ifEmpty { "New message" }
    }
    return Push(out.optString("acc"), jid, call, out.optString("title"), body, count)
  }

  fun line(n: Pending): String = if (n.count >= 1) "${newMessages(n.count)} from ${n.title}" else n.title

  /** The summary of the group's notices, or null when fewer than two chats have one. */
  fun summary(notices: List<Pending>): Summary? {
    val byKey = LinkedHashMap<String, Pending>()
    for (n in notices) byKey[n.key] = n
    if (byKey.size < 2) return null
    val all = byKey.values.toList()
    val total = all.sumOf { it.count.coerceAtLeast(1) }
    return Summary(newMessages(total), "from ${all.size} chats", all.map(::line))
  }
}
