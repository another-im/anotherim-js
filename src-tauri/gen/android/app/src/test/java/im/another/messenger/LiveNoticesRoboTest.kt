package im.another.messenger

import android.app.Notification
import android.content.Context
import android.os.Looper
import androidx.core.app.NotificationCompat
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.Shadows.shadowOf
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/*
 * The owner's phone, 2026-12-11 (Android gms): a 1:1 message came while the
 * app was out of sight, its own backend up (a push had woken it), the page
 * paused and reloaded at the next unlock: libtacky's `notify <Notify>` went
 * to the page alone and no notice ever showed. native_calls.rs now forwards
 * it as `notify.Notify`, and out of sight the shell posts it (LiveNotices).
 */
@RunWith(RobolectricTestRunner::class)
class LiveNoticesRoboTest {
  private val app get() = Robo.app
  private val bob = "ann@x\u001fbob@x"
  private var now = 0L
  private val list = JSONArray()
    .put(JSONObject().put("jid", "bob@x").put("name", "Bob").put("groupchat", false))
    .put(JSONObject().put("jid", "room@muc.x?join").put("name", "Room").put("groupchat", true))

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
    app.getSharedPreferences("push_mutes", Context.MODE_PRIVATE).edit().clear().commit()
    CallsShell.get(app)
    MainActivity.inFront = false
    // the app's own backend, its activity out of sight
    NativeFake.appUp = true
    now = System.currentTimeMillis()
    ShellNotifications.clock = { now }
    NativeFake.reply = { m, n, _ -> if ("$m $n" == "chatlist get") JSONObject().put("ok", list).toString() else "{\"ok\":null}" }
  }

  private fun chat(key: String): Notification? = Robo.chat(key)

  private fun quiet(n: Notification) = NotificationCompat.getGroupAlertBehavior(n) == NotificationCompat.GROUP_ALERT_SUMMARY

  private fun texts(n: Notification) = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(n)?.messages?.map { it.text.toString() }

  /** libtacky's `notify <Notify>` for ann@x, stamped `at` (ms; the wire's microseconds). */
  private fun notify(jid: String, body: String, at: Long = now - 1_000, nick: String = "bob", id: String = "m1") =
    JSONObject().put("acc", "ann@x").put("jid", jid).put("nick", nick).put("body", body).put("timestamp", at * 1000).put("unread", 1).put("id", id)

  /** The backend emits it; the worker tells it. */
  private fun tell(args: JSONObject) {
    NativeCalls.onCallEvent(NativeCalls.NOTIFY, args.toString())
    LiveNotices.drain()
  }

  private fun asked() = NativeFake.requests.count { it.startsWith("chatlist get") }

  @Test fun outOfSightTheShellPostsTheReadableNoticeUnderTheChatsName() {
    tell(notify("bob@x", "hi"))
    val n = chat(bob)
    assertNotNull("the message is told with the page asleep", n)
    assertEquals(listOf("hi"), texts(n!!))
    assertEquals("Bob", ShellNotifications.titleOf(app, bob))
    assertFalse(quiet(n))
    assertEquals(listOf("chatlist get {\"acc\":\"ann@x\"}"), NativeFake.requests.toList())
    // the next one: the list kept, not asked again; inside the repeat window it updates quietly
    now += 5_000
    tell(notify("bob@x", "there", at = now - 500, id = "m2"))
    assertEquals(listOf("hi", "there"), texts(chat(bob)!!))
    assertTrue(quiet(chat(bob)!!))
    assertEquals(1, asked())
    // a room's: under the room's name, the nick leading
    tell(notify("room@muc.x?join", "lunch?", nick = "mira", id = "r1"))
    assertEquals(listOf("lunch?"), texts(chat("ann@x\u001froom@muc.x")!!))
    assertEquals("Room", ShellNotifications.titleOf(app, "ann@x\u001froom@muc.x"))
    assertEquals(1, asked())
  }

  /**
   * The emulator, 2026-12-25: bob's older messages, told of before and still
   * unread, came first in a run's catch-up and took the ring of the new one,
   * which went up without a sound.
   */
  @Test fun anOlderUnreadMessageToldOfAlreadyDoesNotTakeTheNewOnesRing() {
    val old = notify("bob@x", "old")
    tell(old)
    assertFalse(quiet(chat(bob)!!))
    // swiped away, unread; later a push without content has a run, which tells of both
    androidx.core.app.NotificationManagerCompat.from(app).cancel(bob, NoticeIds.CHAT_ID)
    now += 120_000
    tell(old)
    assertNull("told of already", chat(bob))
    tell(notify("bob@x", "new", at = now - 500, id = "m2"))
    assertFalse("the new message rings", quiet(chat(bob)!!))
    // still one ring for a burst
    now += 5_000
    tell(notify("bob@x", "newer", at = now - 500, id = "m3"))
    assertTrue(quiet(chat(bob)!!))
  }

  /**
   * The emulator, 2026-12-25: a room's unread mention showing, sealed by the
   * screen lock; the next mention's run put its words back quietly with the
   * count at two, and the new one passed for rung: no sound.
   */
  @Test fun anOlderMessagePutBackQuietlyDoesNotCountTheNewOneAsRung() {
    val old = notify("bob@x", "old")
    tell(old)
    assertFalse(quiet(chat(bob)!!))
    ShellNotifications.sealAll(app)
    ShellNotifications.present() // the run's process is a new one
    now += 120_000
    tell(old.put("unread", 2))
    assertTrue("the old words back, quietly", quiet(chat(bob)!!))
    tell(notify("bob@x", "new", at = now - 500, id = "m2").put("unread", 2))
    assertEquals(listOf("old", "new"), texts(chat(bob)!!))
    assertFalse("the new message rings", quiet(chat(bob)!!))
    now += 5_000
    tell(notify("bob@x", "newer", at = now - 500, id = "m3").put("unread", 3))
    assertTrue("one ring for a burst", quiet(chat(bob)!!))
  }

  @Test fun aMessageToldOfAndRungComesBackQuietlyAfterTheUnlock() {
    val one = notify("bob@x", "one")
    val two = notify("bob@x", "two", at = now - 500, id = "m2").put("unread", 2)
    tell(one)
    tell(two)
    ShellNotifications.sealAll(app)
    ShellNotifications.present() // the run's process is a new one
    now += 120_000
    for (args in listOf(one.put("unread", 2), two)) {
      tell(args)
      assertTrue("told of and rung before: ${args.optString("body")}", quiet(chat(bob)!!))
    }
  }

  /** XEP-0491: an app's words are led by its name, and not told while that app is in front. */
  @Test fun anAppsWordsNameTheAppAndStayQuietWhileItIsInFront() {
    val your = { id: String -> notify("bob@x", "Your\nturn", id = id).put("app_id", "t1").put("unread", 0) }
    // the page's own instance id for ann@x, bob@x, t1 (webxdc.test.ts)
    AppHosts.front = "056f2cda156b03586269e5a6ffeac406"
    assertEquals(AppHosts.front, AppHosts.instanceOf("ann@x", "bob@x", "t1"))
    tell(your("a1"))
    assertNull(chat(bob))
    AppHosts.front = AppHosts.instanceOf("ann@x", "bob@x", "t2")
    tell(your("a2").put("app_name", "Chess"))
    AppHosts.front = ""
    assertEquals(listOf("Chess: Your turn"), texts(chat(bob)!!))
    now += 60_000
    tell(your("a3"))
    assertEquals(listOf("Chess: Your turn", "App: Your turn"), texts(chat(bob)!!))
    // the page, still running behind, tells the same one: neither a second line nor a second ring
    now += 60_000
    ShellNotifications.showMessage(app, bob, "Bob", "App: Your turn", "ann@x", "bob@x", ids = listOf("a3"))
    assertEquals(listOf("Chess: Your turn", "App: Your turn"), texts(chat(bob)!!))
    // no message to read up to: a read of the chat's older last message takes it
    ShellNotifications.readElsewhere(app, "ann@x", "bob@x", now - 3_600_000)
    assertNull(chat(bob))
  }

  @Test fun aFileSentWithNoCaptionIsNamedAndTheHiddenNoticeKeepsItsKind() {
    tell(notify("bob@x", "").put("file_kind", "voice").put("file_duration", 12_000))
    val n = chat(bob)!!
    assertEquals(listOf("Voice message, 0:12"), texts(n))
    // what the lock screen shows of it where the person hides content: how many, never the kind
    assertEquals("1 new message", n.publicVersion.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    assertFalse(n.publicVersion.extras.toString().contains("Voice"))
  }

  @Config(qualifiers = "et")
  @Test fun aFilesKindIsSaidInTheAppsLanguage() {
    tell(notify("bob@x", "").put("file_kind", "voice").put("file_duration", 12_000))
    assertEquals(listOf("Häälsõnum, 0:12"), texts(chat(bob)!!))
  }

  @Test fun inFrontThePageTellsItAndTheShellNothing() {
    MainActivity.inFront = true
    tell(notify("bob@x", "hi"))
    assertNull(chat(bob))
    assertEquals(0, asked())
  }

  @Test fun aHeadlessBackendsNoticeIsLeftToItsSession() {
    // a push's run (or "Stay connected" with no activity): HeadlessSession polls and tells it
    NativeFake.appUp = false
    tell(notify("bob@x", "hi"))
    assertNull(chat(bob))
    assertEquals(0, asked())
  }

  @Test fun theAppComingToTheFrontWhileTheListIsAskedLeavesItToThePage() {
    NativeFake.reply = { _, _, _ ->
      MainActivity.inFront = true
      JSONObject().put("ok", list).toString()
    }
    tell(notify("bob@x", "hi"))
    assertNull(chat(bob))
  }

  @Test fun aRefusedListStillTellsTheMessageUnderTheSendersNameAndAddress() {
    NativeFake.reply = { _, _, _ -> "{\"error\":\"the store is locked\"}" }
    tell(notify("bob@x", "hi"))
    assertEquals(listOf("hi"), texts(chat(bob)!!))
    assertEquals("bob (bob@x)", ShellNotifications.titleOf(app, bob))
    // and the refused account is not asked again at once
    tell(notify("carol@x", "yo", nick = "", id = "c1"))
    assertEquals("carol@x", ShellNotifications.titleOf(app, "ann@x\u001fcarol@x"))
    assertEquals(1, asked())
    // junk for an answer is a refusal too
    NativeFake.reply = { _, _, _ -> "not json" }
    now += LiveNotices.REFUSED_MS
    tell(notify("dan@x", "x", nick = "dan", id = "d1"))
    assertEquals("dan (dan@x)", ShellNotifications.titleOf(app, "ann@x\u001fdan@x"))
  }

  @Test fun aMutedChatStaysQuiet() {
    PushMutes.save(app, "ann@x", JSONArray().put(JSONObject().put("jid", "bob@x")).toString())
    tell(notify("bob@x", "hi"))
    assertNull(chat(bob))
    // a quiet chat's message shows without a sound
    PushMutes.save(app, "ann@x", JSONArray().put(JSONObject().put("jid", "bob@x").put("quiet", true)).toString())
    tell(notify("bob@x", "hi").put("quiet", true))
    assertEquals(PushNotices.QUIET_CHANNEL, chat(bob)!!.channelId)
  }

  @Test fun aSecretChatsNoticeHasNoWordsEvenWithTheListRefused() {
    NativeFake.reply = { _, _, _ -> "{\"error\":\"refused\"}" }
    val key = "ann@x\u001fbob@x/phone"
    tell(notify("bob@x/phone", "the code is 42"))
    assertEquals(listOf(SealedNotices.SECRET_BODY), texts(chat(key)!!))
    assertEquals(SealedNotices.SECRET_TITLE, ShellNotifications.titleOf(app, key))
  }

  @Test fun aChatReadWhileItsNoticeWaitedIsNotPosted() {
    val asking = CountDownLatch(1)
    val answer = CountDownLatch(1)
    NativeFake.reply = { _, _, _ ->
      asking.countDown()
      answer.await(5, TimeUnit.SECONDS)
      JSONObject().put("ok", list).toString()
    }
    NativeCalls.onCallEvent(NativeCalls.NOTIFY, notify("bob@x", "hi").toString())
    assertTrue(asking.await(5, TimeUnit.SECONDS))
    // answered on the desktop while the worker waits on the backend
    NativeCalls.onCallEvent(NativeCalls.OWN_READ, JSONObject().put("acc", "ann@x").put("jid", "bob@x").put("timestamp", now * 1000).toString())
    // the read's withdrawal done on the main thread before the worker gets its answer
    shadowOf(Looper.getMainLooper()).idle()
    answer.countDown()
    LiveNotices.drain()
    assertNull(chat(bob))
    // a message after the read is told
    tell(notify("bob@x", "again", at = now + 1_000, id = "m2"))
    assertEquals(listOf("again"), texts(chat(bob)!!))
  }

  @Test fun aChatReadElsewhereWithdrawsTheShellsNotice() {
    tell(notify("bob@x", "hi"))
    assertNotNull(chat(bob))
    NativeCalls.onCallEvent(NativeCalls.OWN_READ, JSONObject().put("acc", "ann@x").put("jid", "bob@x").put("timestamp", now * 1000).toString())
    shadowOf(Looper.getMainLooper()).idle()
    assertNull(chat(bob))
  }

  @Test fun junkOrNoShellIsDroppedQuietly() {
    NativeCalls.onCallEvent(NativeCalls.NOTIFY, "not json")
    tell(JSONObject().put("acc", "ann@x"))
    Robo.setStatic(CallsShell::class.java, "instance", null)
    tell(notify("bob@x", "hi"))
    assertTrue(Robo.notices().isEmpty())
  }

  @Test fun aFileWithoutACaptionIsToldInThePersonsWords() {
    tell(notify("bob@x", ""))
    assertEquals(listOf(app.getString(R.string.notice_new_message)), texts(chat(bob)!!))
  }
}
