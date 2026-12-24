package im.another.messenger

import android.app.Notification
import android.content.Context
import android.os.Looper
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf

/*
 * libtacky's `notify <Sealed>` told by the shell (SealedNotices): while the messages are locked the call tier's session is up
 * and the page paused, so the backend's frame, forwarded by native_calls.rs
 * as `notify.Sealed`, becomes the chat's sealed notice: who and how many,
 * never what; a room's never; a muted chat's not, or quietly.
 */
@RunWith(RobolectricTestRunner::class)
class SealedNoticesTest {
  private val app get() = Robo.app

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
    app.getSharedPreferences("push_mutes", Context.MODE_PRIVATE).edit().clear().commit()
  }

  private fun sealed(chat: String, kind: String = "chat", nick: String = "", silent: Boolean = false, acc: String = "ann@x") =
    JSONObject().put("acc", acc).put("chat", chat).put("nick", nick).put("kind", kind).put("encrypted", false).put("timestamp", 1).put("silent", silent)

  private fun chat(acc: String, jid: String): Notification? = Robo.chat("$acc\u001f$jid")

  private fun text(n: Notification) = n.extras.getCharSequence(Notification.EXTRA_TEXT).toString()

  private fun title(n: Notification) = n.extras.getCharSequence(Notification.EXTRA_TITLE).toString()

  @Test fun theFrameReadsAsTheBackendWritesIt() {
    val s = SealedNotices.parse(sealed("Bob@X", nick = "", silent = true))!!
    assertEquals("ann@x\u001fbob@x", s.key)
    assertEquals(true, s.silent)
    assertEquals("chat", SealedNotices.parse(JSONObject().put("acc", "a@x").put("jid", "b@x"))!!.kind)
    assertNull(SealedNotices.parse(JSONObject().put("acc", "a@x")))
    assertNull(SealedNotices.parse(JSONObject().put("chat", "b@x")))
  }

  @Test fun aRoomNeverAndAMutedChatNotOrQuietly() {
    val now = 1_000L
    val none = emptyMap<String, PushMutes.Rule>()
    assertEquals(PushMutes.Decision.DROP, SealedNotices.decide(SealedNotices.parse(sealed("room@muc.x", "groupchat", "mira"))!!, none, now))
    assertEquals(PushMutes.Decision.SHOW, SealedNotices.decide(SealedNotices.parse(sealed("room@muc.x", "pm", "mira"))!!, none, now))
    val rules = mapOf("bob@x" to PushMutes.Rule("", false), "cid@x" to PushMutes.Rule("", true, quiet = true))
    assertEquals(PushMutes.Decision.DROP, SealedNotices.decide(SealedNotices.parse(sealed("bob@x"))!!, rules, now))
    assertEquals(PushMutes.Decision.SILENT, SealedNotices.decide(SealedNotices.parse(sealed("cid@x"))!!, rules, now))
  }

  @Test fun theTitleIsTheNameShowingElseTheAddress() {
    val bob = SealedNotices.parse(sealed("bob@x"))!!
    assertEquals("bob", SealedNotices.title(bob, null))
    assertEquals("Bob Smith", SealedNotices.title(bob, "Bob Smith"))
    assertEquals("mira · room", SealedNotices.title(SealedNotices.parse(sealed("room@muc.x", "pm", "mira"))!!, ""))
  }

  @Test fun aChatTheShellKnowsNoNameForIsTitledByTheNameItsMessageGives() {
    // libtacky 1.5.0: `name`, the 1:1 message's XEP-0172 <nick/> (a gateway's contact,
    // the owner's "5550001234" of 2026-12-21), trimmed; a name showing wins, a room's
    // or a secret chat's never takes it.
    val tg = SealedNotices.parse(sealed("5550001234@telegram.x").put("name", " Ivan Petrov "))!!
    // the address beside a name nobody vouched for, as the page's title has it (NL3)
    assertEquals("Ivan Petrov (5550001234@telegram.x)", SealedNotices.title(tg, null))
    assertEquals("Ivan", SealedNotices.title(tg, "Ivan"))
    assertEquals("5550001234", SealedNotices.title(SealedNotices.parse(sealed("5550001234@telegram.x"))!!, null))
    assertEquals("mira · room", SealedNotices.title(SealedNotices.parse(sealed("room@muc.x", "pm", "mira").put("name", "Mira M"))!!, null))
    assertEquals("Secret chat", SealedNotices.title(SealedNotices.parse(sealed("bob@x/phone", "secret").put("name", "Bob"))!!, null))
    SealedNotices.show(app, sealed("5550001234@telegram.x").put("name", "Ivan Petrov"))
    assertEquals("Ivan Petrov (5550001234@telegram.x)", title(chat("ann@x", "5550001234@telegram.x")!!))
  }

  @Test fun aSecretChatsMessageNamesNoOneAndOpensTheSecretChat() {
    // libtacky 1.2: an OTR message kept sealed is kind secret under the sender's full JID.
    val s = SealedNotices.parse(sealed("bob@x/phone", "secret"))!!
    assertEquals("ann@x\u001fbob@x/phone", s.key)
    assertEquals("Secret chat", SealedNotices.title(s, "Bob Smith"))
    assertEquals("Secret message", SealedNotices.body(s, 3))
    SealedNotices.show(app, sealed("bob@x/phone", "secret"))
    shadowOf(Looper.getMainLooper()).idle()
    val n = chat("ann@x", "bob@x/phone")
    assertNotNull(n)
    assertEquals("Secret chat", title(n!!))
    assertEquals("Secret message", text(n))
    assertNull(chat("ann@x", "bob@x"))
    val now = 1_000L
    val mutedContact = mapOf("bob@x" to PushMutes.Rule("", false))
    val mutedSecret = mapOf("bob@x/phone" to PushMutes.Rule("", false))
    val quietContact = mapOf("bob@x" to PushMutes.Rule("", true, quiet = true))
    assertEquals(PushMutes.Decision.DROP, SealedNotices.decide(s, mutedContact, now))
    assertEquals(PushMutes.Decision.DROP, SealedNotices.decide(s, mutedSecret, now))
    assertEquals(PushMutes.Decision.SILENT, SealedNotices.decide(s, quietContact, now))
    assertEquals(PushMutes.Decision.SHOW, SealedNotices.decide(s, emptyMap(), now))
  }

  @Test fun eachOneCountsAndOnlyTheFirstInTheWindowRings() {
    SealedNotices.show(app, sealed("bob@x"))
    var n = chat("ann@x", "bob@x")!!
    assertEquals(PushNotices.newMessages(1), text(n))
    assertEquals("bob", title(n))
    SealedNotices.show(app, sealed("bob@x"))
    n = chat("ann@x", "bob@x")!!
    assertEquals(PushNotices.newMessages(2), text(n))
    // Never the words: there are none to show.
    assertNull(NotificationCompatLines.of(n))
    // Read (withdrawn): counted from one again.
    ShellNotifications.withdraw(app, "ann@x\u001fbob@x")
    SealedNotices.show(app, sealed("bob@x"))
    assertEquals(PushNotices.newMessages(1), text(chat("ann@x", "bob@x")!!))
  }

  /** Issue #271: told as unreadable while alone, counted beside readable ones whichever came first, before the lock too. */
  @Test fun aMessageThisDeviceCannotReadIsSaidSoAloneAndCountedBesideOthers() {
    val dark = { sealed("bob@x").put("unreadable", "not_for_us") }
    val words = NoticeWords.current.unreadable()
    val said = { text(chat("ann@x", "bob@x")!!) }
    SealedNotices.show(app, dark())
    assertEquals(words, said())
    SealedNotices.show(app, sealed("bob@x"))
    assertEquals(PushNotices.newMessages(2), said())
    ShellNotifications.withdraw(app, "ann@x\u001fbob@x")
    SealedNotices.show(app, sealed("bob@x"))
    SealedNotices.show(app, dark())
    assertEquals(PushNotices.newMessages(2), said())
    // Two read before the lock and still shown: three wait.
    ShellNotifications.present()
    ShellNotifications.withdraw(app, "ann@x\u001fbob@x")
    ShellNotifications.showMessage(app, "ann@x\u001fbob@x", "Bob", "two", "ann@x", "bob@x", unread = 2)
    ShellNotifications.sealAll(app)
    SealedNotices.show(app, dark())
    assertEquals(PushNotices.newMessages(3), said())
    ShellNotifications.present()
    // A push's "3 new messages" showing keeps its number.
    ShellNotifications.withdraw(app, "ann@x\u001fbob@x")
    ShellNotifications.showSealed(app, "ann@x\u001fbob@x", "Bob", PushNotices.newMessages(3), "ann@x", "bob@x", 3)
    SealedNotices.show(app, dark())
    assertEquals(PushNotices.newMessages(3), said())
  }

  @Test fun aChatReadOnAnotherDeviceLosesItsNoticeAndCountsFromOneAgain() {
    // Not hundreds of notices from alice's chat, answered on the desktop
    // while the phone's call tier counted every
    // message since the process heard the first.
    CallsShell.get(app)
    MainActivity.inFront = false
    repeat(5) { NativeCalls.onCallEvent(NativeCalls.SEALED, sealed("alice@x").toString()) }
    NativeCalls.onCallEvent(NativeCalls.SEALED, sealed("bob@x").toString())
    shadowOf(Looper.getMainLooper()).idle()
    assertEquals(PushNotices.newMessages(5), text(chat("ann@x", "alice@x")!!))
    // The desktop answered (a sent carbon): libtacky's notify <SealedRead>.
    NativeCalls.onCallEvent(NativeCalls.SEALED_READ, JSONObject().put("acc", "ann@x").put("chat", "Alice@X").put("timestamp", 2).toString())
    shadowOf(Looper.getMainLooper()).idle()
    assertNull(chat("ann@x", "alice@x"))
    assertNotNull(chat("ann@x", "bob@x"))
    // alice writes again: one new message, not six.
    NativeCalls.onCallEvent(NativeCalls.SEALED, sealed("alice@x").toString())
    shadowOf(Looper.getMainLooper()).idle()
    assertEquals(PushNotices.newMessages(1), text(chat("ann@x", "alice@x")!!))
    // A full session's message <OwnRead> (the page paused) does the same, by `jid`.
    NativeCalls.onCallEvent(NativeCalls.OWN_READ, JSONObject().put("acc", "ann@x").put("jid", "bob@x").put("timestamp", 3).toString())
    shadowOf(Looper.getMainLooper()).idle()
    assertNull(chat("ann@x", "bob@x"))
    // Junk, or a read naming no chat, withdraws nothing.
    NativeCalls.onCallEvent(NativeCalls.SEALED_READ, "not json")
    NativeCalls.onCallEvent(NativeCalls.SEALED_READ, JSONObject().put("acc", "ann@x").toString())
    shadowOf(Looper.getMainLooper()).idle()
    assertNotNull(chat("ann@x", "alice@x"))
  }

  @Test fun aLockCountsFromTheLockNotFromTheLockBefore() {
    // Not "32 new messages" where 2 were new. Locked,
    // bob writes 3; unlocked, the messages read show his 3 unread; locked
    // again, he writes 1: 4 new messages, not the first lock's 3 counted
    // again on top of the notice's 3.
    repeat(3) { SealedNotices.show(app, sealed("bob@x")) }
    assertEquals(PushNotices.newMessages(3), text(chat("ann@x", "bob@x")!!))
    ShellNotifications.present()
    ShellNotifications.showMessage(app, "ann@x\u001fbob@x", "Bob", "three", "ann@x", "bob@x", unread = 3)
    ShellNotifications.sealAll(app)
    assertEquals(PushNotices.newMessages(3), text(chat("ann@x", "bob@x")!!))
    SealedNotices.show(app, sealed("bob@x"))
    assertEquals(PushNotices.newMessages(4), text(chat("ann@x", "bob@x")!!))
    SealedNotices.show(app, sealed("bob@x"))
    assertEquals(PushNotices.newMessages(5), text(chat("ann@x", "bob@x")!!))
    ShellNotifications.present()
  }

  @Test fun aPushSummaryShowingKeepsItsNameAndItsCount() {
    // The push's summary of the same message came first: the notice keeps
    // its count (the larger), and the name it showed.
    ShellNotifications.showSealed(app, "ann@x\u001fbob@x", "Bob", PushNotices.newMessages(3), "ann@x", "bob@x", 3)
    SealedNotices.show(app, sealed("bob@x"))
    val n = chat("ann@x", "bob@x")!!
    assertEquals("Bob", title(n))
    assertEquals(PushNotices.newMessages(3), text(n))
  }

  @Test fun aRoomsMessageAndAMutedChatShowNothing() {
    PushMutes.save(app, "ann@x", JSONArray().put(JSONObject().put("jid", "bob@x")).toString())
    SealedNotices.show(app, sealed("room@muc.x", "groupchat", "mira"))
    SealedNotices.show(app, sealed("bob@x"))
    assertNull(chat("ann@x", "room@muc.x"))
    assertNull(chat("ann@x", "bob@x"))
  }

  @Test fun theBackendsFrameIsShownOutOfSightOnly() {
    CallsShell.get(app)
    MainActivity.inFront = true
    NativeCalls.onCallEvent(NativeCalls.SEALED, sealed("bob@x").toString())
    shadowOf(Looper.getMainLooper()).idle()
    assertNull(chat("ann@x", "bob@x"))
    MainActivity.inFront = false
    NativeCalls.onCallEvent(NativeCalls.SEALED, sealed("bob@x").toString())
    shadowOf(Looper.getMainLooper()).idle()
    assertNotNull(chat("ann@x", "bob@x"))
    // Junk is dropped quietly.
    NativeCalls.onCallEvent(NativeCalls.SEALED, "not json")
    shadowOf(Looper.getMainLooper()).idle()
  }

  private fun sealedArgs(chat: String, kind: String = "chat", nick: String = "") =
    JSONObject().put("acc", "ann@x").put("chat", chat).put("nick", nick).put("kind", kind)

  @Test fun aRoomsNoticeOpensTheRoomAndAPrivateMessageItsNickNeverThe1to1() {
    assertEquals("room@muc.x?join", SealedNotices.parse(sealedArgs("room@muc.x", kind = "groupchat", nick = "carol"))!!.opens)
    assertEquals("room@muc.x/carol", SealedNotices.parse(sealedArgs("room@muc.x", kind = "pm", nick = "carol"))!!.opens)
    assertEquals("room@muc.x/carol", SealedNotices.parse(sealedArgs("room@muc.x/carol", kind = "pm", nick = "carol"))!!.opens)
    assertEquals("bob@x", SealedNotices.parse(sealedArgs("bob@x"))!!.opens)
    // the key stays the bare address's
    assertEquals("ann@x\u001froom@muc.x", SealedNotices.parse(sealedArgs("room@muc.x", kind = "pm", nick = "carol"))!!.key)
  }
}

/** A notice's MessagingStyle lines, or null for a notice with none. */
private object NotificationCompatLines {
  fun of(n: Notification): List<String>? =
    androidx.core.app.NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(n)?.messages?.map { it.text.toString() }?.ifEmpty { null }
}
