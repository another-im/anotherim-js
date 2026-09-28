package im.another.desktop

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

/**
 * The app's notices, one per chat as the page keeps them (state/notifications.ts:
 * `key` is `acc\u001fjid`, a newer alert replaces the older, `withdraw` when
 * the chat is read). Shown for the live session by the page through the
 * bridge, and for a push by PushServiceImpl; a tap opens the activity on
 * that chat (ACTION_OPEN with the account and the JID as extras).
 */
object ShellNotifications {
  const val CHANNEL = "messages"
  const val ACTION_OPEN = "im.another.desktop.OPEN_CHAT"
  const val EXTRA_ACC = "acc"
  const val EXTRA_JID = "jid"

  fun allowed(context: Context): Boolean {
    if (Build.VERSION.SDK_INT >= 33 &&
      ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    ) return false
    return NotificationManagerCompat.from(context).areNotificationsEnabled()
  }

  private fun channel(context: Context) {
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (nm.getNotificationChannel(CHANNEL) == null) {
      nm.createNotificationChannel(
        NotificationChannel(CHANNEL, "Messages", NotificationManager.IMPORTANCE_HIGH).apply {
          description = "New messages and calls"
        }
      )
    }
  }

  private fun id(key: String): Int = key.hashCode()

  fun show(context: Context, key: String, title: String, body: String, acc: String, jid: String) {
    if (!allowed(context)) return
    channel(context)
    val open = Intent(context, MainActivity::class.java)
      .setAction(ACTION_OPEN)
      .putExtra(EXTRA_ACC, acc)
      .putExtra(EXTRA_JID, jid)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    val tap = PendingIntent.getActivity(
      context, id(key), open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
    val n = NotificationCompat.Builder(context, CHANNEL)
      .setSmallIcon(R.mipmap.ic_launcher_foreground)
      .setContentTitle(title)
      .setContentText(body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(body))
      .setCategory(Notification.CATEGORY_MESSAGE)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setAutoCancel(true)
      .setOnlyAlertOnce(false)
      .setContentIntent(tap)
      .build()
    NotificationManagerCompat.from(context).notify(id(key), n)
  }

  fun withdraw(context: Context, key: String) {
    NotificationManagerCompat.from(context).cancel(id(key))
  }

  fun withdrawAll(context: Context) {
    NotificationManagerCompat.from(context).cancelAll()
  }
}
