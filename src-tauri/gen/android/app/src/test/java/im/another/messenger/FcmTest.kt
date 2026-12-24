package im.another.messenger

import android.os.Bundle
import android.os.Looper
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.messaging.RemoteMessage
import org.json.JSONObject
import org.junit.After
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
 * Google push's half (Fcm.kt, FcmService.kt): when Firebase runs in the
 * process and when nothing of it does, the token asked for and handed to
 * PushServiceImpl, a push and a new token into a fresh process, and
 * FcmService's data messages ending as a UnifiedPush push does. The apk
 * under test has no google-services.json, so the project comes from
 * [firebase]; it cannot reach its servers, which is the "no token" side.
 */
@RunWith(RobolectricTestRunner::class)
class FcmTest {
  private val app get() = Robo.app

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
    PushServiceImpl.fcmPrefs(app).edit().clear().commit()
    PushServiceImpl.choicePrefs(app).edit().clear().commit()
    org.unifiedpush.android.connector.UnifiedPush.forceRemoveDistributor(app)
    closed()
  }

  @After fun tearDown() {
    PushServiceImpl.playServices = play
    closed()
  }

  private val play = PushServiceImpl.playServices

  /** No Firebase in the process, as a fresh one has it. */
  private fun closed() {
    for (a in FirebaseApp.getApps(app)) a.delete()
  }

  private fun firebase() {
    if (FirebaseApp.getApps(app).isEmpty()) {
      FirebaseApp.initializeApp(
        app,
        FirebaseOptions.Builder().setApplicationId("1:1:android:1").setApiKey("AIzaTest").setProjectId("test").setGcmSenderId("1").build(),
      )
    }
  }

  @Test fun withoutPlayServicesOrTheProjectsFileGooglePushIsNotTheWay() {
    assertFalse(Fcm.available(app))
    Fcm.stop(app)
    assertEquals("", JSONObject(PushServiceImpl.status(app).toString()).getString("via"))
    assertFalse(Fcm.started(app))
  }

  // -- nothing of Google's runs unless Google push is the way -------------------

  @Test fun theManifestStartsNoFirebaseWithTheProcess() {
    val providers = app.packageManager.getPackageInfo(app.packageName, android.content.pm.PackageManager.GET_PROVIDERS).providers.orEmpty()
    assertTrue(providers.isNotEmpty())
    assertTrue(providers.none { it.name.contains("firebase", ignoreCase = true) })
    assertFalse(Fcm.started(app))
  }

  @Test fun firebaseIsNotTouchedWhileTheWayIsNotGoogle() {
    PushServiceImpl.playServices = { true }
    // Turned down, off, or a push app picked: the page's start, its register and its withdrawal.
    val cases = listOf<() -> Unit>(
      { PushServiceImpl.choicePrefs(app).edit().putBoolean("google", false).commit() },
      { PushServiceImpl.setOff(app, true) },
      {
        Robo.installDistributor("io.heckel.ntfy", "ntfy")
        PushServiceImpl.chooseDistributor(app, "io.heckel.ntfy")
      },
    )
    for ((i, case) in cases.withIndex()) {
      PushServiceImpl.choicePrefs(app).edit().clear().commit()
      case()
      PushServiceImpl.status(app)
      runCatching { PushServiceImpl.register(app, "VAPID") }
      assertFalse("case $i", Fcm.start(app))
      Robolectric.buildService(FcmService::class.java).create()
      PushServiceImpl.unregister(app)
      assertFalse("case $i", Fcm.started(app))
    }
  }

  @Test fun leavingGooglePushDeletesTheTokenAndClosesFirebase() {
    PushServiceImpl.playServices = { true }
    firebase()
    PushServiceImpl.fcmPrefs(app).edit().putString("token", "tok").commit()
    com.google.firebase.messaging.FirebaseMessaging.getInstance().isAutoInitEnabled = true
    PushServiceImpl.setOff(app, true)
    Fcm.stop(app)
    assertFalse(app.getSharedPreferences("com.google.firebase.messaging", android.content.Context.MODE_PRIVATE).getBoolean("auto_init", true))
    Shell.waitFor("Firebase closed") { !Fcm.started(app) }
    // Turned on again before it was done: it stays.
    PushServiceImpl.setOff(app, false)
    firebase()
    PushServiceImpl.fcmPrefs(app).edit().putString("token", "tok").commit()
    Fcm.stop(app)
    repeat(20) {
      Thread.sleep(20)
      shadowOf(Looper.getMainLooper()).idle()
    }
    assertTrue(Fcm.started(app))
  }

  // -- a process the system started for a push ----------------------------------

  /** What Play services hands the app: FirebaseInstanceIdReceiver starts the service with this. */
  private fun fcmIntent(vararg data: Pair<String, String>) = android.content.Intent("com.google.android.c2dm.intent.RECEIVE").apply {
    putExtra("google.message_id", "0:${System.nanoTime()}")
    putExtra("from", "1")
    for ((k, v) in data) putExtra(k, v)
  }

  @Test fun aPushIntoAFreshProcessIsShownThoughNoFirebaseRuns() {
    // Google push is not (or no longer) the way: nothing starts Firebase, the push is shown all the same.
    PushServiceImpl.playServices = { false }
    NativeFake.appUp = true
    NativeFake.opened = """{"acc":"ann@x","jid":"bob@x","count":2}"""
    val service = Robolectric.buildService(FcmService::class.java).create().get()
    service.handleIntent(fcmIntent("apushEncrypted" to "ENC", "apushKind" to "message"))
    shadowOf(Looper.getMainLooper()).idle()
    assertEquals(1, Robo.notices().size)
    assertFalse(Fcm.started(app))
  }

  @Test fun aPushIntoAFreshProcessStartsFirebaseWhereGooglePushIsTheWay() {
    PushServiceImpl.playServices = { true }
    NativeFake.appUp = true
    NativeFake.opened = """{"acc":"ann@x","jid":"bob@x","count":2}"""
    // The project's strings are not in the apk under test: a start is tried and finds none, and the push is shown.
    val service = Robolectric.buildService(FcmService::class.java).create().get()
    assertTrue(PushServiceImpl.viaGoogle(app))
    service.handleIntent(fcmIntent("apushEncrypted" to "ENC", "apushKind" to "message"))
    shadowOf(Looper.getMainLooper()).idle()
    assertEquals(1, Robo.notices().size)
    // With the project there, it runs: Firebase renews a token that needs it from here on.
    firebase()
    assertTrue(Fcm.start(app))
  }

  @Test fun aRefreshedTokenIntoAFreshProcessIsKeptAndDeclared() {
    PushServiceImpl.playServices = { true }
    androidx.work.testing.WorkManagerTestInitHelper.initializeTestWorkManager(app, androidx.work.Configuration.Builder().setExecutor { }.build())
    PushServiceImpl.fcmPrefs(app).edit().putString("token", "old").commit()
    PushTargets.remember(app, """{"acc":"ann@x","service":"push.x","node":"old","options":{"pushModule":"fcm"},"muteLists":false,"tag":"T","via":"fcm"}""")
    val service = Robolectric.buildService(FcmService::class.java).create().get()
    // As Firebase hands it over: FirebaseMessaging.invokeOnTokenRefresh.
    service.handleIntent(android.content.Intent("com.google.firebase.messaging.NEW_TOKEN").putExtra("token", "new"))
    assertEquals("new", PushServiceImpl.fcmPrefs(app).getString("token", ""))
    // No page and no backend: a run declares it.
    assertTrue(PushTargets.wanted(app))
    assertEquals("new", PushTargets.changes(PushTargets.all(app), PushServiceImpl.status(app)).single().newNode)
    PushTargets.clear(app)
  }

  @Test fun aTokenFirebaseCannotGiveIsSaidToThePage() {
    PushServiceImpl.playServices = { true }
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
