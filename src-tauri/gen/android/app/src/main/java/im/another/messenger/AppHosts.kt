package im.another.messenger

import android.util.Log
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap

/**
 * The app host on Android (DESIGN webxdc §3; src-tauri/src/apphost.rs is the
 * desktop's): the app windows' registry, their instances' files in memory,
 * and the messages between the page and each app's chrome. An app runs in
 * [AppHostActivity], a WebView of its own: the main WebView hands
 * `AndroidShell` to every frame, so the untrusted app never shares it.
 *
 * The page's half is the bridge's four calls (MainActivity.ShellBridge
 * `appHostFiles`, `appHostOpen`, `appHostSend`, `appHostClose`); the
 * chrome's is `AppHostNative`, a web message listener its activity adds for
 * the chrome's origin alone. Everything here is in memory and gone with
 * the process; files go when their instance's activity finishes.
 *
 * The pure parts ([cleanName], [validInstance], the bounds) are tested on
 * the JVM (AppHostsTest).
 */
object AppHosts {
  private const val TAG = "anotherim-apphost"

  /** What one instance's files may weigh, and all of them together. */
  const val MAX_INSTANCE_BYTES = 64 shl 20
  const val MAX_TOTAL_BYTES = 4 * MAX_INSTANCE_BYTES

  /** The largest message either way. */
  const val MAX_MESSAGE = 512 shl 10

  /** Messages kept for a chrome that has not posted yet, at most. */
  const val MAX_QUEUED = 256

  /** The chrome's origin, and an xdc instance's. */
  const val CHROME_HOST = "apphost.localhost"
  const val CHROME_ORIGIN = "https://$CHROME_HOST"
  fun instanceHost(instance: String) = "$instance.xdc.localhost"
  fun instanceOrigin(instance: String) = "https://" + instanceHost(instance)

  /** The webxdc policy every file of an instance is served with (apphost_logic.rs XDC_CSP). */
  const val XDC_CSP = "default-src 'self'; style-src 'self' 'unsafe-inline' blob:; font-src 'self' data: blob:; " +
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; connect-src 'self' data: blob:; img-src 'self' data: blob:; " +
    "media-src 'self' data: blob:; base-uri 'self'; form-action 'self'; webrtc 'block'"

  class File(val mime: String, val bytes: ByteArray)

  class Entry(val label: String, val instance: String, val kind: String, val title: String, val frame: String) {
    /** The chrome's way back, once it posted ([attach]); messages wait in [queue] till then. */
    @Volatile var reply: ((String) -> Unit)? = null
    val queue = ArrayList<String>()
    @Volatile var activity: AppHostActivity? = null
    /** Its console and network go to the log (the page opened it with logging on), within [budget]. */
    @Volatile var log = false
    val budget = WebAppLog.Budget()
  }

  private val files = ConcurrentHashMap<String, MutableMap<String, File>>()
  private val windows = ConcurrentHashMap<String, Entry>()
  private var next = 1

  /** Screenshot protection, as the main window has it (MainActivity.ShellBridge.setSecure). */
  @Volatile var secure = false

  /** Where messages from the chrome go: the main page (set by MainActivity). */
  @Volatile var toPage: ((String, String) -> Unit)? = null
  @Volatile var closedToPage: ((String) -> Unit)? = null
  /** Where an app's log lines go: the main page, `(label, level, line)` (set by MainActivity). */
  @Volatile var logToPage: ((String, String, String) -> Unit)? = null

  /** The instance whose activity is in front, "" for none ([AppHostActivity]). */
  @Volatile var front = ""

  /** The instance an app of a chat runs under (ui/src/protocol/webxdc.ts `instanceId`). */
  fun instanceOf(acc: String, chat: String, appId: String): String =
    java.security.MessageDigest.getInstance("SHA-256").digest("$acc|${chat.removeSuffix("?join")}|$appId".toByteArray())
      .take(16).joinToString("") { "%02x".format(it) }

  fun validInstance(id: String) = id.length == 32 && id.all { it in '0'..'9' || it in 'a'..'f' }

  /** A name inside the app, made relative; null for one that leaves it (apphost_logic.rs clean_name). */
  fun cleanName(name: String): String? {
    if (name.isEmpty() || name.length > 1024 || name.any { it == '\\' || it == '\u0000' || it == '?' || it == '#' || it.isISOControl() }) return null
    val out = ArrayList<String>()
    for (p in name.split('/')) {
      when (p) {
        "", "." -> {}
        ".." -> return null
        else -> out.add(p)
      }
    }
    return if (out.isEmpty()) null else out.joinToString("/")
  }

  /** A file's type: the page's when it is a plain media type, else by extension. */
  fun mimeFor(name: String, handed: String): String {
    val h = handed.trim()
    if (h.isNotEmpty() && h.length <= 200 && h.contains('/') && h.all { it.code in 0x20..0x7e }) return h
    return when (name.substringAfterLast('.', "").lowercase()) {
      "html", "htm" -> "text/html; charset=utf-8"
      "js", "mjs" -> "text/javascript; charset=utf-8"
      "css" -> "text/css; charset=utf-8"
      "json", "map" -> "application/json"
      "wasm" -> "application/wasm"
      "svg" -> "image/svg+xml"
      "png" -> "image/png"
      "jpg", "jpeg" -> "image/jpeg"
      "gif" -> "image/gif"
      "webp" -> "image/webp"
      "ico" -> "image/x-icon"
      "mp3" -> "audio/mpeg"
      "ogg", "oga", "opus" -> "audio/ogg"
      "wav" -> "audio/wav"
      "mp4" -> "video/mp4"
      "webm" -> "video/webm"
      "woff" -> "font/woff"
      "woff2" -> "font/woff2"
      "ttf" -> "font/ttf"
      "otf" -> "font/otf"
      "txt", "md" -> "text/plain; charset=utf-8"
      else -> "application/octet-stream"
    }
  }

  /** `{instance, files: [{name, mime, data (base64)}]}`: added to what the instance has; refused whole when out of bounds. */
  @Synchronized
  fun putFiles(json: String): String? {
    val o = try { JSONObject(json) } catch (e: org.json.JSONException) { return "not JSON" }
    val instance = o.optString("instance")
    if (!validInstance(instance)) return "bad instance"
    val list = o.optJSONArray("files") ?: return "no files"
    val add = LinkedHashMap<String, File>()
    for (i in 0 until list.length()) {
      val f = list.optJSONObject(i) ?: return "bad file"
      val name = cleanName(f.optString("name")) ?: return f.optString("name") + ": not a name inside the app"
      val bytes = try { android.util.Base64.decode(f.optString("data"), android.util.Base64.NO_WRAP) } catch (e: IllegalArgumentException) { return "$name: not base64" }
      add[name] = File(mimeFor(name, f.optString("mime")), bytes)
    }
    return putDecoded(instance, add)
  }

  /** [putFiles] once decoded. */
  @Synchronized
  fun putDecoded(instance: String, add: Map<String, File>): String? {
    val current = files[instance] ?: emptyMap()
    val mine = current.filterKeys { it !in add }.values.sumOf { it.bytes.size.toLong() } + add.values.sumOf { it.bytes.size.toLong() }
    if (mine > MAX_INSTANCE_BYTES) return "the app's files are too large"
    val others = files.filterKeys { it != instance }.values.sumOf { m -> m.values.sumOf { it.bytes.size.toLong() } }
    if (others + mine > MAX_TOTAL_BYTES) return "too many apps' files held"
    files.getOrPut(instance) { ConcurrentHashMap() }.putAll(add)
    return null
  }

  fun file(instance: String, name: String): File? = files[instance]?.get(name)

  /**
   * An app window for `{instance, kind, title, url?}`: the open one's label,
   * or a new one's, whose activity the caller starts. Null with [error] set
   * when refused.
   */
  @Synchronized
  fun open(json: String): Pair<Entry?, String> {
    val o = try { JSONObject(json) } catch (e: org.json.JSONException) { return null to "not JSON" }
    val instance = o.optString("instance")
    if (!validInstance(instance)) return null to "bad instance"
    windows.values.firstOrNull { it.instance == instance }?.let { return it to "" }
    val kind = o.optString("kind")
    val frame = when (kind) {
      "xdc" -> {
        if (file(instance, "index.html") == null) return null to "the app has no index.html"
        instanceOrigin(instance) + "/index.html"
      }
      "web" -> {
        val url = o.optString("url")
        if (!webUrlOk(url)) return null to "a web app's address is https"
        url
      }
      else -> return null to "kind is xdc or web"
    }
    val label = "app-" + next++
    val title = o.optString("title").filter { !it.isISOControl() }.take(200)
    val e = Entry(label, instance, kind, title, frame)
    e.log = o.optBoolean("log", false)
    windows[label] = e
    return e to ""
  }

  /**
   * `https://`, a host and an optional port and nothing else: no user part,
   * no percent-escape, no backslash anywhere; the host a dotted ASCII name
   * or a bracketed IPv6 address, the port 1 to 65535 (apphost_logic.rs web_url_ok).
   */
  fun webUrlOk(url: String): Boolean {
    if (!url.startsWith("https://", ignoreCase = true)) return false
    if (url.any { it.isWhitespace() || it.isISOControl() || it == '\\' }) return false
    val rest = url.substring(8)
    val end = rest.indexOfAny(charArrayOf('/', '?', '#')).let { if (it < 0) rest.length else it }
    val authority = rest.substring(0, end)
    val host: String
    val port: String?
    if (authority.startsWith("[")) {
      val close = authority.indexOf(']')
      if (close < 0) return false
      host = authority.substring(1, close)
      if (host.isEmpty() || !host.contains(':') || !host.all { it.isDigit() || it.lowercaseChar() in 'a'..'f' || it == ':' || it == '.' }) return false
      val after = authority.substring(close + 1)
      port = when {
        after.isEmpty() -> null
        after.startsWith(":") -> after.substring(1)
        else -> return false
      }
    } else {
      val colon = authority.indexOf(':')
      host = if (colon < 0) authority else authority.substring(0, colon)
      port = if (colon < 0) null else authority.substring(colon + 1)
      if (host.isEmpty() || host.split('.').any { l -> l.isEmpty() || !l.all { (it.isLetterOrDigit() && it.code < 128) || it == '-' } }) return false
    }
    if (port != null) {
      if (port.isEmpty() || port.length > 5 || !port.all { it.isDigit() }) return false
      if (port.toInt() !in 1..65535) return false
    }
    return true
  }

  fun entry(label: String): Entry? = windows[label]

  /** The chrome's address, with its query (CONTRACT.md: kind, label, frame). */
  fun chromeUrl(e: Entry): String =
    "$CHROME_ORIGIN/apphost.html?kind=${e.kind}&label=${enc(e.label)}&frame=${enc(e.frame)}"

  private fun enc(s: String) = java.net.URLEncoder.encode(s, "UTF-8").replace("+", "%20")

  /** A message from the page to `label`'s chrome. */
  fun send(label: String, message: String): String? {
    val e = windows[label] ?: return "no such app window"
    if (message.length > MAX_MESSAGE) return "message too large"
    val r: ((String) -> Unit)?
    synchronized(e) {
      r = e.reply
      if (r == null) {
        if (e.queue.size >= MAX_QUEUED) return "the app window is not listening"
        e.queue.add(message)
      }
    }
    r?.invoke(message)
    return null
  }

  /** The chrome posted (its first post attaches its way back): to the page. */
  fun posted(label: String, message: String, reply: (String) -> Unit) {
    val e = windows[label] ?: return
    val waiting: List<String>
    synchronized(e) {
      e.reply = reply
      waiting = ArrayList(e.queue)
      e.queue.clear()
    }
    waiting.forEach(reply)
    if (message.length > MAX_MESSAGE) {
      Log.w(TAG, "$label posted more than $MAX_MESSAGE characters: dropped")
      return
    }
    toPage?.invoke(label, message)
  }

  /** The chrome reloaded: its way back is gone until it posts again. */
  fun detach(label: String) {
    windows[label]?.let { synchronized(it) { it.reply = null } }
  }

  /** One event of `label`'s for the log, while its app is watched and its budget lasts. */
  fun log(label: String, event: WebAppLog.Event) {
    val e = windows[label] ?: return
    if (!e.log || !e.budget.take()) return
    logToPage?.invoke(label, event.level, event.line)
  }

  /** `label`'s activity is gone: forgotten, its files dropped, the page told. */
  fun gone(label: String) {
    val e = windows.remove(label) ?: return
    if (e.log) e.budget.endLine(e.title)?.let { logToPage?.invoke(label, "warning", it) }
    if (windows.values.none { it.instance == e.instance }) {
      files.remove(e.instance)
      if (forgetOnClose.remove(e.instance)) deleteStorage(e.instance)
    }
    closedToPage?.invoke(label)
  }

  // -- an app's own storage (its origin's, in the app's WebView profile) ----

  private val forgetOnClose = java.util.Collections.newSetFromMap(ConcurrentHashMap<String, Boolean>())

  /** An app forgotten (its message deleted): its origin's storage deleted. Refused while it is open. */
  fun forget(instance: String): String? {
    if (!validInstance(instance)) return "bad instance"
    if (windows.values.any { it.instance == instance }) return "the app is open"
    deleteStorage(instance)
    return null
  }

  /** Every app forgotten (Start over): the app windows close, every app origin's storage deleted. */
  fun forgetAll() {
    windows.values.forEach { forgetOnClose.add(it.instance) }
    closeAll()
    onMain {
      android.webkit.WebStorage.getInstance().getOrigins { origins ->
        origins?.keys?.map { it.toString() }?.filter { isAppOrigin(it) }?.forEach {
          val instance = it.removePrefix("https://").removeSuffix(".xdc.localhost").trimEnd('/')
          if (windows.values.none { w -> w.instance == instance }) android.webkit.WebStorage.getInstance().deleteOrigin(it)
        }
      }
      // And every web app's profile not open.
      if (androidx.webkit.WebViewFeature.isFeatureSupported(androidx.webkit.WebViewFeature.MULTI_PROFILE)) {
        androidx.webkit.ProfileStore.getInstance().allProfileNames.filter { isWebAppProfile(it) }.forEach { name ->
          if (windows.values.none { w -> profileName(w.instance) == name }) deleteProfile(name)
        }
      }
    }
  }

  /** Whether a WebStorage origin is an xdc instance's. Pure. */
  fun isAppOrigin(origin: String): Boolean {
    val o = origin.trimEnd('/')
    return o.startsWith("https://") && o.endsWith(".xdc.localhost") && validInstance(o.removePrefix("https://").removeSuffix(".xdc.localhost"))
  }

  private fun deleteStorage(instance: String) = onMain {
    android.webkit.WebStorage.getInstance().deleteOrigin(instanceOrigin(instance))
    deleteProfile(profileName(instance))
  }

  // -- a gateway's web app: a WebView profile per account and contact ---------

  /** The WebView profile of a web app's instance (state/webapps.ts: one per account and contact). Pure. */
  fun profileName(instance: String) = "webapp-$instance"

  /** Whether a profile name is a web app's. Pure. */
  fun isWebAppProfile(name: String) = name.startsWith("webapp-") && validInstance(name.removePrefix("webapp-"))

  /**
   * A web app's WebView gets its contact's own profile (cookies, storage,
   * cache), shared with no other contact, no xdc app and not the main
   * WebView. Where the WebView has no profiles (MULTI_PROFILE, WebView 123+)
   * it keeps the default one: its pages are still apart from the others by
   * their origins alone. Called before the WebView loads anything.
   */
  fun useProfile(wv: android.webkit.WebView, instance: String) {
    if (!androidx.webkit.WebViewFeature.isFeatureSupported(androidx.webkit.WebViewFeature.MULTI_PROFILE)) {
      Log.w(TAG, "this WebView has no profiles: a web app's storage is its origin's in the default one")
      return
    }
    val name = profileName(instance)
    androidx.webkit.ProfileStore.getInstance().getOrCreateProfile(name)
    androidx.webkit.WebViewCompat.setProfile(wv, name)
  }

  private fun deleteProfile(name: String) {
    if (!androidx.webkit.WebViewFeature.isFeatureSupported(androidx.webkit.WebViewFeature.MULTI_PROFILE)) return
    try {
      val store = androidx.webkit.ProfileStore.getInstance()
      if (store.getProfile(name) != null) store.deleteProfile(name)
    } catch (x: IllegalStateException) {
      // Still held by a WebView not yet gone: its data stays till the next forgetting.
      Log.w(TAG, "a web app's profile is still in use, not deleted: ${x.message}")
    } catch (x: IllegalArgumentException) {
      Log.w(TAG, "a web app's profile was not deleted: ${x.message}")
    }
  }

  private fun onMain(f: () -> Unit) {
    try {
      android.os.Handler(android.os.Looper.getMainLooper()).post(f)
    } catch (e: RuntimeException) {
      Log.w(TAG, "no main thread to delete an app's storage on: ${e.message}")
    }
  }

  /** Close one app window. */
  fun close(label: String) {
    val e = windows[label] ?: return
    val a = e.activity
    if (a != null) a.runOnUiThread { a.finish() } else gone(label)
  }

  /** The phone locked: every app goes on without a sound, the hour the messages stay open (DeviceLock). On the main thread. */
  fun hush() = windows.values.forEach { it.activity?.mute(true) }

  /** Every app window closed: the messages closed (DeviceLock), the main activity gone. */
  fun closeAll() {
    windows.keys.toList().forEach(::close)
  }

  // -- the chrome's own files, from the app's UI bundle (Rust: apphost.rs) --

  init {
    try {
      System.loadLibrary("anotherim_tacky")
    } catch (e: UnsatisfiedLinkError) {
      Log.w(TAG, "anotherim_tacky not loadable here: ${e.message}")
    }
  }

  /**
   * A file of the app's UI as Tauri serves it (`apphost.html`, its scripts)
   * and its policy with `frame-src` narrowed to `frames` ("" for none), from
   * one read, as `[ByteArray, String]`: null when there is none. One read,
   * because each read of a page gets fresh style nonces in both (#245).
   */
  external fun chromeFile(path: String, frames: String): Array<Any>?
}
