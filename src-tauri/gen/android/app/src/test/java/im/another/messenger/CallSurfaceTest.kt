package im.another.messenger

import android.Manifest
import android.app.Notification
import android.app.NotificationManager
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Looper
import android.widget.TextView
import androidx.core.app.NotificationCompat
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/*
 * The native call surface on the framework (docs/android-calls.md): the
 * ringing, ongoing and missed notifications (CallNotifier), the foreground
 * service (CallService), the buttons' receiver, the lock-screen activity,
 * the backend's events through NativeCalls into the one CallsShell, and the
 * requests the coordinator sends back.
 */
@RunWith(RobolectricTestRunner::class)
class CallSurfaceTest {
  private val app get() = Robo.app
  private val shell get() = CallsShell.get(app)
  private val key = CallCoordinator.ringKey("ann@x", "bob@x")

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
  }

  private fun idle() = shadowOf(Looper.getMainLooper()).idle()

  /** The backend's event as Rust hands it over, run on the main looper. */
  private fun event(name: String, json: String) {
    NativeCalls.onCallEvent(name, json)
    idle()
  }

  /** The requests' thread is the shell's own: wait for `n` of them. */
  /** The shell's requests but the two settings it reads at each incoming call ([OFFER_READ], a mute left by the last run). */
  private fun requests(n: Int): List<String> {
    val until = System.currentTimeMillis() + 5000
    fun asked() = NativeFake.requests.toList().filter { it != OFFER_READ && it != MUTE_READ }
    while (asked().size < n && System.currentTimeMillis() < until) Thread.sleep(5)
    return asked()
  }

  private val OFFER_READ = """setting get {"key":"offer_timeout"}"""
  private val MUTE_READ = """setting get {"key":"${CallsShell.MUTED_FROM}"}"""

  @Test fun anIncomingCallReadsTheOfferTimeoutForItsRingsCap() {
    CallsShell.get(app)
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x"}""")
    val until = System.currentTimeMillis() + 5000
    while (OFFER_READ !in NativeFake.requests.toList() && System.currentTimeMillis() < until) Thread.sleep(5)
    assertTrue(OFFER_READ in NativeFake.requests.toList())
  }

  private fun ringing(): Notification? = Robo.notices()[CallNotifier.id(key)]

  @Test fun theShellIsOnePerProcessAndEventsBeforeItGoNowhere() {
    assertNull(CallsShell.current())
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x"}""")
    assertTrue(Robo.notices().isEmpty())
    val s = CallsShell.get(app)
    assertSame(s, CallsShell.get(app))
    assertSame(s, CallsShell.current())
    assertSame(app, s.app)
    // An event Kotlin does not understand is dropped.
    event("Incoming", "not json")
    assertFalse(s.coordinator.hasCalls())
  }

  @Test fun anIncomingCallRingsWithAnswerDeclineAndTheLockScreen() {
    shell
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x","video":true}""")
    val n = ringing()!!
    assertEquals(CallNotifier.CHANNEL_RINGING, n.channelId)
    assertEquals(NotificationCompat.CATEGORY_CALL, n.category)
    assertTrue(n.flags and Notification.FLAG_INSISTENT != 0)
    assertTrue(n.flags and Notification.FLAG_ONGOING_EVENT != 0)
    assertEquals("bob@x", n.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
    assertEquals(app.getString(R.string.call_incoming_video), n.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    // The full-screen intent is the lock-screen activity for this call.
    val screen = shadowOf(n.fullScreenIntent).savedIntent
    assertEquals(IncomingCallActivity::class.java.name, screen.component!!.className)
    assertEquals(key, screen.getStringExtra(CallNotifier.EXTRA_KEY))
    // The channel rings the system's ringtone and vibrates.
    val ch = Robo.nm.getNotificationChannel(CallNotifier.CHANNEL_RINGING)
    assertEquals(NotificationManager.IMPORTANCE_HIGH, ch.importance)
    assertNotNull(ch.sound)
    assertTrue(ch.shouldVibrate())
    assertEquals(Notification.VISIBILITY_PUBLIC, ch.lockscreenVisibility)
    assertEquals(app.getString(R.string.channel_calls), ch.name.toString())
    // Answer opens the activity with the shell's token; Decline is a broadcast.
    val answer = CallNotifier.answerIntent(app, CallCoordinator.Ringing(key, "ann@x", "bob@x", true, "s1"))
    assertEquals(CallNotifier.ACTION_ANSWER, answer.action)
    assertTrue(answer.getBooleanExtra(CallNotifier.EXTRA_VIDEO, false))
    assertTrue(ShellIntents.trusted(app, answer))
  }

  @Test fun anUnknownCallersNameIsSaidAndAVoiceCallSaysSo() {
    shell
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":""}""")
    val n = Robo.notices()[CallNotifier.id(CallCoordinator.ringKey("ann@x", ""))]!!
    assertEquals(app.getString(R.string.call_incoming), n.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    val people = NotificationCompat.getPeople(n)
    assertTrue(people.isNotEmpty())
  }

  @Test fun withNoticesOffACallRingsOnItsOwnScreenAndKeepsItsService() {
    shell
    Robo.denyNotifications()
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x"}""")
    assertTrue(Robo.notices().isEmpty())
    // No notification to ring with: the call screen itself, for this call.
    val screen = shadowOf(app).nextStartedActivity
    assertEquals(IncomingCallActivity::class.java.name, screen.component!!.className)
    assertEquals(key, screen.getStringExtra(CallNotifier.EXTRA_KEY))
    // And it rings by itself, and stops when it goes.
    val c = Robolectric.buildActivity(IncomingCallActivity::class.java, screen).setup()
    assertTrue(c.get().ringsItself)
    c.get().finish()
    assertFalse(c.get().ringsItself)
    c.destroy()
    // An outgoing call still starts the service (its notice unseen), so the
    // microphone keeps working in the background; a missed one shows nothing.
    event("Outgoing", """{"acc":"ann@x","sid":"s2","to":"cid@x"}""")
    assertEquals(CallService.ACTION_SHOW, shadowOf(app).nextStartedService.action)
    assertTrue(shell.audio.active)
    event("Ended", """{"acc":"ann@x","sid":"s1","outcome":"missed"}""")
    assertTrue(Robo.notices().isEmpty())
    event("Ended", """{"acc":"ann@x","sid":"s2","outcome":"hangup"}""")
    assertFalse(shell.audio.active)
  }

  @Test fun theOngoingNoticeHasMuteWhichTurnsTheMicrophonesGainDownAndBackUp() {
    shell
    val lib = Microphone("0.75")
    event("Outgoing", """{"acc":"ann@x","sid":"s1","to":"bob@x"}""")
    val call = CallService.ongoingFrom(shadowOf(app).nextStartedService)!!
    assertFalse(call.muted)
    val n = CallNotifier(app).ongoingNotification(call)
    val mute = n.actions.single { it.title.toString() == app.getString(R.string.call_mute) }
    val pressed = shadowOf(mute.actionIntent).savedIntent
    assertEquals(CallActionReceiver.ACTION_MUTE, pressed.action)
    CallActionReceiver().onReceive(app, pressed)
    lib.waitFor("0")
    // Kept while the mute stands, for the page's Unmute and for a next run (ui/src/state/call-devices.ts).
    Shell.waitFor("the gain before, kept") { lib.settings[CallsShell.MUTED_FROM] == "0.75" }
    // The notice says Unmute now, and Unmute gives the gain back.
    Shell.waitFor("the notice muted") { noticeMuted() }
    val muted = shell.coordinator.ongoing(key)!!
    val unmute = CallNotifier(app).ongoingNotification(muted).actions.single { it.title.toString() == app.getString(R.string.call_unmute) }
    CallActionReceiver().onReceive(app, shadowOf(unmute.actionIntent).savedIntent)
    lib.waitFor("0.75")
    assertEquals("", lib.settings[CallsShell.MUTED_FROM])
    assertFalse(shell.coordinator.muted)
  }

  /**
   * One state for every press: the gain, the call's own mute in libtacky
   * (which the gain does not lift, and the peer hears of) and the notice.
   * No page is open here.
   */
  @Test fun unmuteFromTheNoticeOrAHeadsetLiftsTheCallsOwnMuteToo() {
    shell
    val lib = Microphone("0.75")
    event("Outgoing", """{"acc":"ann@x","sid":"s1","to":"bob@x"}""")
    for (press in listOf<(Boolean) -> Unit>({ shell.coordinator.setMuted(it) }, { shell.coordinator.systemMuted(it) })) {
      // Muted in the app, which then went away: gain 0 and the call's own mute.
      shell.coordinator.pageMuted(true)
      lib.settings[CallsShell.MUTED_FROM] = "0.75"
      lib.gain = "0"
      lib.own["s1"] = true
      // A headset's mute goes on first: ours is on already.
      press(true)
      press(false)
      lib.waitFor("0.75")
      assertEquals(false, lib.own["s1"])
      // And muted here, for the app to unmute.
      press(true)
      Shell.waitFor("the call's own mute") { lib.own["s1"] == true }
      assertEquals("0", lib.gain)
      press(false)
      lib.waitFor("0.75")
      assertEquals(false, lib.own["s1"])
    }
    // While it connected, and up.
    event("Active", """{"acc":"ann@x","sid":"s1"}""")
    shell.coordinator.setMuted(true)
    Shell.waitFor("the call's own mute") { lib.own["s1"] == true }
    shell.coordinator.setMuted(false)
    lib.waitFor("0.75")
    assertEquals(false, lib.own["s1"])
  }

  @Test fun anUnmuteLibtackyRefusesLeavesTheCallSilentAndTheNoticeMuted() {
    shell
    val lib = Microphone("0.75")
    event("Outgoing", """{"acc":"ann@x","sid":"s1","to":"bob@x"}""")
    shell.coordinator.setMuted(true)
    Shell.waitFor("the call's own mute") { lib.own["s1"] == true }
    lib.refuses = true
    shell.coordinator.setMuted(false)
    Shell.waitFor("the notice muted again") { shadowOf(Looper.getMainLooper()).idle(); shell.coordinator.muted }
    assertEquals("0", lib.gain)
    lib.refuses = false
    shell.coordinator.setMuted(false)
    lib.waitFor("0.75")
    assertFalse(shell.coordinator.muted)
  }

  /** The system mutes the microphone itself with a headset's or a car's Mute: our unmute lifts that too. */
  @Test fun unmuteInTheAppOrTheNoticeLiftsTheSystemsMute() {
    shell
    Microphone("0.75")
    val am = app.getSystemService(android.media.AudioManager::class.java)
    event("Outgoing", """{"acc":"ann@x","sid":"s1","to":"bob@x"}""")
    for (unmute in listOf<() -> Unit>({ shell.coordinator.pageMuted(false) }, { shell.coordinator.setMuted(false) })) {
      am.isMicrophoneMute = true
      shell.coordinator.systemMuted(true)
      unmute()
      assertFalse(am.isMicrophoneMute)
      // Muted again at once; the system's word of the unmute comes after it and opens nothing.
      shell.coordinator.setMuted(true)
      shell.coordinator.systemMuted(false)
      assertTrue(shell.coordinator.muted)
      shell.coordinator.setMuted(false)
    }
    // Muted by another app, not by this call's headset: not ours to lift.
    am.isMicrophoneMute = true
    shell.coordinator.setMuted(true)
    shell.coordinator.setMuted(false)
    assertTrue(am.isMicrophoneMute)
  }

  /** Whether the notice says so; what was posted to the main thread has run. */
  private fun noticeMuted(): Boolean {
    shadowOf(Looper.getMainLooper()).idle()
    return shell.coordinator.ongoing(key)?.muted == true
  }

  /** Nothing stands before the mutes and the gain, and the notice follows them. */
  @Test fun aMuteWaitsForNoAnswerOfWhatIsReadOrWrittenBeside() {
    shell
    for ((sid, silent) in listOf("s1" to "setting set", "s2" to "audio get_volume")) {
      val lib = Microphone("0.75")
      event("Outgoing", """{"acc":"ann@x","sid":"$sid","to":"bob@x"}""")
      lib.silent = silent
      shell.coordinator.setMuted(true)
      Shell.waitFor("the call's own mute, $silent unanswered") { lib.own[sid] == true }
      if (silent == "setting set") {
        lib.waitFor("0")
        Shell.waitFor("the notice muted") { noticeMuted() }
      } else assertFalse(noticeMuted())
      lib.silent = ""
      lib.waitFor("0")
      Shell.waitFor("the gain before, kept") { lib.settings[CallsShell.MUTED_FROM] == "0.75" }
      assertTrue(noticeMuted())
      event("Ended", """{"acc":"ann@x","sid":"$sid","outcome":"hangup"}""")
      lib.waitFor("0.75")
    }
  }

  @Test fun theNoticeSaysMutedOnlyOnceTheCallIs() {
    shell
    val lib = Microphone("0.75")
    event("Outgoing", """{"acc":"ann@x","sid":"s1","to":"bob@x"}""")
    lib.silent = "calls set_mute"
    shell.coordinator.setMuted(true)
    Shell.waitFor("the request") { NativeFake.requests.any { it.startsWith("calls set_mute") } }
    assertFalse(noticeMuted())
    lib.silent = ""
    Shell.waitFor("the notice muted") { noticeMuted() }
    assertEquals("0", lib.gain)
  }

  /** The app died between the gain at 0 and the word of what it was: an unmute is heard all the same. */
  @Test fun anUnmuteWithNoGainKeptGoesToFull() {
    shell
    val lib = Microphone("0")
    event("Outgoing", """{"acc":"ann@x","sid":"s1","to":"bob@x"}""")
    shell.coordinator.pageMuted(true)
    shell.coordinator.setMuted(false)
    Shell.waitFor("full gain, now ${lib.gain}") { lib.gain.toDouble() == 1.0 }
    assertEquals(false, lib.own["s1"])
  }

  /** libtacky's microphone: the gain, each call's own mute and the settings, as its requests set them. */
  private class Microphone(@Volatile var gain: String, mutedFrom: String = "") {
    val settings = java.util.concurrent.ConcurrentHashMap(mapOf(CallsShell.MUTED_FROM to mutedFrom))
    val own = java.util.concurrent.ConcurrentHashMap<String, Boolean>()
    /** `calls set_mute` is refused. */
    @Volatile var refuses = false
    /** `module method` of a request taken and not answered while it is named here. */
    @Volatile var silent = ""

    init {
      NativeFake.reply = { m, n, args -> answer(m, n, args).also { while (silent == "$m $n") Thread.sleep(2) } }
    }

    private fun answer(m: String, n: String, args: String): String {
      val o = org.json.JSONObject(args)
      return when ("$m $n") {
        "audio get_volume" -> """{"ok":"$gain"}"""
        "audio set_volume" -> { gain = o.get("volume").toString(); """{"ok":null}""" }
        "calls set_mute" -> if (refuses) """{"error":"refused"}""" else { own[o.getString("sid")] = o.getInt("on") == 1; """{"ok":null}""" }
        "setting get" -> """{"ok":"${settings[o.getString("key")] ?: ""}"}"""
        "setting set" -> { settings[o.getString("key")] = o.getString("value"); """{"ok":null}""" }
        else -> """{"ok":null}"""
      }
    }

    fun waitFor(want: String) = Shell.waitFor("the gain $want, now $gain") { gain == want }
  }

  @Test fun aMuteOfThePagesEndsWithTheCallAtTheGainItWasMadeOver() {
    shell
    val lib = Microphone("0", mutedFrom = "0.4")
    event("Outgoing", """{"acc":"ann@x","sid":"s1","to":"bob@x"}""")
    shell.coordinator.pageMuted(true)
    event("Ended", """{"acc":"ann@x","sid":"s1","outcome":"hangup"}""")
    lib.waitFor("0.4")
    assertEquals("", lib.settings[CallsShell.MUTED_FROM])
  }

  @Test fun aMuteThePageAlreadyEndedIsLeftAtItsGain() {
    shell
    val lib = Microphone("0.4")
    event("Outgoing", """{"acc":"ann@x","sid":"s1","to":"bob@x"}""")
    shell.coordinator.pageMuted(true)
    event("Ended", """{"acc":"ann@x","sid":"s1","outcome":"hangup"}""")
    Shell.waitFor("the look at the gain") { NativeFake.requests.any { it.startsWith("setting get") } }
    assertEquals("0.4", lib.gain)
  }

  @Test fun aCallWithNoWindowPutsBackAMuteTheLastRunDiedIn() {
    shell
    val lib = Microphone("0", mutedFrom = "0.6")
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x"}""")
    lib.waitFor("0.6")
    assertEquals("", lib.settings[CallsShell.MUTED_FROM])
  }

  @Test fun aSilentMicrophoneThePersonSetOrAWindowsMuteIsNotTouchedByACallThatRings() {
    shell
    // The slider at 0: no mute is kept.
    var lib = Microphone("0")
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x"}""")
    Shell.waitFor("the look") { NativeFake.requests.any { it.startsWith("setting get") && CallsShell.MUTED_FROM in it } }
    assertEquals("0", lib.gain)
    event("Ended", """{"acc":"ann@x","sid":"s1","outcome":"missed"}""")
    // A window was here: a group call of its may be on, muted.
    lib = Microphone("0", mutedFrom = "0.6")
    Robo.setStatic(DeviceLock::class.java, "hadActivity", true)
    event("Incoming", """{"acc":"ann@x","sid":"s2","from":"bob@x"}""")
    Shell.waitFor("the ring's length asked") { NativeFake.requests.count { "offer_timeout" in it } > 1 }
    assertEquals("0", lib.gain)
  }

  @Test fun theLockScreenActivityShowsTheCallersPictureWhenTheBackendHasOne() {
    shell
    val png = android.graphics.Bitmap.createBitmap(4, 4, android.graphics.Bitmap.Config.ARGB_8888).let { b ->
      java.io.ByteArrayOutputStream().also { b.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
    }
    val asked = java.util.concurrent.CopyOnWriteArrayList<String>()
    IncomingCallActivity.loadAvatar = { acc, jid -> asked.add("$acc $jid"); png }
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x"}""")
    val c = Robolectric.buildActivity(IncomingCallActivity::class.java, Intent(app, IncomingCallActivity::class.java).putExtra(CallNotifier.EXTRA_KEY, key)).setup()
    // The initial at once, the picture once the loader's thread answered.
    assertTrue(texts(c.get().window.decorView).contains("B"))
    val until = System.currentTimeMillis() + 5000
    var image: android.widget.ImageView? = null
    while (System.currentTimeMillis() < until) {
      idle()
      image = views(c.get().window.decorView).filterIsInstance<android.widget.ImageView>().firstOrNull { it.tag == IncomingCallActivity.TAG_FACE && it.visibility == android.view.View.VISIBLE }
      if (image != null) break
      Thread.sleep(5)
    }
    assertNotNull(image)
    // Asked by the screen (and by the ring's notice, for its Person).
    assertEquals(listOf("ann@x bob@x"), asked.distinct())
    c.destroy()
  }

  @Test fun theBackendsAvatarIsItsMetadataHashThenThatHashsData() {
    NativeFake.reply = { m, n, _ ->
      when ("$m $n") {
        "avatar metadata" -> """{"ok":{"hash":"abc","bytes":3,"width":1,"height":1}}"""
        "avatar data" -> """{"ok":"AQID\n"}"""
        else -> "{\"ok\":null}"
      }
    }
    assertEquals(listOf<Byte>(1, 2, 3), IncomingCallActivity.backendAvatar("ann@x", "bob@x")!!.toList())
    assertEquals(
      listOf("""avatar metadata {"acc":"ann@x","jid":"bob@x"}""", """avatar data {"acc":"ann@x","hash":"abc"}"""),
      NativeFake.requests.toList(),
    )
    NativeFake.reply = { _, _, _ -> "{\"error\":\"no store\"}" }
    assertNull(IncomingCallActivity.backendAvatar("ann@x", "bob@x"))
    assertEquals("B", IncomingCallActivity.initial(" bob@x"))
    assertEquals("?", IncomingCallActivity.initial(""))
  }

  @Test fun declineFromTheNotificationRejectsThroughTheBackend() {
    shell
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x"}""")
    CallActionReceiver().onReceive(app, Intent(CallActionReceiver.ACTION_DECLINE).putExtra(CallNotifier.EXTRA_KEY, key))
    assertNull(ringing())
    assertEquals(listOf("""calls reject {"acc":"ann@x","sid":"s1"}"""), requests(1))
    assertFalse(shell.coordinator.hasCalls())
  }

  @Test fun anAnsweredCallIsOngoingInTheServiceAndHangUpEndsIt() {
    shell
    shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x"}""")
    shell.coordinator.answer(key)
    assertEquals(listOf("""calls accept {"acc":"ann@x","sid":"s1"}"""), requests(1))
    assertNull(ringing())
    // The ongoing call: a foreground service started with the call in the intent
    // (after the ring's own, RingService).
    val started = generateSequence { shadowOf(app).nextStartedService }.first { it.action == CallService.ACTION_SHOW }
    assertEquals(CallService.ACTION_SHOW, started.action)
    val call = CallService.ongoingFrom(started)!!
    assertEquals(CallCoordinator.Ongoing("s1", "ann@x", "bob@x", false, true, false, 0), call)
    // The service itself: its notification in the foreground, the audio set up.
    val service = Robolectric.buildService(CallService::class.java, started).create().startCommand(0, 1).get()
    assertTrue(CallService.running)
    val fg = shadowOf(service).lastForegroundNotification!!
    assertEquals(CallNotifier.CHANNEL_ONGOING, fg.channelId)
    assertEquals(app.getString(R.string.call_connecting), fg.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    assertEquals(CallNotifier.ONGOING_ID, shadowOf(service).lastForegroundNotificationId)
    assertEquals(
      ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE,
      service.foregroundServiceType,
    )
    // The ongoing notice's tap opens the call; its Hang up is a broadcast.
    val open = shadowOf(fg.contentIntent).savedIntent
    assertEquals(CallNotifier.ACTION_OPEN_CALL, open.action)
    assertEquals("s1", open.getStringExtra(CallNotifier.EXTRA_SID))
    assertTrue(ShellIntents.trusted(app, open))
    // Active: the notice says so and counts the time.
    event("Active", """{"acc":"ann@x","sid":"s1"}""")
    val active = CallService.ongoingFrom(shadowOf(app).nextStartedService)!!
    assertTrue(active.connected)
    val n2 = CallNotifier(app).ongoingNotification(active)
    assertEquals(app.getString(R.string.call_ongoing), n2.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    assertTrue(n2.extras.getBoolean(Notification.EXTRA_SHOW_CHRONOMETER))
    assertEquals(active.startedAt, n2.`when`)
    // Hang up from the notice.
    CallActionReceiver().onReceive(app, Intent(CallActionReceiver.ACTION_HANGUP).putExtra(CallNotifier.EXTRA_SID, "s1").putExtra(CallNotifier.EXTRA_KEY, key))
    assertEquals("""calls hangup {"acc":"ann@x","sid":"s1"}""", requests(2)[1])
    assertEquals(CallService::class.java.name, shadowOf(app).nextStoppedService.component!!.className)
    // The service going: the audio back to normal, no longer running.
    service.onDestroy()
    assertFalse(CallService.running)
  }

  /** Issue #278: stopped before its startForeground, a service started with startForegroundService crashes the app. */
  @Test fun aCallOverBeforeItsServiceCameUpIsNotStoppedFromOutsideAndItsServiceStopsItself() {
    shell
    event("Outgoing", """{"acc":"ann@x","sid":"s1","to":"bob@x"}""")
    val started = shadowOf(app).nextStartedService
    assertEquals(CallService.ACTION_SHOW, started.action)
    event("Ended", """{"acc":"ann@x","sid":"s1","outcome":"unanswered"}""")
    assertNull(shadowOf(app).nextStoppedService)
    assertFalse(shell.audio.active)
    // The service comes up now: in the foreground first, as the system wants, then gone, the audio left alone.
    val service = Robolectric.buildService(CallService::class.java, started).create().startCommand(0, 1).get()
    assertEquals(CallNotifier.ONGOING_ID, shadowOf(service).lastForegroundNotificationId)
    assertTrue(shadowOf(service).isStoppedBySelf)
    assertFalse(CallService.running)
    assertFalse(shell.audio.active)
  }

  @Test fun aCallPlacedAsAnotherEndsKeepsTheServiceStillComingUp() {
    shell
    event("Outgoing", """{"acc":"ann@x","sid":"s1","to":"bob@x"}""")
    val first = shadowOf(app).nextStartedService
    event("Ended", """{"acc":"ann@x","sid":"s1","outcome":"unanswered"}""")
    event("Outgoing", """{"acc":"ann@x","sid":"s2","to":"cid@x"}""")
    val service = Robolectric.buildService(CallService::class.java, first).create().startCommand(0, 1).get()
    assertFalse(shadowOf(service).isStoppedBySelf)
    assertTrue(CallService.running)
    // Up: its end stops it from outside, as before.
    event("Ended", """{"acc":"ann@x","sid":"s2","outcome":"unanswered"}""")
    assertEquals(CallService::class.java.name, shadowOf(app).nextStoppedService.component!!.className)
  }

  @Test fun aVideoCallsServiceAsksForTheCameraWhereGranted() {
    shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO, Manifest.permission.CAMERA)
    val call = CallCoordinator.Ongoing("s1", "ann@x", "bob@x", true, false, true, 1234)
    CallService.wanted = true
    val service = Robolectric.buildService(CallService::class.java, CallService.intent(app, call)).create().startCommand(0, 1).get()
    assertEquals(
      ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE or ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA,
      service.foregroundServiceType,
    )
    val fg = shadowOf(service).lastForegroundNotification!!
    assertEquals(app.getString(R.string.call_ongoing_video), fg.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
  }

  @Test fun aServiceRefusedTheForegroundStillShowsTheCall() {
    val call = CallCoordinator.Ongoing("s1", "ann@x", "bob@x", false, false, false, 0)
    CallService.wanted = true
    val controller = Robolectric.buildService(CallService::class.java, CallService.intent(app, call)).create()
    shadowOf(controller.get()).setThrowInStartForeground(IllegalStateException("not now"))
    controller.startCommand(0, 1)
    assertEquals(CallNotifier.CHANNEL_ONGOING, Robo.notices()[CallNotifier.ONGOING_ID]!!.channelId)
  }

  @Test fun aServiceRestartedWithoutItsCallStopsItself() {
    val controller = Robolectric.buildService(CallService::class.java, null).create()
    assertEquals(android.app.Service.START_NOT_STICKY, controller.get().onStartCommand(null, 0, 1))
    assertTrue(shadowOf(controller.get()).isStoppedBySelf)
    assertNull(CallService.ongoingFrom(Intent("something else")))
    assertNull(controller.get().onBind(Intent()))
  }

  @Test fun aRingingCallEndedUnansweredIsAMissedCallThatOpensTheChat() {
    shell
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x"}""")
    event("Ended", """{"acc":"ann@x","sid":"s1","outcome":"missed"}""")
    assertNull(ringing())
    val missed = Robo.notices().values.single()
    assertEquals(CallNotifier.CHANNEL_MISSED, missed.channelId)
    assertEquals("bob@x", missed.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
    assertEquals(app.getString(R.string.call_missed), missed.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    val tap = shadowOf(missed.contentIntent).savedIntent
    assertEquals(ShellNotifications.ACTION_OPEN, tap.action)
    assertEquals("bob@x", tap.getStringExtra(ShellNotifications.EXTRA_JID))
  }

  /** As issue #282's message notices: Android 10+ adds "Email contact" for a JID it takes for an address, unless told not to. */
  @Test fun noCallNoticeOffersTheSystemsSmartActions() {
    shell
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x"}""")
    assertFalse("ringing", ringing()!!.allowSystemGeneratedContextualActions)
    event("Ended", """{"acc":"ann@x","sid":"s1","outcome":"missed"}""")
    assertFalse("missed", Robo.notices().values.single().allowSystemGeneratedContextualActions)
    val ongoing = CallNotifier(app).ongoingNotification(CallCoordinator.Ongoing("s2", "ann@x", "bob@x", false, false, false, 0))
    assertFalse("ongoing", ongoing.allowSystemGeneratedContextualActions)
  }

  /** Issue #279: two calls that rang each other share the peer, so the notice; the end of one leaves the other's. */
  @Test fun ourCallEndedByTheirsLeavesTheirsRinging() {
    shell
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x"}""")
    event("Outgoing", """{"acc":"ann@x","sid":"s2","to":"bob@x"}""")
    event("Ended", """{"acc":"ann@x","sid":"s2","outcome":"unanswered"}""")
    assertNotNull(ringing())
    event("Ended", """{"acc":"ann@x","sid":"s1","outcome":"missed"}""")
    assertNull(ringing())
  }

  /** The same, theirs known by its push alone, and ended by a push. */
  @Test fun ourCallEndedByTheirsLeavesAPushsRingAndAPushsEndLeavesOurs() {
    shell
    event("Outgoing", """{"acc":"ann@x","sid":"s2","to":"bob@x"}""")
    shell.coordinator.pushRinging("ann@x", "bob@x", "s1")
    assertNotNull(ringing())
    event("Ended", """{"acc":"ann@x","sid":"s2","outcome":"unanswered"}""")
    assertNotNull(ringing())
    shell.coordinator.pushEnded("ann@x", "bob@x", "s1", retracted = true)
    assertNull(ringing())
  }

  /** The old service goes after the next call began: that one's audio, its camera's proximity rule with it, stays. */
  @Test fun aServiceGoingAsTheNextCallBeginsLeavesItsAudio() {
    shell
    event("Outgoing", """{"acc":"ann@x","sid":"s1","to":"bob@x"}""")
    val old = Robolectric.buildService(CallService::class.java, shadowOf(app).nextStartedService).create().startCommand(0, 1)
    event("Ended", """{"acc":"ann@x","sid":"s1","outcome":"unanswered"}""")
    event("Outgoing", """{"acc":"ann@x","sid":"s2","to":"cid@x","video":true}""")
    old.destroy()
    assertTrue(shell.audio.active)
    event("Ended", """{"acc":"ann@x","sid":"s2","outcome":"unanswered"}""")
    assertFalse(shell.audio.active)
  }

  @Test fun hangUpOfAPushsCallBeforeItsProposeDeclinesWhatIsExpected() {
    shell.coordinator.pushRinging("ann@x", "bob@x")
    // The push woke the backend for its propose.
    assertEquals(listOf("conn network_changed {}"), requests(1))
    assertNotNull(ringing())
    CallActionReceiver().onReceive(app, Intent(CallActionReceiver.ACTION_HANGUP).putExtra(CallNotifier.EXTRA_KEY, key))
    assertNull(ringing())
    assertNull(shell.coordinator.ringing(key))
    // An action the receiver does not know does nothing.
    CallActionReceiver().onReceive(app, Intent("im.another.messenger.NOTHING"))
  }

  @Test fun theServiceThatCannotStartLeavesTheNotificationAlone() {
    // Already running: an update is a plain start.
    CallService.running = true
    val call = CallCoordinator.Ongoing("s1", "ann@x", "bob@x", false, false, false, 0)
    CallNotifier(app).showOngoing(call)
    assertEquals(CallService.ACTION_SHOW, shadowOf(app).nextStartedService.action)
    // A context that may not start one: the notification alone.
    val refusing = object : android.content.ContextWrapper(app) {
      override fun startService(service: Intent?) = throw IllegalStateException("not allowed from the background")
      override fun getApplicationContext() = this
    }
    CallNotifier(refusing).showOngoing(call)
    val n = Robo.notices()[CallNotifier.ONGOING_ID]!!
    assertEquals(CallNotifier.CHANNEL_ONGOING, n.channelId)
    CallNotifier(app).hideOngoing()
    assertNull(Robo.notices()[CallNotifier.ONGOING_ID])
  }

  @Test fun theOpenCallGoesToThePageWhenThereIsOne() {
    CallNotifier(app).openCall("s1")
    // No page: nothing happens, nothing throws.
  }

  @Test fun fullScreenCallsOnAndroid14AreTheSystemsToAllowAndOpenTheSettingForIt() {
    assertEquals(Robo.nm.canUseFullScreenIntent(), CallNotifier.fullScreenAllowed(app))
    assertTrue(CallNotifier.requestFullScreen(app))
    val asked = shadowOf(app).nextStartedActivity
    assertEquals(android.provider.Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, asked.action)
    assertEquals("package:" + app.packageName, asked.dataString)
    val refusing = object : android.content.ContextWrapper(app) {
      override fun startActivity(intent: Intent?) = throw android.content.ActivityNotFoundException()
    }
    assertFalse(CallNotifier.requestFullScreen(refusing))
  }

  @Config(sdk = [33])
  @Test fun beforeAndroid14FullScreenCallsAreAlwaysAllowedAndThereIsNoSetting() {
    assertTrue(CallNotifier.fullScreenAllowed(app))
    assertFalse(CallNotifier.requestFullScreen(app))
  }

  // -- the lock-screen activity -------------------------------------------------

  @Test fun theLockScreenActivityShowsTheCallerAndAnswers() {
    shell
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x","video":true}""")
    val c = Robolectric.buildActivity(IncomingCallActivity::class.java, Intent(app, IncomingCallActivity::class.java).putExtra(CallNotifier.EXTRA_KEY, key)).setup()
    val a = c.get()
    assertFalse(a.isFinishing)
    val texts = texts(a.window.decorView)
    assertTrue(texts.contains(app.getString(R.string.call_incoming_video)))
    assertTrue(texts.contains("bob@x"))
    assertTrue(texts.contains("ann@x"))
    button(a.window.decorView, app.getString(R.string.call_answer)).performClick()
    val next = shadowOf(a).nextStartedActivity
    assertEquals(CallNotifier.ACTION_ANSWER, next.action)
    assertTrue(a.isFinishing)
    c.destroy()
  }

  @Test fun aHeadsetsAnswerWithTheLockScreenUpStartsTheAppOnTheCallFromThere() {
    shell
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x","video":true}""")
    val c = Robolectric.buildActivity(IncomingCallActivity::class.java, Intent(app, IncomingCallActivity::class.java).putExtra(CallNotifier.EXTRA_KEY, key)).setup()
    val a = c.get()
    // Telecom's onAnswer, as SystemCalls hands it over.
    shell.coordinator.systemAnswer(key)
    idle()
    val next = shadowOf(a).nextStartedActivity
    assertNotNull(next)
    assertEquals(CallNotifier.ACTION_ANSWER, next.action)
    assertEquals(key, next.getStringExtra(CallNotifier.EXTRA_KEY))
    assertTrue(next.getBooleanExtra(CallNotifier.EXTRA_VIDEO, false))
    assertTrue(ShellIntents.trusted(app, next))
    assertTrue(a.isFinishing)
    // The screen took it: the application starts nothing more.
    assertNull(shadowOf(app).nextStartedActivity)
    assertTrue(requests(1).any { it.startsWith("calls accept") })
    c.destroy()
  }

  @Test fun aHeadsetsAnswerWithNoScreenUpStartsTheAppOnTheCallFromTheApplication() {
    shell
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x"}""")
    shell.coordinator.systemAnswer(key)
    idle()
    val next = shadowOf(app).nextStartedActivity
    assertNotNull(next)
    assertEquals(MainActivity::class.java.name, next.component!!.className)
    assertEquals(CallNotifier.ACTION_ANSWER, next.action)
    assertEquals(key, next.getStringExtra(CallNotifier.EXTRA_KEY))
    assertTrue(next.flags and Intent.FLAG_ACTIVITY_NEW_TASK != 0)
    assertTrue(ShellIntents.trusted(app, next))
  }

  @Test fun aHeadsetsAnswerToAPushsRingStartsTheAppToo() {
    shell
    shell.coordinator.pushRinging("ann@x", "bob@x", "s1")
    idle()
    while (shadowOf(app).nextStartedActivity != null) Unit
    shell.coordinator.systemAnswer(key)
    idle()
    val next = shadowOf(app).nextStartedActivity
    assertEquals(CallNotifier.ACTION_ANSWER, next?.action)
    assertTrue(shell.coordinator.answeredHere(key))
  }

  @Test fun theLockScreenActivityDeclinesAndGoesWhenTheRingingEnds() {
    shell
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":""}""")
    val k = CallCoordinator.ringKey("ann@x", "")
    var c = Robolectric.buildActivity(IncomingCallActivity::class.java, Intent(app, IncomingCallActivity::class.java).putExtra(CallNotifier.EXTRA_KEY, k)).setup()
    assertTrue(texts(c.get().window.decorView).contains(app.getString(R.string.call_unknown)))
    button(c.get().window.decorView, app.getString(R.string.call_decline)).performClick()
    assertTrue(c.get().isFinishing)
    assertEquals("""calls reject {"acc":"ann@x","sid":"s1"}""", requests(1).last())
    c.destroy()
    // Another call: the activity goes by itself when it is answered elsewhere.
    event("Incoming", """{"acc":"ann@x","sid":"s2","from":"bob@x"}""")
    c = Robolectric.buildActivity(IncomingCallActivity::class.java, Intent(app, IncomingCallActivity::class.java).putExtra(CallNotifier.EXTRA_KEY, key)).setup()
    assertFalse(c.get().isFinishing)
    event("Ended", """{"acc":"ann@x","sid":"s2","outcome":"elsewhere"}""")
    assertTrue(c.get().isFinishing)
    c.destroy()
  }

  @Test fun theLockScreenActivityForNoRingingCallFinishesAtOnce() {
    shell
    val c = Robolectric.buildActivity(IncomingCallActivity::class.java, Intent(app, IncomingCallActivity::class.java)).setup()
    assertTrue(c.get().isFinishing)
    c.destroy()
  }

  @Test fun theLockScreenActivityTakesANewCallsIntent() {
    shell
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x"}""")
    val c = Robolectric.buildActivity(IncomingCallActivity::class.java, Intent(app, IncomingCallActivity::class.java).putExtra(CallNotifier.EXTRA_KEY, key)).setup()
    event("Incoming", """{"acc":"ann@x","sid":"s2","from":"cid@x","video":true}""")
    val k2 = CallCoordinator.ringKey("ann@x", "cid@x")
    c.newIntent(Intent(app, IncomingCallActivity::class.java).putExtra(CallNotifier.EXTRA_KEY, k2))
    assertTrue(texts(c.get().window.decorView).contains("cid@x"))
    assertFalse(c.get().isFinishing)
    // An intent without a key keeps the call it shows; one for no call finishes it.
    c.newIntent(Intent(app, IncomingCallActivity::class.java))
    assertTrue(texts(c.get().window.decorView).contains("cid@x"))
    c.newIntent(Intent(app, IncomingCallActivity::class.java).putExtra(CallNotifier.EXTRA_KEY, "ring:nobody"))
    assertTrue(c.get().isFinishing)
    c.destroy()
  }

  private fun views(v: android.view.View): List<android.view.View> =
    if (v is android.view.ViewGroup) listOf(v) + (0 until v.childCount).flatMap { views(v.getChildAt(it)) } else listOf(v)

  private fun texts(v: android.view.View): List<String> = views(v).filterIsInstance<TextView>().map { it.text.toString() }

  /** The call screen's round button labelled `label` (its disc and the word under it are one clickable view). */
  private fun button(v: android.view.View, label: String): android.view.View =
    views(v).first { it.isClickable && it.contentDescription?.toString() == label }

  @Test fun theRequestsAnswerIsOnlyLoggedEvenAnError() {
    NativeFake.reply = { _, _, _ -> """{"error":"no such call"}""" }
    shell.coordinator.backendEvent("Incoming", "ann@x", "s9", "bob@x", false)
    shell.coordinator.decline(key)
    assertEquals(1, requests(1).size)
    // Off the main thread, onMain posts; on it, it runs at once.
    var ran = 0
    shell.onMain { ran++ }
    assertEquals(1, ran)
    val t = Thread { shell.onMain { ran++ } }
    t.start()
    t.join()
    idle()
    assertEquals(2, ran)
  }

  @Test fun aPushsCallTakesItsProposeOrRingsOutAsMissed() {
    shell.coordinator.pushRinging("ann@x", "bob@x")
    // The propose comes: the push's timer is called off, the call rings on as the backend's.
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x"}""")
    assertEquals("s1", shell.coordinator.ringing(key)!!.sid)
    shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofMinutes(5))
    assertNotNull(shell.coordinator.ringing(key))
    event("Ended", """{"acc":"ann@x","sid":"s1","outcome":"cancelled"}""")
    // Another push with no propose behind it: missed when its time is up.
    shell.coordinator.pushRinging("ann@x", "cid@x")
    shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofMinutes(5))
    assertFalse(shell.coordinator.hasCalls())
    assertEquals(CallNotifier.CHANNEL_MISSED, Robo.notices().values.single().channelId)
  }
}
