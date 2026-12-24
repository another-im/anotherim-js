package im.another.messenger

import android.app.Notification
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
import kotlin.concurrent.thread

/**
 * The foreground service behind "Stay connected in the background" (the
 * page's delivery step, state/delivery.ts; the rules in Background.kt).
 *
 * With no UnifiedPush distributor installed nothing wakes this app for a
 * message: once the activity is out of sight the system reclaims the
 * process within minutes and the connection with it, and nothing arrives
 * until the app is opened again. A foreground service is what keeps a process alive on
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
 * Started from the activity (the bridge's setConnectedService, and each
 * resume while the choice is on), and also after a reboot or an update
 * of the app (BootReceiver)
 * and by the system's own restart of the sticky service after it killed
 * the process; stopped by the same switch. Started with no activity up, the
 * process has no backend: the service then runs the headless backend's
 * session itself (HeadlessSession, as a push's run does, but held open
 * until the service stops), which the activity's setup adopts when the app
 * is opened. The store opens as far as this device may open it alone: a
 * split store to the call tier only, where what comes is sealed and told
 * by the sealed notices, whose tap opens the app to unlock. When the
 * session cannot go on (the store shut, no account) the service stops
 * rather than announce a connection that does not exist; the next resume
 * starts it again.
 *
 * While it runs, the keepalive alarm (KeepaliveReceiver) wakes
 * the app now and then to probe the streams.
 */
class ConnectedService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (!Background.goesOn(restart = intent == null, wanted = wanted(this))) {
      stopSelf()
      return START_NOT_STICKY
    }
    channel(this)
    val notice = notice(this)
    try {
      foreground(this, notice)
    } catch (e: Exception) {
      // Started from the background after all (the system's restart of the
      // sticky service on Android 12+, the app not exempt from battery
      // optimisation), or the type refused: the service is no use. Said,
      // and caught up on now and then until the app is opened (H8).
      Log.w(TAG, "startForeground refused: $e")
      refused(this)
      stopSelf()
      return START_NOT_STICKY
    }
    settled(this)
    running = true
    if (!wanted(this)) {
      // Switched off while it came up ([stop]).
      running = false
      stopSelfResult(startId)
      return START_NOT_STICKY
    }
    KeepaliveReceiver.schedule(this)
    session()
    return START_STICKY
  }

  override fun onDestroy() {
    running = false
    holding = false
    // The session's long poll sees the stop now (A-7).
    HeadlessBackend.nudge()
    KeepaliveReceiver.cancel(this)
    super.onDestroy()
  }

  /**
   * The headless backend's session, when the process has no other backend
   * (Background.headless), on a thread of its own: begun once the store is
   * free (a push's run may hold the headless backend for a minute), then
   * held until the service stops, the app adopts it, or it cannot go on.
   */
  private fun session() {
    if (!Background.headless(MainActivity.page != null, HeadlessBackend.appUp(), holding)) return
    val gen = beginSession()
    val app = applicationContext
    val service = this
    runner {
      var ended = false
      try {
        ended = hold(app, gen)
      } catch (e: Throwable) {
        Log.w(TAG, "the connected session failed: $e")
        if (!HeadlessBackend.adopted()) {
          runCatching { HeadlessBackend.stop() }
          ended = true
        }
      } finally {
        // A session of an earlier start (the service stopped and started
        // again quickly) leaves the new one's `holding` alone.
        val (mine, stopping) = endSession(gen)
        // Ended on its own, with the service still up: nothing is connected,
        // so the notice that says it is goes too.
        if (mine && ended && !stopping) {
          Log.i(TAG, "the connected session ended: the service stops")
          // Not silently (NL7): a store only the person can open, no account.
          disconnected(app)
          android.os.Handler(android.os.Looper.getMainLooper()).post { service.stopSelf() }
        }
      }
    }
  }

  /** On the session's thread: true when the session ended by itself, false when stopped, adopted or never begun. */
  private fun hold(app: Context, gen: Int): Boolean {
    NetworkWatch.start(app)
    var tries = 0
    while (true) {
      if (!current(gen)) return false
      if (MainActivity.page != null || HeadlessBackend.appUp()) return false
      val err = HeadlessSession.begin(app)
      if (err.isEmpty()) break
      if (++tries >= Background.BEGIN_RETRIES) {
        Log.w(TAG, "no headless backend: $err")
        return true
      }
      Thread.sleep(Background.BEGIN_RETRY_MS)
    }
    Log.i(TAG, "connected without the app: the headless session")
    return HeadlessSession(
      app, CallsShell.get(app),
      halted = { if (!current(gen)) "the service stopped" else null },
      over = { run, _, _ -> Background.held(run) },
      // Days, not a minute: no timer to wake for; a frame, the app's adoption or the stop wakes it.
      pollMs = SESSION_POLL_MS,
    ).go()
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

    /** The held session's poll: what ends it comes as a frame, the app's adoption or [onDestroy]'s wake, so this only bounds a missed wake. */
    const val SESSION_POLL_MS = 30_000L

    /** Whether the service is up in this process (the activity's resume reads it). */
    @Volatile
    var running: Boolean = false

    /** Whether the service's own headless session runs (a push's run then leaves the backend to it). */
    @Volatile
    var holding: Boolean = false

    /** Each start's session, counted: only the newest one's end clears [holding] ([endSession]). */
    @Volatile
    private var generation = 0

    /** A new session holds the backend now: its number. */
    @Synchronized
    fun beginSession(): Int {
      holding = true
      return ++generation
    }

    /** Whether session `gen` is the one held now (not stopped, and no newer one began). */
    fun current(gen: Int): Boolean = holding && generation == gen

    /**
     * Session `gen` ended: whether it was the newest one, and whether the
     * service had stopped it. Only the newest clears [holding]; an older
     * one's end, after the service was stopped and started again, leaves
     * the new session running.
     */
    @Synchronized
    fun endSession(gen: Int): Pair<Boolean, Boolean> {
      if (gen != generation) return false to true
      val stopping = !holding
      holding = false
      return true to stopping
    }

    /** Android's startForeground for the service's notice, as its SDK wants it. */
    val FOREGROUND: (Service, Notification) -> Unit = { s, n ->
      if (Build.VERSION.SDK_INT >= 34) {
        ServiceCompat.startForeground(s, Background.NOTICE_ID, n, Background.SERVICE_TYPE_SPECIAL_USE)
      } else {
        s.startForeground(Background.NOTICE_ID, n)
      }
    }

    /** [FOREGROUND], or a test's refusal. */
    @Volatile
    var foreground: (Service, Notification) -> Unit = FOREGROUND

    /**
     * The service the reader wants could not start (H8): "Disconnected"
     * says so, and a periodic catch-up (CatchUpWorker) fetches what came
     * until the app is opened and the service runs again.
     */
    fun refused(context: Context) {
      if (!wanted(context)) return
      disconnected(context)
      runCatching { CatchUpWorker.schedule(context) }.onFailure { Log.w(TAG, "no periodic catch-up: $it") }
    }

    /** The service runs, or is not wanted: the notice and the catch-up go. */
    fun settled(context: Context) {
      runCatching {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        nm?.cancel(Background.DISCONNECTED_ID)
      }
      runCatching { CatchUpWorker.cancel(context) }
    }

    /** "Disconnected · Open another.im to reconnect.": visible, quiet; a tap opens the app. */
    fun disconnected(context: Context) {
      runCatching {
        channel(context)
        val open = Intent(context, MainActivity::class.java)
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val tap = PendingIntent.getActivity(
          context, Background.DISCONNECTED_ID, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val n = NotificationCompat.Builder(context, Background.CHANNEL)
          .setSmallIcon(R.drawable.ic_stat_notify)
          .setContentTitle(context.getString(R.string.disconnected_title))
          .setContentText(context.getString(R.string.disconnected_text))
          .setPriority(NotificationCompat.PRIORITY_LOW)
          .setSilent(true)
          .setAutoCancel(true)
          .setContentIntent(tap)
          .build()
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(Background.DISCONNECTED_ID, n)
      }.onFailure { Log.w(TAG, "no disconnected notice: $it") }
    }

    /** Where the session runs: a thread of its own (a test runs it in place, or not at all). */
    @Volatile
    var runner: (() -> Unit) -> Unit = { body -> thread(name = "anotherim-connected", isDaemon = true) { body() } }

    fun prefs(context: Context) = context.getSharedPreferences(Background.PREFS, Context.MODE_PRIVATE)

    /** Whether the user asked for the service (kept across starts). */
    fun wanted(context: Context): Boolean = prefs(context).getBoolean(Background.KEY_SERVICE, false)

    /** Whether the app is exempt from battery optimisation (Doze leaves its socket alone). */
    fun exempt(context: Context): Boolean {
      val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return false
      return pm.isIgnoringBatteryOptimizations(context.packageName)
    }

    /** What the page reads (ShellBridge.backgroundStatus). */
    fun status(context: Context): String = Background.statusJson(exempt(context), wanted(context), stay(context))

    /** The build without Google (the `free` flavor), where staying connected is the way without a push app; a test sets it. */
    @Volatile
    var free: Boolean = BuildConfig.FLAVOR_push == "free"

    /** The reader's answer to staying connected (Background.KEY_STAY): `yes`, `no`, '' never asked. */
    fun stay(context: Context): String = Background.stayWord(prefs(context).getString(Background.KEY_STAY, null))

    /** The answer kept, from the page's dialog or its switch; '' forgets it. */
    fun setStay(context: Context, answer: String) {
      val word = Background.stayWord(answer)
      prefs(context).edit().apply { if (word.isEmpty()) remove(Background.KEY_STAY) else putString(Background.KEY_STAY, word) }.apply()
    }

    /**
     * The push app in use went (PushServiceImpl.distributorGone) and none
     * took over: where the reader said yes to staying connected, the
     * service is wanted again and started (Background.fallsBack). Android
     * lets a battery-exempt app start it from a broadcast; where it is not
     * exempt the start is refused, and the activity's next resume starts
     * the service it is owed.
     */
    fun fallBack(context: Context, pushLeft: Boolean, pushOff: Boolean = false) {
      if (!Background.fallsBack(free, stay(context), wanted(context), pushLeft, pushOff)) return
      Log.i(TAG, "the push app went: staying connected again")
      prefs(context).edit().putBoolean(Background.KEY_SERVICE, true).apply()
      try {
        start(context)
      } catch (e: Exception) {
        Log.w(TAG, "the service waits for the app: $e")
      }
    }

    /** The user's choice: keep it, and start or stop the service now. On the UI thread. */
    fun set(context: Context, on: Boolean) {
      prefs(context).edit().putBoolean(Background.KEY_SERVICE, on).apply()
      if (on) start(context) else {
        stop(context)
        settled(context)
      }
    }

    fun start(context: Context) {
      if (running) return
      ContextCompat.startForegroundService(context, Intent(context, ConnectedService::class.java))
    }

    /** Stopped from outside only once in the foreground: before its startForeground that crashes the app (issue #278), and it stops itself then. */
    fun stop(context: Context) {
      if (!running) return
      running = false
      context.stopService(Intent(context, ConnectedService::class.java))
    }

    /** The activity came to the front, where Android lets it start the service: the service it is owed, if it is not up. */
    fun onResume(context: Context) {
      if (wanted(context)) start(context)
    }

    /** The quiet "connection" channel, also PushConnectWorker's on API 30. */
    fun channel(context: Context) {
      val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      NoticeWords.channel(nm, Background.CHANNEL, context.getString(R.string.channel_connection), NotificationManager.IMPORTANCE_LOW) {
        description = context.getString(R.string.channel_connection_description)
        setShowBadge(false)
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
        .setContentTitle(context.getString(R.string.connected_title))
        .setContentText(context.getString(R.string.connected_text))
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
