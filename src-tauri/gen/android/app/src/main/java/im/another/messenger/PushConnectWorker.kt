package im.another.messenger

import android.content.Context
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.OneTimeWorkRequest
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Connect-on-push, the run (docs/push.md, "Connected by a push"; the rules in
 * PushConnect): a push came while no activity was up, so the backend starts
 * here headless (HeadlessBackend), on the same store as the app's, connects
 * every enabled account as a normal start does, catches up, and its
 * `notify <Notify>` events become real notices with sender and text, as
 * the page would post them, replacing the push's summary PushServiceImpl
 * posted at once, quietly. Then, after a quiet spell, it stops. Whatever
 * the run could not settle keeps the push's own summary.
 *
 * An expedited WorkManager job, because that is what Android offers for a
 * minute of work started from the background: a foreground service may not
 * be started from there on API 31+, an expedited job may, and has network
 * access in Doze while it runs. WorkManager also runs the job again when the
 * process dies mid-run, and the summaries are still kept (PushConnect.Pending),
 * so the next run finds them. Out of quota it runs as ordinary work, later.
 * On API 30 WorkManager makes it a foreground service, with the quiet
 * notice of [getForegroundInfo].
 *
 * If the activity is created meanwhile, the app's setup takes the backend
 * over (HeadlessBackend.adopted): the job leaves it running and drops its
 * summaries, the page then has the connected session.
 *
 * A notice's Reply or Mark as read pressed while no backend ran
 * (NoticeActions, the shell audit of 2026-11-02, android-2) starts a run
 * too: once the store is open and the accounts are listed, the run sends
 * them ([errands]); a run that cannot open the messages says the reply was
 * not sent.
 */
class PushConnectWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
  override fun doWork(): Result {
    val ctx = applicationContext
    val started = System.currentTimeMillis()
    Log.i(PushServiceImpl.TAG, "connect-on-push: run started, ${PushConnect.pending(ctx).size} pushes kept")
    try {
      connect(ctx)
    } catch (e: Throwable) {
      Log.w(PushConnect.TAG, "the run failed: $e")
      NoticeActions.take().forEach { NoticeActions.failed(ctx, it) }
      if (!HeadlessBackend.adopted()) {
        runCatching { HeadlessBackend.stop() }
        CallsShell.current()?.let { calls -> calls.onMain { calls.coordinator.backendGone() } }
        fallback(ctx, PushConnect.take(ctx, Long.MAX_VALUE))
      }
    }
    Log.i(PushServiceImpl.TAG, "connect-on-push: run ended after ${System.currentTimeMillis() - started} ms")
    return Result.success()
  }

  override fun getForegroundInfo(): ForegroundInfo {
    val ctx = applicationContext
    ConnectedService.channel(ctx)
    val n = NotificationCompat.Builder(ctx, Background.CHANNEL)
      .setSmallIcon(R.drawable.ic_stat_notify)
      .setContentTitle(ctx.getString(R.string.checking_messages))
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setOngoing(true)
      .setSilent(true)
      .setShowWhen(false)
      .build()
    return ForegroundInfo(PushConnect.NOTICE_ID, n)
  }

  private fun connect(ctx: Context) {
    // A new token or endpoint to declare (PushTargets, android-10), or
    // nothing left of one: the page declared it meanwhile.
    var targets = PushTargets.wanted(ctx)
    if (targets && PushTargets.changes(PushTargets.all(ctx), PushServiceImpl.status(ctx)).isEmpty()) {
      PushTargets.want(ctx, false)
      targets = false
    }
    if (PushConnect.pending(ctx).isEmpty() && !targets && !NoticeActions.waiting()) return
    // The activity came up since the push, or the app's backend runs
    // without it: today's path for what is waiting.
    if (!PushConnect.canTry(MainActivity.page != null, HeadlessBackend.appUp())) {
      if (targets) PushServiceImpl.moved(ctx)
      handOff(ctx)
      return
    }
    // The job has network access while it runs.
    if (!NetworkWatch.hasInternet(ctx)) {
      Log.i(PushConnect.TAG, "no network: the summaries")
      NoticeActions.take().forEach { NoticeActions.failed(ctx, it) }
      fallback(ctx, PushConnect.take(ctx, Long.MAX_VALUE))
      return
    }
    // As the activity does before its backend starts: the media library,
    // and the call surface the backend's call events go to.
    MediaLibrary.load(ctx)
    val calls = CallsShell.get(ctx)
    NativeCalls.attach()
    val err = HeadlessBackend.start(ctx.dataDir.absolutePath, ctx.cacheDir.absolutePath)
    if (err.isNotEmpty()) {
      Log.w(PushConnect.TAG, "no headless backend: $err")
      if (HeadlessBackend.appUp()) handOff(ctx) else {
        NoticeActions.take().forEach { NoticeActions.failed(ctx, it) }
        fallback(ctx, PushConnect.take(ctx, Long.MAX_VALUE))
      }
      return
    }
    Session(ctx, calls).go()
  }

  /**
   * What waits goes the way it went before connect-on-push: nothing while
   * the page is in front, else the summaries; a notice's press to the
   * backend that runs now.
   */
  private fun handOff(ctx: Context) {
    for (e in NoticeActions.take()) {
      val out = NoticeActions.send(e)
      if (out != NoticeActions.Outcome.Done) NoticeActions.failed(ctx, e)
    }
    val left = PushConnect.take(ctx, Long.MAX_VALUE)
    if (!MainActivity.inFront) fallback(ctx, left)
  }

  /** One run of the headless backend, on the job's thread. */
  private inner class Session(private val ctx: Context, private val calls: CallsShell) {
    private val run = PushConnect.Run(now())
    private val chats = HashMap<String, Map<String, PushConnect.Chat>>()
    private val chatTokens = HashMap<String, String>()
    private val parked = HashMap<String, MutableList<JSONObject>>()
    private val ringing = AtomicBoolean(false)
    private val callsChanged: () -> Unit = { ringing.set(calls.coordinator.hasCalls()) }
    /** The chats whose idless summary has quieted one notice of this run already (PushConnect.quietOver). */
    private val covered = HashSet<String>()

    fun go() {
      // The summaries went up when their pushes came, maybe in a process
      // gone since: their messages are told of by a push, so the readable
      // notice for one replaces the summary without a second sound.
      for (p in PushConnect.pending(ctx)) if (p.shown) PushNotices.noteTold(p.key, p.ids, byPush = true)
      calls.onMain {
        calls.coordinator.addListener(callsChanged)
        callsChanged()
      }
      try {
        loop()
      } finally {
        calls.onMain { calls.coordinator.removeListener(callsChanged) }
      }
    }

    private fun loop() {
      // `storage info` first: a split store runs in the call tier
      // (PushConnect.callOnly), then `storage status` as before.
      send(PushConnect.request("storage", "info", JSONObject(), INFO))
      // Nobody is looking (XEP-0352): the server may hold presence and chat
      // states back. Never answered, so no token.
      send(PushConnect.request("conn", "set_active", JSONObject().put("active", 0)))
      var why: String? = null
      while (why == null) {
        if (isStopped) {
          why = "stopped by the system"
          break
        }
        if (HeadlessBackend.adopted()) break
        // In the call tier the summaries are the notices: a push that came
        // during the run shows now, not after it.
        if (run.callOnly) showSummaries()
        val text = HeadlessBackend.poll(POLL_MS)
        if (text != null) PushConnect.parse(text)?.let { take(it) }
        why = run.over(now(), ringing.get())
      }
      val decidedAt = now()
      if (why == null) {
        // The activity took the backend over: its page has the session now.
        Log.i(PushConnect.TAG, "handed over to the app")
        PushConnect.take(ctx, decidedAt)
        return
      }
      Log.i(PushConnect.TAG, "run over: $why")
      // What waited for a chat list that never came goes out with the names known.
      for (acc in parked.keys.toList()) flush(acc)
      HeadlessBackend.stop()
      // Its calls go with it: a ringing one would ring on with nothing to end it.
      calls.onMain { calls.coordinator.backendGone() }
      val taken = PushConnect.take(ctx, decidedAt)
      for (p in run.stale(taken, decidedAt)) ShellNotifications.withdrawSealed(ctx, p.key)
      fallback(ctx, run.fallback(taken, decidedAt))
    }

    private fun send(frame: String) {
      if (!HeadlessBackend.send(frame)) run.broke("the backend is gone")
    }

    private fun take(frame: PushConnect.Frame) {
      val t = now()
      when (frame) {
        is PushConnect.Frame.Result -> answered(frame.token, frame.data)
        is PushConnect.Frame.Error -> refused(frame.token, frame.message)
        is PushConnect.Frame.Event -> event(frame.module, frame.name, frame.args, t)
      }
    }

    private fun answered(token: String, data: Any?) {
      when (token) {
        INFO -> {
          if (PushConnect.callOnly(data)) sealing()
          status()
        }
        STATUS -> {
          val status = data as? String ?: ""
          if (!PushConnect.gated(status)) return accounts()
          // Already in the call tier: nothing this job may open further,
          // and nothing more is needed to seal.
          if (status == "call") {
            sealing()
            return accounts()
          }
          // A locked store opens with this device's key, where it keeps one;
          // a migration waits for the app's own start.
          val unlock = if (status == "locked") PushConnect.unlock(ctx) else null
          if (unlock == null) run.broke("the store is locked ($status)")
          else send(PushConnect.request("storage", "unlock", unlock, UNLOCK))
        }
        // The split vault (the split-vault design, 2026-10-20): the same
        // `unlock {key}` answers "" whether it opened everything (an
        // unsplit store) or only the call tier (a split one), so the status
        // is asked again to tell `unlocked` from `call`.
        UNLOCK -> send(PushConnect.request("storage", "status", JSONObject(), RESTATUS))
        RESTATUS -> {
          val status = data as? String ?: ""
          val why = PushConnect.afterUnlock(status)
          if (why != null) return run.broke(why)
          if (status == "call") sealing()
          accounts()
        }
        ACCOUNTS -> {
          val list = (data as? JSONArray)?.let { a -> (0 until a.length()).map { a.optString(it) }.filter { it.isNotEmpty() } } ?: emptyList()
          run.expect(list)
          declareTargets()
          errands(list)
          list.forEachIndexed { i, acc ->
            val token = "$CHATS$i"
            chatTokens[token] = acc
            send(PushConnect.request("chatlist", "get", JSONObject().put("acc", acc), token))
          }
          // A notice parked for an account not among them has no list coming.
          for (acc in parked.keys.toList()) if (acc !in list) flush(acc)
        }
        else -> {
          if (errandTokens.remove(token) != null) return
          targetTokens.remove(token)?.let { c ->
            // The new node stands: the old one withdrawn (never answered).
            send(PushConnect.request("push", "remove_target", c.removeTarget))
            PushTargets.declared(ctx, c)
            return
          }
          chatTokens.remove(token)?.let { acc ->
            chats[acc] = PushConnect.chats(data)
            flush(acc)
          }
        }
      }
    }

    private val targetTokens = HashMap<String, PushTargets.Change>()

    /** The replies sent for a notice, by token: a refusal says so on the notice. */
    private val errandTokens = HashMap<String, NoticeActions.Errand>()

    /**
     * The notices' presses that waited for this run (NoticeActions): sent
     * now the store is open and the accounts are listed -- a reply is
     * stored and goes out as the account connects -- or, in the call tier
     * or for an account not among them, not sent. The notice already shows
     * the reply, or has gone for Mark as read.
     */
    private fun errands(accounts: List<String>) {
      NoticeActions.take().forEachIndexed { i, e ->
        if (run.callOnly || e.acc !in accounts) return@forEachIndexed NoticeActions.failed(ctx, e)
        NoticeActions.requests(e).forEachIndexed { j, (module, method, args) ->
          val token = "$ERRAND$i-$j"
          errandTokens[token] = e
          send(PushConnect.request(module, method, args, token))
        }
      }
    }

    /**
     * A new token or endpoint (PushTargets, android-10): declared for each
     * registration made with the old one, as the page would, before the
     * accounts connect -- libtacky keeps a target and sends it at every
     * fresh session -- in the call tier too.
     */
    private fun declareTargets() {
      if (!PushTargets.wanted(ctx)) return
      PushTargets.want(ctx, false)
      PushTargets.changes(PushTargets.all(ctx), PushServiceImpl.status(ctx)).forEachIndexed { i, c ->
        val token = "$TARGET$i"
        targetTokens[token] = c
        send(PushConnect.request("push", "set_target", c.setTarget, token))
      }
    }

    private fun refused(token: String, message: String) {
      when (token) {
        // A backend without `storage info` can still be asked the status;
        // a split store is then caught after the unlock (RESTATUS).
        INFO -> status()
        STATUS, UNLOCK, RESTATUS, ACCOUNTS -> run.broke("$token: $message")
        else -> if (errandTokens.containsKey(token)) {
          val e = errandTokens.remove(token)!!
          Log.w(NoticeActions.TAG, "the run's ${e.kind} was refused: $message")
          NoticeActions.failed(ctx, e)
        } else if (targetTokens.remove(token) != null) {
          // Refused: wanted still, for the next run or the page.
          Log.w(PushConnect.TAG, "push set_target for a new node refused: $message")
          PushTargets.want(ctx, true)
        } else chatTokens.remove(token)?.let { acc ->
          chats[acc] = emptyMap()
          flush(acc)
        }
      }
    }

    private fun status() {
      send(PushConnect.request("storage", "status", JSONObject(), STATUS))
    }

    /** The store opens to the call tier only (PushConnect.callOnly): the summaries shown now. */
    private fun sealing() {
      if (run.callOnly) return
      run.callOnly = true
      Log.i(PushConnect.TAG, "the call tier only: sealing, the summaries now")
      showSummaries()
    }

    private fun showSummaries() {
      val now = now()
      if (PushConnect.pending(ctx).none { it.at < now }) return
      fallback(ctx, PushConnect.take(ctx, now))
    }

    private fun accounts() {
      // `enabled` the integer 1: the filter is an INTEGER column (api.ts accountList).
      send(PushConnect.request("account", "list", JSONObject().put("enabled", 1), ACCOUNTS))
    }

    private fun event(module: String, name: String, args: JSONObject, t: Long) {
      val acc = args.optString("acc")
      when (module) {
        "conn" -> when (name) {
          "State" -> {
            val state = args.optString("state")
            run.state(acc, state, t)
            // As the page's shell-mutes.ts: a connected account's senderless
            // push notice goes, the session alerts for what deserves it.
            if (state == "connected" && acc.isNotEmpty()) ShellNotifications.withdraw(ctx, "$acc\u001f")
          }
          "AuthError", "Disconnected" -> if (acc.isNotEmpty()) run.fail(acc)
        }
        "message" -> {
          run.activity(t)
          when (name) {
            "CatchupStarted" -> if (args.optString("jid").isEmpty()) run.catchup(acc, false, t)
            "CatchupDone" -> if (args.optString("jid").isEmpty()) run.catchup(acc, true, t)
            // Read here or elsewhere: its notice goes, as the page withdraws
            // it, and a summary for the room under its bare JID with it.
            "OwnRead" -> {
              val jid = args.optString("jid")
              if (acc.isNotEmpty() && jid.isNotEmpty()) {
                ShellNotifications.withdraw(ctx, "$acc\u001f$jid")
                if (jid.endsWith("?join")) ShellNotifications.withdraw(ctx, "$acc\u001f${PushConnect.chatKey(jid)}")
              }
            }
          }
        }
        "notify" -> {
          run.activity(t)
          if (name != "Notify") return
          if (acc in chats) show(args) else parked.getOrPut(acc) { ArrayList() }.add(args)
        }
      }
    }

    private fun flush(acc: String) {
      if (acc !in chats) chats[acc] = emptyMap()
      parked.remove(acc)?.forEach { show(it) }
    }

    private fun show(args: JSONObject) {
      val t = now()
      val acc = args.optString("acc")
      val n = PushConnect.notice(args, chats[acc] ?: emptyMap(), PushMutes.rules(ctx, acc), t) ?: return
      // A catch-up can alert several times for one chat: the first rings,
      // the rest within the window only update it (PushNotices.alerts).
      val repeat = !PushNotices.alerts(ChatNotices.key(n.key), t)
      // A summary that named no message rang for this chat already: the
      // first notice read for it replaces it quietly.
      val chat = PushConnect.chatKey(n.key)
      val announced = chat !in covered && PushConnect.quietOver(PushConnect.pending(ctx), n.key)
      if (announced) covered.add(chat)
      ShellNotifications.showMessage(
        ctx, n.key, n.title, n.text, n.acc, n.jid, n.sender, n.unread, silent = repeat || announced, quietChannel = n.silent,
        ids = PushNotices.idsOf(args), stamp = n.stamp,
      )
      run.shown.add(PushConnect.chatKey(n.key))
    }
  }

  companion object {
    /** The one chain of runs: a push during a run queues the next behind it. */
    const val WORK = "push-connect"

    private const val POLL_MS = 250L
    private const val INFO = PushConnect.TOKEN_PREFIX + "info"
    private const val STATUS = PushConnect.TOKEN_PREFIX + "status"
    private const val UNLOCK = PushConnect.TOKEN_PREFIX + "unlock"
    private const val RESTATUS = PushConnect.TOKEN_PREFIX + "status-after-unlock"
    private const val ACCOUNTS = PushConnect.TOKEN_PREFIX + "accounts"
    private const val CHATS = PushConnect.TOKEN_PREFIX + "chats-"
    private const val TARGET = PushConnect.TOKEN_PREFIX + "target-"
    private const val ERRAND = PushConnect.TOKEN_PREFIX + "errand-"

    private fun now() = System.currentTimeMillis()

    /**
     * Run the job for what PushServiceImpl has just kept. Appended to a run
     * in progress, so a push that comes while one is stopping is not lost:
     * the next run finds it, or nothing and ends at once.
     */
    fun enqueue(context: Context) {
      val work = OneTimeWorkRequest.Builder(PushConnectWorker::class.java)
        .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
        .build()
      WorkManager.getInstance(context).enqueueUniqueWork(WORK, ExistingWorkPolicy.APPEND_OR_REPLACE, work)
    }

    /**
     * The push's own summaries, as PushServiceImpl showed them before
     * connect-on-push: those it did not show at once already (a summary
     * an older build kept for the run).
     */
    fun fallback(context: Context, pending: List<PushConnect.Pending>) {
      for (p in PushConnect.unshown(pending)) {
        val repeat = !PushNotices.alerts(p.key, System.currentTimeMillis())
        ShellNotifications.showSealed(context, p.key, p.title, p.body, p.acc, p.jid, p.count, silent = p.quiet || repeat, quietChannel = p.silent)
      }
    }
  }
}
