package im.another.messenger

import android.content.Intent
import androidx.core.content.pm.ShortcutManagerCompat
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/*
 * The chats as the system's conversations (ChatShortcuts): the page's recent chats as long-lived shortcuts in
 * the share sheet's category, the stale ones removed, every one gone while
 * the messages are locked and back at the person's return, and a direct
 * share's shortcut read back as its chat.
 */
@RunWith(RobolectricTestRunner::class)
class ChatShortcutsTest {
  companion object {
    /** A 2×2 PNG as the page's avatars come: a `data:` URL. */
    const val PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEUlEQVR4nGP4z8AARGDiPwMAHfAD/aAzCYkAAAAASUVORK5CYII="
  }

  private val app get() = Robo.app

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
  }

  private fun ids() = ShortcutManagerCompat.getDynamicShortcuts(app).map { it.id }.toSet()

  private fun list(vararg chats: Pair<String, String>) =
    chats.joinToString(",", "[", "]") { (jid, name) -> """{"acc":"ann@x","jid":"$jid","name":"$name","avatar":"${if (jid == "bob@x") PNG else ""}"}""" }

  @Test fun anIdIsTheChatsKeyEscapedAndReadsBack() {
    val id = ChatShortcuts.idOf("ann@x\u001froom@muc.x?join")
    // No control character for the system's XML; the room's ?join dropped as the notice's key drops it.
    assertTrue(id.none { it < ' ' })
    assertEquals(ChatShortcuts.idOf("ann@x\u001fRoom@muc.x"), id)
    assertEquals("ann@x\u001froom@muc.x", ChatShortcuts.keyOf(id))
    assertNull(ChatShortcuts.keyOf("other"))
    assertNull(ChatShortcuts.keyOf("chat:nokey"))
    assertNull(ChatShortcuts.keyOf(null))
  }

  @Test fun thePagesListIsReadNewestFirstEachChatOnceAtMostEight() {
    val many = (1..12).joinToString(",", "[", "]") { """{"acc":"ann@x","jid":"c$it@x","name":""}""" }
    val parsed = ChatShortcuts.parse(many)
    assertEquals(ChatShortcuts.MAX, parsed.size)
    assertEquals("c1@x", parsed[0].name) // no name: the address
    val twice = ChatShortcuts.parse("""[{"acc":"ann@x","jid":"r@m?join","name":"R"},{"acc":"ann@x","jid":"R@m","name":"again"},{"jid":"x@y"},"junk"]""")
    assertEquals(listOf("r@m?join"), twice.map { it.jid })
    assertTrue(ChatShortcuts.parse("not json").isEmpty())
  }

  @Test fun aPictureIsReadOnlyFromABase64ImageDataUrl() {
    assertArrayEquals(byteArrayOf(1, 2, 3), ChatShortcuts.bytesOf("data:image/png;base64,AQID"))
    assertNull(ChatShortcuts.bytesOf("./icons/icon-192.png"))
    assertNull(ChatShortcuts.bytesOf("data:text/plain;base64,AQID"))
    assertNull(ChatShortcuts.bytesOf("data:image/png,AQID"))
    assertNull(ChatShortcuts.bytesOf("data:image/png;base64,***"))
    assertNotNull(ChatShortcuts.decode(PNG))
  }

  @Test fun theRecentChatsAreLongLivedShareTargetsThatOpenTheirChat() {
    ChatShortcuts.publish(app, list("bob@x" to "Bob", "room@muc.x?join" to "Room"))
    val all = ShortcutManagerCompat.getDynamicShortcuts(app).associateBy { it.id }
    val bob = all[ChatShortcuts.idOf("ann@x\u001fbob@x")]!!
    assertEquals("Bob", bob.shortLabel.toString())
    assertEquals(setOf(ChatShortcuts.SHARE_CATEGORY), bob.categories)
    assertEquals(0, bob.rank)
    assertEquals(ShellNotifications.ACTION_OPEN, bob.intent.action)
    assertEquals("bob@x", bob.intent.getStringExtra(ShellNotifications.EXTRA_JID))
    assertTrue(ShellIntents.trusted(app, bob.intent))
    // The room by its own JID, ?join and all, for the page to open.
    assertEquals("room@muc.x?join", all[ChatShortcuts.idOf("ann@x\u001froom@muc.x")]!!.intent.getStringExtra(ShellNotifications.EXTRA_JID))
    assertNotNull(ChatShortcuts.picture("ann@x\u001fbob@x"))
    // A new list: the chat it no longer names goes.
    ChatShortcuts.publish(app, list("mira@x" to "Mira", "bob@x" to "Bob"))
    assertEquals(setOf(ChatShortcuts.idOf("ann@x\u001fmira@x"), ChatShortcuts.idOf("ann@x\u001fbob@x")), ids())
  }

  @Test fun noneWhileTheMessagesAreLockedAndTheLastListBackAtTheReturn() {
    ChatShortcuts.publish(app, list("bob@x" to "Bob"))
    ChatShortcuts.drop(app)
    assertTrue(ids().isEmpty())
    // Neither the page's list nor a notice brings one back while locked.
    ChatShortcuts.publish(app, list("bob@x" to "Bob", "mira@x" to "Mira"))
    val n = ChatNotices.Notice("ann@x\u001fcid@x", "ann@x", "cid@x", "Cid", listOf(ChatNotices.Line("", "hi", 1)), 1, 0, "", 1)
    assertNull(ChatShortcuts.ensure(app, n))
    assertTrue(ids().isEmpty())
    ChatShortcuts.reopen(app)
    assertEquals(setOf(ChatShortcuts.idOf("ann@x\u001fbob@x"), ChatShortcuts.idOf("ann@x\u001fmira@x")), ids())
  }

  @Test fun aNoticesChatNotListedGetsAShortcutOfItsOwn() {
    val n = ChatNotices.Notice("ann@x\u001fcid@x", "ann@x", "cid@x", "Cid", listOf(ChatNotices.Line("", "hi", 1)), 1, 0, "", 1)
    val id = ChatShortcuts.ensure(app, n)
    assertEquals(ChatShortcuts.idOf("ann@x\u001fcid@x"), id)
    assertEquals(setOf(id), ids())
    // Once.
    assertEquals(id, ChatShortcuts.ensure(app, n))
  }

  @Test fun aDirectShareNamesItsChat() {
    ChatShortcuts.publish(app, list("room@muc.x?join" to "Room"))
    val id = ChatShortcuts.idOf("ann@x\u001froom@muc.x")
    assertEquals("ann@x" to "room@muc.x?join", ChatShortcuts.chatOf(app, id))
    assertEquals("ann@x" to "room@muc.x?join", ChatShortcuts.sharedTo(app, Intent(Intent.ACTION_SEND).putExtra(ShortcutManagerCompat.EXTRA_SHORTCUT_ID, id)))
    // One the system kept from an earlier process: read from the id itself.
    ChatShortcuts.forget()
    assertEquals("ann@x" to "room@muc.x", ChatShortcuts.chatOf(app, id))
    assertNull(ChatShortcuts.sharedTo(app, Intent(Intent.ACTION_SEND)))
    assertNull(ChatShortcuts.chatOf(app, "someone else's"))
  }

  @Test fun aDirectShareKeepsTheShortcutsAccount() {
    // The same contact on two accounts: the shortcut picked names its own account.
    ChatShortcuts.publish(app, """[{"acc":"ann@x","jid":"bob@y","name":"Bob"},{"acc":"cid@z","jid":"bob@y","name":"Bob"}]""")
    val viaCid = ChatShortcuts.idOf("cid@z\u001fbob@y")
    // The extra as the system's share sheet puts it on the intent.
    val intent = Intent(Intent.ACTION_SEND).putExtra("android.intent.extra.shortcut.ID", viaCid)
    assertEquals("cid@z" to "bob@y", ChatShortcuts.sharedTo(app, intent))
    assertEquals("ann@x" to "bob@y", ChatShortcuts.sharedTo(app, Intent(Intent.ACTION_SEND).putExtra(ShortcutManagerCompat.EXTRA_SHORTCUT_ID, ChatShortcuts.idOf("ann@x\u001fbob@y"))))
    // And still from the id alone in a fresh process.
    ChatShortcuts.forget()
    assertEquals("cid@z" to "bob@y", ChatShortcuts.sharedTo(app, intent))
  }

  @Test fun aLoggedOutAccountsShortcutsAndPicturesGoAndAnothersStay() {
    ChatShortcuts.publish(app, """[{"acc":"ann@x","jid":"bob@y","name":"Bob","avatar":"$PNG"},{"acc":"cid@z","jid":"bob@y","name":"Bob","avatar":"$PNG"}]""")
    ChatShortcuts.forgetAccount(app, "Ann@x")
    assertEquals(setOf(ChatShortcuts.idOf("cid@z\u001fbob@y")), ids())
    assertNull(ChatShortcuts.picture("ann@x\u001fbob@y"))
    assertNotNull(ChatShortcuts.picture("cid@z\u001fbob@y"))
    // Not published again at the person's return.
    ChatShortcuts.drop(app)
    ChatShortcuts.reopen(app)
    assertEquals(setOf(ChatShortcuts.idOf("cid@z\u001fbob@y")), ids())
  }

  @Test fun aDirectSharesChatGoesToThePageWithTheShare() {
    ChatShortcuts.publish(app, list("bob@x" to "Bob"))
    val to = ChatShortcuts.sharedTo(app, Intent(Intent.ACTION_SEND).putExtra(ShortcutManagerCompat.EXTRA_SHORTCUT_ID, ChatShortcuts.idOf("ann@x\u001fbob@x")))!!
    val share = ShareInbox.Share("s1", "hi", "", emptyList(), 0, to.first, to.second).toJson()
    assertEquals("ann@x", share.getString("acc"))
    assertEquals("bob@x", share.getString("jid"))
    // None named: neither key, the page asks.
    val none = ShareInbox.Share("s2", "hi", "", emptyList(), 0).toJson()
    assertFalse(none.has("acc") || none.has("jid"))
  }

  @Test fun aShareNamingAChatThatWasNeverPublishedGoesToThePicker() {
    // Any app can put an id on a share.
    ChatShortcuts.publish(app, list("bob@x" to "Bob"))
    val made = ChatShortcuts.idOf("ann@x\u001fmallory@x")
    assertNull(ChatShortcuts.chatOf(app, made))
    assertNull(ChatShortcuts.sharedTo(app, Intent(Intent.ACTION_SEND).putExtra(ShortcutManagerCompat.EXTRA_SHORTCUT_ID, made)))
    // Nor one that was, once it is gone with the lock.
    val bob = ChatShortcuts.idOf("ann@x\u001fbob@x")
    ChatShortcuts.drop(app)
    ChatShortcuts.forget()
    assertNull(ChatShortcuts.chatOf(app, bob))
  }

  @Test fun theSamePictureIsDecodedOnceAndANewOneReplacesIt() {
    // A-9: every notice brings the chat's picture.
    ChatShortcuts.remember("ann@x\u001fbob@x", PNG)
    val first = ChatShortcuts.picture("ann@x\u001fbob@x")
    assertNotNull(first)
    ChatShortcuts.remember("ann@x\u001fbob@x", PNG)
    assertTrue(first === ChatShortcuts.picture("ann@x\u001fbob@x"))
    // The page's list with the same picture: the same one still.
    ChatShortcuts.publish(app, list("bob@x" to "Bob"))
    assertTrue(first === ChatShortcuts.picture("ann@x\u001fbob@x"))
    val other = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
    ChatShortcuts.remember("ann@x\u001fbob@x", other)
    val second = ChatShortcuts.picture("ann@x\u001fbob@x")
    assertNotNull(second)
    assertFalse(first === second)
    // An empty one keeps what there is.
    ChatShortcuts.remember("ann@x\u001fbob@x", "")
    assertTrue(second === ChatShortcuts.picture("ann@x\u001fbob@x"))
  }

  @Test fun heldBackForAScreenOffTheSetStaysAndComesBackWithoutBeingPushedAgain() {
    // A-4: a screen off and on within the lock delay touches nothing.
    ChatShortcuts.publish(app, list("bob@x" to "Bob", "mira@x" to "Mira"))
    val before = ShortcutManagerCompat.getDynamicShortcuts(app).associateBy { it.id }
    ChatShortcuts.hold()
    assertEquals(before.keys, ids())
    // Held: a notice adds none meanwhile.
    val n = ChatNotices.Notice("ann@x\u001fcid@x", "ann@x", "cid@x", "Cid", listOf(ChatNotices.Line("", "hi", 1)), 1, 0, "", 1)
    assertNull(ChatShortcuts.ensure(app, n))
    ChatShortcuts.reopen(app)
    val after = ShortcutManagerCompat.getDynamicShortcuts(app).associateBy { it.id }
    assertEquals(before.keys, after.keys)
    // The same list again pushes nothing either.
    ChatShortcuts.publish(app, list("bob@x" to "Bob", "mira@x" to "Mira"))
    assertEquals(before.keys, ids())
    // A keyguard that locked meanwhile takes them all; the return brings them back.
    ChatShortcuts.hold()
    ChatShortcuts.keyguardLocked(app)
    assertTrue(ids().isEmpty())
    ChatShortcuts.reopen(app)
    assertEquals(before.keys, ids())
    // Not held (reopened): a keyguard seen locked takes nothing.
    ChatShortcuts.keyguardLocked(app)
    assertEquals(before.keys, ids())
  }
}
