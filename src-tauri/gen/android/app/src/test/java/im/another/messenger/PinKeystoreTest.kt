package im.another.messenger

import android.app.KeyguardManager
import android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG
import android.hardware.biometrics.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import android.security.keystore.KeyProperties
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
import java.io.File

/*
 * The app PIN over the Keystore's own classes (PinUnlock.KeystoreHardware,
 * PresenceUnlock.KeystoreSealer with a PIN set), on the fake
 * AndroidKeyStore: what the Keystore is asked to enforce for each key, and
 * what a key lost or invalidated there does.
 */
@RunWith(RobolectricTestRunner::class)
class PinKeystoreTest {
  private val app get() = Robo.app
  private val keyguard get() = shadowOf(app.getSystemService(KeyguardManager::class.java))
  private val k2 = ByteArray(32) { (it + 9).toByte() }
  private val yes = PresenceUnlock.Prompt { c, _, _ -> PresenceUnlock.Answer(c, "") }
  private val itBefore = PinUnlock.iterations

  @Before fun setUp() {
    Robo.reset()
    FakeAndroidKeyStore.install()
    PinUnlock.hardware = PinUnlock.KeystoreHardware
    PinUnlock.now = PinUnlock.SystemClockNow
    PinUnlock.iterations = 50
    // A fake Keystore answers in no time: the fewest rounds, not 65 535 of them a try.
    PinUnlock.targetMs = 0
    PresenceUnlock.sealer = PresenceUnlock.KeystoreSealer
  }

  @After fun tearDown() {
    PinUnlock.forget(app)
    PresenceUnlock.forget(app)
    PinUnlock.iterations = itBefore
    PinUnlock.targetMs = 1_000
    FakeAndroidKeyStore.uninstall()
  }

  private fun open(pin: String): Pair<String, ByteArray?> {
    var got: ByteArray? = null
    return PinUnlock.withKey(app, pin) { got = it.copyOf(); "" } to got
  }

  @Test fun thePinsKeyIsAnHmacKeyInStrongBoxThatAsksForNobodyAndNoScreenLock() {
    assertEquals("", PinUnlock.set(app, "123456", k2))
    val spec = FakeAndroidKeyStore.specs[PinUnlock.ALIAS]!!
    assertEquals(KeyProperties.PURPOSE_SIGN, spec.purposes)
    assertEquals(256, spec.keySize)
    assertTrue(spec.isStrongBoxBacked)
    // a stuck fingerprint service or a removed screen lock must not cost the PIN
    assertFalse(spec.isUserAuthenticationRequired)
    assertFalse(spec.isUnlockedDeviceRequired)
    assertArrayEquals(k2, open("123456").second)
    assertEquals(PinUnlock.WRONG, open("123450").first)
  }

  @Test fun withoutStrongBoxTheTeeKeepsThePinsKey() {
    FakeAndroidKeyStore.hasStrongBox = false
    assertEquals("", PinUnlock.set(app, "123456", k2))
    assertFalse(FakeAndroidKeyStore.entries[PinUnlock.ALIAS]!!.strongBox)
    assertArrayEquals(k2, open("123456").second)
  }

  @Test fun everyTryGoesThroughTheKeystoreAsManyTimesAsTheWrapSays() {
    assertEquals("", PinUnlock.set(app, "123456", k2))
    val blob = File(app.noBackupFilesDir, PinUnlock.FILE).readBytes()
    val rounds = ((blob[1].toInt() and 0xff) shl 8) or (blob[2].toInt() and 0xff)
    FakeAndroidKeyStore.macs = 0
    FakeAndroidKeyStore.finals = 0
    open("111111")
    // the key is loaded once for the try; each round is one operation under it
    assertEquals(1, FakeAndroidKeyStore.macs)
    assertEquals(rounds, FakeAndroidKeyStore.finals)
  }

  @Test fun aKeystoreThatLostThePinsKeyIsSaidAsGoneAndCostsNoTry() {
    assertEquals("", PinUnlock.set(app, "123456", k2))
    val entry = FakeAndroidKeyStore.entries.remove(PinUnlock.ALIAS)!!
    assertEquals(PinUnlock.GONE, open("123456").first)
    assertEquals(0, PinUnlock.fails(app))
    FakeAndroidKeyStore.entries[PinUnlock.ALIAS] = entry
    entry.invalidated = true
    assertEquals(PinUnlock.GONE, open("123456").first)
    entry.invalidated = false
    // a Keystore that does not answer for a moment
    FakeAndroidKeyStore.failNextLoad = IllegalStateException("busy")
    assertEquals(UnlockFailure.KEYSTORE, open("123456").first)
    assertEquals(0, PinUnlock.fails(app))
    assertArrayEquals(k2, open("123456").second)
  }

  @Test fun theWaitRunsOnTheTimeSinceBootNotOnTheDate() {
    assertEquals("", PinUnlock.set(app, "123456", k2))
    repeat(5) { assertEquals(PinUnlock.WRONG, open("000000").first) }
    assertEquals(30_000, PinUnlock.waitLeft(app))
    org.robolectric.shadows.ShadowSystemClock.advanceBy(java.time.Duration.ofSeconds(10))
    assertEquals(20_000, PinUnlock.waitLeft(app))
    assertEquals(PinUnlock.WAIT, open("123456").first)
    org.robolectric.shadows.ShadowSystemClock.advanceBy(java.time.Duration.ofSeconds(20))
    assertArrayEquals(k2, open("123456").second)
  }

  @Test fun withAPinTheFingerprintsKeyIsBiometricOnlyAndANewEnrolmentInvalidatesIt() {
    keyguard.setIsDeviceSecure(true)
    assertEquals("", PinUnlock.set(app, "123456", k2))
    assertEquals("", PresenceUnlock.adopt(app, yes, "t", "s", k2))
    val spec = FakeAndroidKeyStore.specs[PresenceUnlock.ALIAS]!!
    assertTrue(spec.isUserAuthenticationRequired)
    assertEquals(0, spec.userAuthenticationValidityDurationSeconds)
    assertEquals(KeyProperties.AUTH_BIOMETRIC_STRONG, spec.userAuthenticationType)
    assertTrue(spec.isInvalidatedByBiometricEnrollment)
    // the same key comes back through the prompt
    var got: ByteArray? = null
    assertEquals("", PresenceUnlock.withKey(app, yes, "t", "s") { got = it.copyOf(); "" })
    assertArrayEquals(k2, got)
    // a new fingerprint: the Keystore invalidates it, and that is "gone", with the PIN still there
    FakeAndroidKeyStore.entries[PresenceUnlock.ALIAS]!!.invalidated = true
    assertEquals(UnlockFailure.GONE, PresenceUnlock.withKey(app, yes, "t", "s") { "" })
    assertArrayEquals(k2, open("123456").second)
  }

  @Test fun withoutAPinTheFingerprintsKeyIsWhatItWas() {
    keyguard.setIsDeviceSecure(true)
    assertEquals("", PresenceUnlock.turnOnWith(app, yes, "t", "s") { "" })
    val spec = FakeAndroidKeyStore.specs[PresenceUnlock.ALIAS]!!
    assertEquals(KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL, spec.userAuthenticationType)
    assertFalse(spec.isInvalidatedByBiometricEnrollment)
    assertTrue(spec.isUnlockedDeviceRequired)
  }

  @Test fun aFingerprintWrapIsNotMadeWithoutAScreenLock() {
    keyguard.setIsDeviceSecure(false)
    assertEquals("", PinUnlock.set(app, "123456", k2))
    assertEquals(UnlockFailure.NO_CREDENTIAL, PresenceUnlock.adopt(app, yes, "t", "s", k2))
    assertFalse(PresenceUnlock.saved(app))
    assertNull(FakeAndroidKeyStore.entries[PresenceUnlock.ALIAS])
  }

  @Test fun thePromptThatLeavesForThePinAllowsBiometricsOnly() {
    val activity = Robolectric.buildActivity(android.app.Activity::class.java).setup().get()
    assertEquals(BIOMETRIC_STRONG, PresenceUnlock.SystemPrompt(activity, negative = "Use PIN").authenticators)
    assertEquals(BIOMETRIC_STRONG or DEVICE_CREDENTIAL, PresenceUnlock.SystemPrompt(activity).authenticators)
    assertEquals(DEVICE_CREDENTIAL, PresenceUnlock.SystemPrompt(activity, credentialOnly = true).authenticators)
  }
}
