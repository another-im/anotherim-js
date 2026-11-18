package im.another.messenger

import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Looper
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/*
 * The lock-screen call screen drawn for real (Robolectric's native
 * graphics), at a phone's size, Night and Day: the pixels say the layout is
 * the page's -- Decline's red left of Answer's green, low on the screen --
 * and the picture lands in app/build/call-shots/ for a person to compare
 * with the page's (tools/smoke-webkit.py "call phase incoming").
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class CallScreenShotTest {
  private val key = CallCoordinator.ringKey("ann@x", "pavel@another.im")

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
    IncomingCallActivity.loadAvatar = { _, _ -> null }
  }

  private fun shot(name: String): Bitmap {
    CallsShell.get(Robo.app)
    NativeCalls.onCallEvent("Incoming", """{"acc":"ann@another.im","sid":"s1","from":"pavel@another.im"}""")
    shadowOf(Looper.getMainLooper()).idle()
    val k = CallCoordinator.ringKey("ann@another.im", "pavel@another.im")
    val c = Robolectric.buildActivity(IncomingCallActivity::class.java, Intent(Robo.app, IncomingCallActivity::class.java).putExtra(CallNotifier.EXTRA_KEY, k)).setup().visible()
    val root = c.get().window.decorView
    val w = root.width
    val h = root.height
    val b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
    root.draw(Canvas(b))
    val dir = File("build/call-shots").apply { mkdirs() }
    File(dir, "$name.png").outputStream().use { b.compress(Bitmap.CompressFormat.PNG, 100, it) }
    c.destroy()
    return b
  }

  /** Where along the lower third the colour `rgb` sits, as the x of its middle; -1 for nowhere. */
  private fun xOf(b: Bitmap, rgb: Int): Int {
    val xs = ArrayList<Int>()
    for (y in b.height * 2 / 3 until b.height step 4) for (x in 0 until b.width step 2) {
      if (b.getPixel(x, y) and 0xFFFFFF == rgb and 0xFFFFFF) xs.add(x)
    }
    return if (xs.isEmpty()) -1 else xs.sum() / xs.size
  }

  @Config(qualifiers = "w392dp-h850dp-night-xxhdpi")
  @Test fun nightDeclineRedLeftOfAnswerGreenLowOnTheScreen() {
    val b = shot("incoming-night")
    val red = xOf(b, 0xF26D6D)
    val green = xOf(b, 0x4EC27B)
    assertTrue("red $red green $green", red in 1 until green)
    assertTrue(green < b.width)
    assertEquals(true, red < b.width / 2 && green > b.width / 2)
  }

  @Config(qualifiers = "w392dp-h850dp-notnight-xxhdpi")
  @Test fun dayTheSameInTheDaysColours() {
    val b = shot("incoming-day")
    val red = xOf(b, 0xD93025)
    val green = xOf(b, 0x28874E)
    assertTrue("red $red green $green", red in 1 until green)
  }
}
