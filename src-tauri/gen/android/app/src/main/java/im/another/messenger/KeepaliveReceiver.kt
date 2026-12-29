package im.another.messenger

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log

/**
 * The keepalive alarm of "Stay connected" (the numbers and the reasons in
 * Background.KEEPALIVE_MS): while
 * ConnectedService runs, an inexact AlarmManager.setAndAllowWhileIdle wakes
 * the app every 15 minutes or so, Doze's window permitting, and the poke
 * asks libtacky to probe its streams (NetworkWatch.keepalive), so a socket
 * a carrier dropped while the CPU slept is found and redialled within the
 * window rather than when the screen next goes on.
 *
 * One alarm at a time, set again by each poke while the service runs and
 * cancelled when it stops; a poke that finds the service gone (the process
 * died and the alarm started a new one) sets none. The poke holds a partial
 * wake lock for Background.KEEPALIVE_WAKE_MS at most, released by its own
 * timeout, so the probe's answer or its silence is heard before the CPU
 * sleeps again; nothing else is held.
 */
class KeepaliveReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent?) {
    val app = context.applicationContext
    val up = ConnectedService.running
    if (!Background.pokes(up, NetworkWatch.watching, NetworkWatch.online)) {
      Log.i(TAG, if (up) "keepalive: offline, no poke" else "keepalive: the service is gone, no more alarms")
      if (up) schedule(app)
      return
    }
    schedule(app)
    wake(app)
    // The messages behind a lock an hour old close first.
    DeviceLock.look(app)
    NetworkWatch.keepalive()
  }

  companion object {
    const val TAG = "anotherim-keepalive"
    const val ACTION = "im.another.messenger.KEEPALIVE"

    /** Clock for the alarm: elapsed realtime, which counts the time asleep (tests set it). */
    @Volatile
    var clock: () -> Long = { SystemClock.elapsedRealtime() }

    private fun pending(context: Context): PendingIntent = PendingIntent.getBroadcast(
      context, Background.KEEPALIVE_REQUEST,
      Intent(context, KeepaliveReceiver::class.java).setAction(ACTION),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    /** The next poke, replacing any set: inexact, allowed while idle, waking the device. */
    fun schedule(context: Context) {
      val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
      am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, Background.nextKeepalive(clock()), pending(context))
    }

    /** No more pokes (the service stopped). */
    fun cancel(context: Context) {
      val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
      am.cancel(pending(context))
    }

    /** The CPU held for a probe's answer, or the redial begun, and no longer. */
    fun wake(context: Context) {
      val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
      runCatching {
        pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "anotherim:keepalive").apply {
          setReferenceCounted(false)
          acquire(Background.KEEPALIVE_WAKE_MS)
        }
      }.onFailure { Log.w(TAG, "no wake lock: $it") }
    }
  }
}
