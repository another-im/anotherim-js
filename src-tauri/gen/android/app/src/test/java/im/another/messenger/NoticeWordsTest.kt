package im.another.messenger

import android.app.NotificationManager
import android.content.Context
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/*
 * The notices' own words in the person's language (NoticeWords): the English the JVM rules speak is the
 * resources' English, Russian and Ukrainian take their plural forms, and
 * the channels are named, and renamed, in the app's language.
 */
@RunWith(RobolectricTestRunner::class)
class NoticeWordsTest {
  private val app get() = Robo.app

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
  }

  private fun words(): NoticeWords {
    NoticeWords.install(app)
    return NoticeWords.current
  }

  @Test fun theResourcesEnglishIsTheRulesEnglish() {
    val res = words()
    val en = NoticeWords.English
    for (n in listOf(1, 2, 5, 21)) {
      assertEquals(en.newMessages(n), res.newMessages(n))
      assertEquals(en.moreNewMessages(n), res.moreNewMessages(n))
      assertEquals(en.mentioned(n), res.mentioned(n))
      assertEquals(en.fromChats(n), res.fromChats(n))
    }
    assertEquals(en.messagesFrom("3 new messages", "bob"), res.messagesFrom("3 new messages", "bob"))
    assertEquals(en.you(), res.you())
    assertEquals(en.newMessage(), res.newMessage())
    assertEquals(en.unreadable(), res.unreadable())
    assertEquals(en.secretChat(), res.secretChat())
    assertEquals(en.secretMessage(), res.secretMessage())
    val files = listOf(NoticeWords::picture, NoticeWords::video, NoticeWords::videoMessage, NoticeWords::voiceMessage, NoticeWords::audio, NoticeWords::file, NoticeWords::sticker, NoticeWords::app)
    for (f in files) assertEquals(f(en), f(res))
    for (c in listOf(1, 2, 5)) assertEquals(en.attachments(c), res.attachments(c))
    assertEquals(en.incomingCall(), res.incomingCall())
    assertEquals(en.openToAnswer(), res.openToAnswer())
    assertEquals(en.wantsContact(""), res.wantsContact(""))
    assertEquals(en.wantsContact("hi"), res.wantsContact("hi"))
  }

  @Config(qualifiers = "ru")
  @Test fun russianCountsInItsThreeForms() {
    words()
    assertEquals("1 новое сообщение", PushNotices.newMessages(1))
    assertEquals("3 новых сообщения", PushNotices.newMessages(3))
    assertEquals("5 новых сообщений", PushNotices.newMessages(5))
    assertEquals("21 новое сообщение", PushNotices.newMessages(21))
    assertEquals("Упомянули вас · 2 новых сообщения", PushNotices.mentioned(2))
    assertEquals("3 новых сообщения от bob", ChatNotices.line(ChatNotices.Notice("k", "a", "j", "bob", emptyList(), 0, 3, "", 0L)))
    // A push's words: the count, and a senderless push's generic English replaced.
    assertEquals("2 новых сообщения", PushNotices.fromOpen(JSONObject().put("acc", "a@x").put("jid", "b@x").put("count", 2)).body)
    assertEquals("Секретный чат" to "Секретное сообщение", SealedNotices.SECRET_TITLE to SealedNotices.SECRET_BODY)
    assertEquals("Новое сообщение (a@x)", PushNotices.fromOpen(JSONObject().put("acc", "a@x").put("body", "New message (a@x)")).body)
  }

  @Config(qualifiers = "uk")
  @Test fun ukrainianToo() {
    words()
    assertEquals("4 нові повідомлення", PushNotices.newMessages(4))
    assertEquals("11 нових повідомлень", PushNotices.newMessages(11))
  }

  @Config(qualifiers = "es")
  @Test fun aSealedPushOnTheLockScreenSpeaksSpanish() {
    PushNotices.forgetTold()
    NativeFake.opened = """{"acc":"ann@x","jid":"bob@x","count":3}"""
    NativeFake.appUp = true
    PushServiceImpl.deliver(app, byteArrayOf(1))
    val n = Robo.chat("ann@x\u001fbob@x")!!
    assertEquals("3 mensajes nuevos", n.extras.getCharSequence(android.app.Notification.EXTRA_TEXT).toString())
    assertEquals("3 mensajes nuevos", n.publicVersion.extras.getCharSequence(android.app.Notification.EXTRA_TEXT).toString())
    assertEquals("Mensajes", Robo.nm.getNotificationChannel(PushNotices.CHANNEL).name.toString())
  }

  @Test fun aChannelIsRenamedWhenTheLanguageChangesAndKeepsWhatThePersonSet() {
    val nm = app.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    NoticeWords.channel(nm, "c", "Messages", NotificationManager.IMPORTANCE_HIGH) { description = "New messages and calls" }
    val first = nm.getNotificationChannel("c")
    NoticeWords.channel(nm, "c", "Сообщения", NotificationManager.IMPORTANCE_HIGH) { description = "Новые сообщения и звонки" }
    assertEquals("Сообщения", nm.getNotificationChannel("c").name.toString())
    assertEquals("Новые сообщения и звонки", nm.getNotificationChannel("c").description)
    assertEquals(first.importance, nm.getNotificationChannel("c").importance)
    // The service notice and the run's notice are worded from the resources too.
    RuntimeEnvironment.setQualifiers("et")
    ConnectedService.channel(app)
    assertEquals("Ühendus", nm.getNotificationChannel(Background.CHANNEL).name.toString())
  }
}
