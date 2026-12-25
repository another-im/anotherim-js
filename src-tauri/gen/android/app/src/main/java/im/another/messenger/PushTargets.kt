package im.another.messenger

import android.content.Context
import org.json.JSONException
import org.json.JSONObject
import java.util.Base64

/**
 * The push registrations the page made, as it declared them to libtacky
 * (`push set_target`, state/push.ts), kept here so a new FCM token or
 * UnifiedPush endpoint reaches the server without the page: a token rotated
 * or an endpoint moved while no page is up would otherwise wait for the next
 * start, the server pushing into nothing meanwhile -- for good, for a
 * person who opens the app only from its notices.
 *
 * The page hands over each account's registration after its `set_target`
 * (the bridge's pushRegistered): the service, the node, the options and the
 * mute-list flag, the tag the node carries, and which way it came (`fcm` or
 * `unifiedpush`, or `public` for a target at another.im's public App
 * Server, with the way under it in `way`). When the token or endpoint
 * changes, [changes] says which account's node is no longer the one to
 * push to, and the `set_target` that declares the new one with what the
 * page declared before (as the page's own call-tier registration does,
 * Push `#registerLocked`); the old node is withdrawn after it. A public
 * target's secret is made for its node, so its new node is declared with
 * `set_public_target`, which runs push.another.im's register command again:
 * that one waits for the account's session, and a refusal backs off as the
 * page's does (1 min, doubling to 1 h; apushd allows 10 commands an hour).
 * PushServiceImpl sends them through the app's backend when it runs, or has
 * a connect-on-push run send them (PushConnectWorker), which starts the
 * backend for it.
 *
 * Plain JVM apart from the preferences (PushTargetsTest).
 */
object PushTargets {
  const val TAG = "anotherim-pushtargets"

  /** One account's registration as the page declared it. */
  data class Target(
    val acc: String, val service: String, val node: String, val options: JSONObject, val muteLists: Boolean,
    val tag: String, val via: String,
    /** Under a `public` target, the way its node came (`fcm` or `unifiedpush`); '' from an older page. */
    val way: String = "",
  )

  /**
   * A registration to declare again: `set_target`'s arguments (or, for a
   * [public] one, `set_public_target`'s), and the node it replaces.
   */
  data class Change(
    val acc: String, val service: String, val oldNode: String, val newNode: String, val setTarget: JSONObject,
    val public: Boolean = false,
  ) {
    /** The method [setTarget] goes to. */
    val method: String get() = if (public) "set_public_target" else "set_target"

    /** `remove_target`'s arguments for the old node. */
    val removeTarget: JSONObject get() = JSONObject().put("acc", acc).put("serviceJid", service).put("node", oldNode)
  }

  private fun prefs(context: Context) = context.getSharedPreferences("push_targets", Context.MODE_PRIVATE)

  /** The page's word after a registration: `{acc, service, node, options, muteLists, tag, via}`. Null when it is not one. */
  fun parse(json: String): Target? = try {
    val o = JSONObject(json)
    val acc = o.optString("acc")
    val service = o.optString("service")
    val node = o.optString("node")
    if (acc.isEmpty() || service.isEmpty() || node.isEmpty()) null
    else Target(acc, service, node, o.optJSONObject("options") ?: JSONObject(), o.optBoolean("muteLists"), o.optString("tag"), o.optString("via"), o.optString("way"))
  } catch (_: JSONException) {
    null
  }

  private fun toJson(t: Target): String =
    JSONObject().put("acc", t.acc).put("service", t.service).put("node", t.node).put("options", t.options)
      .put("muteLists", t.muteLists).put("tag", t.tag).put("via", t.via).put("way", t.way).toString()

  @Synchronized
  fun remember(context: Context, json: String) {
    val t = parse(json) ?: return
    prefs(context).edit().putString(PushNotices.noticeJid(t.acc), toJson(t)).commit()
  }

  /** The account's registration was withdrawn, or the account removed. */
  @Synchronized
  fun forget(context: Context, acc: String) {
    prefs(context).edit().remove(PushNotices.noticeJid(acc)).remove(backoffKey(acc)).commit()
  }

  /** The page forgot a tag (an account removed: the bridge's pushMap with no account): its registration goes. */
  @Synchronized
  fun forgetTag(context: Context, tag: String) {
    if (tag.isEmpty()) return
    val gone = all(context).filter { it.tag == tag }
    if (gone.isEmpty()) return
    val e = prefs(context).edit()
    for (t in gone) e.remove(PushNotices.noticeJid(t.acc))
    e.commit()
  }

  /** Push turned off on this device: nothing is registered any more. */
  @Synchronized
  fun clear(context: Context) {
    prefs(context).edit().clear().commit()
  }

  @Synchronized
  fun all(context: Context): List<Target> =
    prefs(context).all.entries.filter { !it.key.startsWith(MARK) }.mapNotNull { (it.value as? String)?.let(::parse) }

  /**
   * Whether a change is still owed: wanted, and some registration's node
   * is not the one to push to now. Not wanted any more once none is.
   */
  @Synchronized
  fun owed(context: Context, status: JSONObject): Boolean {
    if (!wanted(context)) return false
    if (changes(all(context), status).isNotEmpty()) return true
    want(context, false)
    return false
  }

  /** The new node stands now: kept, so it is not declared again. */
  @Synchronized
  fun declared(context: Context, c: Change) {
    val key = PushNotices.noticeJid(c.acc)
    val t = prefs(context).getString(key, null)?.let(::parse) ?: return
    if (t.node == c.oldNode) prefs(context).edit().putString(key, toJson(t.copy(node = c.newNode))).commit()
  }

  // -- a change wanted while no backend runs ----------------------------------

  /** What starts a key that is no registration: the wish, a backoff. */
  private const val MARK = "\u001f"
  private const val WANTED = "${MARK}wanted"
  private const val BACKOFF = "${MARK}backoff:"

  /** A connect-on-push run is owed the changes (PushConnectWorker). */
  @Synchronized
  fun want(context: Context, yes: Boolean) {
    prefs(context).edit().putBoolean(WANTED, yes).commit()
  }

  @Synchronized
  fun wanted(context: Context): Boolean = prefs(context).getBoolean(WANTED, false)

  // -- a public registration's backoff ----------------------------------------

  /** The fields `set_public_target`'s `options` takes (libtacky push.tcl PUBLIC_APUSH_FIELDS). */
  private val PUBLIC_APUSH = listOf("apushCalls", "apushEncryptionPublicKey", "apushRead")

  /** The first wait after a refused public registration, doubling to [BACKOFF_MAX_MS] (state/push.ts PUBLIC_BACKOFF_MS). */
  const val BACKOFF_MS = 60_000L
  const val BACKOFF_MAX_MS = 3_600_000L

  private fun backoffKey(acc: String) = BACKOFF + PushNotices.noticeJid(acc)

  /** Whether `acc`'s public registration may be tried now: not refused, or its wait over. */
  @Synchronized
  fun due(context: Context, acc: String, now: Long): Boolean {
    val v = prefs(context).getString(backoffKey(acc), null) ?: return true
    return now >= (v.substringBefore(':').toLongOrNull() ?: 0L)
  }

  /** `acc`'s public registration was refused (a rate limit, the service away): not tried again before its wait. */
  @Synchronized
  fun refused(context: Context, acc: String, now: Long) {
    val was = prefs(context).getString(backoffKey(acc), null)?.substringAfter(':')?.toLongOrNull()
    val delay = nextDelay(was)
    prefs(context).edit().putString(backoffKey(acc), "${now + delay}:$delay").commit()
  }

  /** The wait after a refusal: [BACKOFF_MS] first, then twice the last, at most [BACKOFF_MAX_MS]. */
  fun nextDelay(last: Long?): Long = if (last == null || last <= 0L) BACKOFF_MS else minOf(last * 2, BACKOFF_MAX_MS)

  /** `acc`'s public registration stood: no wait any more. */
  @Synchronized
  fun stood(context: Context, acc: String) {
    prefs(context).edit().remove(backoffKey(acc)).commit()
  }

  // -- the rules --------------------------------------------------------------

  /**
   * The way a target's node came: its `via`, or under a public one its
   * `way`; a public one from a page that did not say is read from its node,
   * a Web Push subscription's ([encodeNode]: `{"e":…`) or else FCM's token.
   */
  fun wayOf(t: Target): String {
    if (t.via != "public") return t.via
    if (t.way.isNotEmpty()) return t.way
    val json = try {
      String(Base64.getUrlDecoder().decode(t.node), Charsets.UTF_8)
    } catch (_: IllegalArgumentException) {
      ""
    }
    return if (json.startsWith("{\"e\":")) "unifiedpush" else "fcm"
  }

  /**
   * A Web Push node as the page encodes it (state/push.ts encodeNode): the
   * subscription as `{"e","k","a","t"}`, base64url without padding. Written
   * by hand, as JSON.stringify writes it (org.json would escape the
   * endpoint's slashes), so the page and the shell name one node alike.
   */
  fun encodeNode(endpoint: String, p256dh: String, auth: String, tag: String): String {
    val json = "{\"e\":${str(endpoint)},\"k\":${str(p256dh)},\"a\":${str(auth)},\"t\":${str(tag)}}"
    return Base64.getUrlEncoder().withoutPadding().encodeToString(json.toByteArray(Charsets.UTF_8))
  }

  private fun str(s: String): String {
    val b = StringBuilder("\"")
    for (c in s) {
      when {
        c == '"' -> b.append("\\\"")
        c == '\\' -> b.append("\\\\")
        c == '\n' -> b.append("\\n")
        c == '\r' -> b.append("\\r")
        c == '\t' -> b.append("\\t")
        c == '\b' -> b.append("\\b")
        c == '\u000c' -> b.append("\\f")
        c < ' ' -> b.append(String.format("\\u%04x", c.code))
        else -> b.append(c)
      }
    }
    return b.append('"').toString()
  }

  /**
   * The registrations whose node is not the one to push to now: `status`
   * is PushServiceImpl.status (the way, the endpoint and its keys, the FCM
   * token). A registration made the other way (FCM where a distributor is
   * now installed, say) is left to the page, which picks the service for
   * the way; so is one with nothing to say yet (no token, no endpoint).
   */
  fun changes(targets: List<Target>, status: JSONObject): List<Change> {
    val via = status.optString("via")
    val out = ArrayList<Change>()
    for (t in targets) {
      if (via.isEmpty() || wayOf(t) != via) continue
      val node = when (via) {
        "fcm" -> status.optString("token")
        "unifiedpush" -> {
          val e = status.optString("endpoint")
          val k = status.optString("p256dh")
          val a = status.optString("auth")
          if (e.isEmpty() || k.isEmpty() || a.isEmpty() || t.tag.isEmpty()) "" else encodeNode(e, k, a, t.tag)
        }
        else -> ""
      }
      if (node.isEmpty() || node == t.node) continue
      if (t.via == "public") {
        // The App Server's register command for the new node, with the module and tag the page registered.
        val module = t.options.optString("pushModule")
        if (module.isEmpty()) continue
        val args = JSONObject().put("acc", t.acc).put("serviceJid", t.service).put("node", node).put("module", module).put("tag", t.tag)
        // The apush fields the page declared beside them and the reader's
        // choice of the mute lists, kept by the new node (libtacky sends
        // them only to an account server with a mod_apush, and takes
        // these fields alone; one from before them ignores both).
        val apush = JSONObject()
        for (k in PUBLIC_APUSH) if (t.options.has(k)) apush.put(k, t.options.get(k))
        if (apush.length() > 0) args.put("options", apush)
        args.put("muteLists", t.muteLists)
        args.put("sealedMentions", true)
        out.add(Change(t.acc, t.service, t.node, node, args, public = true))
        continue
      }
      val args = JSONObject().put("acc", t.acc).put("serviceJid", t.service).put("node", node)
        .put("options", JSONObject(t.options.toString())).put("muteLists", t.muteLists)
      // As the page declares every target of this app (state/push.ts): it connects for a sealed wake.
      args.put("sealedMentions", true)
      out.add(Change(t.acc, t.service, t.node, node, args))
    }
    return out
  }

  /**
   * Declare `changes` through `request` (`module`, `method`, args JSON →
   * the reply, `{"ok":…}` or `{"error":…}`): each new node, then the old
   * one withdrawn; a refused one stays wanted, and a public one still in
   * its backoff is not sent and stays wanted too. Whether all of them stood.
   */
  fun apply(
    context: Context, changes: List<Change>, now: Long = System.currentTimeMillis(),
    request: (String, String, String) -> String,
  ): Boolean {
    var all = true
    for (c in changes) {
      if (c.public && !due(context, c.acc, now)) {
        all = false
        continue
      }
      val reply = request("push", c.method, c.setTarget.toString())
      if (reply.contains("\"error\"")) {
        android.util.Log.w(TAG, "push ${c.method} for a new node refused: $reply")
        if (c.public) refused(context, c.acc, now)
        all = false
        continue
      }
      if (c.public) stood(context, c.acc)
      request("push", "remove_target", c.removeTarget.toString())
      declared(context, c)
    }
    return all
  }
}
