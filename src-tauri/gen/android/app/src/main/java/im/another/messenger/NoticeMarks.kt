package im.another.messenger

import android.content.Context
import org.json.JSONException
import org.json.JSONObject

/**
 * How far each chat's messages were told of already, kept on disk, so a
 * message is told of once whatever process or libtacky client tells it
 * again. A message is announced first by a push (PushServiceImpl, the
 * summary "3 new messages") or the call tier while the messages are locked
 * (SealedNotices), and later read out of the store as `notify <Notify>` by
 * the page's backend or the push's headless run; and a new process, or a
 * client libtacky rebuilt at the unlock, announces every still-unread
 * message of a chat again on its first catch-up (its own watermark is in
 * memory). Such a catch-up's `<Notify>` names no message id, and it comes
 * whenever the app is opened, long after any time window: matched by
 * neither, it rang a second time for each message (the owner's report,
 * 2026-12-05, Android gms on 0.9.4).
 *
 * Two marks per chat key (ChatNotices.key):
 *
 * - [Mark.toldAt]: when a push or a sealed notice last told of the chat,
 *   by this phone's clock. Every message stamped up to then (plus
 *   [SKEW_MS] for the server's clock against the phone's) is one it
 *   announced: its readable notice replaces the push's quietly, and none
 *   goes up when the push's notice was swiped away.
 * - [Mark.shownTs]: the newest message a readable notice showed, by the
 *   message's own stamp (libtacky's `timestamp`): one stamped up to it is
 *   showing already, or was dismissed, and is not posted again.
 *
 * Only a message stamped after both alerts. Plain JVM apart from [load]
 * and [save], so the JVM tests drive the rules (NoticeMarksTest).
 */
object NoticeMarks {
  /**
   * How much later than a push's arrival a message's stamp may be and still
   * be one the push announced: the server stamps by its clock, the push's
   * time is the phone's. Shorter than mod_apush's push window (20 s), whose
   * trailing push announces a later message of the burst anyway.
   */
  const val SKEW_MS = 10_000L

  /** The most chats kept; the least recently touched go first. */
  const val KEPT = 512

  data class Mark(val toldAt: Long = 0, val shownTs: Long = 0, val touched: Long = 0)

  /** What a message read out of the store is to the chat's notice. */
  enum class Seen {
    /** Not told of yet: it alerts. */
    NEW,

    /** A push or a sealed notice told of it: shown quietly over that notice. */
    TOLD,

    /** A readable notice showed it already: not posted again. */
    SHOWN,
  }

  /** What to do with it. */
  enum class Act { POST, QUIET, SKIP }

  /** What a message stamped `ts` (ms; 0: not known) is to the chat whose mark is `mark`. */
  fun seen(mark: Mark?, ts: Long): Seen = when {
    ts <= 0 || mark == null -> Seen.NEW
    ts <= mark.shownTs -> Seen.SHOWN
    mark.toldAt > 0 && ts <= mark.toldAt + SKEW_MS -> Seen.TOLD
    else -> Seen.NEW
  }

  /**
   * What to post for a message that is `seen`, the chat's notice showing
   * being `prev` (null: none). A told message replaces the push's notice
   * quietly, its words over the push's count, and goes up for nothing
   * where that notice is gone (swiped away; a chat read withdraws it and
   * is not told of again). A message shown already only puts its words back
   * over a notice sealed since (the lock's), quietly; over its own readable
   * lines, or none, nothing.
   */
  fun act(seen: Seen, prev: ChatNotices.Notice?): Act = when (seen) {
    Seen.NEW -> Act.POST
    Seen.TOLD -> if (prev != null) Act.QUIET else Act.SKIP
    Seen.SHOWN -> if (prev != null && !prev.readable) Act.QUIET else Act.SKIP
  }

  /** `marks` with a push or a sealed notice for `key` at `now`. */
  fun told(marks: Map<String, Mark>, key: String, now: Long): Map<String, Mark> {
    val m = marks[key] ?: Mark()
    return trim(marks + (key to m.copy(toldAt = maxOf(m.toldAt, now), touched = now)))
  }

  /** `marks` with the message stamped `ts` shown for `key` at `now`. */
  fun shown(marks: Map<String, Mark>, key: String, ts: Long, now: Long): Map<String, Mark> {
    if (ts <= 0) return marks
    val m = marks[key] ?: Mark()
    return trim(marks + (key to m.copy(shownTs = maxOf(m.shownTs, ts), touched = now)))
  }

  private fun trim(marks: Map<String, Mark>): Map<String, Mark> =
    if (marks.size <= KEPT) marks else marks.entries.sortedByDescending { it.value.touched }.take(KEPT).associate { it.key to it.value }

  fun toJson(marks: Map<String, Mark>): String {
    val o = JSONObject()
    for ((k, m) in marks) o.put(k, JSONObject().put("t", m.toldAt).put("s", m.shownTs).put("u", m.touched))
    return o.toString()
  }

  fun fromJson(text: String?): Map<String, Mark> {
    if (text.isNullOrEmpty()) return emptyMap()
    return try {
      val o = JSONObject(text)
      o.keys().asSequence().mapNotNull { k -> o.optJSONObject(k)?.let { k to Mark(it.optLong("t"), it.optLong("s"), it.optLong("u")) } }.toMap()
    } catch (_: JSONException) {
      emptyMap()
    }
  }

  // -- on disk --------------------------------------------------------------

  private var cache: Map<String, Mark>? = null

  private fun prefs(context: Context) = context.getSharedPreferences("notice_marks", Context.MODE_PRIVATE)

  @Synchronized
  fun load(context: Context): Map<String, Mark> = cache ?: fromJson(prefs(context).getString("marks", null)).also { cache = it }

  @Synchronized
  private fun save(context: Context, marks: Map<String, Mark>) {
    cache = marks
    prefs(context).edit().putString("marks", toJson(marks)).apply()
  }

  @Synchronized
  fun markTold(context: Context, key: String, now: Long) = save(context, told(load(context), key, now))

  @Synchronized
  fun markShown(context: Context, key: String, ts: Long, now: Long) {
    if (ts > 0) save(context, shown(load(context), key, ts, now))
  }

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
