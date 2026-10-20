package im.another.messenger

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
  data class Push(val acc: String, val jid: String, val call: Boolean, val title: String, val body: String, val count: Int, val mention: Boolean = false) {
    /** The page's key for the chat (state/notifications.ts keyFor): its own notice replaces this one. */
    val key: String get() = keyOf(acc, jid)
  }

  /**
   * A JID as notice keys compare it: the local part and the domain
   * lower-cased, a resource (a room PM's nick) kept as it is
   * (ui/src/push/notice.ts noticeJid, push_notice.rs notice_jid). mod_apush
   * writes the account and the sender nodeprepped, so a push for an account
   * typed `Ann@Example.org` says `ann@example.org`; the page and the shell
   * key notices by this form so the two replace each other.
   */
  fun noticeJid(jid: String): String {
    val slash = jid.indexOf('/')
    return if (slash < 0) jid.lowercase() else jid.substring(0, slash).lowercase() + jid.substring(slash)
  }

  /** A chat's notice key, `acc\u001fjid`, both sides as [noticeJid] writes them. */
  fun keyOf(acc: String, jid: String): String = noticeJid(acc) + "\u001f" + noticeJid(jid)

  /** A key as the page or an older shell spelled it, in [keyOf]'s form. */
  fun normKey(key: String): String {
    val at = key.indexOf('\u001f')
    return if (at < 0) noticeJid(key) else keyOf(key.substring(0, at), key.substring(at + 1))
  }

  /** The group summary: shown when two or more chats have notices. */
  data class Summary(val title: String, val text: String, val lines: List<String>)

  fun newMessages(count: Int): String = if (count <= 1) "1 new message" else "$count new messages"

  /** A mention's body (push_notice.rs `mentioned`): "Mentioned you", "Mentioned you · 3 new messages". */
  fun mentioned(count: Int): String = if (count <= 1) "Mentioned you" else "Mentioned you · ${newMessages(count)}"

  /** PushCrypto.open's JSON: `{"acc","jid","kind","title","body","count","mention"}`. */
  fun fromOpen(out: JSONObject): Push {
    val count = out.optInt("count", 1).coerceAtLeast(1)
    val jid = out.optString("jid")
    val call = out.optString("kind") == "voip"
    // Only a JSON `true` is a mention, as the summary's own flag.
    val mention = !call && out.opt("mention") == true
    // The body is push_notice.rs's count or the generic words; a JSON from
    // anything else is not trusted to be: with a sender it is the count again.
    val body = when {
      call -> out.optString("body")
      jid.isNotEmpty() -> if (mention) mentioned(count) else newMessages(count)
      else -> out.optString("body").ifEmpty { "New message" }
    }
    return Push(out.optString("acc"), jid, call, out.optString("title"), body, count, mention)
  }

  /**
   * How long after a chat's push notice alerted another push for that chat
   * only updates it, silently. The server can push one message several times
   * in a burst -- an announcement from the server itself reached each of an
   * account's sessions and their carbons, and a hibernated session pushed
   * every copy: three alerts for one message (2026-10-05) -- and nothing in a
   * push says which message it is, so a burst for one chat alerts once.
   * 30 s, longer than anotherim-server's mod_apush push_window (20 s): its
   * one trailing push for a burst updates the notice silently instead of
   * alerting a second time.
   */
  const val REPEAT_WINDOW_MS = 30_000L

  private val alertedAt = HashMap<String, Long>()

  /** Whether a push for `key` arriving at `now` alerts, rather than only updating the notice. */
  @Synchronized
  fun alerts(key: String, now: Long): Boolean {
    val last = alertedAt[key]
    if (last != null && now >= last && now - last < REPEAT_WINDOW_MS) return false
    alertedAt[key] = now
    return true
  }

  /** The chat's notice was withdrawn (read): its next push alerts again. */
  @Synchronized
  fun forgetAlert(key: String) {
    alertedAt.remove(key)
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
