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
