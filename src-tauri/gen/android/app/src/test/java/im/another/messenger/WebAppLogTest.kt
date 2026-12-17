package im.another.messenger

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/*
 * A hosted app's log lines (WebAppLog, AppHosts.log): the same format,
 * redaction and budget as src-tauri/src/webapp_log.rs, and what each of
 * AppHostActivity's hooks says.
 */
@RunWith(RobolectricTestRunner::class)
class WebAppLogTest {
  private val i1 = "0123456789abcdef0123456789abcdef"

  @Test fun anAddressLosesItsQueryAndFragment() {
    assertEquals("https://bot.example/app", WebAppLog.bareUrl("https://bot.example/app?tgWebAppStartParam=x#tgWebAppData=query_id%3D1"))
    assertEquals("https://bot.example/a/b", WebAppLog.bareUrl("https://bot.example/a/b"))
    assertEquals("data:text/html,…", WebAppLog.bareUrl("data:text/html;base64,PGh0bWw+"))
    assertEquals("", WebAppLog.bareUrl(null))
    assertEquals(WebAppLog.MAX_URL, WebAppLog.bareUrl("https://a.example/" + "x".repeat(400)).length)
  }

  @Test fun addressesInWordsAreBareAndSecretsMasked() {
    assertEquals(
      "GET https://api.example/v1 failed (see https://e.example/q)",
      WebAppLog.redact("GET https://api.example/v1?token=abc#x failed (see https://e.example/q?a=1)"),
    )
    assertEquals("initData=…&user=…&hash=…", WebAppLog.redact("initData=query_id%3DAA&user=%7B%22id%22%3A1%7D&hash=ff"))
    assertEquals("tgWebAppData=… token=…, ok", WebAppLog.redact("tgWebAppData=abc token=zzz, ok"))
    assertEquals("monkey=1 key=…", WebAppLog.redact("monkey=1 key=2"))
    assertEquals("line one line two end", WebAppLog.redact("line one\nline two\t end"))
    assertEquals(WebAppLog.MAX_MESSAGE, WebAppLog.redact("y".repeat(900)).length)
  }

  @Test fun aLineHasThePartsThereAre() {
    assertEquals(
      "[webapp Wallet] error http https://w.example/app 403: X-Frame-Options: DENY",
      WebAppLog.line("Wallet", "error", "http", "https://w.example/app?startapp=1", 403, "X-Frame-Options: DENY"),
    )
    assertEquals("[webapp app] info load https://w.example/", WebAppLog.line("", "info", "load", "https://w.example/", 0, ""))
    assertEquals("[webapp A B] info load", WebAppLog.line("A]\nB", "info", "load", null, 0, null))
  }

  @Test fun aSessionWritesSoManyLinesThenCounts() {
    val b = WebAppLog.Budget()
    val written = (0 until WebAppLog.MAX_LINES + 25).count { b.take() }
    assertEquals(WebAppLog.MAX_LINES, written)
    assertEquals("[webapp Bot] warning log suppressed 25 more lines", b.endLine("Bot"))
    assertNull(WebAppLog.Budget().endLine("Bot"))
  }

  @Test fun eachHookSaysItsEvent() {
    val c = WebAppLog.console("Bot", "ERROR", "https://w.example/app.js?v=2", 12, "boom at https://api.example/x?token=t")
    assertEquals(WebAppLog.Event("error", "[webapp Bot] error console https://w.example/app.js:12: boom at https://api.example/x"), c)
    assertEquals("log", WebAppLog.console("Bot", "LOG", null, 0, "hi").level)
    assertEquals(
      "[webapp Bot] error net https://w.example/img.png: failed: -2 net::ERR_NAME_NOT_RESOLVED",
      WebAppLog.loadError("Bot", "https://w.example/img.png?x", false, -2, "net::ERR_NAME_NOT_RESOLVED").line,
    )
    assertEquals(
      "[webapp Bot] error document https://w.example/app 403: Forbidden; X-Frame-Options: DENY; CSP frame-ancestors 'none'",
      WebAppLog.httpError(
        "Bot", "https://w.example/app#tgWebAppData=secret", false, 403, "Forbidden", "text/html; charset=utf-8",
        mapOf("x-frame-options" to "DENY", "Content-Security-Policy" to "default-src 'self'; frame-ancestors 'none'", "Set-Cookie" to "s=1"),
      ).line,
    )
    // A script's error: no headers said, never a cookie.
    val js = WebAppLog.httpError("Bot", "https://w.example/a.js", false, 404, "", "text/javascript", mapOf("Set-Cookie" to "s=1")).line
    assertEquals("[webapp Bot] error http https://w.example/a.js 404", js)
    assertFalse(js.contains("s=1"))
    assertEquals("[webapp Bot] error tls https://w.example/: certificate untrusted", WebAppLog.sslError("Bot", "https://w.example/?a=1", 3).line)
    assertEquals("[webapp Bot] info nav https://apphost.localhost/apphost.html: started", WebAppLog.navigation("Bot", "https://apphost.localhost/apphost.html?kind=web&frame=x", false).line)
  }

  @Test fun aWatchedAppSaysItsLinesToThePageAndNothingElseDoes() {
    val said = ArrayList<Triple<String, String, String>>()
    AppHosts.logToPage = { l, level, line -> said.add(Triple(l, level, line)) }
    AppHosts.closedToPage = null
    try {
      val (quiet, _) = AppHosts.open(JSONObject().put("instance", i1).put("kind", "web").put("title", "Quiet").put("url", "https://q.example/").toString())
      AppHosts.log(quiet!!.label, WebAppLog.navigation("Quiet", "https://q.example/", false))
      assertTrue("not watched: nothing said", said.isEmpty())
      AppHosts.gone(quiet.label)

      val (e, _) = AppHosts.open(JSONObject().put("instance", i1).put("kind", "web").put("title", "Bot").put("url", "https://w.example/").put("log", true).toString())
      repeat(WebAppLog.MAX_LINES + 3) { AppHosts.log(e!!.label, WebAppLog.navigation("Bot", "https://w.example/", true)) }
      assertEquals(WebAppLog.MAX_LINES, said.size)
      AppHosts.gone(e!!.label)
      assertEquals(Triple(e.label, "warning", "[webapp Bot] warning log suppressed 3 more lines"), said.last())
    } finally {
      AppHosts.logToPage = null
    }
  }
}
