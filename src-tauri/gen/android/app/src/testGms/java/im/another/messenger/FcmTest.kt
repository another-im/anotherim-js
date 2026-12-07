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
 * The gms build's FCM half (src/gms): whether Play services are there, the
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
}
