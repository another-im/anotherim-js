package im.another.messenger

import android.Manifest
import android.app.Notification
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.IBinder
import android.util.Log
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

/**
 * The call while it is up: a foreground service of type `phoneCall` (with
 * `microphone`, and `camera` for a video call, where those permissions are
 * granted), so the call outlives the app going to the background and the
 * microphone keeps working there; its notification is CallNotifier's
 * ongoing one. Started and updated by [CallNotifier.showOngoing] with the
 * call's state in the intent, stopped by [CallNotifier.hideOngoing] when the
 * call ends -- only once it is in the foreground: one started with
 * startForegroundService and stopped before its startForeground crashes the
 * app, so a call over by then ([wanted]) has the service stop itself right
 * after it. While it lives the call's audio is set up ([CallAudio]): audio
 * focus held, the communication mode on (CallNotifier.showOngoing sets it
 * up too, for a call whose service the system would not start).
 *
 * `phoneCall` is allowed by MANAGE_OWN_CALLS alone (the manifest declares
 * it). The call is in Telecom too, self-managed through core-telecom
 * (SystemCalls, TelecomCalls), which owns its audio while it holds it; this
 * service and its CallStyle notice stay, as core-telecom asks of an app.
 */
class CallService : Service() {
  private val front = CallForeground(this, CallNotifier.ONGOING_ID)

  override fun onCreate() {
    super.onCreate()
    if (wanted) CallsShell.get(this).audio.begin()
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val call = intent?.let { ongoingFrom(it) }
    if (call == null) {
      // Restarted by the system with no intent: the call it was for is
      // not known any more.
      stopSelf()
      return START_NOT_STICKY
    }
    front.hold(CallNotifier(this).ongoingNotification(call), call.video)
    running = true
    if (!wanted) {
      // The call ended while the service came up.
      running = false
      NotificationManagerCompat.from(this).cancel(CallNotifier.ONGOING_ID)
      stopSelfResult(startId)
    }
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    running = false
    ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
    // Not a next call's, placed as this service was going: it has its audio already ([CallNotifier.showOngoing]).
    if (!wanted) CallsShell.get(this).audio.end()
    super.onDestroy()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  /**
   * Swiped from Recents during a call: the messages close with the task
   * (DeviceLock); libtacky holds the close until the call is over.
   */
  override fun onTaskRemoved(rootIntent: Intent?) {
    DeviceLock.taskRemoved(this)
    super.onTaskRemoved(rootIntent)
  }

  companion object {
    const val ACTION_SHOW = "im.another.messenger.SHOW_CALL"
    private const val EXTRA_INCOMING = "incoming"
    private const val EXTRA_CONNECTED = "connected"
    private const val EXTRA_STARTED = "started"
    private const val EXTRA_MUTED = "muted"

    /** Whether the service is up and past its startForeground: an update is a plain start, and it may be stopped from outside. */
    @Volatile
    var running = false

    /** Whether there is a call to hold the service for ([CallNotifier.showOngoing] to [CallNotifier.hideOngoing]). */
    @Volatile
    var wanted = false

    fun intent(context: Context, call: CallCoordinator.Ongoing): Intent =
      Intent(context, CallService::class.java)
        .setAction(ACTION_SHOW)
        .putExtra(CallNotifier.EXTRA_SID, call.sid)
        .putExtra(CallNotifier.EXTRA_ACC, call.acc)
        .putExtra(CallNotifier.EXTRA_PEER, call.peer)
        .putExtra(CallNotifier.EXTRA_VIDEO, call.video)
        .putExtra(EXTRA_INCOMING, call.incoming)
        .putExtra(EXTRA_CONNECTED, call.connected)
        .putExtra(EXTRA_STARTED, call.startedAt)
        .putExtra(EXTRA_MUTED, call.muted)

    fun ongoingFrom(intent: Intent): CallCoordinator.Ongoing? {
      if (intent.action != ACTION_SHOW) return null
      return CallCoordinator.Ongoing(
        intent.getStringExtra(CallNotifier.EXTRA_SID) ?: "",
        intent.getStringExtra(CallNotifier.EXTRA_ACC) ?: "",
        intent.getStringExtra(CallNotifier.EXTRA_PEER) ?: "",
        intent.getBooleanExtra(CallNotifier.EXTRA_VIDEO, false),
        intent.getBooleanExtra(EXTRA_INCOMING, false),
        intent.getBooleanExtra(EXTRA_CONNECTED, false),
        intent.getLongExtra(EXTRA_STARTED, 0L),
        intent.getBooleanExtra(EXTRA_MUTED, false),
      )
    }
  }
}

/**
 * A call's service in the foreground ([CallService], [GroupCallService]),
 * under its notice `id`: of type `phoneCall`, with `microphone`, and
 * `camera` for video, where the person granted them.
 */
internal class CallForeground(private val service: Service, private val id: Int) {
  /** The types the service is in the foreground with, 0 before its first startForeground. */
  var types = 0
    private set

  /** `n` as the service's own notice, with the types the system grants now. */
  fun hold(n: Notification, video: Boolean) {
    val wants = wanted(service, video)
    try {
      ServiceCompat.startForeground(service, id, n, wants)
      types = wants
    } catch (e: Exception) {
      Log.w(NativeCalls.TAG, "startForeground($wants) refused: ${e.message}")
      if (types != 0) {
        // An update while the app is in the background (Android 14 refuses
        // the camera and microphone types from there): the service stays
        // in the foreground with the types it has, camera and microphone
        // included, and only its notice changes. Falling back to phoneCall
        // here took them away mid-call (#211).
        NotificationManagerCompat.from(service).notify(id, n)
        return
      }
      try {
        ServiceCompat.startForeground(service, id, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL)
        types = ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL
      } catch (e2: Exception) {
        Log.w(NativeCalls.TAG, "startForeground(phoneCall) refused too: ${e2.message}")
        NotificationManagerCompat.from(service).notify(id, n)
      }
    }
  }

  companion object {
    /** The types a call wants, of those the person allows now. */
    fun wanted(context: Context, video: Boolean): Int {
      fun granted(permission: String) = ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED
      var types = ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL
      if (granted(Manifest.permission.RECORD_AUDIO)) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
      if (video && granted(Manifest.permission.CAMERA)) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
      return types
    }
  }
}
