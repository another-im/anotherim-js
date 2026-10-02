package im.another.desktop

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LinksTest {
  @Test fun webAndMailAddressesAreOpened() {
    for (url in listOf(
      "https://another.im/",
      "http://example.com/a?b=c&d=e#f",
      "HTTPS://EXAMPLE.COM/",
      "https://xn--e1afmkfd.xn--p1ai/",
      "mailto:ann@example.com",
    )) assertTrue(url, Links.openable(url))
  }

  @Test fun everyOtherSchemeIsRefused() {
    for (url in listOf(
      "javascript:alert(1)",
      "intent://scan/#Intent;scheme=zxing;end",
      "file:///sdcard/a.apk",
      "content://im.another.desktop.shared/x",
      "xmpp:ann@example.com",
      "market://details?id=x",
      "example.com",
    )) assertFalse(url, Links.openable(url))
  }

  @Test fun noHostWhitespaceOrGreatLengthIsRefused() {
    for (url in listOf("https://", "http:///etc/passwd", "mailto:", "https://example.com/a b", "https://example.com/\n", "")) {
      assertFalse(url, Links.openable(url))
    }
    assertFalse(Links.openable("https://example.com/" + "a".repeat(Links.MAX_URL)))
  }
}
