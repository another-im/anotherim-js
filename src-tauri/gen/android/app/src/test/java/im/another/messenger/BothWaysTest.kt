package im.another.messenger

import android.app.Notification
import android.content.Context
import android.os.Looper
import androidx.work.Configuration
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.testing.WorkManagerTestInitHelper
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowPowerManager

/*
 * "Use push" and "Stay connected" both on (2026-12-24): a push that comes
 * while the service's own session holds the connection -- alive, asleep
 * with the phone, or its socket dead -- is one notice with what the session
 * tells, and starts no second backend. The session is HeadlessSession's as
 * the service runs it, over NativeFake.
 */
@RunWith(RobolectricTestRunner::class)
class BothWaysTest {
  private val app get() = Robo.app
  private val pushed = """{"acc":"ann@x","jid":"bob@x","title":"bob@x","body":"1 new message","count":1,"ids":["m1","A1"],"t":0}"""

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
    for (f in listOf("push_connect", "push_stamps", "push_mutes")) app.getSharedPreferences(f, Context.MODE_PRIVATE).edit().clear().commit()
    WorkManagerTestInitHelper.initializeTestWorkManager(app, Configuration.Builder().setExecutor { }.build())
    ShadowPowerManager.clearWakeLocks()
    ConnectedService.holding = true
  }

  @After fun tearDown() {
    ConnectedService.holding = false
  }

  private fun push(summary: String = pushed) {
    NativeFake.opened = summary
    PushServiceImpl.deliver(app, byteArrayOf(1), fcm = true)
    shadowOf(Looper.getMainLooper()).idle()
  }

  /** The held session's word for the same message, in the call tier: `notify <Sealed>`. */
  private fun session(id: String = "m1", archive: String = "A1") {
    SealedNotices.show(
      app,
      JSONObject().put("acc", "ann@x").put("chat", "bob@x").put("kind", "chat").put("id", id).put("server_id", archive)
        .put("timestamp", System.currentTimeMillis() * 1000),
    )
    shadowOf(Looper.getMainLooper()).idle()
  }

  private fun bob(): Notification? = Robo.chat("ann@x\u001fbob@x")
  private fun quiet(n: Notification?) = n!!.flags and Notification.FLAG_ONLY_ALERT_ONCE != 0
  private fun chats() = Robo.notices().filterValues { it.flags and Notification.FLAG_GROUP_SUMMARY == 0 }
  private fun looked() = NativeFake.requests.count { it == "conn network_changed {}" }

  /** No run, no wake: the held session is the backend, and no expedited quota is spent. */
  private fun noJobs() {
    for (w in listOf(PushConnectWorker.WORK, PushConnectWorker.WORK_CATCH_UP, PushWakeWorker.WORK)) {
      assertTrue(w, WorkManager.getInstance(app).getWorkInfosForUniqueWork(w).get().none { it.state != WorkInfo.State.CANCELLED })
    }
    assertTrue(PushConnect.pending(app).isEmpty())
    assertEquals(0, NativeFake.attached)
  }

  // Alive: the message comes live, and the server pushed it all the same.
  @Test fun aliveTheSessionTellsFirstAndThePushAddsNothing() {
    session()
    val told = bob()
    assertNotNull(told)
    push()
    assertEquals(1, chats().size)
    assertSame("not posted again, so no second sound", told, bob())
    noJobs()
    // Swiped away, a late push for it does not put it back.
    ShellNotifications.withdraw(app, "ann@x\u001fbob@x")
    push()
    assertNull(bob())
  }

  @Test fun alivePushFirstTheSessionsWordIsTheSameNotice() {
    push()
    assertEquals(1, chats().size)
    assertTrue("the push rings", !quiet(bob()))
    session()
    assertEquals(1, chats().size)
    assertTrue("the session's word does not ring again", quiet(bob()))
    noJobs()
  }

  // Asleep: the phone's CPU slept over the socket. The push is what rings; the session is
  // told to look, held awake for its answer, and then tells of the same message quietly.
  @Test fun asleepThePushRingsAndTheSessionIsHeldAwakeToLook() {
    push()
    Shell.waitFor("the held session told to look") { looked() == 1 }
    assertTrue(ShadowPowerManager.getLatestWakeLock()!!.isHeld)
    assertTrue(!quiet(bob()))
    session()
    assertEquals(1, chats().size)
    assertTrue(quiet(bob()))
    noJobs()
  }

  // Dead: the server gave the session up. Each push rings for its own message, the first has the
  // socket replaced, and what the new session fetches is told no second time.
  @Test fun deadEachMessageIsOneNoticeAndTheSocketIsReplacedOnce() {
    push()
    push("""{"acc":"ann@x","jid":"eve@x","title":"eve","body":"1 new message","count":1,"ids":["m2","A2"],"t":0}""")
    Shell.waitFor("the held session told to look") { looked() >= 1 }
    assertEquals("once a minute at most", 1, looked())
    assertEquals(2, chats().size)
    session()
    assertEquals(2, chats().size)
    assertTrue(quiet(bob()))
    noJobs()
  }

  // A push that names no chat: the quiet notice at once, which the session's own takes down.
  @Test fun aPushNamingNoChatIsTheQuietNoticeUntilTheSessionTells() {
    val senderless = """{"acc":"ann@x","jid":"","chat":"","kind":"alert","title":"another.im","body":"New message (ann@x)","count":1}"""
    push(senderless)
    assertEquals(PushNotices.QUIET_CHANNEL, chats().values.single().channelId)
    noJobs()
    session()
    assertEquals(1, chats().size)
    assertNotNull(bob())
    // The other way about: told by the session, the push shows nothing.
    push(senderless)
    assertEquals(1, chats().size)
  }

  // FCM dropped what it held: the held session looks, no run.
  @Test fun droppedMessagesHaveTheHeldSessionLook() {
    PushServiceImpl.missed(app)
    Shell.waitFor("the held session told to look") { looked() == 1 }
    noJobs()
  }

  // -- "Stay connected" refused by the system: its catch-up is ordinary work ---------

  @Test fun theCatchUpRunsInAChainOfItsOwnAndLeavesTheExpeditedQuotaToPushes() {
    ConnectedService.holding = false
    ConnectedService.prefs(app).edit().putBoolean(Background.KEY_SERVICE, true).commit()
    try {
      (androidx.work.testing.TestListenableWorkerBuilder.from(app, CatchUpWorker::class.java).build() as CatchUpWorker).doWork()
      assertEquals(1, WorkManager.getInstance(app).getWorkInfosForUniqueWork(PushConnectWorker.WORK_CATCH_UP).get().size)
      assertTrue(WorkManager.getInstance(app).getWorkInfosForUniqueWork(PushConnectWorker.WORK).get().isEmpty())
      // A push meanwhile queues its own, not behind it.
      push()
      assertEquals(1, WorkManager.getInstance(app).getWorkInfosForUniqueWork(PushConnectWorker.WORK).get().size)
    } finally {
      ConnectedService.prefs(app).edit().clear().commit()
    }
  }

  @Test fun aRunThatFindsTheOtherChainsGoingWaitsForIt() {
    ConnectedService.holding = false
    push()
    Robo.setStatic(PushConnectWorker::class.java, "running", true)
    try {
      val worker = androidx.work.testing.TestListenableWorkerBuilder.from(app, PushConnectWorker::class.java).build() as PushConnectWorker
      assertEquals(androidx.work.ListenableWorker.Result.retry(), worker.doWork())
      assertEquals("the push is kept for it", 1, PushConnect.pending(app).size)
      assertEquals(0, NativeFake.attached)
    } finally {
      PushConnectWorker.forget()
    }
  }
}
