package im.another.messenger

import android.app.Notification
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/*
 * The owner, 2026-12-21 (Android gms, 0.10.3): a Telegram contact's message
 * (through a gateway, 5550001234@telegram.example.org) on a locked phone came up
 * titled "5550001234"; swiped away, it came back after the unlock with the
 * contact's name and the text.
 *
 * Locked, the messages' tier is shut and the call tier's session takes the
 * message first: libtacky's `notify <Sealed>` (its ids: the gateway's own
 * id, no origin-id, and our archive's stanza-id), which knows no roster
 * name. The push for the same message (mod_apush names the sender by the
 * roster or the message's XEP-0172 <nick/>) comes after it, through FCM,
 * and was dropped as told of already, its name with it. At the unlock the
 * rebuilt client tells the message again (`notify <Notify>`, same ids); the
 * shell knew the sealed notice's ids as the live session's, which
 * showMessage does not look at, so only the stamps kept the two apart.
 */
@RunWith(RobolectricTestRunner::class)
class GatewayLockNoticeTest {
  private val app get() = Robo.app
  private val tg = "5550001234@telegram.x"
  private val key = "ann@x\u001f$tg"
  private val ids = listOf("tg-5550001234-77", "S77")
  private var now = 0L

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
    now = System.currentTimeMillis()
    ShellNotifications.clock = { now }
  }

  private fun title(n: Notification) = n.extras.getCharSequence(Notification.EXTRA_TITLE).toString()

  private fun quiet(n: Notification) = NotificationCompat.getGroupAlertBehavior(n) == NotificationCompat.GROUP_ALERT_SUMMARY

  /** The call tier's frame, as libtacky 1.4.2 writes it (no `name`) or 1.5.0 (`name`). */
  private fun sealed(name: String? = null): JSONObject {
    val o = JSONObject().put("acc", "ann@x").put("chat", tg).put("nick", "").put("kind", "chat").put("encrypted", false)
      .put("timestamp", now * 1000).put("silent", false).put("id", ids[0]).put("server_id", ids[1])
    if (name != null) o.put("name", name)
    return o
  }

  /** The push for it, as PushServiceImpl shows it: mod_apush named the sender by the message's <nick/>. */
  private fun push() = ShellNotifications.showSealed(app, key, "Ivan Petrov", PushNotices.newMessages(1), "ann@x", tg, 1, ids = ids, t = now)

  /** The unlock's `notify <Notify>` for the same message, through the bridge. */
  private fun unlockTells(ts: Long) =
    ShellNotifications.showMessage(app, key, "Ivan Petrov", "hello", "ann@x", tg, unread = 1, ids = ids, ts = ts)

  @Test fun theSealedNoticeTakesTheNameOfThePushThatCameAfterIt() {
    ShellNotifications.sealAll(app, forLock = true)
    SealedNotices.show(app, sealed(), now)
    assertEquals("5550001234@telegram.x", title(Robo.chat(key)!!))
    now += 2_000
    assertFalse("told of already: not posted again", push())
    val n = Robo.chat(key)!!
    assertEquals("Ivan Petrov", title(n))
    assertTrue("renamed quietly", quiet(n))
  }

  @Test fun aNameTheNoticeHasIsKeptAndAReadableNoticeIsNotRenamed() {
    ShellNotifications.sealAll(app, forLock = true)
    SealedNotices.show(app, sealed(name = "Ivan"), now)
    now += 2_000
    push()
    // the address beside the name nobody vouched for (NL3)
    assertEquals("Ivan (5550001234@telegram.x)", title(Robo.chat(key)!!))
    assertNull(ChatNotices.named(ChatNotices.Notice(key, "ann@x", tg, "5550001234", listOf(ChatNotices.Line("", "hi", now)), 1, 0, "", now), "Ivan Petrov", now))
  }

  @Test fun aMailContactsNoticeTakesTheNameWhetherItsAddressWasTitledEscapedOrNot() {
    val jid = "bob\\40example.org@mail.x"
    fun shown(title: String) = ChatNotices.Notice("ann@x\u001f$jid", "ann@x", jid, title, emptyList(), 0, 1, "", now)
    // titled now, and by versions that showed the local part alone
    for (t in listOf("bob@example.org@mail.x", "bob@example.org", "bob\\40example.org")) assertEquals("Bob", ChatNotices.named(shown(t), "Bob", now)?.title)
    assertNull("a name it has stays", ChatNotices.named(shown("Bobby"), "Bob", now))
  }

  @Test fun theCallTiersNoticeSwipedAwayIsNotPutBackByTheUnlockWhateverTheStamp() {
    ShellNotifications.sealAll(app, forLock = true)
    val sent = now
    SealedNotices.show(app, sealed(name = "Ivan Petrov"), now)
    assertEquals("Ivan Petrov (5550001234@telegram.x)", title(Robo.chat(key)!!))
    Robo.nm.cancelAll()
    now += 120_000
    ShellNotifications.present()
    // A stamp past the notice's time by more than NoticeMarks' skew (a phone
    // clock behind the server's, a copy filed by its archive stamp): the ids
    // are the same message's.
    unlockTells(sent + 30_000)
    assertNull(Robo.chat(key))
  }

  @Test fun theCallTiersNoticeStillShowingGetsItsWordsQuietlyAtTheUnlock() {
    ShellNotifications.sealAll(app, forLock = true)
    val sent = now
    SealedNotices.show(app, sealed(name = "Ivan Petrov"), now)
    now += 120_000
    ShellNotifications.present()
    unlockTells(sent + 30_000)
    val n = Robo.chat(key)!!
    assertEquals(listOf("hello"), NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(n)?.messages?.map { it.text.toString() })
    assertTrue(quiet(n))
  }
}
