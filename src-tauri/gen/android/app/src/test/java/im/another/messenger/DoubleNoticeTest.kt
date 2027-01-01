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
 * The owner, 2026-12-05 (Android gms, 0.9.4): every message rang twice --
 * the push's notice, and again when the app was opened. The app's
 * libtacky caught up and told the same message again as `notify <Notify>`
 * with no ids (OnCatchupDone), minutes after the push, past ChatNotices'
 * 30 s window: a second alert. A new process or a client rebuilt at the
 * unlock told every unread message again too. NoticeMarks knows them by
 * their stamps, on disk.
 */
@RunWith(RobolectricTestRunner::class)
class DoubleNoticeTest {
  private val app get() = Robo.app
  private val bob = "ann@x\u001fbob@x"
  private val room = "ann@x\u001froom@muc.x"
  private var now = 0L

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
    now = System.currentTimeMillis()
    ShellNotifications.clock = { now }
  }

  private fun chat(key: String): Notification? = Robo.chat(key)

  private fun quiet(n: Notification) = NotificationCompat.getGroupAlertBehavior(n) == NotificationCompat.GROUP_ALERT_SUMMARY

  private fun texts(n: Notification) = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(n)?.messages?.map { it.text.toString() }

  /** As PushServiceImpl posts a push for a 1:1 (the key and the chat bare). */
  private fun pushBob(ids: List<String> = emptyList()) =
    ShellNotifications.showSealed(app, bob, "bob@x", "1 new message", "ann@x", "bob@x", 1, ids = ids)

  /** The process gone since: the in-memory records with it, the notices and the marks on disk kept. */
  private fun newProcess() {
    PushNotices.forgetTold()
    NoticeMarks.dropCache()
    (Robo.getStatic(ShellNotifications::class.java, "posted") as HashMap<*, *>).clear()
  }

  @Test fun aPushedMessageCaughtUpMinutesLaterReplacesThePushQuietlyWithItsWords() {
    val sent = now - 3_000
    assertTrue(pushBob(ids = listOf("m1")))
    assertFalse(quiet(chat(bob)!!))
    // the app opened two minutes later, in a new process: the catch-up names no ids
    now += 120_000
    newProcess()
    ShellNotifications.showMessage(app, bob, "Bob", "hi", "ann@x", "bob@x", unread = 1, ts = sent)
    val n = chat(bob)!!
    assertEquals(listOf("hi"), texts(n))
    assertTrue("no second alert", quiet(n))
  }

  @Test fun aGenuinelyNewerMessageStillAlerts() {
    val sent = now - 3_000
    pushBob()
    now += 120_000
    ShellNotifications.showMessage(app, bob, "Bob", "hi", "ann@x", "bob@x", unread = 1, ts = sent)
    assertTrue(quiet(chat(bob)!!))
    // a message written a minute after the push, read now
    ShellNotifications.showMessage(app, bob, "Bob", "later", "ann@x", "bob@x", unread = 2, ts = now - 60_000)
    val n = chat(bob)!!
    assertEquals(listOf("hi", "later"), texts(n))
    assertFalse(quiet(n))
  }

  @Test fun aRoomsPushAndItsCaughtUpMentionAreOneNoticeThatRingsOnce() {
    val sent = now - 2_000
    // PushServiceImpl: the key the bare room's, the chat the room's own ?join
    assertTrue(ShellNotifications.showSealed(app, room, "mira · Room", "Mentioned you", "ann@x", "room@muc.x?join", 1))
    assertFalse(quiet(chat(room)!!))
    now += 90_000
    newProcess()
    // the page: keyFor drops ?join, the chat is the room's row
    ShellNotifications.showMessage(app, room, "Room", "@ann lunch?", "ann@x", "room@muc.x?join", sender = "mira", unread = 1, ts = sent)
    assertEquals(1, Robo.notices().values.count { it.flags and Notification.FLAG_GROUP_SUMMARY == 0 })
    val n = chat(room)!!
    assertEquals(listOf("@ann lunch?"), texts(n))
    assertTrue(quiet(n))
    // and the next mention, after the push, rings
    ShellNotifications.showMessage(app, "$room?join", "Room", "@ann now?", "ann@x", "room@muc.x?join", sender = "olga", unread = 2, ts = now - 1_000)
    assertFalse(quiet(chat(room)!!))
  }

  private fun senders(n: Notification) = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(n)!!.messages.map { it.person?.name?.toString() }

  @Test fun aRoomsNameStandsOnceInItsNotice() {
    val jid = "discuss@muc.x?join"
    val key = "ann@x\u001fdiscuss@muc.x"
    fun say(text: String, sender: String, unread: Int) = ShellNotifications.showMessage(app, key, "another.im discussion", text, "ann@x", jid, sender = sender, unread = unread)
    say("hello", "mira", 1)
    say("mira pinned a message", "", 0)
    var n = chat(key)!!
    assertEquals("another.im discussion", n.extras.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE).toString())
    assertEquals(listOf("mira", "discuss"), senders(n))
    // A push counts more than was read: in the header, no line of the room's own.
    now += 120_000
    assertTrue(ShellNotifications.showSealed(app, key, "mira · discuss", "5 new messages", "ann@x", jid, 5))
    n = chat(key)!!
    assertEquals(listOf("hello", "mira pinned a message"), texts(n))
    assertEquals(ChatNotices.moreText(3), n.extras.getCharSequence(Notification.EXTRA_SUB_TEXT).toString())
    assertEquals("one notice of the room", 1, Robo.notices().values.count { it.flags and Notification.FLAG_GROUP_SUMMARY == 0 })
    // A room titled by its address's short form: the whole address speaks.
    ShellNotifications.showMessage(app, room, "Room", "x", "ann@x", "room@muc.x?join")
    assertEquals(listOf("room@muc.x"), senders(chat(room)!!))
    // The group's summary says how many, and has no heading over the chats.
    val sum = Robo.notices().values.single { it.flags and Notification.FLAG_GROUP_SUMMARY != 0 }
    assertNull(sum.extras.getCharSequence(Notification.EXTRA_SUMMARY_TEXT))
  }

  @Test fun aPushedMessageWhoseNoticeWasSwipedAwayIsNotPostedAgain() {
    val sent = now - 3_000
    pushBob()
    Robo.nm.cancelAll()
    now += 60_000
    newProcess()
    ShellNotifications.showMessage(app, bob, "Bob", "hi", "ann@x", "bob@x", unread = 1, ts = sent)
    assertNull(chat(bob))
  }

  @Test fun aMessageShownAlreadyIsNotToldAgainByANewProcessOrARebuiltClient() {
    val sent = now - 1_000
    ShellNotifications.showMessage(app, bob, "Bob", "hi", "ann@x", "bob@x", unread = 1, ts = sent)
    assertFalse(quiet(chat(bob)!!))
    now += 300_000
    newProcess()
    // libtacky's catch-up in the new process: the same unread message again
    ShellNotifications.showMessage(app, bob, "Bob", "hi", "ann@x", "bob@x", unread = 1, ts = sent)
    val n = chat(bob)!!
    assertEquals(listOf("hi"), texts(n))
    assertFalse("the notice as it was, not posted again", quiet(n))
    // swiped away, then told again: nothing
    Robo.nm.cancelAll()
    ShellNotifications.showMessage(app, bob, "Bob", "hi", "ann@x", "bob@x", unread = 1, ts = sent)
    assertNull(chat(bob))
  }

  @Test fun aMessageSealedAtTheLockGetsItsWordsBackQuietlyAtTheUnlock() {
    val sent = now - 1_000
    ShellNotifications.showMessage(app, bob, "Bob", "hi", "ann@x", "bob@x", unread = 1, ts = sent)
    ShellNotifications.sealAll(app)
    assertNull(texts(chat(bob)!!))
    ShellNotifications.present()
    now += 120_000
    // the client rebuilt at the unlock tells it again
    ShellNotifications.showMessage(app, bob, "Bob", "hi", "ann@x", "bob@x", unread = 1, ts = sent)
    val n = chat(bob)!!
    assertEquals(listOf("hi"), texts(n))
    assertTrue(quiet(n))
  }

  @Test fun aMessageTheCallTierSealedIsReadQuietlyAtTheUnlockAndANewOneRings() {
    ShellNotifications.sealAll(app)
    val sent = now - 500
    ShellNotifications.showLocked(app, bob, "Bob", "1 new message", "ann@x", "bob@x", 1)
    assertFalse(quiet(chat(bob)!!))
    ShellNotifications.present()
    now += 120_000
    ShellNotifications.showMessage(app, bob, "Bob", "hi", "ann@x", "bob@x", unread = 1, ts = sent)
    assertTrue(quiet(chat(bob)!!))
    ShellNotifications.showMessage(app, bob, "Bob", "new", "ann@x", "bob@x", unread = 2, ts = now)
    assertFalse(quiet(chat(bob)!!))
  }

  @Test fun aMessageWithNoStampRingsAsBefore() {
    pushBob()
    now += 120_000
    ShellNotifications.showMessage(app, bob, "Bob", "hi", "ann@x", "bob@x", unread = 1)
    assertFalse(quiet(chat(bob)!!))
  }

  // -- the live session told by the shell out of sight (LiveNotices) and by the page --

  /** The app's backend emits a `notify <Notify>` for bob's message stamped `sent` with the activity out of sight; the shell tells it. */
  private fun shellTells(body: String, sent: Long) {
    CallsShell.get(app)
    MainActivity.inFront = false
    NativeFake.appUp = true
    NativeFake.reply = { _, _, _ -> """{"ok":[{"jid":"bob@x","name":"Bob","groupchat":false}]}""" }
    val args = org.json.JSONObject().put("acc", "ann@x").put("jid", "bob@x").put("nick", "bob").put("body", body)
      .put("timestamp", sent * 1000).put("unread", 1).put("id", "m1")
    NativeCalls.onCallEvent(NativeCalls.NOTIFY, args.toString())
    LiveNotices.drain()
  }

  /** The page, running in the background after all, tells the same message through the bridge (MainActivity's notify). */
  private fun pageTells(body: String, sent: Long) =
    ShellNotifications.showMessage(app, bob, "Bob", body, "ann@x", "bob@x", unread = 1, ids = listOf("m1"), ts = sent)

  @Test fun theShellsNoticeThenThePagesTellingOfTheSameMessageIsOneNoticeThatRangOnce() {
    val sent = now - 1_000
    shellTells("hi", sent)
    assertEquals(listOf("hi"), texts(chat(bob)!!))
    assertFalse(quiet(chat(bob)!!))
    // the page tells it too (its words marked here to see whether it posted)
    now += 2_000
    pageTells("hi (page)", sent)
    assertEquals("not posted again", listOf("hi"), texts(chat(bob)!!))
    // swiped away, then the page (resumed later) tells it again: not put back
    Robo.nm.cancelAll()
    now += 60_000
    pageTells("hi (page)", sent)
    assertNull(chat(bob))
  }

  @Test fun thePagesNoticeThenTheShellsTellingOfTheSameMessageIsOneNoticeThatRangOnce() {
    val sent = now - 1_000
    pageTells("hi", sent)
    assertFalse(quiet(chat(bob)!!))
    now += 2_000
    shellTells("hi (shell)", sent)
    assertEquals("not posted again", listOf("hi"), texts(chat(bob)!!))
    // swiped away, then the shell tells it (a new process's catch-up, say): not put back
    Robo.nm.cancelAll()
    now += 60_000
    newProcess()
    shellTells("hi (shell)", sent)
    assertNull(chat(bob))
  }
}
