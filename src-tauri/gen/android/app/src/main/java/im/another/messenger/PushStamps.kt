package im.another.messenger

import android.content.Context
import org.json.JSONException
import org.json.JSONObject

/**
 * The server's time of the newest message push per chat notice, so a read
 * push that was overtaken does not take down a newer message's notice.
 *
 * mod_apush stamps each sealed summary with `t`, the server's unix ms when
 * it made it, and a read push with the time of the read or write it
 * reports. A read push travels at normal priority and a message's at high,
 * so the read of message 1 can arrive after the push for message 2: the
 * notice then says message 2 and must stay. A read push withdraws a chat's
 * notice (and forgets the summary a headless run would fall back on) only
 * when its `t` is not older than the newest message push's for that chat
 * ([readWithdraws]). A read without `t` (an older server), or a chat with no
 * stamp kept, withdraws as before.
 *
 * Kept in the `push_stamps` preferences, by notice key (PushNotices.keyOf),
 * since a read push often comes to a process started for it alone, not the
 * one that showed the message's push. At most [KEPT] chats, the oldest
 * stamps dropped first; a stamp goes once a read withdrew its notice.
 */
object PushStamps {
  const val KEPT = 256

  /** Whether a read stamped `readT` (0 for none) withdraws a notice whose newest message push was stamped `pushedT` (null for none). */
  fun readWithdraws(readT: Long, pushedT: Long?): Boolean = readT <= 0L || pushedT == null || readT >= pushedT

  /** The stamps as kept, `{"key": t}`; junk reads as none. */
  fun parse(json: String?): LinkedHashMap<String, Long> {
    val out = LinkedHashMap<String, Long>()
    if (json.isNullOrEmpty()) return out
    try {
      val o = JSONObject(json)
      for (k in o.keys()) {
        val t = o.optLong(k, 0L)
        if (t > 0L) out[k] = t
      }
    } catch (_: JSONException) {
      return LinkedHashMap()
    }
    return out
  }

  fun format(stamps: Map<String, Long>): String {
    val o = JSONObject()
    for ((k, t) in stamps) o.put(k, t)
    return o.toString()
  }

  /** `stamps` with `key` at `t` unless it holds a later one, trimmed to [KEPT] by dropping the oldest stamps. */
  fun noted(stamps: Map<String, Long>, key: String, t: Long): LinkedHashMap<String, Long> {
    val out = LinkedHashMap(stamps)
    if (t <= 0L) return out
    val was = out[key]
    if (was == null || t > was) out[key] = t
    if (out.size > KEPT) {
      out.entries.sortedBy { it.value }.take(out.size - KEPT).map { it.key }.forEach { out.remove(it) }
    }
    return out
  }

  private fun prefs(context: Context) = context.getSharedPreferences("push_stamps", Context.MODE_PRIVATE)

  private fun load(context: Context): LinkedHashMap<String, Long> = parse(prefs(context).getString("stamps", null))

  private fun save(context: Context, stamps: Map<String, Long>) {
    prefs(context).edit().putString("stamps", format(stamps)).apply()
  }

  /** `acc` was removed here: nothing kept names its chats. */
  @Synchronized
  fun forgetAccount(context: Context, acc: String) {
    val of = PushNotices.noticeJid(acc) + "\u001f"
    save(context, load(context).filterKeys { !it.startsWith(of) })
  }

  /** The store was started over: nothing kept names a chat. */
  @Synchronized
  fun forget(context: Context) {
    prefs(context).edit().clear().commit()
  }

  /** A message push for the notice keyed `key` (PushNotices.Push.key) stamped `t` (0 for none). */
  @Synchronized
  fun note(context: Context, key: String, t: Long) {
    if (t <= 0L) return
    val k = ChatNotices.key(key)
    val stamps = load(context)
    if ((stamps[k] ?: 0L) >= t) return
    save(context, noted(stamps, k, t))
  }

  /**
   * A read push for the notice keyed `key` stamped `t` (0 for none): whether
   * it withdraws the notice ([readWithdraws]). When it does, the chat's stamp
   * goes with the notice.
   */
  @Synchronized
  fun read(context: Context, key: String, t: Long): Boolean {
    val k = ChatNotices.key(key)
    val stamps = load(context)
    if (!readWithdraws(t, stamps[k])) return false
    if (stamps.remove(k) != null) save(context, stamps)
    return true
  }
}
