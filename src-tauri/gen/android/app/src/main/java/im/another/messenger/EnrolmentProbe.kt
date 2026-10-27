package im.another.messenger

import android.content.Context
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Log
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

/**
 * Whether the phone's biometrics changed since the messages were opened
 * (the Kraken-style lock of 2026-10-27, DeviceLock.kt): a small Keystore
 * key that encrypts nothing, made with
 * `setInvalidatedByBiometricEnrollment(true)` and bound to a strong
 * biometric for every use, which the Keystore itself invalidates for ever
 * the moment a fingerprint or face is enrolled or the last one removed.
 * Initialising a cipher with it needs no one (a per-use key is authorised
 * at the operation, never done here) and throws
 * KeyPermanentlyInvalidatedException once it is invalidated: that is the
 * whole probe.
 *
 * K2's own sealing key is NOT invalidated by an enrolment (PresenceUnlock's
 * header: it is the only key to the messages), so this separate key is how
 * a new fingerprint added by someone who knows the phone's PIN is caught:
 * the open messages close (DeviceLock's ENROLMENT_CHANGED) and the next
 * look needs a fresh BiometricPrompt, which the person who added the finger
 * can pass, but no longer silently with the app as it was left open.
 *
 * What it remembers (shared prefs [PREFS], [KEY]): `made` while a probe
 * exists, `none` where none could be made (no strong biometric enrolled:
 * the key needs one), absent before the first look. So:
 * - `made`, and the key invalidated, missing or unreadable (the Keystore
 *   failing to say: fail closed): changed; made again.
 * - `none`, and a key can be made now: a biometric was enrolled where there
 *   was none: changed.
 * - absent: the first look; made (or `none`), nothing changed.
 * A phone with no secure lock screen is not looked at: its messages close
 * whenever the app leaves the foreground anyway (DeviceLock).
 *
 * Plain JVM apart from [KeystoreKeys]: src/test swaps [keys].
 */
object EnrolmentProbe {
  private const val TAG = "anotherim"

  const val ALIAS = "anotherim-enrolment-probe"
  const val PREFS = "anotherim-enrolment"
  const val KEY = "probe"
  const val MADE = "made"
  const val NONE = "none"

  /** The probe key itself: the Keystore on a phone, a stand-in in src/test. */
  interface Keys {
    /** Whether the probe key exists and the Keystore still takes it (false: invalidated or missing). */
    fun intact(): Boolean

    /** A new probe key (an old one dropped first); false where none can be made (no strong biometric enrolled). */
    fun make(context: Context): Boolean

    fun drop()
  }

  @Volatile var keys: Keys = KeystoreKeys

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  /** What was remembered: [MADE], [NONE] or null. */
  fun state(context: Context): String? = prefs(context).getString(KEY, null)

  /**
   * Whether the enrolment changed since the last look (see the header);
   * the probe is made again either way. Never throws. With a probe made,
   * a Keystore that will not say whether it still takes it (any exception
   * other than the invalidation itself: KeyStoreException,
   * ProviderException, another InvalidKeyException) counts as changed:
   * fail closed, one fingerprint, rather than a silent reopen over a change
   * the Keystore reported differently (the audit of 2026-10-27, finding 8).
   * Before any probe was made, a Keystore that does not answer counts as
   * no change, and is asked again at the next look.
   */
  @Synchronized
  fun changed(context: Context): Boolean {
    val app = context.applicationContext
    return try {
      val before = state(app)
      when {
        before == MADE && intactOrNot() -> false
        before == MADE -> {
          remake(app)
          true
        }
        before == NONE -> remake(app)
        else -> {
          remake(app)
          false
        }
      }
    } catch (e: Exception) {
      Log.w(TAG, "the enrolment probe did not answer: $e")
      false
    }
  }

  /** [Keys.intact], and false where it throws (fail closed, see [changed]). */
  private fun intactOrNot(): Boolean = try {
    keys.intact()
  } catch (e: Exception) {
    Log.w(TAG, "the enrolment probe could not be read; counted as changed: $e")
    false
  }

  /**
   * The sensor cannot answer now (BIOMETRIC_ERROR_HW_UNAVAILABLE: busy with
   * the keyguard at the unlock): no probe made and nothing remembered, so
   * the next look is not a change from "none" (the audit of 2026-10-27, the
   * relock race: such a look dropped the copy and asked for the fingerprint).
   */
  class Unavailable : Exception("the biometric sensor is not available now")

  /** The probe made afresh and remembered; true when one exists now. */
  private fun remake(context: Context): Boolean {
    val made = try {
      keys.make(context)
    } catch (e: Unavailable) {
      Log.i(TAG, "no enrolment probe made now: ${e.message}; looked at again later")
      return false
    } catch (e: Exception) {
      Log.w(TAG, "no enrolment probe could be made: $e")
      false
    }
    prefs(context).edit().putString(KEY, if (made) MADE else NONE).commit()
    return made
  }

  /** Forgotten (src/test, and nothing else). */
  fun forget(context: Context) {
    prefs(context).edit().remove(KEY).commit()
    try {
      keys.drop()
    } catch (_: Exception) {
    }
  }

  /** The Keystore's AES key behind the probe (see the header). */
  object KeystoreKeys : Keys {
    private const val STORE = "AndroidKeyStore"
    private const val TRANSFORM = "AES/GCM/NoPadding"

    /** BiometricManager's word: a strong biometric is enrolled (the key cannot be made without one). */
    val SYSTEM_BIOMETRIC: (Context) -> Boolean = { context ->
      context.getSystemService(BiometricManager::class.java)?.canAuthenticate(BIOMETRIC_STRONG) == BiometricManager.BIOMETRIC_SUCCESS
    }

    /** [SYSTEM_BIOMETRIC]; src/test may swap it. */
    @Volatile var hasBiometric: (Context) -> Boolean = SYSTEM_BIOMETRIC

    private fun keyStore() = KeyStore.getInstance(STORE).apply { load(null) }

    override fun intact(): Boolean {
      val key = keyStore().getKey(ALIAS, null) as? SecretKey ?: return false
      return try {
        Cipher.getInstance(TRANSFORM).init(Cipher.ENCRYPT_MODE, key)
        true
      } catch (e: KeyPermanentlyInvalidatedException) {
        false
      }
    }

    /** BiometricManager's word that the sensor is only busy for now; src/test may swap it. */
    @Volatile var sensorBusy: (Context) -> Boolean = { context ->
      context.getSystemService(BiometricManager::class.java)?.canAuthenticate(BIOMETRIC_STRONG) ==
        BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE
    }

    override fun make(context: Context): Boolean {
      // Before the old probe goes: a busy sensor changes nothing.
      if (sensorBusy(context)) throw Unavailable()
      drop()
      if (!hasBiometric(context)) return false
      val spec = spec()
      val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE)
      gen.init(spec)
      gen.generateKey()
      return true
    }

    /** The probe's spec: a strong biometric for every use, invalidated by any enrolment change. */
    fun spec(): KeyGenParameterSpec =
      KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .setUserAuthenticationRequired(true)
        .setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
        .setInvalidatedByBiometricEnrollment(true)
        .build()

    override fun drop() {
      keyStore().deleteEntry(ALIAS)
    }
  }
}
