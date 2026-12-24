package im.another.messenger

import android.net.Uri
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/*
 * The app host's registry and checks (AppHosts, AppHostActivity): the same
 * rules as the desktop's apphost_logic.rs -- names inside the app, instances
 * as the page makes them, bounded files, the chrome at the top and the
 * instance alone in the frame.
 */
@RunWith(RobolectricTestRunner::class)
class AppHostsTest {
  private val i1 = "0123456789abcdef0123456789abcdef"
  private val i2 = "fedcba9876543210fedcba9876543210"

  @Test fun namesStayInsideTheApp() {
    assertEquals("a/b.js", AppHosts.cleanName("a/./b.js"))
    assertEquals("index.html", AppHosts.cleanName("/index.html"))
    for (bad in listOf("../x", "a/../../x", "", "/", "a\\b", "a\u0000b", "a?b", "a#b")) assertNull(bad, AppHosts.cleanName(bad))
  }

  @Test fun instancesAre32LowercaseHex() {
    assertTrue(AppHosts.validInstance(i1))
    assertFalse(AppHosts.validInstance(i1.uppercase()))
    assertFalse(AppHosts.validInstance(i1.dropLast(1)))
  }

  @Test fun typesComeFromThePageOrTheExtension() {
    assertEquals("text/html; charset=utf-8", AppHosts.mimeFor("index.html", ""))
    assertEquals("image/png", AppHosts.mimeFor("a.png", "image/png"))
    assertEquals("image/png", AppHosts.mimeFor("a.png", "text/html\r\nX: 1"))
    assertEquals("application/octet-stream", AppHosts.mimeFor("x.bin", ""))
  }

  @Test fun webAppsAreHttpsPages() {
    assertTrue(AppHosts.webUrlOk("https://bot.example.org/app?x=1"))
    assertTrue(AppHosts.webUrlOk("https://[::1]/"))
    assertTrue(AppHosts.webUrlOk("https://example.org:8443/a%20b"))
    for (bad in listOf(
      "http://example.org/", "https://user@example.org/", "javascript:alert(1)", "https://", "https:///x",
      "https://a\\@b", "https://a%2f@b", "https://example.org:0/", "https://example.org:65536/", "https://a..b/",
      "https://[]/", "https://[::1]x/", "https://пример.рф/",
    )) assertFalse(bad, AppHosts.webUrlOk(bad))
  }

  @Test fun filesAreBoundedAndOpenNeedsAnIndex() {
    val one = AppHosts.File("text/html", ByteArray(10))
    assertEquals("the app has no index.html", AppHosts.open("""{"instance":"$i2","kind":"xdc","title":"x"}""").second)
    assertNull(AppHosts.putDecoded(i2, mapOf("index.html" to one)))
    val big = AppHosts.File("x", ByteArray(AppHosts.MAX_INSTANCE_BYTES))
    assertNotNull(AppHosts.putDecoded(i2, mapOf("big" to big)))
    val (e, error) = AppHosts.open("""{"instance":"$i2","kind":"xdc","title":"Probe"}""")
    assertEquals("", error)
    e!!
    assertTrue(e.label.startsWith("app-"))
    assertEquals("https://$i2.xdc.localhost/index.html", e.frame)
    assertEquals(e, AppHosts.open("""{"instance":"$i2","kind":"xdc","title":"again"}""").first)
    assertTrue(AppHosts.chromeUrl(e).startsWith("https://apphost.localhost/apphost.html?kind=xdc&label=app-"))
    // Messages wait for the chrome's first post.
    assertNull(AppHosts.send(e.label, "early"))
    val got = ArrayList<String>()
    AppHosts.posted(e.label, "ready") { got.add(it) }
    assertEquals(listOf("early"), got)
    assertNull(AppHosts.send(e.label, "now"))
    assertEquals(listOf("early", "now"), got)
    AppHosts.gone(e.label)
    assertNull(AppHosts.file(i2, "index.html"))
    assertEquals("no such app window", AppHosts.send(e.label, "x"))
  }

  @Test fun forgettingNamesAppOriginsAlone() {
    assertTrue(AppHosts.isAppOrigin("https://$i1.xdc.localhost"))
    assertTrue(AppHosts.isAppOrigin("https://$i1.xdc.localhost/"))
    assertFalse(AppHosts.isAppOrigin("https://tauri.localhost"))
    assertFalse(AppHosts.isAppOrigin("https://apphost.localhost"))
    assertFalse(AppHosts.isAppOrigin("https://evil.xdc.localhost"))
    assertEquals("bad instance", AppHosts.forget("x"))
  }

  @Test fun theChromeHostServesNoPageIntoAFrame() {
    for (page in listOf("apphost.html", "index.html", "xdc-frame.html", "web-frame.html", "x.htm")) {
      assertTrue(AppHostActivity.chromeMayServe(page, true))
      assertFalse(AppHostActivity.chromeMayServe(page, false))
    }
    assertTrue(AppHostActivity.chromeMayServe("assets/apphost-1.js", false))
    assertTrue(AppHostActivity.chromeMayServe("assets/apphost-1.css", false))
    assertTrue(AppHostActivity.chromeMayServe("icons/icon.svg", false))
    assertTrue(AppHosts.XDC_CSP.contains("base-uri 'self'; form-action 'self';"))
  }

  @Test fun theTopIsTheChromeAndTheFrameItsInstance() {
    val e = AppHosts.Entry("app-9", i1, "xdc", "t", "")
    assertTrue(AppHostActivity.mayLoad(e, Uri.parse("https://apphost.localhost/apphost.html?kind=xdc"), true))
    assertFalse(AppHostActivity.mayLoad(e, Uri.parse("https://$i1.xdc.localhost/index.html"), true))
    assertTrue(AppHostActivity.mayLoad(e, Uri.parse("https://$i1.xdc.localhost/index.html"), false))
    assertFalse(AppHostActivity.mayLoad(e, Uri.parse("https://$i2.xdc.localhost/index.html"), false))
    assertFalse(AppHostActivity.mayLoad(e, Uri.parse("https://example.org/"), false))
    val w = AppHosts.Entry("app-10", i1, "web", "t", "")
    assertTrue(AppHostActivity.mayLoad(w, Uri.parse("https://example.org/"), false))
    assertFalse(AppHostActivity.mayLoad(w, Uri.parse("http://example.org/"), false))
  }

  @Test
  fun webAppProfilesAreNamedByInstance() {
    val i = "0123456789abcdef0123456789abcdef"
    assertEquals("webapp-$i", AppHosts.profileName(i))
    assertTrue(AppHosts.isWebAppProfile(AppHosts.profileName(i)))
    assertFalse(AppHosts.isWebAppProfile("Default"))
    assertFalse(AppHosts.isWebAppProfile("webapp-x"))
  }

  @Test
  fun anAppStaysOpenThroughAChangeOfTheFontOrDisplaySize() {
    val app = Robo.app
    val changes = app.packageManager.getActivityInfo(android.content.ComponentName(app, AppHostActivity::class.java), 0).configChanges
    val sizes = android.content.pm.ActivityInfo.CONFIG_FONT_SCALE or android.content.pm.ActivityInfo.CONFIG_DENSITY
    assertEquals(sizes, changes and sizes)
  }
}
