package im.another.messenger

import android.app.Notification
import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Bundle
import android.os.Looper
import android.os.PowerManager
import androidx.work.Configuration
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.testing.TestListenableWorkerBuilder
import androidx.work.testing.WorkManagerTestInitHelper
import com.google.firebase.messaging.RemoteMessage
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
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
import org.robolectric.shadows.ShadowNetworkCapabilities
import java.time.Duration

/*
 * The server's wake for the encrypted rooms on mentions only (docs/push.md):
 * a run reads them and libtacky's notify rings; "Somebody was mentioned in
 * Team" only where nothing here can read, and only on the sender's word.
 * And the wait before a run for pushes that name no chat (PushWait).
 */
@RunWith(RobolectricTestRunner::class)
class SealedWakeTest {
  private val app get() = Robo.app
  private val room = "team@m"

  @Before fun setUp() {
    PushConnect.readHoldMs = 0
    Robo.reset()
    Robo.grantNotifications()
    for (p in listOf("push_connect", "push_targets", "push_stamps", "push_mutes")) app.getSharedPreferences(p, Context.MODE_PRIVATE).edit().clear().commit()
    WorkManagerTestInitHelper.initializeTestWorkManager(app, Configuration.Builder().setExecutor { }.build())
    PushMutes.save(app, "ann@x", """[{"jid":"$room","until":"never","mentions":true},{"jid":"other@m","until":"never","mentions":true}]""")
    online(true)
  }

  @After fun tearDown() {
    PushConnect.readHoldMs = PushConnect.READ_HOLD_MS
    NoticeWords.current = NoticeWords.English
    screen(true)
  }

  @Suppress("DEPRECATION")
  private fun screen(on: Boolean) = shadowOf(app.getSystemService(PowerManager::class.java)).turnScreenOn(on)

  private fun online(yes: Boolean) {
    val cm = app.getSystemService(ConnectivityManager::class.java)
    val caps = ShadowNetworkCapabilities.newInstance()
    if (yes) shadowOf(caps).addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    shadowOf(cm).setNetworkCapabilities(cm.activeNetwork, caps)
  }

  /** What push_android.rs makes of a sealed wake's summary. */
  private fun opened(id: String, any: Boolean, acc: String, chat: String, name: String) =
    JSONObject().put("acc", acc).put("kind", "sealed").put("t", System.currentTimeMillis()).put("ids", JSONArray(listOf(id))).put("any", any).put("count", 1).apply {
      if (any) put("jid", chat).put("chat", "$chat?join").put("title", name) else put("title", "another.im").put("body", "New message ($acc)")
    }.toString()

  private fun wake(id: String = "m1", any: Boolean = false, acc: String = "ann@x", chat: String = room, name: String = "Team") {
    NativeFake.opened = opened(id, any, acc, chat, name)
    PushServiceImpl.deliver(app, """{"v":2,"kind":"sealed","t":"TAG","enc":"BOX"}""".toByteArray())
  }

  private fun infos(work: String) = WorkManager.getInstance(app).getWorkInfosForUniqueWork(work).get()
  private fun queued(): Int = infos(PushConnectWorker.WORK).size

  /** Whether `what` asks for a run at once. */
  private fun asksForARun(what: () -> Unit): Boolean {
    PushConnectWorker.forget()
    what()
    return Robo.getStatic(PushConnectWorker::class.java, "queuedAt") as Long != 0L
  }

  private fun mention(acc: String = "ann@x", chat: String = room) = Robo.notices()[Pair(PushNotices.keyOf(acc, chat), NoticeIds.MENTION_ID)]
  private fun posted(): List<Notification> = Robo.notices().values.filter { it.flags and Notification.FLAG_GROUP_SUMMARY == 0 }
  private fun title(n: Notification?) = n?.extras?.getCharSequence(Notification.EXTRA_TITLE)?.toString()
  private fun run() = (TestListenableWorkerBuilder.from(app, PushConnectWorker::class.java).build() as PushConnectWorker).doWork()

  private fun event(module: String, name: String, args: JSONObject) = JSONArray().put("event").put(module).put("<$name>").put(args).toString()
  private fun result(token: String, data: Any?) = JSONArray().put("result").put(token).put(data ?: JSONObject.NULL).toString()
  private fun connected(acc: String = "ann@x") = event("conn", "State", JSONObject().put("acc", acc).put("state", "connected"))
  private fun catchup(done: Boolean, jid: String = "", count: Int = 0, acc: String = "ann@x") =
    event("message", if (done) "CatchupDone" else "CatchupStarted", JSONObject().put("acc", acc).put("jid", jid).put("count", count))
  private fun notify(jid: String, body: String, id: String, mention: Boolean = false, acc: String = "ann@x") =
    event("notify", "Notify", JSONObject().put("acc", acc).put("jid", jid).put("body", body).put("nick", "mira").put("unread", 1).put("mention", mention).put("id", id))
  private fun row(id: String, me: Boolean = false, unreadable: String = "") =
    JSONObject().put("origin_id", id).put("is_outgoing", false).put("mentions_me", me).apply { if (unreadable.isNotEmpty()) put("unreadable", unreadable) }

  /** libtacky behind the run; `rows` what `message history` holds, by chat. */
  private fun backend(events: List<String>, rows: Map<String, List<JSONObject>> = emptyMap(), accounts: List<String> = listOf("ann@x"), status: String = "unlocked") {
    val left = ArrayList(events)
    NativeFake.onSend = { text ->
      val f = JSONArray(text)
      val token = f.optString(3)
      when (f.getString(0) + " " + f.getString(1)) {
        "storage info" -> NativeFake.frames.add(result(token, JSONObject().put("status", status).put("split", status == "call")))
        "storage status" -> NativeFake.frames.add(result(token, status))
        "account list" -> NativeFake.frames.add(result(token, JSONArray(accounts)))
        "message history" -> NativeFake.frames.add(result(token, JSONArray(rows[f.getJSONObject(2).getString("chat")] ?: emptyList<JSONObject>())))
        "chatlist get" -> {
          NativeFake.frames.add(result(token, JSONArray()))
          NativeFake.frames.addAll(left)
          left.clear()
        }
      }
    }
  }

  // -- which push it is --------------------------------------------------------

  private fun fcm(vararg data: Pair<String, String>) {
    val service = Robolectric.buildService(FcmService::class.java).get()
    service.onMessageReceived(RemoteMessage(Bundle().apply { data.forEach { putString(it.first, it.second) } }))
  }

  @Test fun aPlainWakeStartsNoRunWithOrWithoutAnEnvelope() {
    fcm("apushKind" to "wake")
    assertTrue("not even opened", NativeFake.openedFcm.isEmpty())
    NativeFake.opened = JSONObject().put("acc", "ann@x").put("kind", "alert").put("title", "another.im").put("body", "New message (ann@x)").toString()
    fcm("apushKind" to "wake", "apushEncrypted" to "BOX")
    NativeFake.opened = JSONObject().put("error", "a sealed wake for no account here").toString()
    fcm("apushKind" to "wake", "apushEncrypted" to "BOX")
    assertEquals(0, queued())
    assertTrue(PushConnect.pending(app).isEmpty())
    assertTrue(posted().isEmpty())
    // As before for the app's own backend: woken, with nothing shown.
    NativeFake.appUp = true
    fcm("apushKind" to "wake", "apushEncrypted" to "BOX")
    assertEquals(1, infos(PushWakeWorker.WORK).size)
    assertTrue(posted().isEmpty())
  }

  @Test fun aSealedWakeStartsTheRunOverEitherWayAndShowsNothing() {
    NativeFake.opened = opened("m1", false, "ann@x", room, "")
    fcm("apushKind" to "wake", "apushEncrypted" to "BOX")
    assertEquals(listOf(true), NativeFake.openedFcm.toList())
    assertEquals(1, queued())
    assertTrue(PushConnect.pending(app).single().sealed)
    wake("m2")
    // One run for both, and it looks for both messages: they may be of two rooms.
    assertEquals(1, queued())
    assertEquals(listOf("m1", "m2"), PushConnect.pending(app).single().ids)
    assertTrue(posted().isEmpty())
  }

  @Test fun aSealedWakeAndASenderlessPushAreKeptApart() {
    NativeFake.opened = JSONObject().put("acc", "ann@x").put("title", "another.im").put("body", "New message (ann@x)").put("kind", "alert").toString()
    PushServiceImpl.deliver(app, byteArrayOf(1))
    wake()
    assertEquals(listOf(false, true), PushConnect.pending(app).map { it.sealed })
  }

  // -- the run -----------------------------------------------------------------

  @Test fun theRunRingsForTheOneNamedAndNeverSaysThatSomebodyIsLooking() {
    wake(any = true)
    backend(listOf(connected(), catchup(false), catchup(true, "$room?join", 1), notify("$room?join", "ann, look", "m1", mention = true), catchup(true)), mapOf("$room?join" to listOf(row("m1", me = true))))
    run()
    assertEquals(PushNotices.CHANNEL, Robo.chat(PushNotices.keyOf("ann@x", room))!!.channelId)
    assertNull(mention())
    // XEP-0352: an <active/> would end the server's long window.
    val said = NativeFake.sent.map { JSONArray(it) }.filter { it.getString(1) == "set_active" }.map { it.getJSONObject(2).getInt("active") }
    assertEquals(listOf(0), said)
    assertEquals("before anything else", "set_active", JSONArray(NativeFake.sent[0]).getString(1))
  }

  @Test fun aRunThatReadsAMessageNamingAnotherShowsNothingWithOrWithoutTheSendersWord() {
    for (any in listOf(false, true)) {
      wake(any = any)
      backend(listOf(connected(), catchup(false), catchup(true, "$room?join", 1), catchup(true)), mapOf("$room?join" to listOf(row("m1"))))
      run()
      assertTrue("any $any", posted().isEmpty())
      assertTrue(PushConnect.pending(app).isEmpty())
    }
  }

  @Test fun aFailedRunSaysThatSomebodyWasMentionedOnTheSendersWordAlone() {
    online(false)
    wake()
    run()
    assertTrue(posted().isEmpty())
    wake("m2", any = true)
    run()
    val n = mention()!!
    assertEquals("Somebody was mentioned in Team", title(n))
    assertEquals(MentionNotices.CHANNEL, n.channelId)
    val ch = Robo.nm.getNotificationChannel(MentionNotices.CHANNEL)
    assertEquals(android.app.NotificationManager.IMPORTANCE_LOW, ch.importance)
    assertFalse("no badge", ch.canShowBadge())
    assertNull(ch.sound)
    // The next one of the room replaces it; another room has its own.
    wake("m3", any = true, name = "Team 2")
    run()
    assertEquals(listOf("Somebody was mentioned in Team 2"), posted().map { title(it) })
    wake("m4", any = true, chat = "other@m", name = "Other")
    run()
    assertEquals(2, posted().size)
  }

  @Test fun aMessageThisDeviceCannotDecryptLeavesTheQuietNotice() {
    wake(any = true)
    backend(listOf(connected(), catchup(false), catchup(true, "$room?join", 1), catchup(true)), mapOf("$room?join" to listOf(row("m1", unreadable = "not_for_us"))))
    run()
    assertNotNull(mention())
  }

  @Test fun withTheMessagesLockedTheQuietNoticeGoesUpOnTheSendersWordAlone() {
    wake()
    backend(listOf(connected(), catchup(true)), status = "call")
    run()
    assertTrue(posted().isEmpty())
    wake("m2", any = true)
    backend(listOf(connected(), catchup(true)), status = "call")
    run()
    assertNotNull(mention())
  }

  @Test fun theAppsOwnBackendIsLeftToTellUnlessTheMessagesAreShut() {
    NativeFake.appUp = true
    wake(any = true)
    assertEquals(0, queued())
    assertEquals(1, infos(PushWakeWorker.WORK).size)
    assertTrue(posted().isEmpty())
    ShellNotifications.sealAll(app)
    wake("m2")
    assertTrue(posted().isEmpty())
    wake("m3", any = true)
    assertNotNull(mention())
  }

  @Test fun aRunNotStartedInTimeLeavesTheQuietNoticeWhichTheRunTakesDownWhereItReadsAnother() {
    wake()
    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(35))
    assertTrue(posted().isEmpty())
    wake("m2", any = true)
    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(35))
    assertNotNull(mention())
    assertTrue("the run still reads it", PushConnect.pending(app).any { it.shown })
    backend(listOf(connected(), catchup(false), catchup(true, "$room?join", 2), catchup(true)), mapOf("$room?join" to listOf(row("m1"), row("m2"))))
    run()
    assertNull(mention())
  }

  @Test fun aRunThatWasLateStillRingsForTheOneNamed() {
    wake(any = true)
    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(35))
    backend(listOf(connected(), notify("$room?join", "ann, look", "m1", mention = true), catchup(true)))
    run()
    val n = Robo.chat(PushNotices.keyOf("ann@x", room))!!
    assertEquals(PushNotices.CHANNEL, n.channelId)
    assertFalse("rings", androidx.core.app.NotificationCompat.getGroupAlertBehavior(n) == androidx.core.app.NotificationCompat.GROUP_ALERT_SUMMARY)
    assertNull(mention())
  }

  @Test fun twoAccountsWakesAreOneRunEachReadByItsOwn() {
    wake("m1", any = true)
    wake("m1", any = true, acc = "bob@y", name = "Bob's team")
    assertEquals(1, queued())
    backend(
      listOf(connected(), connected("bob@y"), catchup(true, "$room?join", 1), catchup(true), event("conn", "AuthError", JSONObject().put("acc", "bob@y"))),
      mapOf("$room?join" to listOf(row("m1"))), accounts = listOf("ann@x", "bob@y"),
    )
    run()
    assertNull("ann's was read", mention())
    assertEquals("Somebody was mentioned in Bob's team", title(mention("bob@y")))
  }

  // -- the early end -----------------------------------------------------------

  private fun timed(events: List<String>, rows: Map<String, List<JSONObject>> = mapOf("$room?join" to listOf(row("m1")))): Long {
    PushConnect.readHoldMs = PushConnect.READ_HOLD_MS
    backend(events, rows)
    val t0 = System.currentTimeMillis()
    run()
    return System.currentTimeMillis() - t0
  }

  @Test fun theRunEndsWithoutTheReadPointsHoldOnceTheMessageIsRead() {
    wake()
    val ms = timed(listOf(connected(), catchup(false), catchup(true, "$room?join", 1), catchup(true)))
    assertTrue("ran $ms ms", ms < PushConnect.READ_HOLD_MS - 2000)
  }

  @Test fun aWakeOfOneAccountReadsTheOthersToo() {
    // bob@y's own wake may have been replaced by it on the way.
    wake()
    backend(
      listOf(connected(), catchup(true, "$room?join", 1), catchup(true), connected("bob@y"), catchup(true, acc = "bob@y"), notify("his@m?join", "bob, look", "b1", mention = true, acc = "bob@y")),
      mapOf("$room?join" to listOf(row("m1"))), accounts = listOf("ann@x", "bob@y"),
    )
    var slow: String? = null
    NativeFake.onPoll = {
      // bob@y is slower to connect than ann@x's quiet spell.
      if (slow == null) NativeFake.frames.firstOrNull { it.contains("connected") && it.contains("bob@y") }?.let { f ->
        val late = NativeFake.frames.dropWhile { it != f }
        NativeFake.frames.removeAll(late.toSet())
        slow = f
        Thread { Thread.sleep(6000); NativeFake.frames.addAll(late) }.start()
      }
    }
    run()
    assertNotNull(Robo.chat(PushNotices.keyOf("bob@y", "his@m")))
  }

  @Test fun theEarlyEndDoesNotSwallowADirectMessage() {
    // The catch-up brought one: its alert is held for the read points, up to 10 s.
    wake()
    var due = 0L
    NativeFake.onPoll = {
      if (due == 0L && NativeFake.frames.isEmpty() && NativeFake.sent.any { it.contains("history") }) due = System.currentTimeMillis() + 7000
      if (due > 0 && System.currentTimeMillis() >= due) {
        due = Long.MAX_VALUE
        NativeFake.frames.add(notify("bob@x", "lunch?", "d1"))
      }
    }
    timed(listOf(connected(), catchup(false), catchup(true, "$room?join", 1), catchup(true, "bob@x", 1), catchup(true)))
    assertNotNull(Robo.chat(PushNotices.keyOf("ann@x", "bob@x")))
  }

  @Test fun theHoldStandsForAMentionNotToldYetAnotherPushAndARoomStillCatchingUp() {
    val t0 = 1_000_000L
    fun settled(vararg p: PushConnect.Pending) = PushConnect.Run(t0).apply {
      PushConnect.readHoldMs = PushConnect.READ_HOLD_MS
      expect(listOf("ann@x"))
      look(p.toList())
      state("ann@x", "connected", t0)
      catchup("ann@x", true, t0)
    }
    val sealed = PushConnect.Pending("ann@x\u001f", "ann@x", "", "", "", 1, true, t0, ids = listOf("m1"), sealed = true)
    val quiet = t0 + PushConnect.QUIET_MS
    assertNull("not read", settled(sealed).over(quiet, false))
    val read = settled(sealed)
    read.judge("Ann@X", listOf("m1"))
    assertEquals("done", read.over(quiet, false))
    read.room("ann@x", "other@m?join", false, t0)
    assertNull("another room is being read", read.over(quiet, false))
    read.room("ann@x", "other@m?join", true, t0)
    read.fetched("ann@x", "other@m?join", 3)
    assertNull("its alerts may be held", read.over(quiet, false))
    read.nothingIn("ann@x", "other@m?join")
    assertEquals("done", read.over(quiet, false))
    // FCM keeps one wake for the whole phone: a run for ann's is done early only when bob's rooms brought nothing.
    val two = settled(sealed).apply {
      expect(listOf("ann@x", "bob@y"))
      judge("ann@x", listOf("m1"))
      state("bob@y", "connected", t0)
      catchup("bob@y", true, t0)
    }
    assertEquals("done", two.over(quiet, false))
    two.fetched("bob@y", "his@m?join", 1)
    assertNull("a mention there may be held", two.over(quiet, false))
    val both = settled(sealed, PushConnect.Pending("ann@x\u001fbob@x", "ann@x", "bob@x", "", "", 1, false, t0))
    both.judge("ann@x", listOf("m1"))
    assertNull("another push waits", both.over(quiet, false))
  }

  // -- the quiet notice goes ---------------------------------------------------

  private fun left() {
    MentionNotices.show(app, PushNotices.keyOf("ann@x", room), "Team", "ann@x", "$room?join", listOf("m1"), 1_000_000L)
    assertNotNull(mention())
  }

  @Test fun theQuietNoticeGoesWithTheRoomOpenedReadOrToldOf() {
    val key = PushNotices.keyOf("ann@x", room)
    left()
    // Its tap opens the room.
    assertEquals("$room?join", shadowOf(mention()!!.contentIntent).savedIntent.getStringExtra(ShellNotifications.EXTRA_JID))
    MainActivity.inFront = true
    MentionNotices.opened(app, PushNotices.keyOf("ann@x", "other@m"))
    assertNotNull(mention())
    MentionNotices.opened(app, key)
    assertNull(mention())
    // Open on the page out of sight: when the app comes to the front.
    MainActivity.inFront = false
    left()
    MentionNotices.opened(app, key)
    assertNotNull(mention())
    MainActivity.inFront = true
    MentionNotices.front(app)
    assertNull(mention())
    MentionNotices.opened(app, "")
    MainActivity.inFront = false
    // Read elsewhere before it, then past it.
    left()
    NativeFake.opened = JSONObject(opened("m1", true, "ann@x", room, "Team")).put("t", 1_000_000L).toString()
    PushConnect.remember(app, PushNotices.fromOpen(JSONObject(NativeFake.opened)), true, 1L)
    ShellNotifications.readElsewhere(app, "ann@x", room, 1_000_000L - NoticeMarks.SKEW_MS - 1)
    assertNotNull(mention())
    assertEquals(1, PushConnect.pending(app).size)
    ShellNotifications.readElsewhere(app, "ann@x", room, 1_000_001L)
    assertNull(mention())
    assertTrue(PushConnect.pending(app).isEmpty())
  }

  @Test fun aNoticeOfTheRoomItselfTakesItsPlaceAndNoneGoesUpBesideOne() {
    left()
    ShellNotifications.showMessage(app, PushNotices.keyOf("ann@x", room), "Team", "ann, look", "ann@x", "$room?join", "mira", 1, ids = listOf("m5"))
    assertNull(mention())
    online(false)
    wake("m6", any = true)
    run()
    assertNull(mention())
  }

  @Test fun aRoomMutedOutrightHasNone() {
    PushMutes.save(app, "ann@x", """[{"jid":"$room","until":"never","mentions":false}]""")
    wake(any = true)
    assertEquals(0, queued())
  }

  // -- a wake that does not open -----------------------------------------------

  private fun unopened(kind: String = "wake") {
    NativeFake.opened = """{"acc":"","kind":"sealed"}"""
    PushServiceImpl.deliver(app, """{"v":2,"kind":"$kind","t":"","enc":"garbage"}""".toByteArray(), fcm = true)
  }

  @Test fun aWakeThatDoesNotOpenIsReadForAndShowsNothing() {
    // It may have taken a sealed wake's place in Doze.
    assertTrue(asksForARun { unopened() })
    assertTrue(posted().isEmpty())
    online(false)
    run()
    assertTrue("nor when the run fails", posted().isEmpty())
    online(true)
    unopened("sealed")
    backend(
      listOf(connected(), connected("bob@y"), catchup(true), catchup(true, acc = "bob@y"), notify("$room?join", "bob, look", "m1", mention = true, acc = "bob@y")),
      accounts = listOf("ann@x", "bob@y"),
    )
    run()
    assertNotNull("read for every account", Robo.chat(PushNotices.keyOf("bob@y", room)))
  }

  @Test fun wakesThatDoNotOpenWaitWhateverTheChatsAre() {
    screen(false)
    PushMutes.save(app, "ann@x", "[]")
    assertTrue(asksForARun { unopened() })
    emptyRun()
    assertFalse(asksForARun { repeat(5) { unopened() } })
    assertEquals(1, planned().size)
    // The rooms' own wakes do not wait for it, and their run takes it along.
    assertTrue(asksForARun { wake() })
    emptyRun()
    assertTrue(PushConnect.pending(app).isEmpty())
    assertTrue(PushWait.delay(app, "", System.currentTimeMillis()) in 55_000L..60_000L)
    unopened()
    emptyRun(notify("bob@x", "hi", "d1"))
    assertEquals(0L, PushWait.delay(app, "", System.currentTimeMillis()))
  }

  @Test fun theRunPlannedIsForTheWaitThatEndsFirst() {
    screen(false)
    PushMutes.save(app, "ann@x", """[{"jid":"bob@x","until":"never","mentions":false}]""")
    val now = System.currentTimeMillis()
    PushWait.ended(app, "", false, now)
    PushWait.ended(app, "", false, now)
    PushWait.ended(app, "ann@x", false, now)
    senderless()
    unopened()
    assertTrue("${planned().single().initialDelayMillis}", planned().single().initialDelayMillis <= PushWait.FIRST_MS)
  }

  // -- the wait ----------------------------------------------------------------

  private fun senderless(acc: String = "ann@x", kind: String = "alert") {
    NativeFake.opened = JSONObject().put("acc", acc).put("title", "another.im").put("body", "New message ($acc)").put("kind", kind).toString()
    PushServiceImpl.deliver(app, byteArrayOf(1))
  }

  private fun waits() {
    screen(false)
    PushMutes.save(app, "ann@x", """[{"jid":"$room","until":"never","mentions":true,"sealed":true}]""")
  }

  private fun emptyRun(vararg events: String) {
    backend(listOf(connected(), *events, catchup(true)))
    run()
  }

  private fun planned() = infos(PushConnectWorker.WORK_LATER).filter { it.state == WorkInfo.State.ENQUEUED }
  private fun waitNow() = PushWait.delay(app, "ann@x", System.currentTimeMillis())

  @Test fun aRunThatFoundNothingPutsTheNextOffAndOneIsPlannedAtTheEnd() {
    waits()
    senderless()
    assertEquals("the first at once", 1, queued())
    emptyRun()
    assertTrue("${waitNow()}", waitNow() in 28_000L..30_000L)
    senderless()
    senderless()
    assertEquals("not at once", 1, queued())
    assertEquals("one for both", 1, planned().size)
    assertEquals(1, PushConnect.pending(app).size)
    emptyRun()
    assertTrue("${waitNow()}", waitNow() in 58_000L..60_000L)
    senderless()
    emptyRun()
    assertTrue("a minute at most", waitNow() in 58_000L..60_000L)
    senderless()
    emptyRun(notify("bob@x", "hi", "d1"))
    assertEquals("found something", 0L, waitNow())
    senderless()
    emptyRun()
    assertTrue("from the start again", waitNow() in 28_000L..30_000L)
  }

  @Test fun whatNamesItsChatACallAndASealedWakeDoNotWait() {
    waits()
    senderless()
    emptyRun()
    senderless()
    assertEquals(1, planned().size)
    assertFalse("another waits with it", asksForARun { senderless() })
    assertTrue("a call", asksForARun { senderless(kind = "voip") })
    assertTrue("a sealed wake", asksForARun { wake() })
    assertTrue("a named chat", asksForARun {
      NativeFake.opened = JSONObject().put("acc", "ann@x").put("jid", "bob@x").put("count", 1).toString()
      PushServiceImpl.deliver(app, byteArrayOf(1))
    })
  }

  @Test fun noWaitWhileTheScreenIsOnNorWithoutSuchARoomOrAMutedChat() {
    waits()
    senderless()
    emptyRun()
    assertTrue(waitNow() > 0)
    assertFalse(asksForARun { senderless() })
    screen(true)
    assertEquals(0L, waitNow())
    assertTrue("what was kept runs now", asksForARun { PushConnectWorker.screenOn(app) })
    screen(false)
    for ((rules, wait) in listOf(
      "[]" to false,
      """[{"jid":"a@m","until":"never","mentions":true}]""" to false,
      """[{"jid":"a@m","until":"","mentions":true,"quiet":true}]""" to false,
      """[{"jid":"a@m","until":"2020-01-01T00:00:00Z","mentions":false}]""" to false,
      """[{"jid":"bob@x","until":"never","mentions":false}]""" to true,
    )) {
      PushMutes.save(app, "ann@x", rules)
      assertEquals(rules, wait, waitNow() > 0)
    }
    assertEquals("another account has its own", 0L, PushWait.delay(app, "bob@y", System.currentTimeMillis()))
  }

  @Test fun theLateNoticeWaitsForThePlannedRun() {
    waits()
    senderless()
    emptyRun()
    Robo.nm.cancelAll()
    senderless()
    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(35))
    assertTrue(posted().isEmpty())
    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(30))
    assertEquals(1, posted().size)
  }

  @Test fun aClockSetBackEndsTheWait() {
    assertEquals(0L, PushWait.left(100_000, 30_000, 10_000))
    assertEquals(30_000L, PushWait.left(100_000, 30_000, 70_000))
    assertEquals(0L, PushWait.left(100_000, 30_000, 100_000))
  }
}
