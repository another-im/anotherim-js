package im.another.messenger

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

/** N-3: what the log says of a refused address (the same cases as navigation.rs's). */
class LogUrlsTest {
  @Test fun aRefusedAddressIsLoggedByItsSchemeAndHostAlone() {
    val cases = listOf(
      "https://web.telegram.org/k/#tgWebAppData=query_id%3DSECRET" to "https://web.telegram.org",
      "https://example.org:8443/cb?code=SECRET&state=x" to "https://example.org:8443",
      "HTTPS://Example.org/path" to "https://Example.org",
      "https://user:SECRET@example.org/x" to "https://example.org",
      "http://[::1]:8080/a?b" to "http://[::1]:8080",
      "https://example.org" to "https://example.org",
      "https://example.org?token=SECRET" to "https://example.org",
      "https://example.org#SECRET" to "https://example.org",
      "https://example.org\\SECRET" to "https://example.org",
      "file:///data/user/0/SECRET.pdf" to "file://",
      "blob:https://example.org/SECRET" to "blob:",
      "data:text/html,SECRET" to "data:",
      "mailto:ann@example.org?subject=SECRET" to "mailto:",
      "javascript:SECRET" to "javascript:",
      "about:blank" to "about:",
      "https://evil.example\nanotherim: forged/x" to "https://evil.example?anotherim:?forged",
      "no scheme SECRET" to "an address",
      "1http://x/SECRET" to "an address",
      "" to "an address",
    )
    for ((url, logged) in cases) {
      val got = LogUrls.origin(url)
      assertEquals(url, logged, got)
      assertFalse(url, got.contains("SECRET"))
    }
    assertEquals("an address", LogUrls.origin(null))
  }
}
