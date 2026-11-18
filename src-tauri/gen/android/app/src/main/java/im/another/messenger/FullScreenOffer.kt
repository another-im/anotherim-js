package im.another.messenger

import android.app.Activity
import android.app.Dialog
import android.app.KeyguardManager
import android.content.Context
import android.os.Build
import com.google.android.material.dialog.MaterialAlertDialogBuilder

/**
 * The one-time offer of "calls over the lock screen" (r14). Android 14+
 * lets an app's ringing call fill a locked or dark screen only with
 * USE_FULL_SCREEN_INTENT, which the system withholds from many installs; the
 * ring's CallStyle notice still shows Decline and Answer without it, but the
 * phone does not wake into the call screen. A call that rang here without it
 * makes the offer [due]; the next time the app is opened, unlocked and with
 * no call going, [maybeShow] asks once -- Allow opens the system's setting
 * (CallNotifier.requestFullScreen), Not now leaves it -- and never again; the
 * notifications sheet keeps its "Allow calls over the lock screen" row.
 */
object FullScreenOffer {
  private const val PREFS = "calls"
  private const val KEY = "full_screen_offer"
  private const val DUE = 1
  private const val DONE = 2

  private fun prefs(context: Context) = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  private fun state(context: Context) = prefs(context).getInt(KEY, 0)

  /** A call rang without the permission: the offer waits for the app to be opened, unless it was made already. */
  fun due(context: Context) {
    if (Build.VERSION.SDK_INT < 34 || state(context) == DONE) return
    prefs(context).edit().putInt(KEY, DUE).apply()
  }

  /** Whether the offer is waiting (tests). */
  fun isDue(context: Context): Boolean = state(context) == DUE

  /** Ask now if the offer is due and this is a quiet moment; the dialog shown, or null. */
  fun maybeShow(activity: Activity, busy: Boolean): Dialog? {
    if (Build.VERSION.SDK_INT < 34 || state(activity) != DUE) return null
    if (CallNotifier.fullScreenAllowed(activity)) {
      // Granted meanwhile (the notifications sheet's row, the system's settings).
      prefs(activity).edit().putInt(KEY, DONE).apply()
      return null
    }
    val km = activity.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
    if (busy || km?.isKeyguardLocked == true || activity.isFinishing) return null
    prefs(activity).edit().putInt(KEY, DONE).apply()
    return MaterialAlertDialogBuilder(activity)
      .setTitle(R.string.fsi_offer_title)
      .setMessage(R.string.fsi_offer_text)
      .setPositiveButton(R.string.fsi_offer_allow) { _, _ -> CallNotifier.requestFullScreen(activity) }
      .setNegativeButton(R.string.fsi_offer_later, null)
      .show()
  }
}
