package im.another.messenger

import android.app.AlarmManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Looper
import android.os.PowerManager
import org.json.JSONArray
import org.json.JSONObject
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
import org.robolectric.shadows.ShadowPowerManager
import java.util.concurrent.TimeUnit

/*
 * "Stay connected" without the activity:
 * back after a reboot, an update and the system's restart of the sticky
 * service, connected through the headless backend's session while no
 * activity is up, and poked by the keepalive alarm while it
 * runs. The backend is NativeFake's.
 */
@RunWith(RobolectricTestRunner::class)
class StayConnectedTest {
  private val app get() = Robo.app
  private val am get() = app.getSystemService(Context.ALARM_SERVICE) as AlarmManager

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
    ConnectedService.prefs(app).edit().clear().commit()
    app.getSharedPreferences("push_connect", Context.MODE_PRIVATE).edit().clear().commit()
    KeepaliveReceiver.clock = { 1_000L }
  }

  private fun want(on: Boolean) {
    ConnectedService.prefs(app).edit().putBoolean(Background.KEY_SERVICE, on).commit()
  }

  private fun broadcast(action: String) = BootReceiver().onReceive(app, Intent(action))

  private fun startedService(): Intent? = shadowOf(app).nextStartedService

  private fun result(token: String, data: Any?) = JSONArray().put("result").put(token).put(data ?: JSONObject.NULL).toString()

  /** libtacky as far as the session's first questions: the store open, `accounts` the enabled ones. */
  private fun backend(accounts: JSONArray) {
    NativeFake.onSend = { text ->
      val f = JSONArray(text)
      val token = f.optString(3)
      when (f.getString(0) + " " + f.getString(1)) {
        "storage info" -> NativeFake.frames.add(result(token, JSONObject().put("status", "unlocked").put("split", false)))
        "storage status" -> NativeFake.frames.add(result(token, "unlocked"))
        "account list" -> NativeFake.frames.add(result(token, accounts))
        "chatlist get" -> NativeFake.frames.add(result(token, JSONArray()))
      }
    }
  }

  // -- the boot and update receiver ------------------------------------------------------

  @Test fun aRebootStartsTheServiceWhenTheUserAskedForIt() {
    want(true)
    broadcast(Intent.ACTION_BOOT_COMPLETED)
    assertEquals(ConnectedService::class.java.name, startedService()?.component?.className)
  }

  @Test fun anUpdateStartsTheServiceWhenTheUserAskedForIt() {
    want(true)
    broadcast(Intent.ACTION_MY_PACKAGE_REPLACED)
    assertEquals(ConnectedService::class.java.name, startedService()?.component?.className)
  }

  @Test fun nothingStartsWhenNotAskedForOrForAnotherBroadcast() {
    broadcast(Intent.ACTION_BOOT_COMPLETED)
    assertNull(startedService())
    want(true)
    broadcast(Intent.ACTION_LOCKED_BOOT_COMPLETED)
    BootReceiver().onReceive(app, null)
    assertNull(startedService())
  }

  @Test fun theReceiversAreDeclaredNotExported() {
    val pm = app.packageManager
    for (cls in listOf(BootReceiver::class.java, KeepaliveReceiver::class.java)) {
      val info = pm.getReceiverInfo(android.content.ComponentName(app, cls), 0)
      assertFalse(cls.simpleName, info.exported)
    }
    val boot = pm.queryBroadcastReceivers(Intent(Intent.ACTION_BOOT_COMPLETED).setPackage(app.packageName), 0)
    assertTrue(boot.any { it.activityInfo.name == BootReceiver::class.java.name })
    val replaced = pm.queryBroadcastReceivers(Intent(Intent.ACTION_MY_PACKAGE_REPLACED).setPackage(app.packageName), 0)
    assertTrue(replaced.any { it.activityInfo.name == BootReceiver::class.java.name })
  }

  /** Issue #278: into the foreground first, as the system wants of every start, then gone. */
  @Test fun switchedOffBeforeItCameUpTheServiceStopsItself() {
    var sessions = 0
    ConnectedService.runner = { sessions++ }
    want(false)
    val c = Robolectric.buildService(ConnectedService::class.java).create()
    assertEquals(Service.START_NOT_STICKY, c.get().onStartCommand(Intent(app, ConnectedService::class.java), 0, 1))
    assertNotNull(shadowOf(c.get()).lastForegroundNotification)
    assertTrue(shadowOf(c.get()).isStoppedBySelf)
    assertFalse(ConnectedService.running)
    assertEquals(0, sessions)
  }

  // -- the system's restart --------------------------------------------------------------

  @Test fun theSystemsRestartGoesOnWhileWantedAndConnectsHeadless() {
    want(true)
    var sessions = 0
    ConnectedService.runner = { sessions++ }
    val c = Robolectric.buildService(ConnectedService::class.java).create()
    assertEquals(Service.START_STICKY, c.get().onStartCommand(null, 0, 1))
    assertTrue(ConnectedService.running)
    assertFalse(shadowOf(c.get()).isStoppedBySelf)
    assertNotNull(shadowOf(c.get()).lastForegroundNotification)
    assertEquals("no activity, no backend: the service's own session", 1, sessions)
    assertTrue(ConnectedService.holding)
    // A second start while it holds one makes no second session.
    c.get().onStartCommand(Intent(app, ConnectedService::class.java), 0, 2)
    assertEquals(1, sessions)
    c.destroy()
    assertFalse(ConnectedService.running)
    assertFalse(ConnectedService.holding)
  }

  @Test fun withTheAppsBackendUpTheServiceOnlyKeepsTheProcess() {
    want(true)
    NativeFake.appUp = true
    var sessions = 0
    ConnectedService.runner = { sessions++ }
    val c = Robolectric.buildService(ConnectedService::class.java).create()
    assertEquals(Service.START_STICKY, c.get().onStartCommand(Intent(app, ConnectedService::class.java), 0, 1))
    assertEquals(0, sessions)
    assertFalse(ConnectedService.holding)
  }

  @Test fun aSessionThatCannotGoOnStopsTheService() {
    // No enabled account: nothing to keep connected, so the notice that
    // says "connected" goes with the session.
    want(true)
    backend(JSONArray())
    ConnectedService.runner = { body -> body() }
    val c = Robolectric.buildService(ConnectedService::class.java).create()
    assertEquals(Service.START_STICKY, c.get().onStartCommand(null, 0, 1))
    assertEquals(1, NativeFake.stopped)
    assertEquals(1, NativeFake.attached)
    assertFalse(ConnectedService.holding)
    shadowOf(Looper.getMainLooper()).idle()
    assertTrue(shadowOf(c.get()).isStoppedBySelf)
    assertTrue("the network callback is the session's too", NetworkWatch.watching)
  }

  @Test fun theAppAdoptingTheSessionLeavesTheBackendAndTheServiceUp() {
    want(true)
    backend(JSONArray().put("ann@x"))
    NativeFake.adopted = true
    ConnectedService.runner = { body -> body() }
    val c = Robolectric.buildService(ConnectedService::class.java).create()
    c.get().onStartCommand(null, 0, 1)
    shadowOf(Looper.getMainLooper()).idle()
    assertEquals(0, NativeFake.stopped)
    assertFalse(shadowOf(c.get()).isStoppedBySelf)
    assertFalse(ConnectedService.holding)
  }

  @Test fun theSessionIsHeldUntilTheServiceStops() {
    want(true)
    backend(JSONArray().put("ann@x"))
    // Far past a push run's budget: the held session does not end on it.
    ConnectedService.runner = { body -> Thread(body, "test-connected").also { it.isDaemon = true; t = it }.start() }
    val c = Robolectric.buildService(ConnectedService::class.java).create()
    c.get().onStartCommand(null, 0, 1)
    val deadline = System.currentTimeMillis() + 5_000
    while (NativeFake.sent.none { it.contains("chatlist") } && System.currentTimeMillis() < deadline) Thread.sleep(10)
    assertTrue(NativeFake.sent.any { it.contains("chatlist") })
    Thread.sleep(300)
    assertTrue(t!!.isAlive)
    assertEquals(0, NativeFake.stopped)
    // Nobody is looking, said before anything else and never taken back here.
    assertEquals("""["conn","set_active",{"active":0}]""", NativeFake.sent.first())
    assertEquals(1, NativeFake.sent.count { it.contains("set_active") })
    c.destroy()
    t!!.join(TimeUnit.SECONDS.toMillis(5))
    assertFalse(t!!.isAlive)
    assertEquals("stopped with the service", 1, NativeFake.stopped)
  }

  private var t: Thread? = null

  @Test fun aBackendAPushRunHoldsIsWaitedFor() {
    want(true)
    backend(JSONArray())
    NativeFake.startError = "a headless backend is running already"
    var polls = 0
    NativeFake.onPoll = { polls++ }
    ConnectedService.runner = { body -> Thread(body, "test-connected").also { it.isDaemon = true; t = it }.start() }
    val c = Robolectric.buildService(ConnectedService::class.java).create()
    c.get().onStartCommand(null, 0, 1)
    Thread.sleep(200)
    assertTrue("still waiting for the store", t!!.isAlive)
    assertEquals(0, polls)
    c.destroy()
    t!!.join(TimeUnit.SECONDS.toMillis(Background.BEGIN_RETRY_MS / 1000 + 5))
    assertFalse(t!!.isAlive)
    assertEquals(0, NativeFake.stopped)
  }

  @Test fun aPushRunLeavesTheBackendToTheHeldSession() {
    ConnectedService.holding = true
    val push = PushNotices.fromOpen(JSONObject().put("acc", "ann@x").put("jid", "bob@x").put("count", 1))
    PushConnect.remember(app, push, false, System.currentTimeMillis() - 1, shown = true)
    val worker = androidx.work.testing.TestListenableWorkerBuilder.from(app, PushConnectWorker::class.java).build() as PushConnectWorker
    worker.doWork()
    assertEquals("no second backend", 0, NativeFake.attached)
    assertTrue(NativeFake.sent.isEmpty())
    assertTrue(PushConnect.pending(app).isEmpty())
  }

  // -- the keepalive alarm ---------------------------------------------------------------

  @Test fun theServiceSetsTheKeepaliveAndItsStopCancelsIt() {
    want(true)
    val c = Robolectric.buildService(ConnectedService::class.java).create()
    c.get().onStartCommand(Intent(app, ConnectedService::class.java), 0, 1)
    val alarm = shadowOf(am).peekNextScheduledAlarm()!!
    assertEquals(AlarmManager.ELAPSED_REALTIME_WAKEUP, alarm.type)
    assertEquals(1_000L + Background.KEEPALIVE_MS, alarm.triggerAtMs)
    assertTrue("allowed while idle", alarm.isAllowWhileIdle)
    assertEquals("one alarm, not a repeating one", 0L, alarm.intervalMs)
    assertEquals(1, shadowOf(am).scheduledAlarms.size)
    c.destroy()
    assertTrue(shadowOf(am).scheduledAlarms.isEmpty())
  }

  @Test fun aPokeProbesTheStreamsHoldsAShortWakeLockAndSetsTheNext() {
    ConnectedService.running = true
    ShadowPowerManager.clearWakeLocks()
    KeepaliveReceiver().onReceive(app, Intent(KeepaliveReceiver.ACTION))
    waitForRequests(1)
    assertEquals(listOf("conn network_changed {}"), NativeFake.requests)
    val lock = ShadowPowerManager.getLatestWakeLock()!!
    assertTrue(lock.isHeld)
    assertFalse(shadowOf(lock).isReferenceCounted)
    assertEquals(1_000L + Background.KEEPALIVE_MS, shadowOf(am).peekNextScheduledAlarm()!!.triggerAtMs)
  }

  @Test fun aPokeWithTheServiceGoneDoesNothingAndSetsNoMore() {
    KeepaliveReceiver().onReceive(app, Intent(KeepaliveReceiver.ACTION))
    Thread.sleep(100)
    assertTrue(NativeFake.requests.isEmpty())
    assertNull(ShadowPowerManager.getLatestWakeLock()?.takeIf { it.isHeld })
    assertTrue(shadowOf(am).scheduledAlarms.isEmpty())
  }

  @Test fun offlineThePokeWaitsForTheNetworkButTheChainGoesOn() {
    ConnectedService.running = true
    Robo.setStatic(NetworkWatch::class.java, "watching", true)
    // NetworkWatch's word: no network (a new state says offline until told).
    assertFalse(NetworkWatch.online)
    KeepaliveReceiver().onReceive(app, Intent(KeepaliveReceiver.ACTION))
    Thread.sleep(100)
    assertTrue(NativeFake.requests.isEmpty())
    assertNotNull(shadowOf(am).peekNextScheduledAlarm())
  }

  private fun waitForRequests(n: Int) {
    val deadline = System.currentTimeMillis() + 5_000
    while (NativeFake.requests.size < n && System.currentTimeMillis() < deadline) Thread.sleep(10)
  }

  @Test fun aStartTheSystemRefusesIsNoCrash() {
    want(true)
    val refusing = object : android.content.ContextWrapper(app) {
      override fun startForegroundService(service: Intent?) = throw IllegalStateException("startForegroundService() not allowed")
    }
    ConnectedService.onResume(refusing)
    ConnectedService.set(refusing, true)
    // The next resume starts it.
    ConnectedService.onResume(app)
    assertNotNull(startedService())
  }
}
