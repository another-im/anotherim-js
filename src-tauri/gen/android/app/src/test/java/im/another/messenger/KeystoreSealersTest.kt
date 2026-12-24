package im.another.messenger

import android.app.KeyguardManager
import android.hardware.biometrics.BiometricPrompt
import android.os.Looper
import org.junit.After
import org.junit.Assert.assertArrayEquals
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
import org.robolectric.shadows.ShadowBiometricPrompt
import java.io.File
import java.security.KeyStoreException
import java.util.concurrent.atomic.AtomicReference
import javax.crypto.Cipher

/*
 * The two keys' real sealers over the Keystore (DeviceUnlock.KeystoreSealer
 * for K1, PresenceUnlock.KeystoreSealer for K2), on a fake AndroidKeyStore:
 * StrongBox first and the TEE where there is none, K2 bound to the person
 * behind a secure lock screen and plain without one, an invalidated or
 * missing entry gone for good, a Keystore that fails for a moment left
 * alone; and the system prompt (BiometricPrompt) that releases K2.
 */
@RunWith(RobolectricTestRunner::class)
class KeystoreSealersTest {
  private val app get() = Robo.app
  private val keyguard get() = shadowOf(app.getSystemService(KeyguardManager::class.java))

  @Before fun setUp() {
    Robo.reset()
    FakeAndroidKeyStore.install()
    DeviceUnlock.sealer = DeviceUnlock.KeystoreSealer
    PresenceUnlock.sealer = PresenceUnlock.KeystoreSealer
    ShadowBiometricPrompt.reset()
  }

  @After fun tearDown() {
    FakeAndroidKeyStore.uninstall()
    File(app.noBackupFilesDir, PresenceUnlock.FILE).delete()
    DeviceUnlock.forget(app)
  }

  // -- K1 ------------------------------------------------------------------

  @Test fun theDeviceKeyIsSealedInStrongBoxAndOpensAgain() {
    val sealer = DeviceUnlock.KeystoreSealer
    val plain = ByteArray(32) { it.toByte() }
    val sealed = sealer.seal(plain)
    assertEquals(12 + 32 + 16, sealed.size)
    assertArrayEquals(plain, sealer.open(sealed))
    assertTrue(FakeAndroidKeyStore.entries[DeviceUnlock.ALIAS]!!.strongBox)
    assertTrue(sealer.strongBox())
    // The same key for the next seal.
    assertArrayEquals(plain, sealer.open(sealer.seal(plain)))
    assertEquals(1, FakeAndroidKeyStore.entries.size)
    sealer.forget()
    assertNull(FakeAndroidKeyStore.entries[DeviceUnlock.ALIAS])
    assertFalse(sealer.strongBox())
    assertEquals("no Keystore key", runCatching { sealer.open(sealed) }.exceptionOrNull()!!.message)
  }

  @Test fun withoutStrongBoxTheTeeKeepsTheDeviceKey() {
    FakeAndroidKeyStore.hasStrongBox = false
    val sealer = DeviceUnlock.KeystoreSealer
    val plain = ByteArray(32) { 7 }
    assertArrayEquals(plain, sealer.open(sealer.seal(plain)))
    assertFalse(FakeAndroidKeyStore.entries[DeviceUnlock.ALIAS]!!.strongBox)
    assertFalse(DeviceUnlock.strongBox())
  }

  @Test fun aKeystoreThatCannotSayWhereTheKeyIsAnswersNotStrongBox() {
    DeviceUnlock.KeystoreSealer.seal(ByteArray(32))
    FakeAndroidKeyStore.failNextLoad = KeyStoreException("busy")
    assertFalse(DeviceUnlock.strongBox())
    assertTrue(DeviceUnlock.strongBox())
  }

  @Config(sdk = [30])
  @Test fun android11CannotTellStrongBox() {
    DeviceUnlock.KeystoreSealer.seal(ByteArray(32))
    assertFalse(DeviceUnlock.KeystoreSealer.strongBox())
  }

  @Test fun turningTheDeviceKeyOffLeavesAKeystoreEntryThatWillNotGo() {
    DeviceUnlock.KeystoreSealer.seal(ByteArray(32))
    FakeAndroidKeyStore.failDelete = KeyStoreException("no")
    DeviceUnlock.forget(app)
    assertNotNull(FakeAndroidKeyStore.entries[DeviceUnlock.ALIAS])
  }

  // -- K2 ------------------------------------------------------------------

  private val yes = FakePresencePrompt()

  private fun withKey(prompt: PresenceUnlock.Prompt = yes): Pair<ByteArray?, String> {
    var got: ByteArray? = null
    val err = PresenceUnlock.withKey(app, prompt, "t", "s") { k -> got = k.copyOf(); "" }
    return got to err
  }

  @Test fun behindASecureLockScreenThePresenceKeyIsBoundToThePerson() {
    keyguard.setIsDeviceSecure(true)
    assertTrue(PresenceUnlock.hardware(app))
    var made: ByteArray? = null
    assertEquals("", PresenceUnlock.turnOnWith(app, yes, "t", "s") { k -> made = k.copyOf(); "" })
    assertEquals(1, yes.asked)
    val e = FakeAndroidKeyStore.entries[PresenceUnlock.ALIAS]!!
    assertTrue(e.bound)
    assertTrue(e.strongBox)
    val (opened, err) = withKey()
    assertEquals("", err)
    assertArrayEquals(made, opened)
    assertEquals(2, yes.asked)
    // Kept for the process once a key exists.
    keyguard.setIsDeviceSecure(false)
    assertTrue(PresenceUnlock.hardware(app))
  }

  @Test fun withoutStrongBoxTheTeeKeepsThePresenceKey() {
    keyguard.setIsDeviceSecure(true)
    FakeAndroidKeyStore.hasStrongBox = false
    assertEquals("", PresenceUnlock.turnOnWith(app, yes, "t", "s") { "" })
    val e = FakeAndroidKeyStore.entries[PresenceUnlock.ALIAS]!!
    assertTrue(e.bound)
    assertFalse(e.strongBox)
  }

  @Test fun withoutASecureLockScreenThePresenceKeyIsPlainAndNoPromptIsShown() {
    keyguard.setIsDeviceSecure(false)
    FakeAndroidKeyStore.canBind = false
    assertFalse(PresenceUnlock.hardware(app))
    assertEquals("", PresenceUnlock.turnOnWith(app, yes, "t", "s") { "" })
    assertFalse(FakeAndroidKeyStore.entries[PresenceUnlock.ALIAS]!!.bound)
    assertEquals(0, yes.asked)
    assertEquals("", withKey().second)
    assertEquals(0, yes.asked)
    assertFalse(PresenceUnlock.hardware(app))
  }

  @Test fun anInvalidatedOrMissingEntryIsGoneForGoodAndANewKeyIsMade() {
    keyguard.setIsDeviceSecure(true)
    PresenceUnlock.turnOnWith(app, yes, "t", "s") { "" }
    FakeAndroidKeyStore.entries[PresenceUnlock.ALIAS]!!.invalidated = true
    assertEquals(UnlockFailure.GONE, withKey().second)
    FakeAndroidKeyStore.entries.clear()
    assertEquals(UnlockFailure.GONE, withKey().second)
    // `on` makes a new one in its place.
    var made: ByteArray? = null
    assertEquals("", PresenceUnlock.turnOnWith(app, yes, "t", "s") { k -> made = k.copyOf(); "" })
    assertArrayEquals(made, withKey().first)
  }

  @Test fun aKeystoreThatFailsForAMomentCostsNothing() {
    keyguard.setIsDeviceSecure(true)
    PresenceUnlock.turnOnWith(app, yes, "t", "s") { "" }
    val before = File(app.noBackupFilesDir, PresenceUnlock.FILE).readBytes()
    FakeAndroidKeyStore.failNextLoad = KeyStoreException("Keystore busy")
    // A passing failure, in the page's word (UnlockFailure): never "the store is damaged".
    assertEquals(UnlockFailure.KEYSTORE, PresenceUnlock.turnOnWith(app, yes, "t", "s") { "" })
    assertArrayEquals(before, File(app.noBackupFilesDir, PresenceUnlock.FILE).readBytes())
    assertNotNull(FakeAndroidKeyStore.entries[PresenceUnlock.ALIAS])
    // Nor can it tell whether the key is bound: not hardware, said honestly.
    PresenceUnlock.forget(app)
    FakeAndroidKeyStore.failLoads = KeyStoreException("Keystore down")
    assertFalse(PresenceUnlock.hardware(app))
  }

  @Test fun forgettingWithAnEntryThatWillNotGoForgetsTheFileStill() {
    keyguard.setIsDeviceSecure(true)
    PresenceUnlock.turnOnWith(app, yes, "t", "s") { "" }
    FakeAndroidKeyStore.failDelete = KeyStoreException("no")
    PresenceUnlock.forget(app)
    assertFalse(PresenceUnlock.saved(app))
    // A new key over an entry that will not go: made anyway, sealed under the old entry.
    var made: ByteArray? = null
    assertEquals("", PresenceUnlock.turnOnWith(app, yes, "t", "s") { k -> made = k.copyOf(); "" })
    assertArrayEquals(made, withKey().first)
  }

  @Test fun aSealThatCannotBeMadeLeavesNoFile() {
    keyguard.setIsDeviceSecure(true)
    FakeAndroidKeyStore.failNextGenerate = IllegalStateException("bound key refused")
    FakeAndroidKeyStore.canBind = false
    // A secure lock screen, and neither StrongBox nor the TEE makes a bound
    // key: the error, never a plain key in its place (the native audit, B4-M1).
    assertEquals("no secure lock screen", PresenceUnlock.turnOnWith(app, yes, "t", "s") { "" })
    assertFalse(PresenceUnlock.saved(app))
    assertNull(FakeAndroidKeyStore.entries[PresenceUnlock.ALIAS])
    // Without a secure lock screen a plain key is right.
    keyguard.setIsDeviceSecure(false)
    assertEquals("", PresenceUnlock.turnOnWith(app, yes, "t", "s") { "" })
    assertFalse(FakeAndroidKeyStore.entries[PresenceUnlock.ALIAS]!!.bound)
    PresenceUnlock.forget(app)
    // The plain one refused too: the error, no file.
    FakeAndroidKeyStore.failLoads = KeyStoreException("Keystore down")
    assertEquals("Keystore down", PresenceUnlock.turnOnWith(app, yes, "t", "s") { "" })
    assertFalse(PresenceUnlock.saved(app))
    assertFalse(File(app.noBackupFilesDir, PresenceUnlock.FILE + ".new").exists())
  }

  @Test fun aStrongBoxThatFailsAnyWayLeavesTheKeyBoundInTheTee() {
    keyguard.setIsDeviceSecure(true)
    // Not StrongBoxUnavailableException: a busy or picky StrongBox.
    FakeAndroidKeyStore.failNextGenerate = java.security.ProviderException("StrongBox busy")
    assertEquals("", PresenceUnlock.turnOnWith(app, yes, "t", "s") { "" })
    val e = FakeAndroidKeyStore.entries[PresenceUnlock.ALIAS]!!
    assertTrue(e.bound)
    assertFalse(e.strongBox)
    assertTrue(PresenceUnlock.hardware(app))
    // K1 likewise goes to the TEE.
    FakeAndroidKeyStore.failNextGenerate = java.security.ProviderException("StrongBox busy")
    val plain = ByteArray(32) { 3 }
    assertArrayEquals(plain, DeviceUnlock.KeystoreSealer.open(DeviceUnlock.KeystoreSealer.seal(plain)))
    assertFalse(FakeAndroidKeyStore.entries[DeviceUnlock.ALIAS]!!.strongBox)
  }

  @Test fun aPlainK2IsBoundToThePersonOnceTheLockScreenIsSecure() {
    keyguard.setIsDeviceSecure(false)
    FakeAndroidKeyStore.canBind = false
    var made: ByteArray? = null
    assertEquals("", PresenceUnlock.turnOnWith(app, yes, "t", "s") { k -> made = k.copyOf(); "" })
    assertFalse(FakeAndroidKeyStore.entries[PresenceUnlock.ALIAS]!!.bound)
    assertEquals(0, yes.asked)
    // A PIN set since: the next release seals the same K2 under a bound key in the other entry.
    keyguard.setIsDeviceSecure(true)
    FakeAndroidKeyStore.canBind = true
    val (k, err) = withKey()
    assertEquals("", err)
    assertArrayEquals(made, k)
    assertEquals(1, yes.asked)
    assertNull(FakeAndroidKeyStore.entries[PresenceUnlock.ALIAS])
    assertTrue(FakeAndroidKeyStore.entries[PresenceUnlock.ALIAS_B]!!.bound)
    assertTrue(PresenceUnlock.hardware(app))
    assertArrayEquals(made, withKey().first)
    assertEquals(2, yes.asked)
    // Forgotten: both entries go.
    PresenceUnlock.forget(app)
    assertTrue(FakeAndroidKeyStore.entries.keys.none { it.startsWith(PresenceUnlock.ALIAS) })
  }

  @Test fun aNewKeyTheStoreTookButThatCannotBeRenamedIntoPlaceStaysUnderItsNewName() {
    // The store has it, so it is kept.
    keyguard.setIsDeviceSecure(true)
    // A directory where the file goes: the rename fails.
    val f = File(app.noBackupFilesDir, PresenceUnlock.FILE)
    f.mkdirs()
    File(f, "x").writeText("x")
    assertEquals("", PresenceUnlock.turnOnWith(app, yes, "t", "s") { "" })
    assertTrue(File(app.noBackupFilesDir, PresenceUnlock.FILE + ".new").isFile)
    assertTrue(PresenceUnlock.saved(app))
    f.deleteRecursively()
  }

  // -- the system prompt -------------------------------------------------------

  private fun ask(activity: android.app.Activity, then: () -> Unit): PresenceUnlock.Answer {
    val out = AtomicReference<PresenceUnlock.Answer>()
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    val t = Thread { out.set(PresenceUnlock.SystemPrompt(activity).ask(cipher, "Unlock", "the messages")) }
    t.start()
    // The prompt goes up on the main thread.
    val until = System.currentTimeMillis() + 5000
    while (ShadowBiometricPrompt.getCurrentPrompt() == null && System.currentTimeMillis() < until) {
      shadowOf(Looper.getMainLooper()).idle()
      Thread.sleep(5)
    }
    then()
    // The answer comes on the main thread (the activity's executor).
    val end = System.currentTimeMillis() + 5000
    while (t.isAlive && System.currentTimeMillis() < end) {
      shadowOf(Looper.getMainLooper()).idle()
      t.join(5)
    }
    return out.get()
  }

  @Test fun theSystemPromptReleasesTheCipherOrSaysWhy() {
    val a = Robolectric.buildActivity(android.app.Activity::class.java).setup().get()
    val ok = ask(a) { ShadowBiometricPrompt.authenticateCurrentSessionSuccessfully() }
    assertNotNull(ok.cipher)
    assertEquals("", ok.error)
    ShadowBiometricPrompt.reset()
    val backed = ask(a) { ShadowBiometricPrompt.authenticateCurrentSessionWithError(BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED, "cancelled") }
    assertNull(backed.cipher)
    assertEquals(PresenceUnlock.CANCELLED, backed.error)
    ShadowBiometricPrompt.reset()
    val other = ask(a) { ShadowBiometricPrompt.authenticateCurrentSessionWithError(BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT, "Too many attempts") }
    assertEquals(UnlockFailure.LOCKOUT, other.error)
  }

  @Test fun aPromptThatIsOutIsTakenDownWhenThePinIsTypedUnderIt() {
    val a = Robolectric.buildActivity(android.app.Activity::class.java).setup().get()
    // nothing is out: nothing happens
    PresenceUnlock.SystemPrompt.dismiss()
    // a prompt that never answers by itself (the phone's biometric service stuck while it shows)
    val left = ask(a) { PresenceUnlock.SystemPrompt.dismiss() }
    assertNull(left.cipher)
    assertEquals(PresenceUnlock.CANCELLED, left.error)
    // ... and the next prompt is its own
    ShadowBiometricPrompt.reset()
    assertEquals("", ask(a) { ShadowBiometricPrompt.authenticateCurrentSessionSuccessfully() }.error)
  }

  @Test fun aPinTypedBeforeTheQueuedPromptShowsTakesThatPromptDownAndNoLaterOne() {
    val a = Robolectric.buildActivity(android.app.Activity::class.java).setup().get()
    PresenceUnlock.SystemPrompt.dismissNext()
    val left = ask(a) { }
    assertNull(left.cipher)
    assertEquals(PresenceUnlock.CANCELLED, left.error)
    // the word is used up by that prompt
    ShadowBiometricPrompt.reset()
    assertEquals("", ask(a) { ShadowBiometricPrompt.authenticateCurrentSessionSuccessfully() }.error)
    // ... and taken back when the queued prompt answered before it was needed
    PresenceUnlock.SystemPrompt.dismissNext()
    PresenceUnlock.SystemPrompt.keepNext()
    ShadowBiometricPrompt.reset()
    assertEquals("", ask(a) { ShadowBiometricPrompt.authenticateCurrentSessionSuccessfully() }.error)
  }

  @Test fun theSystemPromptIsNeverAskedForOnTheMainThread() {
    val a = Robolectric.buildActivity(android.app.Activity::class.java).setup().get()
    val answer = PresenceUnlock.SystemPrompt(a).ask(Cipher.getInstance("AES/GCM/NoPadding"), "", "")
    assertNull(answer.cipher)
    assertEquals("error:the prompt was asked for on the main thread", answer.error)
  }

  // -- what the Keystore is asked to enforce (the Kraken-style lock) ----------------------

  @Test fun k2NeedsThePersonForEveryUseAndAnUnlockedPhoneK1Neither() {
    keyguard.setIsDeviceSecure(true)
    assertEquals("", PresenceUnlock.turnOnWith(app, yes, "t", "s") { "" })
    DeviceUnlock.KeystoreSealer.seal(ByteArray(32))
    val k2 = FakeAndroidKeyStore.specs[PresenceUnlock.ALIAS]!!
    assertTrue(k2.isUserAuthenticationRequired)
    assertEquals(0, k2.userAuthenticationValidityDurationSeconds)
    // behind the lock screen not even the live process unwraps K2
    assertTrue(k2.isUnlockedDeviceRequired)
    // a new fingerprint must not destroy the only key to the messages (the probe watches that instead)
    assertFalse(k2.isInvalidatedByBiometricEnrollment)
    // K1 opens the call tier over the lock screen, for calls and the push job
    val k1 = FakeAndroidKeyStore.specs[DeviceUnlock.ALIAS]!!
    assertFalse(k1.isUserAuthenticationRequired)
    assertFalse(k1.isUnlockedDeviceRequired)
  }

  @Test fun theEnrolmentProbeIsAKeyAnyEnrolmentInvalidates() {
    val keys = EnrolmentProbe.KeystoreKeys
    keys.hasBiometric = { true }
    // the first look: made, nothing changed
    assertFalse(EnrolmentProbe.changed(app))
    assertEquals(EnrolmentProbe.MADE, EnrolmentProbe.state(app))
    val spec = FakeAndroidKeyStore.specs[EnrolmentProbe.ALIAS]!!
    assertTrue(spec.isInvalidatedByBiometricEnrollment)
    assertTrue(spec.isUserAuthenticationRequired)
    assertEquals(0, spec.userAuthenticationValidityDurationSeconds)
    assertTrue(keys.intact())
    assertFalse(EnrolmentProbe.changed(app))
    // a fingerprint enrolled: the Keystore invalidates the key
    FakeAndroidKeyStore.entries[EnrolmentProbe.ALIAS]!!.invalidated = true
    assertFalse(keys.intact())
    assertTrue(EnrolmentProbe.changed(app))
    assertTrue(keys.intact())
    assertFalse(EnrolmentProbe.changed(app))
    // the last one removed: invalidated again, and none can be made now
    FakeAndroidKeyStore.entries[EnrolmentProbe.ALIAS]!!.invalidated = true
    keys.hasBiometric = { false }
    assertTrue(EnrolmentProbe.changed(app))
    assertEquals(EnrolmentProbe.NONE, EnrolmentProbe.state(app))
    assertNull(FakeAndroidKeyStore.entries[EnrolmentProbe.ALIAS])
    assertFalse(EnrolmentProbe.changed(app))
    // one enrolled where there was none
    keys.hasBiometric = { true }
    assertTrue(EnrolmentProbe.changed(app))
    assertEquals(EnrolmentProbe.MADE, EnrolmentProbe.state(app))
    // the key deleted under it counts as a change too
    FakeAndroidKeyStore.entries.remove(EnrolmentProbe.ALIAS)
    assertTrue(EnrolmentProbe.changed(app))
  }

  @Test fun aSensorBusyAtTheUnlockIsNoChange() {
    // A busy sensor must not read as "none enrolled", the next look as a
    // change, and the copy be dropped.
    val keys = EnrolmentProbe.KeystoreKeys
    keys.hasBiometric = { true }
    assertFalse(EnrolmentProbe.changed(app))
    keys.sensorBusy = { true }
    // the probe intact: no change, and it stays
    assertFalse(EnrolmentProbe.changed(app))
    assertEquals(EnrolmentProbe.MADE, EnrolmentProbe.state(app))
    // first look ever with the sensor busy: nothing remembered, nothing made
    EnrolmentProbe.forget(app)
    assertFalse(EnrolmentProbe.changed(app))
    assertNull(EnrolmentProbe.state(app))
    // the sensor back: the next look makes the probe, still no change
    keys.sensorBusy = { false }
    assertFalse(EnrolmentProbe.changed(app))
    assertEquals(EnrolmentProbe.MADE, EnrolmentProbe.state(app))
    assertFalse(EnrolmentProbe.changed(app))
  }

  @Test fun withAProbeMadeAKeystoreThatDoesNotAnswerCountsAsAChange() {
    // Fail closed: one fingerprint, not a silent reopen.
    EnrolmentProbe.KeystoreKeys.hasBiometric = { true }
    assertFalse(EnrolmentProbe.changed(app))
    FakeAndroidKeyStore.failLoads = KeyStoreException("busy")
    assertTrue(EnrolmentProbe.changed(app))
    // no probe could be made again meanwhile: nothing more to say until the Keystore answers
    assertEquals(EnrolmentProbe.NONE, EnrolmentProbe.state(app))
    assertFalse(EnrolmentProbe.changed(app))
    // a first look that cannot make the key remembers none, and changes nothing
    EnrolmentProbe.forget(app)
    assertFalse(EnrolmentProbe.changed(app))
    assertEquals(EnrolmentProbe.NONE, EnrolmentProbe.state(app))
    FakeAndroidKeyStore.failLoads = null
  }

  @Test fun aProbeTheKeystoreReportsOddlyCountsAsAChange() {
    // Any exception from the look but the invalidation itself (a ProviderException, say).
    EnrolmentProbe.keys = object : EnrolmentProbe.Keys {
      override fun intact(): Boolean = throw java.security.ProviderException("odd")
      override fun make(context: android.content.Context) = true
      override fun drop() = Unit
    }
    try {
      app.getSharedPreferences(EnrolmentProbe.PREFS, android.content.Context.MODE_PRIVATE).edit().putString(EnrolmentProbe.KEY, EnrolmentProbe.MADE).commit()
      assertTrue(EnrolmentProbe.changed(app))
      assertEquals(EnrolmentProbe.MADE, EnrolmentProbe.state(app))
    } finally {
      EnrolmentProbe.keys = EnrolmentProbe.KeystoreKeys
    }
  }
}
