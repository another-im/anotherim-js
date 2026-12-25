package im.another.messenger

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.os.Bundle
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONArray
import org.json.JSONObject

/**
 * "Somebody was mentioned in Team": the quiet notice for a sealed wake
 * whose sender said that somebody is mentioned (docs/push.md, "Encrypted
 * rooms on mentions only") where the phone cannot read whom: the messages
 * are locked, or the run failed or did not start in time.
 *
 * Apart from the chats' notices (ShellNotifications): it counts nothing, is
 * in no group summary, and is on a channel of its own, low and with no badge
 * (Android sets a badge by channel alone). One a room, replaced by the next.
 * It goes when the room is opened or read, here or elsewhere, when a
 * notice of the room itself goes up, and when its message is read and names
 * somebody else; none is posted beside a notice of the room. It
 * marks no message as told of, so the real mention still rings.
 */
object MentionNotices {
  const val CHANNEL = "somebody_mentioned"

  /** How many rooms' notices show at most; the oldest goes first. */
  const val MAX = 8

  /** How many of a room's newest messages are read for the one a wake named. */
  const val ROWS = 50

  private const val EXTRA_T = "im.another.messenger.mentionAt"
  private const val EXTRA_AT = "im.another.messenger.mentionPosted"
  private const val EXTRA_IDS = "im.another.messenger.mentionIds"

  /** Show the room `key`'s (PushNotices.keyOf); `t` the server's time of the message, 0 not known. */
  fun show(context: Context, key: String, name: String, acc: String, jid: String, ids: List<String>, t: Long) {
    if (!ShellNotifications.allowed(context)) return
    val k = ChatNotices.key(key)
    if (ShellNotifications.sealedRead(context, k, ids, t) || PushNotices.told(k, ids) || ShellNotifications.showing(context, k)) {
      PushLog.say("notice: a room's quiet line, told of or read already, not shown (${PushLog.chat(acc, jid)})")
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
      .addExtras(Bundle().apply { putLong(EXTRA_T, t); putLong(EXTRA_AT, System.currentTimeMillis()); putStringArray(EXTRA_IDS, ids.toTypedArray()) })
      .build()
    NotificationManagerCompat.from(context).notify(k, NoticeIds.MENTION_ID, n)
    PushLog.say("notice: a room's quiet line posted ( ${PushLog.chat(acc, jid)})")
  }

  /** [show], where a backend runs whose messages are closed: one that reads tells of the room by itself, behind the lock screen too. */
  fun whereClosed(context: Context, key: String, name: String, acc: String, jid: String, ids: List<String>, t: Long) =
    DeviceLock.mainTier { tier -> if (tier == DeviceLock.Tier.CLOSED) show(context, key, name, acc, jid, ids, t) }

  private fun showing(nm: NotificationManager) = try {
    nm.activeNotifications.filter { it.id == NoticeIds.MENTION_ID && it.tag != null }
  } catch (_: RuntimeException) {
    emptyList()
  }

  /** The room `key`'s goes, if one shows. */
  fun withdraw(context: Context, key: String) = NotificationManagerCompat.from(context).cancel(ChatNotices.key(key), NoticeIds.MENTION_ID)

  /** The messages the room's notice is for, null with none showing. */
  private fun idsOf(context: Context, key: String): List<String>? =
    showing(context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager)
      .firstOrNull { it.tag == ChatNotices.key(key) }?.notification?.extras?.getStringArray(EXTRA_IDS)?.toList()

  /** Messages of the room were read and name somebody else: its notice goes when they are the ones it is for. */
  fun namesAnother(context: Context, key: String, ids: List<String>) {
    val mine = idsOf(context, key) ?: return
    if (mine.isNotEmpty() && ids.containsAll(mine)) withdraw(context, key)
  }

  /** The app's backend caught up with `acc`'s room `jid` (the page says so, after an unlock too): its notice's message is read there. */
  fun caughtUp(context: Context, acc: String, jid: String) {
    val key = PushNotices.keyOf(acc, jid)
    if (idsOf(context, key).isNullOrEmpty()) return
    PushServiceImpl.background(Runnable {
      val args = JSONObject().put("acc", acc).put("chat", jid).put("limit", ROWS)
      val rows = DeviceUnlock.answer(NativeCalls.requestOrError("message", "history", args.toString())) as? JSONArray ?: return@Runnable
      val others = (0 until rows.length()).mapNotNull { rows.optJSONObject(it) }
        .filter { it.opt("mentions_me").let { v -> v != true && v != 1 && v != "1" } && it.optString("unreadable").isEmpty() }
        .flatMap { listOf(it.optString("origin_id"), it.optString("server_id")) }
      namesAnother(context, key, others)
    })
  }

  /** The room was read elsewhere up to `t` (ms; 0: wholly): one for a later message stays. */
  fun read(context: Context, key: String, t: Long) {
    if (t > 0) {
      val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      val at = showing(nm).firstOrNull { it.tag == ChatNotices.key(key) }?.notification?.extras?.getLong(EXTRA_T) ?: return
      if (at > 0 && t + NoticeMarks.SKEW_MS < at) return
    }
    withdraw(context, key)
  }

  /** [read] as the backend starts (ReadStart): only one posted before this process goes. */
  fun readAtStart(context: Context, key: String) {
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    val mine = showing(nm).firstOrNull { it.tag == ChatNotices.key(key) } ?: return
    if (mine.notification.extras.getLong(EXTRA_AT) < ReadStart.began) withdraw(context, key)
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
