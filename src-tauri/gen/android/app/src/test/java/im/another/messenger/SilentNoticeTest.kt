package im.another.messenger

import android.app.Notification
import android.content.Context
import androidx.core.app.NotificationCompat
import androidx.work.Configuration
import androidx.work.testing.WorkManagerTestInitHelper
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

/*
 * The owner's phone, 2026-12-22 (gms, the app's process alive in the
 * background, its backend and page frozen): an FCM push for an OMEMO album
 * with a caption made the phone vibrate, and no notice was left, nor an
 * icon. The push's notice went up with its sound, and the group summary's
 * cancel took it down again: Android cancels a summary's children with it
 * (ShadowGroupNotificationManager, as NotificationManagerService does), and
 * the shell cancelled the summary whenever fewer than two chats were left --
 * here as the chat's notice withdrew the account's senderless one
 * (ShellNotifications.chatTold), or as one of two chats was read.
 *
 * And what the album has to do with it: nothing the shell sees. A push's
 * summary is who and how many, whatever the message holds; an album, a
 * picture and a line of text come to the same notice on the same path.
 */
@RunWith(RobolectricTestRunner::class)
class SilentNoticeTest {
  private val app get() = Robo.app
  private val acc = "ann@x"
  private val tlasol = "tlasol@x"

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
    for (p in listOf("push", "push_connect", "push_mutes", "push_stamps", "push_route", "push_fcm")) {
      app.getSharedPreferences(p, Context.MODE_PRIVATE).edit().clear().commit()
    }
    // The wake is only queued here, never run.
    WorkManagerTestInitHelper.initializeTestWorkManager(app, Configuration.Builder().setExecutor { }.build())
    // The app's process is up, out of sight; its backend is frozen and
    // answers nothing (no page, nothing in front).
    NativeFake.appUp = true
    MainActivity.inFront = false
  }

  private fun chat(jid: String): Notification? = Robo.chat("$acc\u001f$jid")

  private fun summary(): Notification? = Robo.notices().values.firstOrNull { it.flags and Notification.FLAG_GROUP_SUMMARY != 0 }

  private fun alerts(n: Notification) = NotificationCompat.getGroupAlertBehavior(n) != NotificationCompat.GROUP_ALERT_SUMMARY

  /** An FCM data message whose sealed summary PushCrypto opens to `summary`, delivered as FcmService does. */
  private fun fcm(summary: JSONObject) {
    NativeFake.opened = summary.toString()
    val body = PushRoute.fcmBody(mapOf("apushKind" to "message", "apushEncrypted" to "SEALED"))!!
    PushServiceImpl.deliver(app, body, fcm = true)
  }

  private fun message(id: String, extra: JSONObject.() -> Unit = {}) =
    JSONObject().put("acc", acc).put("jid", tlasol).put("title", "tlasol").put("count", 1)
      .put("ids", org.json.JSONArray().put(id)).put("t", System.currentTimeMillis()).apply(extra)

  // The account's senderless notice was up (a push whose summary named no
  // chat); the album's push came for tlasol. Its notice withdrew the
  // senderless one, the summary of the two went with it -- and before the
  // fix, the album's notice under it too, after its sound.
  @Test fun aChatsPushThatWithdrawsTheSenderlessNoticeStaysUp() {
    fcm(JSONObject().put("acc", acc).put("jid", "").put("title", "another.im").put("body", "New message").put("count", 1).put("t", System.currentTimeMillis() - 60_000))
    assertNotNull(Robo.chat("$acc\u001f"))
    fcm(message("album-1") { put("body", "3 photos") })
    val n = chat(tlasol)
    assertNotNull("the album's notice is gone with the summary", n)
    assertTrue(alerts(n!!))
    assertEquals(PushNotices.newMessages(1), n.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    // The senderless one went, as it should.
    assertNull(Robo.chat("$acc\u001f"))
    // What the phone's own log now says of it (ShellLog, "Send log").
    ShellLog.drain()
    val lines = NativeFake.logs.map { JSONObject(it).getString("text") }
    assertTrue(lines.any { it.contains("push: sealed notice posted (alert") })
    assertTrue(lines.any { it.contains("notice: posted (alert, sealed") })
    assertTrue(lines.all { it.startsWith("[anotherim-push ") })
    assertTrue(lines.none { it.contains(tlasol) || it.contains(acc) })
  }

  // A push to a process started for it: no backend is up yet, so nothing
  // takes the lines. They wait, and reach the log, in order and under
  // their own times, once the run's backend (or the app's) is up.
  @Test fun linesSaidBeforeABackendIsUpReachTheLogOnceOneIs() {
    ShellLog.drain()
    NativeFake.logs.clear()
    NativeFake.logError = "no backend"
    PushLog.say("push: one")
    PushLog.warn("push: two")
    ShellLog.drain()
    assertTrue(NativeFake.logs.isEmpty())
    NativeFake.logError = ""
    PushLog.say("push: three")
    ShellLog.drain()
    val lines = NativeFake.logs.map { JSONObject(it) }
    assertEquals(listOf("push: one", "push: two", "push: three"), lines.map { it.getString("text").substringAfter("] ") })
    assertEquals(listOf("info", "warning", "info"), lines.map { it.getString("level") })
  }

  // Two chats' notices, one read: the other stays.
  @Test fun readingOneOfTwoChatsLeavesTheOthersNotice() {
    fcm(message("m-bob") { put("jid", "bob@x").put("title", "bob") })
    fcm(message("album-1"))
    assertNotNull(summary())
    ShellNotifications.withdraw(app, "$acc\u001fbob@x")
    assertNull(chat("bob@x"))
    assertNotNull("the other chat's notice went with the summary", chat(tlasol))
    // Its last one read: the summary goes with it.
    ShellNotifications.withdraw(app, "$acc\u001f$tlasol")
    assertNull(chat(tlasol))
    assertNull(summary())
  }

  // An album with a caption, one picture, a line of text: one push each,
  // the same notice, ringing, and up after the push is done with.
  @Test fun anAlbumAPictureAndTextComeToTheSameNoticeOnTheFrozenBackendsPath() {
    val bodies = listOf(
      "album" to message("album-1") { put("body", "3 photos") },
      "picture" to message("pic-1") { put("body", "Photo") },
      "text" to message("text-1"),
    )
    val seen = HashMap<String, Triple<String, String, Boolean>>()
    for ((what, summary) in bodies) {
      Robo.reset()
      Robo.grantNotifications()
      for (p in listOf("push", "push_connect", "push_stamps")) app.getSharedPreferences(p, Context.MODE_PRIVATE).edit().clear().commit()
      NativeFake.appUp = true
      MainActivity.inFront = false
      fcm(summary)
      val n = chat(tlasol)
      assertNotNull("$what: no notice", n)
      seen[what] = Triple(
        n!!.extras.getCharSequence(Notification.EXTRA_TITLE).toString(),
        n.extras.getCharSequence(Notification.EXTRA_TEXT).toString(),
        alerts(n),
      )
    }
    assertEquals(setOf(Triple("tlasol", PushNotices.newMessages(1), true)), seen.values.toSet())
  }

  // The summary's own rule, plainly.
  @Test fun theSummaryGoesOnlyWithTheLastChat() {
    assertEquals(ChatNotices.SummaryStep.POST, ChatNotices.summaryStep(2, up = false))
    assertEquals(ChatNotices.SummaryStep.POST, ChatNotices.summaryStep(1, up = true))
    assertEquals(ChatNotices.SummaryStep.LEAVE, ChatNotices.summaryStep(1, up = false))
    assertEquals(ChatNotices.SummaryStep.CANCEL, ChatNotices.summaryStep(0, up = true))
    assertEquals(ChatNotices.SummaryStep.LEAVE, ChatNotices.summaryStep(0, up = false))
    assertFalse(ChatNotices.summary(emptyList(), one = true) != null)
  }
}
