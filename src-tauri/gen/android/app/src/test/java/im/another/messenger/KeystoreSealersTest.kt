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
    assertEquals("the presence key's Keystore entry was invalidated", withKey().second)
    FakeAndroidKeyStore.entries.clear()
    assertEquals("no Keystore key for the presence key", withKey().second)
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
    assertEquals("Keystore busy", PresenceUnlock.turnOnWith(app, yes, "t", "s") { "" })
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
    // Bound refused: plain instead.
    assertEquals("", PresenceUnlock.turnOnWith(app, yes, "t", "s") { "" })
    PresenceUnlock.forget(app)
    // The plain one refused too: the error, no file.
    FakeAndroidKeyStore.failLoads = KeyStoreException("Keystore down")
    assertEquals("Keystore down", PresenceUnlock.turnOnWith(app, yes, "t", "s") { "" })
    assertFalse(PresenceUnlock.saved(app))
    assertFalse(File(app.noBackupFilesDir, PresenceUnlock.FILE + ".new").exists())
  }

  @Test fun aNewKeyTheStoreTookButThatCannotBeRenamedIntoPlaceStaysUnderItsNewName() {
    // The audit of 2026-10-26, finding 2: the store has it, so it is kept.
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
    assertEquals("error:Too many attempts", other.error)
  }

  @Test fun theSystemPromptIsNeverAskedForOnTheMainThread() {
    val a = Robolectric.buildActivity(android.app.Activity::class.java).setup().get()
    val answer = PresenceUnlock.SystemPrompt(a).ask(Cipher.getInstance("AES/GCM/NoPadding"), "", "")
    assertNull(answer.cipher)
    assertEquals("error:the prompt was asked for on the main thread", answer.error)
  }
}
