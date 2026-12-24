package im.another.messenger

import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.security.KeyStoreException
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.UserNotAuthenticatedException
import javax.crypto.AEADBadTagException

/**
 * Why the messages did not open, as one word the page puts in plain words
 * (state/storage.ts `presenceFailure`; forge #303). The phone's biometric
 * service can get stuck until a reboot (other apps fail too): the prompt
 * then errs at once or never shows, and the page must say that, not that
 * the store is damaged. Only [DAMAGED] (a seal whose tag does not match)
 * and [GONE] (the key lost for good) say the messages cannot be opened.
 *
 * Plain JVM: the codes are BiometricPrompt's constants, the exceptions the
 * Keystore's, so src/test maps every one without a phone.
 */
object UnlockFailure {
  /** The fingerprint or face service did not answer (HW_UNAVAILABLE, UNABLE_TO_PROCESS, VENDOR, ...). */
  const val STUCK = "unlock:stuck"

  /** The phone has no fingerprint or face hardware (HW_NOT_PRESENT). */
  const val NO_HARDWARE = "unlock:no-hardware"

  /** Too many tries for now (LOCKOUT). */
  const val LOCKOUT = "unlock:lockout"

  /** Biometrics locked until the screen lock is used (LOCKOUT_PERMANENT). */
  const val LOCKOUT_PERMANENT = "unlock:lockout-permanent"

  /** No fingerprint or face enrolled (NO_BIOMETRICS). */
  const val NO_BIOMETRICS = "unlock:no-biometrics"

  /** No PIN, pattern or password set (NO_DEVICE_CREDENTIAL). */
  const val NO_CREDENTIAL = "unlock:no-credential"

  /** The system took the prompt down (CANCELED: another app, the screen off; TIMEOUT: nobody touched the sensor in its time). */
  const val INTERRUPTED = "unlock:interrupted"

  /** The prompt never showed and nothing answered within [PresenceUnlock.SystemPrompt.appearMs]. */
  const val NO_PROMPT = "unlock:no-prompt"

  /** The Keystore failed for a passing reason (busy, not answering). */
  const val KEYSTORE = "unlock:keystore"

  /** The Keystore wants the person and did not get them (UserNotAuthenticatedException: a locked phone, an unconfirmed prompt). */
  const val NOT_CONFIRMED = "unlock:not-confirmed"

  /** The key is lost for good (KeyPermanentlyInvalidatedException, no entry, no sealed file). */
  const val GONE = "unlock:gone"

  /** The sealed key does not open under its Keystore key (AEADBadTagException, a corrupted Keystore entry): a real decrypt failure. */
  const val DAMAGED = "unlock:damaged"

  /** Every word above. */
  val ALL = listOf(STUCK, NO_HARDWARE, LOCKOUT, LOCKOUT_PERMANENT, NO_BIOMETRICS, NO_CREDENTIAL, INTERRUPTED, NO_PROMPT, KEYSTORE, NOT_CONFIRMED, GONE, DAMAGED)

  /** Those after which the screen lock alone (DEVICE_CREDENTIAL) may still work. */
  val CREDENTIAL_HELPS = setOf(STUCK, NO_HARDWARE, LOCKOUT, LOCKOUT_PERMANENT, NO_BIOMETRICS, NO_PROMPT)

  /**
   * BiometricPrompt's onAuthenticationError code as the page's word:
   * [PresenceUnlock.CANCELLED] for the person backing out (USER_CANCELED;
   * the prompt allows the screen lock, so it has no negative button), else
   * what went wrong. An unknown code (a vendor's, a
   * newer Android's) is [STUCK]: the prompt could not do its job.
   */
  fun fromPrompt(code: Int): String =
    when (code) {
      BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED -> PresenceUnlock.CANCELLED
      BiometricPrompt.BIOMETRIC_ERROR_CANCELED, BiometricPrompt.BIOMETRIC_ERROR_TIMEOUT -> INTERRUPTED
      BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT -> LOCKOUT
      BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT_PERMANENT -> LOCKOUT_PERMANENT
      BiometricPrompt.BIOMETRIC_ERROR_NO_BIOMETRICS -> NO_BIOMETRICS
      BiometricPrompt.BIOMETRIC_ERROR_HW_NOT_PRESENT -> NO_HARDWARE
      BiometricPrompt.BIOMETRIC_ERROR_NO_DEVICE_CREDENTIAL -> NO_CREDENTIAL
      else -> STUCK
    }

  /**
   * A Keystore exception as the page's word, by what is in its cause chain
   * (the Keystore wraps them: IllegalBlockSizeException around a
   * KeyStoreException, InvalidKeyException around UserNotAuthenticated).
   * Android 13 also says which Keystore errors are for good: a key gone or
   * corrupted would fail for ever, so it is no "try again".
   */
  fun fromKeystore(e: Throwable): String {
    var c: Throwable? = e
    var depth = 0
    while (c != null && depth < 8) {
      when (c) {
        is KeyPermanentlyInvalidatedException, is PresenceUnlock.KeyGone -> return GONE
        is UserNotAuthenticatedException -> return NOT_CONFIRMED
        is AEADBadTagException -> return DAMAGED
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && c is KeyStoreException) {
        when (c.numericErrorCode) {
          KeyStoreException.ERROR_KEY_DOES_NOT_EXIST -> return GONE
          KeyStoreException.ERROR_KEY_CORRUPTED -> return DAMAGED
        }
      }
      c = c.cause
      depth++
    }
    return KEYSTORE
  }

  /** Whether `why` is one of these words. */
  fun isWord(why: String): Boolean = why in ALL
}
