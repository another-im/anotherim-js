package im.another.messenger

import android.app.KeyguardManager
import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.os.SystemClock
import android.util.Log
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * K2 kept for the silent reopen at the phone's unlock (the user,
 * 2026-10-27, "YES" to: "the app could close the messages whenever the
 * phone locks and silently reopen them at unlock. Then Android would guard
 * them while the phone is locked too, but each unlock would reload the
 * app's page.").
 *
 * A copy of K2, wrapped (AES-256-GCM) under a Keystore key of its own,
 * [ALIAS], made with `setUnlockedDeviceRequired(true)` and NO user
 * authentication: no BiometricPrompt opens it, but while the phone is
 * locked the Keystore refuses it to everyone, this process included, so
 * behind the lock screen the copy cannot be unwrapped, by the app itself
 * either. That is the Keystore's guarantee for the blob, not for the
 * process's heap: K2 reaches libtacky as base64 in JVM strings (immutable,
 * released, not zeroed; DeviceUnlock.unlockArgs), so earlier copies of it
 * may linger in freed memory until reused, readable only to someone who
 * can read this process's memory (the audit of 2026-10-27, finding 7). The
 * byte arrays here are zeroed. The wrapped
 * blob lives in this object's memory only, never on disk: a process that
 * dies (swiped, killed, a reboot) loses it, and the next open needs the
 * fingerprint. Like every AndroidKeyStore key the wrapping key never leaves
 * the TEE; it is made afresh for every copy and deleted with it, so no key
 * outlives the copy it wraps.
 *
 * When the copy is made: whenever K2 has just opened (or kept open) the
 * messages through Kotlin -- the fingerprint's `open-main`, `on`, `split`,
 * encryption by default, and each silent reopen -- on a phone with a
 * secure lock screen ([keep]). Not at the moment the phone locks: K2 is in
 * libtacky's memory then, not Kotlin's, and the Keystore refuses an
 * unlocked-device-required key for encryption too as soon as the keyguard
 * locks, which a press of the power button does at once. Holding the copy
 * while the messages are open adds nothing to reach: K2 is in the process
 * then anyway.
 *
 * Each copy opens the messages once ([take]) and is dropped; the reopen
 * makes the next one. [drop] (the task gone, the biometrics changed, Lock
 * now, a phone with no secure lock leaving the foreground) loses it and
 * its key, so the next open needs the fingerprint.
 *
 * minSdk is 30: `setUnlockedDeviceRequired` (API 28) is always there.
 * Without a secure lock screen it means nothing, so no copy is made there
 * ([keep] answers false) and DeviceLock keeps the plain rule (closed when
 * the app leaves the foreground, the fingerprint -- or nothing, there --
 * at the next open).
 *
 * Plain JVM apart from [KeystoreKeys]: src/test swaps [keys].
 */
object Relock {
  private const val TAG = "anotherim"

  const val ALIAS = "anotherim-relock-key"

  /** Bound into every wrap, so no other blob passes for this one. */
  private val AAD = "another.im relock K2 v1".toByteArray()

  private const val IV_BYTES = 12

  /** How long [take] waits before its one retry (the Keystore told of the unlock a moment after the broadcast). */
  @Volatile var retryMs = 300L

  /** The wrapping key: the Keystore on a phone, a stand-in in src/test. */
  interface Keys {
    /** A new wrapping key (an old one dropped first), and a cipher in ENCRYPT_MODE under it. */
    fun encrypter(): Cipher

    /** A cipher in DECRYPT_MODE under the wrapping key for `iv`; [Gone] when there is no key, or the Keystore invalidated it. */
    fun decrypter(iv: ByteArray): Cipher

    fun drop()
  }

  /** The wrapping key is gone for good: the copy opens nothing. */
  class Gone(why: String) : Exception(why)

  @Volatile var keys: Keys = KeystoreKeys

  /** iv | ciphertext+tag; only in memory. Written under the object's lock, read without it ([held]). */
  @Volatile private var wrapped: ByteArray? = null

  /**
   * The messages were closed because the phone locked, with a copy held:
   * the next unlock reopens them ([DeviceLock]). Cleared by the reopen and
   * by [drop].
   */
  @Volatile var closedForLock = false

  /** Whether a copy is held; never waits on a [take] under way. */
  fun held(): Boolean = wrapped != null

  /**
   * When the last silent reopen opened the messages (SystemClock.elapsedRealtime),
   * 0 for none: [pending] stays true for [REOPEN_GRACE_MS] after it, so a
   * gate drawn again before libtacky's `<Unlocked>` reached the page does
   * not put the fingerprint prompt up over a tier already open.
   */
  @Volatile var reopenedAt = 0L

  const val REOPEN_GRACE_MS = 5_000L

  /**
   * A silent reopen is under way (DeviceLock.reopen): [take] has dropped
   * the copy but the tier is not open yet, and [pending] must not read
   * false in between, or the page's gate puts the fingerprint prompt up
   * over a reopen that then opens the messages under it (the user,
   * 2026-10-27: a cancel of that prompt showed the chats).
   */
  @Volatile var reopening = false

  /** The clock [pending] reads; src/test may swap it. */
  @Volatile var clock: () -> Long = { SystemClock.elapsedRealtime() }

  /**
   * Whether a silent reopen is coming, or has just opened the messages:
   * closed for the lock with a copy held, or within [REOPEN_GRACE_MS] of
   * the reopen (the page's gate only waits then).
   */
  fun pending(): Boolean {
    // Not `held()`: the reopen takes the copy before the tier is open.
    if (closedForLock || reopening) return true
    val at = reopenedAt
    return at != 0L && clock() - at in 0 until REOPEN_GRACE_MS
  }

  private fun secure(context: Context): Boolean =
    context.getSystemService(KeyguardManager::class.java)?.isDeviceSecure == true

  private fun keyguardLocked(context: Context): Boolean =
    context.getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == true

  /**
   * A copy of [k2] (32 bytes; not kept, not zeroed here) for the next
   * lock, under a fresh wrapping key; any earlier copy and its key go.
   * Only behind a secure lock screen; false where no copy was made.
   */
  @Synchronized
  fun keep(context: Context, k2: ByteArray): Boolean {
    // A new copy: the messages are open now, whatever closed them before.
    closedForLock = false
    clear()
    if (!secure(context.applicationContext)) return false
    return try {
      val c = keys.encrypter()
      c.updateAAD(AAD)
      val iv = c.iv ?: throw IllegalStateException("no iv")
      if (iv.size != IV_BYTES) throw IllegalStateException("an iv of ${iv.size} bytes")
      wrapped = iv + c.doFinal(k2)
      true
    } catch (e: Exception) {
      Log.w(TAG, "no copy of the messages' key for the unlock: $e")
      clear()
      false
    }
  }

  /**
   * K2 from the copy, once: the copy and its key are dropped whatever the
   * answer, except for a refusal while the keyguard is still locked (the
   * Keystore's own guard, a reopen asked too soon), which leaves it for the
   * next unlock. A refusal with the keyguard gone is tried once more after
   * [retryMs]. null where there is no copy or it would not open; the
   * caller zeroes the bytes.
   */
  fun take(context: Context): ByteArray? {
    var tries = 0
    while (true) {
      when (val r = takeOnce(context, retry = tries++ < 1)) {
        is Taken.Key -> return r.k2
        Taken.Nothing -> return null
        // Slept outside the object's lock, so keep and drop are not held up (the audit of 2026-10-27, finding 9).
        Taken.Again -> Thread.sleep(retryMs)
      }
    }
  }

  private sealed class Taken {
    class Key(val k2: ByteArray) : Taken()
    object Nothing : Taken()
    object Again : Taken()
  }

  /** One try of [take], under the object's lock; [retry]: a refusal with the keyguard gone may be tried again. */
  @Synchronized
  private fun takeOnce(context: Context, retry: Boolean): Taken {
    val blob = wrapped ?: return Taken.Nothing
    return try {
      val c = keys.decrypter(blob.copyOfRange(0, IV_BYTES))
      c.updateAAD(AAD)
      val k2 = c.doFinal(blob, IV_BYTES, blob.size - IV_BYTES)
      clear()
      Taken.Key(k2)
    } catch (e: Gone) {
      Log.w(TAG, "the copy of the messages' key is gone: ${e.message}")
      clear()
      Taken.Nothing
    } catch (e: Exception) {
      when {
        keyguardLocked(context) -> {
          Log.i(TAG, "the phone is still locked; the copy waits for the unlock ($e)")
          Taken.Nothing
        }
        retry -> Taken.Again
        else -> {
          Log.w(TAG, "the copy of the messages' key would not open: $e")
          clear()
          Taken.Nothing
        }
      }
    }
  }

  /** The copy and its key gone: the next open needs the fingerprint. */
  @Synchronized
  fun drop() {
    closedForLock = false
    reopenedAt = 0L
    clear()
  }

  private fun clear() {
    wrapped?.fill(0)
    wrapped = null
    try {
      keys.drop()
    } catch (e: Exception) {
      Log.w(TAG, "the relock key stays in the Keystore: $e")
    }
  }

  /** The Keystore's AES key behind the copy (see the header). */
  object KeystoreKeys : Keys {
    private const val STORE = "AndroidKeyStore"
    private const val TRANSFORM = "AES/GCM/NoPadding"

    private fun keyStore() = KeyStore.getInstance(STORE).apply { load(null) }

    /** The wrapping key's spec: refused behind the lock screen, asks for no one, the TEE's (StrongBox is too slow for every lock). */
    fun spec(): KeyGenParameterSpec =
      KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .setUserAuthenticationRequired(false)
        .setUnlockedDeviceRequired(true)
        .build()

    override fun encrypter(): Cipher {
      drop()
      val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE)
      gen.init(spec())
      val key = gen.generateKey()
      return Cipher.getInstance(TRANSFORM).apply { init(Cipher.ENCRYPT_MODE, key) }
    }

    override fun decrypter(iv: ByteArray): Cipher {
      val key = keyStore().getKey(ALIAS, null) as? SecretKey ?: throw Gone("no Keystore key for the copy")
      return try {
        Cipher.getInstance(TRANSFORM).apply { init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv)) }
      } catch (e: KeyPermanentlyInvalidatedException) {
        throw Gone("the copy's Keystore key was invalidated")
      }
    }

    override fun drop() {
      val ks = keyStore()
      if (ks.containsAlias(ALIAS)) ks.deleteEntry(ALIAS)
    }
  }
}
