package im.another.messenger

import android.Manifest
import android.app.AlarmManager
import android.app.KeyguardManager
import android.app.Notification
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.TextView
import java.io.File
import java.time.Duration
import java.util.Base64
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
import org.robolectric.android.controller.ActivityController

/*
 * The messages close an hour after the phone's lock (LockHour, DeviceLock):
 * within it nothing closes and nothing reloads, the hour is counted through
 * the phone's sleep and looked at before anything is read, what must close
 * at once still does, and a call answered meanwhile stays on the native
 * screen, from which nothing of the app is reached.
 */
@RunWith(RobolectricTestRunner::class)
class LockHourTest {
  private val app get() = Robo.app
  private val keyguard get() = shadowOf(app.getSystemService(KeyguardManager::class.java))
  private val shell get() = CallsShell.get(app)
  private val key = CallCoordinator.ringKey("ann@x", "bob@x")
  private val chat = "ann@x\u001fbob@x"

  @Volatile private var status = "unlocked"
  @Volatile private var now = 1_000_000L
  private val k2 = ByteArray(32) { (it * 5 + 3).toByte() }
  private val k2b64 = Base64.getEncoder().encodeToString(k2)
  private val probe = Probe()
  private val sealer = DeviceUnlock.sealer

  private class Probe : EnrolmentProbe.Keys {
    @Volatile var intact = true
    override fun intact() = intact
    override fun make(context: Context): Boolean {
      intact = true
      return true
    }
    override fun drop() {
      intact = false
    }
  }

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
    FakeAndroidKeyStore.install()
    EnrolmentProbe.keys = probe
    LockHour.clock = { now }
    keyguard.setIsDeviceSecure(true)
    NativeFake.reply = { module, method, args ->
      when ("$module $method") {
        "storage status" -> """{"ok":"$status"}"""
        "storage info" -> """{"ok":{"status":"$status","split":true}}"""
        "storage close_main" -> {
          if (!args.contains("cancel")) status = "call"
          """{"ok":{"closed":1,"pending":""}}"""
        }
        "storage unlock" -> {
          if (JSONObject(args).optString("mainKey") == k2b64) status = "unlocked"
          """{"ok":null}"""
        }
        else -> """{"ok":null}"""
      }
    }
  }

  @After fun tearDown() {
    AppHosts.secure = false
    LockHour.end()
    Relock.drop()
    DeviceUnlock.sealer = sealer
    FakeAndroidKeyStore.uninstall()
  }

  private fun closes() = NativeFake.requests.count { it == "storage close_main {}" }
  private fun unlocks() = NativeFake.requests.count { it.startsWith("storage unlock ") }

  /** An open store with a copy of K2 for the lock, the app left for the home screen. */
  private fun openShell(): Shell {
    val s = Shell()
    Relock.keep(app, k2)
    s.controller.pause().stop()
    return s
  }

  private fun lock() {
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_OFF))
    keyguard.setKeyguardLocked(true)
    FakeAndroidKeyStore.deviceLocked = true
    quiet()
  }

  private fun unlock() {
    keyguard.setKeyguardLocked(false)
    FakeAndroidKeyStore.deviceLocked = false
    app.sendBroadcast(Intent(Intent.ACTION_USER_PRESENT))
    quiet()
  }

  private fun quiet() {
    Shell.idle()
    DeviceLock.drain()
    Shell.idle()
  }

  private fun words(n: Notification): String =
    listOf(Notification.EXTRA_TEXT, Notification.EXTRA_BIG_TEXT, Notification.EXTRA_TITLE)
      .joinToString(" ") { n.extras.getCharSequence(it)?.toString() ?: "" }

  // -- within the hour ------------------------------------------------------------

  @Test fun withinTheHourNothingClosesAndTheUnlockReloadsNothing() {
    val s = openShell()
    lock()
    now += LockHour.HOUR_MS - 1
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_ON))
    quiet()
    assertEquals("unlocked", status)
    assertFalse(s.bridge.deviceLockDue())
    unlock()
    s.controller.restart().resume()
    quiet()
    assertEquals(0, closes())
    assertEquals(0, unlocks())
    assertTrue(Relock.held())
    assertFalse(s.bridge.deviceRelockPending())
    assertTrue(s.page.calls("__anotherDeviceLocked").isEmpty())
    assertTrue(s.page.calls("__anotherRelock").isEmpty())
    // Each lock has its own hour.
    lock()
    now += LockHour.HOUR_MS - 1
    assertFalse(DeviceLock.look(app))
    assertEquals(0, closes())
    // The screen on and off again behind the lock is the same lock.
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_ON))
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_OFF))
    now += 1
    assertTrue(DeviceLock.look(app))
    quiet()
    assertEquals(1, closes())
  }

  @Test fun theHourOverClosesByItselfAndTheUnlockOpensAgain() {
    val s = openShell()
    lock()
    now += LockHour.HOUR_MS
    shadowOf(android.os.Looper.getMainLooper()).idleFor(Duration.ofMillis(LockHour.HOUR_MS))
    Shell.waitFor("the close") { closes() == 1 }
    quiet()
    assertEquals("call", status)
    assertTrue(Relock.closedForLock)
    // Carried out: nothing is due any more behind the lock.
    assertFalse(s.bridge.deviceLockDue())
    assertFalse(DeviceLock.look(app))
    unlock()
    Shell.waitFor("the reopen") { unlocks() == 1 }
    assertEquals("unlocked", status)
    assertEquals(1, closes())
  }

  // -- a phone that slept: no timer ran --------------------------------------------

  @Test fun aSleptHourClosesAtTheScreenOnBeforeTheUnlock() {
    val s = openShell()
    lock()
    now += LockHour.HOUR_MS + 5
    assertTrue(s.bridge.deviceLockDue())
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_ON))
    quiet()
    assertEquals(1, closes())
    assertEquals(0, unlocks())
    assertFalse(s.bridge.deviceLockDue())
  }

  @Test fun aSleptHourMetByTheUnlockClosesFirstAndThePageIsToldToDrawNothingUntilThen() {
    val s = openShell()
    lock()
    now += LockHour.HOUR_MS + 5
    val during = mutableListOf<Boolean>()
    NativeFake.reply.let { inner ->
      NativeFake.reply = { m, n, a ->
        if ("$m $n" == "storage close_main") during += s.bridge.deviceLockDue()
        inner(m, n, a)
      }
    }
    unlock()
    Shell.waitFor("the reopen") { unlocks() == 1 }
    assertEquals(listOf(true), during)
    val order = NativeFake.requests.filter { it == "storage close_main {}" || it.startsWith("storage unlock ") }.map { it.substringBefore(" {") }
    assertEquals(listOf("storage close_main", "storage unlock"), order)
    assertFalse(s.bridge.deviceLockDue())
    assertEquals("unlocked", status)
  }

  @Test fun aSleptHourMetByAPushClosesBeforeThePushIsTaken() {
    openShell()
    lock()
    now += LockHour.HOUR_MS
    NativeFake.requests.clear()
    PushServiceImpl.deliver(app, "{}".toByteArray())
    quiet()
    assertEquals(1, closes())
    val first = NativeFake.requests.filter { !it.startsWith("storage info") }.first()
    assertEquals("storage close_main {}", first)
  }

  @Test fun theKeepaliveLooksAtTheHourToo() {
    openShell()
    lock()
    now += LockHour.HOUR_MS
    ConnectedService.running = true
    Robo.setStatic(NetworkWatch::class.java, "watching", false)
    KeepaliveReceiver().onReceive(app, Intent(KeepaliveReceiver.ACTION))
    quiet()
    assertEquals(1, closes())
  }

  // -- the timers -------------------------------------------------------------------

  @Test fun theAlarmIsAllowedInDozeAndSetSoThatTheSystemsDelayStillEndsInTime() {
    // setAndAllowWhileIdle may be put off by three quarters of its time.
    for (left in listOf(LockHour.HOUR_MS, 30 * 60_000L, 11 * 60_000L)) {
      val at = LockHour.alarmIn(left)
      assertTrue("$left", at + at * 3 / 4 <= left)
    }
    assertEquals(LockHour.NEAR_MS, LockHour.alarmIn(LockHour.NEAR_MS))
    val s = openShell()
    lock()
    val am = shadowOf(app.getSystemService(AlarmManager::class.java))
    fun alarms() = am.scheduledAlarms.filter { it.operation != null && shadowOf(it.operation).savedIntent.component?.className == LockHour.Receiver::class.java.name }
    val alarm = alarms().single()
    assertTrue(alarm.isAllowWhileIdle)
    assertEquals(AlarmManager.ELAPSED_REALTIME_WAKEUP, alarm.type)
    // Early: set again, nothing closed.
    now += LockHour.HOUR_MS * 4 / 7
    LockHour.Receiver().onReceive(app, Intent())
    quiet()
    assertEquals(0, closes())
    assertEquals(1, alarms().size)
    // The hour over: closed.
    now += LockHour.HOUR_MS
    LockHour.Receiver().onReceive(app, Intent())
    quiet()
    assertEquals(1, closes())
    // The unlock takes the alarm away; the app out of sight has its own (below), in front none.
    unlock()
    assertEquals(1, alarms().size)
    s.controller.restart().start().resume()
    quiet()
    assertTrue(alarms().isEmpty())
  }

  @Test fun aProcessFrozenBeforeTheLockIsWokenByTheAlarmOfItsLeavingAndCloses() {
    val s = openShell()
    val am = shadowOf(app.getSystemService(AlarmManager::class.java))
    fun alarms() = am.scheduledAlarms.filter { it.operation != null && shadowOf(it.operation).savedIntent.component?.className == LockHour.Receiver::class.java.name }
    assertEquals(1, alarms().size)
    // The phone in use all along: looked at again later, nothing closed.
    now += LockHour.alarmIn(LockHour.HOUR_MS)
    LockHour.Receiver().onReceive(app, Intent())
    quiet()
    assertEquals(0, closes())
    assertEquals(1, alarms().size)
    // Locked with no broadcast heard: found so by the alarm, counted from when the person was last here.
    keyguard.setKeyguardLocked(true)
    FakeAndroidKeyStore.deviceLocked = true
    now += LockHour.HOUR_MS
    LockHour.Receiver().onReceive(app, Intent())
    quiet()
    assertEquals(1, closes())
    assertFalse(s.bridge.deviceLockDue())
  }

  @Test fun anAlarmInANewProcessFindsNothingToDo() {
    LockHour.Receiver().onReceive(app, Intent())
    quiet()
    assertTrue(NativeFake.requests.none { it.startsWith("storage") })
  }

  @Test fun onlyADebugBuildReadsAShorterHour() {
    File(app.filesDir, "lock-hour-ms").writeText("4000\n")
    LockHour.debugLength(app)
    assertEquals(if (BuildConfig.DEBUG) 4000L else LockHour.HOUR_MS, LockHour.lengthMs)
  }

  // -- a lock heard late ---------------------------------------------------------------

  @Test fun aLockHeardLateCountsFromWhenThePersonWasLastHere() {
    val late = 100 + DeviceLock.TICK_GAP_MS + 1
    assertEquals(late, DeviceLock.lockedAt(late, 100, mayFreeze = false))
    assertEquals(100L, DeviceLock.lockedAt(late, 100, mayFreeze = true))
    assertEquals(late, DeviceLock.lockedAt(late, 0, mayFreeze = true))
    // A tick just before: not frozen, counted from the lock.
    assertEquals(late - 1, DeviceLock.lockedAt(late - 1, 100, mayFreeze = true))
    // Frozen since it left the screen: the lock never heard, the phone found locked much later.
    openShell()
    ShellNotifications.showMessage(app, chat, "Bob", "the door code is 4711", "ann@x", "bob@x", unread = 1)
    keyguard.setKeyguardLocked(true)
    FakeAndroidKeyStore.deviceLocked = true
    now += LockHour.HOUR_MS
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_ON))
    quiet()
    assertEquals(1, closes())
    assertFalse(words(Robo.chat(chat)!!).contains("4711"))
  }

  /** Out of sight for [ms] of a phone in use, this process running: its ticks run with the clock. */
  private fun elsewhere(ms: Long) {
    var left = ms
    while (left > 0) {
      now += 1_000
      left -= 1_000
      shadowOf(android.os.Looper.getMainLooper()).idleFor(Duration.ofMillis(1_000))
    }
  }

  @Test fun fiftyMinutesInAnotherAppCountForNothingWhileTheProcessRan() {
    openShell()
    elsewhere(50 * 60_000L)
    lock()
    now += LockHour.HOUR_MS - 1
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_ON))
    quiet()
    assertEquals(0, closes())
    now += 1
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_ON))
    quiet()
    assertEquals(1, closes())
  }

  @Test fun aFrozenProcessCountsFromTheLastMomentItRan() {
    openShell()
    elsewhere(20 * 60_000L)
    // Frozen here; thawed by the word of a lock that may be any time since.
    now += 30 * 60_000L
    lock()
    now += 30 * 60_000L
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_ON))
    quiet()
    assertEquals(1, closes())
  }

  @Test fun aThawedProcessThatFindsThePhoneInUseCountsFromThereOn() {
    openShell()
    now += 50 * 60_000L
    // Its tick is the first thing that runs, the phone in the person's hands.
    elsewhere(DeviceLock.TICK_MS)
    lock()
    now += 40 * 60_000L
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_ON))
    quiet()
    assertEquals(0, closes())
  }

  @Test fun aLockThisProcessWasFrozenThroughIsFoundByItsOwnTick() {
    openShell()
    ShellNotifications.showMessage(app, chat, "Bob", "the door code is 4711", "ann@x", "bob@x", unread = 1)
    keyguard.setKeyguardLocked(true)
    FakeAndroidKeyStore.deviceLocked = true
    now += 10 * 60_000L
    shadowOf(android.os.Looper.getMainLooper()).idleFor(Duration.ofMillis(DeviceLock.TICK_MS))
    quiet()
    assertNotNull(LockHour.since)
    assertFalse(words(Robo.chat(chat)!!).contains("4711"))
  }

  // -- a close held back ---------------------------------------------------------------

  private fun alarms() = shadowOf(app.getSystemService(AlarmManager::class.java)).scheduledAlarms
    .filter { it.operation != null && shadowOf(it.operation).savedIntent.component?.className == LockHour.Receiver::class.java.name }

  /** libtacky holds every close back for [pending], until `status` says otherwise; `storage lock` and K1's unlock as they are. */
  private fun hold(pending: () -> String) {
    val inner = NativeFake.reply
    NativeFake.reply = { m, n, a ->
      when {
        "$m $n" == "storage close_main" && !a.contains("cancel") && pending() != "" -> """{"ok":{"closed":0,"pending":"${pending()}"}}"""
        "$m $n" == "storage lock" -> {
          status = "locked"
          """{"ok":null}"""
        }
        else -> inner(m, n, a)
      }
    }
  }

  @Test fun aCloseHeldBackSetsNoAlarmForNowAndIsAskedForAgain() {
    openShell()
    var pending = "call"
    hold { pending }
    lock()
    now += LockHour.HOUR_MS
    assertTrue(DeviceLock.look(app))
    quiet()
    assertEquals(1, closes())
    repeat(5) {
      LockHour.Receiver().onReceive(app, Intent())
      quiet()
      val next = alarms().single().triggerAtMs - android.os.SystemClock.elapsedRealtime()
      assertTrue("$next", next >= DeviceLock.heldLookMs - 1_000)
    }
    assertEquals(1, closes())
    // What held it is over: asked again at the next look, and nothing is left to wait for.
    pending = ""
    now += DeviceLock.heldLookMs
    LockHour.Receiver().onReceive(app, Intent())
    quiet()
    assertEquals(2, closes())
    assertEquals("call", status)
    LockHour.Receiver().onReceive(app, Intent())
    quiet()
    assertEquals(2, closes())
    unlock()
    Shell.waitFor("the reopen") { status == "unlocked" }
  }

  @Test fun aRefusedCloseIsAskedForAgain() {
    openShell()
    var refuse = true
    val inner = NativeFake.reply
    NativeFake.reply = { m, n, a -> if (refuse && "$m $n" == "storage close_main") """{"error":"busy"}""" else inner(m, n, a) }
    lock()
    now += LockHour.HOUR_MS
    DeviceLock.look(app)
    quiet()
    assertEquals("unlocked", status)
    refuse = false
    now += DeviceLock.heldLookMs
    assertTrue(DeviceLock.look(app))
    quiet()
    assertEquals("call", status)
  }

  /** Looks at every time asked for, for [ms] after the hour. */
  private fun lookFor(ms: Long) {
    var left = ms
    while (left > 0) {
      now += 60_000
      left -= 60_000
      DeviceLock.look(app)
      quiet()
    }
  }

  @Test fun oneTransferAfterAnotherHoldsTheCloseHalfAnHourAndNoLonger() {
    val s = openShell()
    NativeFake.appUp = true
    LiveNotices.open = true
    hold { "transfer" }
    lock()
    now += LockHour.HOUR_MS
    DeviceLock.look(app)
    quiet()
    lookFor(DeviceLock.heldMaxMs - 60_000)
    assertEquals("unlocked", status)
    assertTrue(NativeFake.requests.none { it.startsWith("storage lock") })
    lookFor(DeviceLock.heldMaxMs)
    assertEquals(1, NativeFake.requests.count { it.startsWith("storage lock") })
    // The call tier is opened again with the device's own key, never the messages'.
    val opened = NativeFake.requests.dropWhile { !it.startsWith("storage lock") }.filter { it.startsWith("storage unlock ") }
    assertTrue(opened.none { it.contains("mainKey") })
    assertEquals(1, s.page.calls("__anotherMessagesShut").size)
    assertFalse(LiveNotices.open)
    assertTrue(Relock.closedForLock)
  }

  /** K1 kept on the phone, and a `storage unlock` with it answered as libtacky does. */
  private fun callTier() {
    DeviceUnlock.sealer = object : DeviceUnlock.Sealer {
      override fun seal(plain: ByteArray) = plain.copyOf()
      override fun open(sealed: ByteArray) = sealed.copyOf()
      override fun forget() = Unit
    }
    assertEquals("", DeviceUnlock.turnOn(app, { m, n, a -> NativeCalls.requestOrError(m, n, a) }, { use -> use(k2) }))
    val inner = NativeFake.reply
    NativeFake.reply = { m, n, a ->
      if ("$m $n" == "storage unlock" && !a.contains("mainKey")) {
        if (status == "locked") {
          status = "call"
          "{\"ok\":null}"
        } else "{\"error\":\"storage is not locked\"}"
      } else inner(m, n, a)
    }
  }

  private fun shuts() = NativeFake.requests.count { it.startsWith("storage lock") }

  /** A close held back by transfers for the whole hour, up to the forced one. */
  private fun heldByTransfers(): Shell {
    val s = openShell()
    callTier()
    NativeFake.appUp = true
    LiveNotices.open = true
    hold { "transfer" }
    return s
  }

  private fun toTheForcedClose() {
    lock()
    now += LockHour.HOUR_MS
    DeviceLock.look(app)
    quiet()
    var looks = 0
    while (shuts() == 0 && looks++ < 60) lookFor(60_000)
    assertEquals(1, shuts())
  }

  @Test fun aForcedCloseRefusedIsTriedAgain() {
    val s = heldByTransfers()
    var refuse = true
    val inner = NativeFake.reply
    NativeFake.reply = { m, n, a -> if (refuse && "$m $n" == "storage lock") "{\"error\":\"busy\"}" else inner(m, n, a) }
    toTheForcedClose()
    // Still open: nobody is told otherwise.
    assertEquals("unlocked", status)
    assertTrue(LiveNotices.open)
    assertEquals(0, s.page.calls("__anotherMessagesShut").size)
    refuse = false
    lookFor(DeviceLock.heldMaxMs)
    assertEquals(2, shuts())
    assertEquals("call", status)
    assertFalse(LiveNotices.open)
    assertEquals(1, s.page.calls("__anotherMessagesShut").size)
    lookFor(LockHour.HOUR_MS)
    assertEquals(2, shuts())
    unlock()
    Shell.waitFor("the reopen") { status == "unlocked" }
  }

  @Test fun aForcedCloseCarriedOutLateHasItsCallTierOpenedAtTheNextLook() {
    val s = heldByTransfers()
    val inner = NativeFake.reply
    NativeFake.reply = { m, n, a -> if ("$m $n" == "storage lock") "{\"error\":\"no answer in time\"}" else inner(m, n, a) }
    toTheForcedClose()
    status = "locked"
    // A push's look: no waiting for the next time.
    assertTrue(DeviceLock.look(app))
    quiet()
    assertEquals("call", status)
    assertFalse(LiveNotices.open)
    assertEquals(1, s.page.calls("__anotherMessagesShut").size)
    assertFalse(DeviceLock.look(app))
  }

  @Test fun aCallTierThatDidNotOpenAfterTheForcedCloseIsOpenedLater() {
    val s = heldByTransfers()
    var refuse = true
    val inner = NativeFake.reply
    NativeFake.reply = { m, n, a -> if (refuse && "$m $n" == "storage unlock") "{\"error\":\"busy\"}" else inner(m, n, a) }
    toTheForcedClose()
    assertEquals("locked", status)
    assertFalse(LiveNotices.open)
    // An alarm is set for it, and it is the alarm that opens it.
    val next = alarms().single().triggerAtMs - android.os.SystemClock.elapsedRealtime()
    assertTrue("$next", next in 1..DeviceLock.heldLookMs)
    refuse = false
    now += DeviceLock.heldLookMs
    LockHour.Receiver().onReceive(app, Intent())
    quiet()
    assertEquals("call", status)
    assertEquals(1, shuts())
    assertEquals(1, s.page.calls("__anotherMessagesShut").size)
  }

  @Test fun aCallsTimeIsNotCountedAgainstWhatHoldsTheCloseAfterIt() {
    val c = answered()
    shell.coordinator.backendEvent("Active", "ann@x", "s1", "", false)
    Shell.idle()
    var pending = "call"
    hold { pending }
    now += LockHour.HOUR_MS
    DeviceLock.look(app)
    quiet()
    lookFor(DeviceLock.heldMaxMs + 10 * 60_000)
    // The call is over and a file has just begun.
    shell.coordinator.backendEvent("Ended", "ann@x", "s1", "", false, "")
    Shell.idle()
    pending = "transfer"
    lookFor(DeviceLock.heldMaxMs - 10 * 60_000)
    assertEquals(0, shuts())
    lookFor(DeviceLock.heldMaxMs)
    assertEquals(1, shuts())
    c.destroy()
  }

  @Test fun aCallThatIsUpIsNeverEndedForTheClose() {
    val c = answered()
    shell.coordinator.backendEvent("Active", "ann@x", "s1", "", false)
    Shell.idle()
    hold { "call" }
    now += LockHour.HOUR_MS
    DeviceLock.look(app)
    quiet()
    lookFor(LockHour.HOUR_MS * 2)
    assertTrue(NativeFake.requests.none { it.startsWith("storage lock") })
    c.destroy()
  }

  @Test fun aPushsLookQueuedBehindTheUnlockClosesNothing() {
    openShell()
    lock()
    now += LockHour.HOUR_MS
    // The unlock comes in as the push has seen the hour over, before its close is queued.
    var between = true
    LockHour.clock = {
      if (between) {
        between = false
        unlock()
      }
      now
    }
    DeviceLock.look(app)
    quiet()
    Shell.waitFor("the reopen") { unlocks() == 1 }
    quiet()
    assertEquals("unlocked", status)
  }

  // -- the windows of the app, and what else rests on the lock ----------------------------

  @Test fun theFirstFrameAfterASleptHourIsNotDrawn() {
    val s = openShell()
    lock()
    now += LockHour.HOUR_MS + 5
    s.controller.restart().start()
    assertEquals(0f, s.page.alpha)
    unlock()
    Shell.waitFor("the reopen") { unlocks() == 1 }
    shadowOf(android.os.Looper.getMainLooper()).idleFor(Duration.ofMillis(200))
    assertEquals(1f, s.page.alpha)
  }

  /** A mini-app's window with a page, as [AppHostActivity] has it (Robolectric's WebView cannot make one). */
  private fun appWindow(): Pair<ActivityController<AppHostActivity>, android.webkit.WebView> {
    val (e, err) = AppHosts.open("""{"instance":"${"a".repeat(32)}","kind":"web","title":"Chess","url":"https://chess.example/"}""")
    assertEquals("", err)
    val c = Robolectric.buildActivity(AppHostActivity::class.java)
    val view = android.webkit.WebView(app)
    AppHostActivity::class.java.getDeclaredField("web").apply { isAccessible = true }.set(c.get(), view)
    e!!.activity = c.get()
    return c to view
  }

  @Test fun aMiniAppIsSilentFromTheLockOnAndClosesWhereItCannotBe() {
    val was = AppHostActivity.silence
    try {
      openShell()
      val (c, _) = appWindow()
      val said = mutableListOf<Boolean>()
      AppHostActivity.silence = { _, on -> said += on; true }
      lock()
      assertEquals(listOf(true), said)
      assertFalse(c.get().isFinishing)
      unlock()
      AppHostActivity.silence = { _, _ -> false }
      lock()
      assertTrue(c.get().isFinishing)
    } finally {
      AppHostActivity.silence = was
      AppHosts.entry("app-1")?.let { AppHosts.gone(it.label) }
    }
  }

  @Test fun aMiniAppsWindowIsNotDrawnBeforeAnOverdueClose() {
    openShell()
    val (c, view) = appWindow()
    val onStart = AppHostActivity::class.java.getDeclaredMethod("onStart").apply { isAccessible = true }
    onStart.invoke(c.get())
    assertEquals(1f, view.alpha)
    lock()
    now += LockHour.HOUR_MS + 5
    onStart.invoke(c.get())
    assertEquals(0f, view.alpha)
  }

  @Test fun theWordsSealedAtTheLockComeBackAtAnUnlockWithinTheHour() {
    openShell()
    ShellNotifications.showMessage(app, chat, "Bob", "the door code is 4711", "ann@x", "bob@x", unread = 1)
    lock()
    ShellNotifications.showSealed(app, chat, "Bob", "1 new message", "ann@x", "bob@x", 1)
    NativeFake.appUp = true
    LiveNotices.open = true
    NativeFake.requests.clear()
    unlock()
    Shell.waitFor("the words asked for") { NativeFake.requests.any { it.startsWith("chatlist get") } }
  }

  @Test fun aFileSavedBehindTheLockIsNotNamed() {
    openShell()
    fun saved(n: Int) {
      SavedFiles.announce(app, android.net.Uri.parse("content://x/$n"), "salary-4711.pdf", "application/pdf", "Saved to Downloads")
    }
    fun text() = Robo.notices().values.filter { it.channelId == SavedFiles.CHANNEL }.map { words(it) }
    saved(1)
    assertTrue(text().single().contains("salary"))
    Robo.nm.cancelAll()
    lock()
    saved(2)
    assertEquals(1, text().size)
    assertFalse(text().single().contains("salary"))
  }

  // -- what closes at once, within the hour too ------------------------------------------

  @Test fun lockNowAndASwipeCloseAtOnceWithinTheHour() {
    val s = openShell()
    lock()
    s.bridge.lockNow()
    quiet()
    assertEquals(1, closes())
    assertFalse(Relock.held())
    status = "unlocked"
    Relock.keep(app, k2)
    DeviceLock.taskRemoved(app)
    quiet()
    assertEquals(2, closes())
    assertFalse(Relock.held())
    unlock()
    assertEquals(0, unlocks())
  }

  @Test fun biometricsChangedWithinTheHourCloseAtTheUnlockForTheFingerprint() {
    openShell()
    Shell.waitFor("the probe") { EnrolmentProbe.state(app) == EnrolmentProbe.MADE }
    lock()
    probe.intact = false
    unlock()
    Shell.waitFor("the close") { closes() == 1 }
    assertFalse(Relock.held())
    assertEquals(0, unlocks())
  }

  // -- the notices -----------------------------------------------------------------------

  @Test fun theNoticesAreSealedAtTheLockAndThoseOfTheHourToo() {
    openShell()
    ShellNotifications.showMessage(app, chat, "Bob", "the door code is 4711", "ann@x", "bob@x", unread = 1)
    lock()
    assertEquals("unlocked", status)
    assertFalse(words(Robo.chat(chat)!!).contains("4711"))
    ShellNotifications.showMessage(app, chat, "Bob", "again 4712", "ann@x", "bob@x", unread = 2)
    assertFalse(words(Robo.chat(chat)!!).contains("4712"))
    assertTrue(ShellNotifications.sealedNow(app))
    unlock()
    assertFalse(ShellNotifications.sealedNow(app))
  }

  // -- a call ------------------------------------------------------------------------------

  private fun ring(video: Boolean = false) {
    shell.coordinator.backendEvent("Incoming", "ann@x", "s1", "bob@x", video)
    Shell.idle()
  }

  private fun screen(): ActivityController<IncomingCallActivity> =
    Robolectric.buildActivity(IncomingCallActivity::class.java, Intent(app, IncomingCallActivity::class.java).putExtra(CallNotifier.EXTRA_KEY, key)).setup()

  private fun views(v: View): List<View> = if (v is ViewGroup) listOf(v) + (0 until v.childCount).flatMap { views(v.getChildAt(it)) } else listOf(v)
  private fun texts(a: IncomingCallActivity) = views(a.window.decorView).filterIsInstance<TextView>().map { it.text.toString() }.filter { it.isNotEmpty() }
  private fun labels(a: IncomingCallActivity) = views(a.window.decorView).filter { it.isClickable }.map { it.contentDescription.toString() }
  private fun press(a: IncomingCallActivity, label: Int) {
    views(a.window.decorView).first { it.isClickable && it.contentDescription?.toString() == app.getString(label) }.performClick()
    Shell.idle()
  }
  private fun started(): List<Intent> = generateSequence { shadowOf(app).nextStartedActivity }.toList()
  private fun asked(what: String) = NativeFake.requests.filter { it.startsWith(what) }

  private fun answered(video: Boolean = false): ActivityController<IncomingCallActivity> {
    shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
    openShell()
    lock()
    ring(video)
    val c = screen()
    started()
    press(c.get(), R.string.call_answer)
    Shell.waitFor("the accept") { asked("calls accept").isNotEmpty() }
    return c
  }

  @Test fun aCallAnsweredOverOpenMessagesStaysOnTheNativeScreenWithNoWayIntoTheApp() {
    AppHosts.secure = true
    val c = answered()
    val a = c.get()
    assertTrue(started().isEmpty())
    assertFalse(a.isFinishing)
    assertEquals("unlocked", status)
    // Who, for which account, the state (as the ring's screen), the four buttons' words; nothing else is on it.
    val buttons = listOf(R.string.call_mute, R.string.call_speaker, R.string.call_open, R.string.call_hang_up).map { app.getString(it) }
    assertEquals(buttons, labels(a))
    val said = texts(a).toSet() - buttons.toSet()
    assertEquals(setOf("bob@x", "ann@x", "B", app.getString(R.string.call_connecting)), said)
    // Still out of screenshots, and dark by itself.
    assertTrue(a.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0)
    assertTrue(a.window.attributes.flags and WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON == 0)
    // Up: the time runs.
    shell.coordinator.backendEvent("Active", "ann@x", "s1", "", false)
    Shell.idle()
    assertEquals(1, views(a.window.decorView).filterIsInstance<android.widget.Chronometer>().size)
    // Turned: the same screen, nothing started.
    a.onConfigurationChanged(Configuration(a.resources.configuration).apply { orientation = Configuration.ORIENTATION_LANDSCAPE })
    assertEquals(buttons, labels(a))
    press(a, R.string.call_mute)
    assertTrue(shell.coordinator.muted)
    Shell.waitFor("the button says Unmute") { Shell.idle(); labels(a).contains(app.getString(R.string.call_unmute)) }
    // Over: gone, back to the lock, no app.
    press(a, R.string.call_hang_up)
    Shell.waitFor("the hang-up") { asked("calls hangup").isNotEmpty() }
    Shell.idle()
    assertTrue(a.isFinishing)
    assertTrue(started().isEmpty())
    c.destroy()
  }

  @Test fun backStaysOnTheCallAndTheOtherSidesHangUpLeavesForTheLock() {
    var c = answered()
    @Suppress("DEPRECATION")
    c.get().onBackPressed()
    Shell.idle()
    assertFalse(c.get().isFinishing)
    assertTrue(started().isEmpty())
    c.destroy()
    c = screen()
    assertFalse("made again on the call that is up", c.get().isFinishing)
    shell.coordinator.backendEvent("Ended", "ann@x", "s1", "", false)
    Shell.idle()
    assertTrue(c.get().isFinishing)
    assertTrue(started().isEmpty())
    c.destroy()
  }

  @Test fun openAsksThePhonesLockAndOnlyTheUnlockOpensTheApp() {
    val c = answered()
    press(c.get(), R.string.call_open)
    assertTrue("nothing before the unlock", started().isEmpty())
    unlock()
    Shell.waitFor("the app") { c.get().isFinishing }
    val open = started().single()
    assertEquals(MainActivity::class.java.name, open.component!!.className)
    assertEquals(CallNotifier.ACTION_OPEN_CALL, open.action)
    assertEquals(0, closes())
    c.destroy()
  }

  @Test fun aVideoCallAnsweredBehindTheLockKeepsOurCameraOff() {
    val c = answered(video = true)
    val order = NativeFake.requests.filter { it.startsWith("calls ") }
    assertEquals(listOf("""calls set_video {"acc":"ann@x","sid":"s1","on":0}""", """calls accept {"acc":"ann@x","sid":"s1"}"""), order)
    c.destroy()
  }

  @Test fun withTheMessagesClosedOrThePhoneOpenTheAppTakesTheCallAsEver() {
    shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
    openShell()
    lock()
    status = "call"
    ring()
    var c = screen()
    started()
    press(c.get(), R.string.call_answer)
    Shell.waitFor("the app") { c.get().isFinishing }
    assertEquals(CallNotifier.ACTION_ANSWER, started().single().action)
    c.destroy()
    // An unlocked phone: at once.
    status = "unlocked"
    keyguard.setKeyguardLocked(false)
    c = screen()
    press(c.get(), R.string.call_answer)
    assertTrue(c.get().isFinishing)
    assertEquals(CallNotifier.ACTION_ANSWER, started().single().action)
    c.destroy()
  }

  @Test fun aStoreThatGivesNoAnswerIsTakenForOpen() {
    val inner = NativeFake.reply
    NativeFake.reply = { m, n, a -> if ("$m $n" == "storage status") """{"error":"busy"}""" else inner(m, n, a) }
    val c = answered()
    assertTrue(started().isEmpty())
    assertFalse(c.get().isFinishing)
    c.destroy()
  }

  @Test fun aHeadsetsAnswerBehindTheLockComesToTheNativeScreenToo() {
    shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
    openShell()
    lock()
    ring()
    started()
    var native: Boolean? = null
    IncomingCallActivity.screenFor(app) { native = it }
    Shell.waitFor("the choice") { native != null }
    assertEquals(true, native)
    val intent = IncomingCallActivity.ongoingIntent(app, key)
    assertEquals(IncomingCallActivity::class.java.name, intent.component!!.className)
    shell.coordinator.systemAnswer(key, behindLock = true)
    Shell.waitFor("the accept") { asked("calls accept").isNotEmpty() }
    Shell.waitFor("the screen") { shadowOf(app).peekNextStartedActivity() != null }
    assertTrue(started().all { it.component!!.className == IncomingCallActivity::class.java.name })
  }

  @Test fun noMicrophoneYetNothingIsAnsweredBehindTheLock() {
    shadowOf(app).denyPermissions(Manifest.permission.RECORD_AUDIO)
    openShell()
    lock()
    ring()
    val c = screen()
    started()
    press(c.get(), R.string.call_answer)
    Thread.sleep(100)
    Shell.idle()
    assertTrue(asked("calls accept").isEmpty())
    assertTrue(started().isEmpty())
    assertNotNull(shell.coordinator.ringing(key))
    assertNull(shell.coordinator.ongoing(key))
    c.destroy()
  }

  // -- a second ring over a call that is up -----------------------------------------------

  private val eve = CallCoordinator.ringKey("ann@x", "eve@x")

  /** The first call up on its screen, a second one ringing over it. */
  private fun twoCalls(): ActivityController<IncomingCallActivity> {
    val c = answered()
    shell.coordinator.backendEvent("Active", "ann@x", "s1", "", false)
    shell.coordinator.backendEvent("Incoming", "ann@x", "s2", "eve@x", false)
    Shell.idle()
    c.newIntent(Intent(app, IncomingCallActivity::class.java).putExtra(CallNotifier.EXTRA_KEY, eve))
    Shell.idle()
    assertTrue(labels(c.get()).contains(app.getString(R.string.call_answer)))
    return c
  }

  private fun onTheFirstCall(a: IncomingCallActivity) {
    assertFalse("the call's screen is gone", a.isFinishing)
    assertTrue(texts(a).contains("bob@x"))
    assertTrue(labels(a).contains(app.getString(R.string.call_hang_up)))
    press(a, R.string.call_hang_up)
    Shell.waitFor("the hang-up") { asked("calls hangup").any { it.contains("s1") } }
    Shell.idle()
    assertTrue(a.isFinishing)
    assertTrue(started().isEmpty())
  }

  @Test fun aSecondRingGivenUpLeavesTheFirstCallsScreen() {
    val c = twoCalls()
    shell.coordinator.backendEvent("Ended", "ann@x", "s2", "", false, "missed")
    Shell.idle()
    onTheFirstCall(c.get())
    c.destroy()
  }

  @Test fun aSecondRingDeclinedLeavesTheFirstCallsScreen() {
    val c = twoCalls()
    press(c.get(), R.string.call_decline)
    onTheFirstCall(c.get())
    c.destroy()
  }

  @Test fun aSecondRingOnAScreenOfItsOwnGoesBackToTheFirstCallToo() {
    val first = answered()
    shell.coordinator.backendEvent("Active", "ann@x", "s1", "", false)
    first.destroy()
    shell.coordinator.backendEvent("Incoming", "ann@x", "s2", "eve@x", false)
    Shell.idle()
    val c = Robolectric.buildActivity(IncomingCallActivity::class.java, Intent(app, IncomingCallActivity::class.java).putExtra(CallNotifier.EXTRA_KEY, eve)).setup()
    press(c.get(), R.string.call_decline)
    Shell.waitFor("the first call") { texts(c.get()).contains("bob@x") }
    onTheFirstCall(c.get())
    c.destroy()
  }

  @Test fun aSecondRingOverBeforeItReachesTheScreenLeavesTheFirstCall() {
    val c = answered()
    shell.coordinator.backendEvent("Active", "ann@x", "s1", "", false)
    Shell.idle()
    c.newIntent(Intent(app, IncomingCallActivity::class.java).putExtra(CallNotifier.EXTRA_KEY, eve))
    Shell.idle()
    onTheFirstCall(c.get())
    c.destroy()
  }

  @Test fun aNewRingKeepsItsScreenFromTheWayBackOfTheOneBefore() {
    val first = answered()
    shell.coordinator.backendEvent("Active", "ann@x", "s1", "", false)
    first.destroy()
    shell.coordinator.backendEvent("Incoming", "ann@x", "s2", "eve@x", false)
    Shell.idle()
    val c = Robolectric.buildActivity(IncomingCallActivity::class.java, Intent(app, IncomingCallActivity::class.java).putExtra(CallNotifier.EXTRA_KEY, eve)).setup()
    // The store answers which screen follows only once the third caller rings here.
    val gate = java.util.concurrent.CountDownLatch(1)
    val asked = java.util.concurrent.CountDownLatch(1)
    val answered = java.util.concurrent.CountDownLatch(1)
    val inner = NativeFake.reply
    NativeFake.reply = { m, n, a ->
      if ("$m $n" == "storage status") {
        asked.countDown()
        gate.await(10, java.util.concurrent.TimeUnit.SECONDS)
        answered.countDown()
      }
      inner(m, n, a)
    }
    press(c.get(), R.string.call_decline)
    assertTrue(asked.await(10, java.util.concurrent.TimeUnit.SECONDS))
    shell.coordinator.backendEvent("Incoming", "ann@x", "s3", "cat@x", false)
    Shell.idle()
    c.newIntent(Intent(app, IncomingCallActivity::class.java).putExtra(CallNotifier.EXTRA_KEY, CallCoordinator.ringKey("ann@x", "cat@x")))
    Shell.idle()
    gate.countDown()
    assertTrue(answered.await(10, java.util.concurrent.TimeUnit.SECONDS))
    Thread.sleep(200)
    Shell.idle()
    assertTrue(texts(c.get()).contains("cat@x"))
    assertTrue(labels(c.get()).contains(app.getString(R.string.call_answer)))
    // Its own end still finds the way back.
    press(c.get(), R.string.call_decline)
    Shell.waitFor("the first call") { texts(c.get()).contains("bob@x") }
    onTheFirstCall(c.get())
    c.destroy()
  }

  // -- the camera ---------------------------------------------------------------------------

  @Test fun aPushsVideoCallAcceptedOnlyAfterTheUnlockHasItsCamera() {
    shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
    openShell()
    lock()
    shell.coordinator.pushRinging("ann@x", "bob@x", "s1")
    Shell.idle()
    shell.coordinator.systemAnswer(key, behindLock = true)
    Shell.idle()
    unlock()
    shell.coordinator.backendEvent("Incoming", "ann@x", "s1", "bob@x", true)
    Shell.idle()
    Shell.waitFor("the accept") { asked("calls accept").isNotEmpty() }
    assertTrue(asked("calls set_video").isEmpty())
  }

  @Test fun thePageIsToldOfACameraLeftOffBehindTheLock() {
    shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
    val s = openShell()
    lock()
    ring(video = true)
    shell.coordinator.answerBehindLock(key)
    Shell.waitFor("the accept") { asked("calls accept").isNotEmpty() }
    Shell.idle()
    assertEquals(1, s.page.calls("__anotherCallCameraAway").size)
  }
}
