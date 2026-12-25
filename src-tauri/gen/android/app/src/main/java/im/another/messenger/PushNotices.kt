package im.another.messenger

import org.json.JSONObject

/**
 * The words of a push's notices, apart from Android's notification classes so
 * the JVM tests can read them (PushNoticesTest). A push never carries a
 * message's text: what PushCrypto.open hands back is the sender, the count
 * and the kind (push_notice.rs words the title and "3 new messages"), and
 * the group summary lists a sealed chat by those alone: "3 new messages
 * from alice" (ChatNotices.summary). In the app's language (NoticeWords).
 */
object PushNotices {
  /** A push as PushServiceImpl shows it. */
  data class Push(
    val acc: String, val jid: String, val call: Boolean, val title: String, val body: String, val count: Int,
    val mention: Boolean = false,
    /** Sent quietly (the summary's `silent`): posted on [QUIET_CHANNEL]. */
    val silent: Boolean = false,
    /** The message's id and archive id, as far as the summary names them ([told]). */
    val ids: List<String> = emptyList(),
    /**
     * The chat was read or written on another device (the summary's `kind:
     * "read"`, push_android.rs): nothing to show, its notice to withdraw.
     */
    val read: Boolean = false,
    /**
     * The call this push's summary names (`id`, [ids]' first) is over
     * (mod_apush's `kind: "callend"`): answered or declined on another device
     * of the account, or given up by the caller ([retracted]). Nothing to
     * show; the ring for it stops (CallCoordinator.pushEnded).
     */
    val callEnd: Boolean = false,
    /** A [callEnd] whose caller gave up (`reason: "retracted"`): shown as a missed call. */
    val retracted: Boolean = false,
    /**
     * Someone asks to be a contact (mod_apush's `kind: "subscribe"`,
     * push_android.rs): "Wants to be your contact[: line]", and no connect
     * run waits for a message that is not coming.
     */
    val subscribe: Boolean = false,
    /**
     * The chat the notice opens (push_notice.rs notice_chat): [jid], but a
     * room's message as the room's own `room@service?join`, never a 1:1
     * chat with the room's bare address. [key] stays [jid]'s: one chat.
     */
    val chat: String = jid,
    /**
     * The server's time of the summary (mod_apush's `t`, unix ms; 0 for
     * none): a message's, or the read's for a [read] push (PushStamps).
     */
    val t: Long = 0L,
    /**
     * The wake for the encrypted rooms on mentions only (mod_apush's
     * `kind: "sealed"`): nothing to show, a run reads them. [any]: the
     * sender said that somebody is mentioned; [jid] and [title] are then
     * the room's (MentionNotices). With [acc] "" a wake that did not open.
     */
    val sealed: Boolean = false,
    val any: Boolean = false,
  ) {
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

  /**
   * A chat's notice key, `acc\u001fjid`, both sides as [noticeJid] writes
   * them and a room's `?join` left out, as the page's keyFor leaves it out:
   * the call tier's `<Sealed>` for a room's invite names `room?join`, the
   * page reading the room the bare address, and the two are one notice.
   */
  fun keyOf(acc: String, jid: String): String = noticeJid(acc) + "\u001f" + noticeJid(jid.removeSuffix("?join"))

  /** A key as the page or an older shell spelled it, in [keyOf]'s form. */
  fun normKey(key: String): String {
    val at = key.indexOf('\u001f')
    return if (at < 0) noticeJid(key) else keyOf(key.substring(0, at), key.substring(at + 1))
  }

  fun newMessages(count: Int): String = NoticeWords.current.newMessages(count)

  /** A mention's body (push_notice.rs `mentioned`): "Mentioned you", "Mentioned you · 3 new messages". */
  fun mentioned(count: Int): String = NoticeWords.current.mentioned(count)

  /**
   * A body push_notice.rs words in English where the summary names no
   * chat, in the app's language: "New message", "New message (ann@x)",
   * and a call's "Open another.im to answer."; anything else as it came.
   * `accName` names the account in place of its JID (AccountNames).
   */
  fun generic(body: String, accName: String = ""): String {
    val w = NoticeWords.current
    return when {
      body.isEmpty() || body == "New message" -> w.newMessage()
      body.startsWith("New message (") -> w.newMessage() + if (accName.isNotEmpty()) " ($accName)" else body.removePrefix("New message")
      body == "Open another.im to answer." -> w.openToAnswer()
      else -> body
    }
  }

  /**
   * The chat a notice for `jid` opens: `chat` as push_android.rs wrote it
   * when it names that very chat (`jid`, or `jid?join` for a room), else
   * `jid` itself.
   */
  fun chatOf(jid: String, chat: String): String = if (chat == jid || chat == "$jid?join") chat else jid

  /**
   * PushCrypto.open's JSON: `{"acc","jid","chat","kind","title","body","count","mention","silent","ids","reason","status","t","any"}`; `kind` `voip`, `read`, `callend`, `subscribe`, `sealed` or `alert`.
   * `names` is an account's name, "" for none (AccountNames.of): a push naming no chat says it rather than the JID.
   */
  fun fromOpen(out: JSONObject, names: (String) -> String = { "" }): Push {
    val count = out.optInt("count", 1).coerceAtLeast(1)
    val jid = out.optString("jid")
    val call = out.optString("kind") == "voip"
    // A call over elsewhere: only with a caller and its sid to stop.
    val callEnd = !call && jid.isNotEmpty() && out.optString("kind") == "callend"
    // Read elsewhere: only with a chat to withdraw; one naming none is a message push as before.
    val read = !call && jid.isNotEmpty() && out.optString("kind") == "read"
    // A contact request: only from someone, as push_notice.rs words it.
    val subscribe = !call && jid.isNotEmpty() && out.optString("kind") == "subscribe"
    val sealed = !call && out.optString("kind") == "sealed"
    // Only a JSON `true` is a mention, as the summary's own flag.
    val mention = !call && out.opt("mention") == true
    // Sent quietly: only a JSON `true` again, and never a call, which rings.
    val silent = !call && out.opt("silent") == true
    // The body is push_notice.rs's count or the generic words; a JSON from
    // anything else is not trusted to be: with a sender it is the count again.
    val body = when {
      call -> generic(out.optString("body"))
      // The line the request carried, its whitespace collapsed (push_notice.rs wants_contact).
      subscribe -> NoticeWords.current.wantsContact(out.optString("status").trim().split(Regex("\\s+")).filter { it.isNotEmpty() }.joinToString(" "))
      jid.isNotEmpty() -> if (mention) mentioned(count) else newMessages(count)
      else -> generic(out.optString("body"), names(out.optString("acc")))
    }
    // A call's push naming no caller is titled "Incoming call" by push_notice.rs.
    val title = out.optString("title").let { if (call && it == "Incoming call") NoticeWords.current.incomingCall() else it }
    val ids = out.optJSONArray("ids")?.let { a -> (0 until a.length()).map { a.optString(it) }.filter { it.isNotEmpty() } } ?: emptyList()
    return Push(out.optString("acc"), jid, call, title, body, count, mention, silent, ids, read,
      callEnd, callEnd && out.optString("reason") == "retracted", subscribe, chatOf(jid, out.optString("chat")),
      out.optLong("t", 0L).coerceAtLeast(0L), sealed, sealed && jid.isNotEmpty() && out.opt("any") == true)
  }

  /**
   * The ids of a message a notice is for, as the page hands them over the
   * bridge (one a line, state/notifications.ts) or a `notify <Notify>`
   * names them (`id`, `server_id`): "" ones dropped.
   */
  fun idsOf(lines: String): List<String> = lines.split('\n').map { it.trim() }.filter { it.isNotEmpty() }

  fun idsOf(notify: JSONObject): List<String> = listOf(notify.optString("id"), notify.optString("server_id")).filter { it.isNotEmpty() }

  /**
   * The messages told of lately, by chat key and id: the server may push a
   * message the live session has shown already (it pushes while the session
   * is held inactive, XEP-0352, or not answering), and the live session may
   * read one a push has announced, minutes later, when the held stanzas
   * come. mod_apush's summary names the message (`id`, `archive_id`) and
   * libtacky's notices the same two, so one message is told of once: a push
   * for a message told of is not posted ([told]), and a live notice for one
   * a push told of updates it without a second sound ([toldByPush]).
   * The counts and windows of ChatNotices stay for the pushes and notices
   * that name no id (an older server, an older backend). In memory: the
   * page, the push service and the headless run share the process.
   */
  const val TOLD_KEPT = 1024

  /** How a message was told of ([toldIds]' values). */
  private enum class Told { LIVE, PUSH, READ }

  private val toldIds = object : LinkedHashMap<String, Told>(64, 0.75f, true) {
    override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Told>): Boolean = (size > TOLD_KEPT).also { if (it) archived.remove(eldest.key) }
  }

  private fun toldKey(key: String, id: String) = ChatNotices.key(key) + "\u001f" + id

  /** The archive id each of [toldIds]' own ids came with, where it had one. */
  private val archived = HashMap<String, String>()

  /** The archive id among a message's `ids` (its own, then the archive's, as every caller lists them), "" where it names one alone: which that is, is not said. */
  fun archiveId(ids: List<String>): String = if (ids.size > 1) ids.last() else ""

  /**
   * The ids of `ids` to find a message told of by: with an archive id on both
   * sides that alone tells, since a sender may use an own id again for another
   * message (some bots count from 1 at each start).
   */
  private fun known(key: String, ids: List<String>): List<Told> {
    val sid = archiveId(ids)
    return ids.mapNotNull { id ->
      val k = toldKey(key, id)
      val was = archived[k].orEmpty()
      if (id != sid && sid.isNotEmpty() && was.isNotEmpty() && was != sid) null else toldIds[k]
    }
  }

  /** Whether any of `ids` was told of for the chat `key`, by a push or the live session, or read since. */
  @Synchronized
  fun told(key: String, ids: List<String>): Boolean = known(key, ids).isNotEmpty()

  /** Whether a push told of any of `ids` for the chat `key` (and the chat was not read since). */
  @Synchronized
  fun toldByPush(key: String, ids: List<String>): Boolean = Told.PUSH in known(key, ids)

  /** Whether any of `ids` of the chat `key` was read elsewhere ([noteRead]): never posted again. */
  @Synchronized
  fun wasRead(key: String, ids: List<String>): Boolean = Told.READ in known(key, ids)

  /**
   * `ids` told of for `key`, by a push or a sealed notice of the call tier
   * (`byPush`: who, never what) or the live session; a push never takes a
   * live one's place, nor anything a read's.
   */
  @Synchronized
  fun noteTold(key: String, ids: List<String>, byPush: Boolean) {
    val sid = archiveId(ids)
    for (id in ids) {
      val k = toldKey(key, id)
      // The own id of another message told of before is this one's now.
      val was = if (id != sid && sid.isNotEmpty() && archived[k].let { it != null && it != sid }) null else toldIds[k]
      if (id != sid && sid.isNotEmpty()) archived[k] = sid
      toldIds[k] = when {
        was == Told.READ -> Told.READ
        byPush && (was == null || was == Told.PUSH) -> Told.PUSH
        else -> Told.LIVE
      }
    }
  }

  /**
   * The chat `key` was read elsewhere (ShellNotifications.readElsewhere):
   * every message of it told of so far, and `ids` (the read push's own),
   * is read, so a catch-up telling one again posts nothing. `told` false: a
   * read of an older message, `ids` alone are read.
   */
  @Synchronized
  fun noteRead(key: String, ids: List<String>, told: Boolean = true) {
    val prefix = ChatNotices.key(key) + "\u001f"
    if (told) for (e in toldIds.entries) if (e.key.startsWith(prefix)) e.setValue(Told.READ)
    val sid = archiveId(ids)
    for (id in ids) {
      toldIds[toldKey(key, id)] = Told.READ
      if (id != sid && sid.isNotEmpty()) archived[toldKey(key, id)] = sid
    }
  }

  /** For the tests. */
  @Synchronized
  fun forgetTold() {
    toldIds.clear()
    archived.clear()
  }

  /** The channel of the chats' notices: new messages, with sound and a heads-up. */
  const val CHANNEL = "messages"

  /**
   * The channel of a message sent quietly (https://ns.another.im/silent/0, libtacky's
   * `notify <Notify>` / `<Sealed>` `silent`, mod_apush's sealed `silent`):
   * "Quiet messages", low importance, so it lands in the shade with no
   * sound, no vibration and no peek, as Telegram shows a silent message.
   * A user who wants them loud after all
   * can raise the channel in the system's settings.
   */
  const val QUIET_CHANNEL = "quiet_messages"

  /** The channel a chat's notice is posted on: [QUIET_CHANNEL] for a message sent quietly. */
  fun channelFor(silent: Boolean): String = if (silent) QUIET_CHANNEL else CHANNEL

  /**
   * How long after a chat's push notice alerted another push for that chat
   * only updates it, silently. The server can push one message several times
   * in a burst -- an announcement from the server itself reached each of an
   * account's sessions and their carbons, and a hibernated session pushed
   * every copy: three alerts for one message -- and nothing in a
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
}
