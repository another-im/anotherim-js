package im.another.messenger

import android.app.KeyguardManager
import android.content.Intent
import android.security.keystore.KeyProperties
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import java.util.Base64

/*
 * The messages closed as the phone locks and opened again, without a
 * prompt, as it is unlocked (Relock, DeviceLock): the copy of K2 under the
 * fake AndroidKeyStore's unlocked-device-required key, what libtacky is
 * asked, and every way the copy is dropped so that the next open needs
 * the fingerprint.
 */
@RunWith(RobolectricTestRunner::class)
class RelockTest {
  private val app get() = Robo.app
  private val keyguard get() = shadowOf(app.getSystemService(KeyguardManager::class.java))

  /** The store as libtacky keeps it: `close_main` to `call`, `unlock {mainKey}` back to `unlocked`; a call holds the close back. */
  @Volatile private var status = "unlocked"
  @Volatile private var inCall = false

  /** Run inside libtacky's `unlock`, before it opens: a test may lock the phone there. */
  @Volatile private var unlockGate: () -> Unit = {}

  private val k2 = ByteArray(32) { (it * 7 + 1).toByte() }
  private val k2b64 = Base64.getEncoder().encodeToString(k2)

  @Before fun setUp() {
    Robo.reset()
    // The hour behind the lock (LockHourTest) is over at once here: what the close and the reopen do.
    LockHour.lengthMs = 0
    FakeAndroidKeyStore.install()
    EnrolmentProbe.keys = Probe()
    status = "unlocked"
    inCall = false
    unlockGate = {}
    NativeFake.reply = { module, method, args ->
      when ("$module $method") {
        "storage status" -> """{"ok":"$status"}"""
        "storage info" -> """{"ok":{"status":"$status","split":true}}"""
        "storage close_main" -> {
          if (args.contains("cancel")) """{"ok":{"closed":${status == "call"},"pending":""}}"""
          else if (inCall && status == "unlocked") """{"ok":{"closed":0,"pending":"call"}}"""
          else {
            status = "call"
            """{"ok":{"closed":1,"pending":""}}"""
          }
        }
        "storage unlock" -> {
          unlockGate()
          if (status == "call" && JSONObject(args).optString("mainKey") == k2b64) status = "unlocked"
          """{"ok":null}"""
        }
        else -> """{"ok":null}"""
      }
    }
  }

  @After fun tearDown() {
    Relock.clock = { android.os.SystemClock.elapsedRealtime() }
    Relock.drop()
    FakeAndroidKeyStore.uninstall()
  }

  private class Probe : EnrolmentProbe.Keys {
    @Volatile var intact = true
    override fun intact() = intact
    override fun make(context: android.content.Context): Boolean {
      intact = true
      return true
    }
    override fun drop() {
      intact = false
    }
  }

  private fun closes() = NativeFake.requests.count { it == "storage close_main {}" }
  private fun unlocks() = NativeFake.requests.filter { it.startsWith("storage unlock ") }.map { JSONObject(it.substringAfter("storage unlock ")) }

  /** The phone locks: the screen off over a secure keyguard, which locks. */
  private fun lock() {
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_OFF))
    keyguard.setKeyguardLocked(true)
    FakeAndroidKeyStore.deviceLocked = true
    Shell.idle()
  }

  /** The person unlocks the phone. */
  private fun unlock() {
    keyguard.setKeyguardLocked(false)
    FakeAndroidKeyStore.deviceLocked = false
    app.sendBroadcast(Intent(Intent.ACTION_USER_PRESENT))
    Shell.idle()
  }

  private fun quiet() {
    Shell.idle()
    Thread.sleep(80)
    Shell.idle()
  }

  // -- the copy itself -------------------------------------------------------------

  @Test fun theCopyIsUnderAnUnlockedDeviceKeyThatAsksForNoOneAndOpensOnce() {
    keyguard.setIsDeviceSecure(true)
    assertTrue(Relock.keep(app, k2))
    assertTrue(Relock.held())
    val spec = FakeAndroidKeyStore.specs.getValue(Relock.ALIAS)
    assertTrue(spec.isUnlockedDeviceRequired)
    assertFalse(spec.isUserAuthenticationRequired)
    assertFalse(spec.isStrongBoxBacked)
    assertEquals(KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT, spec.purposes)
    // the caller's bytes are its own
    assertArrayEquals(ByteArray(32) { (it * 7 + 1).toByte() }, k2)
    // behind the lock screen the Keystore refuses it to this process too; the copy waits
    keyguard.setKeyguardLocked(true)
    FakeAndroidKeyStore.deviceLocked = true
    assertNull(Relock.take(app))
    assertTrue(Relock.held())
    keyguard.setKeyguardLocked(false)
    FakeAndroidKeyStore.deviceLocked = false
    assertArrayEquals(k2, Relock.take(app))
    // once: the copy and its key are gone
    assertFalse(Relock.held())
    assertFalse(FakeAndroidKeyStore.entries.containsKey(Relock.ALIAS))
    assertNull(Relock.take(app))
  }

  @Test fun eachCopyHasAFreshKeyAndDropTakesBoth() {
    keyguard.setIsDeviceSecure(true)
    Relock.keep(app, k2)
    val first = FakeAndroidKeyStore.entries.getValue(Relock.ALIAS)
    Relock.keep(app, k2)
    assertNotSame(first, FakeAndroidKeyStore.entries.getValue(Relock.ALIAS))
    Relock.closedForLock = true
    Relock.drop()
    assertFalse(Relock.held())
    assertFalse(Relock.closedForLock)
    assertFalse(FakeAndroidKeyStore.entries.containsKey(Relock.ALIAS))
  }

  @Test fun noSecureLockScreenNoCopy() {
    keyguard.setIsDeviceSecure(false)
    assertFalse(Relock.keep(app, k2))
    assertFalse(Relock.held())
    assertFalse(FakeAndroidKeyStore.entries.containsKey(Relock.ALIAS))
  }

  @Test fun aCopyTheKeystoreRefusesWithThePhoneUnlockedOrWhoseKeyIsGoneIsDropped() {
    keyguard.setIsDeviceSecure(true)
    Relock.keep(app, k2)
    // the Keystore still says locked though the keyguard is gone: once more, then dropped
    FakeAndroidKeyStore.deviceLocked = true
    assertNull(Relock.take(app))
    assertFalse(Relock.held())
    // the key gone from under it
    FakeAndroidKeyStore.deviceLocked = false
    Relock.keep(app, k2)
    FakeAndroidKeyStore.entries.remove(Relock.ALIAS)
    assertNull(Relock.take(app))
    assertFalse(Relock.held())
    // a Keystore that will not make the key: no copy
    FakeAndroidKeyStore.failNextGenerate = IllegalStateException("Keystore down")
    assertFalse(Relock.keep(app, k2))
    assertFalse(Relock.held())
  }

  // -- the phone locking and unlocking -----------------------------------------------

  @Test fun thePhoneLockingClosesTheMessagesAndItsUnlockOpensThemAgainWithoutAPrompt() {
    keyguard.setIsDeviceSecure(true)
    val s = Shell()
    // the fingerprint opened them: a copy for the next lock
    Relock.keep(app, k2)
    s.controller.pause().stop()
    lock()
    Shell.waitFor("the close") { closes() == 1 }
    assertEquals("call", status)
    assertTrue(Relock.closedForLock)
    assertTrue(Relock.held())
    assertTrue(s.bridge.deviceRelockPending())
    assertEquals(listOf("window.__anotherDeviceLocked && window.__anotherDeviceLocked(\"relock\", 1)"), s.page.calls("__anotherDeviceLocked"))
    // the screen off again before an unlock: closed once
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_OFF))
    quiet()
    assertEquals(1, closes())
    // unlocked: K2 alone from `call`, no prompt, the page told
    unlock()
    Shell.waitFor("the reopen") { s.page.calls("__anotherRelock").isNotEmpty() }
    assertEquals("unlocked", status)
    val u = unlocks().single()
    assertFalse(u.has("key"))
    assertEquals(k2b64, u.getString("mainKey"))
    assertEquals(listOf("window.__anotherRelock && window.__anotherRelock(true)"), s.page.calls("__anotherRelock"))
    // the gate keeps waiting a moment longer, for libtacky's word to reach the page
    assertTrue(s.bridge.deviceRelockPending())
    val now = Relock.clock()
    Relock.clock = { now + Relock.REOPEN_GRACE_MS }
    assertFalse(s.bridge.deviceRelockPending())
    // a new copy, under a new key, for the next lock
    assertTrue(Relock.held())
    assertFalse(Relock.closedForLock)
    s.controller.restart().resume()
    quiet()
    assertEquals(1, unlocks().size)
    // and the next lock closes them again, the next unlock opens them again
    lock()
    Shell.waitFor("the second close") { closes() == 2 }
    unlock()
    Shell.waitFor("the second reopen") { unlocks().size == 2 }
    assertEquals(k2b64, unlocks()[1].getString("mainKey"))
  }

  @Test fun theGateKeepsWaitingWhileTheReopenRuns() {
    // The copy is taken before libtacky opens the tier: pending must not
    // read false in between, or the gate prompts over a reopen that then
    // opens the messages under it.
    keyguard.setIsDeviceSecure(true)
    val s = Shell()
    Relock.keep(app, k2)
    s.controller.pause().stop()
    lock()
    Shell.waitFor("the close") { closes() == 1 }
    val during = mutableListOf<Boolean>()
    unlockGate = {
      during += Relock.held()
      during += s.bridge.deviceRelockPending()
    }
    unlock()
    Shell.waitFor("the reopen") { s.page.calls("__anotherRelock").isNotEmpty() }
    // the copy was gone, the gate still told to wait
    assertEquals(listOf(false, true), during)
    assertFalse(Relock.reopening)
  }

  @Test fun theScreenBackOnWithinTheLockDelayOpensThemAgainToo() {
    keyguard.setIsDeviceSecure(true)
    val s = Shell()
    Relock.keep(app, k2)
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_OFF))
    Shell.waitFor("the close") { closes() == 1 }
    // the keyguard never locked
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_ON))
    Shell.waitFor("the reopen") { s.page.calls("__anotherRelock").isNotEmpty() }
    assertEquals("unlocked", status)
  }

  @Test fun aCallAnsweredOverTheLockScreenDoesNotReopenUntilThePhoneIsUnlocked() {
    keyguard.setIsDeviceSecure(true)
    val s = Shell()
    Relock.keep(app, k2)
    s.controller.pause().stop()
    lock()
    Shell.waitFor("the close") { closes() == 1 }
    // a call rings and is answered on the lock screen: the window over the keyguard, in front
    CallsShell.get(app).coordinator.backendEvent("Outgoing", "ann@x", "s1", "bob@x", false)
    s.controller.restart().resume()
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_ON))
    quiet()
    assertTrue(unlocks().isEmpty())
    assertTrue(Relock.held())
    assertTrue(Relock.closedForLock)
    assertTrue(s.page.calls("__anotherRelock").isEmpty())
    // the person unlocks the phone during the call
    unlock()
    Shell.waitFor("the reopen") { unlocks().size == 1 }
    assertEquals("unlocked", status)
    CallsShell.get(app).coordinator.backendEvent("Ended", "ann@x", "s1", "", false)
  }

  @Test fun aCloseLibtackyHeldBackForACallIsCalledOffAtTheUnlock() {
    keyguard.setIsDeviceSecure(true)
    val s = Shell()
    Relock.keep(app, k2)
    inCall = true
    lock()
    Shell.waitFor("the close") { closes() == 1 }
    assertEquals("unlocked", status)
    unlock()
    Shell.waitFor("the cancel") { NativeFake.requests.contains("""storage close_main {"cancel":true}""") }
    Shell.waitFor("the page told") { s.page.calls("__anotherRelock").isNotEmpty() }
    assertTrue(unlocks().isEmpty())
    assertTrue(Relock.held())
    // the phone's own lock, not the person's Lock now: the page is not told to hide anything
    assertTrue(s.page.calls("__anotherCloseHeld").isEmpty())
  }

  @Test fun aCopyThatWillNotOpenLeavesTheMessagesToTheFingerprint() {
    keyguard.setIsDeviceSecure(true)
    val s = Shell()
    Relock.keep(app, k2)
    lock()
    Shell.waitFor("the close") { closes() == 1 }
    FakeAndroidKeyStore.entries.remove(Relock.ALIAS)
    unlock()
    Shell.waitFor("the page told") { s.page.calls("__anotherRelock").isNotEmpty() }
    assertEquals(listOf("window.__anotherRelock && window.__anotherRelock(false)"), s.page.calls("__anotherRelock"))
    assertTrue(unlocks().isEmpty())
    assertEquals("call", status)
    assertFalse(s.bridge.deviceRelockPending())
  }

  // -- every way the copy is dropped -------------------------------------------------

  /** After the drop: the lock closes nothing more, the unlock opens nothing. */
  private fun nextLockAsksForTheFingerprint(s: Shell, closesBefore: Int) {
    assertFalse(Relock.held())
    assertFalse(Relock.closedForLock)
    assertFalse(FakeAndroidKeyStore.entries.containsKey(Relock.ALIAS))
    lock()
    unlock()
    quiet()
    assertEquals(closesBefore, closes())
    assertTrue(unlocks().isEmpty())
    assertFalse(s.bridge.deviceRelockPending())
  }

  @Test fun swipedFromRecentsTheCopyIsDropped() {
    keyguard.setIsDeviceSecure(true)
    val s = Shell()
    Relock.keep(app, k2)
    val c = Robolectric.buildService(ConnectedService::class.java, Intent(app, ConnectedService::class.java)).create()
    c.get().onTaskRemoved(Intent(app, MainActivity::class.java))
    Shell.waitFor("the close") { closes() == 1 }
    Shell.waitFor("the drop") { !Relock.held() }
    nextLockAsksForTheFingerprint(s, 1)
  }

  @Test fun swipedFromRecentsWhileClosedForTheLockTheCopyIsDropped() {
    keyguard.setIsDeviceSecure(true)
    val s = Shell()
    Relock.keep(app, k2)
    lock()
    Shell.waitFor("the close") { closes() == 1 }
    val c = Robolectric.buildService(CallService::class.java).create()
    c.get().onTaskRemoved(Intent(app, MainActivity::class.java))
    Shell.waitFor("the drop") { !Relock.held() }
    unlock()
    quiet()
    assertTrue(unlocks().isEmpty())
    assertFalse(s.bridge.deviceRelockPending())
  }

  @Test fun aChangedEnrolmentDropsTheCopyBeforeAnyReopen() {
    keyguard.setIsDeviceSecure(true)
    val probe = Probe()
    EnrolmentProbe.keys = probe
    val s = Shell()
    Shell.waitFor("the probe") { EnrolmentProbe.state(app) == EnrolmentProbe.MADE }
    Relock.keep(app, k2)
    lock()
    Shell.waitFor("the close") { closes() == 1 }
    // a fingerprint added by someone with the PIN, who then unlocks
    probe.intact = false
    unlock()
    Shell.waitFor("the drop") { !Relock.held() }
    quiet()
    assertTrue(unlocks().isEmpty())
    assertEquals("call", status)
    assertFalse(s.bridge.deviceRelockPending())
  }

  @Test fun lockNowDropsTheCopy() {
    keyguard.setIsDeviceSecure(true)
    val s = Shell()
    Relock.keep(app, k2)
    s.bridge.lockNow()
    Shell.waitFor("the close") { closes() == 1 }
    Shell.waitFor("the drop") { !Relock.held() }
    assertEquals(listOf("window.__anotherDeviceLocked && window.__anotherDeviceLocked(\"\", 1)"), s.page.calls("__anotherDeviceLocked"))
    nextLockAsksForTheFingerprint(s, 1)
  }

  @Test fun withoutASecureLockScreenThereIsNoCopyAndTheOldRuleStays() {
    keyguard.setIsDeviceSecure(false)
    val s = Shell()
    assertFalse(Relock.keep(app, k2))
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_OFF))
    quiet()
    assertEquals(0, closes())
    s.controller.pause().stop()
    Shell.waitFor("the close") { closes() == 1 }
    assertFalse(s.bridge.deviceRelockPending())
    app.sendBroadcast(Intent(Intent.ACTION_USER_PRESENT))
    quiet()
    assertTrue(unlocks().isEmpty())
  }

  @Test fun theFingerprintsOpenThroughTheBridgeMakesTheCopy() {
    // K2 through `open-main` from `call`; a plain presence key here, so no prompt in the test.
    FakeAndroidKeyStore.canBind = false
    PresenceUnlock.sealer = PresenceUnlock.KeystoreSealer
    DeviceUnlock.sealer = DeviceUnlock.KeystoreSealer
    plainPresenceKey()
    keyguard.setIsDeviceSecure(true)
    val s = Shell()
    status = "unlocked"
    NativeFake.reply.let { inner ->
      NativeFake.reply = { m, meth, a -> if ("$m $meth" == "storage info") """{"ok":{"status":"unlocked","split":true}}""" else inner(m, meth, a) }
    }
    s.bridge.deviceUnlock("on")
    Shell.waitFor("on") { s.page.calls("__anotherDeviceUnlock").size == 1 }
    assertTrue(Relock.held())
    Relock.drop()
    status = "call"
    s.bridge.deviceUnlock("open-main")
    Shell.waitFor("open-main") { s.page.calls("__anotherDeviceUnlock").size == 2 }
    // the store took the kept K2, and the copy is of it
    val mainKey = unlocks().last().getString("mainKey")
    assertTrue(Relock.held())
    assertEquals(mainKey, Base64.getEncoder().encodeToString(Relock.take(app)))
    PresenceUnlock.forget(app)
    DeviceUnlock.forget(app)
  }

  // -- races of the close and the reopen ----------------------------------------------

  /** From inside libtacky's `unlock` (DeviceLock's worker): the screen goes off, and its broadcast is heard before the unlock answers. */
  private fun screenOffHeard() {
    val heard = java.util.concurrent.CountDownLatch(1)
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_OFF))
    android.os.Handler(android.os.Looper.getMainLooper()).post { heard.countDown() }
    assertTrue(heard.await(5, java.util.concurrent.TimeUnit.SECONDS))
  }

  /** The screen off while the silent reopen is still opening the tier, and the keyguard locked before the copy is made. */
  @Test fun thePhoneLockedDuringTheReopenClosesTheTierAgainForTheFingerprint() {
    keyguardSecure(true)
    val s = Shell()
    Relock.keep(app, k2)
    lock()
    Shell.waitFor("the close") { closes() == 1 }
    // the power pressed again while libtacky is opening the tier
    unlockGate = {
      unlockGate = {}
      keyguard.setKeyguardLocked(true)
      FakeAndroidKeyStore.deviceLocked = true
      screenOffHeard()
    }
    keyguard.setKeyguardLocked(false)
    FakeAndroidKeyStore.deviceLocked = false
    app.sendBroadcast(Intent(Intent.ACTION_USER_PRESENT))
    Shell.waitFor("the second close") {
      Shell.idle()
      closes() == 2
    }
    DeviceLock.drain()
    // never left open behind the lock: closed, and no copy could be made, so the unlock asks
    assertEquals("call", status)
    assertFalse(Relock.held())
    assertFalse(Relock.closedForLock)
    assertEquals("window.__anotherDeviceLocked && window.__anotherDeviceLocked(\"fingerprint\", 2)", s.page.calls("__anotherDeviceLocked").last())
    unlock()
    quiet()
    assertEquals(1, unlocks().size)
  }

  /** The screen off during the reopen, the keyguard not locked yet (the lock delay): the new copy stays and the next unlock is silent. */
  @Test fun theScreenOffDuringTheReopenWithinTheLockDelayKeepsTheNewCopy() {
    keyguardSecure(true)
    val s = Shell()
    Relock.keep(app, k2)
    lock()
    Shell.waitFor("the close") { closes() == 1 }
    unlockGate = {
      unlockGate = {}
      screenOffHeard()
    }
    unlock()
    Shell.waitFor("the second close") {
      Shell.idle()
      closes() == 2
    }
    DeviceLock.drain()
    assertEquals("call", status)
    assertTrue(Relock.held())
    assertTrue(Relock.closedForLock)
    assertEquals("window.__anotherDeviceLocked && window.__anotherDeviceLocked(\"relock\", 2)", s.page.calls("__anotherDeviceLocked").last())
    unlock()
    Shell.waitFor("the second reopen") { unlocks().size == 2 }
    assertEquals("unlocked", status)
  }

  /** K2 opened the tier through Kotlin but the phone locked before the copy: closed again at once. */
  @Test fun anOpenThatEndsBehindTheLockIsClosedAgain() {
    keyguardSecure(true)
    val s = Shell()
    keyguard.setKeyguardLocked(true)
    FakeAndroidKeyStore.deviceLocked = true
    assertFalse(Relock.keep(app, k2))
    DeviceLock.opened(app)
    Shell.waitFor("the close") { closes() == 1 }
    assertEquals("call", status)
    assertEquals(listOf("window.__anotherDeviceLocked && window.__anotherDeviceLocked(\"fingerprint\", 1)"), s.page.calls("__anotherDeviceLocked"))
    // in sight and unlocked, an open closes nothing
    keyguard.setKeyguardLocked(false)
    FakeAndroidKeyStore.deviceLocked = false
    status = "unlocked"
    DeviceLock.opened(app)
    DeviceLock.drain()
    assertEquals(1, closes())
  }

  /** Swiped away during a call, libtacky holds the close; a fresh window gets the prompt, which calls the close off. */
  @Test fun aCloseHeldForACallKeepsAFreshWindowAtTheFingerprint() {
    FakeAndroidKeyStore.canBind = false
    PresenceUnlock.sealer = PresenceUnlock.KeystoreSealer
    DeviceUnlock.sealer = DeviceUnlock.KeystoreSealer
    plainPresenceKey()
    keyguardSecure(true)
    val s = Shell()
    // the presence key made (`on`), the store open
    s.bridge.deviceUnlock("on")
    Shell.waitFor("on") { s.page.calls("__anotherDeviceUnlock").size == 1 }
    inCall = true
    val c = Robolectric.buildService(CallService::class.java).create()
    c.get().onTaskRemoved(Intent(app, MainActivity::class.java))
    Shell.waitFor("the close") { closes() == 1 }
    DeviceLock.drain()
    assertEquals("unlocked", status)
    assertTrue(DeviceLock.closeHeld)
    // the page of a fresh window treats the open store as closed
    assertTrue(s.bridge.deviceClosePending("unlocked"))
    // its gate's prompt: the held close called off, nothing opened twice
    s.bridge.deviceUnlock("open-main")
    Shell.waitFor("open-main") { s.page.calls("__anotherDeviceUnlock").size == 2 }
    assertEquals("window.__anotherDeviceUnlock && window.__anotherDeviceUnlock(\"\")", s.page.calls("__anotherDeviceUnlock").last())
    assertTrue(NativeFake.requests.contains("""storage close_main {"cancel":true}"""))
    assertTrue(unlocks().isEmpty())
    assertFalse(DeviceLock.closeHeld)
    assertFalse(s.bridge.deviceClosePending("unlocked"))
    PresenceUnlock.forget(app)
    DeviceUnlock.forget(app)
  }

  /** The held close went through before the prompt's answer: the prompt's K2 opens the tier again. */
  @Test fun aHeldCloseCarriedOutMeanwhileIsOpenedByThePrompt() {
    FakeAndroidKeyStore.canBind = false
    PresenceUnlock.sealer = PresenceUnlock.KeystoreSealer
    DeviceUnlock.sealer = DeviceUnlock.KeystoreSealer
    plainPresenceKey()
    keyguardSecure(true)
    val s = Shell()
    s.bridge.deviceUnlock("on")
    Shell.waitFor("on") { s.page.calls("__anotherDeviceUnlock").size == 1 }
    inCall = true
    s.bridge.lockNow()
    Shell.waitFor("the close") { closes() == 1 }
    DeviceLock.drain()
    assertTrue(DeviceLock.closeHeld)
    // the call ends between the page's status and the cancel: libtacky closes
    NativeFake.reply.let { inner ->
      NativeFake.reply = { m, meth, a ->
        if ("$m $meth" == "storage close_main" && a.contains("cancel")) status = "call"
        inner(m, meth, a)
      }
    }
    s.bridge.deviceUnlock("open-main")
    Shell.waitFor("open-main") { s.page.calls("__anotherDeviceUnlock").size == 2 }
    // `unlock {mainKey}` from `call`, K2 alone
    val u = unlocks().single()
    assertFalse(u.has("key"))
    assertTrue(u.has("mainKey"))
    // a status other than unlocked forgets a hold
    DeviceLock.closeHeld = true
    assertFalse(s.bridge.deviceClosePending("call"))
    assertFalse(DeviceLock.closeHeld)
    PresenceUnlock.forget(app)
    DeviceUnlock.forget(app)
  }

  /** The close waits for the page to say its drafts are out (or for flushWaitMs). */
  @Test fun theCloseWaitsForThePagesDrafts() {
    keyguardSecure(true)
    val s = Shell()
    Relock.keep(app, k2)
    DeviceLock.flushWaitMs = 10_000L
    try {
      app.sendBroadcast(Intent(Intent.ACTION_SCREEN_OFF))
      Shell.waitFor("the page told") {
        Shell.idle()
        s.page.calls("__anotherDeviceLocked").isNotEmpty()
      }
      Thread.sleep(150)
      assertEquals(0, closes())
      s.bridge.deviceLockFlushed(1)
      Shell.waitFor("the close") { closes() == 1 }
    } finally {
      DeviceLock.flushWaitMs = 20L
    }
  }

  // -- more races of the close and the reopen -----------------------------------------

  /** Lock now while a call holds the close back: the page is told at once, so it hides the chats and says why. */
  @Test fun lockNowDuringACallTellsThePageTheCloseWaits() {
    keyguardSecure(true)
    val s = Shell()
    inCall = true
    s.bridge.lockNow()
    Shell.waitFor("the page told") {
      Shell.idle()
      s.page.calls("__anotherCloseHeld").isNotEmpty()
    }
    assertEquals(listOf("window.__anotherCloseHeld && window.__anotherCloseHeld(\"call\")"), s.page.calls("__anotherCloseHeld"))
    assertEquals("unlocked", status)
    assertTrue(DeviceLock.closeHeld)
    assertTrue(s.bridge.deviceClosePending("unlocked"))
    // no call: Lock now closes, nothing is held, nothing more said
    inCall = false
    s.bridge.lockNow()
    Shell.waitFor("the close") { closes() == 2 }
    quiet()
    assertEquals(1, s.page.calls("__anotherCloseHeld").size)
  }

  /** The held close carried out between the reopen's status read and its cancel: the copy's K2 opens the tier. */
  @Test fun theReopenOverAHeldCloseCarriedOutMeanwhileOpensTheTier() {
    keyguardSecure(true)
    val s = Shell()
    Relock.keep(app, k2)
    inCall = true
    lock()
    Shell.waitFor("the close") { closes() == 1 }
    assertEquals("unlocked", status)
    assertTrue(Relock.closedForLock)
    // the call ends just as the cancel goes: libtacky has closed the tier
    NativeFake.reply.let { inner ->
      NativeFake.reply = { m, meth, a ->
        if ("$m $meth" == "storage close_main" && a.contains("cancel")) {
          inCall = false
          status = "call"
        }
        inner(m, meth, a)
      }
    }
    unlock()
    Shell.waitFor("the page told") {
      Shell.idle()
      s.page.calls("__anotherRelock").isNotEmpty()
    }
    // `unlock {mainKey}` with the copy's K2: open, not a closed tier counted as open
    assertEquals(k2b64, unlocks().single().getString("mainKey"))
    assertEquals("unlocked", status)
    assertEquals("window.__anotherRelock && window.__anotherRelock(true)", s.page.calls("__anotherRelock").last())
    assertTrue(Relock.held())
  }

  /** The phone locks between the fingerprint's open and the copy: the copy made after that lock is dropped. */
  @Test fun aLockBetweenTheOpenAndTheCopyLeavesNoCopyBehind() {
    FakeAndroidKeyStore.canBind = false
    PresenceUnlock.sealer = PresenceUnlock.KeystoreSealer
    DeviceUnlock.sealer = DeviceUnlock.KeystoreSealer
    plainPresenceKey()
    keyguardSecure(true)
    val s = Shell()
    s.bridge.deviceUnlock("on")
    Shell.waitFor("on") { s.page.calls("__anotherDeviceUnlock").size == 1 }
    Relock.drop()
    status = "call"
    // libtacky opens the tier; the screen goes off (within the lock delay)
    // and the lock's close runs before the bridge makes its copy
    NativeFake.reply.let { inner ->
      NativeFake.reply = { m, meth, a ->
        val r = inner(m, meth, a)
        if ("$m $meth" == "storage unlock") {
          // the presence key made by `on` is not the fake's k2: open all the same
          status = "unlocked"
          app.sendBroadcast(Intent(Intent.ACTION_SCREEN_OFF))
          val until = System.currentTimeMillis() + 5_000
          while (closes() < 1 && System.currentTimeMillis() < until) Thread.sleep(5)
          DeviceLock.drain()
        }
        r
      }
    }
    s.bridge.deviceUnlock("open-main")
    Shell.waitFor("open-main") {
      Shell.idle()
      s.page.calls("__anotherDeviceUnlock").size == 2
    }
    DeviceLock.drain()
    assertEquals(1, closes())
    assertEquals("call", status)
    assertFalse(Relock.closedForLock)
    // no copy lingers behind the fingerprint's close
    assertFalse(Relock.held())
    assertFalse(FakeAndroidKeyStore.entries.containsKey(Relock.ALIAS))
    PresenceUnlock.forget(app)
    DeviceUnlock.forget(app)
  }

  /** A late "drafts out" for an earlier close lets no later close go before its own page answers. */
  @Test fun aLateFlushOfAnEarlierCloseDoesNotLetTheNextOneGo() {
    keyguardSecure(true)
    val s = Shell()
    DeviceLock.flushWaitMs = 10_000L
    try {
      s.bridge.lockNow()
      Shell.waitFor("the first told") {
        Shell.idle()
        s.page.calls("__anotherDeviceLocked").size == 1
      }
      assertEquals("window.__anotherDeviceLocked && window.__anotherDeviceLocked(\"\", 1)", s.page.calls("__anotherDeviceLocked").last())
      s.bridge.deviceLockFlushed(1)
      Shell.waitFor("the first close") { closes() == 1 }
      status = "unlocked"
      s.bridge.lockNow()
      Shell.waitFor("the second told") {
        Shell.idle()
        s.page.calls("__anotherDeviceLocked").size == 2
      }
      assertEquals("window.__anotherDeviceLocked && window.__anotherDeviceLocked(\"\", 2)", s.page.calls("__anotherDeviceLocked").last())
      // the first close's answer, late
      s.bridge.deviceLockFlushed(1)
      Thread.sleep(150)
      assertEquals(1, closes())
      s.bridge.deviceLockFlushed(2)
      Shell.waitFor("the second close") { closes() == 2 }
    } finally {
      DeviceLock.flushWaitMs = 20L
    }
  }

  /** A take sleeping before its retry does not hold keep or drop up. */
  @Test fun aTakeWaitingToRetryDoesNotHoldTheCopyLocked() {
    keyguardSecure(true)
    Relock.keep(app, k2)
    // the Keystore still says locked, the keyguard gone: a retry after retryMs
    FakeAndroidKeyStore.deviceLocked = true
    Relock.retryMs = 1_500L
    val t = Thread { Relock.take(app) }
    t.start()
    Thread.sleep(200)
    val at = System.nanoTime()
    Relock.drop()
    val ms = (System.nanoTime() - at) / 1_000_000
    t.join()
    assertTrue("drop waited $ms ms", ms < 1_000)
    assertFalse(Relock.held())
  }

  private fun keyguardSecure(yes: Boolean) = keyguard.setIsDeviceSecure(yes)

  /**
   * A plain K2, made before the lock screen became secure, so no prompt is
   * shown in the test: a phone with a secure one makes only a bound K2, and
   * the rebind a release then tries cannot make one here (canBind false).
   */
  private fun plainPresenceKey() {
    keyguardSecure(false)
    assertEquals("", PresenceUnlock.turnOnWith(app, FakePresencePrompt(), "t", "s") { "" })
  }

  private fun assertNotSame(a: Any, b: Any) = assertFalse(a === b)
}
