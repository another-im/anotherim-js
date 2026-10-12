package im.another.messenger

import android.net.Uri
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/*
 * RendererGuard: the renderer's death is caught and the app survives it a
 * bounded number of times (Policy), and every other callback still reaches
 * wry's client with its answer unchanged.
 */
class RendererGuardTest {
  // -- the policy ------------------------------------------------------------

  private var now = 5_000_000L
  private val policy = RendererGuard.Policy { now }

  @Test fun threeDeathsInAMinuteAreRecoveredTheFourthIsNot() {
    repeat(RendererGuard.Policy.MAX) {
      assertTrue("death ${it + 1}", policy.recover())
      now += 1_000
    }
    assertFalse(policy.recover())
  }

  @Test fun deathsSpreadOutAreAlwaysRecovered() {
    repeat(20) {
      assertTrue("death ${it + 1}", policy.recover())
      now += RendererGuard.Policy.WINDOW_MS / 2
    }
  }

  @Test fun theWindowSlidesSoOldDeathsStopCounting() {
    assertTrue(policy.recover()) // t0
    now += 10_000
    assertTrue(policy.recover()) // t0+10 s
    now += 10_000
    assertTrue(policy.recover()) // t0+20 s
    // t0+61 s: the first is out of the window, two remain: recovered.
    now += 41_000
    assertTrue(policy.recover())
    // t0+62 s: four inside the window (10, 20, 61, 62): given up.
    now += 1_000
    assertFalse(policy.recover())
  }

  @Test fun aDeathExactlyAMinuteOldStillCounts() {
    repeat(RendererGuard.Policy.MAX) { assertTrue(policy.recover()) }
    now += RendererGuard.Policy.WINDOW_MS
    assertFalse("the window is inclusive at its edge", policy.recover())
    now += 1
    // The first three are now past the window; the refused one is not.
    assertTrue(policy.recover())
  }

  @Test fun aRefusedDeathCountsTooSoARendererThatKeepsDyingStaysRefused() {
    repeat(RendererGuard.Policy.MAX) { assertTrue(policy.recover()) }
    repeat(5) {
      now += 20_000
      assertFalse("death at +${(it + 1) * 20} s", policy.recover())
    }
  }

  @Test fun eachPolicyCountsItsOwn() {
    repeat(RendererGuard.Policy.MAX + 1) { policy.recover() }
    assertTrue(RendererGuard.Policy { now }.recover())
  }

  // -- the delegation --------------------------------------------------------

  private class Inner : WebViewClient() {
    val log = ArrayList<String>()
    var override = false
    var response: WebResourceResponse? = null

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
      log.add("override")
      return override
    }

    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
      log.add("intercept")
      return response
    }

    override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
      log.add("started $url")
    }

    override fun onPageFinished(view: WebView, url: String) {
      log.add("finished $url")
    }

    override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
      log.add("history $url $isReload")
    }

    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
      log.add("inner-gone")
      return false
    }
  }

  @Suppress("DEPRECATION")
  private class Detail(private val crashed: Boolean) : RenderProcessGoneDetail() {
    override fun didCrash(): Boolean = crashed
    override fun rendererPriorityAtExit(): Int = 0
  }

  /** android.jar's Uri is a stub under test, so the URL rides beside it (RendererGuard's urlOf). */
  private class Request(val href: String?) : WebResourceRequest {
    override fun getUrl(): Uri? = null
    override fun isForMainFrame(): Boolean = true
    override fun isRedirect(): Boolean = false
    override fun hasGesture(): Boolean = false
    override fun getMethod(): String = "GET"
    override fun getRequestHeaders(): MutableMap<String, String> = HashMap()
  }

  private val request = Request("http://tauri.localhost/index.html#chat")

  private val view = WebView(FakeContext())
  private val inner = Inner()
  private val gone = ArrayList<Pair<WebView, Boolean>>()
  private val guard = RendererGuard(inner, { v, crashed -> gone.add(v to crashed) }, { (it as Request).href })

  @Test fun theRenderersDeathIsHandledHereAndNeverReachesWry() {
    assertTrue("true keeps the app alive", guard.onRenderProcessGone(view, Detail(crashed = false)))
    assertTrue(guard.onRenderProcessGone(view, Detail(crashed = true)))
    assertEquals(listOf(view to false, view to true), gone)
    assertTrue(inner.log.isEmpty())
  }

  @Test fun loadingDecisionsAreWrysAnswersUnchanged() {
    assertFalse(guard.shouldOverrideUrlLoading(view, request))
    inner.override = true
    assertTrue(guard.shouldOverrideUrlLoading(view, request))

    assertNull(guard.shouldInterceptRequest(view, request))
    val r = WebResourceResponse("text/html", "utf-8", null)
    inner.response = r
    assertSame(r, guard.shouldInterceptRequest(view, request))
    assertEquals(listOf("override", "override", "intercept", "intercept"), inner.log)
  }

  @Test fun aNavigationAwayFromTheAppIsRefusedBeforeWryIsAsked() {
    for (url in listOf("https://example.org/", "http://tauri.localhost.example.org/", "javascript:alert(1)", "file:///data/data/x")) {
      assertTrue(url, guard.shouldOverrideUrlLoading(view, Request(url)))
    }
    assertTrue(guard.shouldOverrideUrlLoading(view, Request(null)))
    assertTrue(inner.log.isEmpty())
  }

  @Test fun onlyTheAppsOwnOriginIsItsPage() {
    assertTrue(RendererGuard.ownPage("http://tauri.localhost/"))
    assertTrue(RendererGuard.ownPage("https://tauri.localhost/index.html?x=1#chat"))
    assertTrue(RendererGuard.ownPage("HTTP://Tauri.Localhost/"))
    assertFalse(RendererGuard.ownPage(null))
    assertFalse(RendererGuard.ownPage(""))
    assertFalse(RendererGuard.ownPage("https://example.org/"))
    assertFalse(RendererGuard.ownPage("https://tauri.localhost.example.org/"))
    assertFalse(RendererGuard.ownPage("https://tauri.localhost@example.org/"))
    assertFalse(RendererGuard.ownPage("https://evil@tauri.localhost/"))
    assertFalse(RendererGuard.ownPage("http://tauri.localhost:8080/"))
    assertFalse(RendererGuard.ownPage("tauri://localhost/"))
    assertFalse(RendererGuard.ownPage("intent://tauri.localhost/#Intent;end"))
    assertFalse(RendererGuard.ownPage("javascript:alert(1)"))
    assertFalse(RendererGuard.ownPage("http://exa mple/"))
  }

  @Test fun thePagesLifecycleCallbacksReachWryWithTheirArguments() {
    guard.onPageStarted(view, "tauri://localhost/", null)
    guard.onPageFinished(view, "tauri://localhost/")
    guard.doUpdateVisitedHistory(view, "tauri://localhost/#chat", true)
    assertEquals(
      listOf("started tauri://localhost/", "finished tauri://localhost/", "history tauri://localhost/#chat true"),
      inner.log,
    )
    assertTrue(gone.isEmpty())
  }
}
