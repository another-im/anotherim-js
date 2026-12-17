package im.another.messenger

import android.graphics.Bitmap
import android.net.http.SslError
import android.os.Message
import android.view.KeyEvent
import android.webkit.ClientCertRequest
import android.webkit.HttpAuthHandler
import android.webkit.RenderProcessGoneDetail
import android.webkit.SafeBrowsingResponse
import android.webkit.SslErrorHandler
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient

/**
 * The page's renderer dying is not the app dying; and the WebView never
 * leaves the app's own page.
 *
 * A WebView whose renderer process is gone -- killed for memory, or
 * crashed -- takes the app with it unless its client answers
 * onRenderProcessGone with true: "Render process kill (OOM or update)
 * wasn't handed by all associated webviews, killing application", the
 * restart taking the backend and every session with it. wry sets its own client (RustWebViewClient, generated
 * at build time) and has no hook for this, so [wrap] puts this one in front
 * of it: every callback wry's client answers goes to it as before, and the
 * renderer's death comes to [gone].
 *
 * What the activity does then (MainActivity.rendererGone): the dead
 * WebView is dropped and the activity recreated, which wry handles as a
 * configuration change -- the same webview attributes, a new WebView, the
 * page loaded again -- while the process, the backend and the sessions go
 * on. [Policy] keeps that from becoming a loop.
 *
 * A navigation to anything but the app's own origin ([ownPage]) is refused
 * here before wry is asked: the page's links go to the browser through the
 * shell (Links, MainActivity.openLink), and a page from elsewhere in this
 * WebView would have the shell's bridge (AndroidShell) in its window. The
 * CSP's default-src 'self' keeps other origins out of frames too.
 */
class RendererGuard(
  private val inner: WebViewClient,
  private val gone: (WebView, Boolean) -> Unit,
  private val urlOf: (WebResourceRequest) -> String? = { it.url?.toString() },
) : WebViewClient() {
  override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
    gone(view, detail.didCrash())
    return true
  }

  override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
    inner.shouldInterceptRequest(view, request)

  override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
    val url = urlOf(request)
    if (!ownPage(url)) {
      android.util.Log.w("anotherim-shell", "a navigation away from the app refused: ${LogUrls.origin(url)}")
      return true
    }
    return inner.shouldOverrideUrlLoading(view, request)
  }

  override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) = inner.onPageStarted(view, url, favicon)

  override fun onPageFinished(view: WebView, url: String) = inner.onPageFinished(view, url)

  override fun onPageCommitVisible(view: WebView, url: String) = inner.onPageCommitVisible(view, url)

  override fun onLoadResource(view: WebView, url: String) = inner.onLoadResource(view, url)

  override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) =
    inner.onReceivedError(view, request, error)

  override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, errorResponse: WebResourceResponse) =
    inner.onReceivedHttpError(view, request, errorResponse)

  override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) =
    inner.onReceivedSslError(view, handler, error)

  override fun onReceivedClientCertRequest(view: WebView, request: ClientCertRequest) =
    inner.onReceivedClientCertRequest(view, request)

  override fun onReceivedHttpAuthRequest(view: WebView, handler: HttpAuthHandler, host: String, realm: String) =
    inner.onReceivedHttpAuthRequest(view, handler, host, realm)

  override fun onReceivedLoginRequest(view: WebView, realm: String, account: String?, args: String) =
    inner.onReceivedLoginRequest(view, realm, account, args)

  override fun onFormResubmission(view: WebView, dontResend: Message, resend: Message) =
    inner.onFormResubmission(view, dontResend, resend)

  override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) =
    inner.doUpdateVisitedHistory(view, url, isReload)

  override fun onScaleChanged(view: WebView, oldScale: Float, newScale: Float) = inner.onScaleChanged(view, oldScale, newScale)

  override fun shouldOverrideKeyEvent(view: WebView, event: KeyEvent): Boolean = inner.shouldOverrideKeyEvent(view, event)

  override fun onUnhandledKeyEvent(view: WebView, event: KeyEvent) = inner.onUnhandledKeyEvent(view, event)

  override fun onSafeBrowsingHit(view: WebView, request: WebResourceRequest, threatType: Int, callback: SafeBrowsingResponse) =
    inner.onSafeBrowsingHit(view, request, threatType, callback)

  /**
   * How many renderer deaths are recovered from: a recreate each time, but
   * not more than [MAX] within [WINDOW_MS] -- a page that kills its renderer
   * as soon as it loads would otherwise recreate the activity for ever. Past
   * that the shell shows its own screen with Retry (MainActivity.showStuck);
   * the activity is not finished, since its end ends the Tauri app and the
   * process, the backend and any call with it. Plain JVM, for the tests.
   */
  class Policy(private val now: () -> Long = System::currentTimeMillis) {
    private val deaths = ArrayDeque<Long>()

    /** A renderer died now: true to recreate, false to give up on the activity. */
    @Synchronized
    fun recover(): Boolean {
      val t = now()
      while (deaths.isNotEmpty() && t - deaths.first() > WINDOW_MS) deaths.removeFirst()
      deaths.addLast(t)
      return deaths.size <= MAX
    }

    /** The person asked for another go (MainActivity.showStuck): counted afresh. */
    @Synchronized
    fun forget() = deaths.clear()

    companion object {
      const val MAX = 3
      const val WINDOW_MS = 60_000L
    }
  }

  companion object {
    /** The app's own pages: Tauri's http(s)://tauri.localhost on Android, nothing else. */
    fun ownPage(url: String?): Boolean {
      val uri = try {
        java.net.URI(url ?: return false)
      } catch (_: java.net.URISyntaxException) {
        return false
      }
      val scheme = uri.scheme?.lowercase() ?: return false
      return (scheme == "http" || scheme == "https") && uri.host.equals("tauri.localhost", ignoreCase = true) &&
        uri.rawUserInfo == null && (uri.port == -1)
    }

    /**
     * Put a guard in front of [webView]'s client, once wry has set it: wry
     * calls setWebView (the activity's onWebViewCreate) before
     * setWebViewClient, so the client is read on a later turn of the main
     * loop, and again a few turns on if it is not wry's yet.
     */
    fun wrap(webView: WebView, gone: (WebView, Boolean) -> Unit, attempt: Int = 0) {
      webView.post {
        val inner = webView.webViewClient
        when {
          inner is RendererGuard -> Unit
          // Before wry's setWebViewClient the WebView answers with a plain
          // WebViewClient; anything else is wry's (kept by name for JNI).
          inner.javaClass != WebViewClient::class.java -> webView.webViewClient = RendererGuard(inner, gone)
          attempt < 20 -> wrap(webView, gone, attempt + 1)
          else -> android.util.Log.w("anotherim-shell", "no wry client to guard: ${inner.javaClass.name}")
        }
      }
    }
  }
}
