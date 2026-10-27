package im.another.messenger

import android.app.KeyguardManager
import android.app.Notification
import android.app.Service
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Looper
import java.time.Duration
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
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNetwork
import org.robolectric.shadows.ShadowSystemClock
import org.robolectric.shadows.ShadowNetworkCapabilities

/*
 * What the shell keeps watching for the life of the process: the default
 * network told to the backend from Kotlin (NetworkWatch), the screen going
 * off over a secure keyguard closing the messages (DeviceLock), and the
 * foreground "connected" service behind "Stay connected in the background"
 * (ConnectedService).
 */
@RunWith(RobolectricTestRunner::class)
class WatchesTest {
  private val app get() = Robo.app
  private val cm get() = app.getSystemService(ConnectivityManager::class.java)

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
  }

  private fun requests(n: Int): List<String> {
    Shell.waitFor("$n requests") { NativeFake.requests.size >= n }
    return NativeFake.requests.toList()
  }

  // -- the network ---------------------------------------------------------------

  private fun callback(): ConnectivityManager.NetworkCallback {
    NetworkWatch.start(app)
    assertTrue(NetworkWatch.watching)
    return shadowOf(cm).networkCallbacks.single()
  }

  private fun caps(internet: Boolean, validated: Boolean) = ShadowNetworkCapabilities.newInstance().also {
    if (internet) shadowOf(it).addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    if (validated) shadowOf(it).addCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
  }

  @Test fun theDefaultNetworkIsToldToTheBackendInOrder() {
    val cb = callback()
    // Once per process.
    NetworkWatch.start(app)
    assertEquals(1, shadowOf(cm).networkCallbacks.size)
    val wifi = ShadowNetwork.newInstance(1)
    cb.onAvailable(wifi)
    cb.onCapabilitiesChanged(wifi, caps(internet = true, validated = true))
    assertEquals(listOf("""conn set_online {"online":1}""", "conn network_changed {}"), requests(2))
    // Blocked for this app (the background): offline; let through again: online.
    cb.onBlockedStatusChanged(wifi, true)
    assertEquals("""conn set_online {"online":0}""", requests(3)[2])
    cb.onBlockedStatusChanged(wifi, false)
    assertEquals("""conn set_online {"online":1}""", requests(4)[3])
    cb.onLost(wifi)
    assertEquals("""conn set_online {"online":0}""", requests(6)[5])
  }

  @Test fun aWordTheBackendWasNotUpForIsSentAgainAsWhatIsTrueThen() {
    val cb = callback()
    var refused = 1
    NativeFake.reply = { _, _, _ -> if (refused-- > 0) """{"error":"the app is not up"}""" else """{"error":"something else"}""" }
    val net = ShadowNetwork.newInstance(2)
    cb.onAvailable(net)
    cb.onCapabilitiesChanged(net, caps(internet = true, validated = false))
    // Refused once, sent again two seconds on, then answered (with an error, logged).
    val all = requests(2)
    assertEquals("""conn set_online {"online":1}""", all[0])
    assertEquals("""conn set_online {"online":1}""", all[1])
    // A retry already waiting takes the next word too; one past the last attempt gives up.
    val retry = NetworkWatch::class.java.getDeclaredMethod("retry", Int::class.javaPrimitiveType, String::class.java).apply { isAccessible = true }
    Robo.setStatic(NetworkWatch::class.java, "retrying", true)
    retry.invoke(NetworkWatch, 0, "waiting already")
    retry.invoke(NetworkWatch, 30, "the last attempt")
  }

  @Test fun inFrontAndAwayAreToldTheSameWay() {
    NetworkWatch.foreground(true)
    assertEquals(listOf("""conn set_active {"active":1}""", "conn network_changed {}"), requests(2))
    NativeFake.reply = { _, _, _ -> """{"error":"no"}""" }
    NetworkWatch.foreground(false)
    assertEquals("""conn set_active {"active":0}""", requests(3)[2])
  }

  @Test fun whetherThereIsANetworkIsConnectivityManagersWordOrYesWithoutOne() {
    val caps = caps(internet = true, validated = false)
    shadowOf(cm).setNetworkCapabilities(cm.activeNetwork, caps)
    assertTrue(NetworkWatch.hasInternet(app))
    shadowOf(cm).setNetworkCapabilities(cm.activeNetwork, caps(internet = false, validated = false))
    assertFalse(NetworkWatch.hasInternet(app))
    shadowOf(cm).setNetworkCapabilities(cm.activeNetwork, null)
    assertFalse(NetworkWatch.hasInternet(app))
    shadowOf(cm).setDefaultNetworkActive(false)
    shadowOf(cm).setActiveNetworkInfo(null)
    assertFalse(NetworkWatch.hasInternet(app))
    val none = object : ContextWrapper(app) {
      override fun getSystemService(name: String): Any? = if (name == Context.CONNECTIVITY_SERVICE) null else super.getSystemService(name)
      override fun getApplicationContext(): Context = this
    }
    assertTrue(NetworkWatch.hasInternet(none))
    NetworkWatch.start(none)
    assertFalse(NetworkWatch.watching)
  }

  // -- the screen lock -------------------------------------------------------------

  private fun keyguardSecure(yes: Boolean) =
    shadowOf(app.getSystemService(KeyguardManager::class.java)).setIsDeviceSecure(yes)

  @Test fun theScreenGoingOffOverASecureKeyguardClosesTheMessagesOnceTheGraceIsOver() {
    val s = Shell()
    keyguardSecure(true)
    keyguardLocked(true)
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_OFF))
    shadowOf(Looper.getMainLooper()).idle()
    Thread.sleep(50)
    // Not at once: an unlock within the grace finds them open.
    assertTrue(NativeFake.requests.none { it.startsWith("storage close_main") })
    assertEquals(0, s.page.calls("__anotherDeviceLocked").size)
    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(DeviceLock.GRACE_MS))
    Shell.waitFor("the close") { NativeFake.requests.contains("storage close_main {}") }
    assertEquals(1, s.page.calls("__anotherDeviceLocked").size)
    // Unlocked first: the held close is called off.
    NativeFake.reply = { _, _, _ -> """{"error":"nothing held"}""" }
    app.sendBroadcast(Intent(Intent.ACTION_USER_PRESENT))
    shadowOf(Looper.getMainLooper()).idle()
    Shell.waitFor("the cancel") { NativeFake.requests.contains("""storage close_main {"cancel":true}""") }
  }

  @Test fun anUnlockWithinTheGraceAsksForNothingAndClosesNothing() {
    val s = Shell()
    keyguardSecure(true)
    keyguardLocked(true)
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_OFF))
    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(20))
    keyguardLocked(false)
    app.sendBroadcast(Intent(Intent.ACTION_USER_PRESENT))
    shadowOf(Looper.getMainLooper()).idle()
    Shell.waitFor("the cancel") { NativeFake.requests.contains("""storage close_main {"cancel":true}""") }
    // The grace's timer is gone with it: a minute on, still nothing closed.
    keyguardLocked(true)
    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(DeviceLock.GRACE_MS * 2))
    Thread.sleep(50)
    assertTrue(NativeFake.requests.none { it == "storage close_main {}" })
    assertEquals(0, s.page.calls("__anotherDeviceLocked").size)
  }

  @Test fun theScreenBackOnBeforeTheKeyguardLockedDropsTheClose() {
    Shell()
    keyguardSecure(true)
    keyguardLocked(false)
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_OFF))
    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(5))
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_ON))
    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(DeviceLock.GRACE_MS * 2))
    Thread.sleep(50)
    assertTrue(NativeFake.requests.none { it.startsWith("storage close_main") })
  }

  @Test fun aScreenStillDarkOverAKeyguardSetToLockLaterIsClosedOnceTheGraceIsOver() {
    val s = Shell()
    keyguardSecure(true)
    keyguardLocked(false)
    shadowOf(app.getSystemService(android.os.PowerManager::class.java)).setIsInteractive(false)
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_OFF))
    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(DeviceLock.GRACE_MS))
    Shell.waitFor("the close") { NativeFake.requests.contains("storage close_main {}") }
    assertEquals(1, s.page.calls("__anotherDeviceLocked").size)
  }

  @Test fun aTimerThatSleptWithTheCpuClosesAsTheScreenComesOnOverTheLock() {
    val s = Shell()
    keyguardSecure(true)
    keyguardLocked(true)
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_OFF))
    shadowOf(Looper.getMainLooper()).idle()
    // The CPU asleep: the timer never ran, while elapsedRealtime went on past the grace.
    val timer = Robo.getStatic(DeviceLock::class.java, "timer") as Pair<*, *>
    (timer.first as android.os.Handler).removeCallbacks(timer.second as Runnable)
    ShadowSystemClock.advanceBy(Duration.ofMillis(DeviceLock.GRACE_MS + 1))
    assertTrue(NativeFake.requests.none { it.startsWith("storage close_main") })
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_ON))
    shadowOf(Looper.getMainLooper()).idle()
    Shell.waitFor("the close") { NativeFake.requests.contains("storage close_main {}") }
    assertEquals(1, s.page.calls("__anotherDeviceLocked").size)
  }

  @Test fun noSecureKeyguardOrACallUpAndNothingCloses() {
    Shell()
    keyguardSecure(false)
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_OFF))
    keyguardSecure(true)
    CallsShell.get(app).coordinator.backendEvent("Outgoing", "ann@x", "s1", "bob@x", false)
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_OFF))
    shadowOf(Looper.getMainLooper()).idle()
    Thread.sleep(50)
    assertTrue(NativeFake.requests.none { it.startsWith("storage close_main") })
    // Watched once per process.
    DeviceLock.watch(app)
  }

  private fun keyguardLocked(yes: Boolean) =
    shadowOf(app.getSystemService(KeyguardManager::class.java)).setKeyguardLocked(yes)

  @Test fun aPhoneLockedDuringACallClosesTheMessagesWhichLibtackyHoldsUntilTheCallEnds() {
    val s = Shell()
    keyguardSecure(true)
    CallsShell.get(app).coordinator.backendEvent("Outgoing", "ann@x", "s1", "bob@x", false)
    shadowOf(Looper.getMainLooper()).idle()
    // the ear: nothing
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_OFF))
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_ON))
    shadowOf(Looper.getMainLooper()).idle()
    Thread.sleep(50)
    assertTrue(NativeFake.requests.none { it.startsWith("storage close_main") })
    // locked while the screen was off: the screen back on asks for the close
    keyguardLocked(true)
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_ON))
    shadowOf(Looper.getMainLooper()).idle()
    Shell.waitFor("the close") { NativeFake.requests.contains("storage close_main {}") }
    assertEquals(1, s.page.calls("__anotherDeviceLocked").size)
  }

  @Test fun theLastCallOverOnALockedPhoneClosesTheMessages() {
    Shell()
    keyguardSecure(true)
    val c = CallsShell.get(app).coordinator
    c.backendEvent("Outgoing", "ann@x", "s1", "bob@x", false)
    shadowOf(Looper.getMainLooper()).idle()
    keyguardLocked(true)
    c.backendEvent("Ended", "ann@x", "s1", "", false)
    shadowOf(Looper.getMainLooper()).idle()
    Shell.waitFor("the close") { NativeFake.requests.contains("storage close_main {}") }
  }

  @Test fun theLockSealsTheChatsNoticesAndThePersonsReturnLetsWordsBackIn() {
    Shell()
    keyguardSecure(true)
    ShellNotifications.showMessage(app, "ann@x\u001fbob@x", "Bob", "the door code is 4711", "ann@x", "bob@x", unread = 1)
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_OFF))
    shadowOf(Looper.getMainLooper()).idle()
    val n = Robo.notices()[ChatNotices.key("ann@x\u001fbob@x").hashCode()]!!
    assertEquals("1 new message", n.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    ShellNotifications.showMessage(app, "ann@x\u001fbob@x", "Bob", "again 4711", "ann@x", "bob@x", unread = 2)
    assertEquals("2 new messages", Robo.notices()[ChatNotices.key("ann@x\u001fbob@x").hashCode()]!!.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    app.sendBroadcast(Intent(Intent.ACTION_USER_PRESENT))
    shadowOf(Looper.getMainLooper()).idle()
    ShellNotifications.showMessage(app, "ann@x\u001fbob@x", "Bob", "hello", "ann@x", "bob@x", unread = 3)
    assertEquals("hello", Robo.notices()[ChatNotices.key("ann@x\u001fbob@x").hashCode()]!!.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
  }

  // -- the connected service -----------------------------------------------------------

  @Test fun theServiceHoldsItsQuietNoticeInTheForeground() {
    val c = Robolectric.buildService(ConnectedService::class.java, Intent(app, ConnectedService::class.java)).create()
    assertEquals(Service.START_STICKY, c.get().onStartCommand(Intent(app, ConnectedService::class.java), 0, 1))
    assertTrue(ConnectedService.running)
    val n = shadowOf(c.get()).lastForegroundNotification!!
    assertEquals(Background.CHANNEL, n.channelId)
    assertEquals("another.im is connected", n.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
    assertTrue(n.flags and Notification.FLAG_ONGOING_EVENT != 0)
    assertFalse(Robo.nm.getNotificationChannel(Background.CHANNEL).canShowBadge())
    assertNull(c.get().onBind(Intent()))
    // Already up: a start asks nothing of the system.
    ConnectedService.start(app)
    assertNull(shadowOf(app).nextStartedService)
    c.destroy()
    assertFalse(ConnectedService.running)
  }

  @Test fun aRestartWithoutAnIntentOrAForegroundRefusedStopsTheService() {
    var c = Robolectric.buildService(ConnectedService::class.java).create()
    assertEquals(Service.START_NOT_STICKY, c.get().onStartCommand(null, 0, 1))
    assertTrue(shadowOf(c.get()).isStoppedBySelf)
    c = Robolectric.buildService(ConnectedService::class.java).create()
    shadowOf(c.get()).setThrowInStartForeground(IllegalStateException("from the background"))
    assertEquals(Service.START_NOT_STICKY, c.get().onStartCommand(Intent(), 0, 1))
    assertFalse(ConnectedService.running)
    assertTrue(shadowOf(c.get()).isStoppedBySelf)
  }

  @Config(sdk = [33])
  @Test fun beforeAndroid14TheServiceHasNoTypeToGive() {
    val c = Robolectric.buildService(ConnectedService::class.java).create()
    assertEquals(Service.START_STICKY, c.get().onStartCommand(Intent(), 0, 1))
    assertNotNull(shadowOf(c.get()).lastForegroundNotification)
  }

  @Test fun theResumeStartsTheServiceTheUserAskedForAndNoPowerManagerIsNoExemption() {
    ConnectedService.onResume(app)
    assertNull(shadowOf(app).nextStartedService)
    ConnectedService.prefs(app).edit().putBoolean(Background.KEY_SERVICE, true).commit()
    ConnectedService.onResume(app)
    assertEquals(ConnectedService::class.java.name, shadowOf(app).nextStartedService.component!!.className)
    val none = object : ContextWrapper(app) {
      override fun getSystemService(name: String): Any? = if (name == Context.POWER_SERVICE) null else super.getSystemService(name)
    }
    assertFalse(ConnectedService.exempt(none))
  }
}
