package im.another.messenger

import android.content.Context
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/**
 * The messages a push's own notice told of (ShellNotifications.showSealed),
 * by their ids and kept on disk, until libtacky knows of them too (`notify
 * told`): one told once does not ring again as the app opens, whatever
 * process or client reads it then (the owner, 2026-12-25). It stays unread.
 * What libtacky's own `<Notify>` and `<Sealed>` told, libtacky remembers.
 *
 * Told as the messages open, before the archive brings anything ([tell]).
 * Not of a chat whose push notice still shows: its `<Notify>` brings the
 * words, which take that notice's place quietly (NoticeMarks), and is itself
 * remembered by libtacky.
 *
 * The browser's twin is ui/src/push/told.ts, the Linux shell's push_told.rs.
 */
object NoticeTold {
  /** The most rows kept, the oldest going first. */
  const val KEPT = 512

  /** How long one libtacky was told of is kept: a late copy of the message is matched against it, and no more. */
  const val KNOWN_MS = 3 * 24 * 3600_000L

  /**
   * One message. `chat` as the push's notice opens it; `own` its sender's id
   * for it, `sid` the archive's ("" where the push named one id alone, kept as
   * `own`); `known`: libtacky was told; `hushed`: its push went up without a
   * sound for the chat's sake (PushMutes SILENT), which is no telling of a
   * mention the server could not see; `at`: when it went up.
   */
  data class Row(val acc: String, val chat: String, val own: String, val sid: String, val key: String, val known: Boolean = false, val hushed: Boolean = false, val at: Long = 0) {
    /** What libtacky is told it by: a sender may use its own id for another message again. */
    val id: String get() = sid.ifEmpty { own }

    /** Whether a message with these `ids` (its own, then its archive id) is this one: by the archive's where both have it, else by any. */
    fun matches(ids: List<String>): Boolean {
      val other = PushNotices.archiveId(ids)
      return if (sid.isNotEmpty() && other.isNotEmpty()) sid == other else own in ids || (sid.isNotEmpty() && sid in ids)
    }
  }

  /** `rows` with a message of the chat, `ids` its own and then its archive id (push_android.rs). */
  fun add(rows: List<Row>, acc: String, chat: String, ids: List<String>, hushed: Boolean = false, now: Long = 0): List<Row> {
    val key = ChatNotices.key(PushNotices.keyOf(acc, chat))
    return (rows.filter { it.key != key || !it.matches(ids) } + Row(acc, chat, ids.first(), PushNotices.archiveId(ids), key, hushed = hushed, at = now)).takeLast(KEPT)
  }

  /** `rows` without those libtacky knows of long since. */
  fun fresh(rows: List<Row>, now: Long): List<Row> = rows.filter { !it.known || now - it.at < KNOWN_MS }

  /** What to tell libtacky, by account and chat: not of a chat in `waiting`, whose notice waits for the words, nor what went up hushed. */
  fun owed(rows: List<Row>, waiting: Set<String>): Map<Pair<String, String>, List<String>> =
    rows.filter { !it.known && !it.hushed && it.key !in waiting }.groupBy({ it.acc to it.chat }, { it.id })

  fun args(acc: String, chat: String, ids: List<String>): JSONObject =
    JSONObject().put("acc", acc).put("chat", chat).put("ids", JSONArray(ids))

  fun toJson(rows: List<Row>): String =
    JSONArray(rows.map { JSONArray(listOf(it.acc, it.chat, it.own, it.sid, if (it.known) 1 else 0, if (it.hushed) 1 else 0, it.at)) }).toString()

  fun fromJson(text: String?): List<Row> = try {
    val a = JSONArray(text ?: "[]")
    (0 until a.length()).mapNotNull { a.optJSONArray(it) }.map {
      val (acc, chat) = it.optString(0) to it.optString(1)
      Row(acc, chat, it.optString(2), it.optString(3), ChatNotices.key(PushNotices.keyOf(acc, chat)), it.optInt(4) == 1, it.optInt(5) == 1, it.optLong(6))
    }
  } catch (_: JSONException) {
    emptyList()
  }

  // -- on disk --------------------------------------------------------------

  private var cache: List<Row>? = null

  private fun prefs(context: Context) = context.getSharedPreferences("notice_told", Context.MODE_PRIVATE)

  @Synchronized
  private fun rows(context: Context): List<Row> = cache ?: fromJson(prefs(context).getString("rows", null)).also { cache = it }

  @Synchronized
  private fun save(context: Context, rows: List<Row>) {
    val kept = fresh(rows, ShellNotifications.clock())
    cache = kept
    prefs(context).edit().putString("rows", toJson(kept)).apply()
  }

  /** A push's notice for a message of `acc`'s chat went up. */
  @Synchronized
  fun shown(context: Context, acc: String, chat: String, ids: List<String>, hushed: Boolean = false) {
    if (acc.isNotEmpty() && chat.isNotEmpty() && ids.isNotEmpty()) save(context, add(rows(context), acc, chat, ids, hushed, ShellNotifications.clock()))
  }

  private fun of(context: Context, key: String, ids: List<String>): Row? = if (ids.isEmpty()) null else rows(context).lastOrNull { it.key == key && it.matches(ids) }

  /** Whether a push told of the message with these `ids` of the chat `key`. */
  fun has(context: Context, key: String, ids: List<String>): Boolean = of(context, key, ids) != null

  /** Whether that push went up without a sound for the chat's sake. */
  fun hushed(context: Context, key: String, ids: List<String>): Boolean = of(context, key, ids)?.hushed == true

  /** Whether the pushes of the chat `key` name their messages: one they do not name is then judged by its stamp alone, with no allowance (NoticeMarks.seen). */
  fun names(context: Context, key: String): Boolean = rows(context).any { it.key == key }

  /** What libtacky is owed now, for a run that sends its own frames (HeadlessSession). */
  fun owed(context: Context): Map<Pair<String, String>, List<String>> = owed(rows(context), ShellNotifications.waiting(context))

  /** libtacky took these. */
  @Synchronized
  fun taken(context: Context, acc: String, chat: String, ids: List<String>) =
    save(context, rows(context).map { if (it.acc == acc && it.chat == chat && it.id in ids) it.copy(known = true) else it })

  /** Tell the app's own backend, the messages open: blocks, so on a worker (LiveNotices). */
  fun tell(context: Context) {
    tidy(context)
    for ((chat, ids) in owed(context)) {
      val reply = NativeCalls.requestOrError("notify", "told", args(chat.first, chat.second, ids).toString())
      val ok = runCatching { JSONObject(reply).has("ok") }.getOrDefault(false)
      if (ok) taken(context, chat.first, chat.second, ids)
      PushLog.say("notice: ${ids.size} id(s) the pushes told of, ${if (ok) "told to" else "not taken by"} the backend (${PushLog.chat(chat.first, chat.second)})")
    }
  }

  /** What libtacky has known of long since goes, though no push comes any more. */
  @Synchronized
  private fun tidy(context: Context) {
    val rows = rows(context)
    if (fresh(rows, ShellNotifications.clock()).size < rows.size) save(context, rows)
  }

  /** `acc` was removed here. */
  @Synchronized
  fun forgetAccount(context: Context, acc: String) =
    save(context, rows(context).filter { PushNotices.noticeJid(it.acc) != PushNotices.noticeJid(acc) })

  /** For the tests: as a new install has it. */
  @Synchronized
  fun forget(context: Context) {
    cache = null
    prefs(context).edit().clear().commit()
  }

  /** For the tests: as a new process has it, what is on disk kept. */
  @Synchronized
  fun dropCache() {
    cache = null
  }
}
