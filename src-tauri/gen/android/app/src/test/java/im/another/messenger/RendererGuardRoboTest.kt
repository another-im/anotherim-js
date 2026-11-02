package im.another.messenger

import android.graphics.Bitmap
import android.net.Uri
import android.net.http.SslCertificate
import android.net.http.SslError
import android.os.Message
import android.view.KeyEvent
import android.webkit.ClientCertRequest
import android.webkit.HttpAuthHandler
import android.webkit.SafeBrowsingResponse
import android.webkit.SslErrorHandler
import android.webkit.TestWebResourceError
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.util.ReflectionHelpers
import java.security.Principal
import java.security.PrivateKey
import java.security.cert.X509Certificate
import java.util.Date

/*
 * RendererGuard in front of wry's client: every callback the guard does not
 * own reaches the client behind it, with its arguments, as it came.
 */
@RunWith(RobolectricTestRunner::class)
class RendererGuardRoboTest {
  /** wry's client, as far as it matters: what reached it, by name. */
  private class Wry : WebViewClient() {
    val heard = ArrayList<String>()
    override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) { heard.add("started $url") }
    override fun onPageFinished(view: WebView, url: String) { heard.add("finished $url") }
    override fun onPageCommitVisible(view: WebView, url: String) { heard.add("visible $url") }
    override fun onLoadResource(view: WebView, url: String) { heard.add("resource $url") }
    override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) { heard.add("error ${error.description}") }
    override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, errorResponse: WebResourceResponse) { heard.add("http ${errorResponse.statusCode}") }
    override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) { heard.add("ssl ${error.primaryError}") }
    override fun onReceivedClientCertRequest(view: WebView, request: ClientCertRequest) { heard.add("cert ${request.host}") }
    override fun onReceivedHttpAuthRequest(view: WebView, handler: HttpAuthHandler, host: String, realm: String) { heard.add("auth $host $realm") }
    override fun onReceivedLoginRequest(view: WebView, realm: String, account: String?, args: String) { heard.add("login $realm $args") }
    override fun onFormResubmission(view: WebView, dontResend: Message, resend: Message) { heard.add("resubmit") }
    override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) { heard.add("history $url $isReload") }
    override fun onScaleChanged(view: WebView, oldScale: Float, newScale: Float) { heard.add("scale $newScale") }
    override fun shouldOverrideKeyEvent(view: WebView, event: KeyEvent): Boolean { heard.add("key ${event.keyCode}"); return true }
    override fun onUnhandledKeyEvent(view: WebView, event: KeyEvent) { heard.add("unhandled ${event.keyCode}") }
    override fun onSafeBrowsingHit(view: WebView, request: WebResourceRequest, threatType: Int, callback: SafeBrowsingResponse) { heard.add("safe $threatType") }
  }

  private val request = object : WebResourceRequest {
    override fun getUrl(): Uri = Uri.parse("https://tauri.localhost/x")
    override fun isForMainFrame() = true
    override fun isRedirect() = false
    override fun hasGesture() = false
    override fun getMethod() = "GET"
    override fun getRequestHeaders(): MutableMap<String, String> = HashMap()
  }

  @Test fun everyOtherCallbackReachesWrysClientAsItCame() {
    val wry = Wry()
    val guard = RendererGuard(wry, { _, _ -> })
    val view = WebView(Robo.app)
    val url = "https://tauri.localhost/"
    guard.onPageStarted(view, url, null)
    guard.onPageFinished(view, url)
    guard.onPageCommitVisible(view, url)
    guard.onLoadResource(view, url)
    guard.onReceivedError(view, request, TestWebResourceError(-2, "no route"))
    guard.onReceivedHttpError(view, request, WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), null))
    @Suppress("DEPRECATION")
    guard.onReceivedSslError(view, ReflectionHelpers.callConstructor(SslErrorHandler::class.java), SslError(SslError.SSL_EXPIRED, SslCertificate("a", "b", Date(), Date()), url))
    guard.onReceivedClientCertRequest(view, object : ClientCertRequest() {
      override fun getKeyTypes(): Array<String>? = null
      override fun getPrincipals(): Array<Principal>? = null
      override fun getHost() = "tauri.localhost"
      override fun getPort() = 443
      override fun proceed(privateKey: PrivateKey?, chain: Array<out X509Certificate>?) {}
      override fun ignore() {}
      override fun cancel() {}
    })
    guard.onReceivedHttpAuthRequest(view, ReflectionHelpers.callConstructor(HttpAuthHandler::class.java), "h", "r")
    guard.onReceivedLoginRequest(view, "realm", null, "args")
    guard.onFormResubmission(view, Message.obtain(), Message.obtain())
    guard.doUpdateVisitedHistory(view, url, true)
    guard.onScaleChanged(view, 1f, 2f)
    assertTrue(guard.shouldOverrideKeyEvent(view, KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_A)))
    guard.onUnhandledKeyEvent(view, KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_B))
    guard.onSafeBrowsingHit(view, request, WebViewClient.SAFE_BROWSING_THREAT_PHISHING, object : SafeBrowsingResponse() {
      override fun showInterstitial(allowReporting: Boolean) {}
      override fun proceed(report: Boolean) {}
      override fun backToSafety(report: Boolean) {}
    })
    assertEquals(
      listOf(
        "started $url", "finished $url", "visible $url", "resource $url", "error no route", "http 404",
        "ssl ${SslError.SSL_EXPIRED}", "cert tauri.localhost", "auth h r", "login realm args", "resubmit",
        "history $url true", "scale 2.0", "key ${KeyEvent.KEYCODE_A}", "unhandled ${KeyEvent.KEYCODE_B}",
        "safe ${WebViewClient.SAFE_BROWSING_THREAT_PHISHING}",
      ),
      wry.heard,
    )
  }
}
