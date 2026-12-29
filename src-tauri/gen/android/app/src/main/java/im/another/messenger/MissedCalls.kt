package im.another.messenger

import android.app.NotificationManager
import android.content.Context
import android.os.Handler
import android.os.Looper
import org.json.JSONArray
import org.json.JSONObject

/**
 * The missed calls' notices, one a caller: who, how many and when the last
 * was. Two bring them here, and a call both know of is told once, over
 * restarts too (its `sid` is kept on disk):
 *
 * - a ring of this phone nobody answered (CallCoordinator, a push's or the
 *   backend's), [rang];
 * - libtacky's `notify <MissedCall>` while the messages are locked with the
 *   phone (native_calls.rs), [told]: also of calls its walk of the archive
 *   finds, several at once after a long absence. Who may be named it judges by
 *   what it kept as the messages closed; the names and the mutes are the
 *   shell's to apply, as for `<Sealed>` (SealedNotices).
 *
 * The notice sounds for a call of the last [FRESH_MS] only.
 */
object MissedCalls {
  const val FRESH_MS = 5 * 60_000L

  /** A ring told of with no `sid` (an older server's push) and a named call of the same caller this near it are one: such a ring ends by itself after 30 s, the caller's may go on as long again. */
  private const val SAME_MS = 45_000L

  /** The calls kept as told, the names kept in memory. */
  private const val KEPT = 256

  /** One posted this lately counts as showing: the system lists it a moment later. */
  private const val POSTING_MS = 3_000L

  /** The system drops an app's updates past five a second: past [BURST] of them the callers' notices go up together, [BURST_MS] later. */
  private const val BURST = 4
  private const val BURST_MS = 1_100L

  /** `at` when it was missed, in ms. */
  data class Missed(val acc: String, val peer: String, val sid: String, val at: Long)

  /** A `notify <MissedCall>`; null for one of the open messages (it names its caller), which the ring's own notice tells. */
  fun parse(args: JSONObject): Missed? {
    val acc = args.optString("acc")
    val peer = args.optString("jid")
    if (acc.isEmpty() || peer.isEmpty() || args.optString("nick").isNotEmpty()) return null
    return Missed(acc, peer, args.optString("sid"), args.optLong("timestamp") / 1000)
  }

  private fun prefs(context: Context) = context.getSharedPreferences("missed_calls", Context.MODE_PRIVATE)

  private val names = LinkedHashMap<String, String>()
  private val postedAt = HashMap<String, Long>()

  /** The name a 1:1 chat's notice had: what its calls are told under later, while this process lives. */
  @Synchronized
  fun known(key: String, name: String) {
    if (name.isBlank()) return
    names.remove(key)
    names[key] = name
    if (names.size > KEPT) names.remove(names.keys.first())
  }

  private fun name(context: Context, m: Missed): String {
    val key = ChatNotices.key(PushNotices.keyOf(m.acc, m.peer))
    return ChatFaces.nameOf(context, key).ifEmpty { null } ?: ShellNotifications.titleOf(context, key) ?: synchronized(this) { names[key] } ?: NoticeWho.title("", NoticeWho.address(m.peer))
  }

  /** This phone rang for it, and nobody answered. */
  fun rang(context: Context, acc: String, peer: String, sid: String, now: Long = System.currentTimeMillis()) =
    show(context, Missed(acc, peer, sid, now), now, false)

  /** libtacky's word of one, the chat's mute applied: told without a sound. */
  fun told(context: Context, m: Missed, now: Long = System.currentTimeMillis()) =
    show(context, m, now, PushMutes.decide(context, m.acc, m.peer, call = false) != PushMutes.Decision.SHOW)

  /** When this process posted last, for [BURST]. */
  private val posts = ArrayDeque<Long>()

  /** The callers whose notice waits for a burst's end, by tag: one of their calls, and whether it is to sound. */
  private val waiting = LinkedHashMap<String, Pair<Missed, Boolean>>()

  @Synchronized
  private fun show(context: Context, m: Missed, now: Long, quiet: Boolean) {
    if (!ShellNotifications.allowed(context) || !note(context, m)) return
    val tag = NoticeIds.missedTag(m.acc, m.peer)
    val was = if (showing(context, tag, now)) prefs(context).getString("n\u001f$tag", null)?.split(' ') else null
    val n = (was?.getOrNull(0)?.toIntOrNull() ?: 0) + 1
    val last = maxOf(was?.getOrNull(1)?.toLongOrNull() ?: 0L, if (m.at > 0) m.at else now)
    prefs(context).edit().putString("n\u001f$tag", "$n $last").apply()
    postedAt[tag] = now
    val sounds = !quiet && m.at > 0 && now - m.at < FRESH_MS
    PushLog.say("call: one missed, told (${PushLog.chat(m.acc, m.peer)}), $n of this caller${if (sounds) "" else ", without a sound"}")
    while (posts.isNotEmpty() && now - posts.first() !in 0..1_000L) posts.removeFirst()
    if (posts.size < BURST && waiting.isEmpty()) return post(context, m, sounds, now)
    if (waiting.isEmpty()) Handler(Looper.getMainLooper()).postDelayed({ after(context) }, BURST_MS)
    waiting[tag] = m to (sounds || waiting[tag]?.second == true)
  }

  /** The burst is over: each caller's notice once, with all it counts. */
  @Synchronized
  private fun after(context: Context) {
    val now = System.currentTimeMillis()
    for ((m, sounds) in waiting.values) post(context, m, sounds, now)
    waiting.clear()
  }

  private fun post(context: Context, m: Missed, sounds: Boolean, now: Long) {
    val kept = prefs(context).getString("n\u001f${NoticeIds.missedTag(m.acc, m.peer)}", null)?.split(' ') ?: return
    posts.addLast(now)
    CallNotifier(context).postMissed(m.acc, m.peer, name(context, m), kept[0].toInt(), kept[1].toLong(), silent = !sounds)
    settle(context, m)
  }

  private fun entries(context: Context): MutableList<JSONArray> {
    val all = ArrayList<JSONArray>()
    runCatching { JSONArray(prefs(context).getString("told", "[]")) }.getOrNull()?.let { a -> for (i in 0 until a.length()) a.optJSONArray(i)?.let(all::add) }
    return all
  }

  private fun write(context: Context, all: List<JSONArray>) = prefs(context).edit().putString("told", JSONArray(all.takeLast(KEPT)).toString()).commit()

  /**
   * Whether the person is still to be told of it. Each is kept as `[acc, peer,
   * sid, at, state]`: [POSTING] until its notice is up ([settle]), so one whose
   * process was killed before that is told by the next word of it; [TOLD]; and
   * [JOINED] for a ring with no `sid` that a named call was found to be, or
   * the other way round, which takes no third.
   */
  @Synchronized
  private fun note(context: Context, m: Missed): Boolean {
    val acc = PushNotices.noticeJid(m.acc)
    val peer = PushNotices.noticeJid(m.peer.substringBefore('/'))
    val all = entries(context)
    val same = if (m.sid.isEmpty()) null else all.firstOrNull { it.optString(0) == acc && it.optString(2) == m.sid }
    if (same != null) return same.optInt(4, TOLD) == POSTING
    val near = all.firstOrNull {
      it.optString(0) == acc && it.optString(1) == peer && it.optString(2).isEmpty() != m.sid.isEmpty() &&
        it.optInt(4, TOLD) == TOLD && kotlin.math.abs(it.optLong(3) - m.at) <= SAME_MS
    }
    if (near != null) all.remove(near)
    all.add(JSONArray().put(acc).put(peer).put(m.sid.ifEmpty { near?.optString(2) ?: "" }).put(m.at).put(if (near != null) JOINED else POSTING))
    write(context, all)
    return near == null
  }

  /** The notice of every call of `m`'s caller is up. */
  private fun settle(context: Context, m: Missed) {
    val acc = PushNotices.noticeJid(m.acc)
    val peer = PushNotices.noticeJid(m.peer.substringBefore('/'))
    val all = entries(context)
    for (e in all) if (e.optString(0) == acc && e.optString(1) == peer && e.optInt(4, TOLD) == POSTING) e.put(4, TOLD)
    write(context, all)
  }

  private const val TOLD = 0
  private const val POSTING = 1
  private const val JOINED = 2

  private fun showing(context: Context, tag: String, now: Long): Boolean {
    if (postedAt[tag]?.let { now - it in 0..POSTING_MS } == true) return true
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    return runCatching { nm.activeNotifications.any { it.tag == tag && it.id == NoticeIds.MISSED_ID } }.getOrDefault(false)
  }

  /** `acc` was removed here, or the store started over ("" for every account). */
  @Synchronized
  fun forget(context: Context, acc: String = "") {
    val of = PushNotices.noticeJid(acc)
    if (acc.isEmpty()) {
      names.clear()
      postedAt.clear()
      posts.clear()
      waiting.clear()
      prefs(context).edit().clear().commit()
      return
    }
    names.keys.removeAll { it.startsWith(of + "\u001f") }
    val left = JSONArray()
    runCatching { JSONArray(prefs(context).getString("told", "[]")) }.getOrNull()?.let { a -> for (i in 0 until a.length()) a.optJSONArray(i)?.takeIf { it.optString(0) != of }?.let(left::put) }
    val e = prefs(context).edit().putString("told", left.toString())
    for (k in prefs(context).all.keys) if (k.split('\u001f').getOrNull(2)?.let(PushNotices::noticeJid) == of) e.remove(k)
    e.commit()
  }
}
