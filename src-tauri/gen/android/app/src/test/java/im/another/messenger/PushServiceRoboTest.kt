package im.another.messenger

import android.app.Notification
import android.content.ComponentName
import android.content.Context
import android.content.IntentFilter
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.ApplicationInfo
import android.content.pm.ResolveInfo
import android.content.pm.PackageInfo
import android.os.Looper
import androidx.work.Configuration
import androidx.work.WorkManager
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
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.data.PublicKeySet
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage

/*
 * The distributor's side (PushServiceImpl): the endpoint kept and handed to
 * the page, a push opened and turned into a ringing call, a run of the
 * headless backend, or the sealed summary -- muted chats dropped or kept
 * quiet, a repeat updating without a second sound -- and the registration
 * with a distributor or without one. PushCrypto's open is NativeFake's.
 */
@RunWith(RobolectricTestRunner::class)
class PushServiceRoboTest {
  private val app get() = Robo.app

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
    PushServiceImpl.prefs(app).edit().clear().commit()
    PushServiceImpl.fcmPrefs(app).edit().clear().commit()
    PushServiceImpl.choicePrefs(app).edit().clear().commit()
    app.getSharedPreferences("push_connect", Context.MODE_PRIVATE).edit().clear().commit()
    app.getSharedPreferences("push_targets", Context.MODE_PRIVATE).edit().clear().commit()
    app.getSharedPreferences("push_mutes", Context.MODE_PRIVATE).edit().clear().commit()
    app.getSharedPreferences("push_stamps", Context.MODE_PRIVATE).edit().clear().commit()
    app.getSharedPreferences("account_names", Context.MODE_PRIVATE).edit().clear().commit()
    // The run is PushConnectWorkerTest's: here it is only queued, never run.
    WorkManagerTestInitHelper.initializeTestWorkManager(app, Configuration.Builder().setExecutor { }.build())
  }

  private fun service() = Robolectric.buildService(PushServiceImpl::class.java).create().get()

  private fun open(json: String) {
    NativeFake.opened = json
  }

  private fun chat(acc: String, jid: String): Notification? = Robo.chat("$acc\u001f$jid")

  private fun queued() = WorkManager.getInstance(app).getWorkInfosForUniqueWork(PushConnectWorker.WORK).get()

  // -- what the distributor says --------------------------------------------------

  @Test fun theEndpointIsKeptAndThePageTold() {
    val s = Shell()
    service().onNewEndpoint(PushEndpoint("https://push.example/abc", PublicKeySet("P256", "AUTH"), false), "default")
    val p = PushServiceImpl.prefs(app)
    assertEquals("https://push.example/abc", p.getString("endpoint", ""))
    assertEquals("P256", p.getString("p256dh", ""))
    assertEquals("AUTH", p.getString("auth", ""))
    val told = JSONObject(s.page.calls("__anotherPushEndpoint").single().substringAfter("__anotherPushEndpoint(").removeSuffix(")"))
    assertEquals("https://push.example/abc", told.getString("endpoint"))
    // When it came, for a page that missed the call (state/push.ts).
    val at = p.getLong("endpoint_at", 0L)
    assertTrue(at > 0L)
    assertEquals(at, told.getLong("endpoint_at"))
    // An endpoint without keys (no VAPID key given): nothing kept, and the
    // page told at once rather than left to its timeout.
    service().onNewEndpoint(PushEndpoint("https://push.example/other", null, false), "default")
    assertEquals("https://push.example/abc", p.getString("endpoint", ""))
    val keyless = JSONObject(s.page.calls("__anotherPushEndpoint").last().substringAfter("(").removeSuffix(")"))
    assertEquals("the distributor's endpoint came without keys", keyless.getString("error"))
  }

  @Test fun aFailedOrEndedRegistrationIsSaidToThePage() {
    val s = Shell()
    service().onRegistrationFailed(FailedReason.NETWORK, "default")
    assertEquals("NETWORK", JSONObject(s.page.calls("__anotherPushEndpoint").last().substringAfter("(").removeSuffix(")")).getString("error"))
    // The distributor out for now: said too, not left to the page's timeout.
    service().onTempUnavailable("default")
    assertEquals("TEMP_UNAVAILABLE", JSONObject(s.page.calls("__anotherPushEndpoint").last().substringAfter("(").removeSuffix(")")).getString("error"))
    PushServiceImpl.prefs(app).edit().putString("endpoint", "x").commit()
    service().onUnregistered("default")
    assertEquals("", PushServiceImpl.prefs(app).getString("endpoint", ""))
    assertEquals("", JSONObject(s.page.calls("__anotherPushEndpoint").last().substringAfter("(").removeSuffix(")")).getString("endpoint"))
    // With no page: kept quiet, nothing thrown.
    s.controller.pause().stop().destroy()
    service().onTempUnavailable("default")
    service().onRegistrationFailed(FailedReason.INTERNAL_ERROR, "default")
    service().onUnregistered("default")
  }

  // -- a push ----------------------------------------------------------------------

  @Test fun aPushWithNoActivityUpShowsItsSummaryAtOnceAndStartsAHeadlessRun() {
    // The summary rings now, not
    // when the run gets to it (minutes to hours once the expedited quota is
    // spent); the run is queued after it and keeps it as shown.
    open("""{"acc":"ann@x","jid":"bob@x","count":2,"ids":["m1"]}""")
    service().onMessage(PushMessage(byteArrayOf(1), true), "default")
    val n = chat("ann@x", "bob@x")!!
    assertEquals(PushNotices.newMessages(2), n.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    assertEquals(PushNotices.CHANNEL, n.channelId)
    assertFalse(androidx.core.app.NotificationCompat.getGroupAlertBehavior(n) == androidx.core.app.NotificationCompat.GROUP_ALERT_SUMMARY)
    val pending = PushConnect.pending(app).single()
    assertEquals("bob@x", pending.jid)
    assertEquals(2, pending.count)
    assertFalse(pending.quiet)
    assertTrue(pending.shown)
    assertEquals(listOf("m1"), pending.ids)
    assertTrue(queued().isNotEmpty())
    assertTrue(PushNotices.toldByPush("ann@x\u001fbob@x", listOf("m1")))
  }

  // The owner, 2026-12-04 (gms): a room's notice opened "the room with old
  // messages", a 1:1 chat with the room's bare address that an older build
  // had filled. A room's push names the room bare (mod_apush's sender);
  // push_android.rs adds the room's own chat, which the tap opens.
  @Test fun aRoomsPushOpensTheRoomsOwnChatNeverA1to1WithItsBareAddress() {
    open("""{"acc":"ann@x","jid":"room@muc.x","chat":"room@muc.x?join","title":"carol · Room","count":1,"ids":["m9"]}""")
    service().onMessage(PushMessage(byteArrayOf(1), true), "default")
    val n = chat("ann@x", "room@muc.x")!!
    val tap = shadowOf(n.contentIntent).savedIntent
    assertEquals(ShellNotifications.ACTION_OPEN, tap.action)
    assertEquals("ann@x", tap.getStringExtra(ShellNotifications.EXTRA_ACC))
    assertEquals("room@muc.x?join", tap.getStringExtra(ShellNotifications.EXTRA_JID))
    // the run's kept summary opens the room as well, the key the bare address's
    val pending = PushConnect.pending(app).single()
    assertEquals("room@muc.x?join", pending.jid)
    assertEquals("ann@x\u001froom@muc.x", pending.key)
    // a person's push opens the person's chat
    open("""{"acc":"ann@x","jid":"bob@x","count":1}""")
    service().onMessage(PushMessage(byteArrayOf(1), true), "default")
    assertEquals("bob@x", shadowOf(chat("ann@x", "bob@x")!!.contentIntent).savedIntent.getStringExtra(ShellNotifications.EXTRA_JID))
  }

  @Test fun aPushTheConnectorCouldNotDecryptOrOpenIsDropped() {
    // One whose envelope does not open is dropped as before.
    open("""{"error":"bad tag"}""")
    service().onMessage(PushMessage(byteArrayOf(1), true), "default")
    assertTrue(PushConnect.pending(app).isEmpty())
    assertTrue(Robo.notices().isEmpty())
    // One the connector cannot decrypt is no message to open either, but
    // says something came, quietly, and has the app catch up and register
    // again (RouteHealthTest, M15).
    service().onMessage(PushMessage(byteArrayOf(1), false), "default")
    assertTrue(PushConnect.pending(app).isEmpty())
    assertTrue(Robo.notices().values.all { it.channelId == PushNotices.QUIET_CHANNEL || it.flags and Notification.FLAG_GROUP_SUMMARY != 0 })
  }

  @Test fun aUnifiedPushPushIsNeverSaidToBeFcmsSoItsSummaryCannotNameTheAccount() {
    // One server's push whose summary names another account of the user's is
    // refused in push_android.rs; here: what comes over UnifiedPush is never FCM's.
    open("""{"error":"the summary names another account than the push's tag"}""")
    service().onMessage(PushMessage(byteArrayOf(1), true), "default")
    assertEquals(listOf(false), NativeFake.openedFcm.toList())
    assertTrue(Robo.notices().isEmpty())
    assertTrue(PushConnect.pending(app).isEmpty())
  }

  @Test fun inFrontTheLiveSessionSpeaksForItself() {
    MainActivity.inFront = true
    open("""{"acc":"ann@x","jid":"bob@x"}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    assertTrue(PushConnect.pending(app).isEmpty())
    assertTrue(Robo.notices().isEmpty())
  }

  private fun wakes() = WorkManager.getInstance(app).getWorkInfosForUniqueWork(PushWakeWorker.WORK).get()

  @Test fun withTheAppsBackendUpOutOfSightAPushWakesItAndInFrontNot() {
    // The app's own backend syncs on a push too.
    NativeFake.appUp = true
    open("""{"acc":"ann@x","jid":"bob@x","count":1}""")
    MainActivity.inFront = true
    PushServiceImpl.deliver(app, byteArrayOf(1))
    assertTrue(wakes().isEmpty())
    MainActivity.inFront = false
    PushServiceImpl.deliver(app, byteArrayOf(1))
    assertEquals(1, wakes().size)
    // No backend of the app's: the headless run's, not a wake.
    NativeFake.appUp = false
    WorkManager.getInstance(app).cancelAllWork()
    WorkManager.getInstance(app).pruneWork()
    PushServiceImpl.deliver(app, byteArrayOf(1))
    assertTrue(wakes().isEmpty())
    assertTrue(queued().isNotEmpty())
  }

  @Test fun withTheAppsBackendUpTheSummaryShowsAndARepeatIsQuiet() {
    NativeFake.appUp = true
    open("""{"acc":"ann@x","jid":"bob@x","count":1,"silent":true}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    val n = chat("ann@x", "bob@x")!!
    assertEquals(PushNotices.newMessages(1), n.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    assertEquals(PushNotices.QUIET_CHANNEL, n.channelId)
    open("""{"acc":"ann@x","jid":"bob@x","count":3}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    assertEquals(PushNotices.newMessages(3), chat("ann@x", "bob@x")!!.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
  }

  @Test fun aReadPushWithdrawsTheChatsNoticeAndItsKeptSummaryAndWakesNothing() {
    // The summary's notice up, with the app's backend out of sight.
    NativeFake.appUp = true
    open("""{"acc":"ann@x","jid":"alice@x","count":7}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    open("""{"acc":"ann@x","jid":"bob@x","count":1}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    assertNotNull(chat("ann@x", "alice@x"))
    WorkManager.getInstance(app).cancelAllWork()
    WorkManager.getInstance(app).pruneWork()
    // Read on the desktop: mod_apush's read push for alice.
    open("""{"acc":"ann@x","jid":"alice@x","kind":"read"}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    assertNull(chat("ann@x", "alice@x"))
    assertNotNull(chat("ann@x", "bob@x"))
    assertTrue(wakes().isEmpty())
    // No app up: the summary a run would fall back on goes too, and no run starts.
    NativeFake.appUp = false
    open("""{"acc":"ann@x","jid":"alice@x","count":2}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    assertEquals(listOf("alice@x"), PushConnect.pending(app).map { it.jid })
    WorkManager.getInstance(app).cancelAllWork()
    WorkManager.getInstance(app).pruneWork()
    open("""{"acc":"ann@x","jid":"alice@x","kind":"read"}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    assertTrue(PushConnect.pending(app).isEmpty())
    assertTrue(queued().isEmpty())
  }

  @Test fun aReadPushOlderThanTheNewestMessagePushedKeepsItsNoticeAndSummary() {
    // The app killed: message 2's push (server time 2000) came before the
    // read of message 1 (server time 1000), which travels at lower priority.
    NativeFake.appUp = false
    // Server times of a moment ago (a message's push a day old is not shown).
    val b = System.currentTimeMillis() - 60_000
    open("""{"acc":"ann@x","jid":"alice@x","count":1,"t":${b + 1000}}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    open("""{"acc":"ann@x","jid":"alice@x","count":2,"t":${b + 2000}}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    assertNotNull(chat("ann@x", "alice@x"))
    WorkManager.getInstance(app).cancelAllWork()
    WorkManager.getInstance(app).pruneWork()
    open("""{"acc":"ann@x","jid":"alice@x","kind":"read","t":${b + 1000}}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    // message 2's notice stays, and the summary the headless run falls back on
    assertNotNull(chat("ann@x", "alice@x"))
    assertEquals(listOf("alice@x"), PushConnect.pending(app).map { it.jid })
    // another chat's stamp is not this one's
    open("""{"acc":"ann@x","jid":"bob@x","count":1,"t":${b + 5000}}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    WorkManager.getInstance(app).cancelAllWork()
    WorkManager.getInstance(app).pruneWork()
    // the read of message 2 (or later): withdrawn, the summary forgotten
    open("""{"acc":"ann@x","jid":"alice@x","kind":"read","t":${b + 2000}}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    assertNull(chat("ann@x", "alice@x"))
    assertEquals(listOf("bob@x"), PushConnect.pending(app).map { it.jid })
    // a read with no time (an older server) withdraws as before
    open("""{"acc":"ann@x","jid":"bob@x","kind":"read"}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    assertNull(chat("ann@x", "bob@x"))
    assertTrue(PushConnect.pending(app).isEmpty())
    assertTrue(queued().isEmpty())
  }

  @Test fun aReadPushThatDoesNotOpenOrNamesNoChatShowsNothingAndWakesNothing() {
    // The phone's app killed (no backend up): a read push is never a
    // notice, a sound or a run, though its envelope did not open (a key made
    // again) or its summary names no chat, which alone reads as "New message".
    NativeFake.appUp = false
    val read = """{"v":2,"kind":"read","t":""}""".toByteArray()
    open("""{"error":"the envelope does not open with this key"}""")
    PushServiceImpl.deliver(app, read)
    open("""{"acc":"ann@x","jid":"","kind":"alert","title":"","body":"New message","count":1}""")
    PushServiceImpl.deliver(app, read)
    assertTrue(Robo.notices().isEmpty())
    assertTrue(queued().isEmpty())
    assertTrue(wakes().isEmpty())
    assertTrue(PushConnect.pending(app).isEmpty())
    // The same summary in a message's body names no chat: kept for a run,
    // nothing shown now (SenderlessPushTest).
    PushServiceImpl.deliver(app, """{"v":2,"kind":"message","t":""}""".toByteArray())
    assertTrue(Robo.notices().isEmpty())
    assertFalse(PushConnect.pending(app).single().shown)
    assertEquals(1, queued().size)
  }

  @Test fun aSenderlessPushNamesTheAccountByItsNameAndOffersNoSystemActions() {
    // Issue #282: "New message (ann@x)" read as an e-mail address, and
    // Android offered "Email contact" under it; the account by its name.
    // With the app's backend out of sight the quiet notice goes up at once (SenderlessPushTest).
    NativeFake.appUp = true
    AccountNames.save(app, "Ann@x", "Ann Lee")
    open("""{"acc":"ann@x","jid":"","kind":"alert","title":"another.im","body":"New message (ann@x)","count":1}""")
    PushServiceImpl.deliver(app, """{"v":2,"kind":"message","t":""}""".toByteArray())
    val n = chat("ann@x", "")!!
    assertEquals("New message (Ann Lee)", n.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    assertFalse(n.allowSystemGeneratedContextualActions)
    // No name (cleared): the JID, as before.
    AccountNames.save(app, "ann@x", " ")
    assertEquals("", AccountNames.of(app, "ann@x"))
  }

  @Test fun aReadPushOverFcmWithdrawsTheNoticeWhileTheAppIsFrozen() {
    // The app frozen in the background, no page: FCM's read push (apushd's
    // normal-priority data message) goes through fcmBody to deliver, and
    // the chat's notice goes without a sound or a run.
    NativeFake.appUp = false
    open("""{"acc":"ann@x","jid":"alice@x","count":3}""")
    PushServiceImpl.deliver(app, PushRoute.fcmBody(mapOf("apushEncrypted" to "AQID"))!!)
    assertNotNull(chat("ann@x", "alice@x"))
    WorkManager.getInstance(app).cancelAllWork()
    WorkManager.getInstance(app).pruneWork()
    val before = Robo.notices().size
    open("""{"acc":"ann@x","jid":"alice@x","kind":"read"}""")
    PushServiceImpl.deliver(app, PushRoute.fcmBody(mapOf("apushEncrypted" to "AQID", "apushKind" to "read"))!!)
    assertNull(chat("ann@x", "alice@x"))
    assertTrue(Robo.notices().size < before)
    assertTrue(queued().isEmpty())
    assertTrue(PushConnect.pending(app).isEmpty())
  }

  @Test fun aMutedChatsPushIsDroppedOrKeptQuietForAMention() {
    PushMutes.save(app, "ann@x", """[{"jid":"bob@x","until":"forever"},{"jid":"room@muc.x","until":"forever","mentions":true},{"jid":"q@x","until":"never","mentions":true,"quiet":true}]""")
    val before = Robo.notices().size
    open("""{"acc":"ann@x","jid":"bob@x"}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    assertTrue(PushConnect.pending(app).isEmpty())
    // a mentions-only room's push that is no mention: nothing shown, no run
    open("""{"acc":"ann@x","jid":"room@muc.x"}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    assertTrue(PushConnect.pending(app).isEmpty())
    assertEquals(before, Robo.notices().size)
    // a mention there rings
    open("""{"acc":"ann@x","jid":"room@muc.x","mention":true}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    assertFalse(PushConnect.pending(app).single().quiet)
    // a quiet chat's push is kept quiet
    open("""{"acc":"ann@x","jid":"q@x"}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    assertTrue(PushConnect.pending(app).single { it.jid == "q@x" }.quiet)
  }

  @Test fun aCallsPushRingsNowAndOneWithoutACallerIsASummary() {
    open("""{"acc":"ann@x","jid":"bob@x","kind":"voip","t":${System.currentTimeMillis()},"body":"Incoming call"}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    shadowOf(Looper.getMainLooper()).idle()
    val shell = CallsShell.current()!!
    assertNotNull(shell.coordinator.ringing(CallCoordinator.ringKey("ann@x", "bob@x")))
    Shell.waitFor("the backend woken") { NativeFake.requests.contains("conn network_changed {}") }
    // No backend in this process to take the propose: a headless run is asked for (A-3).
    assertEquals(1, queued().size)
    // No caller (an unsealed call push, NL5): nothing rings on its word; it
    // is kept for the run, whose backend rings for a real propose.
    open("""{"acc":"ann@x","jid":"","kind":"voip","t":${System.currentTimeMillis()},"body":"Incoming call","title":"another.im"}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    assertTrue(Robo.notices().values.none { it.channelId == ShellNotifications.CHANNEL })
    assertEquals("", PushConnect.pending(app).single().jid)
  }

  @Test fun aCallEndPushStopsThePushsRingAndShowsNothing() {
    // The phone rung by the call's push, the PC answering: mod_apush's callend
    // push for the same sid stops the ring, posts nothing and starts no run.
    open("""{"acc":"ann@x","jid":"bob@x","kind":"voip","t":${System.currentTimeMillis()},"body":"Incoming call","ids":["tk-9"]}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    shadowOf(Looper.getMainLooper()).idle()
    val shell = CallsShell.current()!!
    val key = CallCoordinator.ringKey("ann@x", "bob@x")
    assertNotNull(shell.coordinator.ringing(key))
    WorkManager.getInstance(app).cancelAllWork()
    WorkManager.getInstance(app).pruneWork()
    val before = Robo.notices().size
    open("""{"acc":"ann@x","jid":"bob@x","kind":"callend","ids":["tk-9"],"reason":"elsewhere"}""")
    PushServiceImpl.deliver(app, PushRoute.fcmBody(mapOf("apushEncrypted" to "AQID", "apushKind" to "callend"))!!)
    shadowOf(Looper.getMainLooper()).idle()
    assertNull(shell.coordinator.ringing(key))
    assertFalse(shell.coordinator.hasCalls())
    assertTrue(Robo.notices().size <= before)
    assertTrue(queued().isEmpty())
    // FCM's late copy of the call's push rings nothing now.
    open("""{"acc":"ann@x","jid":"bob@x","kind":"voip","t":${System.currentTimeMillis()},"body":"Incoming call","ids":["tk-9"]}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    shadowOf(Looper.getMainLooper()).idle()
    assertNull(shell.coordinator.ringing(key))
    // One whose envelope does not open: nothing at all.
    open("""{"error":"the envelope does not open with this key"}""")
    PushServiceImpl.deliver(app, """{"v":2,"kind":"callend","t":""}""".toByteArray())
    assertTrue(queued().isEmpty())
  }

  @Test fun aCallEndPushStopsThePushsRingWithTheAppInFront() {
    // Rung by the call's push, then the app came up in front (the ring stays
    // in Telecom: a watch, a car); the PC answers: the callend still stops it.
    open("""{"acc":"ann@x","jid":"bob@x","kind":"voip","t":${System.currentTimeMillis()},"body":"Incoming call","ids":["tk-7"]}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    shadowOf(Looper.getMainLooper()).idle()
    val shell = CallsShell.current()!!
    val key = CallCoordinator.ringKey("ann@x", "bob@x")
    assertNotNull(shell.coordinator.ringing(key))
    MainActivity.inFront = true
    try {
      open("""{"acc":"ann@x","jid":"bob@x","kind":"callend","ids":["tk-7"],"reason":"elsewhere"}""")
      PushServiceImpl.deliver(app, PushRoute.fcmBody(mapOf("apushEncrypted" to "AQID", "apushKind" to "callend"))!!)
      shadowOf(Looper.getMainLooper()).idle()
      assertNull(shell.coordinator.ringing(key))
      assertFalse(shell.coordinator.hasCalls())
      // Any other push in front is still the live session's.
      open("""{"acc":"ann@x","jid":"bob@x","count":1}""")
      PushServiceImpl.deliver(app, byteArrayOf(1))
      assertNull(chat("ann@x", "bob@x"))
    } finally {
      MainActivity.inFront = false
    }
  }

  @Test fun aContactRequestPushSaysSoAndStartsNoRun() {
    open("""{"acc":"ann@x","jid":"reed@x","kind":"subscribe","title":"Reed","body":"Wants to be your contact: hi","count":1,"status":"  hi,   from the meetup "}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    val n = requests("ann@x")!!
    assertEquals("Reed", n.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
    assertEquals("Wants to be your contact: hi, from the meetup", n.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    // A tap opens the one who asked.
    assertEquals("reed@x", shadowOf(n.contentIntent).savedIntent.getStringExtra(ShellNotifications.EXTRA_JID))
    assertTrue(PushConnect.pending(app).isEmpty())
    assertTrue(queued().isEmpty())
  }

  private fun requests(acc: String): Notification? = Robo.chat(ShellNotifications.requestsKey(acc))

  @Test fun manyContactRequestsAreOneNoticeAndNeverCrowdOutAMessage() {
    for (i in 1..60) {
      open("""{"acc":"ann@x","jid":"spam$i@x","kind":"subscribe","title":"spam$i","body":"Wants to be your contact","count":1}""")
      PushServiceImpl.deliver(app, byteArrayOf(1))
    }
    val n = requests("ann@x")!!
    assertEquals("Contact requests", n.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
    assertEquals("60 people want to be your contact", n.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    // The same one asking again is not counted twice.
    open("""{"acc":"ann@x","jid":"spam1@x","kind":"subscribe","title":"spam1","body":"Wants to be your contact","count":1}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    assertEquals("60 people want to be your contact", requests("ann@x")!!.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    // Another account's are its own.
    open("""{"acc":"bob@x","jid":"reed@x","kind":"subscribe","title":"Reed","body":"Wants to be your contact","count":1}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    assertEquals("Reed", requests("bob@x")!!.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
    // Swiped away (a while later): counted from one again.
    Robo.nm.cancel(ShellNotifications.requestsKey("ann@x"), NoticeIds.CHAT_ID)
    val later = System.currentTimeMillis() + 3_600_000
    ShellNotifications.clock = { later }
    open("""{"acc":"ann@x","jid":"spam2@x","kind":"subscribe","title":"spam2","body":"Wants to be your contact","count":1}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    assertEquals("spam2", requests("ann@x")!!.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
  }

  @Test fun atMostTheCapOfChatNoticesShowTheOldestGoingFirst() {
    var t = 1_000_000L
    ShellNotifications.clock = { t }
    for (i in 1..ChatNotices.MAX_CHATS + 5) {
      t += 1000
      open("""{"acc":"ann@x","jid":"c$i@x","count":1}""")
      PushServiceImpl.deliver(app, byteArrayOf(1))
    }
    val chats = Robo.notices().values.filter { it.flags and Notification.FLAG_GROUP_SUMMARY == 0 }
    assertEquals(ChatNotices.MAX_CHATS, chats.size)
    assertNull(chat("ann@x", "c1@x"))
    assertNull(chat("ann@x", "c5@x"))
    assertNotNull(chat("ann@x", "c6@x"))
    assertNotNull(chat("ann@x", "c${ChatNotices.MAX_CHATS + 5}@x"))
  }

  @Test fun aReplayedOrStaleCallsPushRingsNothing() {
    val key = CallCoordinator.ringKey("ann@x", "bob@x")
    // Past its ring: an old push sent again.
    open("""{"acc":"ann@x","jid":"bob@x","kind":"voip","t":${System.currentTimeMillis() - 3_600_000},"ids":["old-1"]}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    shadowOf(Looper.getMainLooper()).idle()
    assertNull(CallsShell.current()?.coordinator?.ringing(key))
    assertTrue(Robo.notices().isEmpty())
    assertTrue(queued().isEmpty())
    // No time (mod_apush before it stamped calls): rung; the same sid again, into a new process, is not.
    open("""{"acc":"ann@x","jid":"bob@x","kind":"voip","ids":["old-2"]}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    shadowOf(Looper.getMainLooper()).idle()
    assertNotNull(CallsShell.current()!!.coordinator.ringing(key))
    CallsShell.current()!!.coordinator.decline(key)
    shadowOf(Looper.getMainLooper()).idle()
    Robo.setStatic(CallsShell::class.java, "instance", null)
    PushServiceImpl.deliver(app, byteArrayOf(1))
    shadowOf(Looper.getMainLooper()).idle()
    assertNull(CallsShell.current()?.coordinator?.ringing(key))
    WorkManager.getInstance(app).cancelAllWork()
    WorkManager.getInstance(app).pruneWork()
    // A fresh one rings; the same sid sent again into a new process does not.
    val fresh = """{"acc":"ann@x","jid":"bob@x","kind":"voip","t":${System.currentTimeMillis()},"ids":["sid-3"]}"""
    open(fresh)
    PushServiceImpl.deliver(app, byteArrayOf(1))
    shadowOf(Looper.getMainLooper()).idle()
    assertNotNull(CallsShell.current()!!.coordinator.ringing(key))
    CallsShell.current()!!.coordinator.decline(key)
    shadowOf(Looper.getMainLooper()).idle()
    Robo.setStatic(CallsShell::class.java, "instance", null)
    open(fresh)
    PushServiceImpl.deliver(app, byteArrayOf(1))
    shadowOf(Looper.getMainLooper()).idle()
    assertNull(CallsShell.current()?.coordinator?.ringing(key))
  }

  @Test fun aMessagesPushADayOldIsNotShown() {
    open("""{"acc":"ann@x","jid":"bob@x","count":1,"t":${System.currentTimeMillis() - 2 * 86_400_000L}}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    assertNull(chat("ann@x", "bob@x"))
    assertTrue(PushConnect.pending(app).isEmpty())
    // An older server's, with no time, is shown as ever; so is a recent one.
    open("""{"acc":"ann@x","jid":"bob@x","count":1}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    assertNotNull(chat("ann@x", "bob@x"))
  }

  @Test fun aCallsPushStartsNoRunWhereABackendRunsAlready() {
    NativeFake.appUp = true
    open("""{"acc":"ann@x","jid":"bob@x","kind":"voip","t":${System.currentTimeMillis()},"body":"Incoming call"}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    shadowOf(Looper.getMainLooper()).idle()
    assertNotNull(CallsShell.current()!!.coordinator.ringing(CallCoordinator.ringKey("ann@x", "bob@x")))
    assertTrue(queued().isEmpty())
  }

  // -- the registration ------------------------------------------------------------------

  private fun installDistributor(pkg: String, label: String? = null) {
    val pm = shadowOf(app.packageManager)
    pm.installPackage(PackageInfo().apply {
      packageName = pkg
      applicationInfo = ApplicationInfo().apply {
        packageName = pkg
        if (label != null) nonLocalizedLabel = label
      }
    })
    val c = ComponentName(pkg, "$pkg.Distributor")
    pm.addReceiverIfNotPresent(c)
    pm.addIntentFilterForReceiver(c, IntentFilter("org.unifiedpush.android.distributor.REGISTER"))
    pm.addResolveInfoForIntent(
      Intent("org.unifiedpush.android.distributor.REGISTER"),
      ResolveInfo().apply { activityInfo = ActivityInfo().apply { packageName = pkg; name = c.className; exported = true } },
    )
  }

  private fun uninstallDistributor(pkg: String) {
    val pm = shadowOf(app.packageManager)
    pm.removeResolveInfosForIntent(Intent("org.unifiedpush.android.distributor.REGISTER"), pkg)
    pm.removeReceiver(ComponentName(pkg, "$pkg.Distributor"))
    pm.removePackage(pkg)
  }

  @Test fun withNoDistributorNothingIsRegistered() {
    assertEquals("no UnifiedPush distributor is installed", PushServiceImpl.register(app, "VAPID"))
    val status = PushServiceImpl.status(app)
    assertFalse(status.getBoolean("available"))
    assertEquals("", status.getString("via"))
    assertEquals("ENVELOPE", status.getString("envelope_key"))
    assertEquals("", status.getString("token"))
  }

  @Test fun googlesPushIsPickedNeverTakenAndAnEarlierTokenCountsAsPicked() {
    // A fresh install: not picked, and the status says so.
    assertFalse(PushServiceImpl.googleChosen(app))
    assertFalse(PushServiceImpl.status(app).getBoolean("google"))
    assertTrue(PushServiceImpl.status(app).has("google_offered"))
    // Picked and dropped through the bridge's pushUseGoogle.
    PushServiceImpl.chooseGoogle(app, true)
    assertTrue(PushServiceImpl.googleChosen(app))
    assertTrue(PushServiceImpl.status(app).getBoolean("google"))
    PushServiceImpl.chooseGoogle(app, false)
    assertFalse(PushServiceImpl.googleChosen(app))
    // An install from before the pick that had an FCM token already: picked, once, and kept.
    PushServiceImpl.choicePrefs(app).edit().clear().commit()
    PushServiceImpl.fcmPrefs(app).edit().putString("token", "old").commit()
    assertTrue(PushServiceImpl.googleChosen(app))
    PushServiceImpl.fcmPrefs(app).edit().clear().commit()
    assertTrue(PushServiceImpl.googleChosen(app))
    // A token with the reader's "no" on file stays no.
    PushServiceImpl.chooseGoogle(app, false)
    PushServiceImpl.fcmPrefs(app).edit().putString("token", "old").commit()
    assertFalse(PushServiceImpl.googleChosen(app))
  }

  @Test fun theManifestTurnsOffTheWebViewsSafeBrowsingAndMetrics() {
    // Both builds.
    val meta = app.packageManager.getApplicationInfo(app.packageName, android.content.pm.PackageManager.GET_META_DATA).metaData
    assertNotNull(meta)
    assertFalse(meta!!.getBoolean("android.webkit.WebView.EnableSafeBrowsing", true))
    assertTrue(meta.getBoolean("android.webkit.WebView.MetricsOptOut", false))
  }

  /** A VAPID public key as a server sends it: an uncompressed P-256 point, base64url. */
  private val vapid: String by lazy {
    val g = java.security.KeyPairGenerator.getInstance("EC").apply { initialize(java.security.spec.ECGenParameterSpec("secp256r1")) }
    val pub = g.generateKeyPair().public as java.security.interfaces.ECPublicKey
    fun b32(v: java.math.BigInteger) = v.toByteArray().let { if (it.size > 32) it.copyOfRange(it.size - 32, it.size) else ByteArray(32 - it.size) + it }
    val point = byteArrayOf(4) + b32(pub.w.affineX) + b32(pub.w.affineY)
    java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(point)
  }

  @Test fun aDistributorIsRegisteredWithOnceForAKey() {
    // The connector keeps its Web Push keys sealed by the Keystore.
    FakeAndroidKeyStore.install()
    installDistributor("org.example.distributor", "ntfy")
    PushServiceImpl.forgetDistributors()
    val status = PushServiceImpl.status(app)
    assertTrue(status.getBoolean("available"))
    assertEquals("unifiedpush", status.getString("via"))
    // Named as the launcher names it, for the words of a failure (push-errors.ts).
    assertEquals("ntfy", status.getString("distributor_label"))
    // A key that is not a P-256 point is refused, said, and nothing registered.
    assertEquals("the server's VAPID key is not valid", PushServiceImpl.register(app, "VAPID"))
    assertNull(Robo.getStatic(PushServiceImpl::class.java, "registeredHere"))
    // A Keystore that will not keep the Web Push keys: said too.
    FakeAndroidKeyStore.failNextLoad = java.security.KeyStoreException("Keystore down")
    assertTrue(PushServiceImpl.register(app, vapid)!!.startsWith("the distributor could not be asked: "))
    assertNull(PushServiceImpl.register(app, vapid))
    // The first installed one was saved and asked.
    assertEquals("org.example.distributor", PushServiceImpl.status(app).getString("distributor"))
    assertEquals(vapid, Robo.getStatic(PushServiceImpl::class.java, "registeredHere"))
    // The same key, an endpoint kept: not again; a failure forgets what was registered.
    PushServiceImpl.prefs(app).edit().putString("endpoint", "https://push.example/e").commit()
    assertNull(PushServiceImpl.register(app, vapid))
    service().onRegistrationFailed(FailedReason.ACTION_REQUIRED, "default")
    assertNull(Robo.getStatic(PushServiceImpl::class.java, "registeredHere"))
    PushServiceImpl.unregister(app)
    assertTrue(PushServiceImpl.fcmPrefs(app).all.isEmpty())
    FakeAndroidKeyStore.uninstall()
  }

  // -- which distributor (the owner's report 2026-12-06) --------------------------------

  /** The connector's store is one per process: what an earlier test saved there goes first. */
  private fun noSavedDistributor() {
    org.unifiedpush.android.connector.UnifiedPush.forceRemoveDistributor(app)
    PushServiceImpl.forgetDistributors()
  }

  @Test fun withMonoclesBesideNtfyNtfyIsRegisteredWithNotTheFirstInstalled() {
    noSavedDistributor()
    FakeAndroidKeyStore.install()
    // Monocles first, as the package manager listed it before ntfy.
    installDistributor("de.monocles.chat", "monocles chat")
    installDistributor("io.heckel.ntfy", "ntfy")
    PushServiceImpl.forgetDistributors()
    val status = PushServiceImpl.status(app)
    assertEquals("io.heckel.ntfy", status.getString("distributor"))
    assertEquals("ntfy", status.getString("distributor_label"))
    assertFalse(status.getBoolean("choose"))
    // Both offered to the reader, the chat app's marked.
    val list = status.getJSONArray("distributors")
    assertEquals(2, list.length())
    val byId = (0 until list.length()).map { list.getJSONObject(it) }.associateBy { it.getString("id") }
    assertTrue(byId.getValue("de.monocles.chat").getBoolean("embedded"))
    assertFalse(byId.getValue("io.heckel.ntfy").getBoolean("embedded"))
    assertEquals("monocles chat", byId.getValue("de.monocles.chat").getString("label"))
    assertNull(PushServiceImpl.register(app, vapid))
    PushServiceImpl.forgetDistributors()
    assertEquals("io.heckel.ntfy", org.unifiedpush.android.connector.UnifiedPush.getSavedDistributor(app))
    PushServiceImpl.unregister(app)
    FakeAndroidKeyStore.uninstall()
  }

  @Test fun aChatAppsDistributorAloneIsOfferedNotRegisteredWithUntilPicked() {
    noSavedDistributor()
    FakeAndroidKeyStore.install()
    installDistributor("de.monocles.chat", "monocles chat")
    PushServiceImpl.forgetDistributors()
    var status = PushServiceImpl.status(app)
    assertTrue(status.getBoolean("available"))
    assertEquals("unifiedpush", status.getString("via"))
    assertTrue(status.getBoolean("choose"))
    assertEquals("", status.getString("distributor"))
    assertEquals("", status.getString("suggested"))
    // Asked, nothing registered: the page shows the pick (push-errors.ts `choose`).
    assertEquals(PushServiceImpl.CHOOSE, PushServiceImpl.register(app, vapid))
    assertNull(Robo.getStatic(PushServiceImpl::class.java, "registeredHere"))
    assertNull(org.unifiedpush.android.connector.UnifiedPush.getSavedDistributor(app))
    // The reader picks it: kept, and registered with.
    PushServiceImpl.chooseDistributor(app, "de.monocles.chat")
    status = PushServiceImpl.status(app)
    assertFalse(status.getBoolean("choose"))
    assertEquals("de.monocles.chat", status.getString("chosen"))
    assertEquals("de.monocles.chat", status.getString("distributor"))
    assertNull(PushServiceImpl.register(app, vapid))
    assertEquals(vapid, Robo.getStatic(PushServiceImpl::class.java, "registeredHere"))
    // A package that is not a distributor here is not kept.
    PushServiceImpl.chooseDistributor(app, "org.example.gone")
    assertEquals("de.monocles.chat", PushServiceImpl.choicePrefs(app).getString("distributor", null))
    PushServiceImpl.unregister(app)
    FakeAndroidKeyStore.uninstall()
  }

  @Test fun severalDedicatedOnesAskTheReaderAndThePickIsKept() {
    noSavedDistributor()
    FakeAndroidKeyStore.install()
    installDistributor("org.unifiedpush.distributor.sunup", "Sunup")
    installDistributor("io.heckel.ntfy", "ntfy")
    PushServiceImpl.forgetDistributors()
    val status = PushServiceImpl.status(app)
    assertTrue(status.toString(), status.getBoolean("choose"))
    // The first by name suggested, not by install order.
    assertEquals("io.heckel.ntfy", status.getString("suggested"))
    assertEquals(PushServiceImpl.CHOOSE, PushServiceImpl.register(app, vapid))
    PushServiceImpl.chooseDistributor(app, "org.unifiedpush.distributor.sunup")
    assertNull(PushServiceImpl.register(app, vapid))
    PushServiceImpl.forgetDistributors()
    assertEquals("org.unifiedpush.distributor.sunup", PushServiceImpl.status(app).getString("distributor"))
    assertEquals("Sunup", PushServiceImpl.status(app).getString("distributor_label"))
    // Another pick: registered again, with the new one saved.
    PushServiceImpl.chooseDistributor(app, "io.heckel.ntfy")
    assertNull(Robo.getStatic(PushServiceImpl::class.java, "registeredHere"))
    assertNull(PushServiceImpl.register(app, vapid))
    assertEquals("io.heckel.ntfy", org.unifiedpush.android.connector.UnifiedPush.getSavedDistributor(app))
    PushServiceImpl.unregister(app)
    FakeAndroidKeyStore.uninstall()
  }

  @Test fun thePickedDistributorUninstalledIsForgottenAndThePageRegistersAgain() {
    noSavedDistributor()
    FakeAndroidKeyStore.install()
    installDistributor("org.unifiedpush.distributor.sunup", "Sunup")
    installDistributor("io.heckel.ntfy", "ntfy")
    installDistributor("de.monocles.chat", "monocles chat")
    PushServiceImpl.forgetDistributors()
    PushServiceImpl.chooseDistributor(app, "org.unifiedpush.distributor.sunup")
    assertNull(PushServiceImpl.register(app, vapid))
    val s = Shell()
    // Another app's removal changes nothing.
    PushServiceImpl.distributorGone(app, "org.example.other")
    assertTrue(s.page.calls("__anotherPushChanged").isEmpty())
    // Sunup goes: through the receiver, as the system's broadcast comes.
    uninstallDistributor("org.unifiedpush.distributor.sunup")
    DistributorGone().onReceive(app, Intent(Intent.ACTION_PACKAGE_FULLY_REMOVED, android.net.Uri.parse("package:org.unifiedpush.distributor.sunup")))
    assertNull(PushServiceImpl.choicePrefs(app).getString("distributor", null))
    assertNull(Robo.getStatic(PushServiceImpl::class.java, "registeredHere"))
    assertEquals(1, s.page.calls("__anotherPushChanged").size)
    // ntfy is the dedicated one left, Monocles never taken.
    val status = PushServiceImpl.status(app)
    assertEquals("io.heckel.ntfy", status.getString("distributor"))
    assertFalse(status.getBoolean("choose"))
    // The page registers again, with ntfy.
    assertNull(PushServiceImpl.register(app, vapid))
    // ntfy goes too: Monocles alone, the reader asked.
    uninstallDistributor("io.heckel.ntfy")
    PushServiceImpl.distributorGone(app, "io.heckel.ntfy")
    assertTrue(PushServiceImpl.status(app).getBoolean("choose"))
    assertEquals(PushServiceImpl.CHOOSE, PushServiceImpl.register(app, vapid))
    // Another action is not heard.
    DistributorGone().onReceive(app, Intent(Intent.ACTION_PACKAGE_ADDED, android.net.Uri.parse("package:io.heckel.ntfy")))
    assertEquals(2, s.page.calls("__anotherPushChanged").size)
    s.controller.pause().stop().destroy()
    PushServiceImpl.unregister(app)
    FakeAndroidKeyStore.uninstall()
  }

  // Forge #267: a gms build whose push app was uninstalled kept no background delivery until the reader acted.
  @Test fun theGmsBuildTakesGooglesPushByItselfWhenThePushAppInUseGoesAndNoneIsLeft() {
    val was = PushServiceImpl.playServices
    try {
      PushServiceImpl.playServices = { true }
      noSavedDistributor()
      FakeAndroidKeyStore.install()
      installDistributor("io.heckel.ntfy", "ntfy")
      PushServiceImpl.forgetDistributors()
      // The only push app, settled on without the reader's pick.
      assertNull(PushServiceImpl.register(app, vapid))
      assertEquals("unifiedpush", PushServiceImpl.status(app).getString("via"))
      val s = Shell()
      uninstallDistributor("io.heckel.ntfy")
      DistributorGone().onReceive(app, Intent(Intent.ACTION_PACKAGE_FULLY_REMOVED, android.net.Uri.parse("package:io.heckel.ntfy")))
      val status = PushServiceImpl.status(app)
      assertEquals("fcm", status.getString("via"))
      assertTrue(status.getBoolean("google"))
      assertEquals("gone", status.getString("fallback"))
      // The page registers again, through Google now.
      assertEquals(1, s.page.calls("__anotherPushChanged").size)
      // The reader turns to a push app again: the row's line goes.
      PushServiceImpl.chooseGoogle(app, false)
      assertEquals("", PushServiceImpl.status(app).getString("fallback"))
      s.controller.pause().stop().destroy()
    } finally {
      PushServiceImpl.playServices = was
      PushServiceImpl.unregister(app)
      FakeAndroidKeyStore.uninstall()
    }
  }

  @Test fun theReadersOwnPickGoneOrAnotherPushAppLeftOrNoGoogleTakesNoGooglePushByItself() {
    val was = PushServiceImpl.playServices
    try {
      noSavedDistributor()
      FakeAndroidKeyStore.install()
      // The reader's own pick, gone: asked, as before.
      PushServiceImpl.playServices = { true }
      installDistributor("org.unifiedpush.distributor.sunup", "Sunup")
      PushServiceImpl.forgetDistributors()
      PushServiceImpl.chooseDistributor(app, "org.unifiedpush.distributor.sunup")
      assertNull(PushServiceImpl.register(app, vapid))
      uninstallDistributor("org.unifiedpush.distributor.sunup")
      PushServiceImpl.distributorGone(app, "org.unifiedpush.distributor.sunup")
      assertEquals("", PushServiceImpl.status(app).getString("via"))
      assertFalse(PushServiceImpl.choicePrefs(app).contains("google"))
      // Another push app left: it is not Google's to take over (forge #268).
      installDistributor("io.heckel.ntfy", "ntfy")
      installDistributor("org.unifiedpush.distributor.sunup", "Sunup")
      PushServiceImpl.forgetDistributors()
      PushServiceImpl.choicePrefs(app).edit().putString("using", "org.unifiedpush.distributor.sunup").commit()
      uninstallDistributor("org.unifiedpush.distributor.sunup")
      PushServiceImpl.distributorGone(app, "org.unifiedpush.distributor.sunup")
      assertEquals("unifiedpush", PushServiceImpl.status(app).getString("via"))
      assertFalse(PushServiceImpl.choicePrefs(app).contains("google"))
      // No Play services (the free build): nothing to fall back to.
      PushServiceImpl.playServices = { false }
      PushServiceImpl.choicePrefs(app).edit().putString("using", "io.heckel.ntfy").commit()
      uninstallDistributor("io.heckel.ntfy")
      PushServiceImpl.distributorGone(app, "io.heckel.ntfy")
      assertEquals("", PushServiceImpl.status(app).getString("via"))
      assertFalse(PushServiceImpl.choicePrefs(app).contains("google"))
    } finally {
      PushServiceImpl.playServices = was
      PushServiceImpl.unregister(app)
      FakeAndroidKeyStore.uninstall()
    }
  }

  @Test fun aPushAppGoneWhileNoReceiverHeardItIsTakenAsGoneAtTheNextRegister() {
    val was = PushServiceImpl.playServices
    try {
      PushServiceImpl.playServices = { true }
      noSavedDistributor()
      PushServiceImpl.forgetDistributors()
      // Registered with it once; it went while the app was stopped.
      PushServiceImpl.choicePrefs(app).edit().putString("using", "io.heckel.ntfy").commit()
      // The page's next register finds it gone. Going on through Google needs Firebase, which the gms build's JVM has not set up.
      runCatching { PushServiceImpl.register(app, vapid) }
      assertEquals("fcm", PushServiceImpl.status(app).getString("via"))
      assertEquals("gone", PushServiceImpl.status(app).getString("fallback"))
    } finally {
      PushServiceImpl.playServices = was
      PushServiceImpl.choicePrefs(app).edit().clear().commit()
    }
  }

  // The owner's ruling, 2026-12-07: in the build without Google the push app gone falls back to staying connected.
  @Test fun theBuildWithoutGoogleStaysConnectedAgainWhenThePushAppGoesAndTheReaderSaidYes() {
    val was = ConnectedService.free
    try {
      ConnectedService.free = true
      ConnectedService.prefs(app).edit().clear().commit()
      noSavedDistributor()
      installDistributor("io.heckel.ntfy", "ntfy")
      PushServiceImpl.forgetDistributors()
      PushServiceImpl.chooseDistributor(app, "io.heckel.ntfy")
      // Said yes, then the service turned off for the push app.
      ConnectedService.setStay(app, "yes")
      shadowOf(app).clearStartedServices()
      uninstallDistributor("io.heckel.ntfy")
      DistributorGone().onReceive(app, Intent(Intent.ACTION_PACKAGE_FULLY_REMOVED, android.net.Uri.parse("package:io.heckel.ntfy")))
      assertTrue(ConnectedService.wanted(app))
      assertEquals(ConnectedService::class.java.name, shadowOf(app).nextStartedService.component!!.className)
      assertTrue(org.json.JSONObject(ConnectedService.status(app)).getBoolean("service"))
    } finally {
      ConnectedService.free = was
      ConnectedService.prefs(app).edit().clear().commit()
    }
  }

  @Test fun thePushAppGoneStartsNothingWhereTheReaderSaidNoOrAnotherTookOverOrInTheGmsBuild() {
    val was = ConnectedService.free
    try {
      ConnectedService.prefs(app).edit().clear().commit()
      noSavedDistributor()
      installDistributor("io.heckel.ntfy", "ntfy")
      installDistributor("org.unifiedpush.distributor.sunup", "Sunup")
      PushServiceImpl.forgetDistributors()
      PushServiceImpl.chooseDistributor(app, "org.unifiedpush.distributor.sunup")
      // Said no: nothing starts.
      ConnectedService.free = true
      ConnectedService.setStay(app, "no")
      shadowOf(app).clearStartedServices()
      uninstallDistributor("org.unifiedpush.distributor.sunup")
      PushServiceImpl.distributorGone(app, "org.unifiedpush.distributor.sunup")
      assertFalse(ConnectedService.wanted(app))
      assertNull(shadowOf(app).nextStartedService)
      // Said yes, but ntfy took over: nothing starts either.
      installDistributor("org.unifiedpush.distributor.sunup", "Sunup")
      PushServiceImpl.forgetDistributors()
      PushServiceImpl.chooseDistributor(app, "org.unifiedpush.distributor.sunup")
      ConnectedService.setStay(app, "yes")
      uninstallDistributor("org.unifiedpush.distributor.sunup")
      PushServiceImpl.distributorGone(app, "org.unifiedpush.distributor.sunup")
      assertEquals("io.heckel.ntfy", PushServiceImpl.status(app).getString("distributor"))
      assertFalse(ConnectedService.wanted(app))
      assertNull(shadowOf(app).nextStartedService)
      // The gms build: as before, nothing starts.
      ConnectedService.free = false
      PushServiceImpl.chooseDistributor(app, "io.heckel.ntfy")
      uninstallDistributor("io.heckel.ntfy")
      PushServiceImpl.distributorGone(app, "io.heckel.ntfy")
      assertFalse(ConnectedService.wanted(app))
      assertNull(shadowOf(app).nextStartedService)
    } finally {
      ConnectedService.free = was
      ConnectedService.prefs(app).edit().clear().commit()
    }
  }

  // The owner's ruling, 2026-12-07: Settings' Push switch turns push off on this device, and nothing turns it on again by itself.
  @Test fun pushTurnedOffIsKeptAndNoPathRegistersAgainByItself() {
    noSavedDistributor()
    upRegistered("https://push.example/old")
    assertFalse(PushServiceImpl.isOff(app))
    assertFalse(PushServiceImpl.status(app).getBoolean("off"))
    PushServiceImpl.setOff(app, true)
    // Kept in the preferences, so a restart reads it off still.
    assertTrue(PushServiceImpl.choicePrefs(app).getBoolean(PushServiceImpl.KEY_OFF, false))
    assertTrue(PushServiceImpl.isOff(app))
    val status = PushServiceImpl.status(app)
    assertTrue(status.getBoolean("off"))
    // The push app is still there: the page knows push could go through it.
    assertTrue(status.getBoolean("available"))
    // The registrations kept for a new node are gone with it.
    assertTrue(PushTargets.all(app).isEmpty())
    // A register asked for (a page, a pick) does nothing.
    assertEquals(PushServiceImpl.OFF, PushServiceImpl.register(app, vapid))
    assertNull(Robo.getStatic(PushServiceImpl::class.java, "registeredHere"))
    // A new endpoint from the distributor, with the page up or not: nothing declared, nothing queued.
    val s = Shell()
    service().onNewEndpoint(PushEndpoint("https://push.example/new", PublicKeySet("P256", "AUTH"), false), "default")
    assertTrue(s.page.calls("__anotherPushChanged").isEmpty())
    s.controller.pause().stop().destroy()
    service().onNewEndpoint(PushEndpoint("https://push.example/newer", PublicKeySet("P256", "AUTH"), false), "default")
    assertFalse(PushTargets.wanted(app))
    assertTrue(queued().isEmpty())
    assertTrue(NativeFake.requests.none { it.startsWith("push ") })
    // A Firebase token (the gms build's onNewToken): not kept, the page not told.
    PushServiceImpl.fcmToken(app, "t1")
    assertEquals("", PushServiceImpl.fcmPrefs(app).getString("token", ""))
    // On again: the normal way, a register goes to the distributor once more (whatever it answers here).
    PushServiceImpl.setOff(app, false)
    assertFalse(PushServiceImpl.status(app).getBoolean("off"))
    assertTrue(PushServiceImpl.register(app, "VAPID") != PushServiceImpl.OFF)
  }

  @Test fun pushTurnedOffInTheBuildWithoutGoogleNeverFallsBackToStayingConnected() {
    val was = ConnectedService.free
    try {
      ConnectedService.free = true
      ConnectedService.prefs(app).edit().clear().commit()
      noSavedDistributor()
      installDistributor("io.heckel.ntfy", "ntfy")
      PushServiceImpl.forgetDistributors()
      PushServiceImpl.chooseDistributor(app, "io.heckel.ntfy")
      // Said yes once, the service off for the push app; then Push turned off.
      ConnectedService.setStay(app, "yes")
      PushServiceImpl.setOff(app, true)
      shadowOf(app).clearStartedServices()
      uninstallDistributor("io.heckel.ntfy")
      DistributorGone().onReceive(app, Intent(Intent.ACTION_PACKAGE_FULLY_REMOVED, android.net.Uri.parse("package:io.heckel.ntfy")))
      assertFalse(ConnectedService.wanted(app))
      assertNull(shadowOf(app).nextStartedService)
      assertEquals("yes", ConnectedService.stay(app))
      assertTrue(PushServiceImpl.isOff(app))
    } finally {
      ConnectedService.free = was
      ConnectedService.prefs(app).edit().clear().commit()
    }
  }

  @Test fun aPickGoneWhileNoReceiverHeardIsForgottenWhenListedAgain() {
    noSavedDistributor()
    installDistributor("io.heckel.ntfy", "ntfy")
    installDistributor("de.monocles.chat", "monocles chat")
    PushServiceImpl.choicePrefs(app).edit().putString("distributor", "org.unifiedpush.distributor.sunup").commit()
    PushServiceImpl.forgetDistributors()
    val status = PushServiceImpl.status(app)
    assertEquals("", status.getString("chosen"))
    assertEquals("io.heckel.ntfy", status.getString("distributor"))
    assertNull(PushServiceImpl.choicePrefs(app).getString("distributor", null))
  }

  @Test fun theManifestHearsADistributorUninstalled() {
    val found = app.packageManager.queryBroadcastReceivers(
      Intent(Intent.ACTION_PACKAGE_FULLY_REMOVED, android.net.Uri.parse("package:io.heckel.ntfy")).setPackage(app.packageName), 0,
    )
    assertTrue(found.any { it.activityInfo.name == DistributorGone::class.java.name })
  }

  // -- FCM's half --------------------------------------------------------------------------

  @Test fun anFcmTokenIsKeptAndANewOneHasThePageRegisterAgain() {
    val s = Shell()
    PushServiceImpl.fcmToken(app, "t1")
    assertEquals("t1", PushServiceImpl.fcmPrefs(app).getString("token", ""))
    assertEquals(1, s.page.calls("__anotherPushEndpoint").size)
    assertTrue(s.page.calls("__anotherPushChanged").isEmpty())
    PushServiceImpl.fcmToken(app, "t2")
    assertEquals(1, s.page.calls("__anotherPushChanged").size)
    PushServiceImpl.fcmToken(app, "t2")
    assertEquals(1, s.page.calls("__anotherPushChanged").size)
    PushServiceImpl.fcmFailed("no Play services")
    assertEquals("no Play services", JSONObject(s.page.calls("__anotherPushEndpoint").last().substringAfter("(").removeSuffix(")")).getString("error"))
    // No page: kept for the next start.
    s.controller.pause().stop().destroy()
    PushServiceImpl.fcmToken(app, "t3")
    assertEquals("t3", PushServiceImpl.fcmPrefs(app).getString("token", ""))
    PushServiceImpl.fcmFailed("again")
  }

  // -- a new token or endpoint with no page ------------------------------------

  private fun upRegistered(endpoint: String) {
    installDistributor("org.example.distributor")
    PushServiceImpl.forgetDistributors()
    PushTargets.remember(
      app,
      JSONObject().put("acc", "ann@x").put("service", "push.x").put("node", PushTargets.encodeNode(endpoint, "P256", "AUTH", "TAG"))
        .put("options", JSONObject().put("pushModule", "webpush")).put("muteLists", false).put("tag", "TAG").put("via", "unifiedpush").toString(),
    )
    PushServiceImpl.prefs(app).edit().putString("endpoint", endpoint).putString("p256dh", "P256").putString("auth", "AUTH").commit()
  }

  @Test fun aNewEndpointWithTheAppsBackendUpIsDeclaredThroughItAtOnce() {
    upRegistered("https://push.example/old")
    NativeFake.appUp = true
    val before = PushServiceImpl.background
    PushServiceImpl.background = { it.run() }
    try {
      service().onNewEndpoint(PushEndpoint("https://push.example/new", PublicKeySet("P256", "AUTH"), false), "default")
    } finally {
      PushServiceImpl.background = before
    }
    val node = PushTargets.encodeNode("https://push.example/new", "P256", "AUTH", "TAG")
    val set = NativeFake.requests.single { it.startsWith("push set_target ") }
    assertEquals(node, JSONObject(set.removePrefix("push set_target ")).getString("node"))
    val removed = NativeFake.requests.single { it.startsWith("push remove_target ") }
    assertEquals(PushTargets.encodeNode("https://push.example/old", "P256", "AUTH", "TAG"), JSONObject(removed.removePrefix("push remove_target ")).getString("node"))
    assertFalse(PushTargets.wanted(app))
    assertEquals(node, PushTargets.all(app).single().node)
    assertTrue(queued().isEmpty())
    PushTargets.clear(app)
  }

  @Test fun aNewEndpointWithNothingUpHasAHeadlessRunDeclareItAndWithThePageUpThePageDoes() {
    upRegistered("https://push.example/old")
    service().onNewEndpoint(PushEndpoint("https://push.example/new", PublicKeySet("P256", "AUTH"), false), "default")
    assertTrue(PushTargets.wanted(app))
    assertTrue(queued().isNotEmpty())
    assertTrue(NativeFake.requests.isEmpty())
    // With the page up: it registers its accounts again itself.
    PushTargets.want(app, false)
    val s = Shell()
    service().onNewEndpoint(PushEndpoint("https://push.example/newer", PublicKeySet("P256", "AUTH"), false), "default")
    assertEquals(1, s.page.calls("__anotherPushChanged").size)
    assertFalse(PushTargets.wanted(app))
    // The page's own first endpoint is no move.
    PushServiceImpl.prefs(app).edit().clear().commit()
    service().onNewEndpoint(PushEndpoint("https://push.example/first", PublicKeySet("P256", "AUTH"), false), "default")
    assertEquals(1, s.page.calls("__anotherPushChanged").size)
    PushTargets.clear(app)
  }

  @Test fun aPushForAMessageTheLiveSessionShowedIsNotShownTwice() {
    // The server may push while the live session also delivers.
    NativeFake.appUp = true
    ShellNotifications.showMessage(app, "ann@x\u001fbob@x", "Bob", "hi", "ann@x", "bob@x", unread = 1, ids = listOf("m1", "A1"))
    ShellNotifications.withdraw(app, "ann@x\u001fbob@x")
    open("""{"acc":"ann@x","jid":"bob@x","count":1,"ids":["m1","A1"]}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    assertNull(chat("ann@x", "bob@x"))
    // Another message is shown.
    open("""{"acc":"ann@x","jid":"bob@x","count":1,"ids":["m2"]}""")
    PushServiceImpl.deliver(app, byteArrayOf(1))
    assertNotNull(chat("ann@x", "bob@x"))
  }
}
