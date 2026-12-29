package im.another.messenger

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.content.ContextCompat
import androidx.core.graphics.drawable.IconCompat
import java.util.concurrent.Executors

/**
 * What the native call surface shows (CallCoordinator's [CallUi]): the
 * incoming-call notification, the ongoing call's, and a missed call's.
 *
 * - **Ringing**: a `CallStyle` notification on the `calls` channel, held by
 *   [RingService] (a `phoneCall` foreground service) so the system treats it
 *   as a call -- pinned on top, coloured, Decline and Answer always showing --
 *   with the caller's name and picture as its Person; whose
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
 * - **Ongoing**: [CallService]'s foreground notification, with Hang up,
 *   Mute (Unmute while muted) and the call's duration once it connected;
 *   tapping it opens the app on the call ([ACTION_OPEN_CALL]). The service
 *   is started with notifications off too (the call's keep-alive and the
 *   microphone's right in the background); only its notice is not seen.
 *
 * - **Notifications off**: nothing can ring by notification, so a ringing
 *   call starts [IncomingCallActivity] directly, which then rings itself.
 *
 * - **A group call's**: [GroupCallService]'s, a plain ongoing one with Leave.
 *
 * - **Missed**: a plain notification that opens the chat.
 */
class CallNotifier(private val context: Context) : CallUi {
  private fun channels() {
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    // Named in the app's language, renamed when it changes (NoticeWords.channel).
    NoticeWords.channel(nm, CHANNEL_RINGING, context.getString(R.string.channel_calls), NotificationManager.IMPORTANCE_HIGH) {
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
    NoticeWords.channel(nm, CHANNEL_ONGOING, context.getString(R.string.channel_call), NotificationManager.IMPORTANCE_LOW) {
      description = context.getString(R.string.channel_call_description)
      setSound(null, null)
      enableVibration(false)
      lockscreenVisibility = Notification.VISIBILITY_PUBLIC
    }
    NoticeWords.channel(nm, CHANNEL_MISSED, context.getString(R.string.channel_missed), NotificationManager.IMPORTANCE_DEFAULT)
  }

  private fun activity(code: Int, intent: Intent): PendingIntent =
    PendingIntent.getActivity(context, code, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

  private fun broadcast(code: Int, intent: Intent): PendingIntent =
    PendingIntent.getBroadcast(context, code, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

  private fun person(name: String): Person {
    val shown = name.ifEmpty { context.getString(R.string.call_unknown) }
    return Person.Builder().setName(shown).setImportant(true).setIcon(IconCompat.createWithBitmap(CallFaces.initialDisc(shown, FACE_PX))).build()
  }

  override fun showIncoming(call: CallCoordinator.Ringing) {
    if (!ShellNotifications.allowed(context)) {
      // No notification to ring with: the lock-screen activity itself, which
      // then rings and vibrates on its own (IncomingCallActivity.ringsItself).
      // The system may refuse an activity started from the background; it
      // says so in its log, and the call stays the page's to show.
      Log.w(NativeCalls.TAG, "a call rings and notifications are off: the call screen without one")
      runCatching {
        context.startActivity(
          Intent(context, IncomingCallActivity::class.java).putExtra(EXTRA_KEY, call.key)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
        )
      }.onFailure { Log.w(NativeCalls.TAG, "the call screen could not be started: ${it.message}") }
      return
    }
    channels()
    val n = incomingNotification(call, null)
    NotificationManagerCompat.from(context).notify(id(call.key), n)
    shown[call.key] = call
    // The same notice held by a phoneCall foreground service, which makes it
    // the system's call notification (RingService); where the system will
    // not start one from here, the notice above rings alone.
    RingService.hold(context, call)
    // Not allowed over the lock screen (Android 14+): the app offers the
    // system's setting once, the next time it is opened (FullScreenOffer).
    if (!fullScreenAllowed(context)) FullScreenOffer.due(context)
    // The caller's picture, for the notice's Person, once the backend gives it.
    faceOf(call)
  }

  /**
   * The ringing call's notice: `CallStyle.forIncomingCall` with the caller
   * as its Person (name and picture, or their initial in a disc until the
   * picture comes), Decline and Answer, colourised, on the ringtone channel,
   * ongoing, `FLAG_INSISTENT`, and the lock-screen activity as its content
   * and full-screen intent.
   */
  fun incomingNotification(call: CallCoordinator.Ringing, face: Bitmap?): Notification {
    channels()
    val id = id(call.key)
    val answer = activity(id + 1, answerIntent(context, call))
    val decline = broadcast(id + 2, Intent(context, CallActionReceiver::class.java).setAction(CallActionReceiver.ACTION_DECLINE).putExtra(EXTRA_KEY, call.key).putExtra(EXTRA_NOTICE_ID, id))
    val screen = activity(
      id + 3,
      Intent(context, IncomingCallActivity::class.java).putExtra(EXTRA_KEY, call.key)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
    )
    val name = call.peer.ifEmpty { context.getString(R.string.call_unknown) }
    val who = Person.Builder().setName(name).setImportant(true)
      .setIcon(IconCompat.createWithBitmap(face ?: CallFaces.initialDisc(name, FACE_PX)))
      .build()
    val n = NotificationCompat.Builder(context, CHANNEL_RINGING)
      .setSmallIcon(R.drawable.ic_stat_notify)
      // No system "Email contact" for the peer's JID (issue #282).
      .setAllowSystemGeneratedContextualActions(false)
      .setContentTitle(name)
      .setContentText(context.getString(if (call.video) R.string.call_incoming_video else R.string.call_incoming))
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setPriority(NotificationCompat.PRIORITY_MAX)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setAutoCancel(false)
      .setColorized(true)
      .setColor(CALL_COLOR)
      .setContentIntent(screen)
      .setFullScreenIntent(screen, true)
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
      .addPerson(who)
      .setStyle(NotificationCompat.CallStyle.forIncomingCall(who, decline, answer).setIsVideo(call.video))
      .build()
    n.flags = n.flags or Notification.FLAG_INSISTENT
    return n
  }

  /** The caller's picture asked of the backend off the main thread; the notice re-posted with it while the call still rings. */
  private fun faceOf(call: CallCoordinator.Ringing) {
    if (call.acc.isEmpty() || call.peer.isEmpty()) return
    val loader = IncomingCallActivity.loadAvatar
    faces.execute {
      val bytes = runCatching { loader(call.acc, call.peer) }.getOrNull() ?: return@execute
      val bitmap = runCatching { SmallBitmap.decode(bytes, FACE_PX) }.getOrNull() ?: return@execute
      val face = CallFaces.circle(bitmap, FACE_PX)
      main.post {
        // The ring as it is shown now, not as it was when the load began: the
        // backend's <Incoming> may have made a push's ring a video call since.
        val now = shown[call.key] ?: return@post
        loadedFaces[call.key] = face
        val n = incomingNotification(now, face)
        if (!RingService.update(now, n)) NotificationManagerCompat.from(context).notify(id(call.key), n)
      }
    }
  }

  override fun hideIncoming(key: String) {
    shown.remove(key)
    loadedFaces.remove(key)
    NotificationManagerCompat.from(context).cancel(id(key))
    RingService.release(key)
    NoticeIds.releaseRing(key)
  }

  /** The ongoing call's notification, for the service to hold up. */
  fun ongoingNotification(call: CallCoordinator.Ongoing): Notification {
    channels()
    val open = activity(ONGOING_ID + 1, openIntent(context, call))
    val hangup = broadcast(
      ONGOING_ID + 2,
      Intent(context, CallActionReceiver::class.java).setAction(CallActionReceiver.ACTION_HANGUP)
        .putExtra(EXTRA_SID, call.sid).putExtra(EXTRA_ACC, call.acc).putExtra(EXTRA_KEY, CallCoordinator.ringKey(call.acc, call.peer)),
    )
    val text = when {
      !call.connected -> R.string.call_connecting
      call.video -> R.string.call_ongoing_video
      else -> R.string.call_ongoing
    }
    val mute = broadcast(
      ONGOING_ID + 3,
      Intent(context, CallActionReceiver::class.java).setAction(CallActionReceiver.ACTION_MUTE).putExtra(EXTRA_MUTE, !call.muted),
    )
    val muteAction = NotificationCompat.Action.Builder(
      if (call.muted) R.drawable.ic_call_mic_off else R.drawable.ic_call_mic,
      context.getString(if (call.muted) R.string.call_unmute else R.string.call_mute),
      mute,
    ).build()
    val who = person(call.peer)
    return NotificationCompat.Builder(context, CHANNEL_ONGOING)
      .setSmallIcon(R.drawable.ic_stat_notify)
      .setAllowSystemGeneratedContextualActions(false)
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
      .setColorized(true)
      .setColor(CALL_COLOR)
      .addPerson(who)
      .setStyle(NotificationCompat.CallStyle.forOngoingCall(who, hangup).setIsVideo(call.video))
      .addAction(muteAction)
      .build()
  }

  override fun showOngoing(call: CallCoordinator.Ongoing) {
    // The call's audio from its first moment, with or without the service
    // (CallService.onCreate begins it too; once is once).
    CallsShell.get(context).audio.apply {
      begin()
      setVideo(call.video)
    }
    // The service even with notifications off: a foreground service runs
    // without its notice showing (Android 13), and without it a call in the
    // background loses the microphone.
    val intent = CallService.intent(context, call)
    CallService.wanted = true
    try {
      if (CallService.running) context.startService(intent) else ContextCompat.startForegroundService(context, intent)
    } catch (e: Exception) {
      // Not allowed to start a foreground service from here (Android 12+'s
      // background rule): the notification alone, without the service's
      // keep-alive.
      // The coordinator starts it again when the app comes to the front.
      Log.w(NativeCalls.TAG, "the call service could not be started: ${e.message}")
      if (ShellNotifications.allowed(context)) NotificationManagerCompat.from(context).notify(ONGOING_ID, ongoingNotification(call))
    }
  }

  override fun hideOngoing() {
    CallService.wanted = false
    // One still coming up stops itself: stopped from here before its startForeground, it would crash the app (issue #278).
    if (CallService.running) {
      CallService.running = false
      runCatching { context.stopService(Intent(context, CallService::class.java)) }
    }
    NotificationManagerCompat.from(context).cancel(ONGOING_ID)
    CallsShell.get(context).audio.end()
  }

  /**
   * A group call's notice, for its service to hold up: its name, how long
   * we have been in it, and Leave; a tap opens the app on it. No CallStyle:
   * its one button is the system's Hang up.
   */
  fun groupNotification(call: CallCoordinator.Group): Notification {
    channels()
    val open = activity(
      GROUP_ID + 1,
      ShellIntents.stamp(
        context,
        Intent(context, MainActivity::class.java).setAction(ACTION_OPEN_GROUP).putExtra(EXTRA_JID, call.jid).putExtra(EXTRA_ACC, call.acc)
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
      ),
    )
    val leave = broadcast(
      GROUP_ID + 2,
      Intent(context, CallActionReceiver::class.java).setAction(CallActionReceiver.ACTION_LEAVE).putExtra(EXTRA_JID, call.jid).putExtra(EXTRA_ACC, call.acc),
    )
    val up = call.startedAt > 0
    val text = when {
      !up -> R.string.call_connecting
      call.video -> R.string.call_ongoing_video
      else -> R.string.call_ongoing
    }
    return NotificationCompat.Builder(context, CHANNEL_ONGOING)
      .setSmallIcon(R.drawable.ic_stat_notify)
      .setAllowSystemGeneratedContextualActions(false)
      .setContentTitle(call.name.ifEmpty { NoticeWho.address(call.chat.ifEmpty { call.jid }) })
      .setContentText(context.getString(text))
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setContentIntent(open)
      .setShowWhen(up)
      .setWhen(if (up) call.startedAt else System.currentTimeMillis())
      .setUsesChronometer(up)
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
      .setColor(CALL_COLOR)
      .addAction(NotificationCompat.Action.Builder(null, context.getString(R.string.call_leave), leave).build())
      .build()
  }

  override fun showGroup(call: CallCoordinator.Group) {
    GroupCallService.wanted = true
    if (!GroupCallService.holds(context, call)) {
      val intent = GroupCallService.intent(context, call)
      try {
        if (GroupCallService.running) context.startService(intent) else ContextCompat.startForegroundService(context, intent)
        return
      } catch (e: Exception) {
        // As in showOngoing: the notice alone, till the app is in front again.
        Log.w(NativeCalls.TAG, "the group call's service could not be started: ${e.message}")
      }
    }
    if (ShellNotifications.allowed(context)) NotificationManagerCompat.from(context).notify(GROUP_ID, groupNotification(call))
  }

  override fun hideGroup() {
    GroupCallService.wanted = false
    // One still coming up stops itself, as in hideOngoing.
    if (GroupCallService.running) {
      GroupCallService.running = false
      runCatching { context.stopService(Intent(context, GroupCallService::class.java)) }
    }
    NotificationManagerCompat.from(context).cancel(GROUP_ID)
  }

  override fun showMissed(acc: String, peer: String, sid: String) = MissedCalls.rang(context, acc, peer, sid)

  /** The missed calls' notice of one caller (MissedCalls): `name` who, `count` how many, `last` when the newest was missed. */
  fun postMissed(acc: String, peer: String, name: String, count: Int, last: Long, silent: Boolean) {
    channels()
    // Tagged under one id, its tap told apart by its data (NoticeIds): no caller reaches another notice's id.
    val tag = NoticeIds.missedTag(acc, peer)
    val open = activity(NoticeIds.MISSED_ID, ShellNotifications.openIntent(context, acc, peer).setData(NoticeIds.missedData(acc, peer)))
    val n = NotificationCompat.Builder(context, CHANNEL_MISSED)
      .setSmallIcon(R.drawable.ic_stat_notify)
      .setAllowSystemGeneratedContextualActions(false)
      .setContentTitle(name)
      .setContentText(if (count == 1) context.getString(R.string.call_missed) else context.resources.getQuantityString(R.plurals.calls_missed, count, count))
      .setNumber(count)
      .setWhen(last)
      .setShowWhen(true)
      .setSilent(silent)
      .setCategory(NotificationCompat.CATEGORY_MISSED_CALL)
      .setPriority(NotificationCompat.PRIORITY_DEFAULT)
      .setAutoCancel(true)
      .setContentIntent(open)
      .addPerson(person(name))
      .build()
    NotificationManagerCompat.from(context).notify(tag, NoticeIds.MISSED_ID, n)
  }

  override fun hideMissed(acc: String, peer: String) =
    NotificationManagerCompat.from(context).cancel(NoticeIds.missedTag(acc, peer), NoticeIds.MISSED_ID)

  override fun openCall(sid: String) = openCall("", sid, answered = false)

  override fun openCall(acc: String, sid: String, answered: Boolean) {
    MainActivity.page?.openCall(acc, sid, answered)
  }

  override fun cameraAway(acc: String, sid: String) {
    MainActivity.page?.callCameraAway(acc, sid)
  }

  /**
   * The system answered `call` (a headset, a car, a watch) and no lock-screen
   * call screen took it (IncomingCallActivity starts it itself, being up):
   * MainActivity on the call as the notification's Answer opens it
   * ([ACTION_ANSWER]: over the lock screen, the microphone asked for, the
   * page on the call). The system lets an app in the background start an
   * activity while Telecom is bound to its ConnectionService (before
   * Android 14, BIND_ALLOW_BACKGROUND_ACTIVITY_STARTS); elsewhere it may
   * drop the start, and the ongoing call's notification opens the call as
   * before. Behind the lock with the messages open it is the native call
   * screen (IncomingCallActivity.behindLock).
   */
  override fun handOff(call: CallCoordinator.Ringing) {
    IncomingCallActivity.screenFor(context) { native ->
      val intent = if (native) IncomingCallActivity.ongoingIntent(context, call.key) else answerIntent(context, call)
      runCatching { context.startActivity(intent) }
        .onFailure { Log.w(NativeCalls.TAG, "the call screen could not be started for the system's answer: ${it.message}") }
    }
  }

  companion object {
    /**
     * Ring notices nothing here rings: posted with a plain notify() before
     * RingService took them, by a process that died during the ring (the
     * system refused the foreground start). Insistent, and their Answer and
     * Decline lead nowhere; nothing else would ever take them down (the
     * native audit 2026-12-07, B5-L4). [ringing] says which keys this
     * process rings; a new process rings none. An ongoing call's notice
     * posted without its service (a refused start) is one too: its clock
     * would run on.
     */
    fun cancelOrphans(context: Context, ringing: (Int) -> Boolean = { false }) {
      val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
      val active = try {
        nm.activeNotifications
      } catch (_: RuntimeException) {
        return
      }
      for (sbn in active) {
        if (sbn.notification.channelId !in setOf(CHANNEL_RINGING, CHANNEL_ONGOING) || ringing(sbn.id)) continue
        Log.i(NativeCalls.TAG, "a call notice left by an earlier process taken down")
        nm.cancel(sbn.tag, sbn.id)
      }
    }

    /** The call notices' colour, the app's accent (ui/src/styles/theme.css --accent, Day). */
    const val CALL_COLOR = 0xFF2C6BED.toInt()

    /** The caller's picture in a notice, in pixels. */
    private const val FACE_PX = 192

    /** The rings shown now, by key, as last shown: a picture that comes after its ring ended is dropped. */
    private val shown = java.util.Collections.synchronizedMap(HashMap<String, CallCoordinator.Ringing>())

    /** The callers' pictures come for the rings shown, by key (main thread): a service that comes up after one came uses it. */
    private val loadedFaces = HashMap<String, Bitmap>()

    /** `key`'s caller's picture, once it came while the call rings. */
    fun faceFor(key: String): Bitmap? = loadedFaces[key]

    private val main = Handler(Looper.getMainLooper())
    private val faces = Executors.newSingleThreadExecutor { r -> Thread(r, "anotherim-call-face") }

    const val CHANNEL_RINGING = "calls"
    const val CHANNEL_ONGOING = "call"
    const val CHANNEL_MISSED = "calls_missed"

    /** The ongoing notification's id, the service's too. */
    const val ONGOING_ID = 0x0CA11

    /** A group call's notice and its service's (its intents take the two after it). */
    const val GROUP_ID = 0x0CA21

    /** MainActivity: answer the call `EXTRA_KEY` (`EXTRA_VIDEO`: a video call), and show it. */
    const val ACTION_ANSWER = "im.another.messenger.ANSWER_CALL"

    /** MainActivity: show the call `EXTRA_SID` of `EXTRA_ACC`. */
    const val ACTION_OPEN_CALL = "im.another.messenger.OPEN_CALL"

    /** MainActivity: show the group call held in `EXTRA_JID` of `EXTRA_ACC`. */
    const val ACTION_OPEN_GROUP = "im.another.messenger.OPEN_GROUP_CALL"

    const val EXTRA_KEY = "key"
    const val EXTRA_JID = "jid"
    const val EXTRA_SID = "sid"
    const val EXTRA_ACC = "acc"
    const val EXTRA_PEER = "peer"
    const val EXTRA_VIDEO = "video"
    /** The Mute action's word: mute (true) or unmute (false). */
    const val EXTRA_MUTE = "mute"

    /** The call `call` that is up, in the app: the ongoing notice's tap, with the shell's token. */
    fun openIntent(context: Context, call: CallCoordinator.Ongoing): Intent =
      ShellIntents.stamp(
        context,
        Intent(context, MainActivity::class.java).setAction(ACTION_OPEN_CALL).putExtra(EXTRA_SID, call.sid).putExtra(EXTRA_ACC, call.acc)
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
      )

    /** Answer on `call`, from its notification or the lock-screen activity: MainActivity, with the shell's token (ShellIntents). */
    fun answerIntent(context: Context, call: CallCoordinator.Ringing): Intent =
      ShellIntents.stamp(
        context,
        Intent(context, MainActivity::class.java).setAction(ACTION_ANSWER)
          .putExtra(EXTRA_KEY, call.key).putExtra(EXTRA_VIDEO, call.video)
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
      )

    /**
     * The ringing notification's id for a coordinator key: handed out from
     * a range of the rings' own while the key rings (NoticeIds.ring), never
     * a hash a caller could steer onto another notice's id (N3-1). The
     * push's ringing and the backend's for one caller share the key, so
     * the id.
     */
    fun id(key: String): Int = NoticeIds.ring(key)

    /** The notice id the Decline of a ring names, for one left by a process that died (CallActionReceiver). */
    const val EXTRA_NOTICE_ID = "noticeId"

    /** The system's answer stood in for (tests: Robolectric has no shadow of canUseFullScreenIntent); null asks the system. */
    @Volatile
    internal var fullScreenOverride: Boolean? = null

    /** Whether the system lets this app draw over the lock screen for a call (Android 14+ asks; before, always). */
    fun fullScreenAllowed(context: Context): Boolean {
      if (Build.VERSION.SDK_INT < 34) return true
      fullScreenOverride?.let { return it }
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
