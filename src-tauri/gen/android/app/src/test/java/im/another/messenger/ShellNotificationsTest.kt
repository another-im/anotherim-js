package im.another.messenger

import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationManager
import android.os.Bundle
import androidx.core.app.NotificationCompat
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/*
 * The notices as the system gets them (ShellNotifications over ChatNotices'
 * rules): one per chat, readable or sealed, the quiet channel for a message
 * sent quietly, the group summary from two chats on, withdrawn when read or
 * muted, and nothing at all while notices are not allowed.
 */
@RunWith(RobolectricTestRunner::class)
class ShellNotificationsTest {
  private val app get() = Robo.app
  private val bob = "ann@x\u001fbob@x"
  private val room = "ann@x\u001froom@muc.x"

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
  }

  private fun idOf(key: String) = ChatNotices.key(key).hashCode()

  private fun chat(key: String): Notification? = Robo.chat(key)

  private fun summary(): Notification? = Robo.notices().values.firstOrNull { it.flags and Notification.FLAG_GROUP_SUMMARY != 0 }

  @Test fun aMessageIsAReadableNoticeOnTheMessagesChannelThatOpensTheChat() {
    ShellNotifications.showMessage(app, bob, "Bob", "hi", "ann@x", "bob@x", unread = 1)
    val n = chat(bob)!!
    assertEquals(ShellNotifications.CHANNEL, n.channelId)
    assertEquals("Bob", n.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
    assertEquals("hi", n.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    assertEquals(ShellNotifications.GROUP, n.group)
    assertEquals(Notification.CATEGORY_MESSAGE, n.category)
    // MessagingStyle, the chat's lines.
    val style = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(n)!!
    assertEquals(listOf("hi"), style.messages.map { it.text.toString() })
    assertFalse(style.isGroupConversation)
    // The tap opens MainActivity on the chat with the shell's token.
    val tap = shadowOf(n.contentIntent).savedIntent
    assertEquals(ShellNotifications.ACTION_OPEN, tap.action)
    assertEquals("ann@x", tap.getStringExtra(ShellNotifications.EXTRA_ACC))
    assertEquals("bob@x", tap.getStringExtra(ShellNotifications.EXTRA_JID))
    assertTrue(ShellIntents.trusted(app, tap))
    // Both channels exist, the quiet one without sound or vibration.
    val quiet = Robo.nm.getNotificationChannel(ShellNotifications.QUIET_CHANNEL)
    assertEquals(NotificationManager.IMPORTANCE_LOW, quiet.importance)
    assertNull(quiet.sound)
    assertFalse(quiet.shouldVibrate())
    assertEquals(NotificationManager.IMPORTANCE_HIGH, Robo.nm.getNotificationChannel(ShellNotifications.CHANNEL).importance)
    // One chat: no summary.
    assertNull(summary())
  }

  @Test fun aRoomsMessagesAreAGroupConversationUnderItsNameEachByItsSender() {
    ShellNotifications.showMessage(app, "$room?join", "Room", "one", "ann@x", "room@muc.x?join", sender = "mira", unread = 1)
    ShellNotifications.showMessage(app, room, "Room", "two", "ann@x", "room@muc.x", sender = "olga", unread = 2)
    val n = chat(room)!!
    val style = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(n)!!
    assertTrue(style.isGroupConversation)
    assertEquals("Room", style.conversationTitle.toString())
    assertEquals(listOf("mira" to "one", "olga" to "two"), style.messages.map { it.person!!.name.toString() to it.text.toString() })
    assertEquals(2, n.number)
  }

  // A room's notice opens the room, not an empty chat. The tap names the room, never a member:
  // the push's bare room, the live session's `?join` row, and a room's
  // private message its own room/nick. The page places them on the list
  // (state/notifications.ts, Notifications.activate).
  @Test fun aRoomsNoticeTapOpensTheRoomAndARoomPmItsMember() {
    fun tapOf(key: String) = shadowOf(chat(key)!!.contentIntent).savedIntent
    ShellNotifications.showSealed(app, room, "mira · Room", "1 new message", "ann@x", "room@muc.x", 1)
    assertEquals(ShellNotifications.ACTION_OPEN, tapOf(room).action)
    assertEquals("ann@x", tapOf(room).getStringExtra(ShellNotifications.EXTRA_ACC))
    assertEquals("room@muc.x", tapOf(room).getStringExtra(ShellNotifications.EXTRA_JID))
    ShellNotifications.showMessage(app, "$room?join", "Room", "one", "ann@x", "room@muc.x?join", sender = "mira", unread = 1)
    assertEquals("room@muc.x?join", tapOf(room).getStringExtra(ShellNotifications.EXTRA_JID))
    val pm = "ann@x\u001froom@muc.x/Mira K"
    ShellNotifications.showMessage(app, pm, "Mira K", "psst", "ann@x", "room@muc.x/Mira K", unread = 1)
    assertEquals("room@muc.x/Mira K", tapOf(pm).getStringExtra(ShellNotifications.EXTRA_JID))
    assertEquals("room@muc.x?join", tapOf(room).getStringExtra(ShellNotifications.EXTRA_JID))
  }

  @Test fun aMessageSentQuietlyGoesOnTheQuietChannelSilently() {
    ShellNotifications.showMessage(app, bob, "Bob", "psst", "ann@x", "bob@x", unread = 1, quietChannel = true)
    val n = chat(bob)!!
    assertEquals(ShellNotifications.QUIET_CHANNEL, n.channelId)
    assertEquals(NotificationCompat.GROUP_ALERT_SUMMARY, NotificationCompat.getGroupAlertBehavior(n))
    // A loud one moves it back to Messages.
    ShellNotifications.showMessage(app, bob, "Bob", "HEY", "ann@x", "bob@x", unread = 2)
    assertEquals(ShellNotifications.CHANNEL, chat(bob)!!.channelId)
  }

  @Test fun aPushIsASealedNoticeAndNeverReplacesMessagesAlreadyRead() {
    ShellNotifications.showSealed(app, bob, "bob@x", "3 new messages", "ann@x", "bob@x", 3)
    var n = chat(bob)!!
    assertEquals("3 new messages", n.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    assertEquals("3 new messages", n.extras.getCharSequence(NotificationCompat.EXTRA_BIG_TEXT).toString())
    assertNull(NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(n))
    // The messages read replace it…
    ShellNotifications.showMessage(app, bob, "Bob", "hi", "ann@x", "bob@x", unread = 3)
    n = chat(bob)!!
    assertNotNull(NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(n))
    // …and a push for the same messages leaves them.
    ShellNotifications.showSealed(app, bob, "bob@x", "3 new messages", "ann@x", "bob@x", 3)
    assertEquals("hi", chat(bob)!!.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
  }

  @Test fun aMessageWhileLockedSaysWhoAndHowManyNeverWhat() {
    ShellNotifications.showLocked(app, bob, "Bob", "2 new messages", "ann@x", "bob@x", 2, quietChannel = true)
    val n = chat(bob)!!
    assertEquals("2 new messages", n.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    assertEquals(2, n.number)
    assertEquals(ShellNotifications.QUIET_CHANNEL, n.channelId)
    // Over a readable notice from before: its lines go, the count takes them in.
    ShellNotifications.showMessage(app, room, "Room", "before", "ann@x", "room@muc.x", sender = "mira", unread = 1)
    ShellNotifications.showLocked(app, room, "Room", "1 new message", "ann@x", "room@muc.x", 1)
    val r = chat(room)!!
    assertNull(NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(r))
    assertEquals("2 new messages", r.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
  }

  /** Every word a notice carries: its title and text, the lines of its style, its extras' state. */
  private fun words(n: Notification): String {
    val x = n.extras
    val lines = x.getParcelableArray(Notification.EXTRA_MESSAGES)?.joinToString(" ") { (it as Bundle).getCharSequence("text").toString() } ?: ""
    return listOf(
      x.getCharSequence(Notification.EXTRA_TITLE), x.getCharSequence(Notification.EXTRA_TEXT),
      x.getCharSequence(Notification.EXTRA_BIG_TEXT), lines, x.getString("im.another.messenger.notice")?.replace(Regex("\\d{13,}"), ""),
      x.getCharSequenceArray(Notification.EXTRA_TEXT_LINES)?.joinToString(" "),
    ).joinToString(" ")
  }

  @Test fun everyNoticeIsPrivateWithAPublicVersionThatSaysWhoAndHowManyNeverWhat() {
    ShellNotifications.showMessage(app, bob, "Bob", "the door code is 4711", "ann@x", "bob@x", unread = 1)
    ShellNotifications.showSealed(app, room, "Room", "3 new messages", "ann@x", "room@muc.x", 3)
    for (n in listOf(chat(bob)!!, chat(room)!!, summary()!!)) {
      assertEquals(Notification.VISIBILITY_PRIVATE, n.visibility)
      val pub = n.publicVersion!!
      assertFalse(words(pub).contains("4711"))
    }
    assertTrue(words(chat(bob)!!).contains("4711"))
    val pub = chat(bob)!!.publicVersion!!
    assertEquals("Bob", pub.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
    assertEquals("1 new message", pub.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
  }

  @Test fun theLockSealsTheShownMessagesQuietlyAndUntilThePersonIsBackNoWordsAreShown() {
    ShellNotifications.showMessage(app, bob, "Bob", "the door code is 4711", "ann@x", "bob@x", unread = 1)
    ShellNotifications.showMessage(app, room, "Room", "and the alarm 1234", "ann@x", "room@muc.x", sender = "mira", unread = 1, quietChannel = true)
    ShellNotifications.sealAll(app)
    val b = chat(bob)!!
    val r = chat(room)!!
    for (n in listOf(b, r, summary()!!)) {
      assertFalse(words(n).contains("4711"))
      assertFalse(words(n).contains("1234"))
    }
    assertEquals("1 new message", b.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    assertNull(NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(b))
    // posted again without a sound, each on the channel it was on
    assertEquals(NotificationCompat.GROUP_ALERT_SUMMARY, NotificationCompat.getGroupAlertBehavior(b))
    assertEquals(ShellNotifications.CHANNEL, b.channelId)
    assertEquals(ShellNotifications.QUIET_CHANNEL, r.channelId)
    // a message read meanwhile is sealed too
    ShellNotifications.showMessage(app, bob, "Bob", "it is 4711", "ann@x", "bob@x", unread = 2)
    assertFalse(words(chat(bob)!!).contains("4711"))
    assertEquals("2 new messages", chat(bob)!!.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    // the person is back: words again
    ShellNotifications.present()
    ShellNotifications.showMessage(app, bob, "Bob", "hello", "ann@x", "bob@x", unread = 3)
    assertTrue(words(chat(bob)!!).contains("hello"))
  }

  @Test fun aMessageReadWhileTheKeyguardIsLockedIsSealedEvenBeforeAnyClose() {
    // In a call the shell may learn of a
    // timeout lock only at the next SCREEN_ON; the keyguard is the word.
    val km = shadowOf(app.getSystemService(KeyguardManager::class.java))
    km.setIsDeviceSecure(true)
    km.setKeyguardLocked(true)
    ShellNotifications.showMessage(app, bob, "Bob", "the code is 4711", "ann@x", "bob@x", unread = 1)
    assertFalse(words(chat(bob)!!).contains("4711"))
    assertEquals("1 new message", chat(bob)!!.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    // unlocked: words again
    km.setKeyguardLocked(false)
    ShellNotifications.showMessage(app, bob, "Bob", "hello", "ann@x", "bob@x", unread = 2)
    assertTrue(words(chat(bob)!!).contains("hello"))
    // no secure lock (a swipe keyguard): nothing locks the messages, words as before
    km.setIsDeviceSecure(false)
    km.setKeyguardLocked(true)
    ShellNotifications.showMessage(app, bob, "Bob", "and 4712", "ann@x", "bob@x", unread = 3)
    assertTrue(words(chat(bob)!!).contains("4712"))
  }

  @Test fun twoChatsAreGatheredUnderASummaryThatGoesWithTheLast() {
    ShellNotifications.showMessage(app, bob, "Bob", "hi", "ann@x", "bob@x", unread = 1)
    ShellNotifications.showSealed(app, room, "Room", "2 new messages", "ann@x", "room@muc.x", 2)
    val s = summary()!!
    assertEquals(PushNotices.newMessages(3), s.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
    assertEquals("from 2 chats", s.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    val lines = s.extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES)!!.map { it.toString() }
    assertEquals(listOf("Bob: hi", "2 new messages from Room"), lines)
    assertEquals(NotificationCompat.GROUP_ALERT_CHILDREN, NotificationCompat.getGroupAlertBehavior(s))
    assertNull(shadowOf(s.contentIntent).savedIntent.action)
    // Read one: the other stays, and the summary over it (Android would
    // take the other down with a cancelled summary), now of that one chat.
    ShellNotifications.withdraw(app, bob)
    assertNull(chat(bob))
    assertNotNull(chat(room))
    assertEquals(listOf("2 new messages from Room"), summary()!!.extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES)!!.map { it.toString() })
    // The last one read: the summary goes with it.
    ShellNotifications.withdraw(app, room)
    assertNull(chat(room))
    assertNull(summary())
  }

  @Test fun aRoomsSealedNoticeReadUnderItsRowsNameGoesAndNoOtherChatsNoticeBringsItBack() {
    // The call tier names the room bare; the page reads it as its row, `room?join`.
    ShellNotifications.showLocked(app, room, "nick · Room", "28 new messages", "ann@x", "room@muc.x", 28)
    ShellNotifications.showLocked(app, bob, "Bob", "1 new message", "ann@x", "bob@x", 1)
    assertNotNull(summary())
    ShellNotifications.withdraw(app, "$room?join")
    assertNull(chat(room))
    assertNotNull(chat(bob))
    // Another chat's messages later: only theirs show, the room's count is not re-posted.
    ShellNotifications.showLocked(app, bob, "Bob", "2 new messages", "ann@x", "bob@x", 2)
    ShellNotifications.showMessage(app, "ann@x\u001fcarol@x", "Carol", "hi", "ann@x", "carol@x", unread = 1)
    assertNull(chat(room))
    assertNull(chat("$room?join"))
    val lines = summary()!!.extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES)!!.map { it.toString() }
    assertTrue(lines.none { it.contains("Room") })
    // The room's next sealed message starts from one again.
    ShellNotifications.showLocked(app, room, "nick · Room", "1 new message", "ann@x", "room@muc.x", 1)
    assertEquals("1 new message", chat(room)!!.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
  }

  @Test fun withdrawingAChatLetsItsNextPushAlertAgain() {
    val key = ChatNotices.key(bob)
    assertTrue(PushNotices.alerts(key, 1000))
    assertFalse(PushNotices.alerts(key, 2000))
    ShellNotifications.withdraw(app, bob)
    assertTrue(PushNotices.alerts(key, 3000))
  }

  @Test fun theChatsMutedOutrightAreWithdrawnAndTheRestRegathered() {
    ShellNotifications.showMessage(app, bob, "Bob", "hi", "ann@x", "bob@x", unread = 1)
    ShellNotifications.showMessage(app, room, "Room", "yo", "ann@x", "room@muc.x", sender = "mira", unread = 1)
    ShellNotifications.showMessage(app, "ann@x\u001fcid@x", "Cid", "hey", "ann@x", "cid@x", unread = 1)
    assertNotNull(summary())
    ShellNotifications.withdrawWhere(app) { it.endsWith("room@muc.x") }
    assertNull(chat(room))
    assertNotNull(chat(bob))
    assertEquals("from 2 chats", summary()!!.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    // Nothing picked: nothing changes.
    val before = Robo.notices().keys
    ShellNotifications.withdrawWhere(app) { false }
    assertEquals(before, Robo.notices().keys)
  }

  @Test fun aNoticeAnOlderBuildLeftIsReadBackByItsTitleCountAndWords() {
    // An older build's notices carried the key, a push count and the words, no state.
    val old = { key: String, count: Int, text: String ->
      NotificationCompat.Builder(app, ShellNotifications.CHANNEL)
        .setSmallIcon(R.drawable.ic_stat_notify)
        .setContentTitle("Old")
        .setContentText(text)
        .setGroup(ShellNotifications.GROUP)
        .addExtras(Bundle().apply {
          putString("im.another.messenger.key", key)
          if (count > 0) putInt("im.another.messenger.pushCount", count)
        })
        .build()
    }
    Robo.nm.notify(idOf(bob), old(bob, 4, "4 new messages"))
    Robo.nm.notify(idOf(room), old(room, 0, "a line"))
    // A notice of the group without a key at all is not a chat's.
    Robo.nm.notify(77, NotificationCompat.Builder(app, ShellNotifications.CHANNEL).setSmallIcon(R.drawable.ic_stat_notify).setGroup(ShellNotifications.GROUP).build())
    // A third chat: the summary counts what the old ones said.
    ShellNotifications.showMessage(app, "ann@x\u001fcid@x", "Cid", "hey", "ann@x", "cid@x", unread = 1)
    val lines = summary()!!.extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES)!!.map { it.toString() }.toSet()
    assertEquals(setOf("4 new messages from Old", "Old: a line", "Cid: hey"), lines)
    assertEquals(PushNotices.newMessages(6), summary()!!.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
  }

  @Test fun aKeyWithoutAnAccountIsReadBackWithEmptyAccountAndJid() {
    Robo.nm.notify(
      "nokey".hashCode(),
      NotificationCompat.Builder(app, ShellNotifications.CHANNEL).setSmallIcon(R.drawable.ic_stat_notify)
        .setContentTitle("T").setGroup(ShellNotifications.GROUP)
        .addExtras(Bundle().apply { putString("im.another.messenger.key", "nokey") }).build(),
    )
    ShellNotifications.showMessage(app, bob, "Bob", "hi", "ann@x", "bob@x", unread = 1)
    val lines = summary()!!.extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES)!!.map { it.toString() }.toSet()
    assertEquals(setOf("T: ", "Bob: hi"), lines)
  }

  @Test fun nothingIsShownWhileNoticesAreNotAllowed() {
    Robo.denyNotifications()
    assertFalse(ShellNotifications.allowed(app))
    ShellNotifications.showMessage(app, bob, "Bob", "hi", "ann@x", "bob@x")
    ShellNotifications.showSealed(app, bob, "Bob", "1 new message", "ann@x", "bob@x", 1)
    ShellNotifications.showLocked(app, bob, "Bob", "1 new message", "ann@x", "bob@x", 1)
    assertTrue(Robo.notices().isEmpty())
  }

  @Test fun theSummaryIsNotPostedOnceNoticesAreTurnedOffBetween() {
    ShellNotifications.showMessage(app, bob, "Bob", "hi", "ann@x", "bob@x", unread = 1)
    ShellNotifications.showMessage(app, room, "Room", "yo", "ann@x", "room@muc.x", sender = "m", unread = 1)
    Robo.nm.cancelAll()
    Robo.denyNotifications()
    // A withdraw regathers, but posts no summary where notices are off.
    ShellNotifications.withdraw(app, "ann@x\u001fnobody@x")
    assertNull(summary())
  }

  @Config(sdk = [30])
  @Test fun beforeAndroid13NoPermissionIsAskedOnlyWhetherNoticesAreOn() {
    Robo.denyNotifications()
    assertTrue(ShellNotifications.allowed(app))
    shadowOf(Robo.nm).setNotificationsEnabled(false)
    assertFalse(ShellNotifications.allowed(app))
  }

  // -- one message, told of once (PushNotices.told) ----------------------------

  @Test fun aPushForAMessageTheLiveSessionShowedIsNotPostedEvenAfterTheNoticeWent() {
    ShellNotifications.showMessage(app, bob, "Bob", "hi", "ann@x", "bob@x", unread = 1, ids = listOf("m1", "A1"))
    // The push names the same message.
    assertFalse(ShellNotifications.showSealed(app, bob, "bob@x", "1 new message", "ann@x", "bob@x", 1, ids = listOf("A1")))
    assertEquals("hi", chat(bob)!!.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    // Read in the app: the notice goes, and the late push brings none back.
    ShellNotifications.withdraw(app, bob)
    assertFalse(ShellNotifications.showSealed(app, bob, "bob@x", "1 new message", "ann@x", "bob@x", 1, ids = listOf("m1")))
    assertNull(chat(bob))
    // Another message's push is posted.
    assertTrue(ShellNotifications.showSealed(app, bob, "bob@x", "1 new message", "ann@x", "bob@x", 1, ids = listOf("m2")))
  }

  @Test fun theLiveNoticeForAMessageAPushRangForReplacesItQuietly() {
    assertTrue(ShellNotifications.showSealed(app, bob, "bob@x", "1 new message", "ann@x", "bob@x", 1, ids = listOf("m1")))
    assertNotEquals(NotificationCompat.GROUP_ALERT_SUMMARY, NotificationCompat.getGroupAlertBehavior(chat(bob)!!))
    // Read by the live session with an older unread beside it: counted
    // beyond what the push rang for, which alone would ring again.
    ShellNotifications.showMessage(app, bob, "Bob", "hi", "ann@x", "bob@x", unread = 2, ids = listOf("m1"))
    val n = chat(bob)!!
    assertEquals("hi", n.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    assertEquals(NotificationCompat.GROUP_ALERT_SUMMARY, NotificationCompat.getGroupAlertBehavior(n))
    // The next message rings.
    ShellNotifications.showMessage(app, bob, "Bob", "and this", "ann@x", "bob@x", unread = 3, ids = listOf("m2"))
    assertNotEquals(NotificationCompat.GROUP_ALERT_SUMMARY, NotificationCompat.getGroupAlertBehavior(chat(bob)!!))
  }

  @Test fun aSealedMessageOfTheCallTierAPushRangForIsCountedQuietlyAndTheOtherWayRoundNotPostedAgain() {
    assertTrue(ShellNotifications.showSealed(app, bob, "bob@x", "1 new message", "ann@x", "bob@x", 1, ids = listOf("m1")))
    ShellNotifications.showLocked(app, bob, "Bob", "1 new message", "ann@x", "bob@x", 1, ids = listOf("m1"))
    assertEquals(NotificationCompat.GROUP_ALERT_SUMMARY, NotificationCompat.getGroupAlertBehavior(chat(bob)!!))
    ShellNotifications.showLocked(app, room, "Room", "1 new message", "ann@x", "room@muc.x", 1, ids = listOf("r1"))
    assertFalse(ShellNotifications.showSealed(app, room, "room@muc.x", "1 new message", "ann@x", "room@muc.x", 1, ids = listOf("r1")))
  }

  // -- the conversation -----------------------------------------

  @Test fun aReadableNoticeIsAConversationWithTheChatsShortcutAndPicture() {
    ShellNotifications.showMessage(app, bob, "Bob", "hi", "ann@x", "bob@x", unread = 1, icon = ChatShortcutsTest.PNG)
    val n = chat(bob)!!
    val id = ChatShortcuts.idOf(bob)
    assertEquals(id, n.shortcutId)
    assertEquals(id, n.locusId!!.id)
    assertTrue(androidx.core.content.pm.ShortcutManagerCompat.getDynamicShortcuts(app).any { it.id == id })
    val style = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(n)!!
    assertNotNull(style.messages.single().person!!.icon)
    // A room is marked a group conversation even before a sender is known.
    ShellNotifications.showMessage(app, "$room?join", "Room", "hello", "ann@x", "room@muc.x?join", unread = 1)
    assertTrue(NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(chat(room)!!)!!.isGroupConversation)
  }

  // A 1:1 named three times: "tlasol@another.im" (the
  // shade's title: SystemUI titles a conversation by its shortcut's label)
  // over "tlasol (tlasol@another.im)" (the 1:1's sender, drawn as a line
  // because it differs from that title) over the messages. The notice takes
  // its shortcut's name: one name, as title and as the sender.
  @Test fun aOneToOneNoticeIsNamedAsItsShortcutSoTheShadeNamesTheChatOnce() {
    val tlasol = "ann@x\u001ftlasol@x"
    ChatShortcuts.publish(app, """[{"acc":"ann@x","jid":"tlasol@x","name":"tlasol@x","avatar":""}]""")
    ShellNotifications.showMessage(app, tlasol, "tlasol (tlasol@x)", "one", "ann@x", "tlasol@x", unread = 1)
    ShellNotifications.showMessage(app, tlasol, "tlasol (tlasol@x)", "two", "ann@x", "tlasol@x", unread = 2)
    val n = chat(tlasol)!!
    val label = androidx.core.content.pm.ShortcutManagerCompat.getDynamicShortcuts(app).single { it.id == n.shortcutId }.shortLabel.toString()
    assertEquals("tlasol@x", label)
    assertEquals(label, n.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
    val style = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(n)!!
    assertFalse(style.isGroupConversation)
    assertEquals(listOf(label to "one", label to "two"), style.messages.map { it.person!!.name.toString() to it.text.toString() })
    // Read back by that name too (SealedNotices titles a locked message by it).
    assertEquals(label, ShellNotifications.titleOf(app, tlasol))
    // A chat the page has not listed gets a shortcut of the notice's own name: the two agree again.
    ShellNotifications.showMessage(app, bob, "Bob", "hi", "ann@x", "bob@x", unread = 1)
    val b = chat(bob)!!
    assertEquals("Bob", androidx.core.content.pm.ShortcutManagerCompat.getDynamicShortcuts(app).single { it.id == b.shortcutId }.shortLabel.toString())
    assertEquals("Bob", NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(b)!!.messages.single().person!!.name.toString())
  }

  @Test fun aSealedNoticeNamesNoShortcutAndTheLockTakesThemAll() {
    ShellNotifications.showSealed(app, "ann@x\u001fcid@x", "cid@x", "2 new messages", "ann@x", "cid@x", 2)
    assertNull(chat("ann@x\u001fcid@x")!!.shortcutId)
    ShellNotifications.showMessage(app, bob, "Bob", "hi", "ann@x", "bob@x", unread = 1)
    ShellNotifications.sealAll(app)
    assertNull(chat(bob)!!.shortcutId)
    assertTrue(androidx.core.content.pm.ShortcutManagerCompat.getDynamicShortcuts(app).isEmpty())
    // A message read while sealed adds none either.
    ShellNotifications.showMessage(app, "ann@x\u001fdan@x", "Dan", "psst", "ann@x", "dan@x", unread = 1)
    assertNull(chat("ann@x\u001fdan@x")!!.shortcutId)
  }

  @Test fun aReplyIsAddedToTheChatsNoticeOnlyWhileItShowsMessages() {
    ShellNotifications.showMessage(app, bob, "Bob", "hi", "ann@x", "bob@x", unread = 1)
    ShellNotifications.replied(app, bob, "hello")
    val msgs = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(chat(bob)!!)!!.messages
    assertEquals(listOf("hi", "hello"), msgs.map { it.text.toString() })
    // null: as it was (an empty reply).
    ShellNotifications.replied(app, bob, null)
    assertEquals(2, NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(chat(bob)!!)!!.messages.size)
    // Not under a sealed notice, nor where none shows.
    ShellNotifications.sealAll(app)
    ShellNotifications.replied(app, bob, "late")
    assertNull(NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(chat(bob)!!))
    ShellNotifications.replied(app, "ann@x\u001fnobody@x", "x")
    assertNull(chat("ann@x\u001fnobody@x"))
  }

  // -- N3-1: who a notice is ------------------------------------------------------

  /** A key of `acc` whose String.hashCode is `target`: the room's private chat with a resource built for it. */
  private fun keyHashingTo(target: Int): String {
    val prefix = "ann@x\u001froom@muc.x/"
    var pow = 1
    repeat(5) { pow *= 31 }
    var t = (target - prefix.hashCode() * pow).toLong() and 0xffffffffL
    val chars = CharArray(5)
    var w = 923521L
    for (i in 0 until 5) {
      chars[i] = (t / w).toInt().toChar()
      t %= w
      w /= 31
    }
    val key = prefix + String(chars)
    assertEquals(target, key.hashCode())
    return key
  }

  @Test fun noMessageNoticeOffersTheSystemsSmartActions() {
    // Issue #282: Android 10+ adds its own actions (an "Email contact" for
    // a JID it takes for an address) unless told not to; ours only.
    // Three accounts: a chat's notice withdraws its account's senderless one.
    ShellNotifications.showSealed(app, "ann@x\u001f", "another.im", "New message (ann@x)", "ann@x", "", 0)
    ShellNotifications.showSealed(app, "bob@y\u001fbob@x", "Bob", "1 new message", "bob@y", "bob@x", 1)
    ShellNotifications.showMessage(app, "carl@z\u001froom@muc.x", "Room", "mail bob@x", "carl@z", "room@muc.x", unread = 1)
    val all = Robo.notices().values.toList()
    assertEquals(all.map { it.extras.getCharSequence(Notification.EXTRA_TITLE).toString() }.toString(), 4, all.size)
    assertNotNull(summary())
    for (n in all + all.mapNotNull { it.publicVersion }) {
      assertFalse(n.extras.getCharSequence(Notification.EXTRA_TITLE).toString(), n.allowSystemGeneratedContextualActions)
    }
  }

  @Test fun twoChatsWhoseKeysHashAlikeAreTwoNotices() {
    val a = "ann@x\u001froom@muc.x/Aa"
    val b = "ann@x\u001froom@muc.x/BB"
    assertEquals(a.hashCode(), b.hashCode())
    ShellNotifications.showMessage(app, a, "Aa", "one", "ann@x", "room@muc.x/Aa", unread = 1)
    ShellNotifications.showMessage(app, b, "BB", "two", "ann@x", "room@muc.x/BB", unread = 1)
    assertEquals("one", chat(a)!!.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    assertEquals("two", chat(b)!!.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    // their taps are two records
    assertNotEquals(shadowOf(chat(a)!!.contentIntent).savedIntent.dataString, shadowOf(chat(b)!!.contentIntent).savedIntent.dataString)
    // one withdrawn, the other stays
    ShellNotifications.withdraw(app, b)
    assertNull(chat(b))
    assertNotNull(chat(a))
  }

  @Test fun noChatReachesTheCallsOrAServicesNotice() {
    for (id in listOf(CallNotifier.ONGOING_ID, Background.NOTICE_ID, PushConnect.NOTICE_ID)) {
      Robo.reset()
      Robo.grantNotifications()
      val service = NotificationCompat.Builder(app, ShellNotifications.CHANNEL).setSmallIcon(R.drawable.ic_stat_notify).setContentTitle("service").build()
      Robo.nm.notify(id, service)
      val key = keyHashingTo(id)
      val jid = key.substringAfter('\u001f')
      ShellNotifications.showMessage(app, key, "Eve", "hi", "ann@x", jid, unread = 1)
      assertEquals("service", Robo.notices()[id]!!.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
      ShellNotifications.withdraw(app, key)
      assertNotNull(Robo.notices()[id])
    }
  }

  @Test fun anOlderBuildsUntaggedNoticeOfTheChatIsReplacedAndNoOtherOne() {
    fun old(key: String, title: String) = NotificationCompat.Builder(app, ShellNotifications.CHANNEL).setSmallIcon(R.drawable.ic_stat_notify)
      .setContentTitle(title).setContentText("old").setGroup(ShellNotifications.GROUP)
      .addExtras(Bundle().apply { putString("im.another.messenger.key", key) }).build()
    Robo.nm.notify(idOf(bob), old(bob, "Old bob"))
    Robo.nm.notify(idOf(room), old(room, "Old room"))
    ShellNotifications.showMessage(app, bob, "Bob", "new", "ann@x", "bob@x", unread = 1)
    assertNull(Robo.notices()[idOf(bob)])
    assertEquals("new", chat(bob)!!.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    assertNotNull(Robo.notices()[idOf(room)])
    // and withdrawn, the old one of a chat goes too
    ShellNotifications.withdraw(app, room)
    assertNull(Robo.notices()[idOf(room)])
  }
}
