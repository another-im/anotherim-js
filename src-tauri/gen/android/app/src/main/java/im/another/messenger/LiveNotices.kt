package im.another.messenger

import android.content.Context
import android.os.Handler
import android.os.Looper
import org.json.JSONObject
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * The app's own full session's `notify <Notify>` told by the shell while
 * the activity is out of sight (docs/push.md, "The live session out of
 * sight"). The page tells it when it runs; in the background its WebView
 * is paused or frozen, and may be reloaded at the next unlock before it
 * hears the event, while the session, woken by a push or kept by "Stay
 * connected", acked the message at stream level, so the server pushed
 * nothing either: no notice at all (the owner's phone, 2026-12-11). Here
 * the backend's own frame (native_calls.rs forwards it as `notify.Notify`)
 * becomes the readable notice the headless run posts ([post], shared with
 * HeadlessSession): the chat's name from `chatlist get`, the page's mute
 * list (PushMutes), a secret chat's notice wordless, the lock screen's
 * sealing as ShellNotifications.showMessage keeps it. In front the page
 * tells it, as before.
 *
 * The name comes from the backend, asked through NativeCalls.request,
 * which blocks up to 30 s: never on the main thread, never on the
 * backend's emit thread. One worker thread takes the events in the order
 * they came, so a chat's notices keep their order. Each account's list
 * is kept [FRESH_MS] ([Chats]) and asked again when it is older or the
 * notice's chat is not in it ([REFUSED_MS] after the last answer at the
 * soonest); refused (the messages' tier closed, a
 * backend gone), the notice shows with what is known, the copy kept or
 * none, under the address or the nick rather than not at all, and the
 * account is not asked again for [REFUSED_MS].
 *
 * Only the app's own backend's: a headless one's frames are
 * HeadlessSession's, which tells them already.
 *
 * The page may still run (a push's wake, "Stay connected") and tell the
 * same message through the bridge: showMessage knows it by its stamp
 * (NoticeMarks), whichever came first, and neither rings twice nor puts
 * back a notice swiped away. A chat read meanwhile (`message <OwnRead>`,
 * `notify <SealedRead>`) withdraws its notice on the main thread; one of
 * its `<Notify>` still waiting here is dropped ([Reads]), not posted after
 * the withdrawal. The rules are plain JVM (LiveNoticesTest).
 */
object LiveNotices {
  const val TAG = "anotherim-notices"

  /** How long an account's chat list is used before it is asked again. */
  const val FRESH_MS = 10 * 60_000L

  /** How long an account whose `chatlist get` was refused, or answered without the notice's chat, is not asked again. */
  const val REFUSED_MS = 30_000L

  /** Each account's chat list as last answered, and when an ask was refused. Not thread-safe: the worker's. */
  class Chats(private val freshMs: Long = FRESH_MS, private val refusedMs: Long = REFUSED_MS) {
    private class Copy(val chats: Map<String, PushConnect.Chat>, val at: Long)

    private val copies = HashMap<String, Copy>()
    private val refusedAt = HashMap<String, Long>()

    private fun k(acc: String) = PushNotices.noticeJid(acc)

    /**
     * Whether `acc`'s list is to be asked for a notice of `jid` at `now`:
     * none kept, old, or without the chat (a room under its bare JID or
     * its `?join` row alike) and not answered within [refusedMs] -- a chat
     * the list does not have is not asked for at each of its messages, the
     * list being the whole account's; not while a refusal is recent.
     */
    fun wanted(acc: String, jid: String, now: Long): Boolean {
      refusedAt[k(acc)]?.let { if (now >= it && now - it < refusedMs) return false }
      val c = copies[k(acc)] ?: return true
      if (now < c.at || now - c.at >= freshMs) return true
      val bare = jid.removeSuffix("?join")
      return bare !in c.chats && "$bare?join" !in c.chats && now - c.at >= refusedMs
    }

    /** What is known of `acc`'s chats, old or not; empty for none. */
    fun known(acc: String): Map<String, PushConnect.Chat> = copies[k(acc)]?.chats ?: emptyMap()

    fun answered(acc: String, chats: Map<String, PushConnect.Chat>, now: Long) {
      copies[k(acc)] = Copy(chats, now)
      refusedAt.remove(k(acc))
    }

    fun refused(acc: String, now: Long) {
      refusedAt[k(acc)] = now
    }

    fun clear() {
      copies.clear()
      refusedAt.clear()
    }
  }

  /**
   * The chats read while their `<Notify>` waited for the worker: a read
   * that came after a notice (by [take]'s sequence) and covers its stamp
   * (`upTo`, libtacky's microseconds; 0 or less, wholly) drops it.
   */
  class Reads(private val kept: Int = 256) {
    private class Read(val after: Long, val upTo: Long)

    private val reads = object : LinkedHashMap<String, Read>() {
      override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Read>?) = size > kept
    }
    private var seq = 0L

    /** The next notice's place in the order. */
    @Synchronized
    fun take(): Long = ++seq

    /** `key`'s chat (PushNotices.keyOf) read up to `upTo`, after every notice taken so far. */
    @Synchronized
    fun read(key: String, upTo: Long) {
      reads.remove(key)
      reads[key] = Read(seq, upTo)
    }

    /** Whether the notice taken as `at`, stamped `ts`, of `key`'s chat was read since. */
    @Synchronized
    fun covers(key: String, at: Long, ts: Long): Boolean {
      val r = reads[key] ?: return false
      return r.after >= at && (r.upTo <= 0L || ts <= r.upTo)
    }

    @Synchronized
    fun clear() {
      reads.clear()
    }
  }

  private val chats = Chats()
  private val reads = Reads()

  @Volatile
  private var worker: ExecutorService? = null

  private fun worker(): ExecutorService = worker ?: synchronized(this) {
    worker ?: Executors.newSingleThreadExecutor { r -> Thread(r, "live-notices").apply { isDaemon = true } }.also { worker = it }
  }

  private fun clock() = ShellNotifications.clock()

  /**
   * A `notify <Notify>` on the backend's emit thread: queued for the
   * worker and nothing more. In front the page tells it; a headless
   * backend's (a push's run, "Stay connected" with no activity) is
   * HeadlessSession's to tell, which polls the same frames.
   */
  fun onNotify(context: Context, json: String) {
    if (MainActivity.inFront || !appsOwn()) return
    val args = try {
      JSONObject(json)
    } catch (e: org.json.JSONException) {
      PushLog.warn(tag = TAG, text = "notify <Notify> not understood")
      return
    }
    val at = reads.take()
    val app = context.applicationContext ?: context
    worker().execute { tell(app, args, at) }
  }

  /** Whether the backend is the app's own (its frames the page's), not a headless run's. Lock-free (headless.rs). */
  private fun appsOwn(): Boolean = try {
    HeadlessBackend.appUp()
  } catch (_: UnsatisfiedLinkError) {
    false
  }

  /** A chat read here or elsewhere (`message <OwnRead>`, `notify <SealedRead>`): its `<Notify>` still queued goes. */
  fun onRead(acc: String, chat: String, upTo: Long) {
    if (acc.isEmpty() || chat.isEmpty()) return
    reads.read(PushNotices.keyOf(acc, chat), upTo)
  }

  /** On the worker: the chat list as needed, then the notice, unless the app came to the front or the chat was read meanwhile. */
  private fun tell(context: Context, args: JSONObject, at: Long) {
    try {
      val acc = args.optString("acc")
      val jid = args.optString("jid")
      if (acc.isEmpty() || jid.isEmpty()) return
      // What an app says to the person (XEP-0491): not while they look at that app.
      val app = args.optString("app_id")
      if (app.isNotEmpty() && AppHosts.front == AppHosts.instanceOf(acc, jid, app)) return
      if (chats.wanted(acc, jid, clock())) {
        val reply = NativeCalls.requestOrError("chatlist", "get", JSONObject().put("acc", acc).toString())
        val o = try {
          JSONObject(reply)
        } catch (_: org.json.JSONException) {
          JSONObject().put("error", "not JSON")
        }
        if (o.has("ok") && o.opt("ok") is org.json.JSONArray) {
          val answer = PushConnect.chats(o.opt("ok"))
          chats.answered(acc, answer, clock())
          ChatFaces.checked(context, acc, answer)
        }
        else {
          PushLog.warn(tag = TAG, text = "chatlist get refused (${o.optString("error")}): the notice shows with what is known")
          chats.refused(acc, clock())
        }
      }
      val known = chats.known(acc)
      // Under ShellNotifications' lock, which its withdrawal takes too: a
      // read that came before this is seen here; one after withdraws it.
      synchronized(ShellNotifications) {
        if (MainActivity.inFront) return
        if (reads.covers(PushNotices.keyOf(acc, jid), at, args.optLong("timestamp"))) return
        post(context, args, known, clock())
      }
    } catch (e: RuntimeException) {
      PushLog.warn(tag = TAG, text = "notify <Notify> not told: ${e.message}")
    }
  }

  /**
   * Show one `notify <Notify>` with `chats` (the account's list, empty
   * when not known), as the page words it (PushConnect.notice): the
   * page's mute list applied, a repeat for the chat inside
   * PushNotices' window updating without a ring, `quieter` the caller's
   * own reason to update quietly. The notice shown, or null.
   */
  fun post(
    context: Context, args: JSONObject, chats: Map<String, PushConnect.Chat>, now: Long, words: String? = null,
    quieter: (PushConnect.Notice) -> Boolean = { false },
  ): PushConnect.Notice? {
    NoticeWords.install(context)
    val n = PushConnect.notice(args, chats, PushMutes.rules(context, args.optString("acc")), now, words, ChatFaces.nameOf(context, PushNotices.keyOf(args.optString("acc"), args.optString("jid")))) ?: return null
    if (n.sender.isEmpty() && '?' !in n.jid) MissedCalls.known(ChatNotices.key(n.key), n.title)
    // A catch-up can alert several times for one chat: the first rings,
    // the rest within the window only update it (`burst`).
    ShellNotifications.showMessage(
      context, n.key, n.title, n.text, n.acc, n.jid, n.sender, n.unread, silent = quieter(n), quietChannel = n.silent,
      ids = PushNotices.idsOf(args), row = n.row, burst = true,
      // An app's words are no message a read could reach: any read of the chat withdraws them.
      ts = if (args.optString("app_id").isNotEmpty()) 0 else args.optLong("timestamp") / 1000,
    )
    return n
  }

  /**
   * The messages opened, or an account's session is up over open ones: the
   * app's backend is told what the pushes told of (NoticeTold), and the
   * notices that show no words get them. libtacky tells a message once: one
   * the call tier or a push told of comes in no `<Notify>` after the unlock.
   * `acc`: whose session came up, "" for the unlock alone (RoomsHeld).
   */
  fun opened(context: Context, acc: String = "") {
    opens.incrementAndGet()
    if (!appsOwn()) return
    val app = context.applicationContext ?: context
    worker().execute {
      try {
        val status = answer("storage", "status", JSONObject()) as? String ?: return@execute
        if (PushConnect.gated(status)) return@execute
        ChatFaces.opened(app, status, acc)
        RoomsHeld.opened(app, acc)
        // Whatever a run that was killed left untold is told of or read here.
        PushConnect.walksForgotten(app)
        open = true
        settleCalls(app, acc)
        NoticeTold.tell(app)
        reword(app)
      } catch (e: RuntimeException) {
        PushLog.warn(tag = TAG, text = "the notices of before were not settled: ${e.message}")
      }
    }
  }

  /**
   * The quiet notices kept for a call that may have been missed go, of each
   * account whose session is up over the open messages: `up`'s, and any
   * bound now. One that kept its stream says nothing more after the unlock,
   * so those left are asked again for a minute; `conn <State>` settles a
   * session that comes later ([opened]).
   */
  private fun settleCalls(context: Context, up: String, tries: Int = 12) {
    if (!open) return
    for (k in UnrungCalls.kept(context)) {
      if (k != PushNotices.noticeJid(up) && (answer("conn", "bound_jid", JSONObject().put("acc", k)) as? String).isNullOrEmpty()) continue
      UnrungCalls.forgetAccount(context, k)
      ShellNotifications.withdraw(context, k + "\u001f")
    }
    if (tries > 0 && UnrungCalls.kept(context).isNotEmpty()) {
      Handler(Looper.getMainLooper()).postDelayed({ worker().execute { settleCalls(context, "", tries - 1) } }, 5_000L)
    }
  }

  /** Whether the app's own backend has the messages open. */
  @Volatile
  internal var open = false

  /** How often the messages opened, for an answer that comes after ([closed]). */
  private val opens = AtomicInteger()

  /** The rooms' own worker: a line that died unnoticed answers nothing for half a minute, and no notice waits behind that. */
  private var leaver: ExecutorService? = null

  @Synchronized
  private fun leaver(): ExecutorService = leaver ?: Executors.newSingleThreadExecutor().also { leaver = it }

  /**
   * The messages closed (`storage <Locked>` reason `main`): the rooms are
   * left (RoomsHeld) once the server answered something said after the leave,
   * on the same stream (`mam prefs` asks it each time).
   */
  fun closed(context: Context) {
    if (!appsOwn()) return
    val app = context.applicationContext ?: context
    open = false
    val opened = opens.get()
    leaver().execute {
      RoomsHeld.closed(app) { acc ->
        val a = JSONObject().put("acc", acc)
        answer("mam", "prefs", a) is JSONObject && opens.get() == opened
      }
    }
  }

  private fun answer(module: String, method: String, args: JSONObject): Any? =
    runCatching { JSONObject(NativeCalls.requestOrError(module, method, args.toString())).opt("ok") }.getOrNull()

  /** The phone unlocked with the messages open all through its lock (DeviceLock): the words sealed at the lock come back. */
  fun unsealed(context: Context) {
    if (!open || !appsOwn()) return
    val app = context.applicationContext ?: context
    worker().execute { runCatching { reword(app) }.onFailure { PushLog.warn(tag = TAG, text = "the notices kept no words: ${it.message}") } }
  }

  private fun reword(context: Context) {
    for ((acc, notices) in ShellNotifications.wordlessChats(context).groupBy { it.acc }) {
      val list = answer("chatlist", "get", JSONObject().put("acc", acc)) as? org.json.JSONArray ?: continue
      val known = PushConnect.chats(list)
      chats.answered(acc, known, clock())
      val unread = (0 until list.length()).mapNotNull { list.optJSONObject(it) }.associate { it.optString("jid") to it.optInt("unread") }
      for (n in notices) {
        val chat = listOf(n.jid, n.jid + "?join", n.jid.removeSuffix("?join")).firstOrNull { it in known } ?: continue
        val count = unread[chat] ?: 0
        if (count <= 0) continue
        val rows = answer("message", "history", JSONObject().put("acc", acc).put("chat", chat).put("limit", minOf(count + 10, REWORD_ROWS))) as? org.json.JSONArray ?: continue
        reword(context, n.key, acc, chat, known, count, (0 until rows.length()).mapNotNull { rows.optJSONObject(it) })
      }
    }
  }

  private fun reword(context: Context, key: String, acc: String, chat: String, known: Map<String, PushConnect.Chat>, count: Int, rows: List<JSONObject>) {
    NoticeWords.install(context)
    val rules = PushMutes.rules(context, acc)
    val kept = ChatFaces.nameOf(context, key)
    val told = rows.filter { !flag(it.opt("is_outgoing")) && !flag(it.opt("retracted")) && it.optString("unreadable") != "run" }
      .sortedBy { it.optLong("timestamp") }.takeLast(count)
      .mapNotNull { m -> PushConnect.notice(asNotify(acc, chat, m, count), known, rules, clock(), PushConnect.mediaWord(m), kept)?.let { m to it } }
    val title = told.lastOrNull()?.second?.title ?: return
    ShellNotifications.reworded(
      context, key, title,
      told.map { (m, x) ->
        ShellNotifications.Said(
          ChatNotices.Line(x.sender, x.text.take(ChatNotices.MAX_TEXT), m.optLong("timestamp") / 1000), PushNotices.idsOf(asNotify(acc, chat, m, count)), x.row,
        )
      },
      count,
    )
  }

  /**
   * A row of the history as its `notify <Notify>` names it. Words under a
   * spoiler stay covered: such a message says its hint, or only that it came.
   */
  internal fun asNotify(acc: String, chat: String, m: JSONObject, unread: Int): JSONObject {
    val c = m.optJSONObject("content") ?: JSONObject()
    val words = c.optString("body").ifEmpty { c.optString("caption") }
    val nick = m.optString("nick")
    val covered = flag(m.opt("spoiler")) || (m.optJSONArray("spans")?.toString()?.contains("spoiler") ?: false)
    val body = when {
      covered -> m.optString("spoiler_hint")
      words.startsWith("/me ") -> "* $nick ${words.removePrefix("/me ")}"
      else -> words
    }
    return JSONObject().put("acc", acc).put("jid", chat).put("nick", nick).put("body", body).put("unread", unread)
      .put("mention", flag(m.opt("mentions_me"))).put("silent", flag(m.opt("silent"))).put("timestamp", m.optLong("timestamp"))
      .put("unreadable", m.optString("unreadable")).put("id", m.optString("origin_id")).put("server_id", m.optString("server_id"))
      .put("message_id", m.optString("id"))
  }

  private fun flag(v: Any?): Boolean = v == true || (v is Number && v.toInt() == 1) || v == "1" || v == "true"

  /** The most rows read for one notice's words. */
  private const val REWORD_ROWS = 40

  /** For the tests: wait until what was queued is told. */
  internal fun drain() {
    worker().submit { }.get(10, TimeUnit.SECONDS)
    leaver().submit { }.get(10, TimeUnit.SECONDS)
  }

  /** For the tests: as a new process has it. */
  internal fun reset() {
    drain()
    chats.clear()
    reads.clear()
    open = false
  }
}
