package im.another.messenger

import android.app.Notification
import androidx.work.Configuration
import androidx.work.testing.WorkManagerTestInitHelper
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.unifiedpush.android.connector.data.PushMessage

/*
 * The owner, 2026-12-07 (Android, 0.9.5): one message, two notices at the
 * same moment -- "another.im · New message (acc)", the account's senderless
 * push notice, and "elena · 1 new message", the chat's own (the phone
 * locked, so sealed). A push whose summary names no chat (another server's
 * account through the public App Server, contentless; or an envelope that
 * did not open) woke the phone out of Doze as the connected session got the
 * message. The senderless notice went only when an account connects
 * (shell-mutes.ts, HeadlessSession), and this account was connected
 * already: it stayed beside the chat's. Both flavours (the UnifiedPush
 * connector's push here, FCM's in FcmTest).
 */
@RunWith(RobolectricTestRunner::class)
class DoublePushTest {
  private val app get() = Robo.app
  private val elena = "ann@x\u001felena@y"
  private var now = 0L

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
    app.getSharedPreferences("push_connect", android.content.Context.MODE_PRIVATE).edit().clear().commit()
    app.getSharedPreferences("push_stamps", android.content.Context.MODE_PRIVATE).edit().clear().commit()
    now = System.currentTimeMillis()
    ShellNotifications.clock = { now }
    // A headless run is only queued here, never run (PushServiceRoboTest).
    WorkManagerTestInitHelper.initializeTestWorkManager(app, Configuration.Builder().setExecutor { }.build())
  }

  private fun notice(key: String): Notification? = Robo.chat(key)

  private fun senderless(): Notification? = notice("ann@x\u001f")

  /**
   * A push naming no chat for ann@x, as push_android.rs opens a contentless
   * one: kept for its run (SenderlessPushTest), and here the run failed, so
   * its senderless notice goes up (PushConnectWorker.fallback; the quarter
   * hour's limit is SenderlessPushTest's, not this test's).
   */
  private fun senderlessPush() {
    NativeFake.opened = """{"acc":"ann@x","jid":"","chat":"","kind":"alert","title":"another.im","body":"New message (ann@x)","count":1}"""
    Robolectric.buildService(PushServiceImpl::class.java).create().get().onMessage(PushMessage(byteArrayOf(1), true), "default")
    app.getSharedPreferences("push_connect", android.content.Context.MODE_PRIVATE).edit().remove("senderless_at:ann@x").commit()
    PushConnectWorker.fallback(app, PushConnect.take(app, Long.MAX_VALUE))
  }

  /** The connected session's notice of elena's message, the phone locked: sealed (MainActivity.showLocked). */
  private fun liveLocked() =
    ShellNotifications.showLocked(app, elena, "elena", PushNotices.newMessages(1), "ann@x", "elena@y", 1, ids = listOf("m1"))

  @Test fun theSessionsNoticeFirstThenTheSenderlessPushIsOneNotice() {
    liveLocked()
    now += 800
    senderlessPush()
    assertNotNull(notice(elena))
    assertNull("no senderless notice beside the chat's", senderless())
  }

  @Test fun theSenderlessPushFirstIsWithdrawnByTheChatsNotice() {
    senderlessPush()
    assertNotNull(senderless())
    now += 800
    ShellNotifications.showMessage(app, elena, "elena", "hi", "ann@x", "elena@y", unread = 1, ids = listOf("m1"), ts = now - 1_000)
    assertNotNull(notice(elena))
    assertNull("the senderless notice goes", senderless())
  }

  @Test fun aSealedPushNamingTheChatWithdrawsItToo() {
    senderlessPush()
    now += 500
    ShellNotifications.showSealed(app, elena, "elena", PushNotices.newMessages(1), "ann@x", "elena@y", 1, ids = listOf("m1"))
    assertNull(senderless())
  }

  @Test fun aSenderlessPushLongAfterTheChatsNoticeIsStillShown() {
    liveLocked()
    now += PushNotices.REPEAT_WINDOW_MS + 1_000
    senderlessPush()
    val n = senderless()!!
    assertEquals("another.im", n.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
    assertNotNull(notice(elena))
  }

  @Test fun anotherAccountsChatLeavesTheSenderlessNoticeBe() {
    senderlessPush()
    ShellNotifications.showMessage(app, "bea@z\u001felena@y", "elena", "hi", "bea@z", "elena@y", unread = 1, ts = now - 1_000)
    assertNotNull(senderless())
    // nor does a senderless push wait on another account's chat
    Robo.nm.cancelAll()
    ShellNotifications.forgetChatTold()
    ShellNotifications.showMessage(app, "bea@z\u001fcarl@y", "carl", "yo", "bea@z", "carl@y", unread = 1, ts = now - 500)
    senderlessPush()
    assertNotNull(senderless())
  }

  @Test fun aContactRequestIsNoMessageAndLeavesItBe() {
    senderlessPush()
    ShellNotifications.showRequest(app, "ann@x", "reed@y", "Reed", "Wants to be your contact")
    assertNotNull(senderless())
    assertFalse(Robo.notices().isEmpty())
  }
}
