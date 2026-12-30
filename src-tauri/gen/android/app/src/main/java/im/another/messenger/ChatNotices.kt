package im.another.messenger

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/**
 * What the shade holds for each chat, and the rules by which a new message
 * or a push changes it, apart from Android's notification classes so the
 * JVM tests can drive a whole batch (ChatNoticesTest). ShellNotifications
 * only draws what these rules give.
 *
 * A chat's notice is one of two kinds, never both at once:
 *
 * - readable: the messages themselves, as the page or the push's headless
 *   backend read them out of the store (`notify <Notify>`), drawn as
 *   MessagingStyle, one line a message;
 * - sealed: a push's own summary ("3 new messages", the sender's name over
 *   it), all the push can say while the store is shut or before anything
 *   has read the messages.
 *
 * Notices that come in a batch from several senders must not mix a sealed
 * "4 new messages" with readable ones. The rules that keep the shade consistent:
 *
 * - a readable notice replaces the chat's sealed one (same notification,
 *   same id: a room's `?join` is not part of the key, [key]), and when it
 *   only reads what a push already rang for, it does not ring again;
 * - a sealed push never replaces a readable notice: mod_apush's coalesced
 *   trailing push for a burst comes after the live session has read the
 *   burst, and counts messages the readable notice already shows. Only a
 *   push that counts more than was read, and after [COVER_MS], says the
 *   rest is still coming, as one more line under the messages read;
 * - the group summary counts the messages, not the chats, from the same
 *   notices, so its "N new messages" is the sum of what the chats show.
 */
object ChatNotices {
  /** The most messages a chat's notice keeps; older ones fall off its top. */
  const val MAX_LINES = 7

  /**
   * How long after a chat's readable notice a push for it is taken as one
   * for the messages it shows, whatever it counts: longer than
   * mod_apush's push window (20 s), whose trailing push for a burst comes
   * that long after the burst's first message. PushNotices.REPEAT_WINDOW_MS.
   */
  const val COVER_MS = PushNotices.REPEAT_WINDOW_MS

  /**
   * How long a notice just posted is taken as shown though the system's
   * active list does not list it yet: NotificationManager.notify is queued
   * in the system server, so a batch posted in a row reads a list behind it.
   */
  const val RECENT_MS = 5_000L

  /**
   * One message of a readable notice; `sender` is a room member's nick, ""
   * in a 1:1; `mine` a reply the person sent from the notice itself (Reply,
   * NoticeActions), drawn as theirs; `pending` such a reply's words while
   * it waits for a backend to take it, `text` then saying so ("Sending: …").
   */
  data class Line(val sender: String, val text: String, val at: Long, val mine: Boolean = false, val pending: String = "")

  data class Notice(
    val key: String,
    val acc: String,
    val jid: String,
    /** The chat's name, or a push's sender. */
    val title: String,
    /** The messages read, oldest first; empty for a sealed notice. */
    val lines: List<Line>,
    /** How many messages the lines stand for (tacky's unread count, at least the lines). */
    val read: Int,
    /** A sealed notice's count; for a readable one, what a later push counted beyond [read]. */
    val sealed: Int,
    /** A sealed notice's words: "3 new messages", "Mentioned you", a call's. */
    val body: String,
    /** When it was last posted. */
    val at: Long,
    /** When its newest message was read; 0 for a sealed notice. */
    val readAt: Long = 0,
    /** How many messages the last ring was for, and when it rang: reading those again does not ring. */
    val rung: Int = 0,
    val rungAt: Long = 0,
    /**
     * The id (libtacky's Message.id, `notify <Notify>` `message_id`) of the
     * newest message read, what Mark as read reads the chat up to (libtacky
     * 1.3.0 names a row by -id alone); "" when not known (a sealed notice,
     * or one an older build left).
     */
    val row: String = "",
  ) {
    val readable: Boolean get() = lines.isNotEmpty()

    /** The messages it stands for: what was read, or what a push counted, whichever is more; one at least. */
    val count: Int get() = maxOf(read, sealed, 1)

    /** Messages a push counted that the readable lines do not show yet. */
    val more: Int get() = if (readable) maxOf(0, sealed - read) else 0

    /** The words the notice shows when collapsed: the newest message, or the push's. */
    val text: String get() = (lines.lastOrNull { !it.mine } ?: lines.lastOrNull())?.let { if (it.sender.isEmpty()) it.text else "${it.sender}: ${it.text}" } ?: body

    /** A room's notice: the page and the headless backend name a room `room@service?join`, and its lines carry a sender. */
    val room: Boolean get() = jid.endsWith("?join") || lines.any { it.sender.isNotEmpty() }
  }

  /** What a notice offers beside its tap (NoticeActions): its own words only, never a sealed notice's. */
  enum class Action { REPLY, MARK_READ }

  /**
   * The actions of a notice: a
   * readable one can be answered, and marked read once it knows the id
   * of its newest message; a sealed one (a push's summary, or anything
   * while the messages are locked) offers neither, so nothing of the chat
   * can be done from the lock screen.
   */
  fun actions(n: Notice): List<Action> = when {
    !n.readable -> emptyList()
    n.row.isNotEmpty() -> listOf(Action.REPLY, Action.MARK_READ)
    else -> listOf(Action.REPLY)
  }

  /** What to post: the notice, and whether it may ring (the caller may still keep it quiet). */
  data class Post(val notice: Notice, val alert: Boolean)

  /**
   * The chat's key, `acc\u001fjid` as PushNotices.normKey writes it, with a
   * room's `?join` dropped: the page and the headless backend name a room by
   * its bookmark's `room@service?join`, a push by the bare address, and the
   * three are the same chat, one notice.
   */
  fun key(rawKey: String): String = PushNotices.normKey(rawKey.removeSuffix("?join"))

  /**
   * The most of a message a line keeps, in characters: more than a notice
   * shows. Android takes a megabyte in one call, and past it posts nothing;
   * the lines go twice into a notice (drawn, and in its state).
   */
  const val MAX_TEXT = 2_000

  /** A message read out of the store, for the chat whose notice is `prev` (null: none showing). */
  fun readable(
    prev: Notice?, key: String, acc: String, jid: String, title: String, sender: String, text: String,
    unread: Int, now: Long, row: String = "",
  ): Post {
    val kept = if (prev != null && prev.readable) prev.lines else emptyList()
    val lines = (kept + Line(sender, if (text.length > MAX_TEXT) text.take(MAX_TEXT) + "…" else text, now)).takeLast(MAX_LINES)
    val read = if (unread > 0) maxOf(unread, lines.size) else (if (prev != null && prev.readable) prev.read + 1 else 1)
    // Messages a push just rang for (or this notice did), read now: no second ring.
    val echo = prev != null && now >= prev.rungAt && now - prev.rungAt < COVER_MS && read <= prev.rung
    // The reader is the authority from here: whatever a push counted is read now.
    val n = Notice(
      key, acc, jid, title, lines, read, 0, "", now, now,
      rung = if (echo) prev!!.rung else read, rungAt = if (echo) prev!!.rungAt else now,
      row = row.ifEmpty { if (prev != null && prev.readable) prev.row else "" },
    )
    return Post(n, !echo)
  }

  /**
   * The person's reply from the notice (Reply, NoticeActions), shown under
   * the messages as theirs, as Android expects of an inline reply: the
   * notice stays, no ring; `text` the reply, or the words saying it was
   * not sent. Null when the chat's notice is no longer readable (read
   * elsewhere, sealed meanwhile): nothing to add a line to.
   */
  fun replied(prev: Notice?, text: String, now: Long, pending: String = ""): Notice? {
    if (prev == null || !prev.readable) return null
    val lines = (prev.lines + Line("", text, now, mine = true, pending = pending)).takeLast(MAX_LINES)
    return prev.copy(lines = lines, at = now)
  }

  /**
   * A reply that waited for a backend (`pending` its words) is settled:
   * its "Sending: …" line, the newest one for these words, now says `text`
   * (the reply, or that it was not sent). Null when no such line is left
   * (read elsewhere, sealed, or out of the lines).
   */
  fun settled(prev: Notice?, pending: String, text: String, now: Long): Notice? {
    if (prev == null || !prev.readable || pending.isEmpty()) return null
    val i = prev.lines.indexOfLast { it.mine && it.pending == pending }
    if (i < 0) return null
    val lines = prev.lines.toMutableList()
    lines[i] = lines[i].copy(text = text, pending = "")
    return prev.copy(lines = lines, at = now)
  }

  /**
   * A reply that waited and could not be sent (`text` says so with its
   * words), for a chat with no readable notice to say it under (`prev`:
   * swiped away, tapped, or sealed since): a notice of its own, so the
   * reply is never lost without a word (not drawn as the person's own
   * line: with no other, Android would title the notice "You"). `closed` (the messages locked with
   * the phone): `sealedText` instead, without the words.
   */
  fun unsent(prev: Notice?, key: String, acc: String, jid: String, title: String, text: String, sealedText: String, closed: Boolean, now: Long): Notice {
    if (!closed) replied(prev, text, now)?.let { return it }
    val n = prev ?: Notice(key, acc, jid, title.ifEmpty { addressTitle(jid) }, emptyList(), 0, 0, "", now)
    return if (closed) n.copy(lines = emptyList(), body = sealedText, at = now)
    else n.copy(lines = listOf(Line("", text, now)), at = now)
  }

  /**
   * A push for the chat whose notice is `prev`: the sealed notice to post,
   * or null when the readable one showing already has these messages.
   */
  fun sealed(prev: Notice?, key: String, acc: String, jid: String, title: String, body: String, count: Int, now: Long): Post? {
    if (prev != null && prev.readable) {
      // The trailing push of a burst the reader has shown, or a repeat.
      if (count <= prev.read || (now >= prev.readAt && now - prev.readAt < COVER_MS)) return null
      // More than was read, and long after: the rest has not reached the
      // reader. The messages read stay; one line says what is still to come.
      if (count <= prev.sealed) return null
      return Post(prev.copy(sealed = count, at = now, rung = count, rungAt = now), true)
    }
    return Post(Notice(key, acc, jid, title, emptyList(), 0, count, body, now, rung = count, rungAt = now), true)
  }

  /**
   * A sealed notice the call tier titled by the address alone (libtacky's
   * `notify <Sealed>` before 1.5.0 carried no name; SealedNotices.title),
   * when a push for the same message names the sender (`title`, mod_apush's
   * roster name or the message's XEP-0172 `<nick/>`, the address beside it): the notice under
   * that name, else null. The call tier's session takes a message before
   * the push for it arrives, so the push finds it told of already and is
   * not shown (ShellNotifications.showSealed); its name is what it adds (the
   * owner, 2026-12-21: a Telegram contact on the lock screen as
   * "5550001234"). Never over a name the notice has, nor over a readable one.
   */
  fun named(prev: Notice?, title: String, now: Long): Notice? {
    if (prev == null || prev.readable || title.isBlank() || title == prev.title) return null
    // As it is titled now, or was before the escapes were undone (a notice from before the update).
    if (prev.title !in setOf(NoticeWho.title("", NoticeWho.address(prev.jid)), addressTitle(prev.jid), node(prev.jid))) return null
    return prev.copy(title = title, at = now)
  }

  /** The short form of a contact's or a room's address: its local part (SealedNotices, push_notice.rs). */
  fun addressTitle(jid: String): String = unescape(node(jid))

  fun unescape(node: String): String = ESCAPE.replace(node) { it.groupValues[1].toInt(16).toChar().toString() }

  private fun node(jid: String): String = jid.substringBefore('?').substringBefore('/').substringBefore('@').ifEmpty { jid }

  /** XEP-0106's ten escapes; any other backslash stays (the page's unescapeNode, push_notice.rs). */
  private val ESCAPE = Regex("\\\\(20|22|26|27|2f|3a|3c|3e|40|5c)", RegexOption.IGNORE_CASE)

  /**
   * A message that came while the messages were closed
   * (DeviceLock.kt; libtacky's `notify <Sealed>`, which says who and never
   * what), for the chat whose notice is `prev`: `count` how many came since
   * the lock. Unlike a push's, the count starts at the lock, so a readable
   * notice from before is counted on top of ("3 new messages" for the one
   * read and two since) rather than being taken to show them already;
   * anything else is a sealed notice of that many, the larger of a push's
   * count and this one where a push's is showing. It rings: these are new
   * messages.
   *
   * Never with the lines of a readable notice from before the lock: they
   * are the message text, and a ring that woke the screen would show them
   * over the keyguard again. The
   * lock seals them ([seal]); this drops any still there.
   *
   * `another`: this message is one more than the sealed notice showing
   * says, whatever `count` is: the count is the process's, and a process
   * that ended meanwhile (a push job's) leaves the notice with more.
   */
  fun locked(prev: Notice?, key: String, acc: String, jid: String, title: String, body: String, count: Int, now: Long, another: Boolean = false): Post {
    val least = if (another && prev != null && !prev.readable) prev.sealed + 1 else 0
    // What was read before the lock (a readable notice, or one [seal]ed at
    // the lock, which keeps its `read`) is counted under the new ones.
    if (prev != null && prev.read > 0) {
      val n = maxOf(prev.read + count, if (prev.readable) 0 else prev.sealed, least)
      return Post(Notice(key, acc, jid, title, emptyList(), prev.read, n, PushNotices.newMessages(n), now, rung = n, rungAt = now), true)
    }
    val n = maxOf(count, prev?.sealed ?: 0, least, 1)
    return Post(Notice(key, acc, jid, title, emptyList(), 0, n, if (n == count) body else PushNotices.newMessages(n), now, rung = n, rungAt = now), true)
  }

  /**
   * A readable notice made sealed as the messages close or the screen goes
   * off over a secure keyguard (DeviceLock): the chat and
   * how many, never what. Null for a notice that is sealed already. It does
   * not ring: nothing new came; its ring is kept, so the reader's next
   * line for the same messages does not ring either.
   */
  fun seal(prev: Notice, now: Long): Notice? {
    if (!prev.readable) return null
    val n = prev.count
    return Notice(prev.key, prev.acc, prev.jid, prev.title, emptyList(), prev.read, n, PushNotices.newMessages(n), now, rung = prev.rung, rungAt = prev.rungAt)
  }

  /**
   * A message read while the notices are sealed (between the screen
   * going off or DeviceLock's close and the person's return: one the page had in hand
   * as the tier closed): the chat and how many, never what. `unread` is
   * tacky's count for the chat (0: not known, one more than shown). It
   * rings: it is new.
   */
  fun readWhileSealed(prev: Notice?, key: String, acc: String, jid: String, title: String, unread: Int, now: Long): Post {
    val n = if (unread > 0) unread else (prev?.count ?: 0) + 1
    return Post(Notice(key, acc, jid, title, emptyList(), prev?.read ?: 0, n, PushNotices.newMessages(n), now, rung = n, rungAt = now), true)
  }

  /**
   * The notice under the name its conversation's shortcut carries
   * (`label`, ChatShortcuts.labelOf; null or "": none): the shade titles a
   * conversation by its shortcut's label, and in a 1:1 draws the chat's
   * name again above the messages wherever the two differ, so the notice
   * takes the label, and the chat is named once.
   */
  fun titled(n: Notice, label: String?): Notice = if (label.isNullOrEmpty() || label == n.title) n else n.copy(title = label)

  /**
   * Who says a room's line that names no sender (a pin, a reply that was
   * not sent, a message without a nick): the room by its address, never by
   * the notice's own title. The shade draws a group's sender under the
   * title, so the title again there read as the room's notice twice, an
   * empty one and one with the words.
   */
  fun roomVoice(n: Notice): String {
    val short = addressTitle(n.jid)
    return if (short.equals(n.title.trim(), ignoreCase = true)) NoticeWho.address(n.jid) else short
  }

  /** "2 more new messages": the line under a readable notice for what a push counted beyond it. */
  fun moreText(more: Int): String = NoticeWords.current.moreNewMessages(more)

  // -- the shade ---------------------------------------------------------------

  /**
   * The notices showing, by key: the system's active list, and the ones
   * just posted that it does not list yet (younger than [RECENT_MS]; an
   * older one missing from it was swiped away). Where both have a key, the
   * later post wins.
   */
  fun shade(active: List<Notice>, posted: Map<String, Notice>, now: Long): LinkedHashMap<String, Notice> {
    val out = LinkedHashMap<String, Notice>()
    for (n in active) out[n.key] = n
    for ((k, n) in posted) {
      val a = out[k]
      if (a == null) {
        if (now - n.at < RECENT_MS) out[k] = n
      } else if (n.at > a.at) {
        out[k] = n
      }
    }
    return out
  }

  /**
   * At most this many chat notices at once. Android refuses a package's
   * notices past about 50, and then a real message's is lost too: ~50
   * strangers' contact requests or messages would do it (the native audit
   * 2026-12-07, B5-L2).
   */
  const val MAX_CHATS = 24

  /**
   * The notices to take down before one for `adding` goes up, so no more
   * than [cap] show: the oldest posted first. None when `adding` shows
   * already (it is replaced, not added).
   */
  fun overflow(shade: Map<String, Notice>, adding: String, cap: Int = MAX_CHATS): List<String> {
    if (shade.containsKey(adding) || shade.size < cap) return emptyList()
    return shade.values.sortedBy { it.at }.take(shade.size - cap + 1).map { it.key }
  }

  /** The group summary's words. */
  data class Summary(val title: String, val text: String, val lines: List<String>)

  /** What becomes of the group summary ([summaryStep]). */
  enum class SummaryStep { POST, LEAVE, CANCEL }

  /**
   * What the group summary does with `chats` chat notices showing and the
   * summary up or not (`up`). Android takes a summary's children down with
   * it when the app cancels it (NotificationManagerService's
   * cancelGroupChildrenLocked, the app's own cancel too): so it is never
   * cancelled while a chat's notice shows -- the one notice left after a
   * read, or a chat's push that has just withdrawn the account's
   * senderless one, went with it, after its sound (the owner's phone,
   * 2026-12-22). From two chats it is posted; with one left under it, it
   * stays, updated, and the shade shows that chat alone; it goes only with
   * the last.
   */
  fun summaryStep(chats: Int, up: Boolean): SummaryStep = when {
    chats >= 2 -> SummaryStep.POST
    chats == 1 -> if (up) SummaryStep.POST else SummaryStep.LEAVE
    else -> if (up) SummaryStep.CANCEL else SummaryStep.LEAVE
  }

  /**
   * The group summary: "5 new messages", "from 2 chats", a line per chat;
   * null for fewer than two chats, or, [one] (a summary kept over the last
   * chat, [summaryStep]), for none.
   */
  fun summary(notices: Collection<Notice>, one: Boolean = false): Summary? {
    if (notices.isEmpty() || (notices.size < 2 && !one)) return null
    val all = notices.toList()
    val total = all.sumOf { it.count }
    return Summary(PushNotices.newMessages(total), NoticeWords.current.fromChats(all.size), all.map(::line))
  }

  /** A chat's line in the summary: "Bob: hi" when read, "3 new messages from bob" when sealed. */
  fun line(n: Notice): String = when {
    n.readable -> "${n.title}: ${n.text}"
    n.sealed >= 1 -> NoticeWords.current.messagesFrom(PushNotices.newMessages(n.sealed), n.title)
    else -> n.title
  }

  // -- in the notification's extras --------------------------------------------

  fun toJson(n: Notice): String {
    val lines = JSONArray()
    for (l in n.lines) lines.put(JSONObject().put("s", l.sender).put("t", l.text).put("at", l.at).apply { if (l.mine) put("m", true) }.apply { if (l.pending.isNotEmpty()) put("p", l.pending) })
    return JSONObject()
      .put("key", n.key).put("acc", n.acc).put("jid", n.jid).put("title", n.title).put("lines", lines)
      .put("read", n.read).put("sealed", n.sealed).put("body", n.body).put("at", n.at).put("readAt", n.readAt)
      .put("rung", n.rung).put("rungAt", n.rungAt).put("row", n.row)
      .toString()
  }

  fun fromJson(text: String?): Notice? {
    if (text.isNullOrEmpty()) return null
    return try {
      val o = JSONObject(text)
      val a = o.optJSONArray("lines") ?: JSONArray()
      val lines = (0 until a.length()).mapNotNull { i ->
        a.optJSONObject(i)?.let { Line(it.optString("s"), it.optString("t"), it.optLong("at"), it.optBoolean("m"), it.optString("p")) }
      }
      val key = o.optString("key")
      if (key.isEmpty()) return null
      Notice(
        key, o.optString("acc"), o.optString("jid"), o.optString("title"), lines,
        o.optInt("read"), o.optInt("sealed"), o.optString("body"), o.optLong("at"), o.optLong("readAt"),
        o.optInt("rung"), o.optLong("rungAt"), o.optString("row"),
      )
    } catch (_: JSONException) {
      null
    }
  }
}
