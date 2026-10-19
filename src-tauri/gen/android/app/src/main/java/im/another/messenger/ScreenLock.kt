package im.another.messenger

import android.app.Activity
import android.content.Context
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG
import android.hardware.biometrics.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import android.hardware.biometrics.BiometricPrompt
import android.os.CancellationSignal

/**
 * The app lock on Android is the phone's own screen lock (state/app-lock.ts,
 * the user's ruling of 2026-10-12: "maybe we just use phone's vault just like
 * an iphone"): the system's prompt, which takes a strong fingerprint or face
 * and falls back to the phone's PIN, pattern or password. The phone counts
 * the tries and makes the waits, in its own hardware where it has it, so the
 * app keeps no PIN of its own here.
 *
 * It gates the screen, as the app PIN did. The store's call-tier key (K1,
 * DeviceUnlock.kt) is not bound to it, so a push and a call answered over
 * the lock screen still open accounts.db while the phone is locked. Since
 * the split vault (the split-vault design, 2026-10-20) the main tier's key
 * (K2, PresenceUnlock.kt) is bound to this same prompt -- the same
 * authenticators, BIOMETRIC_STRONG | DEVICE_CREDENTIAL, but through a
 * CryptoObject, so the Keystore and not this app enforces it -- and the
 * page lifts its app lock when the bridge's `open-main` succeeds (app-lock.ts
 * grantFromStore), so the person sees one prompt at start, not two. This
 * prompt stays the app lock's after time away, which drops no key.
 * The framework's BiometricPrompt, not androidx.biometric: minSdk 30
 * has BIOMETRIC_STRONG | DEVICE_CREDENTIAL together.
 */
object ScreenLock {
  private const val ALLOWED = BIOMETRIC_STRONG or DEVICE_CREDENTIAL

  /** One prompt at a time; a second ask while one is up is refused. */
  @Volatile private var asking = false

  /** Whether the phone has a screen lock the prompt can ask for. */
  fun available(context: Context): Boolean {
    val manager = context.getSystemService(BiometricManager::class.java) ?: return false
    return manager.canAuthenticate(ALLOWED) == BiometricManager.BIOMETRIC_SUCCESS
  }

  /**
   * The prompt, on the main thread; [done] gets "" once the person proved it
   * is them, `cancelled` when they backed out, `busy` while another prompt is
   * up, or `error:<why>`. A finger that does not match is not an answer: the
   * prompt stays and says so itself.
   */
  fun ask(activity: Activity, title: String, subtitle: String, done: (String) -> Unit) {
    if (asking) {
      done("busy")
      return
    }
    if (!available(activity)) {
      done("error:no screen lock")
      return
    }
    asking = true
    // A prompt that cannot be built or shown answers at once, and lets go,
    // rather than leaving every later ask `busy` for the life of the app.
    try {
      val prompt = BiometricPrompt.Builder(activity)
        .setTitle(title)
        .apply { if (subtitle.isNotEmpty()) setSubtitle(subtitle) }
        .setAllowedAuthenticators(ALLOWED)
        .build()
      prompt.authenticate(CancellationSignal(), activity.mainExecutor, object : BiometricPrompt.AuthenticationCallback() {
        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
          asking = false
          done("")
        }

        override fun onAuthenticationError(code: Int, message: CharSequence) {
          asking = false
          done(
            when (code) {
              BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED, BiometricPrompt.BIOMETRIC_ERROR_CANCELED -> "cancelled"
              else -> "error:$message"
            }
          )
        }
      })
    } catch (e: RuntimeException) {
      asking = false
      done("error:${e.message ?: e.javaClass.simpleName}")
    }
  }
}
