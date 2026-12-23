package im.another.messenger

import android.app.Notification
import android.content.Context
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/*
 * The push review of 2026-12-22: a notice is withdrawn only on evidence
 * that its message was read (H3, H4, M10), a push's server time counts as
 * told whatever the phone's clock says (M14), a room's sealed message
 * that names us is told (M13), and a tap leaves no group summary over one
 * chat (NL6).
 */
@RunWith(RobolectricTestRunner::class)
class NoticeEvidenceTest {
  private val app get() = Robo.app
  private val acc = "ann@x"
  private val bob = "bob@x"
  private val key = "$acc\u001f$bob"
  private val clock0 = ShellNotifications.clock

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
    for (p in listOf("push", "push_connect", "push_mutes", "push_stamps", "notice_marks")) {
      app.getSharedPreferences(p, Context.MODE_PRIVATE).edit().clear().commit()
    }
    NoticeMarks.dropCache()
    PushNotices.forgetTold()
  }

  @After fun tearDown() {
    ShellNotifications.clock = clock0
  }

  private fun summary(): Notification? = Robo.notices().values.firstOrNull { it.flags and Notification.FLAG_GROUP_SUMMARY != 0 }

  private fun message(jid: String, text: String, ts: Long, id: String) =
    ShellNotifications.showMessage(app, "$acc\u001f$jid", jid.substringBefore('@'), text, acc, jid, ids = listOf(id), ts = ts)

  // H4: the desktop read up to m1 at 10:00; m2 of 10:05 rang here; the
  // read point for m1 lands afterwards: m2's notice stays, and m2 is not
  // marked read.
  @Test fun aReadOfAnOlderMessageLeavesTheNewerMessagesNotice() {
    val t1 = 1_766_000_000_000L
    val t2 = t1 + 5 * 60_000
    message(bob, "second", t2, "m2")
    ShellNotifications.readElsewhere(app, acc, bob, t1)
    assertNotNull("a read of m1 took down m2's notice", Robo.chat(key))
    assertEquals(NoticeMarks.Seen.SHOWN, NoticeMarks.seen(NoticeMarks.load(app)[ChatNotices.key(key)], t2))
    // read up to m2: it goes
    ShellNotifications.readElsewhere(app, acc, bob, t2)
    assertNull(Robo.chat(key))
    assertEquals(NoticeMarks.Seen.READ, NoticeMarks.seen(NoticeMarks.load(app)[ChatNotices.key(key)], t2))
  }

  // H4: a read with no stamp (an older backend) withdraws as before.
  @Test fun aReadWithNoStampStillWithdraws() {
    message(bob, "hi", 1_766_000_000_000L, "m1")
    ShellNotifications.readElsewhere(app, acc, bob)
    assertNull(Robo.chat(key))
  }

  // M10: a read push stamped 10:00 arriving after a live-told message of
  // 10:05 leaves its notice.
  @Test fun aLateReadPushLeavesALiveToldMessage() {
    val t1 = 1_766_000_000_000L
    message(bob, "live", t1 + 5 * 60_000, "m2")
    assertFalse(PushStamps.read(app, key, t1))
    assertTrue(PushStamps.read(app, key, t1 + 6 * 60_000))
  }

  // M10: a sealed notice notes its stamp too.
  @Test fun aLateReadPushLeavesASealedNotice() {
    val t1 = 1_766_000_000_000L
    ShellNotifications.showLocked(app, key, "bob", "1 new message", acc, bob, 1, ids = listOf("m2"), ts = t1 + 5 * 60_000)
    assertFalse(PushStamps.read(app, key, t1))
  }

  // M14: the phone's clock a minute behind the server's: the unlock's
  // message, stamped by the server's clock (libtacky had no offset yet), is
  // the one the push told of, not a new one.
  @Test fun aPhoneClockBehindTheServerDoesNotRingAgain() {
    val server = 1_766_000_000_000L
    ShellNotifications.clock = { server - 60_000 }
    assertTrue(ShellNotifications.showSealed(app, key, "bob", "1 new message", acc, bob, 1, t = server))
    val seen = NoticeMarks.seen(NoticeMarks.load(app)[ChatNotices.key(key)], server - 500)
    assertEquals(NoticeMarks.Seen.TOLD, seen)
  }

  // M13: a room's sealed message that names us is told, unless the room is muted outright.
  @Test fun aRoomsSealedMentionIsTold() {
    val now = System.currentTimeMillis()
    fun sealed(mention: Any) = JSONObject().put("acc", acc).put("chat", "room@muc.x").put("nick", "mira")
      .put("kind", "groupchat").put("encrypted", false).put("timestamp", 1).put("silent", false).put("mention", mention)
    val none = emptyMap<String, PushMutes.Rule>()
    assertEquals(PushMutes.Decision.DROP, SealedNotices.decide(SealedNotices.parse(sealed(0))!!, none, now))
    assertEquals(PushMutes.Decision.SHOW, SealedNotices.decide(SealedNotices.parse(sealed(1))!!, none, now))
    assertEquals(PushMutes.Decision.SHOW, SealedNotices.decide(SealedNotices.parse(sealed(true))!!, mapOf("room@muc.x" to PushMutes.Rule("never", mentions = true)), now))
    assertEquals(PushMutes.Decision.DROP, SealedNotices.decide(SealedNotices.parse(sealed(1))!!, mapOf("room@muc.x" to PushMutes.Rule("never", mentions = false)), now))
    SealedNotices.show(app, sealed(1))
    val n = Robo.chat("$acc\u001froom@muc.x")
    assertNotNull(n)
    assertEquals("mira · room", n!!.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
  }

  // NL6: a tap on one of two chats' notices leaves the other alone, with no summary over it.
  @Test fun aTapLeavesNoSummaryOverOneChat() {
    val t = 1_766_000_000_000L
    message(bob, "one", t, "b1")
    message("carol@x", "two", t + 1, "c1")
    assertNotNull(summary())
    // the system cancels the tapped notice (auto-cancel), MainActivity says so
    Robo.nm.cancel(ChatNotices.key("$acc\u001f$bob"), NoticeIds.CHAT_ID)
    ShellNotifications.tapped(app, acc, bob)
    assertNull(Robo.chat(key))
    assertNotNull("the other chat's notice went", Robo.chat("$acc\u001fcarol@x"))
    assertNull("a summary over one chat was left", summary())
    // the last one tapped: nothing left
    Robo.nm.cancel(ChatNotices.key("$acc\u001fcarol@x"), NoticeIds.CHAT_ID)
    ShellNotifications.tapped(app, acc, "carol@x")
    assertNull(summary())
  }
}
