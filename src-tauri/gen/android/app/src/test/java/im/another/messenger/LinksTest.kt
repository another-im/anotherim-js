package im.another.messenger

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
      "content://im.another.messenger.shared/x",
      "xmpp:ann@example.com",
      "market://details?id=x",
      "example.com",
    )) assertFalse(url, Links.openable(url))
  }

  @Test fun anotherAppsLinkIsThePagesByItsSchemeOrTelegramsHost() {
    for (uri in listOf("xmpp:ann@example.com", "XMPP:a@b.c", "tg://resolve?domain=durov", "TG:join?invite=x", "https://t.me/durov", "https://telegram.me/x", "https://telegram.dog/x")) {
      assertTrue(uri, Links.forPage(uri))
    }
    for (uri in listOf("https://t.me.example.com/durov", "https://user@t.me/durov", "https://t.me", "http://t.me/durov", "https://evil.example/", "tgx://a", "tg://" + "a".repeat(9000))) {
      assertFalse(uri, Links.forPage(uri))
    }
  }

  @Test fun aPlaceIsOpenedByItsCoordinatesAlone() {
    assertTrue(Links.openable("geo:52.5163,13.3777?q=52.5163,13.3777"))
    assertTrue(Links.openable("geo:-33.86,151.2"))
    for (url in listOf("geo:", "geo:52.5,13.3?q=Berlin", "geo:52.5,13.3;u=20", "geo:abc,def", "geo:52.5,13.3?q=52.5,13.3&x=1")) {
      assertFalse(url, Links.openable(url))
    }
  }

  @Test fun aPhoneIsOpenedByItsDigitsAlone() {
    assertTrue(Links.openable("tel:+37255550101"))
    assertTrue(Links.openable("tel:112"))
    for (url in listOf("tel:", "tel:+", "tel:+372 5555", "tel:+372-5555", "tel:*123#", "tel:1;phone-context=x", "tel:++1", "tel:" + "1".repeat(33))) {
      assertFalse(url, Links.openable(url))
    }
  }

  @Test fun noHostWhitespaceOrGreatLengthIsRefused() {
    for (url in listOf("https://", "http:///etc/passwd", "mailto:", "https://example.com/a b", "https://example.com/\n", "")) {
      assertFalse(url, Links.openable(url))
    }
    assertFalse(Links.openable("https://example.com/" + "a".repeat(Links.MAX_URL)))
  }

  @Test fun theEdgesOfAWebAddress() {
    assertTrue(Links.openable("https://example.com"))
    assertTrue(Links.openable("http://example.com?x=1"))
    assertTrue(Links.openable("https://ann@example.com/"))
    assertTrue(Links.openable("https://example.com:8443/x"))
    assertTrue(Links.openable("MAILTO:ann@example.com"))
    for (url in listOf("https://#frag", "https://?q", "https:/example.com", "https:example.com", "https://example.com/\t", "https://example.com/\u0000", "mailto:ann@example.com\u2028")) {
      assertFalse(url, Links.openable(url))
    }
  }

  @Test fun theLengthBoundIsInclusive() {
    val base = "https://example.com/"
    assertTrue(Links.openable(base + "a".repeat(Links.MAX_URL - base.length)))
    assertFalse(Links.openable(base + "a".repeat(Links.MAX_URL - base.length + 1)))
  }
}
