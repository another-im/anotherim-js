package im.another.messenger

import android.content.Context

/**
 * Whether a push that names no chat may be for a message in a room
 * (docs/push.md, "A push that names no chat"). The call tier is in no room and
 * a room's messages are in no archive of the account's, so a locked run cannot
 * see one. The server pushes a room's message only to a session of this phone
 * that is in the room: a full session it still holds, left hanging where the
 * process died with the messages open. One that closes them leaves its rooms
 * first (libtacky, client.tcl), and then no push is a room's.
 *
 * Kept on disk per account: [OPEN] from when a full session came up (and for
 * an account not seen yet, as after an update), [LEFT] once the messages
 * closed over a live connection (without one nothing tells the server), else when a locked run first met it left open: a server holds such a
 * session [HELD_MS] at most.
 */
object RoomsHeld {
  const val OPEN = 0L
  const val LEFT = -1L

  /** The longest our servers hold a phone's session for a resume (mod_push_keepalive's 24 h), and an hour. */
  const val HELD_MS = 25 * 3600_000L

  /** Whether a session left as `mark` may be in its rooms still at `now`. */
  fun may(mark: Long, now: Long): Boolean = mark == OPEN || (mark != LEFT && now - mark in 0 until HELD_MS)

  /** Whether the page's list (PushMutes) names a room that may alert: one on every message or on mentions; no list yet, not known. */
  fun rooms(json: String?): Boolean =
    json.isNullOrEmpty() || PushMutes.loud(json).isNotEmpty() || PushMutes.parse(json).values.any { it.mentions || it.quiet }

  private fun prefs(context: Context) = context.getSharedPreferences("rooms_held", Context.MODE_PRIVATE)

  /** A full session of `acc` is up. */
  fun opened(context: Context, acc: String) {
    if (acc.isNotEmpty()) prefs(context).edit().putLong(PushNotices.noticeJid(acc), OPEN).apply()
  }

  /** The messages closed: of each account whose session was `up` then, the rooms are left. */
  fun closed(context: Context, up: (String) -> Boolean) {
    val left = prefs(context).all.filter { it.value == OPEN }.keys.filter(up)
    if (left.isEmpty()) return
    val e = prefs(context).edit()
    for (acc in left) e.putLong(acc, LEFT)
    e.apply()
  }

  /** Whether a push of `acc` that names no chat may be a room's; asked by a locked run. */
  fun doubt(context: Context, acc: String, now: Long): Boolean {
    val k = PushNotices.noticeJid(acc)
    val mark = prefs(context).getLong(k, OPEN)
    if (mark == OPEN) prefs(context).edit().putLong(k, now).apply()
    return may(mark, now) && rooms(PushMutes.json(context, acc))
  }

  fun forgetAccount(context: Context, acc: String) = prefs(context).edit().remove(PushNotices.noticeJid(acc)).apply()

  /** For the tests: as a new install has it. */
  fun forget(context: Context) {
    prefs(context).edit().clear().commit()
  }
}
