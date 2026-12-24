package im.another.messenger

import android.content.Intent
import android.os.Looper
import org.junit.After
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf

/*
 * A ring notice a dead process left behind (the native audit 2026-12-07,
 * B5-L4): taken down when the next process makes its calls shell, and by
 * its own Decline.
 */
@RunWith(RobolectricTestRunner::class)
class CallOrphansTest {
  private val app get() = Robo.app
  private val key = CallCoordinator.ringKey("ann@x", "bob@x")

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
    RingService.wanting.clear()
    RingService.instance = null
    RingService.refused = null
    CallNotifier.fullScreenOverride = true
    IncomingCallActivity.loadAvatar = { _, _ -> null }
  }

  @After fun tearDown() {
    CallNotifier.fullScreenOverride = null
    IncomingCallActivity.loadAvatar = { acc, jid -> IncomingCallActivity.backendAvatar(acc, jid) }
  }

  private fun idle() = shadowOf(Looper.getMainLooper()).idle()

  private fun ringing() = Robo.notices().filterValues { it.channelId == CallNotifier.CHANNEL_RINGING }

  /** A ring posted by this process's shell, which then "dies": the shell forgotten as a new process has none. */
  private fun ringThenDie() {
    CallsShell.get(app).coordinator.pushRinging("ann@x", "bob@x", "s1")
    idle()
    assertNotNull(ringing()[CallNotifier.id(key)])
    Robo.setStatic(CallsShell::class.java, "instance", null)
  }

  @Test fun aNewProcessTakesDownTheRingNoticesItFinds() {
    ringThenDie()
    // Another message's notice stays.
    ShellNotifications.showSealed(app, "ann@x\u001fcarol@x", "carol", "1 new message", "ann@x", "carol@x", 1)
    CallsShell.get(app)
    assertTrue(ringing().isEmpty())
    assertFalse(Robo.notices().isEmpty())
  }

  @Test fun theDeclineOfARingNothingKnowsTakesItsNoticeDown() {
    // This process rings dan; a ring notice for bob is left over, which it does not know.
    val other = CallCoordinator.ringKey("ann@x", "dan@x")
    CallsShell.get(app).coordinator.pushRinging("ann@x", "dan@x", "s2")
    idle()
    val n = CallNotifier(app).incomingNotification(CallCoordinator.Ringing(key, "ann@x", "bob@x", false, ""), null)
    androidx.core.app.NotificationManagerCompat.from(app).notify(CallNotifier.id(key), n)
    assertNotNull(ringing()[CallNotifier.id(key)])
    CallActionReceiver().onReceive(app, Intent(app, CallActionReceiver::class.java).setAction(CallActionReceiver.ACTION_DECLINE).putExtra(CallNotifier.EXTRA_KEY, key).putExtra(CallNotifier.EXTRA_NOTICE_ID, CallNotifier.id(key)))
    idle()
    assertFalse(ringing().containsKey(CallNotifier.id(key)))
    assertNotNull(ringing()[CallNotifier.id(other)])
  }

  @Test fun aNewProcessTakesDownTheOngoingNoticeOfACallThatDiedWithTheLast() {
    val n = CallNotifier(app).ongoingNotification(CallCoordinator.Ongoing("s1", "ann@x", "bob@x", false, incoming = true, connected = true, startedAt = 1L))
    androidx.core.app.NotificationManagerCompat.from(app).notify(CallNotifier.ONGOING_ID, n)
    Robo.setStatic(CallsShell::class.java, "instance", null)
    CallsShell.get(app)
    assertFalse(Robo.notices().containsKey(CallNotifier.ONGOING_ID))
  }

  @Test fun theRingingScreenIsProtectedWhereScreenshotsAreRefused() {
    CallsShell.get(app).coordinator.pushRinging("ann@x", "bob@x", "s1")
    val i = Intent(app, IncomingCallActivity::class.java).putExtra(CallNotifier.EXTRA_KEY, key)
    fun secured(): Boolean {
      val c = org.robolectric.Robolectric.buildActivity(IncomingCallActivity::class.java, i).create()
      return (c.get().window.attributes.flags and android.view.WindowManager.LayoutParams.FLAG_SECURE != 0).also { c.destroy() }
    }
    assertFalse(secured())
    AppHosts.secure = true
    try {
      assertTrue(secured())
    } finally {
      AppHosts.secure = false
    }
  }
}
