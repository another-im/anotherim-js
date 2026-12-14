package im.another.messenger

import android.app.Notification
import androidx.core.app.NotificationCompat
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/*
 * The owner's Pixel, 2026-12-14, 0.10.0-rc3: a message came, its push's
 * notice showed; he read it on the computer and the read push withdrew the
 * notice; he unlocked the phone, the app connected and caught up, and the
 * catch-up's notice for that message went up again ("updated quietly", a
 * push had told of it) -- a chat read elsewhere back in the shade, and the
 * system ran its alert for it. A quiet update only replaces a push's notice
 * that still shows, and a message at or before the chat's read point is
 * never posted.
 */
@RunWith(RobolectricTestRunner::class)
class PhantomNoticeTest {
  private val app get() = Robo.app
  private val bob = "ann@x\u001fbob@x"
  private var now = 0L

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
    now = System.currentTimeMillis()
    ShellNotifications.clock = { now }
  }

  private fun chat(key: String): Notification? = Robo.notices()[ChatNotices.key(key).hashCode()]

  private fun chats() = Robo.notices().values.count { it.flags and Notification.FLAG_GROUP_SUMMARY == 0 }

  private fun quiet(n: Notification) = NotificationCompat.getGroupAlertBehavior(n) == NotificationCompat.GROUP_ALERT_SUMMARY

  private fun texts(n: Notification) = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(n)?.messages?.map { it.text.toString() }

  /** As PushServiceImpl posts a message push for bob's 1:1. */
  private fun pushBob(ids: List<String> = emptyList(), t: Long = 0) =
    ShellNotifications.showSealed(app, bob, "bob@x", "1 new message", "ann@x", "bob@x", 1, ids = ids, t = t)

  /** The page's (or the headless run's) catch-up telling bob's message. */
  private fun caughtUp(text: String, ids: List<String> = emptyList(), ts: Long = 0, unread: Int = 1) =
    ShellNotifications.showMessage(app, bob, "Bob", text, "ann@x", "bob@x", unread = unread, ids = ids, ts = ts)

  private fun newProcess() {
    PushNotices.forgetTold()
    NoticeMarks.dropCache()
    (Robo.getStatic(ShellNotifications::class.java, "posted") as HashMap<*, *>).clear()
  }

  @Test fun theOwnersStepsAMessageReadOnTheComputerDoesNotComeBackAtTheUnlock() {
    val sent = now - 2_000
    // 1. the message comes; its push's notice shows
    assertTrue(pushBob(ids = listOf("m1", "a1"), t = sent))
    assertTrue(chat(bob) != null)
    // the phone locks: what shows is sealed
    ShellNotifications.sealAll(app, forLock = true)
    // 2.-3. read on the computer: the read push (its server time) withdraws it
    now += 20_000
    ShellNotifications.readElsewhere(app, "ann@x", "bob@x", t = now - 1_000)
    assertNull(chat(bob))
    // 4. unlocked three seconds later; the app connects and catches up
    now += 3_000
    ShellNotifications.present()
    caughtUp("hi", ids = listOf("m1", "a1"), ts = sent)
    // 5. nothing: no phantom, no summary
    assertNull(chat(bob))
    assertEquals(0, Robo.notices().size)
  }

  @Test fun aReadMessageToldAgainWhileStillSealedAtTheUnlockIsNotPostedEither() {
    val sent = now - 2_000
    pushBob(ids = listOf("m1"), t = sent)
    ShellNotifications.sealAll(app, forLock = true)
    now += 5_000
    ShellNotifications.readElsewhere(app, "ann@x", "bob@x", t = now)
    // the catch-up comes before DeviceLock says the person is back (sealed words)
    caughtUp("hi", ids = listOf("m1"), ts = sent)
    assertNull(chat(bob))
    // and the call tier's sealed telling of it
    ShellNotifications.showLocked(app, bob, "Bob", "1 new message", "ann@x", "bob@x", 1, ids = listOf("m1"))
    assertNull(chat(bob))
  }

  @Test fun aReadWithNoIdsKeepsTheMessagesStampedBeforeItOutByTheirStamps() {
    val sent = now - 2_000
    assertTrue(pushBob())
    now += 10_000
    // the session's own read (OwnRead): no ids, no server time, the phone's clock
    ShellNotifications.readElsewhere(app, "ann@x", "bob@x")
    assertNull(chat(bob))
    now += 3_000
    // a new process's catch-up: no ids, the stamp only
    newProcess()
    caughtUp("hi", ts = sent)
    assertNull(chat(bob))
  }

  @Test fun theReadPointSurvivesANewProcess() {
    val sent = now - 2_000
    pushBob(ids = listOf("m1"), t = sent)
    now += 10_000
    ShellNotifications.readElsewhere(app, "ann@x", "bob@x", t = now)
    newProcess()
    now += 60_000
    caughtUp("hi", ids = listOf("m1"), ts = sent)
    assertNull(chat(bob))
  }

  @Test fun aMessageAfterTheReadStillRings() {
    val sent = now - 2_000
    pushBob(ids = listOf("m1"), t = sent)
    now += 10_000
    val readAt = now
    ShellNotifications.readElsewhere(app, "ann@x", "bob@x", t = readAt)
    now += 5_000
    caughtUp("hi", ids = listOf("m1"), ts = sent)
    assertNull(chat(bob))
    caughtUp("new", ids = listOf("m2"), ts = readAt + 3_000)
    val n = chat(bob)!!
    assertEquals(listOf("new"), texts(n))
    assertFalse(quiet(n))
  }

  @Test fun aPushForAMessageTheChatWasReadPastIsNotShown() {
    val sent = now - 5_000
    ShellNotifications.readElsewhere(app, "ann@x", "bob@x", t = now)
    // the message's push, overtaken by the read's
    assertFalse(pushBob(ids = listOf("m1"), t = sent))
    assertNull(chat(bob))
    // a later message's push shows
    assertTrue(pushBob(ids = listOf("m2"), t = now + 1_000))
  }

  @Test fun aSwipedAwayPushNoticeIsNotPostedAgainByItsIds() {
    assertTrue(pushBob(ids = listOf("m1")))
    Robo.nm.cancelAll()
    now += 60_000
    caughtUp("hi", ids = listOf("m1"))
    assertNull(chat(bob))
    // nor by the call tier's sealed telling
    ShellNotifications.showLocked(app, bob, "Bob", "1 new message", "ann@x", "bob@x", 1, ids = listOf("m1"))
    assertNull(chat(bob))
  }

  @Test fun aPushNoticeStillShowingGetsItsWordsSilently() {
    assertTrue(pushBob(ids = listOf("m1")))
    assertFalse(quiet(chat(bob)!!))
    now += 5_000
    caughtUp("hi", ids = listOf("m1"))
    val n = chat(bob)!!
    assertEquals(listOf("hi"), texts(n))
    assertTrue("no second alert", quiet(n))
    assertTrue("only alert once", n.flags and Notification.FLAG_ONLY_ALERT_ONCE != 0)
    assertEquals(1, chats())
  }

  @Test fun aLoudPostMayAlertAgain() {
    caughtUp("hi", ids = listOf("m1"), ts = now - 1_000)
    val n = chat(bob)!!
    assertFalse(quiet(n))
    assertEquals(0, n.flags and Notification.FLAG_ONLY_ALERT_ONCE)
  }
}
