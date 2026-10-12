package im.another.messenger

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.content.ContextCompat

/**
 * What the native call surface shows (CallCoordinator's [CallUi]): the
 * incoming-call notification, the ongoing call's, and a missed call's.
 *
 * - **Ringing**: a `CallStyle` notification on the `calls` channel, whose
 *   sound is the system's call ringtone and which vibrates, both as the
 *   channel's settings and so the system's own rules decide -- silent mode,
 *   Do Not Disturb, the volume -- and the person can change them in the
 *   app's notification settings. `FLAG_INSISTENT` loops the ringtone until
 *   the notification goes. Its full-screen intent is [IncomingCallActivity],
 *   which the system shows over a locked or dark screen (a heads-up
 *   notification on a screen that is on and unlocked); Answer opens
 *   MainActivity on the call ([ACTION_ANSWER]), Decline is a broadcast to
 *   [CallActionReceiver]. On Android 14 the full-screen intent needs the
 *   USE_FULL_SCREEN_INTENT permission, which the system may withhold
 *   ([fullScreenAllowed]); without it the notification still rings and the
 *   buttons still work, only nothing is drawn over the lock screen, and the
 *   page offers the system's setting for it (requestFullScreen).
 *
 * - **Ongoing**: [CallService]'s foreground notification, with Hang up and
 *   the call's duration once it connected; tapping it opens the app on the
 *   call ([ACTION_OPEN_CALL]).
 *
 * - **Missed**: a plain notification that opens the chat.
 */
class CallNotifier(private val context: Context) : CallUi {
  private fun channels() {
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (nm.getNotificationChannel(CHANNEL_RINGING) == null) {
      nm.createNotificationChannel(
        NotificationChannel(CHANNEL_RINGING, context.getString(R.string.channel_calls), NotificationManager.IMPORTANCE_HIGH).apply {
          description = context.getString(R.string.channel_calls_description)
          setSound(
            RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
            AudioAttributes.Builder()
              .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
              .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
              .build(),
          )
          enableVibration(true)
          vibrationPattern = longArrayOf(0, 1000, 1000)
          lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        }
      )
    }
    if (nm.getNotificationChannel(CHANNEL_ONGOING) == null) {
      nm.createNotificationChannel(
        NotificationChannel(CHANNEL_ONGOING, context.getString(R.string.channel_call), NotificationManager.IMPORTANCE_LOW).apply {
          description = context.getString(R.string.channel_call_description)
          setSound(null, null)
          enableVibration(false)
          lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        }
      )
    }
    if (nm.getNotificationChannel(CHANNEL_MISSED) == null) {
      nm.createNotificationChannel(
        NotificationChannel(CHANNEL_MISSED, context.getString(R.string.channel_missed), NotificationManager.IMPORTANCE_DEFAULT)
      )
    }
  }

  private fun activity(code: Int, intent: Intent): PendingIntent =
    PendingIntent.getActivity(context, code, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

  private fun broadcast(code: Int, intent: Intent): PendingIntent =
    PendingIntent.getBroadcast(context, code, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

  private fun person(name: String): Person = Person.Builder().setName(name.ifEmpty { context.getString(R.string.call_unknown) }).setImportant(true).build()

  override fun showIncoming(call: CallCoordinator.Ringing) {
    if (!ShellNotifications.allowed(context)) {
      Log.w(NativeCalls.TAG, "a call rings and notifications are off: nothing to show it with")
      return
    }
    channels()
    val id = id(call.key)
    val answer = activity(id + 1, answerIntent(context, call))
    val decline = broadcast(id + 2, Intent(context, CallActionReceiver::class.java).setAction(CallActionReceiver.ACTION_DECLINE).putExtra(EXTRA_KEY, call.key))
    val screen = activity(
      id + 3,
      Intent(context, IncomingCallActivity::class.java).putExtra(EXTRA_KEY, call.key)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
    )
    val who = person(call.peer)
    val n = NotificationCompat.Builder(context, CHANNEL_RINGING)
      .setSmallIcon(R.mipmap.ic_launcher_foreground)
      .setContentTitle(call.peer)
      .setContentText(context.getString(if (call.video) R.string.call_incoming_video else R.string.call_incoming))
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setPriority(NotificationCompat.PRIORITY_MAX)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setAutoCancel(false)
      .setContentIntent(screen)
      .setFullScreenIntent(screen, true)
      .addPerson(who)
      .setStyle(NotificationCompat.CallStyle.forIncomingCall(who, decline, answer).setIsVideo(call.video))
      .build()
    n.flags = n.flags or Notification.FLAG_INSISTENT
    NotificationManagerCompat.from(context).notify(id, n)
  }

  override fun hideIncoming(key: String) {
    NotificationManagerCompat.from(context).cancel(id(key))
  }

  /** The ongoing call's notification, for the service to hold up. */
  fun ongoingNotification(call: CallCoordinator.Ongoing): Notification {
    channels()
    val open = activity(
      ONGOING_ID + 1,
      ShellIntents.stamp(
        context,
        Intent(context, MainActivity::class.java).setAction(ACTION_OPEN_CALL).putExtra(EXTRA_SID, call.sid)
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
      ),
    )
    val hangup = broadcast(
      ONGOING_ID + 2,
      Intent(context, CallActionReceiver::class.java).setAction(CallActionReceiver.ACTION_HANGUP)
        .putExtra(EXTRA_SID, call.sid).putExtra(EXTRA_KEY, CallCoordinator.ringKey(call.acc, call.peer)),
    )
    val text = when {
      !call.connected -> R.string.call_connecting
      call.video -> R.string.call_ongoing_video
      else -> R.string.call_ongoing
    }
    val who = person(call.peer)
    return NotificationCompat.Builder(context, CHANNEL_ONGOING)
      .setSmallIcon(R.mipmap.ic_launcher_foreground)
      .setContentTitle(call.peer)
      .setContentText(context.getString(text))
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setContentIntent(open)
      .setShowWhen(call.connected)
      .setWhen(if (call.connected) call.startedAt else System.currentTimeMillis())
      .setUsesChronometer(call.connected)
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
      .addPerson(who)
      .setStyle(NotificationCompat.CallStyle.forOngoingCall(who, hangup).setIsVideo(call.video))
      .build()
  }

  override fun showOngoing(call: CallCoordinator.Ongoing) {
    if (!ShellNotifications.allowed(context)) return
    val intent = CallService.intent(context, call)
    try {
      if (CallService.running) context.startService(intent) else ContextCompat.startForegroundService(context, intent)
    } catch (e: Exception) {
      // Not allowed to start a foreground service from here (Android 12+'s
      // background rule): the notification alone, without the service's
      // keep-alive.
      Log.w(NativeCalls.TAG, "the call service could not be started: ${e.message}")
      NotificationManagerCompat.from(context).notify(ONGOING_ID, ongoingNotification(call))
    }
  }

  override fun hideOngoing() {
    runCatching { context.stopService(Intent(context, CallService::class.java)) }
    NotificationManagerCompat.from(context).cancel(ONGOING_ID)
  }

  override fun showMissed(acc: String, peer: String) {
    if (!ShellNotifications.allowed(context)) return
    channels()
    val id = ("missed:$acc\u001f$peer").hashCode()
    val open = activity(id, ShellNotifications.openIntent(context, acc, peer))
    val n = NotificationCompat.Builder(context, CHANNEL_MISSED)
      .setSmallIcon(R.mipmap.ic_launcher_foreground)
      .setContentTitle(context.getString(R.string.call_missed))
      .setContentText(peer)
      .setCategory(NotificationCompat.CATEGORY_MISSED_CALL)
      .setPriority(NotificationCompat.PRIORITY_DEFAULT)
      .setAutoCancel(true)
      .setContentIntent(open)
      .addPerson(person(peer))
      .build()
    NotificationManagerCompat.from(context).notify(id, n)
  }

  override fun openCall(sid: String) {
    MainActivity.page?.openCall(sid)
  }

  companion object {
    const val CHANNEL_RINGING = "calls"
    const val CHANNEL_ONGOING = "call"
    const val CHANNEL_MISSED = "calls_missed"

    /** The ongoing notification's id, the service's too. */
    const val ONGOING_ID = 0x0CA11

    /** MainActivity: answer the call `EXTRA_KEY` (`EXTRA_VIDEO`: a video call), and show it. */
    const val ACTION_ANSWER = "im.another.messenger.ANSWER_CALL"

    /** MainActivity: show the call `EXTRA_SID`. */
    const val ACTION_OPEN_CALL = "im.another.messenger.OPEN_CALL"

    const val EXTRA_KEY = "key"
    const val EXTRA_SID = "sid"
    const val EXTRA_ACC = "acc"
    const val EXTRA_PEER = "peer"
    const val EXTRA_VIDEO = "video"

    /** Answer on `call`, from its notification or the lock-screen activity: MainActivity, with the shell's token (ShellIntents). */
    fun answerIntent(context: Context, call: CallCoordinator.Ringing): Intent =
      ShellIntents.stamp(
        context,
        Intent(context, MainActivity::class.java).setAction(ACTION_ANSWER)
          .putExtra(EXTRA_KEY, call.key).putExtra(EXTRA_VIDEO, call.video)
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
      )

    /** The ringing notification's id for a coordinator key. */
    fun id(key: String): Int = key.hashCode() and 0x3fffffff

    /** Whether the system lets this app draw over the lock screen for a call (Android 14+ asks; before, always). */
    fun fullScreenAllowed(context: Context): Boolean {
      if (Build.VERSION.SDK_INT < 34) return true
      val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      return nm.canUseFullScreenIntent()
    }

    /** The system's setting for it, when the system has one; false where there is nothing to open. */
    fun requestFullScreen(context: Context): Boolean {
      if (Build.VERSION.SDK_INT < 34) return false
      return runCatching {
        context.startActivity(
          Intent(android.provider.Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT)
            .setData(android.net.Uri.parse("package:" + context.packageName))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        )
      }.isSuccess
    }
  }
}
