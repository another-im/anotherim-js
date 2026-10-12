package im.another.messenger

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
    forgetDistributors()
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
    // No activity and no backend in this process: connect and fetch, and
    // post the real notices (PushConnectWorker). The summary is kept and
    // shown only if the run cannot do that (PushConnect.Run.fallback). A
    // call's push without a caller is a summary, as before.
    if (!push.call && PushConnect.canTry(MainActivity.page != null, HeadlessBackend.appUp())) {
      PushConnect.remember(this, push, decision == PushMutes.Decision.SILENT, System.currentTimeMillis())
      PushConnectWorker.enqueue(this)
      return
    }
    // A repeat inside the window (PushNotices.alerts) updates the notice
    // without a second sound: one message pushed three times alerts once.
    val repeat = !PushNotices.alerts(push.key, System.currentTimeMillis())
    ShellNotifications.show(
      this, push.key, push.title, push.body, acc, jid, if (push.call) 0 else push.count,
      silent = decision == PushMutes.Decision.SILENT || repeat,
    )
  }

  override fun onRegistrationFailed(reason: FailedReason, instance: String) {
    Log.w(TAG, "registration failed: $reason")
    forgetDistributors()
    registeredHere = null
    MainActivity.page?.pushEndpoint(JSONObject().put("endpoint", "").put("error", reason.toString()))
  }

  override fun onUnregistered(instance: String) {
    prefs(this).edit().clear().apply()
    forgetDistributors()
    registeredHere = null
    MainActivity.page?.pushEndpoint(JSONObject().put("endpoint", ""))
  }

  companion object {
    const val TAG = "anotherim-push"

    fun prefs(context: Context) = context.getSharedPreferences("push", Context.MODE_PRIVATE)

    /** The connector's distributors, listed once (PushRegistration says why). */
    @Volatile
    private var cache: PushRegistration.Cache? = null

    private fun distributors(context: Context): PushRegistration.Distributors {
      val c = cache ?: synchronized(this) {
        cache ?: PushRegistration.Cache {
          val app = context.applicationContext
          PushRegistration.Distributors(UnifiedPush.getDistributors(app), UnifiedPush.getSavedDistributor(app))
        }.also { cache = it }
      }
      return c.get()
    }

    /** Something may have changed the distributors (the activity is back): list them again when next asked. */
    fun forgetDistributors() {
      cache?.forget()
    }

    /** The key this process registered with the distributor, if any. */
    @Volatile
    private var registeredHere: String? = null

    /** What the page asks about the registration (the bridge's pushStatus). */
    fun status(context: Context): JSONObject {
      val p = prefs(context)
      val d = distributors(context)
      return JSONObject()
        .put("available", d.installed.isNotEmpty())
        .put("distributor", d.saved ?: "")
        .put("endpoint", p.getString("endpoint", "") ?: "")
        .put("p256dh", p.getString("p256dh", "") ?: "")
        .put("auth", p.getString("auth", "") ?: "")
        .put("envelope_key", PushCrypto.envelopeKey(PushCrypto.keysPath(context)))
    }

    /**
     * Register with a distributor for this VAPID key: the one saved before if
     * it is still installed, else the first installed one (a picker among
     * several is not offered yet). The endpoint arrives at the service. Not
     * again for a key this process registered already (PushRegistration.needed):
     * the caller then answers with the endpoint kept. Off the main thread:
     * the connector asks the package manager and its database.
     */
    fun register(context: Context, vapid: String): String? {
      val d = distributors(context)
      if (d.installed.isEmpty()) return "no UnifiedPush distributor is installed"
      val endpoint = prefs(context).getString("endpoint", "") ?: ""
      if (!PushRegistration.needed(registeredHere, vapid, endpoint, d)) return null
      if (d.saved == null || d.saved !in d.installed) UnifiedPush.saveDistributor(context, d.installed[0])
      UnifiedPush.register(context, vapid = vapid)
      registeredHere = vapid
      forgetDistributors()
      return null
    }

    fun unregister(context: Context) {
      UnifiedPush.unregister(context)
      registeredHere = null
      forgetDistributors()
    }
  }
}
