package im.another.messenger

import android.app.Activity
import android.app.KeyguardManager
import android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG
import android.hardware.biometrics.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import android.hardware.biometrics.BiometricPrompt
import android.os.CancellationSignal
import android.os.Looper
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.UserNotAuthenticatedException
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowBiometricPrompt
import java.io.File
import java.security.KeyStoreException
import java.security.ProviderException
import java.util.concurrent.atomic.AtomicReference
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.IllegalBlockSizeException

/*
 * Forge #303: the phone's biometric service stuck (GrapheneOS; a wallet and
 * a bank fail at the same moment, a reboot fixes it). Every way the
 * BiometricPrompt and the Keystore fail comes to the page as its own word
 * (UnlockFailure), never as "the store could not be opened": the prompt's
 * error codes, a prompt that never shows (no callback within the wait), a
 * Keystore that is invalidated, wants the person or does not answer, and a
 * seal whose tag does not match. And the screen lock alone, the way in
 * while the fingerprint service is stuck.
 */
@RunWith(RobolectricTestRunner::class)
class UnlockFailureTest {
  private val app get() = Robo.app
  private val keyguard get() = shadowOf(app.getSystemService(KeyguardManager::class.java))

  @Before fun setUp() {
    Robo.reset()
    FakeAndroidKeyStore.install()
    DeviceUnlock.sealer = DeviceUnlock.KeystoreSealer
    PresenceUnlock.sealer = PresenceUnlock.KeystoreSealer
    ShadowBiometricPrompt.reset()
    PresenceUnlock.SystemPrompt.appearMs = 5_000L
    PresenceUnlock.SystemPrompt.answerMs = 5 * 60_000L
  }

  @After fun tearDown() {
    FakeAndroidKeyStore.uninstall()
    File(app.noBackupFilesDir, PresenceUnlock.FILE).delete()
    DeviceUnlock.forget(app)
    PresenceUnlock.SystemPrompt.appearMs = 5_000L
    PresenceUnlock.SystemPrompt.answerMs = 5 * 60_000L
  }

  // -- the words ---------------------------------------------------------------

  @Test fun everyPromptErrorIsItsOwnWord() {
    val codes = mapOf(
      BiometricPrompt.BIOMETRIC_ERROR_HW_UNAVAILABLE to UnlockFailure.STUCK,
      BiometricPrompt.BIOMETRIC_ERROR_UNABLE_TO_PROCESS to UnlockFailure.STUCK,
      // Nobody touched the sensor in its time: no fault of the service.
      BiometricPrompt.BIOMETRIC_ERROR_TIMEOUT to UnlockFailure.INTERRUPTED,
      BiometricPrompt.BIOMETRIC_ERROR_VENDOR to UnlockFailure.STUCK,
      BiometricPrompt.BIOMETRIC_ERROR_HW_NOT_PRESENT to UnlockFailure.NO_HARDWARE,
      BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT to UnlockFailure.LOCKOUT,
      BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT_PERMANENT to UnlockFailure.LOCKOUT_PERMANENT,
      BiometricPrompt.BIOMETRIC_ERROR_NO_BIOMETRICS to UnlockFailure.NO_BIOMETRICS,
      BiometricPrompt.BIOMETRIC_ERROR_NO_DEVICE_CREDENTIAL to UnlockFailure.NO_CREDENTIAL,
      BiometricPrompt.BIOMETRIC_ERROR_CANCELED to UnlockFailure.INTERRUPTED,
      BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED to PresenceUnlock.CANCELLED,
      // A vendor's or a newer Android's: the prompt could not do its job.
      4242 to UnlockFailure.STUCK,
    )
    for ((code, word) in codes) assertEquals("code $code", word, UnlockFailure.fromPrompt(code))
  }

  @Test fun everyKeystoreFailureIsItsOwnWord() {
    assertEquals(UnlockFailure.GONE, UnlockFailure.fromKeystore(KeyPermanentlyInvalidatedException("lock removed")))
    assertEquals(UnlockFailure.GONE, UnlockFailure.fromKeystore(PresenceUnlock.KeyGone("no entry")))
    assertEquals(UnlockFailure.NOT_CONFIRMED, UnlockFailure.fromKeystore(UserNotAuthenticatedException("locked")))
    // As the Keystore wraps them.
    assertEquals(UnlockFailure.NOT_CONFIRMED, UnlockFailure.fromKeystore(java.security.InvalidKeyException("init", UserNotAuthenticatedException("x"))))
    assertEquals(UnlockFailure.GONE, UnlockFailure.fromKeystore(java.security.InvalidKeyException("init", KeyPermanentlyInvalidatedException("x"))))
    assertEquals(UnlockFailure.DAMAGED, UnlockFailure.fromKeystore(AEADBadTagException("tag")))
    // The stuck service: a generic Keystore failure passes.
    assertEquals(UnlockFailure.KEYSTORE, UnlockFailure.fromKeystore(KeyStoreException("keystore2 is not responding")))
    assertEquals(UnlockFailure.KEYSTORE, UnlockFailure.fromKeystore(IllegalBlockSizeException().apply { initCause(KeyStoreException("busy")) }))
    assertEquals(UnlockFailure.KEYSTORE, UnlockFailure.fromKeystore(ProviderException("binder died")))
    // What Android 13 says is for good (keystore2's VALUE_CORRUPTED, KEY_NOT_FOUND, KEY_PERMANENTLY_INVALIDATED) is no "try again"; a busy one (SYSTEM_ERROR) is.
    fun keystore2(code: Int) = java.security.InvalidKeyException("init", android.security.KeyStoreException::class.java
      .getDeclaredConstructor(Int::class.javaPrimitiveType, String::class.java).apply { isAccessible = true }.newInstance(code, "x"))
    assertEquals(UnlockFailure.DAMAGED, UnlockFailure.fromKeystore(keystore2(8)))
    assertEquals(UnlockFailure.GONE, UnlockFailure.fromKeystore(keystore2(7)))
    assertEquals(UnlockFailure.GONE, UnlockFailure.fromKeystore(keystore2(17)))
    assertEquals(UnlockFailure.KEYSTORE, UnlockFailure.fromKeystore(keystore2(4)))
    assertTrue(UnlockFailure.ALL.all { UnlockFailure.isWord(it) })
    assertEquals(UnlockFailure.ALL.size, UnlockFailure.ALL.toSet().size)
  }

  // -- the system prompt ---------------------------------------------------------

  private fun window() = Robolectric.buildActivity(Activity::class.java).setup().windowFocusChanged(true)

  private fun activity(): Activity = window().get()

  /** Until the prompt was launched, the main thread going on. */
  private fun launched(silent: Silent) {
    val until = System.currentTimeMillis() + 2000
    while (silent.callback == null && System.currentTimeMillis() < until) {
      shadowOf(Looper.getMainLooper()).idle()
      Thread.sleep(5)
    }
  }

  /** The prompt asked on a thread of its own, `then` once it is up, its answer when it came. */
  private fun ask(prompt: PresenceUnlock.SystemPrompt, then: () -> Unit, waitUp: Boolean = true): PresenceUnlock.Answer? {
    val out = AtomicReference<PresenceUnlock.Answer>()
    val t = Thread { out.set(prompt.ask(Cipher.getInstance("AES/GCM/NoPadding"), "Unlock", "")) }
    t.start()
    val until = System.currentTimeMillis() + 5000
    while (waitUp && ShadowBiometricPrompt.getCurrentPrompt() == null && System.currentTimeMillis() < until) {
      shadowOf(Looper.getMainLooper()).idle()
      Thread.sleep(5)
    }
    then()
    val end = System.currentTimeMillis() + 10_000
    while (t.isAlive && System.currentTimeMillis() < end) {
      shadowOf(Looper.getMainLooper()).idle()
      t.join(5)
    }
    // What the prompt's thread posted last (a cancel) runs too.
    shadowOf(Looper.getMainLooper()).idle()
    return out.get()
  }

  @Test fun eachPromptErrorComesBackAsItsWord() {
    val a = activity()
    for ((code, word) in listOf(
      BiometricPrompt.BIOMETRIC_ERROR_HW_UNAVAILABLE to UnlockFailure.STUCK,
      BiometricPrompt.BIOMETRIC_ERROR_HW_NOT_PRESENT to UnlockFailure.NO_HARDWARE,
      BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT to UnlockFailure.LOCKOUT,
      BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT_PERMANENT to UnlockFailure.LOCKOUT_PERMANENT,
      BiometricPrompt.BIOMETRIC_ERROR_NO_BIOMETRICS to UnlockFailure.NO_BIOMETRICS,
      // Never over our window here: theSystemsCancelIsTheStuckServiceOnlyWhereNoPromptWasSeen.
      BiometricPrompt.BIOMETRIC_ERROR_CANCELED to UnlockFailure.STUCK,
      BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED to PresenceUnlock.CANCELLED,
    )) {
      ShadowBiometricPrompt.reset()
      val answer = ask(PresenceUnlock.SystemPrompt(a), { ShadowBiometricPrompt.authenticateCurrentSessionWithError(code, "its words") })!!
      assertNull("code $code", answer.cipher)
      assertEquals("code $code", word, answer.error)
    }
  }

  /** A prompt the system takes and never shows: no callback at all, and how many times it was taken down. */
  private class Silent : PresenceUnlock.SystemPrompt.Launcher {
    var launched = 0
    var authenticators = 0
    var cancel: CancellationSignal? = null
    var callback: BiometricPrompt.AuthenticationCallback? = null

    override fun launch(activity: Activity, title: String, subtitle: String, authenticators: Int, cipher: Cipher, cancel: CancellationSignal, callback: BiometricPrompt.AuthenticationCallback) {
      launched++
      this.authenticators = authenticators
      this.cancel = cancel
      this.callback = callback
    }
  }

  @Test fun aPromptThatNeverShowsTimesOutAndSaysSo() {
    PresenceUnlock.SystemPrompt.appearMs = 150L
    val silent = Silent()
    val started = System.currentTimeMillis()
    val answer = ask(PresenceUnlock.SystemPrompt(activity(), launch = silent), {}, waitUp = false)!!
    assertNull(answer.cipher)
    assertEquals(UnlockFailure.NO_PROMPT, answer.error)
    assertEquals(1, silent.launched)
    // Taken down, and not after the five minutes a shown prompt gets.
    assertTrue(silent.cancel!!.isCanceled)
    assertTrue(System.currentTimeMillis() - started < 5_000)
    // A late answer from the system changes nothing.
    silent.callback!!.onAuthenticationError(BiometricPrompt.BIOMETRIC_ERROR_CANCELED, "cancelled")
  }

  @Test fun aPromptThatFailsToGoUpIsTheStuckService() {
    val throws = PresenceUnlock.SystemPrompt.Launcher { _, _, _, _, _, _, _ -> throw SecurityException("biometric service not available") }
    val answer = ask(PresenceUnlock.SystemPrompt(activity(), launch = throws), {}, waitUp = false)!!
    assertEquals(UnlockFailure.STUCK, answer.error)
  }

  @Test fun aShownPromptWaitsForThePersonPastTheTimeToShow() {
    PresenceUnlock.SystemPrompt.appearMs = 100L
    val silent = Silent()
    val window = window()
    val answer = ask(PresenceUnlock.SystemPrompt(window.get(), launch = silent), {
      launched(silent)
      // Up on screen: the activity's window lost the focus to it.
      window.windowFocusChanged(false)
      // Longer than the time to show; the person answers then.
      Thread.sleep(400)
      silent.callback!!.onAuthenticationError(BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT, "Too many attempts")
    }, waitUp = false)!!
    assertEquals(UnlockFailure.LOCKOUT, answer.error)
    assertTrue(!silent.cancel!!.isCanceled)
  }

  @Test fun aPromptOverAWindowThatNeverHadTheFocusIsNotTakenDown() {
    // The gate's own prompt before the window's first focus, or the other half of a split screen in use: no focus to lose.
    PresenceUnlock.SystemPrompt.appearMs = 100L
    val silent = Silent()
    val window = window().windowFocusChanged(false)
    val answer = ask(PresenceUnlock.SystemPrompt(window.get(), launch = silent), {
      launched(silent)
      Thread.sleep(400)
      silent.callback!!.onAuthenticationError(BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT, "Too many attempts")
    }, waitUp = false)!!
    assertEquals(UnlockFailure.LOCKOUT, answer.error)
    assertTrue(!silent.cancel!!.isCanceled)
  }

  @Test fun theTimeToShowStartsWhenThePromptIsLaunched() {
    // A cold start's busy main thread puts it up late.
    PresenceUnlock.SystemPrompt.appearMs = 200L
    val late = PresenceUnlock.SystemPrompt.Launcher { _, _, _, _, _, _, callback ->
      callback.onAuthenticationError(BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT, "Too many attempts")
    }
    val answer = ask(PresenceUnlock.SystemPrompt(activity(), launch = late), { Thread.sleep(600) }, waitUp = false)!!
    assertEquals(UnlockFailure.LOCKOUT, answer.error)
  }

  @Test fun aStuckPromptIsSaidOnceThePersonIsBackFromElsewhere() {
    // The prompt never shows; the person pulls the shade down or leaves the app, then comes back: not five minutes of nothing.
    PresenceUnlock.SystemPrompt.appearMs = 150L
    val silent = Silent()
    val window = window()
    val started = System.currentTimeMillis()
    val answer = ask(PresenceUnlock.SystemPrompt(window.get(), launch = silent), {
      launched(silent)
      window.windowFocusChanged(false)
      Thread.sleep(400)
      assertTrue(!silent.cancel!!.isCanceled)
      window.windowFocusChanged(true)
    }, waitUp = false)!!
    assertEquals(UnlockFailure.NO_PROMPT, answer.error)
    assertTrue(silent.cancel!!.isCanceled)
    assertTrue(System.currentTimeMillis() - started < 5_000)
  }

  @Test fun theSystemsCancelIsTheStuckServiceOnlyWhereNoPromptWasSeen() {
    val unseen = Silent()
    val never = ask(PresenceUnlock.SystemPrompt(activity(), credentialOnly = true, launch = unseen), {
      launched(unseen)
      unseen.callback!!.onAuthenticationError(BiometricPrompt.BIOMETRIC_ERROR_CANCELED, "cancelled")
    }, waitUp = false)!!
    assertEquals(UnlockFailure.STUCK, never.error)
    // Shown, and taken down as the person went elsewhere (Home, the screen off).
    val seen = Silent()
    val window = window()
    val left = ask(PresenceUnlock.SystemPrompt(window.get(), credentialOnly = true, launch = seen), {
      launched(seen)
      window.windowFocusChanged(false)
      seen.callback!!.onAuthenticationError(BiometricPrompt.BIOMETRIC_ERROR_CANCELED, "cancelled")
    }, waitUp = false)!!
    assertEquals(UnlockFailure.INTERRUPTED, left.error)
  }

  @Test fun aFingerThatDidNotMatchIsAShownPromptToo() {
    PresenceUnlock.SystemPrompt.appearMs = 100L
    val silent = Silent()
    val answer = ask(PresenceUnlock.SystemPrompt(activity(), launch = silent), {
      launched(silent)
      silent.callback!!.onAuthenticationFailed()
      Thread.sleep(300)
      silent.callback!!.onAuthenticationError(BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED, "cancelled")
    }, waitUp = false)!!
    assertEquals(PresenceUnlock.CANCELLED, answer.error)
  }

  @Test fun theScreenLockAloneAsksForTheDeviceCredentialOnly() {
    assertEquals(BIOMETRIC_STRONG or DEVICE_CREDENTIAL, PresenceUnlock.SystemPrompt(activity()).authenticators)
    assertEquals(DEVICE_CREDENTIAL, PresenceUnlock.SystemPrompt(activity(), credentialOnly = true).authenticators)
    // And it is what the system is asked for, and it releases the key.
    ShadowBiometricPrompt.reset()
    val answer = ask(PresenceUnlock.SystemPrompt(activity(), credentialOnly = true), { ShadowBiometricPrompt.authenticateCurrentSessionSuccessfully() })!!
    assertNotNull(answer.cipher)
    assertEquals("", answer.error)
  }

  // -- the Keystore under the presence key ------------------------------------------

  private val yes = FakePresencePrompt()

  private fun withKey(prompt: PresenceUnlock.Prompt = yes): String = PresenceUnlock.withKey(app, prompt, "t", "s") { "" }

  @Test fun theKeystoreFailuresUnderThePresenceKeyAreTheirWords() {
    keyguard.setIsDeviceSecure(true)
    assertEquals("", PresenceUnlock.turnOnWith(app, yes, "t", "s") { "" })
    // The stuck service: the Keystore does not answer. Passes; the key is kept.
    FakeAndroidKeyStore.failLoads = KeyStoreException("keystore2 is not responding")
    assertEquals(UnlockFailure.KEYSTORE, withKey())
    FakeAndroidKeyStore.failLoads = null
    assertTrue(PresenceUnlock.saved(app))
    // A locked phone: the key wants an unlocked one (setUnlockedDeviceRequired).
    FakeAndroidKeyStore.deviceLocked = true
    assertEquals(UnlockFailure.NOT_CONFIRMED, withKey())
    FakeAndroidKeyStore.deviceLocked = false
    // The prompt's own failure passes through as its word.
    assertEquals(UnlockFailure.STUCK, withKey { _, _, _ -> PresenceUnlock.Answer(null, UnlockFailure.STUCK) })
    assertEquals(UnlockFailure.NO_PROMPT, withKey { _, _, _ -> PresenceUnlock.Answer(null, UnlockFailure.NO_PROMPT) })
    // Still the same key after all of these.
    assertEquals("", withKey())
    // A seal whose tag does not match: a real decrypt failure.
    val f = File(app.noBackupFilesDir, PresenceUnlock.FILE)
    val blob = f.readBytes()
    blob[blob.size - 1] = (blob[blob.size - 1].toInt() xor 1).toByte()
    f.writeBytes(blob)
    assertEquals(UnlockFailure.DAMAGED, withKey())
    // The screen lock removed: the key is gone for good.
    FakeAndroidKeyStore.entries[PresenceUnlock.ALIAS]!!.invalidated = true
    assertEquals(UnlockFailure.GONE, withKey())
  }

  @Test fun aStuckKeystoreUnderTheDeviceKeyIsNotALostKey() {
    val ctx = app
    val asked = mutableListOf<String>()
    val request = DeviceUnlock.Request { module, method, args -> asked.add("$module.$method"); "{\"ok\":null}" }
    // A kept K1, as encryption at start leaves it.
    val sealed = DeviceUnlock.KeystoreSealer.seal(ByteArray(32) { 1 })
    File(ctx.noBackupFilesDir, "store-key.sealed").writeBytes(byteArrayOf(1) + sealed)
    assertEquals("", DeviceUnlock.open(ctx, request))
    // The Keystore stuck: said so, and nothing sent to the store.
    asked.clear()
    FakeAndroidKeyStore.failLoads = KeyStoreException("keystore2 is not responding")
    assertEquals(UnlockFailure.KEYSTORE, DeviceUnlock.open(ctx, request))
    assertEquals(emptyList<String>(), asked)
    FakeAndroidKeyStore.failLoads = null
    // The Keystore entry gone: no key, as before.
    DeviceUnlock.KeystoreSealer.forget()
    assertEquals(DeviceUnlock.NO_KEY, DeviceUnlock.open(ctx, request))
  }
}
