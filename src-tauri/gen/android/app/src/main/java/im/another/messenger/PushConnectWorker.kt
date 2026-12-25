package im.another.messenger

import android.content.Context
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.work.BackoffPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.OneTimeWorkRequest
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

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
 * (NoticeActions) starts a run
 * too: once the store is open and the accounts are listed, the session
 * sends them (HeadlessSession's errands); a run that cannot open the
 * messages says the reply was not sent. The presses are kept in the
 * preferences (NoticeActions), so a
 * run deferred past the process's death still finds them.
 *
 * A call's push in a process with no backend (PushServiceImpl, A-3)
 * starts a run too: the call rings from the push at once, and the run's
 * backend brings the propose, so Decline reaches the caller and Answer
 * from the notice is answered; the run stays up while it rings.
 */
class PushConnectWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
  override fun doWork(): Result {
    val ctx = applicationContext
    // A catch-up's run and a push's are two chains: one waits for the other, one backend at a time.
    if (running) return Result.retry()
    val started = System.currentTimeMillis()
    began(started)
    Log.i(PushServiceImpl.TAG, "connect-on-push: run started, ${PushConnect.pending(ctx).size} pushes kept")
    try {
      connect(ctx)
    } catch (e: Throwable) {
      Log.w(PushConnect.TAG, "the run failed: $e")
      NoticeActions.take(ctx).forEach { NoticeActions.failed(ctx, it) }
      if (!HeadlessBackend.adopted()) {
        runCatching { HeadlessBackend.stop() }
        CallsShell.current()?.let { calls -> calls.onMain { calls.coordinator.backendGone() } }
        fallback(ctx, PushConnect.take(ctx, Long.MAX_VALUE))
      }
    } finally {
      // Whatever the end threw: left set, every later run would only be put off.
      running = false
    }
    Log.i(PushServiceImpl.TAG, "connect-on-push: run ended after ${System.currentTimeMillis() - started} ms")
    followUp(ctx)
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
    // A new token or endpoint to declare (PushTargets), or
    // nothing left of one: the page declared it meanwhile.
    var targets = PushTargets.wanted(ctx)
    if (targets && PushTargets.changes(PushTargets.all(ctx), PushServiceImpl.status(ctx)).isEmpty()) {
      PushTargets.want(ctx, false)
      targets = false
    }
    // A call's push rings with no backend to answer or decline it: the run brings the propose, and keeps the
    // backend up while it rings (PushConnect.Run.over).
    val ringing = CallsShell.current()?.let(::ringing) ?: false
    // A catch-up owed with no push kept (PushConnect.wantCatchUp).
    val catchUp = PushConnect.catchUpWanted(ctx)
    if (!PushConnect.wanted(PushConnect.pending(ctx).isNotEmpty() || catchUp, targets, NoticeActions.waiting(ctx), ringing)) return
    // The activity came up since the push, or the app's backend runs
    // without it, or "Stay connected" holds the headless backend's session
    // (ConnectedService): today's path for what is waiting.
    if (!PushConnect.canTry(MainActivity.page != null, HeadlessBackend.appUp() || ConnectedService.holding)) {
      if (targets) PushServiceImpl.moved(ctx)
      if (catchUp) {
        PushConnect.wantCatchUp(ctx, false)
        PushServiceImpl.nudge(ctx)
      }
      handOff(ctx)
      return
    }
    // The job has network access while it runs.
    if (!NetworkWatch.hasInternet(ctx)) {
      Log.i(PushConnect.TAG, "no network: the summaries")
      NoticeActions.take(ctx).forEach { NoticeActions.failed(ctx, it) }
      fallback(ctx, PushConnect.take(ctx, Long.MAX_VALUE))
      return
    }
    val err = HeadlessSession.begin(ctx)
    if (err.isNotEmpty()) {
      Log.w(PushConnect.TAG, "no headless backend: $err")
      if (HeadlessBackend.appUp() || ConnectedService.holding) handOff(ctx) else {
        NoticeActions.take(ctx).forEach { NoticeActions.failed(ctx, it) }
        fallback(ctx, PushConnect.take(ctx, Long.MAX_VALUE))
      }
      return
    }
    // A run for pushes alone waits for the accounts they name (PushConnect.Run.only).
    val pushesOnly = !targets && !ringing && !NoticeActions.waiting(ctx)
    HeadlessSession(
      ctx, CallsShell.get(ctx),
      halted = { if (isStopped) "stopped by the system" else null },
      over = { run, now, ringing ->
        val kept = PushConnect.pending(ctx)
        run.look(kept)
        // A sealed wake may stand for another account's, which it replaced on its way: all are waited for.
        if (pushesOnly) run.only(if (run.looks || kept.any { it.sealed }) emptyList() else kept.map { it.acc })
        run.over(now, ringing)
      },
    ).go()
    if (catchUp) PushConnect.wantCatchUp(ctx, false)
  }

  /**
   * A new token or endpoint this run did not declare (no network, no
   * backend, a store it could not open, a refusal): looked at again later
   * (PushTargetsRetryWorker), since the server pushes to the old node and
   * no push would come to start the next run.
   */
  private fun followUp(ctx: Context) {
    try {
      if (!PushTargets.owed(ctx, PushServiceImpl.status(ctx))) return
      Log.i(PushServiceImpl.TAG, "push: a new token or endpoint is still not declared, looked at again later")
      PushTargetsRetryWorker.enqueue(ctx)
    } catch (e: Exception) {
      Log.w(PushServiceImpl.TAG, "push: no later look at the new token or endpoint: $e")
    }
  }

  /** Whether a call rings or waits for its propose, asked on the coordinator's thread (a second at most). */
  private fun ringing(calls: CallsShell): Boolean {
    val answer = java.util.concurrent.atomic.AtomicBoolean(false)
    val asked = java.util.concurrent.CountDownLatch(1)
    calls.onMain {
      answer.set(calls.coordinator.hasCalls())
      asked.countDown()
    }
    asked.await(1, java.util.concurrent.TimeUnit.SECONDS)
    return answer.get()
  }

  /**
   * What waits goes the way it went before connect-on-push: nothing while
   * the page is in front, else the summaries; a notice's press to the
   * backend that runs now.
   */
  private fun handOff(ctx: Context) {
    for (e in NoticeActions.take(ctx)) NoticeActions.done(ctx, e, NoticeActions.send(e))
    // A push that named no chat too, quietly: nothing here says the
    // running backend reads (a held session opens the call tier only).
    // A sealed wake is left to that backend, unless the messages are shut with the phone.
    val left = PushConnect.take(ctx, Long.MAX_VALUE).filter { !it.sealed || ShellNotifications.shut(ctx) }
    if (!MainActivity.inFront) fallback(ctx, left)
  }

  companion object {
    /** The one chain of runs: a push during a run queues the next behind it. */
    const val WORK = "push-connect"

    /** The periodic catch-up's run, apart ([enqueue]). */
    const val WORK_CATCH_UP = "push-connect-catch-up"

    /** The run at the end of a wait ([later]). */
    const val WORK_LATER = "push-connect-later"

    /** How long a run waits that found the other chain's going (WorkManager's least). */
    const val RETRY_MS = 10_000L

    /**
     * Run the job for what PushServiceImpl has just kept. Appended to a run
     * in progress, so a push that comes while one is stopping is not lost:
     * the next run finds it, or nothing and ends at once. Not [urgent] (the
     * periodic catch-up): ordinary work in a chain of its own, so it neither
     * spends the expedited quota nor has a push wait behind it.
     */
    fun enqueue(context: Context, urgent: Boolean = true) {
      if (!urgent) {
        val work = OneTimeWorkRequest.Builder(PushConnectWorker::class.java).setBackoffCriteria(BackoffPolicy.LINEAR, RETRY_MS, TimeUnit.MILLISECONDS).build()
        WorkManager.getInstance(context).enqueueUniqueWork(WORK_CATCH_UP, ExistingWorkPolicy.KEEP, work)
        return
      }
      // A burst shares one run: while a request is queued and not started,
      // it takes every push kept meanwhile. One queued long ago and never
      // started (cancelled, or another process's) does not hold the next.
      val now = System.currentTimeMillis()
      synchronized(this) {
        if (queuedAt != 0L && now >= queuedAt && now - queuedAt < QUEUED_STALE_MS) return
        queuedAt = now
      }
      val work = OneTimeWorkRequest.Builder(PushConnectWorker::class.java)
        .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
        .setBackoffCriteria(BackoffPolicy.LINEAR, RETRY_MS, TimeUnit.MILLISECONDS)
        .build()
      WorkManager.getInstance(context).enqueueUniqueWork(WORK, ExistingWorkPolicy.APPEND_OR_REPLACE, work)
    }

    /**
     * Run the job in `delay` ms for a push kept in a wait (PushWait), or
     * sooner where another's wait ends first: one, for every push kept
     * meanwhile. Ordinary work, since Android delays no
     * expedited job; it neither holds back nor spends what a push's own run
     * may use.
     */
    fun later(context: Context, delay: Long) {
      val now = System.currentTimeMillis()
      val soonest = PushConnect.pending(context).filter { (it.senderless || it.unopened) && !it.shown }
        .map { PushWait.delay(context, it.acc, now) }.filter { it > 0 }.minOrNull() ?: delay
      val work = OneTimeWorkRequest.Builder(PushConnectWorker::class.java)
        .setInitialDelay(minOf(delay, soonest), TimeUnit.MILLISECONDS)
        .setBackoffCriteria(BackoffPolicy.LINEAR, RETRY_MS, TimeUnit.MILLISECONDS)
        .build()
      WorkManager.getInstance(context).enqueueUniqueWork(WORK_LATER, ExistingWorkPolicy.REPLACE, work)
    }

    /** The screen is on (DeviceLock): what is kept in a wait runs now. */
    fun screenOn(context: Context) {
      if (PushConnect.pending(context).none { (it.senderless || it.unopened) && !it.shown }) return
      if (PushConnect.canTry(MainActivity.page != null, HeadlessBackend.appUp() || ConnectedService.holding)) enqueue(context)
    }

    /**
     * The push's own summaries, as PushServiceImpl showed them before
     * connect-on-push: those it did not show at once already (a summary
     * an older build kept for the run).
     */
    /** When a request was queued that has not started yet, 0 for none. */
    @Volatile private var queuedAt = 0L

    /** Whether a run is going on in this process, and when the last one began. */
    @Volatile private var running = false
    @Volatile private var startedAt = 0L

    /** How long a queued request counts as coming. */
    const val QUEUED_STALE_MS = 10 * 60_000L

    /** How long a push that names no chat, or a sealed wake whose sender mentioned somebody, waits for its run to start before its notice shows. */
    const val LATE_MS = 30_000L

    /** How often an account's senderless notice may go up: at most once in this long. */
    const val SENDERLESS_EVERY_MS = 15 * 60_000L

    @Synchronized
    private fun began(now: Long) {
      queuedAt = 0L
      running = true
      startedAt = now
    }

    /** The tests' fresh process. */
    @Synchronized
    fun forget() {
      queuedAt = 0L
      running = false
      startedAt = 0L
    }

    /**
     * A push that names no chat was kept for a run: if none has started
     * [LATE_MS] on (the expedited quota spent, Doze), its senderless notice
     * shows ([fallback]) and it is kept as shown, so the run, whenever the
     * system starts it, still connects for it and shows it no second time.
     * In this process only: one that dies meanwhile leaves it to the run.
     * `wait`: how long the run itself is put off (PushWait).
     */
    fun watch(context: Context, wait: Long = 0L) {
      val app = context.applicationContext ?: context
      val armed = System.currentTimeMillis()
      android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({ late(app, armed) }, LATE_MS + wait)
    }

    private fun late(context: Context, armed: Long) {
      if (running || startedAt >= armed) return
      val late = PushConnect.showWhere(context) { !it.shown && (it.senderless || it.any) && it.at <= armed }
      if (late.isEmpty()) return
      Log.i(PushServiceImpl.TAG, "connect-on-push: no run within ${LATE_MS / 1000} s, the quiet notice shown")
      fallback(context, late)
    }

    /**
     * A push that named no chat and that no run told of: "New message
     * (account)" on the quiet channel, at most once per account in
     * [SENDERLESS_EVERY_MS] -- it says only that something may have come.
     */
    private fun senderless(context: Context, p: PushConnect.Pending) {
      val now = System.currentTimeMillis()
      val prefs = context.getSharedPreferences("push_connect", Context.MODE_PRIVATE)
      val name = "senderless_at:" + PushNotices.noticeJid(p.acc)
      val last = prefs.getLong(name, 0L)
      if (last != 0L && now >= last && now - last < SENDERLESS_EVERY_MS) {
        Log.i(PushServiceImpl.TAG, "connect-on-push: a senderless notice went up less than ${SENDERLESS_EVERY_MS / 60_000} min ago, not again")
        return
      }
      // One not shown (a chat's own notice told of it a moment ago) does not use up the quarter hour.
      if (ShellNotifications.showSealed(context, p.key, p.title, p.body, p.acc, p.jid, p.count, silent = true, quietChannel = true)) {
        prefs.edit().putLong(name, now).apply()
      }
    }

    fun fallback(context: Context, pending: List<PushConnect.Pending>) {
      for (p in PushConnect.unshown(pending)) {
        if (p.sealed) {
          if (p.any) MentionNotices.show(context, p.key, p.title, p.acc, p.jid, p.ids, p.t)
          continue
        }
        if (p.jid.isEmpty()) {
          senderless(context, p)
          continue
        }
        val repeat = !PushNotices.alerts(p.key, System.currentTimeMillis())
        ShellNotifications.showSealed(context, p.key, p.title, p.body, p.acc, p.jid, p.count, silent = p.quiet || repeat, quietChannel = p.silent)
      }
    }
  }
}
