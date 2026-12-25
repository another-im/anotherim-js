package im.another.messenger

import android.os.Looper
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf

/*
 * The emulator, 2026-12-25: the messages locked, the app killed; bob's
 * message rang by its push, and three seconds later its notice was gone.
 * The run's call tier (libtacky 1.5.0-rc2) had asked where the chats were
 * read and said <SealedRead>, stamped now, of a chat read long before.
 */
@RunWith(RobolectricTestRunner::class)
class ReadStartTest {
  private val app get() = Robo.app
  private val bob = "ann@x\u001fbob@x"
  private var now = 0L

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
    CallsShell.get(app)
    MainActivity.inFront = false
    now = System.currentTimeMillis()
    ShellNotifications.clock = { now }
  }

  private var elapsed = 1_000_000L

  private fun pass(ms: Long) {
    now += ms
    elapsed += ms
    ReadStart.clock = { elapsed }
  }

  /** mod_apush's push for a message of bob's, as PushServiceImpl shows it. */
  private fun push(id: String) = ShellNotifications.showSealed(app, bob, "bob", PushNotices.newMessages(1), "ann@x", "bob@x", 1, ids = listOf(id), t = now)

  private fun event(name: String, args: JSONObject) {
    NativeCalls.onCallEvent(name, args.put("acc", "ann@x").toString())
    shadowOf(Looper.getMainLooper()).idle()
  }

  private fun up() = event(NativeCalls.CONN_UP, JSONObject().put("state", "connected"))

  private fun sealedRead() = event(NativeCalls.SEALED_READ, JSONObject().put("chat", "bob@x").put("timestamp", now * 1000))

  private fun sealed(id: String, ts: Long = now) =
    event(NativeCalls.SEALED, JSONObject().put("chat", "bob@x").put("nick", "").put("kind", "chat").put("encrypted", false)
      .put("timestamp", ts * 1000).put("silent", false).put("id", id).put("server_id", "s$id"))

  @Test fun aNoticeToldSinceTheProcessBeganOutlivesTheStartsOwnReadPoints() {
    push("m1")
    pass(2_000)
    up()
    sealedRead()
    assertNotNull("rang and stays", Robo.chat(bob))
    // the same message by the call tier, and the next one: told
    sealed("m1")
    assertNotNull(Robo.chat(bob))
    pass(1_000)
    sealed("m2")
    assertEquals(PushNotices.newMessages(2), Robo.chat(bob)!!.extras.getCharSequence(android.app.Notification.EXTRA_TEXT).toString())
  }

  @Test fun aMessageOfAChatWithNoNoticeIsToldAfterTheStartsOwnReadPoints() {
    // Another chat's push started the run; this message comes by the archive walk, stamped before the event.
    val sent = now
    pass(20_000)
    up()
    sealedRead()
    sealed("m1", ts = sent)
    assertNotNull("not taken for read", Robo.chat(bob))
  }

  /** Bob's notice is up, unread; the system kills the app; carol's push starts it again, and the event names bob. */
  @Test fun anUnreadNoticeFromBeforeTheProcessStaysToo() {
    val carol = "ann@x\u001fcarol@x"
    push("m1")
    pass(600_000)
    PushNotices.forgetTold()
    NoticeMarks.dropCache()
    ShellNotifications.showSealed(app, carol, "carol", PushNotices.newMessages(1), "ann@x", "carol@x", 1, ids = listOf("c1"), t = now)
    pass(2_000)
    up()
    sealedRead()
    assertNotNull(Robo.chat(bob))
    assertNotNull(Robo.chat(carol))
  }

  @Test fun aRealReadWithdrawsAFreshNotice() {
    push("m1")
    pass(1_000)
    up()
    // the server's read push
    ShellNotifications.readElsewhere(app, "ann@x", "bob@x", now)
    assertNull(Robo.chat(bob))
    // the full session's <OwnRead>
    push("m2")
    event(NativeCalls.OWN_READ, JSONObject().put("jid", "bob@x").put("timestamp", now * 1000))
    assertNull(Robo.chat(bob))
    // a <SealedRead> once the start is past, a reconnect in between changing nothing
    push("m3")
    pass(ReadStart.WINDOW_MS)
    up()
    sealedRead()
    assertNull(Robo.chat(bob))
  }

  @Test fun theNextBackendOfTheProcessStartsAnew() {
    up()
    pass(ReadStart.WINDOW_MS)
    assertFalse(ReadStart.own("ann@x"))
    ReadStart.gone()
    push("m1")
    up()
    sealedRead()
    assertNotNull(Robo.chat(bob))
  }

  @Test fun aRoomsQuietLineOfThisProcessStays() {
    val room = PushNotices.keyOf("ann@x", "team@muc.x")
    MentionNotices.show(app, room, "Team", "ann@x", "team@muc.x?join", listOf("w1"), now)
    up()
    event(NativeCalls.SEALED_READ, JSONObject().put("chat", "team@muc.x").put("timestamp", now * 1000))
    assertEquals(1, Robo.nm.activeNotifications.count { it.id == NoticeIds.MENTION_ID })
    // a later one takes it
    pass(ReadStart.WINDOW_MS)
    event(NativeCalls.SEALED_READ, JSONObject().put("chat", "team@muc.x").put("timestamp", now * 1000))
    assertEquals(0, Robo.nm.activeNotifications.count { it.id == NoticeIds.MENTION_ID })
  }
}
