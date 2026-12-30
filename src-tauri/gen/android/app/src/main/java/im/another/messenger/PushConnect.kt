package im.another.messenger

import android.content.Context
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.util.Locale

/**
 * Connect-on-push, the rules (docs/push.md, "Connected by a push"): a push
 * that wakes the app while no activity is up starts the backend headless
 * (HeadlessBackend, PushConnectWorker), which connects, catches up and posts
 * the real notices, sender and text, where the push alone could say only
 * "who and how many". The push's summary goes up at once (held for the
 * run, it would wait minutes to hours when the expedited quota is spent
 * and the job runs as ordinary work) and
 * is kept here, marked shown, so the run knows what was announced: the
 * run's readable notice replaces it quietly ([quietOver]). A summary kept
 * by an older build, not shown, is still the run's fallback.
 *
 * Plain JVM apart from the preferences, so src/test runs it (PushConnectTest):
 * what a frame is, what a `notify <Notify>` becomes, when a run is over, and
 * which summaries it leaves to show.
 */
object PushConnect {
  const val TAG = "anotherim-pushconnect"

  /** The whole run, connect to stop: past it the summaries show for what is not done. */
  const val BUDGET_MS = 60_000L

  /** How long a call ringing on the run's backend keeps it up past BUDGET_MS, at most: the run's whole length then. */
  const val RINGING_MAX_MS = 150_000L

  /** No `message` or `notify` event for this long, with every account settled: done. */
  const val QUIET_MS = 4_000L

  /**
   * How long after an account's catch-up the run waits at least: libtacky
   * holds a catch-up's alerts up to 10 s for the read points
   * (notify.tcl ReadPointsWaitMs), and a run that ended 4 s after
   * `<CatchupDone>` took that silence for "nothing to alert for" (the push
   * review of 2026-12-22, H3).
   */
  const val READ_HOLD_MS = 11_000L

  /** [READ_HOLD_MS] as the runs use it; the worker's tests, which run in real time, set 0. */
  @Volatile
  var readHoldMs = READ_HOLD_MS

  /** An account connected this long with no catch-up running is settled (a resumed stream has none). */
  const val SETTLE_MS = 10_000L

  /** An account not connected by then has failed for this run. */
  const val CONNECT_MS = 20_000L

  /** How long a room's own catch-up holds a run for a sealed wake back, from its start. */
  const val ROOM_MS = 20_000L

  /** How long a sealed wake that no run could read is kept for the next one. */
  const val SEALED_KEPT_MS = 60 * 60_000L

  /** A wake that did not open ([Pending.unopened]) has a run at most this often: anybody who has the token can send one. */
  const val UNOPENED_EVERY_MS = 60_000L

  /** Whether a wake that did not open has a run at `now`, noting it; the others of the minute are dropped. */
  @Synchronized
  fun unopenedDue(context: Context, now: Long): Boolean {
    val last = prefs(context).getLong("unopened_at", 0L)
    if (last != 0L && now >= last && now - last < UNOPENED_EVERY_MS) return false
    prefs(context).edit().putLong("unopened_at", now).commit()
    return true
  }

  /** The quiet notice WorkManager shows on API 30, where an expedited job is a foreground service. */
  const val NOTICE_ID = 0x7f0a0002

  /** The tokens of the job's own requests; the backend answers them in order. */
  const val TOKEN_PREFIX = "headless-"

  /**
   * Opening an encrypted store (the push plan's item 2, "unlock with this
   * device"): `storage unlock`'s arguments for this device, the key
   * DeviceUnlock keeps, or null when it keeps none (strict passphrase mode)
   * or the Keystore will not open it. With null, the store stays shut and
   * the run ends in the fallback. On a split store this key opens the call tier only, where the run goes on
   * sealing ([callOnly]); the messages' key is never passed here.
   */
  @Volatile
  var unlock: (Context) -> JSONObject? = { DeviceUnlock.args(it) }

  /**
   * Whether a push may start the headless backend: never while the
   * activity exists (its page and backend announce for themselves, or the
   * summary goes up as before) or while the Tauri app's backend runs in the
   * process without it.
   */
  fun canTry(activityUp: Boolean, appUp: Boolean): Boolean = !activityUp && !appUp

  /**
   * Whether a run has anything to do: summaries kept, a push target to
   * declare, a notice's press waiting, or a call rung from a push (or
   * ringing) that only a backend can answer or decline.
   */
  fun wanted(pending: Boolean, targets: Boolean, errands: Boolean, ringing: Boolean): Boolean =
    pending || targets || errands || ringing

  /**
   * Whether a call's push starts a run: it names the caller (so it rang),
   * and no activity or app backend is up to take the propose; "Stay
   * connected"'s headless session (`holding`) takes it already.
   */
  fun callRun(jid: String, activityUp: Boolean, appUp: Boolean, holding: Boolean): Boolean =
    jid.isNotEmpty() && canTry(activityUp, appUp || holding)

  /** A chat's notice key as a push and the page both name it: a room's `?join` dropped, the case as PushNotices.keyOf writes it. */
  fun chatKey(key: String): String = PushNotices.normKey(key.removeSuffix("?join"))

  // -- the summaries waiting on a run -----------------------------------------

  /**
   * A push's summary, kept until a run settles its account or shows it.
   * `quiet`: PushMutes said SILENT; `silent`: the message was sent quietly
   * (the summary's flag), shown on the quiet channel. `ids`: the message's
   * ids as the summary names them (PushNotices.told); `shown`: the summary
   * went up when the push came, so it is no fallback and the run's notice
   * for the same message updates it without a second sound; `sealed`: the
   * wake for the encrypted rooms on mentions only, `ids` the messages the
   * run is to read. Nothing of it is ever shown but with `any`, the sender's
   * word that somebody is mentioned, and then by MentionNotices alone.
   */
  data class Pending(
    val key: String, val acc: String, val jid: String, val title: String, val body: String,
    val count: Int, val quiet: Boolean, val at: Long, val silent: Boolean = false,
    val ids: List<String> = emptyList(), val shown: Boolean = false,
    val sealed: Boolean = false, val any: Boolean = false,
    /** The server's time of the push, 0 not known. */
    val t: Long = 0L,
    /** When the first push it stands for came or, where FCM says so, was sent; `at` the newest's. */
    val first: Long = at,
  ) {
    /** What the senderless notice stands for: no chat named, and no sealed wake. */
    val senderless: Boolean get() = jid.isEmpty() && !sealed

    /** A wake whose envelope did not open: every account is read for it, and nothing of it is shown. */
    val unopened: Boolean get() = sealed && acc.isEmpty()
  }

  private fun prefs(context: Context) = context.getSharedPreferences("push_connect", Context.MODE_PRIVATE)

  private fun read(context: Context): MutableList<Pending> {
    val text = prefs(context).getString("pending", null) ?: return ArrayList()
    val out = ArrayList<Pending>()
    try {
      val a = JSONArray(text)
      for (i in 0 until a.length()) {
        val o = a.optJSONObject(i) ?: continue
        out.add(
          Pending(
            o.optString("key"), o.optString("acc"), o.optString("jid"), o.optString("title"), o.optString("body"),
            o.optInt("count", 1), o.optBoolean("quiet"), o.optLong("at"), o.optBoolean("silent"),
            o.optJSONArray("ids")?.let { ids -> (0 until ids.length()).map { ids.optString(it) }.filter { it.isNotEmpty() } } ?: emptyList(),
            o.optBoolean("shown"), o.optBoolean("sealed"), o.optBoolean("any"), o.optLong("t"), o.optLong("first", o.optLong("at")),
          )
        )
      }
    } catch (_: JSONException) {
      return ArrayList()
    }
    return out
  }

  private fun write(context: Context, all: List<Pending>) {
    val a = JSONArray()
    for (p in all) {
      a.put(
        JSONObject().put("key", p.key).put("acc", p.acc).put("jid", p.jid).put("title", p.title).put("body", p.body)
          .put("count", p.count).put("quiet", p.quiet).put("at", p.at).put("silent", p.silent)
          .put("ids", JSONArray(p.ids)).put("shown", p.shown).put("sealed", p.sealed).put("any", p.any).put("t", p.t).put("first", p.first)
      )
    }
    prefs(context).edit().putString("pending", a.toString()).commit()
  }

  /** How many messages of sealed wakes a run looks for, the newest. */
  private const val LOOK_MAX = 16

  /**
   * Keep a push's summary for the run; a newer one for the same chat
   * replaces the older, as its notice would. A sealed wake is apart from the
   * summaries, and takes over the messages of the one before it: that one
   * may have been for another room.
   */
  @Synchronized
  fun remember(context: Context, push: PushNotices.Push, quiet: Boolean, now: Long, shown: Boolean = false, sentAt: Long = 0) {
    val (same, others) = read(context).partition { it.key == push.key && it.sealed == push.sealed }
    val ids = if (push.sealed) (same.flatMap { it.ids } + push.ids).distinct().takeLast(LOOK_MAX) else push.ids
    write(
      context,
      others + Pending(push.key, push.acc, push.chat, push.title, push.body, push.count, quiet, now, push.silent, ids, shown, push.sealed, push.any, push.t, minOf(same.minOfOrNull { it.first } ?: now, if (sentAt in 1 until now) sentAt else now)),
    )
  }

  /**
   * Whether a summary shown for the chat `key` stands for the run's next
   * notice there without an id to tell by: a summary that named no
   * message (an older server). Its ids, where it named them, are told of
   * (PushNotices.noteTold) as the run starts and need no rule here.
   */
  fun quietOver(pending: List<Pending>, key: String): Boolean {
    val k = chatKey(key)
    return pending.any { it.shown && !it.sealed && it.ids.isEmpty() && chatKey(it.key) == k }
  }

  /** What of `pending` is still to show: the summaries not shown when their push came. */
  fun unshown(pending: List<Pending>): List<Pending> = pending.filter { !it.shown }

  @Synchronized
  fun pending(context: Context): List<Pending> = read(context)

  /** The chat `key` was read up to `upTo` (ms; 0: wholly): its kept summary is not shown later. A sealed wake for a later message is still to be read. */
  @Synchronized
  fun forget(context: Context, key: String, upTo: Long = 0) {
    val k = ChatNotices.key(key)
    val all = read(context)
    val left = all.filter { ChatNotices.key(it.key) != k || it.sealed && upTo > 0 && upTo + NoticeMarks.SKEW_MS < it.t }
    if (left.size != all.size) write(context, left)
  }

  /**
   * A run is owed with no push kept: FCM dropped what it held for this
   * phone (FcmService.onDeletedMessages), a push did not decrypt, or "Stay
   * connected" could not go on (CatchUpWorker). The run connects and
   * catches up; it shows nothing of its own when it cannot.
   */
  fun wantCatchUp(context: Context, yes: Boolean) {
    prefs(context).edit().putBoolean("catch_up", yes).commit()
  }

  fun catchUpWanted(context: Context): Boolean = prefs(context).getBoolean("catch_up", false)

  // -- a locked run at work, kept on disk ---------------------------------------

  /**
   * A locked run begins for `accounts`; answers those whose earlier run did
   * not live to its end. libtacky takes a message for told as it says
   * `<Sealed>`: killed before the notice was up, the next walk ends whole and
   * empty. So for these no walk is an answer until the messages were open
   * ([walksForgotten]).
   */
  @Synchronized
  fun walksBegin(context: Context, accounts: Collection<String>): Set<String> {
    val was = prefs(context).getStringSet("walks", emptySet()).orEmpty()
    prefs(context).edit().putStringSet("walks", was + accounts.map(PushNotices::noticeJid)).commit()
    return was
  }

  /** The run came to its end, its notices up; `cut` stay as they were found. */
  @Synchronized
  fun walksDone(context: Context, cut: Set<String>) {
    prefs(context).edit().putStringSet("walks", HashSet(cut)).commit()
  }

  /** The messages are open: what was not told is read or told there. */
  @Synchronized
  fun walksForgotten(context: Context) {
    if (prefs(context).contains("walks")) prefs(context).edit().remove("walks").commit()
  }

  /** Mark the summaries `which` picks as shown, all kept for the run; those picked, as they were. */
  @Synchronized
  fun showWhere(context: Context, which: (Pending) -> Boolean): List<Pending> {
    val all = read(context)
    val mine = all.filter(which)
    if (mine.isNotEmpty()) write(context, all.map { if (which(it)) it.copy(shown = true) else it })
    return mine
  }

  /** Take out the summaries `which` picks; the rest stay. */
  @Synchronized
  fun takeWhere(context: Context, which: (Pending) -> Boolean): List<Pending> {
    val all = read(context)
    val (mine, rest) = all.partition(which)
    if (mine.isNotEmpty()) write(context, rest)
    return mine
  }

  /** Take out the summaries kept before `before` (ms); later ones stay for the run that follows. */
  @Synchronized
  fun take(context: Context, before: Long): List<Pending> {
    val all = read(context)
    val (mine, later) = all.partition { it.at < before }
    if (mine.isNotEmpty()) write(context, later)
    return mine
  }

  // -- the backend's frames ---------------------------------------------------

  /** One frame from the backend (embed/tacky.h): a reply, an error, or an event. */
  sealed class Frame {
    data class Result(val token: String, val data: Any?) : Frame()
    data class Error(val token: String, val message: String) : Frame()
    /** `name` bare: the wire may bracket it (`<Notify>`), the page takes both. */
    data class Event(val module: String, val name: String, val args: JSONObject) : Frame()
  }

  fun parse(text: String): Frame? = try {
    val a = JSONArray(text)
    when (a.optString(0)) {
      "result" -> Frame.Result(a.optString(1), a.opt(2))
      "error" -> Frame.Error(a.optString(1), a.optString(2))
      "event" -> Frame.Event(a.optString(1), a.optString(2).removePrefix("<").removeSuffix(">"), a.optJSONObject(3) ?: JSONObject())
      else -> null
    }
  } catch (_: JSONException) {
    null
  }

  /** `["module","method",{args},token]`, or without the token for a method the backend never answers. */
  fun request(module: String, method: String, args: JSONObject, token: String? = null): String {
    val a = JSONArray().put(module).put(method).put(args)
    if (token != null) a.put(token)
    return a.toString()
  }

  /**
   * What the storage status means for a run: a gated store has to be
   * unlocked first (model.ts storageGating). `call` is gated too: the call tier is open, but the
   * messages' stores are not, and only the person can open them.
   */
  fun gated(status: String): Boolean =
    status == "locked" || status == "call" || status == "pending-encrypt" || status == "pending-decrypt"

  /**
   * A split store opens with this
   * device's key (K1) to the call tier and no further: the messages' key
   * (K2, PresenceUnlock) needs the person, who is not there for a push.
   * Stopping there would leave what the server holds waiting for the
   * person's fingerprint. The run goes on in the call
   * tier: its clients connect, take what waits for them live and walk the
   * archive from where the account last was, all of it kept sealed for the
   * main tier (libtacky's call inbox), so the unlock files it at once.
   * Nothing is read, so no notice has words: the push's own summaries show
   * at once ([Run.callOnly]), and a message that comes live meanwhile is
   * told from its `notify <Sealed>` (SealedNotices). Whether `storage
   * info` says the store is split (an older backend says nothing: then the
   * status after the unlock says `call`).
   */
  fun callOnly(info: Any?): Boolean = DeviceUnlock.isSplit(info)

  /**
   * After the run's `storage unlock`, the status the backend answers
   * again: null when the run can go on (`unlocked`, `call`, or a store
   * that was never gated), else why the store stays shut.
   */
  fun afterUnlock(status: String): String? = when {
    status == "call" -> null
    gated(status) -> "the store is locked ($status)"
    else -> null
  }

  // -- notices ----------------------------------------------------------------

  /**
   * A chat as `chatlist get` lists it: its name, whether it is a room, its
   * `kind` (`secret` an OTR secret chat, `mtproto` a Telegram one, "" not
   * said) and a secret chat's `peer`, the contact's bare JID. `stranger`: the
   * name is the person's own word (carried or published) and they are not in
   * the roster, so it never stands alone (the page's stranger-name.ts).
   * `contact`: they are in the roster.
   */
  data class Chat(
    val name: String, val groupchat: Boolean, val kind: String = "", val peer: String = "", val stranger: Boolean = false,
    val contact: Boolean = false,
    /** The name is the one their own message brought (`name_source` `carried`). */
    val carried: Boolean = false,
    /** When the chat last had a message, libtacky's microseconds; 0 for never. */
    val last: Long = 0,
  )

  /**
   * What a contact goes by with no address beside it, or "" where the app
   * shows one, or `row` is no contact's own chat: the person's name for
   * them, the nick they publish, the address's short form for one without
   * a name. A nick that came with their message is nobody's word but
   * theirs, so it stands alone only where it is that short form again, or
   * where the page says so (`kept`, ChatFaces: a gateway that vouches for
   * its people). The page's rule (stranger-name.ts `strangerHint`), for the
   * notices with words and for those without.
   */
  fun aloneName(row: Chat, jid: String, kept: String = ""): String {
    if (!row.contact || row.groupchat || row.kind.isNotEmpty() || '/' in jid) return ""
    val name = row.name.trim()
    val short = ChatNotices.addressTitle(jid)
    return if (name.isEmpty()) short else if (!row.carried || name.equals(short, ignoreCase = true) || name == kept) name else ""
  }

  /** A Telegram secret chat's address (the page's `isMtprotoJid`, state/secret-chat.ts). */
  private val TELEGRAM_SECRET = Regex("[^@/]*\\+e2e-[-\\d]+@[^/]+")

  fun telegramSecret(jid: String): Boolean = TELEGRAM_SECRET.matches(jid)

  /** The `name_source`s of a name its person chose. */
  private val OWN_WORD = setOf("carried", "pep")

  /** `chatlist get`'s answer, by chat JID. */
  fun chats(data: Any?): Map<String, Chat> {
    val a = data as? JSONArray ?: return emptyMap()
    val out = HashMap<String, Chat>()
    for (i in 0 until a.length()) {
      val o = a.optJSONObject(i) ?: continue
      val jid = o.optString("jid")
      if (jid.isNotEmpty()) out[jid] = Chat(o.optString("name"), o.optBoolean("groupchat", false), o.optString("kind"), o.optString("peer"), o.optString("name_source") in OWN_WORD && o.optString("source") != "roster", o.optString("source") == "roster", o.optString("name_source") == "carried", o.optLong("last_activity"))
    }
    return out
  }

  /** A notice for ShellNotifications.showMessage, keyed as the page keys it (state/notifications.ts keyFor). */
  data class Notice(
    val key: String, val title: String, val body: String, val acc: String, val jid: String,
    /** A room member's nick, "" in a 1:1; `text` the message alone; `unread` the chat's count, 0 when not said. */
    val sender: String = "", val text: String = body, val unread: Int = 0,
    /** The message was sent quietly (`notify <Notify>`'s `silent`): the quiet channel. */
    val silent: Boolean = false,
    /** The message's id (`message_id`, Message.id), what the notice's Mark as read reads up to; "" not said. */
    val row: String = "",
  )

  /**
   * What a `notify <Notify>` becomes, as the page's handler words it
   * (state/notifications.ts, Notifications): tacky has decided it alerts;
   * our mute list as the page applies it (PushMutes.silences) may still
   * keep it quiet; the title is the chat's name, else the sender's for a
   * 1:1 (with the address where nobody vouched for the name), else the JID; in a room the sender's nick leads the words. Null
   * when nothing is to be shown. Android's notices follow the activity's
   * rules, so there is no focus test here either.
   *
   * A secret chat's notice names neither the message nor its sender:
   * "Secret message" under "Secret chat", as the page's; so is a chat with
   * no row in `chats` (not listed yet, or the list refused) whose JID has
   * a device and no room listed at its bare part ([unknownDevice]): never
   * a device's full JID and words on a lock screen, and a Telegram one
   * not listed, by its address. A Telegram secret
   * chat's (`mtproto`) says only that a message came, under the chat's name.
   */
  fun notice(args: JSONObject, chats: Map<String, Chat>, rules: Map<String, PushMutes.Rule>, now: Long, words: String? = null, kept: String = ""): Notice? {
    val acc = args.optString("acc")
    val jid = args.optString("jid")
    if (acc.isEmpty() || jid.isEmpty()) return null
    val mention = flag(args.opt("mention"))
    if (PushMutes.silences(rules, jid, mention, now)) return null
    val nick = args.optString("nick")
    val row = chats[jid]
    val unread = args.optInt("unread", 0).coerceAtLeast(0)
    // `quiet`: a quiet chat's alert (libtacky 1.3), shown as a message sent quietly is.
    val silent = flag(args.opt("silent")) || flag(args.opt("quiet"))
    val message = args.optString("message_id")
    if (if (row != null) row.kind == "secret" else unknownDevice(jid, chats) || TELEGRAM_SECRET.matches(jid)) {
      val secret = SealedNotices.SECRET_BODY
      return Notice(PushNotices.keyOf(acc, jid), SealedNotices.SECRET_TITLE, secret, acc, jid, "", secret, unread, silent)
    }
    if (row?.kind == "mtproto") {
      // A name nobody vouched for has the network beside it, as the page's title: its people have no address of their own.
      val stranger = row.stranger && chats[row.peer]?.contact != true
      val name = if (stranger && row.name.isNotEmpty()) SealedNotices.withAddress(row.name, "Telegram") else row.name.ifEmpty { row.peer }.ifEmpty { jid }
      val said = NoticeWords.current.newMessage()
      return Notice(PushNotices.keyOf(acc, jid), name, said, acc, jid, "", said, unread, silent, message)
    }
    val room = row?.groupchat ?: jid.endsWith("?join")
    // A name nobody vouched for stands with the address, as the page's title and SealedNotices' have it.
    val named = row?.name.orEmpty()
    val title = when {
      named.isNotEmpty() -> if (!room && (row!!.stranger || (row.contact && row.carried && aloneName(row, jid, kept).isEmpty()))) SealedNotices.withAddress(named, NoticeWho.address(jid)) else named
      // A contact without a name by the address's short form, as the chat list has them (the page's plainName).
      !room && row?.contact == true -> ChatNotices.addressTitle(jid)
      !room && nick.isNotEmpty() -> SealedNotices.withAddress(nick, jid)
      else -> jid.removeSuffix("?join")
    }
    // The body is the message's words or a file's caption: a file sent
    // without one says what it is ([fileWords]: `words`, [mediaWord] of the
    // row, else the event's own `file_kind`), as the
    // page's notices do, and nothing known says "New message", never a blank line.
    // One this device cannot read (`unreadable`) is told as that, never by
    // libtacky's "[OMEMO] ..." placeholder.
    // An app's own words (`app_id`) are led by its name: nobody in the chat wrote them.
    val body = if (args.optString("app_id").isNotEmpty())
      args.optString("app_name").ifEmpty { NoticeWords.current.app() } + ": " + args.optString("body").replace(Regex("\\s+"), " ").trim()
    else if (args.optString("unreadable").isNotEmpty()) NoticeWords.current.unreadable()
    else args.optString("body").ifBlank { fileWords(args, words) ?: NoticeWords.current.newMessage() }
    val sender = if (room) nick else ""
    return Notice(PushNotices.keyOf(acc, jid), title, if (sender.isNotEmpty()) "$sender: $body" else body, acc, jid, sender, body, unread, silent, message)
  }

  /**
   * Whether `jid`, with no row in `chats`, is a contact's device (a secret
   * chat's row not listed) rather than a room's member: a resource, no
   * `?join`, and no room listed at its bare part (the page's
   * `#unknownDevice`, state/notifications.ts).
   */
  fun unknownDevice(jid: String, chats: Map<String, Chat>): Boolean {
    if ('/' !in jid || jid.endsWith("?join")) return false
    val bare = jid.substringBefore('/').lowercase()
    return chats.none { (k, c) -> c.groupchat && k.removeSuffix("?join").substringBefore('/').lowercase() == bare }
  }

  /**
   * What a file sent with no caption is told as: the row's own word, more
   * exact (a video message, a file's name), else the kind the event names
   * (`file_kind`, libtacky 1.5.0); a voice message or a video with its
   * length (`file_duration`) after it: "Voice message, 0:12". Null for a
   * message with no file, or an older libtacky and no row.
   */
  fun fileWords(args: JSONObject, word: String?): String? {
    val w = NoticeWords.current
    val kind = args.optString("file_kind")
    val said = word ?: when (kind) {
      "picture" -> w.picture()
      "video" -> w.video()
      "voice" -> w.voiceMessage()
      "audio" -> w.audio()
      "file" -> w.file()
      else -> return null
    }
    val ms = args.optLong("file_duration", 0)
    if (ms <= 0 || (kind != "voice" && kind != "video") || said !in setOf(w.voiceMessage(), w.video(), w.videoMessage())) return said
    val s = ((ms + 500) / 1000).coerceAtLeast(1)
    val length = if (s >= 3600) String.format(Locale.ROOT, "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60) else String.format(Locale.ROOT, "%d:%02d", s / 60, s % 60)
    return "$said, $length"
  }

  /**
   * What a notice calls a row that is a file, as the chat list does
   * (protocol/model.ts mediaWord), in the app's language: "Picture", "Video", "Voice message", "Video message",
   * "Sticker", the file's name, else "File"; several, "N attachments". Null
   * for a row with no file.
   */
  fun mediaWord(message: JSONObject?): String? {
    if (message == null || flag(message.opt("retracted"))) return null
    val c = message.optJSONObject("content") ?: return null
    if (flag(message.opt("sticker"))) return NoticeWords.current.sticker()
    if (c.optString("type") != "media") return null
    val list = c.optJSONArray("attachments") ?: return null
    if (list.length() == 0) return null
    if (list.length() > 1) return NoticeWords.current.attachments(list.length())
    val a = list.optJSONObject(0) ?: return NoticeWords.current.file()
    val kind = a.optString("kind")
    val mime = a.optString("mime")
    return when {
      kind == "voice" -> NoticeWords.current.voiceMessage()
      kind == "video_note" -> NoticeWords.current.videoMessage()
      a.optString("type") == "video" || mime.startsWith("video/") -> NoticeWords.current.video()
      a.optString("type") == "image" -> NoticeWords.current.picture()
      else -> a.optString("name").ifEmpty { NoticeWords.current.file() }
    }
  }

  /** A bool of tacky's JSON wire: `true`, or 1 / "1" as an older backend wrote it. */
  private fun flag(v: Any?): Boolean = when (v) {
    is Boolean -> v
    is Number -> v.toInt() == 1
    is String -> v == "1"
    else -> false
  }

  // -- a run ------------------------------------------------------------------

  /**
   * One run of the headless backend, from its start: the accounts it waits
   * for, how far each has come, and when it is over. Times are the caller's
   * clock (ms), so the test drives it.
   *
   * An account is settled when its archive's catch-up is done (`message
   * <CatchupDone>` for jid ""), or once it has been connected SETTLE_MS
   * with no catch-up running, which is a resumed stream. It has failed on
   * an `AuthError`, a final `Disconnected`, or when it is not connected
   * CONNECT_MS into the run. The run is over when every account it waits
   * for is settled or failed, nothing has come for QUIET_MS and no call
   * rings; at BUDGET_MS whatever the state but a ringing call, which only
   * this backend can answer or decline, and at RINGING_MAX_MS even then; at
   * once when it is broken (the store shut, no account, the backend
   * refusing).
   */
  class Run(val start: Long) {
    /** The enabled accounts, once `account list` has answered. */
    var expected: Set<String>? = null
      private set

    /** Why the run cannot go on, if it cannot. */
    var broken: String? = null
      private set

    /**
     * The store opened to the call tier only ([PushConnect.callOnly]): the
     * run seals and reads nothing, so it settles no push's summary; they
     * are shown, at once rather than at the end. Not one that names no chat:
     * the walk of the account's archive says whether anything came (PushSilence).
     */
    var callOnly = false

    /** Per account, when the walk of its archive last began, and those whose walk went to its end. */
    private val walkFrom = HashMap<String, Long>()
    private val walkWhole = HashSet<String>()

    private val connectedAt = HashMap<String, Long>()
    private val catchingUp = HashSet<String>()
    private val caughtUp = HashSet<String>()
    private val failed = HashSet<String>()
    private var lastActivity = start
    /** When each account's catch-up ended ([READ_HOLD_MS]). */
    private val caughtUpAt = HashMap<String, Long>()
    /** Per chat (chatKey): how far it was read elsewhere in this run (`<OwnRead>`'s stamp, ms), and its unread count as the chat list last said it. */
    private val readTo = HashMap<String, Long>()
    private val unread = HashMap<String, Int>()
    /**
     * The chats whose unread count the run can take at its word: those the
     * chat list counted a message for, and those the catch-up brought
     * messages for (`<CatchupDone>` for the chat, which libtacky's chat
     * list tells the row at). Only their count at 0 says "read".
     */
    private val counted = HashSet<String>()

    /**
     * The requests sent that the run waits for, by token (a public push
     * registration, which goes to push.another.im and back): the run does
     * not end while one is out, within its budget.
     */
    val awaiting = HashSet<String>()

    /** The chats (chatKey) a real notice went up for in this run: their summaries are not shown over it. */
    val shown = HashSet<String>()

    // A sealed wake's messages (Pending.sealed); the accounts as k() has them.
    /** The messages to read, by account, and the accounts another push waits for. */
    private val looked = HashMap<String, Set<String>>()
    private val others = HashSet<String>()
    private var unopened = false
    /** The messages read, by [msg]: false for one this device cannot read; and those that name us, which libtacky is to tell of. */
    private val judged = HashMap<String, Boolean>()
    private val naming = HashSet<String>()
    /** The room (chatKey) of a message whose wake named one; the rooms whose catch-up ended, true where the archive gave what there was. */
    private val roomOf = HashMap<String, String>()
    private val roomsDone = HashMap<String, Boolean>()
    /** By account, the chats the catch-up brought messages of whose alerts may still be held, and the rooms catching up, since when. */
    private val brought = HashMap<String, HashSet<String>>()
    private val rooms = HashMap<String, HashMap<String, Long>>()
    /** The chats (chatKey) the catch-up brought messages for. */
    private val fetched = HashSet<String>()

    private fun msg(acc: String, id: String) = k(acc) + "\u001f" + id

    /** The pushes kept, as they are now: which messages the run is to read ([Pending.sealed]). */
    fun look(pending: List<Pending>) {
      for ((acc, mine) in pending.groupBy { k(it.acc) }) {
        val ids = mine.filter { it.sealed }.flatMap { it.ids }
        if (mine.any { it.sealed }) looks = true
        for (p in mine) if (p.sealed && p.jid.isNotEmpty()) for (id in p.ids) roomOf[msg(acc, id)] = chatKey(p.key)
        if (ids.isNotEmpty()) looked[acc] = looked[acc].orEmpty() + ids
        if (mine.any { !it.sealed }) others.add(acc)
      }
      // What it was for is not known: no account is done early.
      if (pending.any { it.unopened }) unopened = true
    }

    /** Whether the run is for a sealed wake: then every account's rooms are looked at, since FCM keeps one wake for the whole phone. */
    var looks = false
      private set

    /**
     * Whether a message a sealed wake of `acc` named has not been found yet.
     * One whose room is known is, once that room's catch-up ended: a
     * correction's wake names the correction, which is kept as its message
     * and counted as none.
     */
    fun looking(acc: String): Boolean =
      !callOnly && looked[k(acc)].orEmpty().any { msg(acc, it).let { m -> m !in judged && m !in naming && roomOf[m] !in roomsDone } }

    /** Whether they are all read and, where one names us, told of. */
    private fun allJudged(a: String): Boolean = looked[a].orEmpty().all { msg(a, it) in judged }

    /** A message with these `ids` names us: found, and its alert may still be held. */
    fun names(acc: String, ids: List<String>) {
      for (id in ids) naming.add(msg(acc, id))
    }

    /** A message with these `ids` is told of, or read and names nobody here; `readable` false: this device cannot read it. */
    fun judge(acc: String, ids: List<String>, readable: Boolean = true) {
      for (id in ids) judged[msg(acc, id)] = readable
    }

    /** `message <CatchupStarted>` / `<CatchupDone>` for one room, which has an archive of its own; `read` false where the walk ended short. */
    fun room(acc: String, jid: String, done: Boolean, now: Long, read: Boolean = true) {
      if (done) roomsDone.merge(chatKey(PushNotices.keyOf(acc, jid)), read) { a, b -> a || b }
      if (done) rooms[k(acc)]?.remove(jid) else rooms.getOrPut(k(acc)) { HashMap() }[jid] = now
    }

    /** The messages the catch-up brought for the chat `jid` alert for nothing: they hold the run no longer. */
    fun nothingIn(acc: String, jid: String) {
      brought[k(acc)]?.remove(jid)
    }

    /**
     * Whether `a` need not wait for alerts held for the read points: the
     * run is for sealed wakes, no other push waits for `a`, the messages its
     * wakes named are read, and the catch-up brought nothing that may alert.
     */
    private fun early(a: String): Boolean =
      looks && !unopened && a !in others && allJudged(a) && brought[a].isNullOrEmpty()

    /**
     * Whether a sealed wake is left to its quiet notice (MentionNotices): its
     * sender said that somebody is mentioned, and the run neither told of the
     * room nor read the message, by its id or by its room's catch-up.
     */
    fun mentionLeft(p: Pending, now: Long): Boolean {
      if (!p.any || chatKey(p.key) in shown || readEvidence(p)) return false
      if (!succeeded(p.acc, now)) return true
      val said = p.ids.map { judged[msg(p.acc, it)] }
      if (false in said) return true
      return (said.isEmpty() || null in said) && chatKey(p.key) !in fetched && roomsDone[chatKey(p.key)] != true
    }

    /**
     * The accounts are compared as PushNotices.noticeJid writes them: the
     * backend names an account as it was typed, a push's summary as the
     * server keeps it, lower-cased.
     */
    private fun k(acc: String) = PushNotices.noticeJid(acc)

    fun expect(accounts: Collection<String>) {
      expected = accounts.map(::k).toSet()
    }

    /** The accounts the run's pushes name, when it is for pushes alone: [over] waits for these only. */
    private var only: Set<String>? = null

    /** Wait only for `accounts` (those of the summaries kept); none named waits for all, as before. */
    fun only(accounts: Collection<String>) {
      only = accounts.map(::k).filter { it.isNotEmpty() }.toSet().ifEmpty { null }
    }

    fun broke(why: String) {
      if (broken == null) broken = why
    }

    fun activity(now: Long) {
      lastActivity = now
    }

    /** `conn <State>`. */
    fun state(acc: String, state: String, now: Long) {
      if (state == "connected") connectedAt.putIfAbsent(k(acc), now)
      activity(now)
    }

    /** `message <CatchupStarted>` / `<CatchupDone>` for the account's archive (jid ""). */
    fun catchup(acc: String, done: Boolean, now: Long, reason: String = "") {
      if (!done) walkFrom[k(acc)] = now
      // A walk cut short, or an end with no beginning, says nothing of what came.
      if (done && reason.isEmpty() && k(acc) in walkFrom) walkWhole.add(k(acc)) else walkWhole.remove(k(acc))
      if (done) {
        catchingUp.remove(k(acc))
        caughtUp.add(k(acc))
        caughtUpAt[k(acc)] = now
      } else {
        catchingUp.add(k(acc))
      }
      activity(now)
    }

    /** `message <OwnRead>`: `acc`'s chat `jid` read up to `upTo` (ms; 0 or less: wholly). */
    fun read(acc: String, jid: String, upTo: Long) {
      val c = chatKey(PushNotices.keyOf(acc, jid))
      readTo[c] = maxOf(readTo[c] ?: 0L, if (upTo > 0) upTo else Long.MAX_VALUE)
    }

    /** `chatlist <Item>`: the chat's unread count now. */
    fun item(acc: String, jid: String, count: Int) {
      if (acc.isEmpty() || jid.isEmpty()) return
      val c = chatKey(PushNotices.keyOf(acc, jid))
      unread[c] = count
      if (count > 0) counted.add(c)
    }

    /** `message <CatchupDone>` for one chat: the catch-up brought `count` messages for `acc`'s chat `jid`. */
    fun fetched(acc: String, jid: String, count: Int) {
      if (acc.isEmpty() || jid.isEmpty() || count <= 0) return
      counted.add(chatKey(PushNotices.keyOf(acc, jid)))
      fetched.add(chatKey(PushNotices.keyOf(acc, jid)))
      brought.getOrPut(k(acc)) { HashSet() }.add(jid)
    }

    /**
     * Whether the run saw the pending summary's message read: its chat read
     * elsewhere at or past the push, or its unread count at 0 once the run
     * had its messages -- the chat list counted one, or the catch-up
     * brought some for the chat (a message and its read together make no
     * `<Notify>` and a count that was never above 0). A 0 with neither is
     * no evidence: libtacky tells a chat's row for a contact's presence or
     * a room joined, before the message was read out of the archive (a
     * room's own catch-up may outlast the run).
     */
    fun readEvidence(p: Pending): Boolean {
      val c = chatKey(p.key)
      if (unread[c] == 0 && c in counted) return true
      val to = readTo[c] ?: return false
      return to + NoticeMarks.SKEW_MS >= p.at
    }

    /** `conn <AuthError>`, or a final `conn <Disconnected>`. */
    fun fail(acc: String) {
      failed.add(k(acc))
    }

    fun settled(acc: String, now: Long): Boolean {
      val a = k(acc)
      if (a in caughtUp) return true
      val at = connectedAt[a] ?: return false
      return a !in catchingUp && now - at >= SETTLE_MS
    }

    /** Why the run is over, or null while it goes on. */
    fun over(now: Long, ringing: Boolean): String? {
      broken?.let { return it }
      if (now - start >= RINGING_MAX_MS) return "budget"
      if (now - start >= BUDGET_MS && !ringing) return "budget"
      val all = expected ?: return null
      // A run for pushes waits for the accounts they name, not for another
      // that cannot connect (libtacky connects every enabled account).
      val exp = only?.let { o -> all.intersect(o).ifEmpty { null } } ?: all
      if (exp.isEmpty()) {
        broke("no enabled account")
        return broken
      }
      if (now - start >= CONNECT_MS) {
        for (acc in exp) if (acc !in connectedAt) failed.add(acc)
      }
      if (exp.any { it !in failed && !settled(it, now) }) return null
      if (awaiting.isNotEmpty()) return null
      // The message a wake named has not come: its room may be slow to join. The run's own time ends it.
      if (exp.any { it !in failed && looking(it) }) return null
      // A sealed wake may be for more than one room, each with an archive of its own.
      if (looks && exp.any { a -> rooms[a].orEmpty().values.any { now - it < ROOM_MS } }) return null
      if (ringing || now - lastActivity < QUIET_MS) return null
      // A catch-up's alerts held for the read points have not come yet.
      if (exp.any { a -> caughtUpAt[a]?.let { now - it < readHoldMs } == true && !early(a) }) return null
      return "done"
    }

    /** Whether this run did the job for `acc`'s pushes: connected and settled, tacky then said what alerts. */
    fun succeeded(acc: String, now: Long): Boolean =
      broken == null && !callOnly && expected?.contains(k(acc)) == true && k(acc) !in failed && settled(acc, now)

    /** Per account: whether its archive keeps all (`mam prefs`), as far as it answered. */
    private val keepsAll = HashMap<String, Boolean>()

    /** `mam prefs`' answer for `acc`: what is archived for whom. */
    fun archive(acc: String, prefs: JSONObject?) {
      val never = prefs?.optJSONArray("never") ?: return
      keepsAll[k(acc)] = prefs.optString("default") == "always" && never.length() == 0
    }

    /** What this locked run knows of `acc` for a push that named no chat (PushSilence). */
    fun seen(acc: String, cut: Boolean, noRoom: Boolean?, callsAnswered: Boolean?): PushSilence.Seen {
      val a = k(acc)
      return PushSilence.Seen(
        runStands = broken == null && a !in failed && a in connectedAt,
        walkWhole = a in walkWhole,
        earlierRunsEnded = !cut,
        archiveKeepsAll = keepsAll[a],
        noRoom = noRoom,
        callsAnswered = callsAnswered,
      )
    }

    /** When the last walk of `acc`'s archive began. */
    fun walkFrom(acc: String): Long? = walkFrom[k(acc)]

    /** The summaries to show at the end: those whose account the run did not settle, unless a real notice went up for the chat. */
    fun fallback(pending: List<Pending>, now: Long): List<Pending> =
      pending.filter { if (it.sealed) mentionLeft(it, now) else !succeeded(it.acc, now) && chatKey(it.key) !in shown }

    /**
     * The summaries shown at once whose account the run settled with no
     * notice for their chat, and whose message the run saw read
     * ([readEvidence]): they go. No `<Notify>` alone proves nothing -- the
     * grace after activity on another device, the read points' hold, a
     * room's catch-up after the account's -- and a summary taken down for it
     * vibrated and was gone for good (the push review of 2026-12-22, H3).
     */
    fun stale(pending: List<Pending>, now: Long): List<Pending> =
      pending.filter { it.shown && !it.sealed && succeeded(it.acc, now) && chatKey(it.key) !in shown && readEvidence(it) }
  }
}
