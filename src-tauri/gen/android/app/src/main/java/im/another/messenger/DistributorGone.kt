package im.another.messenger

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * A package uninstalled (PACKAGE_FULLY_REMOVED, one of the broadcasts a
 * manifest receiver still hears on Android 8+; the distributors are
 * visible to this app through the connector's <queries>): where it was the
 * UnifiedPush distributor in use or the reader's pick, the shell forgets
 * it and the accounts register again, with the next distributor or the
 * reader asked (PushServiceImpl.distributorGone).
 */
class DistributorGone : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent?) {
    if (intent?.action != Intent.ACTION_PACKAGE_FULLY_REMOVED) return
    val pkg = intent.data?.schemeSpecificPart ?: return
    PushServiceImpl.distributorGone(context, pkg)
  }
}
