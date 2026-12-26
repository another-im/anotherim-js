package im.another.messenger

import android.content.Context
import org.json.JSONObject

/**
 * libtacky's `notify <Sealed>` told by the shell, so a message is told
 * with the messages locked too, before the fingerprint. While the
 * messages' tier is closed every account is connected in its call tier
 * (DeviceLock.kt), which keeps each message sealed for the main tier and
 * says who wrote, never what. The page tells that when it runs
 * (state/notifications.ts onSealed), but in the background its WebView is
 * paused, and the call tier's session is up, so the server pushes nothing
 * either: here the shell tells it, from the backend's own frame
 * (native_calls.rs forwards it as `notify.Sealed`), for the app's backend
 * out of sight and for a push job's (PushConnectWorker) alike.
 *
 * As the page words it, with what the shell knows: the chat's name as a
 * notice showing for it has it, else the address's local part; "N new
 * messages", N counted since the lock (or the chat's notice went). A
 * room's message only where it names us (libtacky 1.5.0's `mention`) or the
 * page's list has the room on every message (PushMutes.loud): libtacky takes
 * what it says here for told, so nothing rings for it after the unlock; a mention
 * alerts unless the page's mute list silences the room outright (the push
 * review of 2026-12-22, M13). A room's private
 * message and a one-to-one are, unless the page's mute list (PushMutes)
 * drops the chat, and quietly where it lets only mentions through. A
 * repeat inside PushNotices' window updates the notice without a ring, so
 * a push's summary of the same message and this notice ring once. Of a
 * chat's messages this device cannot read only the first rings until the
 * chat is read (`quiet` on the rest, which are counted).
 *
 * What a clear message's file is (`file_kind`, `file_duration`, libtacky
 * 1.5.0) is content as its words are, and stays out of the notice too.
 *
 * The decision is plain JVM (SealedNoticesTest).
 */
object SealedNotices {
  /**
   * One `notify <Sealed>`: `kind` chat, pm, groupchat or
   * secret; for a pm `chat` is the room and `nick` the member, for a secret
   * chat's OTR message the sender's full JID, the secret chat's own.
   */
  data class Sealed(
    val acc: String, val chat: String, val nick: String, val kind: String, val silent: Boolean,
    /**
     * The name a 1:1 message gives its sender (libtacky 1.5.0's `name`, its
     * XEP-0172 `<nick/>`, as a gateway names its contacts), "" for none:
     * the roster is in the closed tier, and without it a gateway's contact
     * was named by its number (the owner, 2026-12-21: "5550001234").
     */
    val name: String = "",
    /** A room's message that names us (libtacky 1.5.0's `mention`). */
    val mention: Boolean = false,
    /** When it came, libtacky's `timestamp` in ms (0: not said). */
    val ts: Long = 0,
    /** A 1:1 message with no key for this device (libtacky 1.5's `unreadable`): unlocking will not show it either. */
    val unreadable: Boolean = false,
    /**
     * An unreadable message of a chat that alerted for one already and was
     * not read since (libtacky 1.5.0's `quiet`): counted, no second alert.
     */
    val quiet: Boolean = false,
  ) {
    /** The page's key for the chat (state/notifications.ts keyFor(acc, chat)). */
    val key: String get() = PushNotices.keyOf(acc, chat)

    /**
     * The chat the notice's tap opens: a room's own `room?join` (the call
     * tier names it bare), a private message's `room/nick`, never a 1:1
     * chat with the room's address; [key] stays [chat]'s.
     */
    val opens: String get() = when {
      kind == "groupchat" && !chat.endsWith("?join") && '/' !in chat -> "$chat?join"
      kind == "pm" && nick.isNotEmpty() && '/' !in chat -> "$chat/$nick"
      else -> chat
    }
  }

  fun parse(args: JSONObject): Sealed? {
    val acc = args.optString("acc")
    val chat = args.optString("chat").ifEmpty { args.optString("jid") }
    if (acc.isEmpty() || chat.isEmpty()) return null
    return Sealed(
      acc, chat, args.optString("nick"), args.optString("kind").ifEmpty { "chat" }, flag(args.opt("silent")),
      args.optString("name").trim(), flag(args.opt("mention")), args.optLong("timestamp", 0L) / 1000,
      unreadable = args.optString("unreadable").isNotEmpty(), quiet = flag(args.opt("quiet")),
    )
  }

  private fun flag(v: Any?): Boolean = when (v) {
    is Boolean -> v
    is Number -> v.toInt() != 0
    is String -> v == "1" || v == "true"
    else -> false
  }

  /** Whether and how it shows, by the page's mute list for the account. */
  fun decide(s: Sealed, rules: Map<String, PushMutes.Rule>, now: Long, loud: Boolean = false): PushMutes.Decision {
    if (s.kind == "groupchat") {
      if (!s.mention && !loud) return PushMutes.Decision.DROP
      return PushMutes.decide(rules, s.chat, false, now, mention = s.mention)
    }
    if (s.kind == "secret") {
      // Quiet where the page muted the secret chat or the contact's
      // ordinary chat, whichever says less.
      val own = PushMutes.decide(rules, s.chat, false, now)
      val contact = PushMutes.decide(rules, s.chat.substringBefore('/'), false, now)
      return listOf(own, contact).firstOrNull { it == PushMutes.Decision.DROP }
        ?: listOf(own, contact).firstOrNull { it == PushMutes.Decision.SILENT }
        ?: PushMutes.Decision.SHOW
    }
    return PushMutes.decide(rules, s.chat, false, now)
  }

  private fun local(jid: String): String = ChatNotices.addressTitle(jid)

  /**
   * The notice's title: the name a notice showing for the chat has
   * (`known`), else the name a 1:1 message gives its sender (as a push's
   * summary names them, mod_apush's `<nick/>` fallback), else the address's.
   */
  fun title(s: Sealed, known: String?): String {
    // A secret chat's notice names no one, as the page's does: its device's address is no title for a lock screen.
    if (s.kind == "secret") return SECRET_TITLE
    // A room's notice titled by a sealed one before says "nick · room": the room's address then.
    if (!known.isNullOrEmpty() && s.kind != "groupchat") return known
    // A name nobody vouched for stands with the address, as the page's
    // title has it (stranger-name.ts withAddress; the push review, NL3).
    if (s.kind == "chat" && s.name.isNotEmpty()) return withAddress(s.name, NoticeWho.address(s.chat))
    // One with no name by the whole address.
    if (s.kind == "chat") return withAddress("", NoticeWho.address(s.chat))
    return if (s.kind in setOf("pm", "groupchat") && s.nick.isNotEmpty()) "${s.nick} · ${local(s.chat)}" else local(s.chat)
  }

  /** "Name (address)", or the address alone, in one line ([NoticeWho.title]). */
  fun withAddress(name: String, address: String): String =
    NoticeWho.title(name, address)

  /** The page's words for a secret chat's notice (state/notifications.ts), in the app's language. */
  val SECRET_TITLE get() = NoticeWords.current.secretChat()
  val SECRET_BODY get() = NoticeWords.current.secretMessage()

  /**
   * The notice's text: how many, or for a secret chat only that there is
   * one. A message this device cannot read is said so while it is the only
   * one waiting; beside others it is counted as they are, so no message is
   * left out of the number.
   */
  fun body(s: Sealed, n: Int): String = when {
    s.kind == "secret" -> SECRET_BODY
    s.unreadable && n == 1 -> NoticeWords.current.unreadable()
    else -> PushNotices.newMessages(n)
  }

  private val counts = HashMap<String, Int>()

  /** How many came for the chat since the lock (ShellNotifications.sealAll) or its notice went, this one counted. */
  @Synchronized
  fun count(key: String): Int {
    val n = (counts[key] ?: 0) + 1
    counts[key] = n
    return n
  }

  /** The chat was read or the messages opened: counted from one again. */
  @Synchronized
  fun forget(key: String? = null) {
    if (key == null) counts.clear() else counts.remove(key)
  }

  /** The most messages [again] remembers. */
  const val TOLD_KEPT = 512

  /** By chat and id, the archive id it came with, "" for none. */
  private val toldIds = LinkedHashMap<String, String>()

  /**
   * Whether a `<Sealed>` naming any of `ids` was told for the chat
   * already, these noted: libtacky tells one message live and again from
   * the call tier's archive walk (its archive id as `server_id`), and a
   * message is counted and rung once, whether its notice still shows, was
   * read or was swiped away. Kept past [forget]: a count starts again at a
   * lock or a read, a message stays the same one.
   */
  @Synchronized
  fun again(key: String, ids: List<String>): Boolean {
    val sid = PushNotices.archiveId(ids)
    // With an archive id on both sides that alone tells (PushNotices.known).
    val was = ids.any { id -> toldIds[key + "\u001f" + id]?.let { id == sid || sid.isEmpty() || it.isEmpty() || it == sid } == true }
    for (id in ids) {
      toldIds.remove(key + "\u001f" + id)
      toldIds[key + "\u001f" + id] = sid
    }
    while (toldIds.size > TOLD_KEPT) toldIds.remove(toldIds.keys.first())
    return was
  }

  /** When a sealed message of each account was last put up ([show]), by the account as PushNotices.noticeJid writes it. */
  private val postedAt = HashMap<String, Long>()

  /** When `acc`'s last sealed message was put up here, 0 for none in this process: what a push that names no chat was for. */
  @Synchronized
  fun posted(acc: String): Long = postedAt[PushNotices.noticeJid(acc)] ?: 0L

  @Synchronized
  private fun notePosted(acc: String, now: Long) {
    postedAt[PushNotices.noticeJid(acc)] = now
  }

  /** For the tests: a new process. */
  @Synchronized
  fun forgetTold() {
    toldIds.clear()
    postedAt.clear()
  }

  /** Show one, as decided. */
  fun show(context: Context, args: JSONObject, now: Long = System.currentTimeMillis()) {
    val s = parse(args) ?: return
    NoticeWords.install(context)
    val decision = decide(s, PushMutes.rules(context, s.acc), now, PushMutes.loud(context, s.acc, s.chat.removeSuffix("?join")))
    if (decision == PushMutes.Decision.DROP) return
    val key = ChatNotices.key(s.key)
    val ids = PushNotices.idsOf(args)
    // Before it is counted: a message read elsewhere already, or one told before.
    if (ShellNotifications.sealedRead(context, key, ids, s.ts)) {
      PushLog.say("notice: a sealed message read elsewhere already, not told (${PushLog.chat(s.acc, s.chat)})")
      return
    }
    if (again(key, ids)) {
      PushLog.say("notice: a sealed message told twice, not told again (${PushLog.chat(s.acc, s.chat)})")
      return
    }
    val n = count(key)
    val called = title(s, ShellNotifications.titleOf(context, s.key))
    if (s.kind == "chat" && s.name.isNotEmpty()) MissedCalls.known(key, called)
    // A quiet one rings nothing and holds back no ring either: a message
    // that can be read, seconds later, is the chat's to ring for.
    val repeat = s.quiet || !PushNotices.alerts(key, now)
    ShellNotifications.showLocked(
      context, s.key, called, body(s, n), s.acc, s.opens, n,
      silent = decision == PushMutes.Decision.SILENT || repeat, quietChannel = s.silent,
      ids = ids, ts = s.ts, another = s.quiet,
    )
    notePosted(s.acc, now)
  }
}
