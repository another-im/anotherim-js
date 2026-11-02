package im.another.messenger

import android.content.Intent
import android.content.pm.PackageInfo
import android.net.Uri
import android.widget.Button
import android.widget.ScrollView
import android.widget.LinearLayout
import android.widget.TextView
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowWebView

/*
 * The oldest WebView the page runs in (WebViewFloor; the shell audit of
 * 2026-11-02, android-13): an older one gets a screen saying what to update
 * instead of a blank window, a current or unknown one the app as always.
 */
@RunWith(RobolectricTestRunner::class)
class WebViewFloorTest {
  @Before fun setUp() = Robo.reset()

  @After fun tearDown() = ShadowWebView.setCurrentWebViewPackage(null)

  private fun webView(version: String) =
    ShadowWebView.setCurrentWebViewPackage(PackageInfo().apply { packageName = "com.android.webview"; versionName = version })

  @Test fun theMajorVersionDecides() {
    assertEquals(120, WebViewFloor.major("120.0.6099.230"))
    assertEquals(83, WebViewFloor.major("83.0.4103.106"))
    assertNull(WebViewFloor.major("unknown"))
    assertNull(WebViewFloor.major(null))
    assertTrue(WebViewFloor.tooOld("79.0.3945.136"))
    assertFalse(WebViewFloor.tooOld("${WebViewFloor.MIN_MAJOR}.0.1"))
    assertFalse(WebViewFloor.tooOld("130.0"))
    // Unknown: let through, the page's boot guard still speaks.
    assertFalse(WebViewFloor.tooOld("dev"))
    assertFalse(WebViewFloor.tooOld(null))
  }

  @Test fun anOldWebViewGetsTheUpdateScreenInsteadOfThePage() {
    webView("74.0.3729.186")
    val c = Robolectric.buildActivity(MainActivity::class.java).setup()
    assertTrue(c.get().isFinishing)
    val next = shadowOf(c.get()).nextStartedActivity
    assertEquals(WebViewUpdateActivity::class.java.name, next.component!!.className)
    assertEquals("com.android.webview", next.getStringExtra(WebViewUpdateActivity.EXTRA_PACKAGE))
    assertEquals("74.0.3729.186", next.getStringExtra(WebViewUpdateActivity.EXTRA_VERSION))
    // The screen: the words, and the store's page of that WebView.
    val u = Robolectric.buildActivity(WebViewUpdateActivity::class.java, next).setup().get()
    val column = (u.findViewById<android.view.ViewGroup>(android.R.id.content).getChildAt(0) as ScrollView).getChildAt(0) as LinearLayout
    val texts = (0 until column.childCount).map { (column.getChildAt(it) as TextView).text.toString() }
    assertTrue(texts[1], texts[1].contains("74.0.3729.186") && texts[1].contains("${WebViewFloor.MIN_MAJOR}"))
    (column.getChildAt(2) as Button).performClick()
    val store = shadowOf(u).nextStartedActivity
    assertEquals(Intent.ACTION_VIEW, store.action)
    assertEquals(Uri.parse("market://details?id=com.android.webview"), store.data)
  }

  @Test fun aCurrentWebViewGetsThePage() {
    webView("131.0.6778.39")
    val c = Robolectric.buildActivity(MainActivity::class.java).setup()
    assertFalse(c.get().isFinishing)
    assertNull(shadowOf(c.get()).nextStartedActivity?.takeIf { it.component?.className == WebViewUpdateActivity::class.java.name })
    c.pause().stop().destroy()
  }
}
