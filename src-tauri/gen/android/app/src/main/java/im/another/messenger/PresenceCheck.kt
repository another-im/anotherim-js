package im.another.messenger

import android.app.Activity
import android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG
import android.hardware.biometrics.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import android.hardware.biometrics.BiometricPrompt
import android.os.CancellationSignal
import android.os.Looper
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * "Is it you?", asked before something the person holding the unlocked
 * phone should not be able to do alone: showing a code that signs the
 * account in on another device, and letting another device fetch the
 * account's encrypted history (the page's state/owner-check.ts,
 * `AndroidShell.confirmPresence`). The system's prompt, a fingerprint or
 * the screen lock, and nothing more: no key is released by it (that is
 * PresenceUnlock's K2, which opens the messages), so it works on a store
 * that is not split and one that is not encrypted.
 *
 * The answer is "" for yes, [PresenceUnlock.CANCELLED] when the person
 * backed out, [NO_LOCK] on a phone with no secure lock screen, where there
 * is nothing to ask and the page goes on as a desktop does, or
 * `error:<why>`.
 */
object PresenceCheck {
  const val NO_LOCK = "no-lock"

  /** Asks the person and blocks until they answered; a stand-in in src/test. Never called on the main thread. */
  fun interface Asker {
    fun ask(title: String, subtitle: String): String
  }

  /** Who asks, for an activity: the system's prompt; a stand-in in src/test (MainActivity.confirmPresence). */
  var askerFor: (Activity) -> Asker = { SystemAsker(it) }

  /** [secure]: whether the phone has a secure lock screen (KeyguardManager.isDeviceSecure). */
  fun confirm(secure: Boolean, asker: Asker, title: String, subtitle: String): String =
    if (!secure) NO_LOCK else asker.ask(title, subtitle)

  /**
   * The framework's BiometricPrompt with no CryptoObject, as
   * PresenceUnlock.SystemPrompt shows its own: on the main thread, while
   * the caller's thread waits. A finger that does not match is not an
   * answer; the prompt stays and says so itself.
   */
  class SystemAsker(private val activity: Activity) : Asker {
    override fun ask(title: String, subtitle: String): String {
      if (Looper.myLooper() == Looper.getMainLooper()) return "error:the prompt was asked for on the main thread"
      val answer = AtomicReference<String?>(null)
      val latch = CountDownLatch(1)
      val cancel = CancellationSignal()
      fun answered(a: String) {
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
            cancel, activity.mainExecutor,
            object : BiometricPrompt.AuthenticationCallback() {
              override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = answered("")

              override fun onAuthenticationError(code: Int, message: CharSequence) {
                answered(
                  when (code) {
                    BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED,
                    BiometricPrompt.BIOMETRIC_ERROR_CANCELED -> PresenceUnlock.CANCELLED
                    else -> "error:$message"
                  }
                )
              }
            },
          )
        } catch (e: RuntimeException) {
          answered("error:${e.message ?: e.javaClass.simpleName}")
        }
      }
      // Long enough for anyone; past it the prompt is taken down.
      if (!latch.await(PROMPT_WAIT_MIN, TimeUnit.MINUTES)) {
        activity.runOnUiThread { cancel.cancel() }
        answered(PresenceUnlock.CANCELLED)
      }
      return answer.get() ?: PresenceUnlock.CANCELLED
    }

    private companion object {
      const val PROMPT_WAIT_MIN = 5L
    }
  }
}
