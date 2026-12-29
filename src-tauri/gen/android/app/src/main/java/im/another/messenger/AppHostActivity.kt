package im.another.messenger

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.net.http.SslError
import android.os.Bundle
import android.util.Log
import android.view.WindowManager
import android.webkit.ConsoleMessage
import android.webkit.GeolocationPermissions
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.ByteArrayInputStream

/**
 * One app (AppHosts) in an activity and a WebView of its own: our chrome
 * (`https://apphost.localhost/apphost.html`, the app's own UI files served
 * from the Rust side's bundle) holding the untrusted app in a cross-origin
 * iframe, an xdc instance at `https://<instance>.xdc.localhost/`, served
 * here from memory with the webxdc policy, or a web app's https page.
 *
 * The seal (DESIGN §3):
 * - no `addJavascriptInterface`: the chrome's one link is `AppHostNative`, a
 *   web message listener for the chrome's origin alone;
 * - an xdc app: no network loads at all (setBlockNetworkLoads), every
 *   request answered here or refused; WebRTC, which that does not stop
 *   (UDP), filled up before the app loads -- 500 peer connections made in
 *   the chrome, the renderer's limit, as Delta Chat does ("FILL500") -- and
 *   its constructors removed in the app's frames;
 * - no file or content access, no new windows, every permission and the
 *   location refused, no downloads;
 * - Back closes; screenshot protection as the main window has it; the
 *   messages closing (DeviceLock) finishes every app activity
 *   (AppHosts.closeAll), so no app is shown while the app is locked.
 *
 * Not run on a device here (no Android device in the rig): built only.
 */
class AppHostActivity : ComponentActivity() {
  private var entry: AppHosts.Entry? = null
  private var web: WebView? = null
  private var chooser: ValueCallback<Array<Uri>>? = null

  private val pick = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
    chooser?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data))
    chooser = null
  }

  @SuppressLint("SetJavaScriptEnabled", "RequiresFeature")
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val e = AppHosts.entry(intent.getStringExtra(EXTRA_LABEL) ?: "")
    // Recreated by the system after the process went (the registry with it),
    // or opened by nobody: nothing to show.
    if (e == null || savedInstanceState != null) {
      finish()
      return
    }
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) ||
      (e.kind == "xdc" && !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT))
    ) {
      Log.w(TAG, "this WebView cannot seal an app (web message listener, document start script): not opened")
      AppHosts.gone(e.label)
      finish()
      return
    }
    entry = e
    e.activity = this
    if (AppHosts.secure) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    title = e.title

    val wv = WebView(this)
    web = wv
    // A gateway's web app: its contact's own profile, before anything loads.
    if (e.kind == "web") AppHosts.useProfile(wv, e.instance)
    val s = wv.settings
    s.javaScriptEnabled = true
    s.domStorageEnabled = true
    s.allowFileAccess = false
    s.allowContentAccess = false
    s.setGeolocationEnabled(false)
    s.javaScriptCanOpenWindowsAutomatically = false
    s.setSupportMultipleWindows(true)
    s.mediaPlaybackRequiresUserGesture = true
    s.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
    if (e.kind == "xdc") s.blockNetworkLoads = true

    // The chrome's one link: its own origin only, never the app's frame.
    WebViewCompat.addWebMessageListener(wv, "AppHostNative", setOf(AppHosts.CHROME_ORIGIN)) { _, message, origin, isMainFrame, reply ->
      if (!isMainFrame || origin.toString() != AppHosts.CHROME_ORIGIN) return@addWebMessageListener
      val text = message.data ?: return@addWebMessageListener
      AppHosts.posted(e.label, text) { m -> runOnUiThread { if (!isDestroyed) reply.postMessage(m) } }
    }
    if (e.kind == "xdc") {
      // FILL500 in the chrome, before its frame exists; the constructors
      // gone in the app's frames.
      WebViewCompat.addDocumentStartJavaScript(wv, FILL500, setOf(AppHosts.CHROME_ORIGIN))
      WebViewCompat.addDocumentStartJavaScript(wv, NO_RTC, setOf(AppHosts.instanceOrigin(e.instance)))
    }

    wv.webViewClient = object : AppClient() {
      override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? = serve(e, request)

      override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        val ok = mayLoad(e, request.url, request.isForMainFrame)
        if (!ok) Log.w(TAG, "${e.label} refused to load ${LogUrls.origin(request.url)}")
        return !ok
      }

      override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
        AppHosts.log(e.label, WebAppLog.navigation(e.title, url, finished = false))
        // The top frame is the chrome or nothing: anything else closes the app.
        if (!url.startsWith(AppHosts.CHROME_ORIGIN + "/apphost.html")) {
          Log.w(TAG, "${e.label} left its chrome for ${LogUrls.origin(url)}: closed")
          finish()
          return
        }
        AppHosts.detach(e.label)
      }

      // The log's hooks (AppHosts.log says nothing unless the app is watched).
      override fun onPageFinished(view: WebView, url: String) = AppHosts.log(e.label, WebAppLog.navigation(e.title, url, finished = true))

      override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) =
        AppHosts.log(e.label, WebAppLog.loadError(e.title, request.url.toString(), request.isForMainFrame, error.errorCode, error.description?.toString()))

      override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) =
        AppHosts.log(
          e.label,
          WebAppLog.httpError(e.title, request.url.toString(), request.isForMainFrame, response.statusCode, response.reasonPhrase, response.mimeType, response.responseHeaders),
        )

      override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
        AppHosts.log(e.label, WebAppLog.sslError(e.title, error.url, error.primaryError))
        // Refused, as the WebView's own answer is.
        handler.cancel()
      }
    }
    wv.webChromeClient = object : WebChromeClient() {
      override fun onPermissionRequest(request: PermissionRequest) = request.deny()

      // The console of a web app's frame and of the chrome (Chromium says a frame refused by its
      // headers there); an xdc app's own frame is webxdc.js's, not said twice.
      override fun onConsoleMessage(m: ConsoleMessage): Boolean {
        if (e.log && !(e.kind == "xdc" && m.sourceId().orEmpty().startsWith(AppHosts.instanceOrigin(e.instance)))) {
          AppHosts.log(e.label, WebAppLog.console(e.title, m.messageLevel()?.name, m.sourceId(), m.lineNumber(), m.message()))
        }
        return super.onConsoleMessage(m)
      }
      override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) = callback.invoke(origin, false, false)
      override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: android.os.Message): Boolean = false
      override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
        chooser?.onReceiveValue(null)
        chooser = callback
        return try {
          DeviceLock.launchedOwn = true
          pick.launch(params.createIntent())
          true
        } catch (x: android.content.ActivityNotFoundException) {
          chooser = null
          false
        }
      }
    }
    wv.setDownloadListener { url, _, _, _, _ -> Log.w(TAG, "${e.label} asked to download ${LogUrls.origin(url)}: refused") }
    setContentView(wv)
    // Edge to edge (the rule for an app targeting Android 16): as the main
    // activity's, the content is padded off the status bar, the navigation
    // bar, the cutout and the keyboard, so the chrome's header is not under
    // the clock and the keyboard shrinks the app's frame, which tells a web
    // app its smaller viewport (telegram-bridge.ts, #245).
    ViewCompat.setOnApplyWindowInsetsListener(findViewById<android.view.View>(android.R.id.content)) { v, insets ->
      val b = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime()
      )
      v.setPadding(b.left, b.top, b.right, b.bottom)
      WindowInsetsCompat.CONSUMED
    }
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() = finish()
    })
    wv.loadUrl(AppHosts.chromeUrl(e))
  }

  /**
   * The app's renderer died, of its own doing (memory filled) or the
   * system's: the app's window goes, and the messenger stays. Unanswered,
   * Android ends the whole process for it, the connection and any call with
   * it (RendererGuard). A main window that shared the renderer hears of its
   * own end there.
   */
  internal open inner class AppClient : WebViewClient() {
    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
      ShellLog.warn("${entry?.label ?: "an app"}: its renderer is gone (" + (if (detail.didCrash()) "crashed" else "killed") + "), its window closed")
      if (web === view) web = null
      (view.parent as? android.view.ViewGroup)?.removeView(view)
      view.destroy()
      finish()
      return true
    }
  }

  override fun onStart() {
    super.onStart()
    DeviceLock.started(this)
    web?.let { DeviceLock.coverIfDue(it) { !isDestroyed } }
  }

  override fun onResume() {
    super.onResume()
    DeviceLock.front(this)
    mute(false)
    AppHosts.front = entry?.instance.orEmpty()
  }

  /**
   * No sound of an app from a locked phone ([AppHosts.hush]); again as its
   * window is in front. A WebView too old to be silenced: the window closes
   * at the lock, as every app's did before the messages' hour.
   */
  fun mute(on: Boolean) {
    val view = web ?: return
    if (!silence(view, on) && on) finish()
  }

  override fun onPause() {
    super.onPause()
    if (AppHosts.front == entry?.instance) AppHosts.front = ""
  }

  /** Out of sight, closed by Back or not: with the main window not up either, the messages may close (DeviceLock). */
  override fun onStop() {
    super.onStop()
    DeviceLock.background(this)
  }

  override fun onDestroy() {
    val e = entry
    web?.let { (it.parent as? android.view.ViewGroup)?.removeView(it); it.destroy() }
    web = null
    super.onDestroy()
    if (e != null && !isChangingConfigurations) {
      e.activity = null
      AppHosts.gone(e.label)
    }
  }

  companion object {
    private const val TAG = "anotherim-apphost"
    private const val EXTRA_LABEL = "label"

    /** A window's sound off or on again; false where this WebView cannot. The tests' own. */
    @Volatile internal var silence: (WebView, Boolean) -> Boolean = { view, on ->
      WebViewFeature.isFeatureSupported(WebViewFeature.MUTE_AUDIO).also { if (it) WebViewCompat.setAudioMuted(view, on) }
    }

    fun start(context: Context, label: String) {
      val i = Intent(context, AppHostActivity::class.java).putExtra(EXTRA_LABEL, label)
      if (context !is Activity) i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      context.startActivity(i)
    }

    /** Whether the WebView may go to `url`: the chrome at the top, the instance's origin (xdc) or https (web) in the frame. Pure. */
    fun mayLoad(e: AppHosts.Entry, url: Uri, mainFrame: Boolean): Boolean {
      val origin = url.scheme + "://" + url.host
      if (mainFrame) return origin == AppHosts.CHROME_ORIGIN && url.path == "/apphost.html"
      if (url.toString() == "about:blank" || url.toString() == "about:srcdoc") return true
      return when (e.kind) {
        "xdc" -> origin == AppHosts.instanceOrigin(e.instance) && url.port == -1
        else -> AppHosts.webUrlOk(url.toString())
      }
    }

    /**
     * Whether the chrome host answers `path` to a request: a page of ours
     * only as the window's top document, never into a frame (a web app's
     * page framing our own, AUD-N N-5); scripts, styles and pictures to the
     * chrome's own loads. Pure.
     */
    fun chromeMayServe(path: String, mainFrame: Boolean): Boolean =
      mainFrame || !AppHosts.mimeFor(path, "").startsWith("text/html")

    /** The answer to every request the WebView makes. */
    fun serve(e: AppHosts.Entry, request: WebResourceRequest): WebResourceResponse? {
      val url = request.url
      val method = request.method.uppercase()
      if (url.scheme == "https" && url.host == AppHosts.CHROME_HOST && url.port == -1) {
        if (method != "GET" && method != "HEAD") return status(405)
        val path = AppHosts.cleanName(url.path ?: "") ?: return status(404)
        if (!chromeMayServe(path, request.isForMainFrame)) return status(404)
        val frames = if (e.kind == "xdc") AppHosts.instanceOrigin(e.instance) else "https:"
        // The bytes and the policy of one read: their style nonces must match.
        val file = AppHosts.chromeFile(path, frames) ?: return status(404)
        val bytes = file[0] as ByteArray
        val csp = file[1] as String
        val headers = HashMap<String, String>()
        if (csp.isNotEmpty()) headers["Content-Security-Policy"] = csp
        headers["X-Content-Type-Options"] = "nosniff"
        return response(AppHosts.mimeFor(path, ""), bytes, headers)
      }
      if (e.kind == "xdc") {
        // Everything an xdc app asks for is answered here; nothing goes out.
        if (url.scheme != "https" || url.host != AppHosts.instanceHost(e.instance) || url.port != -1) return status(404)
        if (method != "GET" && method != "HEAD") return status(405)
        val raw = url.path ?: ""
        val name = if (raw == "" || raw == "/") "index.html" else AppHosts.cleanName(raw) ?: return status(404)
        val f = AppHosts.file(e.instance, name) ?: return status(404)
        return response(
          f.mime, f.bytes,
          hashMapOf(
            "Content-Security-Policy" to AppHosts.XDC_CSP, "X-Content-Type-Options" to "nosniff",
            "X-DNS-Prefetch-Control" to "off", "Cache-Control" to "no-store", "Referrer-Policy" to "no-referrer",
          ),
        )
      }
      // A web app: its https page from the network (phase 2).
      return null
    }

    private fun response(mime: String, bytes: ByteArray, headers: Map<String, String>): WebResourceResponse {
      val type = mime.substringBefore(';').trim()
      val charset = mime.substringAfter("charset=", "").trim().ifEmpty { null }
      return WebResourceResponse(type, charset, 200, "OK", headers, ByteArrayInputStream(bytes))
    }

    private fun status(code: Int): WebResourceResponse =
      WebResourceResponse("text/plain", "utf-8", code, if (code == 405) "Method Not Allowed" else "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))

    /** The renderer's 500 peer connections taken before the app loads (Delta Chat's FILL500). */
    const val FILL500 = """(function () {
  try {
    var held = [];
    for (var i = 0; i < 500; i++) held.push(new RTCPeerConnection());
    Object.defineProperty(window, "__anotherFill500", { value: held.length });
  } catch (e) {}
})();"""

    /** apphost_logic.rs NO_RTC_SCRIPT, for the app's frames. */
    const val NO_RTC = """(function () {
  var names = ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel", "RTCSessionDescription",
    "RTCIceCandidate", "RTCRtpSender", "RTCRtpReceiver", "RTCRtpTransceiver", "RTCDtlsTransport",
    "RTCIceTransport", "RTCSctpTransport", "RTCCertificate", "RTCDTMFSender", "RTCPeerConnectionIceEvent",
    "RTCTrackEvent", "RTCDataChannelEvent", "RTCError", "RTCErrorEvent"];
  for (var i = 0; i < names.length; i++) {
    try { Object.defineProperty(window, names[i], { value: undefined, writable: false, configurable: false }); }
    catch (e) { try { delete window[names[i]]; } catch (e2) {} }
  }
  try { Object.defineProperty(Navigator.prototype, "mediaDevices", { get: function () { return undefined; }, configurable: false }); } catch (e) {}
})();"""
  }
}
