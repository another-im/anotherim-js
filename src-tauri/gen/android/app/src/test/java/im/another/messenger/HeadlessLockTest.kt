package im.another.messenger

import android.app.KeyguardManager
import android.app.Notification
import android.content.Intent
import android.os.Looper
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf

/*
 * N3-2: a process with no activity (a push's run, Stay connected after a
 * boot) hears the screen's lock as the activity's does: its readable
 * notices are sealed at the lock.
 */
@RunWith(RobolectricTestRunner::class)
class HeadlessLockTest {
  private val app get() = Robo.app

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
  }

  private fun words(n: Notification): String =
    listOf(Notification.EXTRA_TEXT, Notification.EXTRA_BIG_TEXT, Notification.EXTRA_TITLE)
      .joinToString(" ") { n.extras.getCharSequence(it)?.toString() ?: "" } +
      (n.extras.getParcelableArray(Notification.EXTRA_MESSAGES)?.joinToString(" ") { (it as android.os.Bundle).getCharSequence("text")?.toString() ?: "" } ?: "")

  @Test fun aHeadlessSessionSealsItsReadableNoticesWhenThePhoneLocks() {
    shadowOf(app.getSystemService(KeyguardManager::class.java)).setIsDeviceSecure(true)
    HeadlessSession.begin(app)
    val key = "ann@x\u001fbob@x"
    ShellNotifications.showMessage(app, key, "Bob", "the door code is 4711", "ann@x", "bob@x", unread = 1)
    assertTrue(words(Robo.chat(key)!!).contains("4711"))
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_OFF))
    shadowOf(Looper.getMainLooper()).idle()
    DeviceLock.drain()
    shadowOf(Looper.getMainLooper()).idle()
    val n = Robo.chat(key)
    assertNotNull(n)
    assertFalse(words(n!!), words(n).contains("4711"))
    // once per process: a second begin registers nothing more
    HeadlessSession.begin(app)
    DeviceLock.watch(app)
  }
}
