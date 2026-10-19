package im.another.messenger

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG
import android.hardware.biometrics.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import android.hardware.biometrics.BiometricPrompt
import android.os.CancellationSignal
import android.os.Looper
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.util.Log
import java.io.File
import java.security.KeyStore
import java.security.SecureRandom
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec

/**
 * The presence key, K2 of the split-vault design (2026-10-20; docs/push.md,
 * "Unlocked by this device"): the 32 bytes that open the main tier of a
 * split store -- every account's `<jid>.aps`, under its own key in the
 * keyring `data.keys` -- and that this phone releases only with the person
 * there. DeviceUnlock's K1 stays what it was, a key the Keystore hands out
 * without anyone, because a call answered over the lock screen and the
 * push job must open the store with nobody present; once the store is
 * split, K1 opens only the call tier (accounts.db: the accounts and their
 * credentials, the installation settings), which is all a call needs. The
 * messages need this key, and this key needs the person.
 *
 * It is K1's shape: 32 random bytes made here, sealed (AES-256-GCM) under a
 * key of the Android Keystore, StrongBox where the phone has it and the TEE
 * otherwise, the blob kept in noBackupFilesDir (out of auto-backup; a
 * restored copy could not be opened anyway) as `presence-key.sealed`:
 * version byte 1 | iv (12) | ciphertext+tag. What differs is the sealing
 * key: `setUserAuthenticationRequired(true)` with
 * `setUserAuthenticationParameters(0, AUTH_BIOMETRIC_STRONG or
 * AUTH_DEVICE_CREDENTIAL)` -- every use, sealing included, needs a fresh
 * proof by a strong fingerprint or face or the phone's PIN, pattern or
 * password, given through BiometricPrompt with the cipher as its
 * CryptoObject, so it is the Keystore, not the app, that refuses the key to
 * code that did not ask the person -- and `setUnlockedDeviceRequired(true)`,
 * so it never works behind the lock screen. One prompt releases it: the
 * cipher is made first, the prompt authorises exactly that operation, and
 * it is finished in onAuthenticationSucceeded's wake.
 *
 * `setInvalidatedByBiometricEnrollment(false)`, on purpose: the default
 * would destroy the key the day the person adds a fingerprint, and with it
 * the only key this phone has to their messages. A new fingerprint is
 * already gated by the phone's credential, and the recovery phrase (the
 * passphrase slot of both keyrings) stays the way in when the key is lost
 * for any other reason (a Keystore wipe, a removed screen lock).
 *
 * A phone with no secure lock screen cannot make an authentication-bound
 * key (the Keystore throws at generation). There K2 is sealed under a key
 * that asks for no one, like K1, [hardware] says false and the page says,
 * honestly, that the lock there is not hardware-enforced; no prompt is
 * shown, since there is no lock for it to ask about. libtacky does not know
 * the difference: it only sees 32 bytes.
 *
 * Plain JVM apart from [KeystoreSealer] and [SystemPrompt], so src/test
 * (PresenceUnlockTest, DeviceUnlockTest) runs the rest with a sealer and a
 * prompt of its own. The key never enters the page: Kotlin sends the
 * requests (DeviceUnlock), and the bytes are zeroed after each use.
 */
object PresenceUnlock {
  const val TAG = "anotherim-presenceunlock"

  /** The Keystore entry K2 is sealed under. */
  const val ALIAS = "anotherim-store-presence-key"

  const val FILE = "presence-key.sealed"
  const val VERSION: Byte = 1
  const val KEY_BYTES = 32
  private const val IV_BYTES = 12

  /** What a prompt the person backed out of answers; the page shows its gate again on it. */
  const val CANCELLED = "cancelled"

  /** What [open] answers when this phone keeps no presence key. */
  const val NO_KEY = "this device keeps no key that opens your messages"

  /** Bound into every seal, so a blob of K1's cannot be passed off as K2's. */
  private val AAD = "another.im store presence key v1".toByteArray()

  /**
   * The sealing key behind the blob: the Keystore on a phone, a plain key
   * in src/test. The ciphers it hands out are not used until [Prompt] has
   * authorised them (for an authentication-bound key the Keystore refuses
   * them before that); the AAD and doFinal are done here, after it.
   */
  interface Sealer {
    /**
     * Whether the sealing key needs the person: the key's own word where
     * it exists, else whether one that does could be made now (a secure
     * lock screen). False means K2 is a plain stored key on this phone.
     */
    fun authBound(context: Context): Boolean

    /** An AES-GCM cipher in ENCRYPT_MODE under the sealing key, made if missing; its IV is its own. */
    fun encrypter(context: Context): Cipher

    /** An AES-GCM cipher in DECRYPT_MODE for a blob sealed with `iv`. */
    fun decrypter(iv: ByteArray): Cipher

    /** Drop the sealing key itself. */
    fun forget()
  }

  /** The prompt's answer: the cipher it authorised, or null and why not ([CANCELLED], `error:<why>`). */
  data class Answer(val cipher: Cipher?, val error: String)

  /**
   * Asks the person and blocks until they answered: BiometricPrompt with
   * the cipher as CryptoObject on a phone ([SystemPrompt]), a stand-in in
   * src/test. Never called on the main thread.
   */
  fun interface Prompt {
    fun ask(cipher: Cipher, title: String, subtitle: String): Answer
  }

  @Volatile
  var sealer: Sealer = KeystoreSealer

  private fun file(context: Context) = File(context.noBackupFilesDir, FILE)

  /** Whether this phone keeps a sealed presence key. */
  fun saved(context: Context): Boolean = file(context).isFile

  /**
   * Whether K2 here is released by the phone's hardware only to the person
   * (`deviceUnlockHardware`, the page's honest note when false).
   */
  fun hardware(context: Context): Boolean = try {
    sealer.authBound(context)
  } catch (e: Exception) {
    Log.w(TAG, "could not tell whether the presence key is hardware-bound: $e")
    false
  }

  /**
   * K2, released through one prompt: [done] gets the 32 bytes and "", or
   * null and why not ([NO_KEY], [CANCELLED], `error:<why>`, or what the
   * Keystore said). The bytes are zeroed once [done] returns, so [done]
   * uses them there and keeps no reference.
   */
  fun open(context: Context, prompt: Prompt, title: String, subtitle: String, done: (ByteArray?, String) -> Unit) {
    val opened = unseal(context, prompt, title, subtitle)
    val key = opened.first
    try {
      done(key, opened.second)
    } finally {
      key?.fill(0)
    }
  }

  /** K2 for [use] (open's shape for a caller that answers with an error text): [use]'s answer, or why there was no key. */
  fun withKey(context: Context, prompt: Prompt, title: String, subtitle: String, use: (ByteArray) -> String): String {
    var out = ""
    open(context, prompt, title, subtitle) { key, err -> out = if (key == null) err else use(key) }
    return out
  }

  /**
   * K2 for a request that gives it to the store (`set_device_key
   * {mainKey}`, `split {mainKey}`), made if this phone keeps none that
   * opens: the kept one, released through the prompt, when there is one;
   * else a new random key, sealed through the prompt beside the old file
   * and put in place only once [use] answered "", so the file never holds
   * a key the store did not take. One prompt either way. [use]'s answer,
   * or why there was no key; a prompt the person backed out of is
   * [CANCELLED] and makes nothing new.
   */
  fun turnOnWith(context: Context, prompt: Prompt, title: String, subtitle: String, use: (ByteArray) -> String): String {
    if (saved(context)) {
      val (kept, err) = unseal(context, prompt, title, subtitle)
      if (kept != null) {
        try {
          return use(kept)
        } finally {
          kept.fill(0)
        }
      }
      // The person said no, or the prompt failed: nothing new behind their back.
      if (err == CANCELLED || err.startsWith("error:")) return err
      Log.w(TAG, "the kept presence key will not open ($err); making a new one")
    }
    return make(context, prompt, title, subtitle, use)
  }

  /** The sealed key and its Keystore entry gone. */
  fun forget(context: Context) {
    file(context).delete()
    File(file(context).path + ".new").delete()
    try {
      sealer.forget()
    } catch (e: Exception) {
      Log.w(TAG, "the Keystore entry stays: $e")
    }
  }

  /**
   * A new K2: the old sealing key dropped (it opens nothing kept, or there
   * is none, and a new one is made with what the phone can do now: bound to
   * the person once a lock screen exists), sealed through the prompt into
   * `presence-key.sealed.new`, given to [use], renamed into place on "".
   */
  private fun make(context: Context, prompt: Prompt, title: String, subtitle: String, use: (ByteArray) -> String): String {
    val key = ByteArray(KEY_BYTES).also { SecureRandom().nextBytes(it) }
    val f = file(context)
    val next = File(f.path + ".new")
    try {
      try {
        sealer.forget()
      } catch (e: Exception) {
        Log.w(TAG, "the old Keystore entry stays: $e")
      }
      val cipher = authorised(context, sealer.encrypter(context), prompt, title, subtitle)
      if (cipher.first == null) return cipher.second
      val c = cipher.first!!
      c.updateAAD(AAD)
      val iv = c.iv
      if (iv == null || iv.size != IV_BYTES) return "the presence key's seal has no iv"
      next.writeBytes(byteArrayOf(VERSION) + iv + c.doFinal(key))
      val err = use(key)
      if (err.isNotEmpty()) {
        next.delete()
        return err
      }
      if (!next.renameTo(f)) {
        next.delete()
        return "could not keep the presence key"
      }
      return ""
    } catch (e: Exception) {
      next.delete()
      return e.message ?: e.toString()
    } finally {
      key.fill(0)
    }
  }

  /** The kept K2 and "", or null and why not. The caller zeroes the bytes. */
  private fun unseal(context: Context, prompt: Prompt, title: String, subtitle: String): Pair<ByteArray?, String> {
    val f = file(context)
    if (!f.isFile) return null to NO_KEY
    return try {
      val blob = f.readBytes()
      if (blob.isEmpty() || blob[0] != VERSION) return null to "the presence key's file is of another version"
      if (blob.size < 1 + IV_BYTES + 16) return null to "the presence key's file is too short"
      val iv = blob.copyOfRange(1, 1 + IV_BYTES)
      val (c, err) = authorised(context, sealer.decrypter(iv), prompt, title, subtitle)
      if (c == null) return null to err
      c.updateAAD(AAD)
      val key = c.doFinal(blob, 1 + IV_BYTES, blob.size - 1 - IV_BYTES)
      if (key.size != KEY_BYTES) {
        key.fill(0)
        return null to "the presence key is not $KEY_BYTES bytes"
      }
      key to ""
    } catch (e: Exception) {
      Log.w(TAG, "the presence key would not open: $e")
      null to (e.message ?: e.toString())
    }
  }

  /**
   * The cipher, authorised: through the prompt when the sealing key needs
   * the person, as it is when there is no lock to ask about.
   */
  private fun authorised(context: Context, cipher: Cipher, prompt: Prompt, title: String, subtitle: String): Pair<Cipher?, String> {
    if (!sealer.authBound(context)) return cipher to ""
    val answer = prompt.ask(cipher, title, subtitle)
    return answer.cipher to (if (answer.cipher == null) answer.error.ifEmpty { CANCELLED } else "")
  }

  /**
   * The framework's BiometricPrompt (minSdk 30 has BIOMETRIC_STRONG |
   * DEVICE_CREDENTIAL together; no androidx.biometric), shown on the main
   * thread with the cipher as its CryptoObject, while the caller's thread
   * (MainActivity's deviceWork) waits for the answer. A person who backs
   * out answers [CANCELLED]; anything else the prompt reports is
   * `error:<its message>`; a finger that does not match is not an answer,
   * the prompt stays and says so itself.
   */
  class SystemPrompt(private val activity: Activity) : Prompt {
    override fun ask(cipher: Cipher, title: String, subtitle: String): Answer {
      if (Looper.myLooper() == Looper.getMainLooper()) return Answer(null, "error:the prompt was asked for on the main thread")
      val answer = AtomicReference<Answer?>(null)
      val latch = CountDownLatch(1)
      val cancel = CancellationSignal()
      fun answered(a: Answer) {
        if (answer.compareAndSet(null, a)) latch.countDown()
      }
      activity.runOnUiThread {
        try {
          val prompt = BiometricPrompt.Builder(activity)
            .setTitle(title.ifEmpty { "another.im" })
            .apply { if (subtitle.isNotEmpty()) setSubtitle(subtitle) }
            .setAllowedAuthenticators(BIOMETRIC_STRONG or DEVICE_CREDENTIAL)
            .build()
          prompt.authenticate(
            BiometricPrompt.CryptoObject(cipher), cancel, activity.mainExecutor,
            object : BiometricPrompt.AuthenticationCallback() {
              override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                answered(Answer(result.cryptoObject?.cipher ?: cipher, ""))
              }

              override fun onAuthenticationError(code: Int, message: CharSequence) {
                answered(
                  Answer(
                    null,
                    when (code) {
                      BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED,
                      BiometricPrompt.BIOMETRIC_ERROR_CANCELED -> CANCELLED
                      else -> "error:$message"
                    },
                  )
                )
              }
            },
          )
        } catch (e: RuntimeException) {
          answered(Answer(null, "error:${e.message ?: e.javaClass.simpleName}"))
        }
      }
      // Long enough for anyone; past it the prompt is taken down and the action ends.
      if (!latch.await(PROMPT_WAIT_MIN, TimeUnit.MINUTES)) {
        activity.runOnUiThread { cancel.cancel() }
        answered(Answer(null, CANCELLED))
      }
      return answer.get() ?: Answer(null, CANCELLED)
    }

    private companion object {
      const val PROMPT_WAIT_MIN = 5L
    }
  }

  /**
   * The Keystore's AES-256-GCM key bound to the person (see the header):
   * StrongBox where the phone has one, the TEE otherwise; where no secure
   * lock screen exists, an unbound key and [authBound] false.
   */
  object KeystoreSealer : Sealer {
    private const val STORE = "AndroidKeyStore"
    private const val TRANSFORM = "AES/GCM/NoPadding"

    private fun keyStore() = KeyStore.getInstance(STORE).apply { load(null) }

    private fun existing(): SecretKey? = keyStore().getKey(ALIAS, null) as? SecretKey

    override fun authBound(context: Context): Boolean {
      val key = existing()
      if (key != null) {
        val info = SecretKeyFactory.getInstance(key.algorithm, STORE).getKeySpec(key, KeyInfo::class.java) as KeyInfo
        return info.isUserAuthenticationRequired
      }
      return context.getSystemService(KeyguardManager::class.java)?.isDeviceSecure == true
    }

    private fun secretKey(): SecretKey {
      existing()?.let { return it }
      return try {
        generateBound()
      } catch (e: Exception) {
        // No secure lock screen: the Keystore will not make a key that
        // needs one. K2 is then a plain stored key, and says so (authBound).
        Log.w(TAG, "no key bound to the person can be made here ($e); the presence key is sealed under a plain key")
        generate(inStrongBox = false, bound = false)
      }
    }

    private fun generateBound(): SecretKey = try {
      generate(inStrongBox = true, bound = true)
    } catch (e: StrongBoxUnavailableException) {
      // A phone without StrongBox says so by refusing the first.
      Log.i(TAG, "no StrongBox for the presence key, the TEE keeps it")
      generate(inStrongBox = false, bound = true)
    }

    private fun generate(inStrongBox: Boolean, bound: Boolean): SecretKey {
      val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .setIsStrongBoxBacked(inStrongBox)
        .apply {
          if (bound) {
            setUserAuthenticationRequired(true)
            setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL)
            setUnlockedDeviceRequired(true)
            // Not invalidated by a new fingerprint: see the header.
            setInvalidatedByBiometricEnrollment(false)
          } else {
            setUserAuthenticationRequired(false)
          }
        }
        .build()
      val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE)
      gen.init(spec)
      return gen.generateKey()
    }

    override fun encrypter(context: Context): Cipher {
      val c = Cipher.getInstance(TRANSFORM)
      c.init(Cipher.ENCRYPT_MODE, secretKey())
      return c
    }

    override fun decrypter(iv: ByteArray): Cipher {
      val key = existing() ?: error("no Keystore key for the presence key")
      val c = Cipher.getInstance(TRANSFORM)
      try {
        c.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
      } catch (e: KeyPermanentlyInvalidatedException) {
        // The screen lock was removed: the key is gone for good.
        error("the presence key's Keystore entry was invalidated")
      }
      return c
    }

    override fun forget() {
      keyStore().deleteEntry(ALIAS)
    }
  }
}
