package im.another.messenger

import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.IBinder
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat

/**
 * A group call or a voice channel while we are in it: the foreground
 * service without which Android cuts its microphone as the app leaves the
 * screen. One of its own beside [CallService], under its own notice, so a
 * one-to-one call that ends beside the group call does not take it away.
 * Started by [CallNotifier.showGroup] from the join on, the app in front,
 * and stopped by [CallNotifier.hideGroup] when we are out, as CallService is.
 *
 * Its audio is left as it was: no focus, mode or route is asked for a group
 * call (CallAudio is the one-to-one calls').
 */
class GroupCallService : Service() {
  private val front = CallForeground(this, CallNotifier.GROUP_ID)

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val call = intent?.let { groupFrom(it) }
    if (call == null) {
      stopSelf()
      return START_NOT_STICKY
    }
    front.hold(CallNotifier(this).groupNotification(call), call.video)
    types = front.types
    running = true
    if (!wanted) {
      // Left while the service came up.
      running = false
      NotificationManagerCompat.from(this).cancel(CallNotifier.GROUP_ID)
      stopSelfResult(startId)
    }
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    running = false
    types = 0
    ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
    super.onDestroy()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  /** Swiped from Recents: the messages close with the task, as in a one-to-one call (CallService). */
  override fun onTaskRemoved(rootIntent: Intent?) {
    DeviceLock.taskRemoved(this)
    super.onTaskRemoved(rootIntent)
  }

  companion object {
    const val ACTION_SHOW = "im.another.messenger.SHOW_GROUP_CALL"
    private const val EXTRA_CHAT = "chat"
    private const val EXTRA_NAME = "name"
    private const val EXTRA_STARTED = "started"

    /** Whether the service is up and past its startForeground (CallService.running). */
    @Volatile
    var running = false

    /** Whether there is a group call to hold the service for ([CallNotifier.showGroup] to [CallNotifier.hideGroup]). */
    @Volatile
    var wanted = false

    /** The types it is in the foreground with, 0 while it is not. */
    @Volatile
    private var types = 0

    /**
     * Whether it is up with all `call` wants: only the notice is posted
     * anew then. A second startForeground from the background is refused,
     * or judged again without the microphone.
     */
    fun holds(context: Context, call: CallCoordinator.Group): Boolean {
      val wants = CallForeground.wanted(context, call.video)
      return running && types and wants == wants
    }

    fun intent(context: Context, call: CallCoordinator.Group): Intent =
      Intent(context, GroupCallService::class.java)
        .setAction(ACTION_SHOW)
        .putExtra(CallNotifier.EXTRA_ACC, call.acc)
        .putExtra(CallNotifier.EXTRA_JID, call.jid)
        .putExtra(CallNotifier.EXTRA_VIDEO, call.video)
        .putExtra(EXTRA_CHAT, call.chat)
        .putExtra(EXTRA_NAME, call.name)
        .putExtra(EXTRA_STARTED, call.startedAt)

    fun groupFrom(intent: Intent): CallCoordinator.Group? {
      if (intent.action != ACTION_SHOW) return null
      return CallCoordinator.Group(
        intent.getStringExtra(CallNotifier.EXTRA_ACC) ?: "",
        intent.getStringExtra(CallNotifier.EXTRA_JID) ?: "",
        intent.getStringExtra(EXTRA_CHAT) ?: "",
        intent.getStringExtra(EXTRA_NAME) ?: "",
        intent.getBooleanExtra(CallNotifier.EXTRA_VIDEO, false),
        intent.getLongExtra(EXTRA_STARTED, 0L),
      )
    }
  }
}
