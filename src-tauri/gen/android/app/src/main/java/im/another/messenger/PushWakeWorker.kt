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

/**
 * A push for the app's own backend, so it syncs with the messages locked
 * too: the push came while the activity and its backend live in this process,
 * out of sight, so PushConnectWorker has nothing to start. The server
 * pushes because the session it had is gone or held: the process was
 * frozen in the background (Android's cached-app freezer) or Doze cut its
 * socket, and it stays so until the app is opened, while what came waits
 * on the server. This job wakes the backend instead: `conn
 * network_changed` (a waiting reconnect dials now, a stream that died in
 * the sleep is replaced), and the process held awake, with network, for
 * [HOLD_MS], long enough for a fresh session's archive walk -- in the call
 * tier (the messages locked), libtacky's walk that seals what it fetches
 * for the unlock; with the messages open, the catch-up as at any connect.
 *
 * An expedited WorkManager job, as PushConnectWorker is; one at a time
 * (KEEP), so a burst of pushes wakes the backend once.
 */
class PushWakeWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
  override fun doWork(): Result {
    if (!PushWake.wanted(MainActivity.inFront, HeadlessBackend.appUp())) {
      Log.i(PushServiceImpl.TAG, "push wake: not needed now (in front, or no backend of the app's)")
      return Result.success()
    }
    Log.i(PushServiceImpl.TAG, "push wake: started, the backend told the network changed")
    val reply = NativeCalls.requestOrError("conn", "network_changed", "{}")
    if (reply.contains("\"error\"")) Log.w(TAG, "conn network_changed: $reply")
    var held = 0L
    while (held < PushWake.holdMs && !isStopped) {
      Thread.sleep(STEP_MS)
      held += STEP_MS
    }
    Log.i(PushServiceImpl.TAG, "push wake: ended after $held ms${if (isStopped) ", stopped" else ""}")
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
    return ForegroundInfo(PushWake.NOTICE_ID, n)
  }

  companion object {
    const val TAG = "anotherim-pushwake"
    const val WORK = "push-wake"
    private const val STEP_MS = 500L

    fun enqueue(context: Context) {
      val work = OneTimeWorkRequest.Builder(PushWakeWorker::class.java)
        .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
        .build()
      // Never in the way of the push's own notice: a WorkManager that is
      // not there (not initialised in this process) costs only the wake.
      try {
        WorkManager.getInstance(context).enqueueUniqueWork(WORK, ExistingWorkPolicy.KEEP, work)
      } catch (e: IllegalStateException) {
        Log.w(TAG, "no wake: $e")
      }
    }
  }
}

/** PushWakeWorker's rules, plain JVM (PushWakeTest). */
object PushWake {
  /** How long the process is held awake after the wake: a reconnect and an archive walk of a few pages. */
  const val HOLD_MS = 20_000L

  /** [HOLD_MS], shorter in the tests. */
  @Volatile var holdMs = HOLD_MS

  /** The quiet notice WorkManager shows on API 30, where an expedited job is a foreground service. */
  const val NOTICE_ID = 0x7f0a0003

  /** Whether a push wakes the app's backend: it runs in this process, and the activity is not in front (where the session is live). */
  fun wanted(inFront: Boolean, appUp: Boolean): Boolean = appUp && !inFront

  /** How often a push may nudge a running backend (PushServiceImpl.nudge). */
  const val NUDGE_EVERY_MS = 60_000L

  /** When the last nudge went, 0 for none (the tests clear it). */
  @Volatile var nudgedAt = 0L

  /** Whether a nudge at `now` goes: none in the last [NUDGE_EVERY_MS]. */
  @Synchronized
  fun nudgeDue(now: Long): Boolean {
    if (nudgedAt != 0L && now >= nudgedAt && now - nudgedAt < NUDGE_EVERY_MS) return false
    nudgedAt = now
    return true
  }
}
