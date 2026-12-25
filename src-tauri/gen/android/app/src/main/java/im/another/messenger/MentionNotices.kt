package im.another.messenger

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.os.Bundle
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat

/**
 * "Somebody was mentioned in Team": the quiet notice for a sealed wake
 * whose sender said that somebody is mentioned (docs/push.md, "Encrypted
 * rooms on mentions only") where the phone cannot read whom: the messages
 * are locked, or the run failed or did not start in time.
 *
 * Apart from the chats' notices (ShellNotifications): it counts nothing, is
 * in no group summary, and is on a channel of its own, low and with no badge
 * (Android sets a badge by channel alone). One a room, replaced by the next.
 * It goes when the room is opened or read, here or elsewhere, and when a
 * notice of the room itself goes up; none is posted beside such a one. It
 * marks no message as told of, so the real mention still rings.
 */
object MentionNotices {
  const val CHANNEL = "somebody_mentioned"

  /** How many rooms' notices show at most; the oldest goes first. */
  const val MAX = 8

  private const val EXTRA_T = "im.another.messenger.mentionAt"

  /** Show the room `key`'s (PushNotices.keyOf); `t` the server's time of the message, 0 not known. */
  fun show(context: Context, key: String, name: String, acc: String, jid: String, ids: List<String>, t: Long) {
    if (!ShellNotifications.allowed(context)) return
    val k = ChatNotices.key(key)
    if (ShellNotifications.sealedRead(context, k, ids, t) || PushNotices.told(k, ids) || ShellNotifications.showing(context, k)) {
      PushLog.say("notice: somebody mentioned, told of or read already, not shown (${PushLog.chat(acc, jid)})")
      return
    }
    NoticeWords.install(context)
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    NoticeWords.channel(nm, CHANNEL, context.getString(R.string.channel_somebody_mentioned), NotificationManager.IMPORTANCE_LOW) {
      description = context.getString(R.string.channel_somebody_mentioned_description)
      enableVibration(false)
      setSound(null, null)
      setShowBadge(false)
    }
    val mine = showing(nm)
    for (old in mine.filter { it.tag != k }.sortedBy { it.postTime }.dropLast(MAX - 1)) nm.cancel(old.tag, NoticeIds.MENTION_ID)
    val tap = PendingIntent.getActivity(
      context, NoticeIds.MENTION_ID, ShellNotifications.openIntent(context, acc, jid).setData(NoticeIds.mentionData(k)),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
    val n = NotificationCompat.Builder(context, CHANNEL)
      .setSmallIcon(R.drawable.ic_stat_notify)
      .setAllowSystemGeneratedContextualActions(false)
      .setContentTitle(NoticeWords.current.somebodyMentioned(name.ifEmpty { jid.removeSuffix("?join") }))
      .setCategory(Notification.CATEGORY_MESSAGE)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setSilent(true)
      .setOnlyAlertOnce(true)
      .setAutoCancel(true)
      .setBadgeIconType(NotificationCompat.BADGE_ICON_NONE)
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setContentIntent(tap)
      .addExtras(Bundle().apply { putLong(EXTRA_T, t) })
      .build()
    NotificationManagerCompat.from(context).notify(k, NoticeIds.MENTION_ID, n)
    PushLog.say("notice: somebody mentioned, whom not known (quiet, ${PushLog.chat(acc, jid)})")
  }

  private fun showing(nm: NotificationManager) = try {
    nm.activeNotifications.filter { it.id == NoticeIds.MENTION_ID && it.tag != null }
  } catch (_: RuntimeException) {
    emptyList()
  }

  /** The room `key`'s goes, if one shows. */
  fun withdraw(context: Context, key: String) = NotificationManagerCompat.from(context).cancel(ChatNotices.key(key), NoticeIds.MENTION_ID)

  /** The room was read elsewhere up to `t` (ms; 0: wholly): one for a later message stays. */
  fun read(context: Context, key: String, t: Long) {
    if (t > 0) {
      val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      val at = showing(nm).firstOrNull { it.tag == ChatNotices.key(key) }?.notification?.extras?.getLong(EXTRA_T) ?: return
      if (at > 0 && t + NoticeMarks.SKEW_MS < at) return
    }
    withdraw(context, key)
  }

  /** Those of the rooms `drop` picks go. */
  fun withdrawWhere(context: Context, drop: (String) -> Boolean) {
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    for (n in showing(nm)) if (drop(n.tag)) nm.cancel(n.tag, n.id)
  }

  @Volatile
  private var open = ""

  /** The page shows the room `key` ("" for none): its notice goes, now and each time the app comes to the front ([front]). */
  fun opened(context: Context, key: String) {
    open = key
    front(context)
  }

  fun front(context: Context) {
    if (open.isNotEmpty() && MainActivity.inFront) withdraw(context, open)
  }
}
