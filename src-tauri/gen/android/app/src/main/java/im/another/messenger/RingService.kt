package im.another.messenger

import android.app.Notification
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

/**
 * The ringing call's foreground service, type `phoneCall` (r14, the user on
 * 0.8.13: on the lock screen the call was an ordinary collapsed notice under
 * the others, Answer and Decline only after expanding it). A `CallStyle`
 * notification counts as a call only when it belongs to a foreground service
 * or carries a full-screen intent the system lets through; Android 14+
 * withholds USE_FULL_SCREEN_INTENT from many installs, and CallNotifier
 * posted the ring with a plain notify, so the system demoted it to a message.
 * Held by this service the same notification is the system's call notice:
 * pinned at the top, coloured, its Decline and Answer always showing.
 *
 * CallNotifier.showIncoming posts the notification itself first (so it rings
 * at once, and still rings wherever the system will not start a foreground
 * service from the background), then [hold]s it here: [onStartCommand]
 * promotes that same id to the service's. [release] lets go of it once the
 * call stops ringing here -- answered, declined, over, or the app in front,
 * where the page draws the ring. The service never is stopped from outside:
 * one started with startForegroundService and stopped before its
 * startForeground crashes the app, so it stops itself, after its
 * startForeground, with the start id it was last given.
 *
 * Two calls can ring at once (two accounts, two callers): the service holds
 * one notice, the newest, and the system takes the previous foreground
 * notice down when its id changes, so the others still ringing are posted
 * again as plain notices; when the held one stops ringing the service moves
 * to the newest that still rings instead of stopping.
 */
class RingService : Service() {
  private var heldKey: String? = null
  private var lastStart = 0

  override fun onCreate() {
    super.onCreate()
    instance = this
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    lastStart = startId
    val call = intent?.let { ringingFrom(it) }
    if (call == null) {
      // Restarted with no intent: the call is not known any more.
      stopSelfResult(startId)
      return START_NOT_STICKY
    }
    show(call, notice(call))
    // Let go at once if it stopped ringing while the service came up.
    recheck()
    return START_NOT_STICKY
  }

  /** The call's notice as this service's own: the system's call notification. */
  internal fun show(call: CallCoordinator.Ringing, n: Notification) {
    try {
      val before = heldKey
      ServiceCompat.startForeground(this, CallNotifier.id(call.key), n, ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL)
      heldKey = call.key
      // The previous foreground notice went with the switch: a ring that
      // still rings is posted again, as the plain notice it was.
      if (before != null && before != call.key) wanting[before]?.let { repost(it) }
    } catch (e: Exception) {
      // phoneCall refused (MANAGE_OWN_CALLS taken away): the plain notice
      // CallNotifier posted stays, as before.
      Log.w(NativeCalls.TAG, "the ringing call's foreground service was refused: ${e.message}")
      heldKey = null
      stopSelfResult(lastStart)
    }
  }

  /** The call held is no longer the one to hold: the notice goes, and the service with it unless a newer start is on its way. */
  internal fun recheck() {
    val held = heldKey ?: return
    if (wanting.containsKey(held)) return
    // Another call still rings: the service holds that one now.
    wanting.values.lastOrNull()?.let { return show(it, notice(it)) }
    heldKey = null
    ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
    stopSelfResult(lastStart)
  }

  private fun notice(call: CallCoordinator.Ringing): Notification =
    CallNotifier(this).incomingNotification(call, CallNotifier.faceFor(call.key))

  private fun repost(call: CallCoordinator.Ringing) {
    try {
      androidx.core.app.NotificationManagerCompat.from(this).notify(CallNotifier.id(call.key), notice(call))
    } catch (e: SecurityException) {
      Log.w(NativeCalls.TAG, "the other ringing call's notice could not be posted again: ${e.message}")
    }
  }

  /** Whether the service holds `key`'s ring (tests). */
  internal fun holds(key: String): Boolean = heldKey == key

  override fun onDestroy() {
    if (instance === this) instance = null
    super.onDestroy()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  companion object {
    private const val ACTION_RING = "im.another.messenger.RING"

    private val main = Handler(Looper.getMainLooper())

    /**
     * The rings the service should hold, oldest first (main thread): the
     * ones shown and not hidden since. It holds the newest; the others ring
     * as plain notices until the held one ends.
     */
    internal val wanting = LinkedHashMap<String, CallCoordinator.Ringing>()

    /** The ring the service should hold now: the newest still ringing. */
    internal val wanted: String? get() = wanting.keys.lastOrNull()

    @Volatile
    internal var instance: RingService? = null

    /**
     * Hold `call`'s ring in the service. False where the system will not
     * start it (Android 12+'s rule on foreground services from the
     * background; a high-priority push or a running foreground service lets
     * it); the plain notice then rings alone.
     */
    fun hold(context: Context, call: CallCoordinator.Ringing): Boolean {
      wanting.remove(call.key)
      wanting[call.key] = call
      return try {
        ContextCompat.startForegroundService(context, intent(context, call))
        refused = null
        true
      } catch (e: Exception) {
        Log.w(NativeCalls.TAG, "the ringing call's service could not be started: ${e.message}")
        refused = call
        false
      }
    }

    /** The ring [hold] could not start the service for, to try again once the call is in Telecom ([retry]). */
    @Volatile
    internal var refused: CallCoordinator.Ringing? = null

    /**
     * The call `key` is in Telecom now (SystemCalls.onReady): a ring whose
     * service the system refused is held again, once. A self-managed call in
     * Telecom lets the app start a foreground service from the background
     * where the push alone may not (docs/android-calls.md, "Telecom and the
     * background"): before Android 14 Telecom binds the app's
     * ConnectionService with BIND_FOREGROUND_SERVICE, whose state and
     * background-start capability the app then has; on 14 and later Telecom
     * delegates a phoneCall foreground service to the app while a CallStyle
     * notification of its shows -- granted only where the app could start one
     * at that moment itself, so there the retry rarely finds a new right. A
     * refusal again leaves the plain notice ringing, as before.
     */
    fun retry(context: Context, key: String) {
      val call = refused ?: return
      if (call.key != key || !wanting.containsKey(key)) return
      if (instance?.holds(key) == true) return
      refused = null
      try {
        ContextCompat.startForegroundService(context, intent(context, call))
      } catch (e: Exception) {
        Log.w(NativeCalls.TAG, "the ringing call's service could not be started from Telecom either: ${e.message}")
      }
    }

    /** `key` stopped ringing here; the service lets go after the current turn, so a call's own service starts first. */
    fun release(key: String) {
      wanting.remove(key)
      if (refused?.key == key) refused = null
      main.post { instance?.recheck() }
    }

    /** The holder's notice updated (the caller's picture came): re-posted as the service's. */
    fun update(call: CallCoordinator.Ringing, n: Notification): Boolean {
      if (wanting.containsKey(call.key)) wanting[call.key] = call
      val s = instance ?: return false
      if (!s.holds(call.key)) return false
      s.show(call, n)
      return true
    }

    fun intent(context: Context, call: CallCoordinator.Ringing): Intent =
      Intent(context, RingService::class.java)
        .setAction(ACTION_RING)
        .putExtra(CallNotifier.EXTRA_KEY, call.key)
        .putExtra(CallNotifier.EXTRA_ACC, call.acc)
        .putExtra(CallNotifier.EXTRA_PEER, call.peer)
        .putExtra(CallNotifier.EXTRA_VIDEO, call.video)
        .putExtra(CallNotifier.EXTRA_SID, call.sid)

    fun ringingFrom(intent: Intent): CallCoordinator.Ringing? {
      if (intent.action != ACTION_RING) return null
      val key = intent.getStringExtra(CallNotifier.EXTRA_KEY) ?: return null
      return CallCoordinator.Ringing(
        key,
        intent.getStringExtra(CallNotifier.EXTRA_ACC) ?: "",
        intent.getStringExtra(CallNotifier.EXTRA_PEER) ?: "",
        intent.getBooleanExtra(CallNotifier.EXTRA_VIDEO, false),
        intent.getStringExtra(CallNotifier.EXTRA_SID) ?: "",
      )
    }
  }
}
