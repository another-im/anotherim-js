package im.another.messenger

import android.app.Notification
import android.graphics.Bitmap
import android.graphics.Color
import androidx.core.app.NotificationCompat
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.Base64

/*
 * A contact's notice reads the same whoever tells it: the page, the call
 * tier behind the lock, or a process a push started (ChatFaces). The owner,
 * 2026-12-30: "tlasol" with the picture from the running app, "tlasol
 * (tlasol@another.im)" without one by a push. And a stranger, whatever they
 * call themselves, still stands with their address.
 */
@RunWith(RobolectricTestRunner::class)
class ChatFacesTest {
  private val app get() = Robo.app
  private val ann = "ann@x"
  private val bob = "bob@x"
  private val key = PushNotices.keyOf(ann, bob)
  private val file get() = File(app.noBackupFilesDir, ChatFaces.FILE)

  @Before fun setUp() {
    FakeAndroidKeyStore.install()
    Robo.reset()
    Robo.grantNotifications()
    // The phone keeps the store's key, as after "Create a PIN".
    k1.writeBytes(byteArrayOf(1))
  }

  private val k1 get() = File(app.noBackupFilesDir, "store-key.sealed")

  @After fun tearDown() {
    ChatFaces.restartedForTest()
    ChatFaces.forget(app, "")
    k1.delete()
    FakeAndroidKeyStore.uninstall()
  }

  /** The page's list of recent chats (state/shell-shortcuts.ts), "+" for a picture. */
  private fun page(vararg chats: Pair<String, String>, acc: String = ann, picture: String = ChatShortcutsTest.PNG) {
    val a = JSONArray()
    for ((jid, name) in chats) a.put(JSONObject().put("acc", acc).put("jid", jid).put("name", name).put("avatar", picture))
    ChatShortcuts.publish(app, a.toString())
    ChatFaces.drain()
  }

  /** The process is gone, and a push starts another. */
  private fun newProcess() {
    ChatFaces.restartedForTest()
    ChatShortcuts.forget()
  }

  /** A push of `jid`'s message as push_notice.rs titles it. */
  private fun push(jid: String, name: String, id: String = "m1", acc: String = ann) =
    ShellNotifications.showSealed(app, PushNotices.keyOf(acc, jid), NoticeWho.title(name, NoticeWho.address(jid)), PushNotices.newMessages(1), acc, jid, 1, ids = listOf(id))

  private fun title(n: Notification) = n.extras.getCharSequence(Notification.EXTRA_TITLE).toString()

  private fun shown(jid: String, acc: String = ann) = Robo.chat(PushNotices.keyOf(acc, jid))!!

  @Test fun aPushToAColdProcessNamesAContactAsTheAppDoesWithThePicture() {
    page(bob to "Bobby")
    newProcess()
    push(bob, "bob the server's")
    assertEquals("Bobby", title(shown(bob)))
    assertNotNull("the picture", shown(bob).getLargeIcon())
    val public = shown(bob).publicVersion
    assertEquals("Bobby", title(public))
    assertNull("a phone that hides private content shows no picture", public.getLargeIcon())
  }

  @Test fun soDoesTheCallTierBehindTheLockWithAndWithoutANameInTheMessage() {
    page(bob to "Bobby", "cat@x" to "cat")
    ShellNotifications.sealAll(app)
    fun sealed(jid: String, name: String) = SealedNotices.show(app, JSONObject().put("acc", ann).put("chat", jid).put("kind", "chat").put("name", name).put("id", "s-$jid"))
    sealed(bob, "whatever he says")
    assertEquals("Bobby", title(shown(bob)))
    assertNotNull(shown(bob).getLargeIcon())
    newProcess()
    sealed("cat@x", "")
    assertEquals("cat", title(shown("cat@x")))
    assertNotNull(shown("cat@x").getLargeIcon())
  }

  @Test fun theWordsReplaceItUnderTheSameName() {
    page(bob to "Bobby")
    newProcess()
    push(bob, "")
    ShellNotifications.showMessage(app, key, "Bobby", "hello", ann, bob, unread = 1, ids = listOf("m1"))
    assertEquals(1, Robo.nm.activeNotifications.size)
    val n = shown(bob)
    assertEquals("Bobby", title(n))
    assertEquals(NotificationCompat.GROUP_ALERT_SUMMARY, NotificationCompat.getGroupAlertBehavior(n))
    // In a process that never had the page: the conversation with the kept picture.
    val said = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(n)!!.messages.single()
    assertEquals("hello", said.text)
    assertNotNull(said.person!!.icon)
  }

  @Test fun aStrangerIsNeverShownByANameAlone() {
    // The app lists them with the address, as it must.
    page(bob to "Bobby", "bobby@evil.x" to "Bobby (bobby@evil.x)", "5550@tg.x" to "Bobby (Telegram)")
    newProcess()
    for (jid in listOf("bobby@evil.x", "5550@tg.x", "never.seen@evil.x")) {
      push(jid, "Bobby")
      assertEquals("Bobby (${NoticeWho.address(jid)})", title(shown(jid)))
      assertNull(shown(jid).getLargeIcon())
    }
    // The contact's own address on another account of ours is not that contact.
    push(bob, "Bobby", acc = "eve@x")
    assertEquals("Bobby (bob@x)", title(shown(bob, "eve@x")))
  }

  @Test fun whoIsNoContactAnyMoreIsNamedByTheAddressAgain() {
    page(bob to "Bobby", "cat@x" to "Cat", "dan@x" to "Dan", "eli@x" to "Eli")
    // The page says so itself ...
    page(bob to "Bobby (bob@x)")
    // ... or the backend's list: not in the roster, not there, renamed.
    ChatFaces.checked(app, ann, mapOf("cat@x" to PushConnect.Chat("Cat", false, stranger = true), "eli@x" to PushConnect.Chat("Elias", false, contact = true)))
    ChatFaces.drain()
    newProcess()
    assertEquals(listOf("", "", "", "Elias"), listOf(bob, "cat@x", "dan@x", "eli@x").map { ChatFaces.nameOf(app, PushNotices.keyOf(ann, it)) })
    // An empty list is one not known, not one with nobody.
    ChatFaces.checked(app, ann, emptyMap())
    ChatFaces.drain()
    assertEquals("Elias", ChatFaces.nameOf(app, PushNotices.keyOf(ann, "eli@x")))
  }

  /** The backend's chat list from here on. */
  private fun rows(vararg rows: JSONObject) {
    NativeFake.reply = { m, meth, _ -> if ("$m $meth" == "chatlist get") JSONObject().put("ok", JSONArray(rows.toList())).toString() else "{\"ok\":null}" }
  }

  private fun row(jid: String, name: String, source: String = "roster", nameSource: String = "roster") =
    JSONObject().put("jid", jid).put("name", name).put("source", source).put("name_source", nameSource)

  @Test fun aContactRemovedInTheAppIsNamedByTheAddressByTheNextPush() {
    for (told in listOf("the list the chat left", "the app leaving the screen", "the store opened")) {
      rows(row(bob, "Bobby"), row("cat@x", "Cat"))
      page(bob to "Bobby", "cat@x" to "Cat")
      rows(row(bob, bob, source = "", nameSource = ""), row("cat@x", "Cat"))
      when (told) {
        "the list the chat left" -> page("cat@x" to "Cat")
        "the app leaving the screen" -> ChatFaces.check(app)
        else -> ChatFaces.opened(app, "unlocked")
      }
      ChatFaces.drain()
      newProcess()
      push(bob, "Bobby", told)
      assertEquals(told, "Bobby (bob@x)", title(shown(bob)))
      assertNull(told, shown(bob).getLargeIcon())
      assertEquals(told, "Cat", ChatFaces.nameOf(app, PushNotices.keyOf(ann, "cat@x")))
      Robo.nm.cancelAll()
    }
    // The only one there was.
    rows(row(bob, "Bobby"))
    page(bob to "Bobby")
    rows()
    page()
    assertEquals("", ChatFaces.nameOf(app, key))
  }

  @Test fun theActivityLeavingTheScreenAsksForEveryAccountThatHasNames() {
    page(bob to "Bobby")
    page(bob to "Bob", acc = "Eve@x")
    rows()
    Shell().controller.pause().stop()
    ChatFaces.drain()
    assertEquals(setOf("ann@x", "Eve@x"), NativeFake.requests.filter { it.startsWith("chatlist get") }.map { JSONObject(it.removePrefix("chatlist get ")).getString("acc") }.toSet())
    assertEquals("", ChatFaces.nameOf(app, key))
  }

  @Test fun closedMessagesAnswerNothingAndNobodyIsForgottenForIt() {
    page(bob to "Bobby")
    NativeFake.reply = { _, _, _ -> "{\"error\":\"storage is locked\"}" }
    page()
    ChatFaces.check(app)
    ChatFaces.drain()
    newProcess()
    assertEquals("Bobby", ChatFaces.nameOf(app, key))
  }

  @Test fun aNameTheirOwnMessageBroughtNeverTakesTheContactsPlace() {
    val chats = { r: JSONObject -> PushConnect.chats(JSONArray().put(r)) }
    page("kati@x" to "kati")
    ChatFaces.checked(app, ann, chats(row("kati@x", "Mom", nameSource = "carried")))
    ChatFaces.drain()
    newProcess()
    push("kati@x", "Mom")
    assertEquals("Mom (kati@x)", title(shown("kati@x")))
    assertNull(shown("kati@x").getLargeIcon())
    // Behind a gateway the page shows such a name alone, and says so.
    page("5550@tg.x" to "Ivan")
    ChatFaces.checked(app, ann, chats(row("5550@tg.x", "Ivan", nameSource = "carried")))
    ChatFaces.drain()
    assertEquals("Ivan", ChatFaces.nameOf(app, PushNotices.keyOf(ann, "5550@tg.x")))
    // The nick a contact publishes stands alone in the page too.
    ChatFaces.checked(app, ann, chats(row("5550@tg.x", "Ivan P.", nameSource = "pep")))
    ChatFaces.drain()
    assertEquals("Ivan P.", ChatFaces.nameOf(app, PushNotices.keyOf(ann, "5550@tg.x")))
  }

  /** The title of `jid`'s notice with words (the app in the background), then without (locked, a push). */
  private fun both(jid: String, r: JSONObject, said: String): Pair<String, String> {
    val chats = PushConnect.chats(JSONArray().put(r))
    ChatFaces.checked(app, ann, chats)
    ChatFaces.drain()
    ShellNotifications.sealAll(app)
    Robo.nm.cancelAll()
    LiveNotices.post(app, JSONObject().put("acc", ann).put("jid", jid).put("nick", said).put("body", "hi").put("message_id", "w-$jid$said"), chats, 1L)
    val words = title(shown(jid))
    Robo.nm.cancelAll()
    newProcess()
    push(jid, said, "p-$jid$said")
    return words to title(shown(jid))
  }

  @Test fun aContactHasOneNameWithTheScreenLockedAndNot() {
    // The nick of their messages is their address's short form: as the app calls a contact without a name.
    assertEquals("tlasol" to "tlasol", both("tlasol@server.tld", row("tlasol@server.tld", "tlasol", nameSource = "carried"), "tlasol"))
    // Any other is their own word: with the address in both.
    assertEquals("Mom (kati@x)" to "Mom (kati@x)", both("kati@x", row("kati@x", "Mom", nameSource = "carried"), "Mom"))
    // Where the page vouches for it (a gateway), alone in both.
    page("5550@tg.x" to "Ivan")
    assertEquals("Ivan" to "Ivan", both("5550@tg.x", row("5550@tg.x", "Ivan", nameSource = "carried"), "Ivan"))
    // Never on the page's list: named, publishing a nick, without a name.
    assertEquals("Dan D" to "Dan D", both("dan@x", row("dan@x", "Dan D"), "dd"))
    assertEquals("Eli" to "Eli", both("eli@x", row("eli@x", "Eli", nameSource = "pep"), "Eli"))
    assertEquals("cat" to "cat", both("cat@x", row("cat@x", "", nameSource = ""), "Kitty"))
    // A stranger, by the very same nick: with the address.
    assertEquals("tlasol (tlasol@evil.x)" to "tlasol (tlasol@evil.x)", both("tlasol@evil.x", row("tlasol@evil.x", "tlasol", source = "", nameSource = "carried"), "tlasol"))
  }

  @Test fun theSessionComingUpBringsTheContactsThePageDidNotList() {
    rows(row(bob, "Bobby"))
    ChatFaces.opened(app, "unlocked", ann)
    ChatFaces.drain()
    assertEquals("Bobby", ChatFaces.nameOf(app, key))
    ChatFaces.forget(app, "")
    // Beside a store that opens only with a passphrase: nothing.
    k1.delete()
    NativeFake.reply = { _, m, _ -> if (m == "status") "{\"ok\":\"unlocked\"}" else JSONObject().put("ok", JSONArray().put(row(bob, "Bobby"))).toString() }
    ChatFaces.check(app, ann)
    ChatFaces.drain()
    assertEquals("", ChatFaces.nameOf(app, key))
    assertFalse(file.exists())
  }

  @Test fun thePagesChatsAreNotPutOutByTheOthersAndTheLatestOfThoseComeFirst() {
    page(bob to "Bobby")
    val many = (1..ChatFaces.MAX + 5).associate { "c$it@x" to PushConnect.Chat("C $it", false, contact = true, last = it.toLong()) }
    ChatFaces.checked(app, ann, many + (bob to PushConnect.Chat("Bobby", false, contact = true)))
    ChatFaces.drain()
    newProcess()
    fun name(jid: String) = ChatFaces.nameOf(app, PushNotices.keyOf(ann, jid))
    assertEquals(listOf("Bobby", "C ${ChatFaces.MAX + 5}", "C 7", ""), listOf(name(bob), name("c${ChatFaces.MAX + 5}@x"), name("c7@x"), name("c6@x")))
    page("new@x" to "New")
    assertEquals(listOf("Bobby", "New", ""), listOf(name(bob), name("new@x"), name("c7@x")))
  }

  @Test fun aNameIsKnownOnlyWhereTheAppShowsItAlone() {
    for (t in listOf("", " ", "Bob (bob@x)", "Bob (Telegram)", "Bob (work)", "bob@x", "BOB@x", NoticeWho.title("", "bob@x"))) assertEquals(t, "", ChatFaces.known(t, "bob@x"))
    val long = "a.very.long.address.that.does.not.fit@some.long.domain.example.org"
    assertEquals("", ChatFaces.known(NoticeWho.title("", long), long))
    assertEquals("bob", ChatFaces.known("bob", "bob@x"))
    assertEquals("Bob (work) Smith", ChatFaces.known("Bob (work) Smith", "bob@x"))
  }

  @Test fun aRoomKeepsItsTitleAndSecretOrPrivateChatsAreNotKept() {
    val tg = "5550+e2e-12@tg.x"
    page("pond@muc.x?join" to "Duck pond", "pond@muc.x/eve" to "eve", tg to "Ivan", ann to "Saved messages")
    newProcess()
    val room = PushNotices.keyOf(ann, "pond@muc.x")
    ShellNotifications.showSealed(app, room, "eve · Duck pond", "1 new message", ann, "pond@muc.x?join", 1, ids = listOf("r1"))
    assertEquals("eve · Duck pond", title(Robo.chat(room)!!))
    assertNotNull(Robo.chat(room)!!.getLargeIcon())
    // A one-to-one message from a room's address is no room's word.
    assertEquals("pond@muc.x", ChatFaces.titled(app, room, "pond@muc.x", "pond@muc.x"))
    for (jid in listOf("pond@muc.x/eve", tg, ann)) assertNull(jid, ChatFaces.picture(PushNotices.keyOf(ann, jid)))
    assertEquals("", ChatFaces.nameOf(app, PushNotices.keyOf(ann, tg)))
    SealedNotices.show(app, JSONObject().put("acc", ann).put("chat", "bob@x/phone").put("kind", "secret").put("id", "o1"))
    assertEquals(SealedNotices.SECRET_TITLE, title(shown("bob@x/phone")))
    assertNull(shown("bob@x/phone").getLargeIcon())
  }

  @Test fun aMissedCallInAColdProcessNamesTheContact() {
    page(bob to "Bobby")
    newProcess()
    MissedCalls.rang(app, ann, bob, "sid1")
    val n = Robo.nm.activeNotifications.single { it.id == NoticeIds.MISSED_ID }.notification
    assertEquals("Bobby", title(n))
  }

  @Test fun nothingIsOnTheDiskInClear() {
    page(bob to "Bobby Unmistakable")
    assertTrue(file.isFile)
    val all = File(app.applicationInfo.dataDir).walkTopDown().filter { it.isFile }.toList() + file
    // The shortcuts themselves are the system's, as before.
    for (f in all) for (word in listOf("Unmistakable", bob)) assertFalse("$word in $f", String(f.readBytes(), Charsets.ISO_8859_1).contains(word))
    val spec = FakeAndroidKeyStore.specs[ChatFaces.KeystoreSealer.ALIAS]!!
    assertFalse("a push behind the lock reads it", spec.isUserAuthenticationRequired || spec.isUnlockedDeviceRequired)
  }

  @Test fun aFileThatDoesNotOpenIsTakenAwayAndTheAddressShown() {
    page(bob to "Bobby")
    newProcess()
    FakeAndroidKeyStore.entries.remove(ChatFaces.KeystoreSealer.ALIAS)
    push(bob, "Bobby")
    assertEquals("Bobby (bob@x)", title(shown(bob)))
    assertFalse(file.exists())
    page(bob to "Bobby")
    newProcess()
    file.writeBytes(file.readBytes().also { it[it.size - 1] = (it[it.size - 1] + 1).toByte() })
    assertEquals("", ChatFaces.nameOf(app, key))
    assertFalse(file.exists())
    for (junk in listOf(ByteArray(0), byteArrayOf(1, 0, 90, 4), byteArrayOf(9, 9, 9, 9, 9))) {
      newProcess()
      file.writeBytes(junk)
      assertEquals("", ChatFaces.nameOf(app, key))
      assertFalse("${junk.size}", file.exists())
    }
  }

  @Test fun aKeystoreThatDoesNotAnswerForAMomentLosesNothing() {
    page(bob to "Bobby")
    newProcess()
    FakeAndroidKeyStore.failNextLoad = java.security.KeyStoreException("busy")
    push(bob, "Bobby")
    assertEquals("Bobby (bob@x)", title(shown(bob)))
    assertTrue(file.isFile)
    push(bob, "Bobby", "m2")
    assertEquals("Bobby", title(shown(bob)))
  }

  @Test fun itGoesWithTheAccountAndWithTheStore() {
    page(bob to "Bobby")
    page(bob to "Bob of Eve", acc = "eve@x")
    Leaving.account(app, "Ann@x")
    newProcess()
    assertEquals("", ChatFaces.nameOf(app, key))
    assertEquals("Bob of Eve", ChatFaces.nameOf(app, PushNotices.keyOf("eve@x", bob)))
    // The removed account's names went from the disk with the memory gone too.
    newProcess()
    Leaving.account(app, "eve@x")
    assertFalse(file.exists())
    page(bob to "Bobby")
    Leaving.everyone(app)
    assertFalse(file.exists())
    assertNull(FakeAndroidKeyStore.entries[ChatFaces.KeystoreSealer.ALIAS])
  }

  @Test fun aStoreThatOpensOnlyWithAPassphraseHasNothingKeptBesideIt() {
    page(bob to "Bobby")
    // "Unlock with this device" turned off.
    assertEquals("", DeviceUnlock.turnOff(app) { _, _, _ -> "{\"ok\":null}" })
    assertFalse(file.exists())
    assertEquals("", ChatFaces.nameOf(app, key))
    var status = "\"unlocked\""
    NativeFake.reply = { _, m, _ -> if (m == "status") "{\"ok\":$status}" else "{\"ok\":null}" }
    page(bob to "Bobby")
    assertFalse(file.exists())
    push(bob, "Bobby")
    assertEquals("Bobby (bob@x)", title(shown(bob)))
    assertNull(shown(bob).getLargeIcon())
    // Nobody says what the store is: nothing is added.
    status = "null"
    page(bob to "Bobby")
    assertFalse(file.exists())
    // A plain store keeps no key either, and hides nothing.
    status = "\"plaintext\""
    page(bob to "Bobby")
    assertEquals("Bobby", ChatFaces.nameOf(app, key))
    // Given a passphrase since: gone as the store opens.
    ChatFaces.opened(app, "plaintext")
    assertTrue(file.exists())
    ChatFaces.opened(app, "unlocked")
    assertFalse(file.exists())
    assertEquals("", ChatFaces.nameOf(app, key))
  }

  @Test fun aListOnItsWayAsTheAccountGoesIsNotKept() {
    val held = java.util.concurrent.CountDownLatch(1)
    val begun = java.util.concurrent.CountDownLatch(1)
    val real = ChatFaces.KeystoreSealer
    ChatFaces.sealer = object : DeviceUnlock.Sealer by real {
      override fun seal(plain: ByteArray): ByteArray {
        begun.countDown()
        held.await()
        return real.seal(plain)
      }
    }
    ChatFaces.told(app, listOf(ChatFaces.Told(ChatShortcuts.Entry("eve@x", bob, "Bob"), "", null)))
    begun.await()
    // This one waits behind the write above, and the account goes meanwhile.
    ChatFaces.told(app, listOf(ChatFaces.Told(ChatShortcuts.Entry(ann, bob, "Bobby"), "", null)))
    val leaving = Thread { ChatFaces.forget(app, ann) }.apply { start() }
    while (leaving.state != Thread.State.BLOCKED && leaving.isAlive) Thread.sleep(5)
    held.countDown()
    leaving.join()
    ChatFaces.drain()
    assertEquals("", ChatFaces.nameOf(app, key))
    newProcess()
    assertEquals("", ChatFaces.nameOf(app, key))
    assertEquals("Bob", ChatFaces.nameOf(app, PushNotices.keyOf("eve@x", bob)))
  }

  @Test fun aPictureNotLoadedYetKeepsTheOneBeforeAndWhatIsKeptIsBounded() {
    page(bob to "Bobby")
    page(bob to "Bobby", picture = "")
    newProcess()
    ChatFaces.ready(app)
    assertNotNull(ChatFaces.picture(key))
    val big = Bitmap.createBitmap(200, 100, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.RED) }
    val png = ByteArrayOutputStream().also { big.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
    page(bob to "Bobby", picture = "data:image/png;base64," + Base64.getEncoder().encodeToString(png))
    newProcess()
    ChatFaces.ready(app)
    assertTrue(ChatFaces.picture(key)!!.let { maxOf(it.width, it.height) } <= ChatFaces.SIDE)
    for (i in 1..ChatFaces.MAX) page("c$i@x" to "C $i", picture = "")
    newProcess()
    assertEquals("the longest unnamed goes", "", ChatFaces.nameOf(app, key))
    assertEquals("C 1", ChatFaces.nameOf(app, PushNotices.keyOf(ann, "c1@x")))
    assertEquals("C ${ChatFaces.MAX}", ChatFaces.nameOf(app, PushNotices.keyOf(ann, "c${ChatFaces.MAX}@x")))
  }
}
