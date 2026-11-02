package im.another.messenger

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

/**
 * The foreground service behind "Stay connected in the background" (the
 * page's delivery step, state/delivery.ts; the rules in Background.kt).
 *
 * With no UnifiedPush distributor installed nothing wakes this app for a
 * message: once the activity is out of sight the system reclaims the
 * process within minutes and the connection with it, and nothing arrives
 * until the app is opened again (the user, 2026-10-01: "otherwise messages
 * may not come"). A foreground service is what keeps a process alive on
 * purpose, and its notice -- "another.im is connected", low importance, no
 * sound -- is the system's price for it. The backend and the page live in
 * the same process (the Tauri activity starts the Rust side), so while the
 * process lives the XMPP stream stays up and the live session's notices
 * keep coming through the bridge.
 *
 * Type `specialUse` (Background.SERVICE_TYPE_SPECIAL_USE), with the
 * manifest's PROPERTY_SPECIAL_USE_FGS_SUBTYPE saying why: it is the one
 * foreground service type whose rules allow an open-ended connection.
 *
 * Started from the activity only (the bridge's setConnectedService, and
 * each resume while the choice is on), which is where Android allows a
 * foreground service to start; stopped by the same switch. A restart with
 * no intent, after the process was killed, finds no activity and no
 * backend, so it stops itself rather than announce a connection that does
 * not exist.
 */
class ConnectedService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent == null) {
      stopSelf()
      return START_NOT_STICKY
    }
    channel(this)
    val notice = notice(this)
    try {
      if (Build.VERSION.SDK_INT >= 34) {
        ServiceCompat.startForeground(this, Background.NOTICE_ID, notice, Background.SERVICE_TYPE_SPECIAL_USE)
      } else {
        startForeground(Background.NOTICE_ID, notice)
      }
    } catch (e: Exception) {
      // Started from the background after all, or the type refused: the
      // system says so and the service is no use; the page sees `service`
      // still wanted and the status is honest about the rest.
      Log.w(TAG, "startForeground refused: $e")
      stopSelf()
      return START_NOT_STICKY
    }
    running = true
    return START_STICKY
  }

  override fun onDestroy() {
    running = false
    super.onDestroy()
  }

  /**
   * Swiped from Recents while the service kept the process: the messages
   * close with the task (DeviceLock, Kraken-style); the accounts stay
   * connected in the call tier, so what comes is sealed and calls ring.
   */
  override fun onTaskRemoved(rootIntent: Intent?) {
    DeviceLock.taskRemoved(this)
    super.onTaskRemoved(rootIntent)
  }

  companion object {
    const val TAG = "anotherim-connected"

    /** Whether the service is up in this process (the activity's resume reads it). */
    @Volatile
    var running: Boolean = false

    fun prefs(context: Context) = context.getSharedPreferences(Background.PREFS, Context.MODE_PRIVATE)

    /** Whether the user asked for the service (kept across starts). */
    fun wanted(context: Context): Boolean = prefs(context).getBoolean(Background.KEY_SERVICE, false)

    /** Whether the app is exempt from battery optimisation (Doze leaves its socket alone). */
    fun exempt(context: Context): Boolean {
      val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return false
      return pm.isIgnoringBatteryOptimizations(context.packageName)
    }

    /** What the page reads (ShellBridge.backgroundStatus). */
    fun status(context: Context): String = Background.statusJson(exempt(context), wanted(context))

    /** The user's choice: keep it, and start or stop the service now. On the UI thread. */
    fun set(context: Context, on: Boolean) {
      prefs(context).edit().putBoolean(Background.KEY_SERVICE, on).apply()
      if (on) start(context) else stop(context)
    }

    fun start(context: Context) {
      if (running) return
      ContextCompat.startForegroundService(context, Intent(context, ConnectedService::class.java))
    }

    fun stop(context: Context) {
      context.stopService(Intent(context, ConnectedService::class.java))
      running = false
    }

    /** The activity came to the front, where Android lets it start the service: the service it is owed, if it is not up. */
    fun onResume(context: Context) {
      if (wanted(context)) start(context)
    }

    /** The quiet "connection" channel, also PushConnectWorker's on API 30. */
    fun channel(context: Context) {
      val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      if (nm.getNotificationChannel(Background.CHANNEL) == null) {
        nm.createNotificationChannel(
          NotificationChannel(Background.CHANNEL, "Connection", NotificationManager.IMPORTANCE_LOW).apply {
            description = "Shown while another.im stays connected in the background"
            setShowBadge(false)
          }
        )
      }
    }

    /** The quiet, ongoing notice; a tap opens the app. */
    private fun notice(context: Context): Notification {
      val open = Intent(context, MainActivity::class.java)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      val tap = PendingIntent.getActivity(
        context, Background.NOTICE_ID, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
      return NotificationCompat.Builder(context, Background.CHANNEL)
        .setSmallIcon(R.drawable.ic_stat_notify)
        .setContentTitle("another.im is connected")
        .setContentText("Messages arrive while the app is in the background.")
        .setCategory(Notification.CATEGORY_SERVICE)
        .setPriority(NotificationCompat.PRIORITY_LOW)
        .setOngoing(true)
        .setSilent(true)
        .setShowWhen(false)
        .setContentIntent(tap)
        .build()
    }
  }
}
