package im.another.messenger

import android.content.Context
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/*
 * After a log out or Start over nothing the shell kept shows or names the
 * account: its notices, what the pushes left on disk, its registration.
 * That a push for it is dropped is the Rust side's (push_notice.rs nobodys).
 */
@RunWith(RobolectricTestRunner::class)
class LeavingTest {
  private val app get() = Robo.app
  private val ann = "ann@x"
  private val eve = "eve@x"

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
    for (p in listOf("push_targets", "push_mutes", "push_stamps", "account_names", "push_connect", "push_fcm", "missed_calls")) prefs(p).edit().clear().commit()
  }

  private fun prefs(name: String) = app.getSharedPreferences(name, Context.MODE_PRIVATE)

  /** Both accounts with a notice, a missed call, and everything a push and the page leave for one. */
  private fun fill() {
    for (acc in listOf(ann, eve)) {
      val key = PushNotices.keyOf(acc, "bob@x")
      ShellNotifications.showSealed(app, key, "Bob", "1 new message", acc, "bob@x", 1, ids = listOf("m1"), t = 5)
      CallNotifier(app).showMissed(acc, "bob@x", "c-$acc")
      PushStamps.note(app, key, 5)
      PushMutes.save(app, acc, "[{\"jid\":\"pond@muc.x\"}]")
      AccountNames.save(app, acc, "Name of $acc")
      PushTargets.remember(app, "{\"acc\":\"$acc\",\"service\":\"apush.x\",\"node\":\"n\",\"tag\":\"t-$acc\",\"via\":\"fcm\"}")
      PushConnect.remember(app, PushNotices.Push(acc, "bob@x", false, "Bob", "1 new message", 1, false, false, listOf("m1")), false, 10)
    }
    PushServiceImpl.fcmPrefs(app).edit().putString("token", "tok").commit()
  }

  private fun left(acc: String): List<String> =
    listOf("push_targets", "push_mutes", "push_stamps", "account_names", "push_connect", "notice_told", "notice_marks", "missed_calls").filter { acc in prefs(it).all.toString() } +
      Robo.nm.activeNotifications.filter { acc in it.tag.orEmpty() }.map { "notice ${it.id}" }

  private fun pushWorkDone() = MainActivity.pushWork.submit { }.get()

  @Test fun aLogOutLeavesNothingOfTheAccountAndAllOfTheOther() {
    fill()
    val eves = left(eve)
    assertTrue(left(ann).toString(), left(ann).size == eves.size && eves.size >= 10)
    val s = Shell()
    s.bridge.accountGone("Ann@x")
    assertEquals(emptyList<String>(), left(ann))
    assertEquals(eves, left(eve))
    assertEquals(listOf("Ann@x"), NativeFake.forgot.toList())
    pushWorkDone()
    assertEquals("another account still pushes here", "tok", PushServiceImpl.fcmPrefs(app).getString("token", ""))
  }

  @Test fun withTheLastAccountTheRegistrationGoesToo() {
    fill()
    NativeFake.lastGone = true
    // The page forgets the tag first, then says the account is gone.
    Shell().bridge.pushMap("t-ann@x", "")
    pushWorkDone()
    assertNull(PushServiceImpl.fcmPrefs(app).getString("token", null))
    assertTrue(PushTargets.all(app).isEmpty())
    PushServiceImpl.fcmPrefs(app).edit().putString("token", "tok").commit()
    Shell().bridge.accountGone(ann)
    pushWorkDone()
    assertNull(PushServiceImpl.fcmPrefs(app).getString("token", null))
  }

  @Test fun startOverLeavesNothingOfAnyone() {
    fill()
    Shell().bridge.storeGone()
    assertEquals(emptyList<String>(), left(ann) + left(eve))
    assertEquals(listOf(""), NativeFake.forgot.toList())
    pushWorkDone()
    assertFalse(PushServiceImpl.fcmPrefs(app).contains("token"))
  }

  @Test fun aReplyStillWaitingGoesWithItsAccount() {
    val waits = { for (acc in listOf(ann, eve)) NoticeActions.queue(app, NoticeActions.Errand(NoticeActions.Kind.REPLY, PushNotices.keyOf(acc, "bob@x"), acc, "bob@x", "on my way", title = "Bob")) }
    waits()
    Shell().bridge.accountGone("Ann@x")
    assertEquals(listOf(eve), NoticeActions.take(app).map { it.acc })
    waits()
    Shell().bridge.storeGone()
    assertFalse(NoticeActions.waiting(app))
  }

  @Test fun whoAskedToBeAContactGoesWithTheAccount() {
    val ask = { for (acc in listOf(ann, eve)) ShellNotifications.showRequest(app, acc, "mira@x", "Mira", "Wants to be your contact") }
    ask()
    Shell().bridge.accountGone("Ann@x")
    assertEquals(setOf(ShellNotifications.requestsKey(eve)), prefs("requests").all.keys)
    ask()
    Shell().bridge.storeGone()
    assertTrue(prefs("requests").all.isEmpty())
  }
}
