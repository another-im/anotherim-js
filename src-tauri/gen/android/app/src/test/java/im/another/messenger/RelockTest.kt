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

  private val k2 = ByteArray(32) { (it * 7 + 1).toByte() }
  private val k2b64 = Base64.getEncoder().encodeToString(k2)

  @Before fun setUp() {
    Robo.reset()
    FakeAndroidKeyStore.install()
    EnrolmentProbe.keys = Probe()
    status = "unlocked"
    inCall = false
    NativeFake.reply = { module, method, args ->
      when ("$module $method") {
        "storage status" -> """{"ok":"$status"}"""
        "storage close_main" -> {
          if (!args.contains("cancel") && !inCall) status = "call"
          """{"ok":null}"""
        }
        "storage unlock" -> {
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
    assertEquals(listOf("window.__anotherDeviceLocked && window.__anotherDeviceLocked('relock')"), s.page.calls("__anotherDeviceLocked"))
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
    assertEquals(listOf("window.__anotherDeviceLocked && window.__anotherDeviceLocked()"), s.page.calls("__anotherDeviceLocked"))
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

  private fun assertNotSame(a: Any, b: Any) = assertFalse(a === b)
}
