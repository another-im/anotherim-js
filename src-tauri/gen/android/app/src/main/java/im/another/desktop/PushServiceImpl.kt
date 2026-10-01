package im.another.desktop

import android.content.Context
import android.util.Log
import org.json.JSONObject
import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.PushService
import org.unifiedpush.android.connector.UnifiedPush
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage

/**
 * The UnifiedPush connector's service: what the distributor tells this app.
 * It runs in the app's process whether or not the activity is up -- the
 * distributor starts the process for a push -- so nothing here needs the
 * page or the Tauri app; the page is told when it is there (`MainActivity.page`).
 *
 * The registration is the page's to make (the bridge's pushRegister, once it
 * has the deployment's VAPID key over XMPP); what comes back here is kept in
 * the `push` preferences so the page can read it at any later start
 * (pushStatus) and PushCrypto's key file says whose a push is.
 */
class PushServiceImpl : PushService() {
  override fun onNewEndpoint(endpoint: PushEndpoint, instance: String) {
    val keys = endpoint.pubKeySet
    if (keys == null) {
      Log.w(TAG, "endpoint without a key set; the connector was not given the VAPID key")
      return
    }
    prefs(this).edit()
      .putString("endpoint", endpoint.url)
      .putString("p256dh", keys.pubKey)
      .putString("auth", keys.auth)
      .apply()
    MainActivity.page?.pushEndpoint(status(this))
  }

  override fun onMessage(message: PushMessage, instance: String) {
    if (!message.decrypted) {
      Log.w(TAG, "a push the connector could not decrypt")
      return
    }
    // The live session announces its own messages while the page is in
    // front, as the desktop connector defers to a focused window.
    if (MainActivity.inFront) return
    val out = JSONObject(PushCrypto.open(PushCrypto.keysPath(this), message.content))
    if (out.has("error")) {
      Log.w(TAG, "push: " + out.optString("error"))
      return
    }
    // Who and how many, never what was said (PushNotices, push_notice.rs).
    val push = PushNotices.fromOpen(out)
    val acc = push.acc
    val jid = push.jid
    if (push.call) {
      // A call: the native surface rings now, from the summary's caller,
      // and reconciles with the propose once the backend has it
      // (CallCoordinator.pushRinging, docs/android-calls.md). With no
      // caller in the summary there is nothing to ring for by name, and the
      // plain notice says a call is coming.
      if (jid.isNotEmpty()) {
        val shell = CallsShell.get(this)
        shell.onMain { shell.coordinator.pushRinging(acc, jid) }
        return
      }
    }
    // A chat the page said is muted (PushMutes): nothing for one muted
    // outright, a silent notice where a mention would still get through,
    // since the summary cannot say whether this is one.
    val decision = PushMutes.decide(this, acc, jid, push.call)
    if (decision == PushMutes.Decision.DROP) return
    ShellNotifications.show(
      this, push.key, push.title, push.body, acc, jid, if (push.call) 0 else push.count,
      silent = decision == PushMutes.Decision.SILENT,
    )
  }

  override fun onRegistrationFailed(reason: FailedReason, instance: String) {
    Log.w(TAG, "registration failed: $reason")
    MainActivity.page?.pushEndpoint(JSONObject().put("endpoint", "").put("error", reason.toString()))
  }

  override fun onUnregistered(instance: String) {
    prefs(this).edit().clear().apply()
    MainActivity.page?.pushEndpoint(JSONObject().put("endpoint", ""))
  }

  companion object {
    const val TAG = "anotherim-push"

    fun prefs(context: Context) = context.getSharedPreferences("push", Context.MODE_PRIVATE)

    /** What the page asks about the registration (the bridge's pushStatus). */
    fun status(context: Context): JSONObject {
      val p = prefs(context)
      return JSONObject()
        .put("available", UnifiedPush.getDistributors(context).isNotEmpty())
        .put("distributor", UnifiedPush.getSavedDistributor(context) ?: "")
        .put("endpoint", p.getString("endpoint", "") ?: "")
        .put("p256dh", p.getString("p256dh", "") ?: "")
        .put("auth", p.getString("auth", "") ?: "")
        .put("envelope_key", PushCrypto.envelopeKey(PushCrypto.keysPath(context)))
    }

    /**
     * Register with a distributor for this VAPID key: the one saved before if
     * it is still installed, else the first installed one (a picker among
     * several is not offered yet). The endpoint arrives at the service.
     */
    fun register(context: Context, vapid: String): String? {
      val installed = UnifiedPush.getDistributors(context)
      if (installed.isEmpty()) return "no UnifiedPush distributor is installed"
      val saved = UnifiedPush.getSavedDistributor(context)
      if (saved == null || saved !in installed) UnifiedPush.saveDistributor(context, installed[0])
      UnifiedPush.register(context, vapid = vapid)
      return null
    }
  }
}
