package im.another.messenger

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

/**
 * The app's notices, one per chat as the page keeps them (state/notifications.ts:
 * `key` is `acc\u001fjid`, a newer alert replaces the older, `withdraw` when
 * the chat is read). Shown for the live session by the page through the
 * bridge, and for a push by PushServiceImpl; a tap opens the activity on
 * that chat (ACTION_OPEN with the account and the JID as extras).
 *
 * They are one group: when two or more chats have a notice, an InboxStyle
 * summary lists them by sender and count ("3 new messages from alice", "1
 * new message from bob", PushNotices.summary), read back from the notices
 * themselves (their key, title and a push's count ride in their extras), so
 * it holds across a process the distributor started only for one push.
 */
object ShellNotifications {
  const val CHANNEL = "messages"
  const val ACTION_OPEN = "im.another.messenger.OPEN_CHAT"
  const val EXTRA_ACC = "acc"
  const val EXTRA_JID = "jid"
  const val GROUP = "im.another.messenger.MESSAGES"
  private const val EXTRA_KEY = "im.another.messenger.key"
  private const val EXTRA_COUNT = "im.another.messenger.pushCount"
  /** The group summary's id: no chat's key hashes to it (key.hashCode() of "acc\u001fjid"). */
  private val SUMMARY_ID = "\u001f\u001fsummary".hashCode()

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

  /** A tap that opens `acc`'s chat with `jid`: MainActivity, with the shell's token (ShellIntents). */
  fun openIntent(context: Context, acc: String, jid: String): Intent =
    ShellIntents.stamp(
      context,
      Intent(context, MainActivity::class.java)
        .setAction(ACTION_OPEN)
        .putExtra(EXTRA_ACC, acc)
        .putExtra(EXTRA_JID, jid)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
    )

  /**
   * A chat's notice; `count` is a push's message count (PushServiceImpl), 0
   * for the page's own notice, which carries the decrypted message.
   * `silent`: shown without sound or vibration (a push for a chat muted
   * with mentions on, PushMutes).
   */
  fun show(context: Context, rawKey: String, title: String, body: String, acc: String, jid: String, count: Int = 0, silent: Boolean = false) {
    if (!allowed(context)) return
    // One spelling for the page's keys and a push's (PushNotices.keyOf).
    val key = PushNotices.normKey(rawKey)
    channel(context)
    val tap = PendingIntent.getActivity(
      context, id(key), openIntent(context, acc, jid), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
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
      .setSilent(silent)
      .setContentIntent(tap)
      .setGroup(GROUP)
      .addExtras(Bundle().apply {
        putString(EXTRA_KEY, key)
        putInt(EXTRA_COUNT, count)
      })
      .build()
    NotificationManagerCompat.from(context).notify(id(key), n)
    summarize(context, PushNotices.Pending(key, title, count), emptySet())
  }

  fun withdraw(context: Context, rawKey: String) {
    val key = PushNotices.normKey(rawKey)
    PushNotices.forgetAlert(key)
    NotificationManagerCompat.from(context).cancel(id(key))
    summarize(context, null, setOf(key))
  }

  /**
   * Post, update or remove the group summary. The notice just posted and the
   * ones just withdrawn are taken as given, since the active list may not
   * show them yet.
   */
  private fun summarize(context: Context, posted: PushNotices.Pending?, dropped: Set<String>) {
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    val active = try {
      nm.activeNotifications.toList()
    } catch (_: RuntimeException) {
      emptyList()
    }
    val pending = active
      .filter { it.id != SUMMARY_ID && it.notification.group == GROUP && it.notification.flags and Notification.FLAG_GROUP_SUMMARY == 0 }
      .mapNotNull { sbn ->
        val x = sbn.notification.extras
        val key = x.getString(EXTRA_KEY) ?: return@mapNotNull null
        PushNotices.Pending(key, x.getCharSequence(Notification.EXTRA_TITLE)?.toString() ?: "", x.getInt(EXTRA_COUNT, 0))
      }
      .filter { it.key !in dropped && it.key != posted?.key } + listOfNotNull(posted)
    val summary = PushNotices.summary(pending)
    if (summary == null) {
      NotificationManagerCompat.from(context).cancel(SUMMARY_ID)
      return
    }
    if (!allowed(context)) return
    channel(context)
    val inbox = NotificationCompat.InboxStyle().setBigContentTitle(summary.title).setSummaryText(summary.text)
    summary.lines.forEach { inbox.addLine(it) }
    val open = Intent(context, MainActivity::class.java)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    val tap = PendingIntent.getActivity(
      context, SUMMARY_ID, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
    val n = NotificationCompat.Builder(context, CHANNEL)
      .setSmallIcon(R.mipmap.ic_launcher_foreground)
      .setContentTitle(summary.title)
      .setContentText(summary.lines.joinToString(", "))
      .setStyle(inbox)
      .setCategory(Notification.CATEGORY_MESSAGE)
      .setGroup(GROUP)
      .setGroupSummary(true)
      // the chat's own notice alerts; the summary only gathers them
      .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
      .setOnlyAlertOnce(true)
      .setAutoCancel(true)
      .setContentIntent(tap)
      .build()
    NotificationManagerCompat.from(context).notify(SUMMARY_ID, n)
  }

  /**
   * Withdraw every chat notice whose key (`acc\u001fjid`) `drop` picks -- the
   * chats the page has just said are muted outright -- and gather the rest.
   */
  fun withdrawWhere(context: Context, drop: (String) -> Boolean) {
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    val active = try {
      nm.activeNotifications.toList()
    } catch (_: RuntimeException) {
      emptyList()
    }
    val gone = HashSet<String>()
    for (sbn in active) {
      if (sbn.id == SUMMARY_ID || sbn.notification.group != GROUP) continue
      val key = sbn.notification.extras.getString(EXTRA_KEY) ?: continue
      if (!drop(key)) continue
      NotificationManagerCompat.from(context).cancel(sbn.id)
      gone.add(key)
    }
    if (gone.isNotEmpty()) summarize(context, null, gone)
  }

  fun withdrawAll(context: Context) {
    NotificationManagerCompat.from(context).cancelAll()
  }
}
