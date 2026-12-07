package im.another.messenger

import android.content.Context

/**
 * Which pushes are too old, or seen before, to act on: a replayed push must
 * not ring as a call again (the native audit 2026-12-07, B5-M2).
 *
 * Whoever holds a push's sealed bytes and can post to the endpoint -- the
 * push server's operator, the distributor app, Google on FCM -- can send it
 * again hours later. The summary carries the server's own time, `t`
 * (mod_apush, unix ms), which nobody but the server can change:
 *
 * - a call's push stamped `t` rings only while its ring could still be
 *   going on: no older than the ring ([CallCoordinator.ringMaxMs]) plus
 *   [SKEW_MS] for the two clocks and the push's way, nor further ahead than
 *   [SKEW_MS] ([fresh]); one with no `t` (mod_apush before it stamped call
 *   summaries, the public path's contentless push) rings, kept from
 *   ringing twice by its sid alone;
 * - a call's sid rings once: the sids rung are kept in the `call_pushes`
 *   preferences for [KEPT_MS] ([first]), so a replay into a new process,
 *   which has none of CallCoordinator's memory, is known all the same;
 * - a message's push older than [MESSAGE_MAX_MS] is shown no more
 *   ([stale]); the next connect tells of what is still unread.
 */
object CallPushes {
  /** Clock difference and delivery time allowed, either way. */
  const val SKEW_MS = 90_000L

  /** How long a call's sid is kept as rung: longer than any ring and its skew. */
  const val KEPT_MS = CallCoordinator.OVER_KEPT_MS

  /** At most this many sids kept. */
  const val KEPT = 64

  /** A message push this old is not shown. */
  const val MESSAGE_MAX_MS = 24 * 3_600_000L

  /** Whether a call's push stamped `t` (0 for none: rung, as ever) may ring at `now`, a ring lasting at most `ringMaxMs`. */
  fun fresh(t: Long, now: Long, ringMaxMs: Long): Boolean = t <= 0L || (t <= now + SKEW_MS && now - t <= ringMaxMs + SKEW_MS)

  /** Whether a message push stamped `t` (0 for none: an older server, shown as ever) is too old to show at `now`. */
  fun stale(t: Long, now: Long): Boolean = t > 0L && now - t > MESSAGE_MAX_MS

  /** `seen` (sid → when rung) without what is older than [KEPT_MS], at most [KEPT] of the newest. */
  fun trimmed(seen: Map<String, Long>, now: Long): LinkedHashMap<String, Long> {
    val out = LinkedHashMap<String, Long>()
    seen.entries.filter { now - it.value in 0..KEPT_MS }.sortedBy { it.value }.takeLast(KEPT).forEach { out[it.key] = it.value }
    return out
  }

  private fun prefs(context: Context) = context.getSharedPreferences("call_pushes", Context.MODE_PRIVATE)

  /**
   * Whether the call `sid` rings for the first time here, noting it; ""
   * (an older server's push names no call) is always a first.
   */
  @Synchronized
  fun first(context: Context, sid: String, now: Long): Boolean {
    if (sid.isEmpty()) return true
    val p = prefs(context)
    val seen = trimmed(PushStamps.parse(p.getString("sids", null)), now)
    if (seen.containsKey(sid)) return false
    seen[sid] = now
    p.edit().putString("sids", PushStamps.format(trimmed(seen, now))).commit()
    return true
  }
}
