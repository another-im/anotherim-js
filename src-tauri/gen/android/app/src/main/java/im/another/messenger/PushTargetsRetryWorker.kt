package im.another.messenger

import android.content.Context
import android.util.Log
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequest
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

/**
 * A new FCM token or UnifiedPush endpoint that a connect-on-push run could
 * not declare (PushTargets), so a registration is not lost after a reboot
 * or a kill. The run is the only thing
 * that declares it while no page is up, and it can end without doing so:
 * no network yet as the phone comes back (Firebase hands a token over as
 * soon as it has one), a backend that would not start, a store this device
 * cannot open alone, the process killed mid-run. Until then the server
 * pushes to the old node, into nothing, so no push comes to start the next
 * run, and the registration stayed lost until the person opened the app.
 *
 * So a run that leaves the change owed has this job look again later,
 * once there is a network: it starts another run while the change is still
 * owed, WorkManager's backoff spacing the tries out ([FIRST_MS] doubling,
 * at most five hours apart), [TRIES] of them, which is about a day and a
 * half; the page's next start declares it in any case. One chain at a time
 * (KEEP), and the run itself goes into connect-on-push's own chain
 * (PushConnectWorker.enqueue), so two backends never start side by side.
 */
class PushTargetsRetryWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
  override fun doWork(): Result {
    val ctx = applicationContext
    // Push turned off meanwhile: nothing is owed any more.
    val owed = !PushServiceImpl.isOff(ctx) && PushTargets.owed(ctx, PushServiceImpl.status(ctx))
    return when (next(owed, runAttemptCount)) {
      Next.DONE -> Result.success()
      Next.GIVE_UP -> {
        Log.w(PushServiceImpl.TAG, "push: a new token or endpoint still not declared after $TRIES tries; the app's next start declares it")
        Result.success()
      }
      Next.RUN -> {
        Log.i(PushServiceImpl.TAG, "push: a new token or endpoint still owed, a headless run declares it (try ${runAttemptCount + 1})")
        PushConnectWorker.enqueue(ctx)
        Result.retry()
      }
    }
  }

  enum class Next { DONE, RUN, GIVE_UP }

  companion object {
    const val WORK = "push-targets-retry"

    /** The first look, and the backoff's base. */
    const val FIRST_MS = 15 * 60_000L

    /** How many runs the chain starts at most. */
    const val TRIES = 8

    /** What a look does: nothing when the change is no longer owed, a run while tries are left. */
    fun next(owed: Boolean, attempt: Int): Next = when {
      !owed -> Next.DONE
      attempt >= TRIES -> Next.GIVE_UP
      else -> Next.RUN
    }

    /** After a run that left the change owed; a chain already waiting is kept. */
    fun enqueue(context: Context) {
      val work = OneTimeWorkRequest.Builder(PushTargetsRetryWorker::class.java)
        .setInitialDelay(FIRST_MS, TimeUnit.MILLISECONDS)
        .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
        .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, FIRST_MS, TimeUnit.MILLISECONDS)
        .build()
      WorkManager.getInstance(context).enqueueUniqueWork(WORK, ExistingWorkPolicy.KEEP, work)
    }
  }
}
