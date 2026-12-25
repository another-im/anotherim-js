package im.another.messenger

import android.app.KeyguardManager
import android.content.Intent
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController

/*
 * An app's window (AppHostActivity) beside the main one: what its coming and
 * going do to the messages. Robolectric's WebView has no web
 * message listener, so the window closes itself as it is made; its steps are
 * the framework's all the same, in the order Android gives two activities.
 */
@RunWith(RobolectricTestRunner::class)
class AppWindowTest {
  @Before fun setUp() = Robo.reset()

  private fun phone(secure: Boolean) = shadowOf(Robo.app.getSystemService(KeyguardManager::class.java)).setIsDeviceSecure(secure)

  private fun appWindow(): ActivityController<AppHostActivity> =
    Robolectric.buildActivity(AppHostActivity::class.java, Intent(Robo.app, AppHostActivity::class.java).putExtra("label", "app-1"))

  private fun closes(): Int {
    repeat(3) {
      Shell.idle()
      DeviceLock.drain()
    }
    return NativeFake.requests.count { it == "storage close_main ${DeviceLock.CLOSE}" }
  }

  /** The page opens an app: the main window paused, the app's up and in front, the main one stopped. */
  private fun open(s: Shell): ActivityController<AppHostActivity> {
    AppHostActivity.start(s.activity, "app-1")
    s.controller.pause()
    val app = appWindow().create().start().resume()
    s.controller.stop()
    return app
  }

  @Test fun anAppOpenedOnAPhoneWithNoLockLeavesTheMessagesOpen() {
    phone(secure = false)
    val s = Shell()
    val app = open(s)
    assertEquals(0, closes())
    // Back to the page: the main window up before the app's stops.
    app.pause()
    s.controller.restart().start().resume()
    app.stop().destroy()
    assertEquals(0, closes())
    // Home from there: the person left.
    s.controller.pause().stop()
    assertEquals(1, closes())
  }

  @Test fun leavingFromTheAppClosesThemAsEver() {
    phone(secure = false)
    val app = open(Shell())
    app.pause().stop()
    assertEquals(1, closes())
  }

  @Test fun behindALockNothingOfItCloses() {
    phone(secure = true)
    val app = open(Shell())
    app.pause().stop()
    assertEquals(0, closes())
  }
}
