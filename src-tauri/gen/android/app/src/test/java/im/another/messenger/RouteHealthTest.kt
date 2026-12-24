package im.another.messenger

import android.app.Notification
import android.app.Service
import android.content.Context
import android.os.Looper
import androidx.work.Configuration
import androidx.work.WorkInfo
import androidx.work.WorkManager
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
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.unifiedpush.android.connector.data.PushMessage

/*
 * A push route that dies or never worked is noticed (push review H7, H8,
 * H9, M15, NL2, NL7): FCM's dropped messages start a catch-up run, a
 * "Stay connected" the system will not restart says so and catches up
 * periodically, the last push heard is in the status the page reads, a
 * push that does not decrypt still says something and has the app
 * register again, and a push pokes the held session.
 */
@RunWith(RobolectricTestRunner::class)
class RouteHealthTest {
  private val app get() = Robo.app

  // The plain JVM tests that may run next read NoticeWords.current: never this run's Resources.
  @After fun leaveEnglish() {
    NoticeWords.current = NoticeWords.English
  }

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
    PushServiceImpl.prefs(app).edit().clear().commit()
    PushServiceImpl.choicePrefs(app).edit().clear().commit()
    ConnectedService.prefs(app).edit().clear().commit()
    app.getSharedPreferences("push_connect", Context.MODE_PRIVATE).edit().clear().commit()
    WorkManagerTestInitHelper.initializeTestWorkManager(app, Configuration.Builder().setExecutor { }.build())
  }

  private fun runs() = WorkManager.getInstance(app).getWorkInfosForUniqueWork(PushConnectWorker.WORK).get()
  private fun wakes() = WorkManager.getInstance(app).getWorkInfosForUniqueWork(PushWakeWorker.WORK).get()
  private fun catchUps() = WorkManager.getInstance(app).getWorkInfosForUniqueWork(CatchUpWorker.WORK).get().filter { it.state != WorkInfo.State.CANCELLED }
  private fun disconnected(): Notification? = Robo.notices()[Background.DISCONNECTED_ID]

  // -- H7: FCM dropped what it held ------------------------------------------------------

  @Test fun messagesFcmDroppedStartACatchUpRun() {
    PushServiceImpl.missed(app)
    assertEquals(1, runs().size)
    assertTrue(PushConnect.catchUpWanted(app))
    // With the app's backend up out of sight: that one is woken instead.
    WorkManager.getInstance(app).cancelAllWork().result.get()
    WorkManager.getInstance(app).pruneWork().result.get()
    PushConnectWorker.forget()
    NativeFake.appUp = true
    PushServiceImpl.missed(app)
    assertEquals(1, wakes().size)
    assertTrue(runs().isEmpty())
  }

  @Test fun aCatchUpRunConnectsWithNoPushKeptAndIsThenDone() {
    val cm = app.getSystemService(android.net.ConnectivityManager::class.java)
    val caps = org.robolectric.shadows.ShadowNetworkCapabilities.newInstance()
    shadowOf(caps).addCapability(android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET)
    shadowOf(cm).setNetworkCapabilities(cm.activeNetwork, caps)
    PushConnect.wantCatchUp(app, true)
    NativeFake.onSend = { text ->
      val f = JSONArray(text)
      val token = f.optString(3)
      val r = { d: Any? -> JSONArray().put("result").put(token).put(d ?: JSONObject.NULL).toString() }
      when (f.getString(0) + " " + f.getString(1)) {
        "storage info" -> NativeFake.frames.add(r(JSONObject().put("status", "unlocked").put("split", false)))
        "storage status" -> NativeFake.frames.add(r("unlocked"))
        "account list" -> NativeFake.frames.add(r(JSONArray().put("ann@x")))
        "chatlist get" -> {
          NativeFake.frames.add(r(JSONArray()))
          NativeFake.frames.add(JSONArray().put("event").put("conn").put("<State>").put(JSONObject().put("acc", "ann@x").put("state", "connected")).toString())
          NativeFake.frames.add(JSONArray().put("event").put("message").put("<CatchupDone>").put(JSONObject().put("acc", "ann@x").put("jid", "")).toString())
        }
      }
    }
    (androidx.work.testing.TestListenableWorkerBuilder.from(app, PushConnectWorker::class.java).build() as PushConnectWorker).doWork()
    assertEquals(1, NativeFake.attached)
    assertFalse(PushConnect.catchUpWanted(app))
    // Nothing was pushed: nothing to show.
    assertTrue(Robo.notices().isEmpty())
  }

  // -- H8 / NL7: "Stay connected" that cannot go on -------------------------------------

  @Test fun aRefusedRestartSaysDisconnectedAndCatchesUpPeriodically() {
    ConnectedService.prefs(app).edit().putBoolean(Background.KEY_SERVICE, true).commit()
    ConnectedService.foreground = { _, _ -> throw IllegalStateException("startForegroundService() not allowed") }
    val c = Robolectric.buildService(ConnectedService::class.java).create()
    assertEquals(Service.START_NOT_STICKY, c.get().onStartCommand(null, 0, 1))
    val n = disconnected()
    assertNotNull("a visible notice", n)
    assertEquals(app.getString(R.string.disconnected_title), n!!.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
    assertNotNull("its tap opens the app", n.contentIntent)
    assertEquals(1, catchUps().size)
    // The next start that works takes both down.
    ConnectedService.foreground = ConnectedService.FOREGROUND
    ConnectedService.runner = { }
    assertEquals(Service.START_STICKY, Robolectric.buildService(ConnectedService::class.java).create().get().onStartCommand(null, 0, 2))
    assertNull(disconnected())
    assertTrue(catchUps().isEmpty())
  }

  @Test fun theSwitchOffEndsTheCatchUpAndTheNotice() {
    ConnectedService.prefs(app).edit().putBoolean(Background.KEY_SERVICE, true).commit()
    ConnectedService.refused(app)
    assertEquals(1, catchUps().size)
    ConnectedService.set(app, false)
    assertTrue(catchUps().isEmpty())
    assertNull(disconnected())
  }

  @Test fun aSessionTheStoreEndsSaysDisconnected() {
    // A strict passphrase: this device cannot open the store alone (NL7).
    ConnectedService.prefs(app).edit().putBoolean(Background.KEY_SERVICE, true).commit()
    PushConnect.unlock = { null }
    NativeFake.onSend = { text ->
      val f = JSONArray(text)
      val token = f.optString(3)
      val r = { d: Any? -> JSONArray().put("result").put(token).put(d ?: JSONObject.NULL).toString() }
      when (f.getString(0) + " " + f.getString(1)) {
        "storage info" -> NativeFake.frames.add(r(JSONObject().put("status", "locked").put("split", false)))
        "storage status" -> NativeFake.frames.add(r("locked"))
      }
    }
    ConnectedService.runner = { body -> body() }
    try {
      Robolectric.buildService(ConnectedService::class.java).create().get().onStartCommand(null, 0, 1)
      shadowOf(Looper.getMainLooper()).idle()
      assertNotNull(disconnected())
    } finally {
      PushConnect.unlock = { DeviceUnlock.args(it) }
    }
  }

  // -- NL2: a push pokes the held session --------------------------------------------------

  @Test fun aPushPokesTheHeldSession() {
    ConnectedService.holding = true
    NativeFake.opened = JSONObject().put("acc", "ann@x").put("jid", "bob@x").put("count", 1).toString()
    PushServiceImpl.deliver(app, byteArrayOf(1))
    Shell.waitFor("the held backend told to look") { NativeFake.requests.contains("conn network_changed {}") }
  }

  // -- H9: the last push heard --------------------------------------------------------------

  @Test fun theLastPushHeardIsInTheStatus() {
    assertEquals(0L, PushServiceImpl.status(app).optLong("last_push"))
    val before = System.currentTimeMillis()
    NativeFake.opened = JSONObject().put("acc", "ann@x").put("jid", "bob@x").put("count", 1).toString()
    Robolectric.buildService(PushServiceImpl::class.java).create().get().onMessage(PushMessage(byteArrayOf(1), true), "default")
    assertTrue(PushServiceImpl.status(app).optLong("last_push") >= before)
  }

  // -- M15: a push that does not decrypt -------------------------------------------------------

  @Test fun aPushThatDoesNotDecryptSaysSomethingQuietlyCatchesUpAndRegistersAgain() {
    val s = Shell()
    s.controller.pause().stop()
    MainActivity.inFront = false
    Robolectric.buildService(PushServiceImpl::class.java).create().get().onMessage(PushMessage(byteArrayOf(1), false), "default")
    val n = Robo.notices().values.single { it.channelId == PushNotices.QUIET_CHANNEL }
    assertEquals(NoticeWords.current.newMessage(), n.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    // The page registers every account again.
    assertTrue(s.page.calls("__anotherPushChanged").isNotEmpty())
    // A second within the hour: nothing more.
    Robo.nm.cancelAll()
    Robolectric.buildService(PushServiceImpl::class.java).create().get().onMessage(PushMessage(byteArrayOf(1), false), "default")
    assertTrue(Robo.notices().isEmpty())
  }

  @Test fun everyPushThatDoesNotDecryptCatchesUpThoughItSaysSoOnceAnHour() {
    // Each one may be a message: the notice and the registration are once an hour, the catch-up is not.
    val service = Robolectric.buildService(PushServiceImpl::class.java).create().get()
    service.onMessage(PushMessage(byteArrayOf(1), false), "default")
    assertEquals(1, runs().size)
    // That run done and gone; the next push that does not decrypt, minutes on.
    WorkManager.getInstance(app).cancelAllWork().result.get()
    WorkManager.getInstance(app).pruneWork().result.get()
    PushConnectWorker.forget()
    PushConnect.wantCatchUp(app, false)
    service.onMessage(PushMessage(byteArrayOf(1), false), "default")
    assertEquals(1, runs().size)
    assertTrue(PushConnect.catchUpWanted(app))
  }

  @Test fun aPushThatDoesNotDecryptWithNoPageLeavesTheRegistrationToTheNextStart() {
    Robolectric.buildService(PushServiceImpl::class.java).create().get().onMessage(PushMessage(byteArrayOf(1), false), "default")
    assertTrue(PushServiceImpl.status(app).optBoolean("reregister"))
    assertEquals(1, runs().size)
    // The page's next register clears it.
    PushServiceImpl.register(app, "BKEY")
    assertFalse(PushServiceImpl.status(app).optBoolean("reregister"))
  }
}
