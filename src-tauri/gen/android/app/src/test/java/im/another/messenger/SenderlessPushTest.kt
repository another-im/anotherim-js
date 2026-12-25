package im.another.messenger

import android.app.Notification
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

  @Test fun aFailedRunShowsOneQuietNoticeAndNoneAgainWithinAQuarterOfAnHour() {
    online(false)
    senderless()
    run()
    val n = posted().single()
    assertEquals(PushNotices.QUIET_CHANNEL, n.channelId)
    Robo.nm.cancelAll()
    senderless()
    run()
    assertTrue(posted().isEmpty())
    // Another account's is its own.
    senderless("cid@x")
    run()
    assertEquals(1, posted().size)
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
    // Though a room's push could not be ruled out: the chat's own notice says that something came.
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
      assertEquals(why, PushConnect.Sealed.SHOW, run.sealedRun(p, 0, rooms = false))
      // Told of by its chat's notice all the same.
      assertEquals(why, PushConnect.Sealed.TOLD, run.sealedRun(p, 1_500, rooms = false))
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
    fun of(at: Long, posted: Long) = run.sealedRun(PushConnect.Pending("ann@x\u001f", "ann@x", "", "", "", 1, true, at), posted, rooms = false)
    assertEquals(PushConnect.Sealed.NOTHING, of(1_900, 0))
    assertEquals(PushConnect.Sealed.AGAIN, of(2_000, 0))
    assertEquals(PushConnect.Sealed.AGAIN, of(2_500, 0))
    // Another message's notice, up before this push came, is not its answer.
    assertEquals(PushConnect.Sealed.AGAIN, of(2_500, 2_400))
    assertEquals(PushConnect.Sealed.TOLD, of(2_500, 2_600))
    assertEquals(PushConnect.Sealed.TOLD, of(900, 2_400))
    // One of an earlier run is none.
    assertEquals(PushConnect.Sealed.NOTHING, of(900, 950))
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
}
