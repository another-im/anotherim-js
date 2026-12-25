package im.another.messenger

import android.app.Notification
import androidx.core.app.NotificationCompat
import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Looper
import androidx.work.Configuration
import androidx.work.ListenableWorker
import androidx.work.WorkManager
import androidx.work.testing.TestListenableWorkerBuilder
import androidx.work.testing.WorkManagerTestInitHelper
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowNetworkCapabilities
import java.time.Duration

/*
 * A push that names no chat (stock mod_cloud_notify, apushd's public path,
 * a summary that did not open; docs/push.md "A push that names no chat"):
 * nothing goes up when it comes; the run's `notify <Notify>` is the alert,
 * with libtacky's mutes and read state applied, and only a run that fails,
 * runs out or never starts shows the senderless notice -- on the quiet
 * channel, once per account in 15 minutes. A burst of them shares one run,
 * and the run waits only for the accounts its pushes name.
 */
@RunWith(RobolectricTestRunner::class)
class SenderlessPushTest {
  private val app get() = Robo.app

  // The plain JVM tests that may run next read NoticeWords.current: never this run's Resources.
  @After fun leaveEnglish() {
    NoticeWords.current = NoticeWords.English
  }

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
    app.getSharedPreferences("push_connect", Context.MODE_PRIVATE).edit().clear().commit()
    app.getSharedPreferences("push_targets", Context.MODE_PRIVATE).edit().clear().commit()
    app.getSharedPreferences("push_stamps", Context.MODE_PRIVATE).edit().clear().commit()
    WorkManagerTestInitHelper.initializeTestWorkManager(app, Configuration.Builder().setExecutor { }.build())
    online(true)
  }

  private fun online(yes: Boolean) {
    val cm = app.getSystemService(ConnectivityManager::class.java)
    val caps = ShadowNetworkCapabilities.newInstance()
    if (yes) shadowOf(caps).addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    shadowOf(cm).setNetworkCapabilities(cm.activeNetwork, caps)
  }

  /** A senderless message push for `acc`, as push_android.rs opens one without a summary. */
  private fun senderless(acc: String = "ann@x") {
    NativeFake.opened = JSONObject().put("acc", acc).put("title", "another.im").put("body", "New message ($acc)").put("kind", "alert").toString()
    PushServiceImpl.deliver(app, byteArrayOf(1))
  }

  private fun queued() = WorkManager.getInstance(app).getWorkInfosForUniqueWork(PushConnectWorker.WORK).get()

  private fun posted(): List<Notification> = Robo.notices().values.filter { it.flags and Notification.FLAG_GROUP_SUMMARY == 0 && it.channelId != Background.CHANNEL }

  private fun run(): ListenableWorker.Result =
    (TestListenableWorkerBuilder.from(app, PushConnectWorker::class.java).build() as PushConnectWorker).doWork()

  private fun event(module: String, name: String, args: JSONObject) = JSONArray().put("event").put(module).put("<$name>").put(args).toString()
  private fun result(token: String, data: Any?) = JSONArray().put("result").put(token).put(data ?: JSONObject.NULL).toString()

  /** `mam prefs`' answer, null for a server that lets nobody ask. */
  private var archiveRule: String? = """{"default":"always","always":[],"never":[]}"""

  /** libtacky behind the run: an unlocked store, `accounts` enabled, `events` after the chat lists. */
  private fun backend(accounts: List<String>, events: List<String>) {
    val left = ArrayList(events)
    NativeFake.onSend = { text ->
      val f = JSONArray(text)
      val token = f.optString(3)
      when (f.getString(0) + " " + f.getString(1)) {
        "storage info" -> NativeFake.frames.add(result(token, JSONObject().put("status", "unlocked").put("split", false)))
        "storage status" -> NativeFake.frames.add(result(token, "unlocked"))
        "account list" -> NativeFake.frames.add(result(token, JSONArray(accounts)))
        "mam prefs" -> archiveRule?.let { NativeFake.frames.add(result(token, JSONObject(it))) } ?: NativeFake.frames.add(JSONArray().put("error").put(token).put("mam").put("prefs").put("feature-not-implemented").toString())
        "chatlist get" -> {
          NativeFake.frames.add(result(token, JSONArray()))
          NativeFake.frames.addAll(left)
          left.clear()
        }
      }
    }
  }

  private fun connected(acc: String) = event("conn", "State", JSONObject().put("acc", acc).put("state", "connected"))
  private fun caughtUp(acc: String) = event("message", "CatchupDone", JSONObject().put("acc", acc).put("jid", ""))

  @Test fun aSenderlessPushPostsNothingAndQueuesTheRun() {
    senderless()
    assertTrue(posted().isEmpty())
    val p = PushConnect.pending(app).single()
    assertEquals("", p.jid)
    assertFalse(p.shown)
    assertEquals(1, queued().size)
  }

  @Test fun aBurstOfPushesSharesOneRun() {
    senderless()
    senderless()
    NativeFake.opened = JSONObject().put("acc", "ann@x").put("jid", "bob@x").put("count", 1).toString()
    PushServiceImpl.deliver(app, byteArrayOf(1))
    assertEquals(1, queued().size)
  }

  @Test fun aRunThatSettlesWithNothingToTellShowsNothing() {
    senderless()
    backend(listOf("ann@x"), listOf(connected("ann@x"), caughtUp("ann@x")))
    run()
    assertTrue(posted().isEmpty())
    assertTrue(PushConnect.pending(app).isEmpty())
  }

  @Test fun aRunsNotifyIsTheAlert() {
    senderless()
    backend(listOf("ann@x"), listOf(connected("ann@x"), event("notify", "Notify", JSONObject().put("acc", "ann@x").put("jid", "bob@x").put("body", "hi").put("unread", 1)), caughtUp("ann@x")))
    run()
    val shown = posted()
    assertEquals(1, shown.size)
    assertEquals(PushNotices.CHANNEL, shown.single().channelId)
  }

  @Test fun aFailedRunShowsOneQuietNoticeWhichStandsForTheNext() {
    online(false)
    senderless()
    run()
    val n = posted().single()
    assertEquals(PushNotices.QUIET_CHANNEL, n.channelId)
    senderless()
    run()
    assertEquals(1, posted().size)
    // Another account's is its own.
    senderless("cid@x")
    run()
    assertEquals(2, posted().size)
  }

  @Test fun aRunNotStartedWithinHalfAMinuteShowsTheQuietNotice() {
    senderless()
    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(20))
    assertTrue(posted().isEmpty())
    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(15))
    assertEquals(PushNotices.QUIET_CHANNEL, posted().single().channelId)
    // Kept as shown: the run that comes later shows it no second time, and still connects.
    assertTrue(PushConnect.pending(app).single().shown)
  }

  @Test fun aCallPushNamingNoCallerDoesNotRing() {
    NativeFake.opened = JSONObject().put("acc", "ann@x").put("kind", "voip").put("title", "Incoming call").put("body", "Open another.im to answer.").toString()
    PushServiceImpl.deliver(app, byteArrayOf(1))
    assertTrue(posted().isEmpty())
    assertEquals(1, PushConnect.pending(app).size)
    assertEquals(1, queued().size)
  }

  @Test fun theRunWaitsOnlyForTheAccountsItsPushesName() {
    senderless()
    // other@x never connects: the run is not held for it.
    backend(listOf("ann@x", "other@x"), listOf(connected("ann@x"), caughtUp("ann@x")))
    val t0 = System.currentTimeMillis()
    run()
    assertTrue("ran ${System.currentTimeMillis() - t0} ms", System.currentTimeMillis() - t0 < PushConnect.CONNECT_MS)
    assertTrue(posted().isEmpty())
  }

  @Test fun anFcmWakeWakesTheAppsBackendInsteadOfBeingDropped() {
    NativeFake.appUp = true
    PushServiceImpl.wake(app)
    assertEquals(1, WorkManager.getInstance(app).getWorkInfosForUniqueWork(PushWakeWorker.WORK).get().size)
  }

  @Test fun aPushWithThePageInFrontNudgesTheSessionOnceAMinute() {
    NativeFake.appUp = true
    MainActivity.inFront = true
    NativeFake.opened = JSONObject().put("acc", "ann@x").put("jid", "bob@x").put("count", 1).toString()
    PushServiceImpl.deliver(app, byteArrayOf(1))
    PushServiceImpl.wake(app)
    PushServiceImpl.deliver(app, byteArrayOf(1))
    shadowOf(Looper.getMainLooper()).idle()
    Thread.sleep(200)
    assertEquals(listOf("conn network_changed {}"), NativeFake.requests.toList())
    assertTrue(posted().isEmpty())
  }

  // -- where no session can read (review RVR) ---------------------------------

  /** libtacky over a split store: the call tier only, the accounts connect and nothing is read. */
  private fun callTier(accounts: List<String>, events: List<String>) {
    backend(accounts, events)
    val unsplit = NativeFake.onSend
    NativeFake.onSend = { text ->
      val f = JSONArray(text)
      when (f.getString(0) + " " + f.getString(1)) {
        "storage info" -> NativeFake.frames.add(result(f.optString(3), JSONObject().put("status", "call").put("split", true)))
        "storage status" -> NativeFake.frames.add(result(f.optString(3), "call"))
        else -> unsplit(text)
      }
    }
  }

  @Test fun inTheCallTierTheQuietNoticeStaysWhenTheAccountConnects() {
    // The phone's own keys open the call tier only (the split store every
    // install has): the run reads nothing, so its connect proves nothing
    // and the quiet notice is all that says something came.
    senderless()
    callTier(listOf("ann@x"), listOf(connected("ann@x"), caughtUp("ann@x")))
    run()
    assertEquals(PushNotices.QUIET_CHANNEL, posted().single().channelId)
  }

  // -- a locked run: the call tier's walk of the archive says what came --------

  private fun walk(acc: String, vararg end: String) = listOf(connected(acc), event("message", "CatchupStarted", JSONObject().put("acc", acc).put("jid", ""))) +
    end.map { event("message", "CatchupDone", JSONObject().put("acc", acc).put("jid", "").put("count", 1).apply { if (it.isNotEmpty()) put("reason", it) }) }

  /** `notify <Sealed>` as the backend's frame reaches Kotlin, once the accounts are listed. */
  private fun sealedOnce(acc: String, chat: String) {
    var said = false
    NativeFake.onPoll = {
      if (!said && NativeFake.sent.any { "chatlist" in it }) {
        said = true
        NativeCalls.onCallEvent(NativeCalls.SEALED, JSONObject().put("acc", acc).put("chat", chat).put("kind", "chat").put("server_id", "A1").put("timestamp", System.currentTimeMillis() * 1000).toString())
        shadowOf(Looper.getMainLooper()).idle()
      }
    }
  }

  /** The messages of these accounts closed with the app alive: none of their sessions is in a room. */
  private fun closedWell(vararg accounts: String) {
    for (acc in accounts) RoomsHeld.opened(app, acc)
    RoomsHeld.closed(app) { true }
  }

  @Test fun aLockedRunThatReadsTheArchiveThroughAndTellsNothingShowsNothing() {
    closedWell("ann@x")
    // Late: the quiet notice went up before the run came. It goes too.
    senderless()
    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(35))
    assertEquals(1, posted().size)
    callTier(listOf("ann@x"), walk("ann@x", ""))
    run()
    assertTrue(posted().isEmpty())
    assertTrue(PushConnect.pending(app).isEmpty())
  }

  @Test fun aLockedRunsSealedMessageIsTheNotice() {
    closedWell("ann@x")
    CallsShell.get(app)
    senderless()
    callTier(listOf("ann@x"), walk("ann@x", ""))
    sealedOnce("ann@x", "bob@x")
    run()
    assertEquals(listOf(PushNotices.CHANNEL), posted().map { it.channelId })
    assertNotNull(Robo.chat("ann@x\u001fbob@x"))
  }

  @Test fun aLockedRunThatCannotKnowShowsTheQuietNotice() {
    val ways = mapOf(
      "never connected" to emptyList(),
      "no key to seal with, or no place to start: no walk" to listOf(connected("ann@x")),
      "the inbox full" to walk("ann@x", "full"),
      "the archive refused" to walk("ann@x", "archive refused: service-unavailable"),
      "cut by a new session" to walk("ann@x", "") + event("message", "CatchupStarted", JSONObject().put("acc", "ann@x").put("jid", "")) +
        event("message", "CatchupDone", JSONObject().put("acc", "ann@x").put("jid", "").put("reason", "page cap")),
      "the account refused" to walk("ann@x", "") + event("conn", "AuthError", JSONObject().put("acc", "ann@x")),
    )
    for ((why, events) in ways) {
      val run = PushConnect.Run(1_000)
      run.callOnly = true
      run.expect(listOf("ann@x"))
      for (e in events) {
        val f = PushConnect.parse(e) as PushConnect.Frame.Event
        when (f.name) {
          "State" -> run.state("ann@x", "connected", 2_000)
          "AuthError" -> run.fail("ann@x")
          else -> run.catchup("ann@x", f.name == "CatchupDone", 2_000, f.args.optString("reason"))
        }
      }
      val p = PushConnect.Pending("ann@x\u001f", "ann@x", "", "another.im", "", 1, true, 900)
      run.archive("ann@x", JSONObject(archiveRule!!))
      assertEquals(why, PushSilence.Verdict.SHOW, PushSilence.of(run.seen("ann@x", cut = false, noRoom = true, callsAnswered = true), p.at, run.walkFrom("ann@x")))
    }
  }

  @Test fun ofTwoAccountsOnlyTheOneNotReadThroughGetsTheQuietNotice() {
    closedWell("ann@x", "olga@x")
    senderless("ann@x")
    senderless("olga@x")
    callTier(listOf("ann@x", "olga@x"), walk("ann@x", "") + walk("olga@x", "full"))
    run()
    assertNotNull(Robo.chat("olga@x\u001f"))
    assertNull(Robo.chat("ann@x\u001f"))
  }

  @Test fun aPushThatComesDuringTheWalkIsTheNextRunsToAnswer() {
    closedWell("ann@x")
    senderless()
    callTier(listOf("ann@x"), walk("ann@x"))
    var came = false
    NativeFake.onPoll = {
      if (!came && NativeFake.frames.isEmpty() && NativeFake.sent.any { "chatlist" in it }) {
        came = true
        Thread.sleep(5)
        senderless()
        NativeFake.frames.add(caughtUp("ann@x"))
      }
    }
    run()
    assertTrue("nothing shown yet", posted().isEmpty())
    assertEquals("kept for the next run", 1, PushConnect.pending(app).size)
    NativeFake.onPoll = {}
    callTier(listOf("ann@x"), walk("ann@x", ""))
    run()
    assertTrue(posted().isEmpty())
    assertTrue(PushConnect.pending(app).isEmpty())
  }

  @Test fun afterARunKilledAtItsWorkNoWalkIsAnAnswerUntilTheMessagesOpen() {
    // libtacky took the message for told; the process died before the notice was up.
    closedWell("ann@x")
    assertTrue(PushConnect.walksBegin(app, listOf("Ann@x")).isEmpty())
    fun next(): Boolean {
      Robo.nm.cancelAll()
      app.getSharedPreferences("push_connect", Context.MODE_PRIVATE).edit().remove("senderless_at:ann@x").commit()
      PushConnectWorker.forget()
      senderless()
      callTier(listOf("ann@x"), walk("ann@x", ""))
      run()
      return posted().isNotEmpty()
    }
    assertTrue(next())
    assertTrue("nor the one after it", next())
    PushConnect.walksForgotten(app)
    assertFalse(next())
    assertFalse("a run that ended leaves no mark", next())
  }

  @Test fun onlyAWalkBegunAfterTheNewestPushCounts() {
    val run = PushConnect.Run(1_000)
    run.callOnly = true
    run.expect(listOf("ann@x"))
    run.state("ann@x", "connected", 1_500)
    run.catchup("ann@x", false, 2_000)
    run.catchup("ann@x", true, 3_000)
    run.archive("Ann@x", JSONObject(archiveRule!!))
    fun of(at: Long) = PushSilence.of(run.seen("ann@x", cut = false, noRoom = true, callsAnswered = true), at, run.walkFrom("ann@x"))
    assertEquals(PushSilence.Verdict.NOTHING, of(1_900))
    assertEquals(PushSilence.Verdict.AGAIN, of(2_000))
    assertEquals(PushSilence.Verdict.AGAIN, of(2_500))
  }

  @Test fun silenceNeedsEveryLineKnownAndAnythingMissingIsTheNotice() {
    val all = PushSilence.Seen(true, true, true, true, true, true)
    assertEquals(PushSilence.Verdict.NOTHING, PushSilence.of(all, 1_000, 2_000))
    // Left out, or plainly false: each line by its own, a line added later too.
    assertEquals(PushSilence.Verdict.SHOW, PushSilence.of(PushSilence.Seen(), 1_000, 2_000))
    val make = PushSilence.Seen::class.java.declaredConstructors.first { c -> c.parameterTypes.isNotEmpty() && c.parameterTypes.all { it == java.lang.Boolean::class.java } }
    val lines = PushSilence.Seen::class.java.declaredFields.count { it.type == java.lang.Boolean::class.java }
    assertEquals(lines, make.parameterCount)
    for (i in 0 until lines) for (v in listOf(null, false)) {
      val args = Array<Any?>(lines) { if (it == i) v else true }
      assertEquals("line $i is $v", PushSilence.Verdict.SHOW, PushSilence.of(make.newInstance(*args) as PushSilence.Seen, 1_000, 2_000))
    }
    for (none in listOf(null, 0L)) {
      assertEquals(PushSilence.Verdict.SHOW, PushSilence.of(all, none, 2_000))
      assertEquals(PushSilence.Verdict.SHOW, PushSilence.of(all, 1_000, none))
    }
  }

  @Test fun anArchiveThatDoesNotKeepAllIsNoAnswer() {
    fun left(rule: String?): Boolean {
      Robo.reset()
      Robo.grantNotifications()
      archiveRule = rule
      closedWell("ann@x")
      senderless()
      callTier(listOf("ann@x"), walk("ann@x", ""))
      run()
      return posted().isNotEmpty()
    }
    assertFalse(left("""{"default":"always","always":["a@x"],"never":[]}"""))
    assertTrue(left("""{"default":"always","always":[],"never":["bob@x"]}"""))
    assertTrue(left("""{"default":"roster","always":[],"never":[]}"""))
    assertTrue(left("""{"default":"never","always":[],"never":[]}"""))
    assertTrue("a server that will not say", left(null))
  }

  @Test fun aMentionInAQuietRoomRingsInTheRunItsSilentPushStarted() {
    // By the mute list the push goes up without a sound; what it was, only the session reads.
    PushMutes.save(app, "ann@x", """[{"jid":"team@muc.x","until":"","mentions":true,"quiet":true}]""")
    NativeFake.opened = JSONObject().put("acc", "ann@x").put("jid", "team@muc.x").put("chat", "team@muc.x?join").put("title", "Team").put("count", 1).put("ids", JSONArray(listOf("o-R9", "R9"))).toString()
    PushServiceImpl.deliver(app, byteArrayOf(1))
    backend(listOf("ann@x"), listOf(connected("ann@x"), event("notify", "Notify", JSONObject().put("acc", "ann@x").put("jid", "team@muc.x").put("nick", "cy")
      .put("body", "ann: look").put("mention", 1).put("unread", 1).put("id", "o-R9").put("server_id", "R9").put("timestamp", System.currentTimeMillis() * 1000)), caughtUp("ann@x")))
    run()
    val n = Robo.chat("ann@x\u001fteam@muc.x")!!
    assertFalse("it rings", NotificationCompat.getGroupAlertBehavior(n) == NotificationCompat.GROUP_ALERT_SUMMARY)
  }

  @Test fun aCallThatRangOrThatAnotherDeviceTookLeavesNoNotice() {
    UnrungCalls.forget(app)
    fun ev(n: String, j: String, at: Long) = UnrungCalls.heard(n, JSONObject(j), at)
    ev("Incoming", """{"acc":"ann@x","sid":"s1"}""", 10)
    ev("Ended", """{"acc":"ann@x","sid":"s1","outcome":"missed"}""", 20)
    ev("Ended", """{"acc":"ann@x","sid":"s2","outcome":"other_device"}""", 20)
    ev("Ended", """{"acc":"ann@x","sid":"s3","outcome":"declined"}""", 20)
    ev("Ended", """{"acc":"ann@x","sid":"s4","outcome":"unanswered","direction":"out"}""", 20)
    assertFalse(UnrungCalls.since("ann@x", 5))
    ev("Ended", """{"acc":"Ann@x","sid":"s5","outcome":"missed","direction":"in"}""", 30)
    assertTrue(UnrungCalls.since("ann@x", 5))
    assertFalse("an earlier run's", UnrungCalls.since("ann@x", 31))
  }

  @Test fun aBurstAfterDozeIsOneRunAndNoNotice() {
    closedWell("ann@x")
    repeat(43) { senderless() }
    assertEquals(1, WorkManager.getInstance(app).getWorkInfosForUniqueWork(PushConnectWorker.WORK).get().size)
    callTier(listOf("ann@x"), walk("ann@x", ""))
    run()
    assertTrue(posted().isEmpty())
  }

  @Test fun aMutedChatsSealedMessageAndAStrangersLeaveNothing() {
    // The stranger's is in the walk's count and told by no <Sealed> (strangers off).
    closedWell("ann@x")
    CallsShell.get(app)
    PushMutes.save(app, "ann@x", """[{"jid":"bob@x","until":"never","mentions":false}]""")
    senderless()
    callTier(listOf("ann@x"), walk("ann@x", ""))
    sealedOnce("ann@x", "bob@x")
    run()
    assertTrue(posted().isEmpty())
  }

  @Test fun aPushThatMayBeARoomsKeepsTheQuietNotice() {
    val rooms = """[{"jid":"team@muc.x","until":"never","mentions":true}]"""
    fun left(list: String?, how: () -> Unit): Boolean {
      Robo.reset()
      Robo.grantNotifications()
      list?.let { PushMutes.save(app, "ann@x", it) }
      how()
      senderless()
      callTier(listOf("ann@x"), walk("ann@x", ""))
      run()
      return posted().isNotEmpty()
    }
    // The app died with a full session up: the server may hold it, in its rooms.
    assertTrue(left(rooms) { closedWell("ann@x"); RoomsHeld.opened(app, "Ann@x") })
    assertTrue("a room on every message", left("""[{"jid":"loud@muc.x","all":true}]""") {})
    assertTrue("no list yet", left(null) {})
    assertTrue("closed with no connection: nothing told the server", left(rooms) { RoomsHeld.opened(app, "ann@x"); RoomsHeld.closed(app) { false } })
    // No room that alerts, or the messages closed in order.
    assertFalse(left("""[{"jid":"team@muc.x","until":"never","mentions":false}]""") {})
    assertFalse(left(rooms) { closedWell("ann@x") })
    // A server holds no session for ever.
    val now = 1_000_000_000_000L
    assertTrue(RoomsHeld.may(RoomsHeld.OPEN, now) && RoomsHeld.may(now - 1_000, now))
    assertFalse(RoomsHeld.may(now - RoomsHeld.HELD_MS, now) || RoomsHeld.may(RoomsHeld.LEFT, now))
  }

  @Test fun aRunThatComesAfterTheLateNoticeStillConnectsAndTells() {
    senderless()
    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(35))
    assertEquals(PushNotices.QUIET_CHANNEL, posted().single().channelId)
    // Kept for the run the system starts later, as shown: it connects and its Notify alerts.
    assertTrue(PushConnect.pending(app).single().shown)
    backend(listOf("ann@x"), listOf(connected("ann@x"), event("notify", "Notify", JSONObject().put("acc", "ann@x").put("jid", "bob@x").put("body", "hi").put("unread", 1)), caughtUp("ann@x")))
    run()
    assertEquals(PushNotices.CHANNEL, posted().single().channelId)
    assertTrue(PushConnect.pending(app).isEmpty())
  }

  @Test fun withTheAppsBackendOutOfSightTheQuietNoticeGoesUpAtOnce() {
    // No run of ours to wait for, and nothing says the app's backend will
    // tell (frozen, its messages locked): the wake, and the quiet notice now.
    NativeFake.appUp = true
    senderless()
    assertEquals(PushNotices.QUIET_CHANNEL, posted().single().channelId)
    assertEquals(1, WorkManager.getInstance(app).getWorkInfosForUniqueWork(PushWakeWorker.WORK).get().size)
    assertTrue(PushConnect.pending(app).isEmpty())
  }

  @Test fun aRunHandedOffToAHeldSessionShowsTheQuietNotice() {
    senderless()
    ConnectedService.holding = true
    try {
      run()
    } finally {
      ConnectedService.holding = false
    }
    assertEquals(PushNotices.QUIET_CHANNEL, posted().single().channelId)
  }

  @Test fun oneNotShownBesideAChatsNoticeDoesNotUseUpTheQuarterHour() {
    NativeFake.appUp = true
    var now = System.currentTimeMillis()
    ShellNotifications.clock = { now }
    try {
      // The session told of bob's message; the push for it names no chat and is not shown beside it.
      ShellNotifications.showLocked(app, "ann@x\u001fbob@x", "bob", PushNotices.newMessages(1), "ann@x", "bob@x", 1, ids = listOf("m1"))
      senderless()
      assertTrue(posted().none { it.channelId == PushNotices.QUIET_CHANNEL })
      // Minutes on another push, nothing told of it: its quiet notice goes up.
      now += 5 * 60_000L
      senderless()
      assertEquals(1, posted().count { it.channelId == PushNotices.QUIET_CHANNEL })
    } finally {
      ShellNotifications.clock = { System.currentTimeMillis() }
    }
  }

  private val roomsOn = """[{"jid":"team@muc.x","until":"","mentions":false,"all":true}]"""

  /** The app: messages opened over a stream the call tier brought up, a lock, and opened again over the same stream. */
  @Test fun roomsHeldAfterAnUnlockOverAKeptStream() {
    PushMutes.save(app, "ann@x", roomsOn)
    CallsShell.get(app)
    NativeFake.appUp = true
    var status = "unlocked"
    var answers = false
    NativeFake.reply = { m, n, _ -> when ("$m $n") { "storage status" -> """{"ok":"$status"}"""; "mam prefs" -> if (answers) """{"ok":$archiveRule}""" else """{"error":"no answer"}"""; else -> """{"ok":null}""" } }
    fun ev(n: String, j: String) { NativeCalls.onCallEvent(n, j); shadowOf(Looper.getMainLooper()).idle(); LiveNotices.drain() }
    ev(NativeCalls.CONN_UP, """{"acc":"ann@x","state":"connected"}""")
    status = "call"
    ev(NativeCalls.LOCKED, """{"reason":"main"}""")
    assertTrue("a line that says connected and answers nothing: not known to be left", RoomsHeld.doubt(app, "ann@x", System.currentTimeMillis()))
    RoomsHeld.opened(app, "")
    answers = true
    ev(NativeCalls.LOCKED, """{"reason":"main"}""")
    assertFalse("locked over a live line: left", RoomsHeld.doubt(app, "ann@x", System.currentTimeMillis()))
    status = "unlocked"
    // The stream is kept: libtacky says <Unlocked> and no second conn <State> connected.
    ev(NativeCalls.UNLOCKED, "{}")
    // The process dies with the messages open: the server holds the session, in its rooms.
    NativeFake.appUp = false
    senderless()
    callTier(listOf("ann@x"), walk("ann@x", ""))
    run()
    assertTrue("a room's message may be behind this push", posted().isNotEmpty())
  }

  @Test fun aMissedCallFoundInTheArchiveIsTold() {
    closedWell("ann@x")
    CallsShell.get(app)
    senderless()
    callTier(listOf("ann@x"), walk("ann@x", ""))
    var said = false
    NativeFake.onPoll = {
      if (!said && NativeFake.sent.any { "chatlist" in it }) {
        said = true
        NativeCalls.onCallEvent("Ended", """{"acc":"ann@x","sid":"s1","outcome":"missed","direction":"in","duration_ms":0,"video":0}""")
        shadowOf(Looper.getMainLooper()).idle()
      }
    }
    run()
    shadowOf(Looper.getMainLooper()).idle()
    assertTrue("something says a call was missed", posted().isNotEmpty())
  }

  @Test fun aQuietNoticeTakenDownDoesNotHoldBackTheNextOne() {
    closedWell("ann@x")
    senderless()
    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(35))
    assertEquals(1, posted().size)
    callTier(listOf("ann@x"), walk("ann@x", ""))
    run()
    assertTrue(posted().isEmpty())
    // A real message minutes later, and no network for its run.
    online(false)
    senderless()
    run()
    assertTrue("the second push is told of", posted().isNotEmpty())
  }

  @Test fun aPushDuringALongRunIsWatchedAfterIt() {
    closedWell("ann@x")
    senderless()
    callTier(listOf("ann@x"), walk("ann@x"))
    var came = false
    NativeFake.onPoll = {
      if (!came && NativeFake.frames.isEmpty() && NativeFake.sent.any { "chatlist" in it }) {
        came = true
        Thread.sleep(5)
        senderless()
        // The run is still at work 30 s on.
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(35))
        NativeFake.frames.add(caughtUp("ann@x"))
      }
    }
    run()
    assertEquals(1, PushConnect.pending(app).size)
    // The next run is put off by the system.
    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMinutes(10))
    assertTrue("the quiet notice after 30 s without a run", posted().isNotEmpty())
  }

  @Test fun aRoomsPushBesideAContactsMessage() {
    PushMutes.save(app, "ann@x", roomsOn)
    RoomsHeld.opened(app, "ann@x")
    CallsShell.get(app)
    senderless()
    senderless()
    callTier(listOf("ann@x"), walk("ann@x", ""))
    sealedOnce("ann@x", "bob@x")
    run()
    assertEquals("the contact's own, and the quiet one beside it", setOf(PushNotices.CHANNEL, PushNotices.QUIET_CHANNEL), posted().map { it.channelId }.toSet())
    assertNotNull(Robo.chat("ann@x\u001f"))
  }


  /** Run 1 finds a call given up and shows the quiet notice; run 2, for another push, finds nothing. */
  @Test fun aMissedCallsNoticeOutlivesTheNextPhantom() {
    closedWell("ann@x")
    CallsShell.get(app)
    senderless()
    callTier(listOf("ann@x"), walk("ann@x", ""))
    var said = false
    NativeFake.onPoll = {
      if (!said && NativeFake.sent.any { "chatlist" in it }) {
        said = true
        NativeCalls.onCallEvent("Ended", """{"acc":"ann@x","sid":"s1","outcome":"missed","direction":"in"}""")
      }
    }
    run()
    assertEquals(1, posted().size)
    NativeFake.onPoll = {}
    Thread.sleep(20)
    senderless()
    callTier(listOf("ann@x"), walk("ann@x", ""))
    run()
    assertTrue("nobody has seen the call yet", posted().isNotEmpty())
  }

  /** The same, the second push a contact's message. */
  @Test fun aMissedCallsNoticeOutlivesAContactsMessage() {
    closedWell("ann@x")
    CallsShell.get(app)
    senderless()
    callTier(listOf("ann@x"), walk("ann@x", ""))
    var said = false
    NativeFake.onPoll = {
      if (!said && NativeFake.sent.any { "chatlist" in it }) {
        said = true
        NativeCalls.onCallEvent("Ended", """{"acc":"ann@x","sid":"s1","outcome":"missed","direction":"in"}""")
      }
    }
    run()
    assertEquals(1, posted().size)
    Thread.sleep(20)
    NativeFake.sent.clear()
    senderless()
    callTier(listOf("ann@x"), walk("ann@x", ""))
    sealedOnce("ann@x", "bob@x")
    run()
    assertNotNull(Robo.chat("ann@x\u001fbob@x"))
    assertNotNull("the call's stands", Robo.chat("ann@x\u001f"))
  }

  /** The archive keeps nobody: a quiet notice swiped away, a second message five minutes on. */
  @Test fun afterASwipeTheNextOpenPushIsShown() {
    archiveRule = """{"default":"never","always":[],"never":[]}"""
    closedWell("ann@x")
    senderless()
    callTier(listOf("ann@x"), walk("ann@x", ""))
    run()
    assertEquals(1, posted().size)
    Robo.nm.cancelAll()
    senderless()
    callTier(listOf("ann@x"), walk("ann@x", ""))
    run()
    assertTrue("the second message", posted().isNotEmpty())
  }

  @Test fun aQuietNoticeNoWalkAnsweredForStandsUntilTheMessagesOpen() {
    closedWell("ann@x")
    CallsShell.get(app)
    // No network, as in Doze: nothing read the archive for it, and nothing will within a ring.
    online(false)
    senderless()
    run()
    assertEquals(1, posted().size)
    online(true)
    Thread.sleep(20)
    senderless()
    callTier(listOf("ann@x"), walk("ann@x", ""))
    run()
    assertEquals("it may be a call's", 1, posted().size)
    // The app opened at its PIN, the session up behind it: the call is not seen yet.
    var status = "call"
    NativeFake.appUp = true
    NativeFake.reply = { m, n, _ -> when ("$m $n") { "storage status" -> """{"ok":"$status"}"""; "conn bound_jid" -> """{"ok":"ann@x/phone"}"""; else -> """{"ok":null}""" } }
    fun ev(n: String, j: String) { NativeCalls.onCallEvent(n, j); shadowOf(Looper.getMainLooper()).idle(); LiveNotices.drain() }
    ev(NativeCalls.CONN_UP, """{"acc":"ann@x","state":"connected"}""")
    ShellNotifications.withdraw(app, "ann@x\u001f")
    assertEquals(1, posted().size)
    // The messages open: it goes, and the next phantom shows nothing.
    status = "unlocked"
    ev(NativeCalls.UNLOCKED, "{}")
    assertTrue(posted().isEmpty())
    NativeFake.appUp = false
    closedWell("ann@x")
    Thread.sleep(20)
    senderless()
    callTier(listOf("ann@x"), walk("ann@x", ""))
    run()
    assertTrue(posted().isEmpty())
  }

  /** `events` ("name" to its arguments) reach Kotlin as the backend's frames do, once the accounts are listed. */
  private fun heardOnce(vararg events: Pair<String, JSONObject>) {
    var said = false
    NativeFake.onPoll = {
      if (!said && NativeFake.sent.any { "chatlist" in it }) {
        said = true
        for ((name, args) in events) NativeCalls.onCallEvent(name, args.toString())
        shadowOf(Looper.getMainLooper()).idle()
      }
    }
  }

  private fun missed(sid: String, at: Long, acc: String = "ann@x", jid: String = "bob@x") =
    NativeCalls.MISSED to JSONObject().put("acc", acc).put("jid", jid).put("nick", "").put("sid", sid).put("reason", "retracted").put("video", false).put("timestamp", at * 1000)

  private fun ended(sid: String, acc: String = "ann@x") = "Ended" to JSONObject().put("acc", acc).put("sid", sid).put("outcome", "missed").put("direction", "in")

  private fun missedNotice() = posted().single { it.channelId == CallNotifier.CHANNEL_MISSED }

  @Test fun aMissedCallNamedInALockedRunIsTheNoticeAndNoQuietOneStandsBeside() {
    closedWell("ann@x")
    CallsShell.get(app)
    senderless()
    callTier(listOf("ann@x"), walk("ann@x", ""))
    val at = System.currentTimeMillis()
    heardOnce(missed("s1", at), ended("s1"))
    run()
    assertEquals(1, posted().size)
    assertEquals("Missed call", missedNotice().extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    assertFalse(UnrungCalls.stands(app, "ann@x"))
  }

  @Test fun aCallNobodyNamesKeepsTheQuietNoticeBesideANamedOne() {
    closedWell("ann@x")
    CallsShell.get(app)
    senderless()
    callTier(listOf("ann@x"), walk("ann@x", ""))
    heardOnce(missed("s1", System.currentTimeMillis()), ended("s1"), ended("s2"))
    run()
    assertEquals(setOf(CallNotifier.CHANNEL_MISSED, PushNotices.QUIET_CHANNEL), posted().map { it.channelId }.toSet())
    assertTrue(UnrungCalls.stands(app, "ann@x"))
  }

  @Test fun theQuietNoticeKeptForACallGoesOnceALaterRunNamesItAndStaysForAnother() {
    closedWell("ann@x")
    CallsShell.get(app)
    online(false)
    senderless()
    run()
    assertEquals(PushNotices.QUIET_CHANNEL, posted().single().channelId)
    online(true)
    val at = System.currentTimeMillis()
    // Another call, of an hour before: the push was not its.
    Thread.sleep(20)
    senderless()
    callTier(listOf("ann@x"), walk("ann@x", ""))
    heardOnce(missed("s0", at - 3_600_000))
    run()
    assertEquals(2, posted().size)
    // The one the push came for.
    Thread.sleep(20)
    senderless()
    callTier(listOf("ann@x"), walk("ann@x", ""))
    heardOnce(missed("s1", at))
    run()
    assertEquals(CallNotifier.CHANNEL_MISSED, posted().single().channelId)
    assertFalse(UnrungCalls.stands(app, "ann@x"))
  }

  @Test fun aPushLongBeforeTheWalkIsAnsweredByTheCallThatRangThen() {
    val now = System.currentTimeMillis()
    assertNull(UnrungCalls.answered(app, "ann@x", now, now - 300_000, now))
    UnrungCalls.named("Ann@x", "s1", now - 270_000)
    assertEquals(true, UnrungCalls.answered(app, "ann@x", now, now - 300_000, now))
    assertNull("a push after it", UnrungCalls.answered(app, "ann@x", now, now - 300_000, now, now - 200_000))
    assertNull("another account's", UnrungCalls.answered(app, "cid@x", now, now - 300_000, now))
  }

  @Test fun whatIsKeptOfACallGoesAsTheMessagesOpenAndABurstCountsFromItsFirstPush() {
    val now = System.currentTimeMillis()
    // One that rang by a push, and is then missed, was told by name.
    UnrungCalls.rang("s1")
    UnrungCalls.heard("Ended", JSONObject("""{"acc":"ann@x","sid":"s1","outcome":"missed"}"""), now)
    UnrungCalls.keep(app, now)
    assertEquals(true, UnrungCalls.answered(app, "ann@x", now, now, now + 2_000))
    UnrungCalls.heard("Ended", JSONObject("""{"acc":"ann@x","sid":"s2","outcome":"missed"}"""), now)
    // No push waited for it: kept all the same, for the next one.
    UnrungCalls.keep(app, now)
    assertEquals(false, UnrungCalls.answered(app, "Ann@x", now + 9, now + 9, now + 10))
    assertTrue(UnrungCalls.stands(app, "ann@x"))
    UnrungCalls.forgetAccount(app, "ann@x")
    assertNull(UnrungCalls.answered(app, "ann@x", now + 9, now, now + 51_000))
    assertNull("no walk", UnrungCalls.answered(app, "ann@x", now + 9, now, null))
    // A call at the start of a burst, and a push FCM held back.
    val push = PushNotices.fromOpen(JSONObject().put("acc", "ann@x").put("title", "another.im"))
    PushConnect.remember(app, push, true, now - 90_000)
    PushConnect.remember(app, push, true, now)
    assertEquals(now - 90_000, PushConnect.pending(app).single().first)
    PushConnect.take(app, Long.MAX_VALUE)
    PushConnect.remember(app, push, true, now, sentAt = now - 70_000)
    assertEquals(now - 70_000 to now, PushConnect.pending(app).single().let { it.first to it.at })
  }

  /** The run starts two minutes after the push: a call given up by then gives no event at all (calls.tcl ObserveArchive, past the ring). */
  @Test fun aRunLaterThanARingCannotRuleOutACall() {
    closedWell("ann@x")
    PushConnect.remember(app, PushNotices.fromOpen(JSONObject().put("acc", "ann@x").put("title", "another.im").put("body", "New message (ann@x)")), true, System.currentTimeMillis() - 120_000)
    callTier(listOf("ann@x"), walk("ann@x", ""))
    run()
    assertTrue("may have been a call", posted().isNotEmpty())
  }
}
