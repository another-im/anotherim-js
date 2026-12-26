package im.another.messenger

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.RemoteInput
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Reply and Mark as read on a chat's readable notice: what Conversations and Signal offer, and what
 * Android Auto and Wear OS read a messaging notice by (the semantic actions,
 * a RemoteInput, no activity shown). A sealed notice offers neither
 * (ChatNotices.actions).
 *
 * The press comes to [Receiver], which the system starts with the notice's
 * chat; it tells the backend past the page -- `message send` with the
 * reply, `message mark_own_read` and `mark_displayed` up to the notice's
 * newest message, as the page's chatMarkRead does -- through the shell's own
 * request (NativeCalls, the path the call buttons and NetworkWatch take),
 * whichever backend runs: the app's, or a push run's headless one. With
 * none running the errand waits for a push run (PushConnectWorker), which
 * starts the backend headless and does it once the store is open ([take]).
 * The errand is kept in the app's private preferences, not in memory: the run may be deferred for hours once
 * the expedited quota is spent, and a process killed meanwhile would lose the
 * reply while its notice still showed it. The reply's words are on the
 * notice in the shade already, so keeping them beside it, as PushConnect
 * keeps a push's summary, tells nobody more.
 *
 * The notice then shows the reply under the messages, as Android expects of
 * an inline reply (ShellNotifications.replied): as sent once the backend
 * took it, "Sending: …" while it waits for a run ([pending]), and "Not
 * sent: …" when the backend refused it or no run could open the messages;
 * Mark as read withdraws it at once.
 */
object NoticeActions {
  const val ACTION_REPLY = "im.another.messenger.NOTICE_REPLY"
  const val ACTION_MARK_READ = "im.another.messenger.NOTICE_MARK_READ"
  const val EXTRA_KEY = "im.another.messenger.noticeKey"
  const val EXTRA_ACC = "im.another.messenger.noticeAcc"
  const val EXTRA_JID = "im.another.messenger.noticeJid"
  const val EXTRA_ROW = "im.another.messenger.noticeRow"
  /** The RemoteInput's result key: the reply's words. */
  const val REPLY_INPUT = "im.another.messenger.reply"
  const val TAG = "anotherim-noticeact"

  /** What a press asks of the backend. */
  enum class Kind { REPLY, MARK_READ }

  /** A press waiting for a backend: the chat (`key` the notice's, `jid` the backend's), the reply, the newest message's id, the chat's name as its notice had it. */
  data class Errand(val kind: Kind, val key: String, val acc: String, val jid: String, val text: String = "", val row: String = "", val title: String = "")

  /** How a request went: done, no backend to take it (the errand waits for a run), or refused. */
  sealed class Outcome {
    object Done : Outcome()
    object NoBackend : Outcome()
    data class Refused(val why: String) : Outcome()
  }

  private fun prefs(context: Context) = (context.applicationContext ?: context).getSharedPreferences("notice_errands", Context.MODE_PRIVATE)

  // -- pure ---------------------------------------------------------------------

  /** `message send`'s arguments: the chat's JID as the backend named it (a room's `?join` kept). */
  fun sendArgs(acc: String, jid: String, body: String): JSONObject = JSONObject().put("acc", acc).put("chat", jid).put("body", body)

  /** `message mark_own_read`'s and `mark_displayed`'s arguments: the chat read up to the message `row` (its -id; libtacky 1.3.0 has no -timestamp). */
  fun markArgs(acc: String, jid: String, row: String): JSONObject = JSONObject().put("acc", acc).put("chat", jid).put("id", row)

  /** `message mark_own_read` and `mark_displayed` up to the errand's message: the chat read there. */
  private fun marks(e: Errand): List<Triple<String, String, JSONObject>> = listOf(
    Triple("message", "mark_own_read", markArgs(e.acc, e.jid, e.row)),
    Triple("message", "mark_displayed", markArgs(e.acc, e.jid, e.row)),
  )

  /**
   * The frames (module, method, args) an errand sends the backend, in order.
   * A reply is the person's read of what they answered, as the Mac shell's
   * Reply is (notify.rs `picked`): sent, then the chat read up to the
   * notice's message, so the sender gets its XEP-0333 `displayed` and our
   * other devices the XEP-0490 read point (the send alone moves only this
   * device's read point).
   */
  fun requests(e: Errand): List<Triple<String, String, JSONObject>> = when (e.kind) {
    Kind.REPLY -> listOf(Triple("message", "send", sendArgs(e.acc, e.jid, e.text))) + (if (e.row.isNotEmpty()) marks(e) else emptyList())
    Kind.MARK_READ -> marks(e)
  }

  /**
   * A NativeCalls reply read: `{"ok":…}` is done; the shell's own "backend
   * is not running" (app.rs backend_send), or no library to ask, means no
   * backend now; any other error is the backend's refusal.
   */
  fun outcome(reply: String): Outcome {
    val o = try {
      JSONObject(reply)
    } catch (_: org.json.JSONException) {
      return Outcome.Refused("not understood")
    }
    if (!o.has("error")) return Outcome.Done
    val why = o.optString("error")
    // Not answered in time (app.rs shell_request): the frame is the backend's
    // by then, which does it once it is free -- as a run's unanswered press
    // (HeadlessSession.settleErrands). "Not sent" would have it sent twice.
    if (why.startsWith("the backend did not answer")) return Outcome.Done
    // A process whose library did not load cannot ask: as good as no backend.
    val unlinked = why.contains("No implementation found") || why.contains("anotherim_tacky")
    return if (why == NOT_RUNNING || unlinked) Outcome.NoBackend else Outcome.Refused(why)
  }

  /** The errand a press carries, or null when it is not one of ours or says nothing to do (an empty reply). */
  fun errandOf(action: String?, key: String, acc: String, jid: String, reply: String?, row: String): Errand? {
    if (key.isEmpty() || acc.isEmpty() || jid.isEmpty()) return null
    return when (action) {
      ACTION_REPLY -> reply?.trim()?.takeIf { it.isNotEmpty() }?.let { Errand(Kind.REPLY, key, acc, jid, text = it, row = row) }
      ACTION_MARK_READ -> if (row.isNotEmpty()) Errand(Kind.MARK_READ, key, acc, jid, row = row) else null
      else -> null
    }
  }

  fun toJson(e: Errand): JSONObject =
    JSONObject().put("kind", e.kind.name).put("key", e.key).put("acc", e.acc).put("jid", e.jid).put("text", e.text).put("row", e.row).put("title", e.title)

  /** An errand as [toJson] kept it, or null for anything else. */
  fun fromJson(o: JSONObject?): Errand? {
    if (o == null) return null
    val kind = Kind.values().firstOrNull { it.name == o.optString("kind") } ?: return null
    return errandOf(
      if (kind == Kind.REPLY) ACTION_REPLY else ACTION_MARK_READ,
      o.optString("key"), o.optString("acc"), o.optString("jid"), o.optString("text"), o.optString("row"),
    )?.copy(title = o.optString("title"))
  }

  fun encode(all: List<Errand>): String = JSONArray().apply { all.forEach { put(toJson(it)) } }.toString()

  fun decode(text: String?): List<Errand> {
    if (text.isNullOrEmpty()) return emptyList()
    return try {
      val a = JSONArray(text)
      (0 until a.length()).mapNotNull { fromJson(a.optJSONObject(it)) }
    } catch (_: org.json.JSONException) {
      emptyList()
    }
  }

  // -- the presses waiting --------------------------------------------------------

  private fun read(context: Context): List<Errand> = decode(prefs(context).getString(WAITING, null))

  /** Kept for a run, written before the run is asked for: a process killed meanwhile keeps it. */
  @Synchronized
  fun queue(context: Context, e: Errand) {
    prefs(context).edit().putString(WAITING, encode(read(context) + e)).commit()
  }

  /** Whether a press waits for a run (PushConnectWorker starts one for it). */
  @Synchronized
  fun waiting(context: Context): Boolean = read(context).isNotEmpty()

  /** The presses waiting, oldest first, taken: the run's to do now. */
  @Synchronized
  fun take(context: Context): List<Errand> {
    val out = read(context)
    if (out.isNotEmpty() || prefs(context).contains(WAITING)) prefs(context).edit().remove(WAITING).commit()
    return out
  }

  /** `acc` was removed here, "" for every account: what waits for it goes unsent, and unsaid. */
  @Synchronized
  fun forget(context: Context, acc: String) {
    val left = if (acc.isEmpty()) emptyList() else read(context).filter { PushNotices.noticeJid(it.acc) != PushNotices.noticeJid(acc) }
    prefs(context).edit().apply { if (left.isEmpty()) remove(WAITING) else putString(WAITING, encode(left)) }.commit()
  }

  // -- doing one ----------------------------------------------------------------

  /**
   * Send `e` through whichever backend runs: the outcome of the first frame
   * that was not done. A reply's is its send's: the read after it is only
   * logged when refused, as the reply went.
   */
  fun send(e: Errand, request: (String, String, String) -> String = NativeCalls::requestOrError): Outcome {
    for ((i, frame) in requests(e).withIndex()) {
      val (module, method, args) = frame
      val out = outcome(request(module, method, args.toString()))
      if (out == Outcome.Done) continue
      if (e.kind == Kind.REPLY && i > 0) {
        Log.w(TAG, "the read after a reply: $method: $out")
        continue
      }
      return out
    }
    return Outcome.Done
  }

  /**
   * What the notice shows after `e` went as `out` (ShellNotifications): a
   * reply with no backend to take it is shown as waiting ("Sending: …"),
   * never as sent before a backend has it; [done] settles it later.
   */
  fun settle(context: Context, e: Errand, out: Outcome) {
    when (e.kind) {
      Kind.REPLY -> when (out) {
        is Outcome.Refused -> {
          Log.w(TAG, "the reply was refused: ${out.why}")
          ShellNotifications.settled(context, e, NoticeWords.current.notSent(e.text), append = true)
        }
        Outcome.NoBackend -> ShellNotifications.replied(context, e.key, NoticeWords.current.sending(e.text), pending = e.text)
        Outcome.Done -> ShellNotifications.replied(context, e.key, e.text)
      }
      // Read: the notice goes whatever the backend said; a refusal is only logged.
      Kind.MARK_READ -> {
        if (out is Outcome.Refused) Log.w(TAG, "mark as read was refused: ${out.why}")
        ShellNotifications.withdraw(context, e.key)
      }
    }
  }

  /**
   * A press that waited for a run, done as `out`: a reply's "Sending: …"
   * line becomes the reply (the backend has it) or "Not sent: …"; a mark
   * took its notice already, a refusal is only logged.
   */
  fun done(context: Context, e: Errand, out: Outcome) {
    if (e.kind != Kind.REPLY) {
      if (out is Outcome.Refused) Log.w(TAG, "mark as read was refused: ${out.why}")
      return
    }
    if (out is Outcome.Refused) Log.w(TAG, "the reply was refused: ${out.why}")
    val line = if (out == Outcome.Done) e.text else NoticeWords.current.notSent(e.text)
    ShellNotifications.settled(context, e, line, append = out != Outcome.Done)
  }

  /** A press that waited and could not be done (no run could open the messages): a reply says so, a mark is done with. */
  fun failed(context: Context, e: Errand) = done(context, e, Outcome.Refused("no run could send it"))

  /**
   * A press, on the receiver's worker: done at once where a backend runs,
   * else kept for a push run, which is started; the notice updated either
   * way, so the reply's spinner ends and Mark as read takes effect at once.
   */
  fun handle(context: Context, e: Errand, request: (String, String, String) -> String = NativeCalls::requestOrError, startRun: (Context) -> Unit = { PushConnectWorker.enqueue(it) }) {
    NoticeWords.install(context)
    val out = send(e, request)
    if (out == Outcome.NoBackend) {
      Log.i(TAG, "no backend runs: the ${e.kind} waits for a run")
      // With the chat's name: its notice may be gone when the reply fails.
      queue(context, e.copy(title = ShellNotifications.titleOf(context, e.key) ?: ""))
      startRun(context)
    }
    settle(context, e, out)
  }

  // -- the notice's actions ---------------------------------------------------------

  /** The actions to add to a readable notice `n` (ChatNotices.actions), in the person's language. */
  fun actions(context: Context, n: ChatNotices.Notice): List<NotificationCompat.Action> =
    ChatNotices.actions(n).map { a ->
      when (a) {
        ChatNotices.Action.REPLY -> {
          val input = RemoteInput.Builder(REPLY_INPUT).setLabel(NoticeWords.current.reply()).build()
          NotificationCompat.Action.Builder(R.drawable.ic_stat_notify, NoticeWords.current.reply(), pending(context, ACTION_REPLY, n, mutable = true))
            .addRemoteInput(input)
            .setAllowGeneratedReplies(true)
            .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
            .setShowsUserInterface(false)
            .build()
        }
        ChatNotices.Action.MARK_READ ->
          NotificationCompat.Action.Builder(R.drawable.ic_stat_notify, NoticeWords.current.markRead(), pending(context, ACTION_MARK_READ, n, mutable = false))
            .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_MARK_AS_READ)
            .setShowsUserInterface(false)
            .build()
      }
    }

  /**
   * The press's intent to [Receiver], with the chat and the shell's token
   * (ShellIntents). Reply's is mutable, as a RemoteInput needs to put the
   * words in; explicit, so nothing else can be made of it.
   */
  private fun pending(context: Context, action: String, n: ChatNotices.Notice, mutable: Boolean): PendingIntent {
    val intent = ShellIntents.stamp(
      context,
      Intent(context, Receiver::class.java)
        .setAction(action)
        .setData(NoticeIds.chatData(n.key))
        .putExtra(EXTRA_KEY, n.key)
        .putExtra(EXTRA_ACC, n.acc)
        .putExtra(EXTRA_JID, n.jid)
        .putExtra(EXTRA_ROW, n.row),
    )
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (mutable) PendingIntent.FLAG_MUTABLE else PendingIntent.FLAG_IMMUTABLE)
    // One record per chat and action: the whole key as its data (NoticeIds), not a hash of it.
    return PendingIntent.getBroadcast(context, NoticeIds.CHAT_ID, intent, flags)
  }

  /** app.rs backend_send's word when neither the app's backend nor a headless one runs. */
  const val NOT_RUNNING = "backend is not running"

  private const val WAITING = "waiting"

  private val worker = Executors.newSingleThreadExecutor { r -> Thread(r, "notice-actions").apply { isDaemon = true } }

  private val main = Handler(Looper.getMainLooper())

  /** How long a press's broadcast is held at most: under the 10 s a notice's broadcast gets before an ANR. */
  const val FINISH_MS = 8_000L

  /** A pending result's finish, once, from whichever comes first: the answer or [FINISH_MS]. */
  fun finisher(result: BroadcastReceiver.PendingResult?): Runnable {
    val once = AtomicBoolean(false)
    return Runnable { if (once.compareAndSet(false, true)) result?.finish() }
  }

  /** Reply and Mark as read pressed (manifest: not exported). */
  class Receiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      if (!ShellIntents.trusted(context, intent)) {
        Log.w(TAG, "${intent.action} without the shell's token: ignored")
        return
      }
      val app = context.applicationContext ?: context
      val key = intent.getStringExtra(EXTRA_KEY) ?: ""
      val acc = intent.getStringExtra(EXTRA_ACC) ?: ""
      val jid = intent.getStringExtra(EXTRA_JID) ?: ""
      // The record's own chat throughout: its data, its key, its account
      // and address agree, or nothing is done (NoticeIds, N3-1).
      if (!NoticeIds.sameChat(intent.dataString, key, acc, jid)) {
        Log.w(TAG, "${intent.action} for a chat its intent does not name: ignored")
        return
      }
      val reply = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(REPLY_INPUT)?.toString()
      val e = errandOf(intent.action, key, acc, jid, reply, intent.getStringExtra(EXTRA_ROW) ?: "")
      if (e == null) {
        // An empty reply: the notice as it was, which ends the spinner.
        if (intent.action == ACTION_REPLY && key.isNotEmpty()) ShellNotifications.replied(app, key, null)
        return
      }
      // The backend's answer is waited for off the main thread. (No
      // pending result when called outside a broadcast, as the tests do.)
      // The broadcast is let go within [FINISH_MS] whatever the backend
      // does: a frame may wait 30 s (shell_frames.rs) and a notice's
      // broadcast is killed for an ANR at 10; the request runs on and settles the notice.
      val done = finisher(goAsync())
      main.postDelayed(done, FINISH_MS)
      worker.execute {
        try {
          handle(app, e)
        } catch (t: Throwable) {
          Log.w(TAG, "a notice action failed: $t")
        } finally {
          main.removeCallbacks(done)
          done.run()
        }
      }
    }
  }
}
