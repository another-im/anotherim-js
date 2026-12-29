package im.another.messenger

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import java.io.File

/**
 * The hour the messages stay open behind the phone's lock (DeviceLock): when
 * the phone locked, and whether the hour is over.
 *
 * Counted by `elapsedRealtime`, which goes on while the phone sleeps, and
 * looked at wherever the app comes to itself ([DeviceLock.look]: the screen
 * on, the unlock, a window of ours, a push, the keepalive), so a timer that
 * a sleeping phone ran late opens nothing: hour over, the close goes first.
 * Two timers carry it out with nobody there: a Handler while the phone is
 * awake, and an alarm allowed in Doze ([arm]). The system may put an inexact
 * alarm off by three quarters of its time, so the first is set at
 * four sevenths of what is left and, come early, sets the next.
 *
 * Nothing is kept on disk: a process that dies takes the messages' key with
 * it, and an alarm that starts a new one finds nothing to close.
 */
object LockHour {
  private const val TAG = "anotherim"

  /** How long after the phone's lock the messages close. */
  const val HOUR_MS = 3_600_000L

  /** Under this much left the alarm is set at the end itself: Doze gives an app one in about nine minutes. */
  const val NEAR_MS = 10 * 60_000L

  /** The clock, sleep counted; the tests' own. */
  @Volatile var clock: () -> Long = { SystemClock.elapsedRealtime() }

  /** The hour's length: [HOUR_MS]; shorter in a debug build that was told so ([debugLength]) and in the tests. */
  @Volatile var lengthMs = HOUR_MS

  /** When the phone locked by [clock], or null while the person has it. */
  @Volatile var since: Long? = null
    private set

  /** Whether this lock's hour was carried out already: a call's window over the lock and the next push find nothing due. */
  @Volatile private var done = false

  /** The phone locked `at`: the first lock counts, a screen lit and dark again behind the keyguard starts no new hour. */
  @Synchronized
  fun begin(at: Long) {
    if (since == null) since = at
  }

  /** The person has the phone again. */
  @Synchronized
  fun end() {
    since = null
    done = false
  }

  /** What is left of the hour; null while the phone is not locked. */
  fun left(): Long? = since?.let { (lengthMs - (clock() - it)).coerceAtLeast(0) }

  /** Whether the phone has been locked for the hour. */
  fun over(): Boolean = left() == 0L

  /** Whether the close at the hour's end is still to be made. */
  fun due(): Boolean = over() && !done

  /** The close at the hour's end was made (or there was nothing to close). */
  @Synchronized
  fun carriedOut() {
    if (over()) done = true
  }

  /** When the next alarm is set, for `left` ms still to go. Pure. */
  fun alarmIn(left: Long): Long = if (left > NEAR_MS) left * 4 / 7 else left

  private val main by lazy { Handler(Looper.getMainLooper()) }
  @Volatile private var timer: Runnable? = null

  /** Both timers for what is left; nothing while the phone is not locked. */
  fun arm(context: Context) {
    val app = context.applicationContext
    // Over: there is nothing left to wait for (DeviceLock looks at a close held back at its own times).
    val left = left()?.takeIf { it > 0 } ?: return
    set(app, left, alarmIn(left))
  }

  /** Both timers in [ms], for a look at a close held back after the hour. */
  fun armIn(context: Context, ms: Long) = set(context.applicationContext, ms, ms)

  private fun set(app: Context, timerIn: Long, alarmIn: Long) {
    disarm(app)
    val r = Runnable { DeviceLock.look(app) }
    timer = r
    main.postDelayed(r, timerIn)
    val am = app.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
    am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + alarmIn, pending(app))
  }

  /**
   * The app left the screen of an unlocked phone: the alarm alone, so that a
   * process Android freezes before the phone locks, which hears of no lock,
   * is woken to look all the same ([Receiver], [DeviceLock.look]).
   */
  fun armAway(context: Context) {
    val app = context.applicationContext
    if (since != null) return
    val am = app.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
    am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + alarmIn(lengthMs), pending(app))
  }

  fun disarm(context: Context) {
    timer?.let { main.removeCallbacks(it) }
    timer = null
    (context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager)?.cancel(pending(context.applicationContext))
  }

  private fun pending(app: Context): PendingIntent = PendingIntent.getBroadcast(
    app, REQUEST, Intent(app, Receiver::class.java), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
  )

  private const val REQUEST = 0x7f0a0017

  /** A debug build's shorter hour, for a live run: the ms in `files/lock-hour-ms` (adb's run-as). Never in a release. */
  fun debugLength(context: Context) {
    if (!BuildConfig.DEBUG) return
    val ms = runCatching { File(context.filesDir, "lock-hour-ms").readText().trim().toLong() }.getOrNull() ?: return
    if (ms > 0) lengthMs = ms
    Log.i(TAG, "a debug build: the hour after the lock is $lengthMs ms long")
  }

  /** The alarm: the hour looked at, the phone held awake until the close is done. */
  class Receiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
      // A new process (the alarm outlived the one that set it) has nothing open.
      if (!DeviceLock.watched) return
      val done = goAsync()
      if (!DeviceLock.look(context)) DeviceLock.lookAgain(context)
      DeviceLock.after { done?.finish() }
    }
  }
}
