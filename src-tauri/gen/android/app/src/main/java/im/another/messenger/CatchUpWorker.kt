package im.another.messenger

import android.content.Context
import android.util.Log
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequest
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

/**
 * "Stay connected" that the system would not start again (H8,
 * ConnectedService.refused): until the app is opened, a connect-on-push run
 * catches up every [EVERY_MIN] minutes (WorkManager's shortest period,
 * Doze's windows permitting), so what came is fetched and told rather than
 * waiting for the reader to notice the app went quiet. Ordinary work, not
 * expedited: that quota is the pushes'. Ends itself once
 * the service runs again or is no longer wanted.
 */
class CatchUpWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
  override fun doWork(): Result {
    val ctx = applicationContext
    if (!ConnectedService.wanted(ctx)) {
      cancel(ctx)
      return Result.success()
    }
    // The service, the app or its backend is up: the session is there.
    if (ConnectedService.running || MainActivity.page != null || HeadlessBackend.appUp()) return Result.success()
    Log.i(ConnectedService.TAG, "staying connected could not go on: a run catches up")
    PushConnect.wantCatchUp(ctx, true)
    PushConnectWorker.enqueue(ctx, urgent = false)
    return Result.success()
  }

  companion object {
    const val WORK = "stay-catch-up"
    const val EVERY_MIN = 15L

    fun schedule(context: Context) {
      val work = PeriodicWorkRequest.Builder(CatchUpWorker::class.java, EVERY_MIN, TimeUnit.MINUTES)
        .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
        .build()
      WorkManager.getInstance(context).enqueueUniquePeriodicWork(WORK, ExistingPeriodicWorkPolicy.KEEP, work)
    }

    fun cancel(context: Context) {
      WorkManager.getInstance(context).cancelUniqueWork(WORK)
    }
  }
}
