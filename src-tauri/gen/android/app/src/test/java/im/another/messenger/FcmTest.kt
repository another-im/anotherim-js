package im.another.messenger

import android.os.Bundle
import android.os.Looper
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.messaging.RemoteMessage
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf

/*
 * Google push's half (Fcm.kt, FcmService.kt): whether Play services are there, the
 * token asked of Firebase and handed to PushServiceImpl, and FcmService's
 * data messages ending as a UnifiedPush push does. Robolectric has no Play
 * services, which is the "not available" side; Firebase is initialised with
 * a test project and cannot reach its servers, which is the "no token" side.
 */
@RunWith(RobolectricTestRunner::class)
class FcmTest {
  private val app get() = Robo.app

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
    PushServiceImpl.fcmPrefs(app).edit().clear().commit()
  }

  private fun firebase() {
    if (FirebaseApp.getApps(app).isEmpty()) {
      FirebaseApp.initializeApp(
        app,
        FirebaseOptions.Builder().setApplicationId("1:1:android:1").setApiKey("AIzaTest").setProjectId("test").setGcmSenderId("1").build(),
      )
    }
  }

  @Test fun withoutPlayServicesFcmIsNotTheWayAndStoppingItDoesNothing() {
    assertFalse(Fcm.available(app))
    Fcm.stop(app)
    assertEquals("", JSONObject(PushServiceImpl.status(app).toString()).getString("via"))
  }

  @Test fun aTokenFirebaseCannotGiveIsSaidToThePage() {
    firebase()
    val s = Shell()
    Fcm.fetch(app)
    Shell.waitFor("Firebase's answer") { s.page.calls("__anotherPushEndpoint").isNotEmpty() }
    val told = JSONObject(s.page.calls("__anotherPushEndpoint").last().substringAfter("(").removeSuffix(")"))
    assertEquals("", told.getString("endpoint"))
    assertTrue(told.getString("error").isNotEmpty())
    assertEquals("", PushServiceImpl.fcmPrefs(app).getString("token", ""))
  }

  @Test fun theServicesDataMessageEndsAsAPushAndANewTokenIsKept() {
    val service = Robolectric.buildService(FcmService::class.java).create().get()
    NativeFake.appUp = true
    NativeFake.opened = """{"acc":"ann@x","jid":"bob@x","count":2}"""
    service.onMessageReceived(RemoteMessage(Bundle().apply { putString("apushEncrypted", "ENC"); putString("apushKind", "message") }))
    shadowOf(Looper.getMainLooper()).idle()
    assertEquals(1, Robo.notices().size)
    // Said to be FCM's, where the sealed summary names the account (push_android.rs push_account).
    assertEquals(listOf(true), NativeFake.openedFcm.toList())
    // A wake-up has nothing to show.
    Robo.nm.cancelAll()
    service.onMessageReceived(RemoteMessage(Bundle().apply { putString("apushKind", "wake") }))
    assertTrue(Robo.notices().isEmpty())
    service.onNewToken("tok")
    assertEquals("tok", PushServiceImpl.fcmPrefs(app).getString("token", ""))
  }

  // The owner, 2026-12-07 (DoublePushTest): a senderless FCM push (the
  // public App Server's, contentless, tagged) as the connected session
  // told of the message is no second notice, in either order.
  @Test fun aSenderlessFcmPushBesideTheSessionsNoticeIsOneNotice() {
    val service = Robolectric.buildService(FcmService::class.java).create().get()
    val chat = Pair(ChatNotices.key("ann@x\u001felena@y"), NoticeIds.CHAT_ID)
    val senderless = Pair(ChatNotices.key("ann@x\u001f"), NoticeIds.CHAT_ID)
    val push = RemoteMessage(Bundle().apply { putString("apushKind", "message"); putString("apushTag", "T1") })
    val opened = """{"acc":"ann@x","jid":"","chat":"","kind":"alert","title":"another.im","body":"New message (ann@x)","count":1}"""
    NativeFake.appUp = true
    NativeFake.opened = opened
    ShellNotifications.showLocked(app, "ann@x\u001felena@y", "elena", PushNotices.newMessages(1), "ann@x", "elena@y", 1, ids = listOf("m1"))
    service.onMessageReceived(push)
    shadowOf(Looper.getMainLooper()).idle()
    assertTrue(Robo.notices().containsKey(chat))
    assertFalse(Robo.notices().containsKey(senderless))
    // the push first: it names no chat, so only the quiet notice goes up
    // (SenderlessPushTest), which the session's notice for the chat takes down
    Robo.reset()
    Robo.grantNotifications()
    NativeFake.appUp = true
    NativeFake.opened = opened
    service.onMessageReceived(push)
    shadowOf(Looper.getMainLooper()).idle()
    assertEquals(PushNotices.QUIET_CHANNEL, Robo.notices()[senderless]?.channelId)
    ShellNotifications.showMessage(app, "ann@x\u001felena@y", "elena", "hi", "ann@x", "elena@y", unread = 1, ts = System.currentTimeMillis() - 1_000)
    assertTrue(Robo.notices().containsKey(chat))
    assertFalse(Robo.notices().containsKey(senderless))
  }

  // H7: FCM dropped what it held for this phone (over 100 pending, or a month):
  // a catch-up run fetches it rather than wait for the app to be opened.
  @Test fun messagesFcmDroppedStartACatchUp() {
    androidx.work.testing.WorkManagerTestInitHelper.initializeTestWorkManager(app, androidx.work.Configuration.Builder().setExecutor { }.build())
    val service = Robolectric.buildService(FcmService::class.java).create().get()
    service.onDeletedMessages()
    assertEquals(1, androidx.work.WorkManager.getInstance(app).getWorkInfosForUniqueWork(PushConnectWorker.WORK).get().size)
  }
}
