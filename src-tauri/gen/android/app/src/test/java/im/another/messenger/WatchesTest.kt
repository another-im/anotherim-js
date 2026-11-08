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
 * network told to the backend from Kotlin (NetworkWatch), when the messages
 * close again, Kraken-style (DeviceLock, EnrolmentProbe), and the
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
    // A network's arrival, in Android's order: the word comes with its blocked status, the last callback.
    cb.onAvailable(wifi)
    cb.onCapabilitiesChanged(wifi, caps(internet = true, validated = true))
    cb.onBlockedStatusChanged(wifi, false)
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
    cb.onBlockedStatusChanged(net, false)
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

  // -- when the messages close (DeviceLock, Kraken-style) ---------------------------

  private fun keyguardSecure(yes: Boolean) =
    shadowOf(app.getSystemService(KeyguardManager::class.java)).setIsDeviceSecure(yes)

  private fun keyguardLocked(yes: Boolean) =
    shadowOf(app.getSystemService(KeyguardManager::class.java)).setKeyguardLocked(yes)

  private fun closes() = NativeFake.requests.count { it == "storage close_main {}" }

  private fun settle() {
    shadowOf(Looper.getMainLooper()).idle()
    Thread.sleep(50)
    shadowOf(Looper.getMainLooper()).idle()
  }

  /** An enrolment probe that says what the test says. */
  private class Probe : EnrolmentProbe.Keys {
    @Volatile var intact = true
    @Volatile var canMake = true
    var made = 0
    override fun intact() = intact
    override fun make(context: Context): Boolean {
      made++
      intact = canMake
      return canMake
    }
    override fun drop() {
      intact = false
    }
  }

  /** `storage info` of a store that is open and split ([split]) or not. */
  private fun store(split: Boolean) {
    NativeFake.reply = { m, method, _ ->
      when ("$m $method") {
        "storage info" -> """{"ok":{"status":"unlocked","split":$split}}"""
        "storage status" -> """{"ok":"unlocked"}"""
        else -> """{"ok":null}"""
      }
    }
  }

  @Test fun behindASecureLockScreenAStoreWithNoTierToCloseStaysOpenWhileTheTaskLives() {
    val s = Shell()
    keyguardSecure(true)
    store(split = false)
    // away, the screen off, the phone locked, a long time, a call, back
    s.controller.pause().stop()
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_OFF))
    keyguardLocked(true)
    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofHours(3))
    ShadowSystemClock.advanceBy(Duration.ofHours(3))
    CallsShell.get(app).coordinator.backendEvent("Outgoing", "ann@x", "s1", "bob@x", false)
    CallsShell.get(app).coordinator.backendEvent("Ended", "ann@x", "s1", "", false)
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_ON))
    keyguardLocked(false)
    app.sendBroadcast(Intent(Intent.ACTION_USER_PRESENT))
    s.controller.restart().resume()
    settle()
    DeviceLock.drain()
    assertTrue(NativeFake.requests.none { it.startsWith("storage close_main") })
    assertEquals(0, s.page.calls("__anotherDeviceLocked").size)
    // Watched once per process.
    DeviceLock.watch(app)
  }

  @Test fun behindASecureLockScreenASplitStoreClosesAtTheLockEvenWithNoCopyForTheUnlock() {
    // The audit of 2026-10-27, finding 3: no copy of K2 held (the Keystore
    // would not make one, the store opened another way): closed all the
    // same, the page told the unlock asks for the fingerprint.
    val s = Shell()
    keyguardSecure(true)
    store(split = true)
    assertFalse(Relock.held())
    s.controller.pause().stop()
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_OFF))
    keyguardLocked(true)
    Shell.waitFor("the close") { closes() == 1 }
    assertEquals(listOf("window.__anotherDeviceLocked && window.__anotherDeviceLocked(\"fingerprint\", 1)"), s.page.calls("__anotherDeviceLocked"))
    assertFalse(Relock.closedForLock)
    assertFalse(s.bridge.deviceRelockPending())
  }

  @Test fun swipedFromRecentsTheConnectedServiceClosesTheMessages() {
    val s = Shell()
    keyguardSecure(true)
    val c = Robolectric.buildService(ConnectedService::class.java, Intent(app, ConnectedService::class.java)).create()
    c.get().onTaskRemoved(Intent(app, MainActivity::class.java))
    Shell.waitFor("the close") { closes() == 1 }
    assertEquals(1, s.page.calls("__anotherDeviceLocked").size)
  }

  @Test fun swipedFromRecentsDuringACallTheCallServiceClosesTheMessages() {
    Shell()
    keyguardSecure(true)
    val c = Robolectric.buildService(CallService::class.java).create()
    c.get().onTaskRemoved(Intent(app, MainActivity::class.java))
    // libtacky holds it until the call is over (`pending call`): nothing more from here.
    Shell.waitFor("the close") { closes() == 1 }
  }

  @Test fun theWindowFinishedForGoodClosesTheMessagesARecreatedOneDoesNot() {
    val s = Shell()
    keyguardSecure(true)
    s.controller.recreate()
    settle()
    assertEquals(0, closes())
    s.controller.get().finish()
    s.controller.pause().stop().destroy()
    Shell.waitFor("the close") { closes() == 1 }
  }

  @Test fun aFreshWindowAfterTheTaskWasGoneClosesTheMessagesBeforeItsPageShowsThem() {
    Shell()
    keyguardSecure(true)
    settle()
    assertEquals(0, closes())
    // Neither onTaskRemoved nor onDestroy was heard; the process lived on.
    Shell()
    Shell.waitFor("the close") { closes() == 1 }
  }

  @Test fun withoutASecureLockScreenTheMessagesCloseAsTheAppLeavesTheForeground() {
    val s = Shell()
    keyguardSecure(false)
    s.controller.pause().stop()
    Shell.waitFor("the close") { closes() == 1 }
    // Back before a held close was carried out: called off.
    s.controller.restart().resume()
    Shell.waitFor("the cancel") { NativeFake.requests.contains("""storage close_main {"cancel":true}""") }
    // A picker the app opened itself is not the person leaving.
    NativeFake.requests.clear()
    s.activity.startActivity(Intent(Intent.ACTION_GET_CONTENT).setType("*/*"))
    s.controller.pause().stop()
    settle()
    assertEquals(0, closes())
    s.controller.restart().resume()
    s.controller.pause().stop()
    settle()
    Shell.waitFor("the close") { closes() == 1 }
  }

  @Test fun aChangedEnrolmentClosesTheMessagesAndTheProbeIsMadeAgain() {
    val probe = Probe()
    EnrolmentProbe.keys = probe
    keyguardSecure(true)
    val s = Shell()
    // the first look makes the probe, and closes nothing
    Shell.waitFor("the probe") { EnrolmentProbe.state(app) == EnrolmentProbe.MADE }
    settle()
    assertEquals(0, closes())
    // a fingerprint added while the app was in Recents
    probe.intact = false
    keyguardLocked(false)
    app.sendBroadcast(Intent(Intent.ACTION_USER_PRESENT))
    Shell.waitFor("the close") { closes() == 1 }
    assertTrue(probe.intact)
    assertEquals(1, s.page.calls("__anotherDeviceLocked").size)
    // looked at again on the way in front: nothing changed since
    s.controller.pause().stop().restart().resume()
    settle()
    assertEquals(1, closes())
  }

  @Test fun withoutASecureLockScreenTheEnrolmentIsNotLookedAt() {
    val probe = Probe()
    EnrolmentProbe.keys = probe
    keyguardSecure(false)
    Shell()
    app.sendBroadcast(Intent(Intent.ACTION_USER_PRESENT))
    settle()
    assertEquals(0, probe.made)
    assertNull(EnrolmentProbe.state(app))
  }

  @Test fun lockNowClosesTheMessagesAtOnceAndSealsTheNotices() {
    val s = Shell()
    keyguardSecure(true)
    ShellNotifications.showMessage(app, "ann@x\u001fbob@x", "Bob", "the door code is 4711", "ann@x", "bob@x", unread = 1)
    s.bridge.lockNow()
    Shell.waitFor("the close") { closes() == 1 }
    assertEquals(1, s.page.calls("__anotherDeviceLocked").size)
    val n = Robo.notices()[ChatNotices.key("ann@x\u001fbob@x").hashCode()]!!
    assertEquals("1 new message", n.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
  }

  @Test fun theScreenOffSealsTheChatsNoticesAndThePersonsReturnLetsWordsBackIn() {
    Shell()
    keyguardSecure(true)
    store(split = false)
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
    // and a store with no tier to close stayed open
    DeviceLock.drain()
    assertEquals(0, closes())
  }

  @Test fun theScreenBackWithinTheLockDelayShowsWordsAndKeepsTheShortcutsThoughNoUserPresentComes() {
    // The shell audit of 2026-11-03, A-1 and A-4: no keyguard showed, so no
    // USER_PRESENT; the screen's return is the person's.
    Shell()
    keyguardSecure(true)
    store(split = false)
    val bob = "ann@x\u001fbob@x"
    ChatShortcuts.publish(app, """[{"acc":"ann@x","jid":"bob@x","name":"Bob"}]""")
    val id = ChatShortcuts.idOf(bob)
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_OFF))
    shadowOf(Looper.getMainLooper()).idle()
    // Held back, not torn down: the keyguard never locked.
    assertTrue(androidx.core.content.pm.ShortcutManagerCompat.getDynamicShortcuts(app).any { it.id == id })
    ShellNotifications.showMessage(app, bob, "Bob", "the door code is 4711", "ann@x", "bob@x", unread = 1)
    assertEquals("1 new message", Robo.notices()[ChatNotices.key(bob).hashCode()]!!.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    keyguardLocked(false)
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_ON))
    shadowOf(Looper.getMainLooper()).idle()
    ShellNotifications.showMessage(app, bob, "Bob", "hello", "ann@x", "bob@x", unread = 2)
    val n = Robo.notices()[ChatNotices.key(bob).hashCode()]!!
    assertEquals("hello", n.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    assertEquals(id, n.shortcutId)
    DeviceLock.drain()
  }

  @Test fun aKeyguardThatLockedInTheDarkTakesTheShortcutsAtTheScreensReturnAndTheUnlockBringsThemBack() {
    Shell()
    keyguardSecure(true)
    store(split = false)
    val bob = "ann@x\u001fbob@x"
    ChatShortcuts.publish(app, """[{"acc":"ann@x","jid":"bob@x","name":"Bob"}]""")
    val id = ChatShortcuts.idOf(bob)
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_OFF))
    keyguardLocked(true)
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_ON))
    shadowOf(Looper.getMainLooper()).idle()
    // At the lock screen: no shortcut, no words.
    assertTrue(androidx.core.content.pm.ShortcutManagerCompat.getDynamicShortcuts(app).none { it.id == id })
    ShellNotifications.showMessage(app, bob, "Bob", "the door code is 4711", "ann@x", "bob@x", unread = 1)
    assertEquals("1 new message", Robo.notices()[ChatNotices.key(bob).hashCode()]!!.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    keyguardLocked(false)
    app.sendBroadcast(Intent(Intent.ACTION_USER_PRESENT))
    shadowOf(Looper.getMainLooper()).idle()
    assertTrue(androidx.core.content.pm.ShortcutManagerCompat.getDynamicShortcuts(app).any { it.id == id })
    ShellNotifications.showMessage(app, bob, "Bob", "hello", "ann@x", "bob@x", unread = 2)
    assertEquals("hello", Robo.notices()[ChatNotices.key(bob).hashCode()]!!.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    DeviceLock.drain()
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
