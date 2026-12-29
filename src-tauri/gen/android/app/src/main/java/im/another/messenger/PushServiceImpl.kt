package im.another.messenger

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.PushService
import org.unifiedpush.android.connector.UnifiedPush
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage

/**
 * The UnifiedPush connector's service: what the distributor tells this app.
 * It runs in the app's process whether or not the activity is up -- the
 * distributor starts the process for a push -- so nothing here needs the
 * page or the Tauri app; the page is told when it is there (`MainActivity.page`).
 *
 * The registration is the page's to make (the bridge's pushRegister, once it
 * has the deployment's VAPID key over XMPP); what comes back here is kept in
 * the `push` preferences so the page can read it at any later start
 * (pushStatus) and PushCrypto's key file says whose a push is.
 *
 * The companion is also where the two ways of push meet: which one pushes
 * come (PushRoute), Firebase's token, and [deliver], where an
 * FCM push ends as a UnifiedPush one does.
 */
class PushServiceImpl : PushService() {
  override fun onNewEndpoint(endpoint: PushEndpoint, instance: String) {
    val keys = endpoint.pubKeySet
    if (keys == null) {
      // Said to the page, which otherwise waits out its 30 s and reads as
      // "no endpoint" (push-errors.ts).
      PushLog.warn("endpoint without a key set; the connector was not given the VAPID key")
      MainActivity.page?.pushEndpoint(JSONObject().put("endpoint", "").put("error", "the distributor's endpoint came without keys"))
      return
    }
    val was = prefs(this).getString("endpoint", "") ?: ""
    prefs(this).edit()
      .putString("endpoint", endpoint.url)
      .putString("p256dh", keys.pubKey)
      .putString("auth", keys.auth)
      // When it came: a page that missed the call (no activity just then)
      // takes one newer than its register from pushStatus (state/push.ts).
      .putLong("endpoint_at", System.currentTimeMillis())
      .commit()
    forgetDistributors()
    MainActivity.page?.pushEndpoint(status(this))
    // The distributor moved the endpoint (a new server, the distributor
    // reinstalled): the registrations made with the old one push into nothing.
    if (was.isNotEmpty() && was != endpoint.url) moved(this)
  }

  override fun onMessage(message: PushMessage, instance: String) {
    PushLog.say("unifiedpush: received, decrypted ${message.decrypted}")
    heard(this)
    if (!message.decrypted) {
      PushLog.warn("a push the connector could not decrypt")
      undecryptable(this)
      return
    }
    deliver(this, message.content)
  }

  override fun onRegistrationFailed(reason: FailedReason, instance: String) {
    PushLog.warn("registration failed: $reason")
    forgetDistributors()
    registeredHere = null
    MainActivity.page?.pushEndpoint(JSONObject().put("endpoint", "").put("error", reason.toString()))
  }

  /**
   * The distributor cannot serve for now (connector 3.x, TEMP_UNAVAILABLE):
   * said to the page as a failure it may Retry, not left to its timeout.
   */
  override fun onTempUnavailable(instance: String) {
    PushLog.warn("the distributor is temporarily unavailable")
    MainActivity.page?.pushEndpoint(JSONObject().put("endpoint", "").put("error", "TEMP_UNAVAILABLE"))
  }

  override fun onUnregistered(instance: String) {
    prefs(this).edit().clear().apply()
    forgetDistributors()
    registeredHere = null
    MainActivity.page?.pushEndpoint(JSONObject().put("endpoint", ""))
  }

  companion object {
    const val TAG = "anotherim-push"

    fun prefs(context: Context) = context.getSharedPreferences("push", Context.MODE_PRIVATE)

    /**
     * A push's body, apushd's `{"v":2,"kind","t","enc"}` with the RFC 8291
     * layer off: the UnifiedPush connector's, or an FCM data message in that
     * shape (FcmService, PushRoute.fcmBody; [fcm] true, which only the
     * service it came through says). Both ways end the same.
     */
    fun deliver(context: Context, content: ByteArray, fcm: Boolean = false, sentAt: Long = 0) {
      // The phone locked for an hour and no timer ran (Doze): the messages
      // close before the push wakes anything that reads. The CPU is held for
      // it. In front the phone is the person's.
      if (!MainActivity.inFront && DeviceLock.look(context)) {
        KeepaliveReceiver.wake(context)
        DeviceLock.after { take(context, content, fcm, sentAt) }
      } else take(context, content, fcm, sentAt)
    }

    private fun take(context: Context, content: ByteArray, fcm: Boolean, sentAt: Long) {
      // The live session announces its own messages while the page is in
      // front, as the desktop connector defers to a focused window. A call's
      // end is not one of them: the push-only ring in Telecom (a watch's, a
      // car's) has to stop whatever is in front, so it is opened first.
      if (MainActivity.inFront && !PushRoute.isCallEnd(content)) {
        PushLog.say("push: the app is in front, its live session tells of it")
        // A push says the server holds something for a session it thinks
        // gone: one that looks connected but froze or died is told to look.
        nudge(context)
        return
      }
      NoticeWords.install(context)
      val out = JSONObject(PushCrypto.open(PushCrypto.keysPath(context), content, fcm))
      // Who and how many, never what was said (PushNotices, push_notice.rs).
      val push = if (out.has("error")) null else PushNotices.fromOpen(out) { AccountNames.of(context, it) }
      // The chat was read or written on another device (mod_apush's read
      // push, docs/push.md "Read elsewhere"): its notice goes, as
      // Conversations and Monal withdraw theirs, and nothing wakes for it:
      // no sound, no notice, no run. One the body calls a read push but
      // whose summary did not open or names no chat is dropped the same.
      // A read the server stamped before the chat's newest message push
      // (PushStamps: the read push, normal priority, overtaken by the next
      // message's, high) leaves that message's notice and kept summary be.
      if (push != null && push.read) {
        if (!PushStamps.read(context, push.key, push.t)) {
          PushLog.say("push: read elsewhere before the newest message pushed, the notice kept (${PushLog.chat(push.acc, push.jid)})")
          return
        }
        PushLog.say("push: read elsewhere, the notice withdrawn (${PushLog.chat(push.acc, push.jid)})")
        ShellNotifications.readElsewhere(context, push.acc, push.jid, push.t, push.ids)
        return
      }
      if (PushRoute.isRead(content)) {
        PushLog.say("push: a read push naming no chat, dropped")
        return
      }
      // A call over elsewhere (mod_apush's callend push): answered or
      // declined on another device, or given up by the caller. The ring for
      // it stops, here and now; nothing is shown and nothing wakes for it.
      if (push != null && push.callEnd) {
        PushLog.say("push: a call over elsewhere, the ring stopped (${PushLog.chat(push.acc, push.jid)})")
        val shell = CallsShell.get(context)
        val sid = push.ids.firstOrNull() ?: ""
        shell.onMain { shell.coordinator.pushEnded(push.acc, push.jid, sid, push.retracted) }
        return
      }
      if (PushRoute.isCallEnd(content)) {
        PushLog.say("push: a call's end naming no call, dropped")
        return
      }
      // A wake that is not for the encrypted rooms (the keepalive's, by its
      // summary): nothing to show, and no run.
      if (PushRoute.isWake(content) && push?.sealed != true) {
        PushLog.say("push: a wake with nothing to read, the running backend looks")
        wake(context)
        return
      }
      // The app's own backend is in this process, out of sight: the push
      // says its session is gone or held (a frozen process, Doze), so it is
      // woken to take what waits (PushWakeWorker), the messages locked or
      // not; the notice below goes up meanwhile, as before.
      if (PushWake.wanted(MainActivity.inFront, HeadlessBackend.appUp())) PushWakeWorker.enqueue(context)
      // "Stay connected"'s held session (ConnectedService): a dead socket is
      // replaced now, not at the next keepalive alarm (NL2).
      val holding = ConnectedService.holding
      if (holding) nudge(context)
      if (push == null) {
        PushLog.warn("push: not opened: " + out.optString("error"))
        return
      }
      val acc = push.acc
      val jid = push.jid
      val who = PushLog.chat(acc, jid)
      // The newest message pushed for the chat, by the server's clock: a
      // read push older than it withdraws nothing (PushStamps).
      // A replayed push (CallPushes): a call's whose time is past its ring or
      // that rang here already, a message's a day old, acts on nothing.
      val now = System.currentTimeMillis()
      if (push.call) {
        val sid = push.ids.firstOrNull() ?: ""
        if (!CallPushes.fresh(push.t, now, CallsShell.get(context).coordinator.ringMaxMs)) {
          PushLog.say("push: a call's push stamped ${(now - push.t) / 1000} s ago, not rung ($who)")
          return
        }
        if (!CallPushes.first(context, sid, now)) {
          PushLog.say("push: a call's push that rang here before, not rung again ($who)")
          return
        }
      } else if (CallPushes.stale(push.t, now)) {
        PushLog.say("push: a message's push stamped ${(now - push.t) / 3_600_000} h ago, not shown ($who)")
        return
      }
      if (push.sealed) return sealedWake(context, push, holding, now)
      if (!push.call) PushStamps.note(context, push.key, push.t)
      if (push.call) {
        // A call: the native surface rings now, from the summary's caller,
        // and reconciles with the propose once the backend has it
        // (CallCoordinator.pushRinging, docs/android-calls.md). With no
        // caller in the summary there is nothing to ring for by name, and the
        // plain notice says a call is coming.
        if (jid.isNotEmpty()) {
          PushLog.say("push: a call, rung ($who)")
          val shell = CallsShell.get(context)
          // No backend in this process to take the propose: a headless run brings it, so Decline
          // reaches the caller and Answer works from the notice. Asked for
          // once the ring is up, which is what the run checks for.
          val run = PushConnect.callRun(jid, MainActivity.page != null, HeadlessBackend.appUp(), holding)
          shell.onMain {
            val ringing = shell.coordinator.pushRinging(acc, jid, push.ids.firstOrNull() ?: "", backendUp = !run)
            if (run && ringing) {
              PushConnectWorker.enqueue(context)
              PushLog.say("push: no backend up, a headless run takes the call ($who)")
            }
          }
          return
        }
      }
      // A push that names no chat (stock mod_cloud_notify, apushd's public
      // path, a summary that did not open; a call's naming no caller):
      // nothing proves there is a message to tell of, or that its chat is
      // not muted, so nothing goes up now. The run's `notify <Notify>` is
      // the alert, with libtacky's mutes and read state applied; only a run
      // that fails, runs out or has not started within LATE_MS shows the
      // senderless notice, quietly (PushConnectWorker.fallback). With the
      // app's backend up, or the one "Stay connected" holds, it was told to
      // look above, no run is queued, and the quiet notice goes up at once.
      if (jid.isEmpty()) {
        if (PushConnect.canTry(MainActivity.page != null, HeadlessBackend.appUp() || holding)) {
          PushConnect.remember(context, push, true, System.currentTimeMillis(), shown = false, sentAt = sentAt)
          PushConnectWorker.enqueue(context)
          PushConnectWorker.watch(context)
          PushLog.say("push: names no chat, a headless run tells of what came ($who)")
        } else {
          // No run of ours to wait for, and nothing here says that backend
          // will tell (frozen with its wake put off, its messages locked
          // with the phone): the quiet notice now, which a connect or a
          // chat's own notice takes down.
          PushConnectWorker.fallback(
            context,
            listOf(PushConnect.Pending(push.key, acc, "", push.title, push.body, push.count, true, System.currentTimeMillis(), push.silent, push.ids)),
          )
          PushLog.say("push: names no chat, the running backend looks and the quiet notice says so ($who)")
        }
        return
      }
      // A chat the page said is muted (PushMutes): nothing for one muted
      // outright, mention or not; where mentions get through, a push the
      // summary flags as a mention alerts and any other is shown silent.
      val decision = PushMutes.decide(context, acc, jid, push.call, push.mention)
      if (decision == PushMutes.Decision.DROP) {
        PushLog.say("push: a muted chat, dropped ($who)")
        return
      }
      // A repeat inside the window (PushNotices.alerts) updates the notice
      // without a second sound: one message pushed three times alerts once.
      // A message the live session (or an earlier push) told of already is
      // not posted again (PushNotices.told, ShellNotifications.showSealed).
      // Posted now whatever comes next: a connect-on-push run may wait minutes or hours for the
      // system once the expedited quota is spent, and a messenger rings
      // when the message comes.
      // A contact request: gathered with the account's others in one notice
      // (ShellNotifications.showRequest), and no run: there is no message to fetch.
      if (push.subscribe) {
        if (ShellNotifications.showRequest(context, acc, push.chat, push.title, push.body, silent = decision == PushMutes.Decision.SILENT)) {
          PushLog.say("push: a contact request, gathered with the account's others ($who)")
        }
        return
      }
      val repeat = !PushNotices.told(push.key, push.ids) && !PushNotices.alerts(push.key, System.currentTimeMillis())
      val shown = ShellNotifications.showSealed(
        context, push.key, push.title, push.body, acc, push.chat, if (push.call) 0 else push.count,
        silent = decision == PushMutes.Decision.SILENT || repeat,
        // Sent quietly: in the shade, on the quiet channel (PushNotices.QUIET_CHANNEL).
        quietChannel = push.silent,
        ids = push.ids,
        t = push.t,
        hushed = decision == PushMutes.Decision.SILENT,
      )
      if (shown) PushLog.say("push: sealed notice posted (${if (repeat || decision == PushMutes.Decision.SILENT) "quiet" else "alert"}, $who)")
      // No activity and no backend in this process: connect and fetch, and
      // post the real notices (PushConnectWorker), which replace the
      // summary quietly (PushNotices.toldByPush, PushConnect.quietOver).
      // The summary is kept for the run, marked shown: it is what the run
      // waits for, and never shown a second time. A call's push without a
      // caller is a summary, as before.
      // A contact request is all there is: no message to fetch. Beside "Stay
      // connected"'s held session no run either: the nudge has it look, and
      // it tells of the same message by its id, so no second notice.
      if (!push.call && !push.subscribe && PushConnect.canTry(MainActivity.page != null, HeadlessBackend.appUp() || holding)) {
        PushConnect.remember(context, push, decision == PushMutes.Decision.SILENT, System.currentTimeMillis(), shown = true)
        PushConnectWorker.enqueue(context)
        PushLog.say("push: no app up, a headless run connects for it ($who)")
      }
    }

    /**
     * The server's wake for the account's encrypted rooms on mentions only
     * (https://ns.another.im/push/sealed/0): it cannot read whether a message
     * names us, so a run does, and its `notify <Notify>` is the alert. Nothing
     * goes up for the push itself, but for one whose sender said that somebody
     * is mentioned, "Somebody was mentioned in Team", once it is plain that
     * nothing here can read it (MentionNotices). A backend that is up was told
     * to look already.
     */
    private fun sealedWake(context: Context, push: PushNotices.Push, holding: Boolean, now: Long) {
      val who = PushLog.chat(push.acc, push.jid)
      // Muted outright since the server was told, or told of by its id already.
      if (push.any && (PushMutes.decide(context, push.acc, push.jid, false, mention = true) == PushMutes.Decision.DROP || PushNotices.told(push.key, push.ids))) {
        PushLog.say("push: a sealed wake for a muted room or a message told of, dropped ($who)")
        return
      }
      if (PushConnect.canTry(MainActivity.page != null, HeadlessBackend.appUp() || holding)) {
        // One that did not open may be anybody's.
        if (push.acc.isEmpty() && !PushConnect.unopenedDue(context, now)) {
          PushLog.say("push: a wake that did not open, less than a minute after the last, dropped")
          return
        }
        PushConnect.remember(context, push, true, now)
        PushConnectWorker.enqueue(context)
        if (push.any) PushConnectWorker.watch(context)
        PushLog.say("push: a sealed wake, a headless run reads the encrypted rooms ($who)")
        return
      }
      PushLog.say("push: a sealed wake, the running backend looks ($who)")
      if (push.any) MentionNotices.whereClosed(context, push.key, push.title, push.acc, push.chat, push.ids, push.t)
    }

    /** The connector's distributors, listed once (PushRegistration says why). */
    @Volatile
    private var cache: PushRegistration.Cache? = null

    private fun distributors(context: Context): PushRegistration.Distributors {
      val c = cache ?: synchronized(this) {
        cache ?: PushRegistration.Cache {
          val app = context.applicationContext
          val installed = UnifiedPush.getDistributors(app).filterNot(PushRegistration::embedded)
          val saved = UnifiedPush.getSavedDistributor(app)
          // The reader's pick, forgotten once its app is gone (uninstalled
          // while no receiver heard it): asked again, never another taken.
          val picked = choicePrefs(app).getString("distributor", null)
          val chosen = PushRegistration.chosenStill(picked, installed)
          if (picked != null && chosen == null) choicePrefs(app).edit().remove("distributor").putBoolean("google", false).apply()
          val labels = installed.associateWith { label(app, it) }
          val d = PushRegistration.Distributors(installed, saved, "", chosen, labels)
          val use = (PushRegistration.pick(d, false, null) as? PushRegistration.Pick.Use)?.pkg ?: saved
          d.copy(label = labels[use] ?: label(app, use))
        }.also { cache = it }
      }
      return c.get()
    }

    /** What [PushRegistration.pick] makes of the distributors now, with Play services and the reader's word on Google push. */
    private fun pick(context: Context, d: PushRegistration.Distributors = distributors(context)): PushRegistration.Pick =
      PushRegistration.pick(d, playServices(context), google(context))

    /** Whether pushes come through Google push now: the pick, and push on. */
    fun viaGoogle(context: Context): Boolean = !isOff(context) && pick(context) == PushRegistration.Pick.Google

    /** Whether Google push can be used here (Fcm.available); the tests say. */
    @Volatile
    var playServices: (Context) -> Boolean = { Fcm.available(it) }

    /** A package's name as the launcher shows it (ntfy, Sunup), '' when it cannot be read. */
    private fun label(context: Context, pkg: String?): String {
      if (pkg.isNullOrEmpty()) return ""
      return try {
        val pm = context.packageManager
        pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString()
      } catch (e: Exception) {
        ""
      }
    }

    /** Something may have changed the distributors (the activity is back): list them again when next asked. */
    fun forgetDistributors() {
      cache?.forget()
    }

    /**
     * An account registered (the bridge's pushRegistered): once none is left
     * registered the other way, that way is dropped -- never before, so an
     * account whose server cannot take the new one keeps its pushes.
     */
    fun settle(context: Context) {
      if (isOff(context)) return
      val ways = PushTargets.all(context).map(PushTargets::wayOf)
      when (pick(context)) {
        PushRegistration.Pick.Google -> if ("unifiedpush" !in ways && distributors(context).saved != null) {
          PushLog.say("push: every account goes through Google push, the distributor let go")
          UnifiedPush.unregister(context)
          prefs(context).edit().clear().commit()
          registeredHere = null
          forgetDistributors()
        }
        is PushRegistration.Pick.Use -> if ("fcm" !in ways && !fcmPrefs(context).getString("token", "").isNullOrEmpty()) {
          PushLog.say("push: every account goes through the push app, Google push let go")
          Fcm.stop(context)
          fcmPrefs(context).edit().clear().commit()
        }
        else -> {}
      }
    }

    /** The key this process registered with the distributor, if any. */
    @Volatile
    private var registeredHere: String? = null

    /** What the page asks about the registration (the bridge's pushStatus). */
    fun status(context: Context): JSONObject {
      val p = prefs(context)
      val d = distributors(context)
      val play = playServices(context)
      val pick = PushRegistration.pick(d, play, google(context))
      val way = PushRoute.choose(pick)
      val use = (pick as? PushRegistration.Pick.Use)?.pkg
      // Every distributor installed, for the reader's pick (state/delivery.ts AndroidDistributors).
      val list = JSONArray()
      for (pkg in d.installed) {
        list.put(JSONObject().put("id", pkg).put("label", d.labels[pkg].orEmpty().ifEmpty { pkg }))
      }
      return JSONObject()
        .put("available", way != PushRoute.Way.NONE)
        // The reader turned push off here ([isOff]).
        .put("off", isOff(context))
        // `unifiedpush` or `fcm` (PushRoute): which of the two the page registers.
        .put("via", way.word)
        // Whether Google push can be picked here, and is the way (state/delivery.ts GooglePush).
        .put("google_offered", play)
        .put("google", way == PushRoute.Way.FCM)
        // Google push taken by itself, and why ([KEY_FALLBACK]).
        .put("fallback", if (way == PushRoute.Way.FCM) choicePrefs(context).getString(KEY_FALLBACK, "") ?: "" else "")
        // The distributor pushes come through, '' while none is settled on.
        .put("distributor", use ?: "")
        // Its name, for the words of a failed registration (push-errors.ts); none for Google push.
        .put("distributor_label", if (use != null) d.labels[use].orEmpty() else if (way == PushRoute.Way.FCM) "" else d.label)
        .put("distributors", list)
        // A chat app's distributor still registered from before 0.11 and no way of push now: the page
        // withdraws it once staying connected is answered (state/delivery.ts).
        .put("left", pick == PushRegistration.Pick.None && d.saved != null && PushRegistration.embedded(d.saved))
        // The reader is to pick one.
        .put("choose", pick == PushRegistration.Pick.Ask)
        .put("endpoint", p.getString("endpoint", "") ?: "")
        .put("endpoint_at", p.getLong("endpoint_at", 0L))
        .put("p256dh", p.getString("p256dh", "") ?: "")
        .put("auth", p.getString("auth", "") ?: "")
        .put("token", if (way == PushRoute.Way.FCM) fcmPrefs(context).getString("token", "") ?: "" else "")
        .put("envelope_key", PushCrypto.envelopeKey(PushCrypto.keysPath(context)))
        // When a push last came, any way, any kind (H9: Settings' "Last push received"); 0 never.
        .put("last_push", choicePrefs(context).getLong(KEY_HEARD, 0L))
        // A push did not decrypt: every account is to register again (M15).
        .put("reregister", choicePrefs(context).getBoolean(KEY_REREGISTER, false))
    }

    /**
     * Register the way PushRoute picks. With a distributor: with it, for
     * this VAPID key, the one PushRegistration.pick settles on, saved with
     * the connector first where it is another (which withdraws the
     * registration from the old one); where the reader is to pick, nothing
     * is registered and the page is told so ([CHOOSE]); the endpoint arrives at the service. Not again for a key this process
     * registered already (PushRegistration.needed): the caller then answers
     * with the endpoint kept. With FCM: Firebase's token, which arrives at
     * [fcmToken]; the VAPID key is not needed. Off the main thread: the
     * connector asks the package manager and its database.
     */
    fun register(context: Context, vapid: String): String? {
      // The page registers: a re-registration owed (M15) is under way.
      choicePrefs(context).edit().remove(KEY_REREGISTER).apply()
      if (isOff(context)) return OFF
      // The push app in use went while no receiver heard it (the app stopped): as distributorGone.
      val using = choicePrefs(context).getString("using", null)
      if (using != null && using !in distributors(context).installed) distributorGone(context, using, tell = false)
      val d = distributors(context)
      val use = when (val pick = pick(context, d)) {
        PushRegistration.Pick.None -> return "no UnifiedPush distributor is installed"
        PushRegistration.Pick.Google -> {
          Fcm.fetch(context)
          return null
        }
        PushRegistration.Pick.Ask -> return CHOOSE
        is PushRegistration.Pick.Use -> pick.pkg
      }
      val endpoint = prefs(context).getString("endpoint", "") ?: ""
      val now = System.currentTimeMillis()
      if (!PushRegistration.needed(registeredHere, vapid, endpoint, d, use, registeredAt, now)) return null
      if (d.saved != use) UnifiedPush.saveDistributor(context, use)
      // The one registered with, for its removal later (distributorGone).
      choicePrefs(context).edit().putString("using", use).apply()
      // The connector refuses a VAPID key that is not a P-256 point, and
      // fails when the Keystore will not keep its Web Push keys: said to the
      // page as any other refusal, which otherwise never heard an answer.
      try {
        UnifiedPush.register(context, vapid = vapid)
      } catch (e: UnifiedPush.VapidNotValidException) {
        return "the server's VAPID key is not valid"
      } catch (e: Exception) {
        return "the distributor could not be asked: " + (e.message ?: e.javaClass.simpleName)
      }
      registeredHere = vapid
      registeredAt = now
      forgetDistributors()
      return null
    }

    /** When this process last registered with the distributor ([PushRegistration.RENEW_MS]). */
    @Volatile
    private var registeredAt = 0L

    /** Why Google push was taken by itself, in [choicePrefs] (status `fallback`): `gone`, the push app in use was uninstalled; `moved`, from a chat app's distributor (PushMigration). */
    const val KEY_FALLBACK = "fallback"

    /** What [register] says while the reader has push off ([isOff]): nothing is registered. */
    const val OFF = "push is turned off on this device"

    /** The reader's off, in [choicePrefs]. */
    const val KEY_OFF = "off"

    /**
     * Whether the reader turned push off on this device (Settings' Push
     * switch, the bridge's pushSetOff; state/push.ts keeps it too). Kept
     * until turned on: while off nothing registers ([register]), a new
     * token or endpoint is not declared ([moved], [fcmToken]) and the retry
     * chain stops (PushTargetsRetryWorker).
     */
    fun isOff(context: Context): Boolean = choicePrefs(context).getBoolean(KEY_OFF, false)

    /**
     * Push off or on again. Off forgets the registrations kept for a new
     * node (PushTargets), so nothing declares them again; the page
     * withdraws them from the servers and unregisters ([unregister]).
     */
    fun setOff(context: Context, off: Boolean) {
      choicePrefs(context).edit().putBoolean(KEY_OFF, off).commit()
      if (off) PushTargets.clear(context)
      registeredHere = null
      forgetDistributors()
    }

    /** What [register] says where the reader is to pick the distributor (push-errors.ts `choose`). */
    const val CHOOSE = "choose a UnifiedPush distributor: several are installed"

    /**
     * The reader picked [pkg] (the bridge's pushThrough): kept, the next
     * register goes to it, the old one's registration withdrawn by
     * the connector as it saves the new one. Not installed: nothing kept.
     */
    fun chooseDistributor(context: Context, pkg: String) {
      forgetDistributors()
      if (pkg !in distributors(context).installed) return
      val p = choicePrefs(context)
      p.edit().apply {
        putString("distributor", pkg).remove(KEY_FALLBACK)
        // A push app picked over Google push turns Google push down: it is only offered from here on.
        if (p.getBoolean("google", false)) putBoolean("google", false)
      }.commit()
      registeredHere = null
      forgetDistributors()
    }

    /**
     * A package went (DistributorGone, PACKAGE_FULLY_REMOVED): where it was
     * the distributor in use or the reader's pick, the pick is forgotten
     * and every account registers again -- with the next one PushRegistration.pick
     * settles on, or the reader asked -- the page now, else at its next start.
     * No push app settled on and Play services there: Google push by itself
     * (forge #267), said in Settings (status `fallback`), unless the reader
     * turned it down or the gone one was their own pick: then it is offered.
     * [tell] false where the page is registering already ([register]).
     */
    fun distributorGone(context: Context, pkg: String, tell: Boolean = true) {
      val app = context.applicationContext ?: context
      val p = choicePrefs(app)
      val picked = pkg == p.getString("distributor", null)
      val was = picked || pkg == p.getString("using", null)
      forgetDistributors()
      if (!was) return
      PushLog.say("push: the distributor $pkg was uninstalled, registering again")
      p.edit().apply {
        // The reader's own pick: Google push is not taken in its place unasked, only offered.
        if (picked) remove("distributor").putBoolean("google", false)
        if (pkg == p.getString("using", null)) remove("using")
      }.commit()
      registeredHere = null
      if (!isOff(app) && pick(app) == PushRegistration.Pick.Google) {
        PushLog.say("push: the push app went, through Google push now")
        p.edit().putString(KEY_FALLBACK, "gone").commit()
      }
      if (tell) MainActivity.page?.pushChanged()
    }

    fun unregister(context: Context) {
      PushTargets.clear(context)
      UnifiedPush.unregister(context)
      registeredHere = null
      forgetDistributors()
      Fcm.stop(context)
      fcmPrefs(context).edit().clear().apply()
    }

    /** The reader's choices of push, those of an apk before 0.11 brought over first (PushMigration). */
    fun choicePrefs(context: Context): android.content.SharedPreferences {
      PushMigration.run(context)
      return context.getSharedPreferences("push_route", Context.MODE_PRIVATE)
    }

    /**
     * The reader's word on Google push: true, their pick; false, turned
     * down, so it is never taken by itself, only offered; null, none yet.
     */
    fun google(context: Context): Boolean? {
      val p = choicePrefs(context)
      return if (p.contains("google")) p.getBoolean("google", false) else null
    }

    /** The reader picked Google push: the next register asks for its token. */
    fun chooseGoogle(context: Context) {
      choicePrefs(context).edit().putBoolean("google", true).remove(KEY_FALLBACK).remove("distributor").remove("using").commit()
      registeredHere = null
      forgetDistributors()
    }

    /** The FCM token, apart from the connector's `push` preferences, which its unregister clears. */
    fun fcmPrefs(context: Context) = context.getSharedPreferences("push_fcm", Context.MODE_PRIVATE)

    /**
     * Firebase's token, asked for (Fcm.fetch) or new (FcmService.onNewToken):
     * kept, and the page told. A token that replaces another means the old
     * registration pushes into nothing: declared again at once ([moved]).
     */
    fun fcmToken(context: Context, token: String) {
      if (isOff(context)) {
        PushLog.say("FCM: a token while push is off, not kept")
        return
      }
      val p = fcmPrefs(context)
      val was = p.getString("token", "") ?: ""
      p.edit().putString("token", token).commit()
      MainActivity.page?.pushEndpoint(status(context))
      if (was.isNotEmpty() && was != token) moved(context)
    }

    /** Where [moved] sends the backend's requests from; the tests run them in place. */
    @Volatile
    var background: (Runnable) -> Unit = { r -> Thread(r, "anotherim-push-targets").start() }

    /**
     * The FCM token or the UnifiedPush endpoint changed: every registration made with the old one is
     * declared again with the new node at once. The page does it when it
     * is up (`__anotherPushChanged`, as it always did for FCM); else the
     * app's backend, running without the page, is sent PushTargets' changes
     * itself; else a connect-on-push run starts the backend for them
     * (PushConnectWorker), and until one has run they stay wanted, for the
     * next run or the page's next start.
     */
    fun moved(context: Context) {
      val app = context.applicationContext ?: context
      if (isOff(app)) return
      MainActivity.page?.let {
        it.pushChanged()
        return
      }
      val changes = PushTargets.changes(PushTargets.all(app), status(app))
      if (changes.isEmpty()) return
      PushTargets.want(app, true)
      // The app's backend, or the headless one "Stay connected" holds
      // (ConnectedService): NativeCalls reaches either.
      if (HeadlessBackend.appUp() || ConnectedService.holding) {
        PushLog.say("push: a new token or endpoint, declared through the running backend (${changes.size})")
        background(Runnable {
          if (PushTargets.apply(app, PushTargets.changes(PushTargets.all(app), status(app)), request = NativeCalls::requestOrError)) PushTargets.want(app, false)
        })
        return
      }
      PushLog.say("push: a new token or endpoint with no app up: a headless run declares it (${changes.size})")
      PushConnectWorker.enqueue(app)
    }

    /**
     * A push with nothing to show (FCM's `wake`, apushd's keepalive for a
     * session the server holds): the app's backend out of sight is woken
     * (PushWakeWorker), one in front nudged ([nudge]); never dropped, so a
     * frozen or silently dead stream is replaced.
     */
    fun wake(context: Context) {
      if (PushWake.wanted(MainActivity.inFront, HeadlessBackend.appUp())) PushWakeWorker.enqueue(context) else nudge(context)
    }

    /**
     * The running backend (the app's, or "Stay connected"'s held one) told
     * `conn network_changed` -- a stream that died unseen is replaced, a
     * live one answers a ping -- at most once a minute (PushWake.nudgeDue).
     * The held one has no activity to keep the phone awake for its answer or
     * its redial: a short wake lock does, as the keepalive's.
     */
    fun nudge(context: Context) {
      // The library may be missing (a plain JVM test): no backend to nudge then.
      if (!ConnectedService.holding && !runCatching { HeadlessBackend.appUp() }.getOrDefault(false)) return
      if (!PushWake.nudgeDue(System.currentTimeMillis())) return
      PushLog.say("push: the running backend told to look at its session")
      if (ConnectedService.holding) KeepaliveReceiver.wake(context)
      background(Runnable {
        val reply = NativeCalls.requestOrError("conn", "network_changed", "{}")
        if (reply.contains("\"error\"")) PushLog.warn("conn network_changed: $reply")
      })
    }

    /** [status]'s `last_push`, in [choicePrefs]. */
    const val KEY_HEARD = "heard_at"

    /** [status]'s `reregister`, in [choicePrefs]; [register] clears it. */
    const val KEY_REREGISTER = "reregister"

    /** How often a push that does not decrypt may say so and register again: once an hour. */
    const val UNDECRYPTABLE_EVERY_MS = 3_600_000L

    /** A push came, by either way and of any kind (H9). */
    fun heard(context: Context) {
      runCatching { choicePrefs(context).edit().putLong(KEY_HEARD, System.currentTimeMillis()).apply() }
    }

    /**
     * FCM dropped what it held for this phone (FcmService.onDeletedMessages:
     * over 100 pending, or past their time): nothing tells what, so the app
     * catches up -- a run where none is up, the running backend woken
     * otherwise (H7).
     */
    fun missed(context: Context) {
      val app = context.applicationContext ?: context
      if (PushConnect.canTry(MainActivity.page != null, HeadlessBackend.appUp() || ConnectedService.holding)) {
        PushLog.say("push: messages were dropped on the way, a run catches up")
        PushConnect.wantCatchUp(app, true)
        PushConnectWorker.enqueue(app)
      } else {
        wake(app)
      }
    }

    /**
     * A push the connector could not decrypt (M15): the keys the server
     * pushes with are not this registration's. Something came, so a quiet
     * "New message", the app catches up ([missed]), and every account
     * registers again -- now where the page is up, else at its next start
     * ([status]'s `reregister`). The notice and the registration once an
     * hour at most; the catch-up for every such push.
     */
    fun undecryptable(context: Context) {
      try {
        tellUndecryptable(context)
      } catch (e: Exception) {
        // Never in the way of the next push (no preferences in a plain JVM test either).
        PushLog.warn("push: a push that did not decrypt, not told: $e")
      }
    }

    private fun tellUndecryptable(context: Context) {
      val app = context.applicationContext ?: context
      val now = System.currentTimeMillis()
      val p = choicePrefs(app)
      val last = p.getLong("undecryptable_at", 0L)
      // Each one may be a message: the catch-up every time, the rest once an hour.
      missed(app)
      if (last != 0L && now >= last && now - last < UNDECRYPTABLE_EVERY_MS) return
      p.edit().putLong("undecryptable_at", now).putBoolean(KEY_REREGISTER, true).commit()
      registeredHere = null
      NoticeWords.install(app)
      ShellNotifications.showSealed(app, "\u001f", "another.im", NoticeWords.current.newMessage(), "", "", 1, silent = true, quietChannel = true)
      MainActivity.page?.pushChanged()
    }

    fun fcmFailed(error: String) {
      PushLog.warn("FCM: $error")
      MainActivity.page?.pushEndpoint(JSONObject().put("endpoint", "").put("error", error))
    }
  }
}
