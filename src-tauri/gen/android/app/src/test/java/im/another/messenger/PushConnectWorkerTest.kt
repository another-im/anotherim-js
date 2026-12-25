package im.another.messenger

import android.app.Notification
import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import androidx.core.app.NotificationCompat
import androidx.work.ListenableWorker
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.testing.TestListenableWorkerBuilder
import androidx.work.testing.WorkManagerTestInitHelper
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
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowNetworkCapabilities

/*
 * Connect-on-push, the run (PushConnectWorker over PushConnect's rules): the
 * headless backend started, asked how the store is, unlocked with this
 * device's key where it can be, the accounts and their chat lists read,
 * the `notify <Notify>` events posted as real notices, and the summaries
 * of whatever the run could not settle shown at the end. The backend is
 * NativeFake's, answering each frame as libtacky would.
 */
@RunWith(RobolectricTestRunner::class)
class PushConnectWorkerTest {
  private val app get() = Robo.app
  private val unlockBefore = PushConnect.unlock

  @Before fun setUp() {
    // Real time here: libtacky's read-points hold (PushConnectTest) not waited out.
    PushConnect.readHoldMs = 0
    Robo.reset()
    Robo.grantNotifications()
    app.getSharedPreferences("push_connect", Context.MODE_PRIVATE).edit().clear().commit()
    app.getSharedPreferences("push_targets", Context.MODE_PRIVATE).edit().clear().commit()
    online(true)
  }

  @After fun tearDown() {
    PushConnect.unlock = unlockBefore
    PushConnect.readHoldMs = PushConnect.READ_HOLD_MS
  }

  private fun online(yes: Boolean) {
    val cm = app.getSystemService(ConnectivityManager::class.java)
    val caps = ShadowNetworkCapabilities.newInstance()
    if (yes) shadowOf(caps).addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    shadowOf(cm).setNetworkCapabilities(cm.activeNetwork, caps)
  }

  /** A push for `jid` kept for the run, as PushServiceImpl keeps it. */
  private fun pushFor(jid: String, count: Int = 1, acc: String = "ann@x") {
    val push = PushNotices.fromOpen(JSONObject().put("acc", acc).put("jid", jid).put("count", count))
    PushConnect.remember(app, push, false, System.currentTimeMillis() - 1)
  }

  private fun run(): ListenableWorker.Result {
    val worker = TestListenableWorkerBuilder.from(app, PushConnectWorker::class.java).build() as PushConnectWorker
    return worker.doWork()
  }

  private fun event(module: String, name: String, args: JSONObject) = JSONArray().put("event").put(module).put("<$name>").put(args).toString()

  private fun result(token: String, data: Any?) = JSONArray().put("result").put(token).put(data ?: JSONObject.NULL).toString()

  private fun error(token: String, message: String) = JSONArray().put("error").put(token).put(message).toString()

  /** libtacky behind the frames: what each request answers, and the events that follow the chat lists. */
  private inner class Backend {
    var info: Any? = JSONObject().put("status", "unlocked").put("split", false)
    var infoError: String? = null
    var status = "unlocked"
    var statusError: String? = null
    var afterUnlock = "unlocked"
    var accounts: Any = JSONArray().put("ann@x")
    var accountsError: String? = null
    var chats: Any = JSONArray().put(JSONObject().put("jid", "bob@x").put("name", "Bob")).put(JSONObject().put("jid", "room@muc.x").put("name", "Room").put("groupchat", true))
    var chatsError: String? = null
    /** Sent before the chat lists are answered. */
    val early = ArrayList<String>()
    /** Sent after them. */
    val events = ArrayList<String>()
    val asked = ArrayList<String>()
    private var statuses = 0

    fun install() {
      NativeFake.onSend = { text ->
        val f = JSONArray(text)
        val call = f.getString(0) + " " + f.getString(1)
        asked.add(call)
        val token = f.optString(3)
        when (call) {
          "storage info" -> NativeFake.frames.add(infoError?.let { error(token, it) } ?: result(token, info))
          "storage status" -> NativeFake.frames.add(
            statusError?.let { error(token, it) } ?: result(token, if (statuses++ == 0) status else afterUnlock),
          )
          "storage unlock" -> NativeFake.frames.add(result(token, null))
          "mam prefs" -> NativeFake.frames.add(result(token, JSONObject().put("default", "always").put("always", JSONArray()).put("never", JSONArray())))
          "account list" -> {
            NativeFake.frames.add(accountsError?.let { error(token, it) } ?: result(token, accounts))
            NativeFake.frames.addAll(early)
          }
          "chatlist get" -> {
            NativeFake.frames.add(chatsError?.let { error(token, it) } ?: result(token, chats))
            NativeFake.frames.addAll(events)
            events.clear()
          }
        }
      }
    }
  }

  private fun connected(acc: String = "ann@x") = event("conn", "State", JSONObject().put("acc", acc).put("state", "connected"))
  private fun catchup(done: Boolean, acc: String = "ann@x") = event("message", if (done) "CatchupDone" else "CatchupStarted", JSONObject().put("acc", acc).put("jid", ""))
  private fun notify(jid: String, body: String, nick: String = "", acc: String = "ann@x") =
    event("notify", "Notify", JSONObject().put("acc", acc).put("jid", jid).put("body", body).put("nick", nick).put("unread", 1))

  private fun chat(acc: String, jid: String): Notification? = Robo.chat("$acc\u001f$jid")

  private fun lines(n: Notification) = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(n)?.messages?.map { it.text.toString() }

  // -- runs that settle ----------------------------------------------------------------

  @Test fun aRunPostsTheRealNoticesAndDropsTheSummariesItSettled() {
    pushFor("bob@x")
    pushFor("cid@x")
    val b = Backend()
    b.events.addAll(listOf(connected(), catchup(false), notify("bob@x", "hi"), notify("room@muc.x?join", "yo", nick = "mira"), catchup(true)))
    b.install()
    assertEquals(ListenableWorker.Result.success(), run())
    // The frames in order: set_active 0, storage info, status, the accounts, a chat list each.
    assertEquals(listOf("conn set_active", "storage info", "storage status", "account list", "chatlist get"), b.asked)
    assertEquals("""{"active":0}""", JSONArray(NativeFake.sent[0]).getJSONObject(2).toString())
    assertEquals(1, NativeFake.attached)
    assertEquals(1, NativeFake.mediaLoads)
    assertEquals(1, NativeFake.stopped)
    assertEquals(listOf("hi"), lines(chat("ann@x", "bob@x")!!))
    assertEquals("Bob", chat("ann@x", "bob@x")!!.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
    assertEquals(listOf("yo"), lines(chat("ann@x", "room@muc.x")!!))
    // cid@x's summary goes too: its account settled, tacky said what alerts.
    assertNull(chat("ann@x", "cid@x"))
    assertTrue(PushConnect.pending(app).isEmpty())
  }

  @Test fun aPictureWithoutACaptionIsToldAsAPicture() {
    pushFor("bob@x")
    pushFor("cid@x")
    val b = Backend()
    val picture = JSONObject("{\"timestamp\":7,\"is_outgoing\":false,\"content\":{\"type\":\"media\",\"caption\":\"\",\"attachments\":[{\"type\":\"image\",\"mime\":\"image/jpeg\"}]}}")
    b.events.addAll(
      listOf(
        connected(), catchup(false),
        event("message", "New", JSONObject().put("acc", "ann@x").put("jid", "bob@x").put("message", picture)),
        event("notify", "Notify", JSONObject().put("acc", "ann@x").put("jid", "bob@x").put("body", "").put("unread", 1).put("timestamp", 7)),
        event("notify", "Notify", JSONObject().put("acc", "ann@x").put("jid", "cid@x").put("body", "").put("unread", 1).put("timestamp", 8)),
        catchup(true),
      ),
    )
    b.install()
    assertEquals(ListenableWorker.Result.success(), run())
    assertEquals(listOf("Picture"), lines(chat("ann@x", "bob@x")!!))
    // Nothing known of the row: still words, never a blank line.
    assertEquals(listOf("New message"), lines(chat("ann@x", "cid@x")!!))
  }

  /** A push for `jid` as PushServiceImpl handles it now: its summary shown at once, kept as shown. */
  private fun deliverFor(jid: String, count: Int = 1, ids: List<String> = emptyList()) {
    NativeFake.opened = JSONObject().put("acc", "ann@x").put("jid", jid).put("count", count).put("ids", JSONArray(ids)).toString()
    PushServiceImpl.deliver(app, byteArrayOf(1))
  }

  private fun quiet(n: Notification) = NotificationCompat.getGroupAlertBehavior(n) == NotificationCompat.GROUP_ALERT_SUMMARY

  @Test fun theSummaryRingsFirstAndTheRunsNoticeReplacesItQuietly() {
    // The push's summary goes up
    // when the push comes; the run, later, reads the message and replaces
    // it without a second sound -- by its ids, even in a process that died
    // since (the in-memory record gone), or, with none named, by the chat.
    WorkManagerTestInitHelper.initializeTestWorkManager(app, androidx.work.Configuration.Builder().setExecutor { }.build())
    deliverFor("bob@x", ids = listOf("m1"))
    deliverFor("room@muc.x")
    deliverFor("cid@x", count = 2)
    val sealed = chat("ann@x", "bob@x")!!
    assertEquals(PushNotices.newMessages(1), sealed.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    assertFalse(quiet(sealed))
    assertNotNull(chat("ann@x", "room@muc.x"))
    assertTrue(PushConnect.pending(app).all { it.shown })
    // A new process for the run, past the repeat window.
    PushNotices.forgetTold()
    @Suppress("UNCHECKED_CAST")
    (Robo.getStatic(PushNotices::class.java, "alertedAt") as HashMap<String, Long>).clear()
    val b = Backend()
    b.events.addAll(
      listOf(
        connected(), catchup(false),
        // unread 2 over a summary of 1: more than the push rang for, so
        // ChatNotices' own echo rule does not quiet it; the ids and the
        // chat's idless summary do.
        event("notify", "Notify", JSONObject().put("acc", "ann@x").put("jid", "bob@x").put("body", "hi").put("unread", 2).put("id", "m1")),
        event("notify", "Notify", JSONObject().put("acc", "ann@x").put("jid", "room@muc.x?join").put("body", "yo").put("nick", "mira").put("unread", 2)),
        catchup(true),
      ),
    )
    b.install()
    run()
    val bob = chat("ann@x", "bob@x")!!
    assertEquals(listOf("hi"), lines(bob))
    assertTrue(quiet(bob))
    val room = chat("ann@x", "room@muc.x")!!
    assertEquals(listOf("yo"), lines(room))
    assertTrue(quiet(room))
    // cid@x's account settled with nothing to tell for it, and nothing
    // said its message was read: its summary stays (the push review's H3:
    // no <Notify> is no evidence), and is no run's fallback any more.
    assertNotNull(chat("ann@x", "cid@x"))
    assertTrue(PushConnect.pending(app).isEmpty())
  }

  // What the run saw read: a chat whose message and its read came together
  // in the catch-up (the chat's <CatchupDone>, its row at 0) loses its
  // summary; a row at 0 told before the catch-up (a contact's presence at
  // the connect) proves nothing, and that chat's summary stays.
  @Test fun aRunTakesASummaryDownOnlyForAChatItSawRead() {
    WorkManagerTestInitHelper.initializeTestWorkManager(app, androidx.work.Configuration.Builder().setExecutor { }.build())
    deliverFor("bob@x", ids = listOf("m1"))
    deliverFor("cid@x", ids = listOf("c1"))
    assertNotNull(chat("ann@x", "bob@x"))
    assertNotNull(chat("ann@x", "cid@x"))
    fun row(jid: String, unread: Int) =
      event("chatlist", "Item", JSONObject().put("acc", "ann@x").put("jid", jid).put("item", JSONObject().put("jid", jid).put("unread", unread)))
    val b = Backend()
    b.events.addAll(
      listOf(
        connected(), row("bob@x", 0), row("cid@x", 0), catchup(false),
        row("cid@x", 0), event("message", "CatchupDone", JSONObject().put("acc", "ann@x").put("jid", "cid@x").put("count", 1)),
        catchup(true),
      ),
    )
    b.install()
    run()
    assertNotNull("a row at 0 before the catch-up took the summary down", chat("ann@x", "bob@x"))
    assertNull("a chat the catch-up showed read kept its summary", chat("ann@x", "cid@x"))
  }

  @Test fun aShownSummaryIsNotShownAgainWhenTheRunFailsAndAnotherMessageRings() {
    WorkManagerTestInitHelper.initializeTestWorkManager(app, androidx.work.Configuration.Builder().setExecutor { }.build())
    deliverFor("bob@x", count = 3, ids = listOf("m1"))
    val first = chat("ann@x", "bob@x")!!
    // The account fails: the summary stays as it was, not posted again.
    val b = Backend()
    b.events.add(event("conn", "AuthError", JSONObject().put("acc", "ann@x")))
    b.install()
    run()
    val after = chat("ann@x", "bob@x")!!
    assertEquals(first.`when`, after.`when`)
    assertEquals(PushNotices.newMessages(3), after.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    assertTrue(PushConnect.pending(app).isEmpty())
    // A message of the same chat the push did not name rings.
    Robo.nm.cancelAll()
    deliverFor("bob@x", ids = listOf("m1"))
    @Suppress("UNCHECKED_CAST")
    (Robo.getStatic(PushNotices::class.java, "alertedAt") as HashMap<String, Long>).clear()
    val c = Backend()
    c.events.addAll(listOf(connected(), event("notify", "Notify", JSONObject().put("acc", "ann@x").put("jid", "bob@x").put("body", "new").put("unread", 4).put("id", "m2")), catchup(true)))
    c.install()
    run()
    assertFalse(quiet(chat("ann@x", "bob@x")!!))
  }

  @Test fun aNoticeBeforeItsChatListWaitsForTheNamesAndOwnReadsWithdraw() {
    pushFor("bob@x")
    val b = Backend()
    b.early.add(notify("bob@x", "early"))
    // An account not among the enabled ones: its notice goes out with what is known.
    b.early.add(notify("zed@x", "hello", acc = "other@x"))
    b.events.addAll(listOf(connected(), notify("room@muc.x?join", "x", nick = "m"), catchup(true)))
    b.events.add(event("message", "OwnRead", JSONObject().put("acc", "ann@x").put("jid", "room@muc.x?join")))
    b.events.add(event("message", "OwnRead", JSONObject().put("acc", "ann@x").put("jid", "")))
    b.events.add(event("notify", "Sealed", JSONObject().put("acc", "ann@x")))
    b.events.add(event("message", "CatchupStarted", JSONObject().put("acc", "ann@x").put("jid", "bob@x")))
    b.install()
    run()
    assertEquals("Bob", chat("ann@x", "bob@x")!!.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
    assertEquals("zed@x", chat("other@x", "zed@x")!!.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
    assertNull(chat("ann@x", "room@muc.x"))
  }

  @Test fun aChatListRefusedLeavesTheAddressAsTheTitle() {
    pushFor("bob@x")
    val b = Backend()
    b.chatsError = "no such account"
    b.events.addAll(listOf(connected(), notify("bob@x", "hi"), catchup(true)))
    b.install()
    run()
    assertEquals("bob@x", chat("ann@x", "bob@x")!!.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
  }

  @Test fun anAccountThatFailsKeepsItsSummary() {
    pushFor("bob@x", count = 3)
    val b = Backend()
    b.events.add(event("conn", "AuthError", JSONObject().put("acc", "ann@x")))
    b.events.add(event("conn", "Disconnected", JSONObject().put("acc", "")))
    b.install()
    run()
    val n = chat("ann@x", "bob@x")!!
    assertEquals(PushNotices.newMessages(3), n.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
  }

  // -- a new token or endpoint -----------------------------------------------

  /** A distributor installed, ann's registration made with its old endpoint, and the new one kept: a change owed. */
  private fun newEndpointOwed(public: Boolean = false): String {
    val shadow = shadowOf(app.packageManager)
    shadow.installPackage(android.content.pm.PackageInfo().apply {
      packageName = "org.example.distributor"
      applicationInfo = android.content.pm.ApplicationInfo().apply { packageName = "org.example.distributor" }
    })
    val c = android.content.ComponentName("org.example.distributor", "org.example.distributor.Distributor")
    shadow.addReceiverIfNotPresent(c)
    shadow.addIntentFilterForReceiver(c, android.content.IntentFilter("org.unifiedpush.android.distributor.REGISTER"))
    shadow.addResolveInfoForIntent(
      android.content.Intent("org.unifiedpush.android.distributor.REGISTER"),
      android.content.pm.ResolveInfo().apply { activityInfo = android.content.pm.ActivityInfo().apply { packageName = "org.example.distributor"; name = c.className; exported = true } },
    )
    PushServiceImpl.forgetDistributors()
    val old = PushTargets.encodeNode("https://up.example/old", "P", "A", "TAG")
    PushTargets.remember(
      app,
      JSONObject().put("acc", "ann@x").put("service", if (public) "push.another.im" else "push.x").put("node", old)
        .put("options", JSONObject().put("pushModule", "webpush")).put("tag", "TAG").put("via", if (public) "public" else "unifiedpush").toString(),
    )
    PushServiceImpl.prefs(app).edit().putString("endpoint", "https://up.example/new").putString("p256dh", "P").putString("auth", "A").commit()
    PushTargets.want(app, true)
    return old
  }

  /** WorkManager that keeps what is enqueued and runs none of it. */
  private fun keptWork() = WorkManagerTestInitHelper.initializeTestWorkManager(app, androidx.work.Configuration.Builder().setExecutor { }.build())

  @Test fun aRunDeclaresANewEndpointForTheRegistrationsMadeWithTheOldOne() {
    keptWork()
    val old = newEndpointOwed()
    val b = Backend()
    b.events.addAll(listOf(connected(), catchup(true)))
    b.install()
    val install = NativeFake.onSend
    NativeFake.onSend = { text ->
      val f = JSONArray(text)
      if (f.getString(1) == "set_target") NativeFake.frames.add(result(f.getString(3), ""))
      install(text)
    }
    // No push waiting: the run is for the new endpoint alone.
    assertTrue(PushConnect.pending(app).isEmpty())
    run()
    val node = PushTargets.encodeNode("https://up.example/new", "P", "A", "TAG")
    val set = NativeFake.sent.map { JSONArray(it) }.single { it.getString(1) == "set_target" }
    assertEquals(node, set.getJSONObject(2).getString("node"))
    assertEquals("push.x", set.getJSONObject(2).getString("serviceJid"))
    val removed = NativeFake.sent.map { JSONArray(it) }.single { it.getString(1) == "remove_target" }
    assertEquals(old, removed.getJSONObject(2).getString("node"))
    assertFalse(PushTargets.wanted(app))
    assertEquals(node, PushTargets.all(app).single().node)
    // Declared already: the next run has nothing to do and starts nothing.
    PushTargets.want(app, true)
    val sent = NativeFake.sent.size
    run()
    assertEquals(sent, NativeFake.sent.size)
    assertFalse(PushTargets.wanted(app))
    // Nothing owed: no later look.
    assertTrue(WorkManager.getInstance(app).getWorkInfosForUniqueWork(PushTargetsRetryWorker.WORK).get().isEmpty())
    PushTargets.clear(app)
  }

  // Forge #264: a public target (an account on a foreign server) got no new node while the page was closed.
  @Test fun aRunRegistersANewEndpointAtThePublicAppServerOnceTheAccountIsConnected() {
    keptWork()
    val old = newEndpointOwed(public = true)
    val b = Backend()
    b.events.addAll(listOf(connected(), catchup(true)))
    b.install()
    val install = NativeFake.onSend
    var connectedYet = false
    NativeFake.onSend = { text ->
      val f = JSONArray(text)
      // The account's State comes after its chat list here (Backend.events).
      if (f.getString(0) == "chatlist") connectedYet = true
      // push.another.im's register command needs the session: never asked before it is up.
      if (f.getString(1) == "set_public_target") {
        assertTrue(connectedYet)
        NativeFake.frames.add(result(f.getString(3), ""))
      }
      install(text)
    }
    run()
    val node = PushTargets.encodeNode("https://up.example/new", "P", "A", "TAG")
    val sent = NativeFake.sent.map { JSONArray(it) }
    // Never set_target: the secret is made for the node by the App Server.
    assertTrue(sent.none { it.getString(1) == "set_target" })
    val set = sent.single { it.getString(1) == "set_public_target" }.getJSONObject(2)
    assertEquals("ann@x", set.getString("acc"))
    assertEquals("push.another.im", set.getString("serviceJid"))
    assertEquals(node, set.getString("node"))
    assertEquals("webpush", set.getString("module"))
    assertEquals("TAG", set.getString("tag"))
    assertEquals(old, sent.single { it.getString(1) == "remove_target" }.getJSONObject(2).getString("node"))
    assertFalse(PushTargets.wanted(app))
    assertEquals(node, PushTargets.all(app).single().node)
    PushTargets.clear(app)
  }

  @Test fun aRefusedPublicRegistrationBacksOffAndStaysOwed() {
    keptWork()
    newEndpointOwed(public = true)
    val b = Backend()
    b.events.addAll(listOf(connected(), catchup(true)))
    b.install()
    val install = NativeFake.onSend
    NativeFake.onSend = { text ->
      val f = JSONArray(text)
      if (f.getString(1) == "set_public_target") NativeFake.frames.add(error(f.getString(3), "Too many requests (resource-constraint)"))
      install(text)
    }
    run()
    assertEquals(1, NativeFake.sent.count { JSONArray(it).getString(1) == "set_public_target" })
    assertTrue(NativeFake.sent.none { JSONArray(it).getString(1) == "remove_target" })
    assertTrue(PushTargets.wanted(app))
    assertFalse(PushTargets.due(app, "ann@x", System.currentTimeMillis()))
    assertEquals(1, WorkManager.getInstance(app).getWorkInfosForUniqueWork(PushTargetsRetryWorker.WORK).get().size)
    // The next run inside the backoff asks push.another.im nothing.
    run()
    assertEquals(1, NativeFake.sent.count { JSONArray(it).getString(1) == "set_public_target" })
    PushTargets.clear(app)
  }

  @Test fun aNewEndpointARunCouldNotDeclareIsLookedAtAgainOnceThereIsANetwork() {
    keptWork()
    newEndpointOwed()
    // The phone just back, no network yet: the run ends without a backend
    // and the server would push to the old endpoint for good.
    online(false)
    run()
    assertEquals(0, NativeFake.attached)
    assertTrue(PushTargets.wanted(app))
    val later = WorkManager.getInstance(app).getWorkInfosForUniqueWork(PushTargetsRetryWorker.WORK).get().single()
    assertEquals(WorkInfo.State.ENQUEUED, later.state)
    // A second run that fails too keeps the one chain.
    run()
    assertEquals(1, WorkManager.getInstance(app).getWorkInfosForUniqueWork(PushTargetsRetryWorker.WORK).get().size)
    PushTargets.clear(app)
  }

  @Test fun aSetTargetNotYetAnsweredWhenTheSessionEndsStaysOwed() {
    keptWork()
    newEndpointOwed()
    val b = Backend()
    b.events.addAll(listOf(connected(), catchup(true)))
    // set_target never answered: the process killed before libtacky did.
    b.install()
    run()
    assertTrue(NativeFake.sent.any { JSONArray(it).getString(1) == "set_target" })
    assertTrue(PushTargets.wanted(app))
    assertEquals(1, WorkManager.getInstance(app).getWorkInfosForUniqueWork(PushTargetsRetryWorker.WORK).get().size)
    PushTargets.clear(app)
  }

  @Test fun theLaterLookEndsWithoutARunOncePushIsTurnedOff() {
    keptWork()
    newEndpointOwed()
    // Off as the reader keeps it (Settings' Push switch), the targets left as they were.
    PushServiceImpl.choicePrefs(app).edit().putBoolean(PushServiceImpl.KEY_OFF, true).commit()
    try {
      val r = (TestListenableWorkerBuilder.from(app, PushTargetsRetryWorker::class.java).build() as PushTargetsRetryWorker).doWork()
      assertEquals(ListenableWorker.Result.success(), r)
      assertTrue(WorkManager.getInstance(app).getWorkInfosForUniqueWork(PushConnectWorker.WORK).get().isEmpty())
    } finally {
      PushServiceImpl.choicePrefs(app).edit().clear().commit()
      PushTargets.clear(app)
    }
  }

  @Test fun theLaterLookStartsARunWhileTheChangeIsOwedAndEndsOnceItIsNot() {
    keptWork()
    assertEquals(PushTargetsRetryWorker.Next.DONE, PushTargetsRetryWorker.next(false, 0))
    assertEquals(PushTargetsRetryWorker.Next.RUN, PushTargetsRetryWorker.next(true, PushTargetsRetryWorker.TRIES - 1))
    assertEquals(PushTargetsRetryWorker.Next.GIVE_UP, PushTargetsRetryWorker.next(true, PushTargetsRetryWorker.TRIES))
    newEndpointOwed()
    fun look(attempt: Int = 0) =
      (TestListenableWorkerBuilder.from(app, PushTargetsRetryWorker::class.java).setRunAttemptCount(attempt).build() as PushTargetsRetryWorker).doWork()
    // Owed: a run in connect-on-push's own chain, and another look later.
    assertEquals(ListenableWorker.Result.retry(), look())
    assertEquals(1, WorkManager.getInstance(app).getWorkInfosForUniqueWork(PushConnectWorker.WORK).get().size)
    // Out of tries: the app's next start declares it.
    assertEquals(ListenableWorker.Result.success(), look(PushTargetsRetryWorker.TRIES))
    assertTrue(PushTargets.wanted(app))
    // Declared meanwhile (the page did): nothing owed, no run, the chain ends.
    val t = PushTargets.all(app).single()
    PushTargets.declared(app, PushTargets.Change(t.acc, t.service, t.node, PushTargets.encodeNode("https://up.example/new", "P", "A", "TAG"), JSONObject()))
    assertEquals(ListenableWorker.Result.success(), look())
    assertFalse(PushTargets.wanted(app))
    assertEquals(1, WorkManager.getInstance(app).getWorkInfosForUniqueWork(PushConnectWorker.WORK).get().size)
    PushTargets.clear(app)
  }

  // -- runs that break -------------------------------------------------------------------

  @Test fun anOlderBackendWithoutStorageInfoIsAskedItsStatus() {
    pushFor("bob@x")
    val b = Backend()
    b.infoError = "no such method"
    b.events.addAll(listOf(connected(), catchup(true)))
    b.install()
    run()
    assertTrue(b.asked.contains("storage status"))
    assertTrue(b.asked.contains("account list"))
  }

  @Test fun aLockedStoreOpensWithThisDevicesKeyOrBreaksTheRun() {
    pushFor("bob@x")
    // No key kept: broken.
    var b = Backend()
    b.status = "locked"
    b.install()
    run()
    assertFalse(b.asked.contains("storage unlock"))
    assertNotNull(chat("ann@x", "bob@x"))
    // A key: unlocked, asked again, opened for calls only (an older
    // backend's `storage info` said nothing of a split): the run goes on
    // in the call tier, the summary shown.
    Robo.nm.cancelAll()
    pushFor("bob@x")
    PushConnect.unlock = { JSONObject().put("key", "K1") }
    b = Backend()
    b.info = JSONObject().put("status", "locked")
    b.status = "locked"
    b.afterUnlock = "call"
    b.events.addAll(listOf(connected(), catchup(false), catchup(true)))
    b.install()
    run()
    assertEquals(listOf("conn set_active", "storage info", "storage status", "storage unlock", "storage status", "account list", "chatlist get", "mam prefs"), b.asked)
    assertEquals("K1", JSONArray(NativeFake.sent.first { it.contains("unlock") }).getJSONObject(2).getString("key"))
    assertNotNull(chat("ann@x", "bob@x"))
    // Opened for everything: the accounts.
    pushFor("bob@x")
    b = Backend()
    b.status = "locked"
    b.events.addAll(listOf(connected(), catchup(true)))
    b.install()
    run()
    assertTrue(b.asked.contains("account list"))
  }

  @Test fun aStoreInTheCallTierAlreadyRunsThereAndOneRefusingItsStatusBreaksTheRun() {
    pushFor("bob@x")
    var b = Backend()
    b.status = "call"
    b.events.addAll(listOf(connected(), catchup(true)))
    b.install()
    run()
    assertTrue(b.asked.contains("account list"))
    assertFalse(b.asked.contains("storage unlock"))
    assertNotNull(chat("ann@x", "bob@x"))
    pushFor("bob@x")
    b = Backend()
    b.statusError = "busy"
    b.install()
    run()
    assertFalse(b.asked.contains("account list"))
    pushFor("bob@x")
    b = Backend()
    b.accountsError = "nope"
    b.install()
    run()
    assertFalse(b.asked.contains("chatlist get"))
    // No enabled account at all.
    pushFor("bob@x")
    b = Backend()
    b.accounts = JSONArray()
    b.install()
    run()
    assertNotNull(chat("ann@x", "bob@x"))
  }

  @Test fun aSplitStoreRunsInTheCallTierAndShowsTheSummariesAtOnce() {
    // Messages sync on a push with the store locked too. A split store opens with K1 to
    // the call tier, whose clients connect and walk the archive, sealing
    // what they fetch for the unlock; the summaries are the notices, shown
    // before the walk, not after it.
    pushFor("bob@x", count = 2)
    PushConnect.unlock = { JSONObject().put("key", "K1") }
    val b = Backend()
    b.info = JSONObject().put("status", "locked").put("split", true)
    b.status = "locked"
    b.afterUnlock = "call"
    b.events.addAll(listOf(connected(), catchup(false), catchup(true)))
    var shownBeforeAccounts = false
    b.install()
    val install = NativeFake.onSend
    NativeFake.onSend = { text ->
      if (JSONArray(text).getString(1) == "list") shownBeforeAccounts = chat("ann@x", "bob@x") != null
      install(text)
    }
    run()
    assertEquals(listOf("conn set_active", "storage info", "storage status", "storage unlock", "storage status", "account list", "chatlist get", "mam prefs"), b.asked)
    // K1 only: the messages' key is never asked for here.
    val unlock = JSONArray(NativeFake.sent.first { it.contains("unlock") }).getJSONObject(2)
    assertEquals("K1", unlock.getString("key"))
    assertFalse(unlock.has("mainKey"))
    assertTrue(shownBeforeAccounts)
    assertEquals(PushNotices.newMessages(2), chat("ann@x", "bob@x")!!.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    assertTrue(PushConnect.pending(app).isEmpty())
    assertEquals(1, NativeFake.stopped)
  }

  @Test fun aPushDuringACallTierRunShowsItsSummaryThere() {
    pushFor("bob@x")
    val b = Backend()
    b.status = "call"
    b.events.addAll(listOf(connected(), catchup(false)))
    b.install()
    var pushed = false
    NativeFake.onPoll = {
      if (!pushed && b.asked.contains("chatlist get")) {
        pushed = true
        pushFor("cid@x")
        NativeFake.frames.add(catchup(true))
      }
    }
    run()
    assertNotNull(chat("ann@x", "bob@x"))
    assertNotNull(chat("ann@x", "cid@x"))
    assertTrue(PushConnect.pending(app).isEmpty())
  }

  @Test fun aBackendThatCannotBeWrittenToBreaksTheRun() {
    pushFor("bob@x")
    NativeFake.sendOk = false
    run()
    assertEquals(1, NativeFake.stopped)
    assertNotNull(chat("ann@x", "bob@x"))
  }

  @Test fun theAppTakingTheBackendOverEndsTheRunWithoutSummaries() {
    pushFor("bob@x")
    val b = Backend()
    b.install()
    NativeFake.onPoll = { if (b.asked.contains("account list")) NativeFake.adopted = true }
    run()
    assertEquals(0, NativeFake.stopped)
    assertNull(chat("ann@x", "bob@x"))
    assertTrue(PushConnect.pending(app).isEmpty())
  }

  @Test fun aRunStoppedByTheSystemShowsTheSummaries() {
    pushFor("bob@x")
    val worker = TestListenableWorkerBuilder.from(app, PushConnectWorker::class.java).build() as PushConnectWorker
    Backend().install()
    NativeFake.onPoll = { worker.stop(WorkInfo.STOP_REASON_TIMEOUT) }
    worker.doWork()
    assertNotNull(chat("ann@x", "bob@x"))
  }

  // -- runs that never start ------------------------------------------------------------------

  @Test fun nothingWaitingIsNothingToDo() {
    assertEquals(ListenableWorker.Result.success(), run())
    assertTrue(NativeFake.sent.isEmpty())
    assertEquals(0, NativeFake.attached)
  }

  @Test fun withTheAppUpTheSummariesGoAsBeforeUnlessThePageIsInFront() {
    pushFor("bob@x")
    NativeFake.appUp = true
    run()
    assertNotNull(chat("ann@x", "bob@x"))
    assertTrue(PushConnect.pending(app).isEmpty())
    Robo.nm.cancelAll()
    pushFor("bob@x")
    MainActivity.inFront = true
    run()
    assertNull(chat("ann@x", "bob@x"))
  }

  @Test fun withoutANetworkTheSummariesShow() {
    pushFor("bob@x")
    online(false)
    run()
    assertNotNull(chat("ann@x", "bob@x"))
    assertEquals(0, NativeFake.attached)
  }

  @Test fun aBackendThatWillNotStartShowsTheSummariesOrLeavesThemToTheApp() {
    pushFor("bob@x")
    NativeFake.startError = "the store is open elsewhere"
    run()
    assertNotNull(chat("ann@x", "bob@x"))
    // Refused because the app's backend came up meanwhile: handed off, and
    // with the page in front it says what it has itself.
    Robo.nm.cancelAll()
    pushFor("bob@x")
    NativeFake.startError = "the app runs"
    NativeFake.appUpAfterStart = true
    MainActivity.inFront = true
    run()
    assertNull(chat("ann@x", "bob@x"))
    assertTrue(PushConnect.pending(app).isEmpty())
  }

  @Test fun aRunThatThrowsStopsTheBackendEndsItsCallsAndShowsTheSummaries() {
    pushFor("bob@x")
    NativeFake.startThrows = IllegalStateException("boom")
    val shell = CallsShell.get(app)
    shell.coordinator.backendEvent("Incoming", "ann@x", "s1", "bob@x", false)
    assertTrue(shell.coordinator.hasCalls())
    run()
    assertEquals(1, NativeFake.stopped)
    assertFalse(shell.coordinator.hasCalls())
    assertNotNull(chat("ann@x", "bob@x"))
    // Adopted meanwhile: nothing stopped, nothing shown.
    Robo.nm.cancelAll()
    pushFor("bob@x")
    NativeFake.adopted = true
    run()
    assertEquals(1, NativeFake.stopped)
    assertNull(chat("ann@x", "bob@x"))
  }

  @Test fun onAndroid11TheJobIsAQuietForegroundService() {
    val worker = TestListenableWorkerBuilder.from(app, PushConnectWorker::class.java).build() as PushConnectWorker
    val info = worker.getForegroundInfo()
    assertEquals(PushConnect.NOTICE_ID, info.notificationId)
    assertEquals(Background.CHANNEL, info.notification.channelId)
    assertNotNull(Robo.nm.getNotificationChannel(Background.CHANNEL))
  }

  @Test fun aPushQueuesTheNextRunBehindTheOneInProgress() {
    WorkManagerTestInitHelper.initializeTestWorkManager(app)
    PushConnectWorker.enqueue(app)
    PushConnectWorker.enqueue(app)
    val infos = WorkManager.getInstance(app).getWorkInfosForUniqueWork(PushConnectWorker.WORK).get()
    assertTrue(infos.isNotEmpty())
  }

  // -- a notice's press with no backend (NoticeActions) -----------------------------

  /** Bob's readable notice, and a press of it with no backend, kept for the run as NoticeActions keeps it. */
  private fun pressed(kind: NoticeActions.Kind, text: String = "") {
    ShellNotifications.showMessage(app, "ann@x\u001fbob@x", "Bob", "hi", "ann@x", "bob@x", unread = 1, row = "m42")
    NoticeActions.handle(
      app, NoticeActions.Errand(kind, "ann@x\u001fbob@x", "ann@x", "bob@x", text, "m42"),
      request = { _, _, _ -> """{"error":"backend is not running"}""" }, startRun = { },
    )
  }

  /** The backend's answer to the run's errands: `refuse` an error for a `message send`. */
  private fun answerErrands(refuse: String? = null) {
    val before = NativeFake.onSend
    NativeFake.onSend = { text ->
      before(text)
      val f = JSONArray(text)
      if (f.getString(0) == "message" && f.length() > 3) {
        val token = f.getString(3)
        NativeFake.frames.add(if (refuse != null && f.getString(1) == "send") error(token, refuse) else result(token, "1"))
      }
    }
  }

  private fun framesOf(module: String, method: String) = NativeFake.sent.map { JSONArray(it) }.filter { it.getString(0) == module && it.getString(1) == method }

  @Test fun aReplyPressedWithNoBackendStartsARunThatSendsItOnceTheAccountsAreListed() {
    pressed(NoticeActions.Kind.REPLY, "on my way")
    val b = Backend()
    b.events.addAll(listOf(connected(), catchup(false), catchup(true)))
    b.install()
    answerErrands()
    run()
    val send = framesOf("message", "send").single()
    assertEquals("""{"acc":"ann@x","chat":"bob@x","body":"on my way"}""", send.getJSONObject(2).toString())
    // Then the chat read up to the notice's message.
    assertEquals("m42", framesOf("message", "mark_displayed").single().getJSONObject(2).getString("id"))
    // After the account list, before the chat lists' events.
    assertTrue(b.asked.indexOf("account list") < NativeFake.sent.indexOfFirst { it.contains("\"send\"") })
    assertFalse(NoticeActions.waiting(app))
    // "Sending: on my way" until the backend took it, then the reply.
    assertEquals(listOf("hi", "on my way"), lines(chat("ann@x", "bob@x")!!))
    assertEquals(1, NativeFake.stopped)
  }

  @Test fun aMarkPressedWithNoBackendIsSentByTheRunToo() {
    pressed(NoticeActions.Kind.MARK_READ)
    val b = Backend()
    b.events.addAll(listOf(connected(), catchup(false), catchup(true)))
    b.install()
    answerErrands()
    run()
    assertEquals("m42", framesOf("message", "mark_own_read").single().getJSONObject(2).getString("id"))
    assertEquals(1, framesOf("message", "mark_displayed").size)
  }

  @Test fun aReplyTheBackendRefusesSaysItWasNotSent() {
    pressed(NoticeActions.Kind.REPLY, "nope")
    val b = Backend()
    b.events.addAll(listOf(connected(), catchup(false), catchup(true)))
    b.install()
    answerErrands(refuse = "{OTR NOT_ENCRYPTED}")
    run()
    assertEquals(listOf("hi", "Not sent: nope"), lines(chat("ann@x", "bob@x")!!))
  }

  @Test fun inTheCallTierOrWithNoNetworkTheReplyIsNotSent() {
    pressed(NoticeActions.Kind.REPLY, "sealed")
    val b = Backend()
    b.status = "call"
    b.events.addAll(listOf(connected(), catchup(false), catchup(true)))
    b.install()
    run()
    assertTrue(framesOf("message", "send").isEmpty())
    assertEquals(listOf("hi", "Not sent: sealed"), lines(chat("ann@x", "bob@x")!!))
    assertFalse(NoticeActions.waiting(app))
    // No network: no run at all, and the reply says so.
    Robo.reset()
    Robo.grantNotifications()
    online(false)
    pressed(NoticeActions.Kind.REPLY, "offline")
    run()
    assertEquals(0, NativeFake.attached)
    assertEquals("Not sent: offline", lines(chat("ann@x", "bob@x")!!)!!.last())
  }

  @Test fun withThePageUpThePressGoesToItsBackend() {
    pressed(NoticeActions.Kind.REPLY, "here")
    NativeFake.appUp = true
    run()
    assertEquals(0, NativeFake.attached)
    assertEquals(listOf("message send", "message mark_own_read", "message mark_displayed"), NativeFake.requests.map { it.substringBefore(" {") })
    assertFalse(NoticeActions.waiting(app))
    assertEquals(listOf("hi", "here"), lines(chat("ann@x", "bob@x")!!))
  }

  @Test fun aReplyTheRunHandedToTheBackendUnansweredIsNoLongerSending() {
    pressed(NoticeActions.Kind.REPLY, "quick")
    val b = Backend()
    b.events.addAll(listOf(connected(), catchup(false), catchup(true)))
    b.install()
    run()
    assertEquals(1, framesOf("message", "send").size)
    assertEquals(listOf("hi", "quick"), lines(chat("ann@x", "bob@x")!!))
  }

  // -- a call's push with no backend ------------------------

  @Test fun aCallRungFromAPushStartsTheRunAndItsDeclineReachesTheCaller() {
    val shell = CallsShell.get(app)
    val key = CallCoordinator.ringKey("ann@x", "bob@x")
    shell.coordinator.pushRinging("ann@x", "bob@x")
    // Declined before the run has the propose.
    shell.coordinator.decline(key)
    val b = Backend()
    b.events.addAll(listOf(connected(), catchup(false), catchup(true)))
    b.install()
    // The propose comes once the account connects, through native_calls.
    var told = false
    NativeFake.onPoll = {
      if (!told && b.asked.contains("chatlist get")) {
        told = true
        shell.coordinator.backendEvent("Incoming", "ann@x", "sid1", "bob@x", false)
      }
    }
    run()
    assertEquals(1, NativeFake.attached)
    assertTrue(told)
    // The request goes on the calls' own thread.
    Shell.waitFor("the reject") { NativeFake.requests.any { it.startsWith("calls reject") && it.contains("\"sid\":\"sid1\"") } }
    assertFalse(shell.coordinator.hasCalls())
    assertEquals(1, NativeFake.stopped)
  }

  /**
   * libtacky 1.5.0-beta2 in the call tier: a caller its kept contacts do not
   * name is judged up to 5 s after the propose, past the walk's end too. The
   * run waits for the word, here longer than its quiet spell.
   */
  @Test fun theRunStaysUpUntilAStrangersCallIsDecidedAndItsRingStops() {
    val shell = CallsShell.get(app)
    shell.coordinator.pushRinging("ann@x", "eve@y", "s1")
    val b = Backend()
    b.status = "call"
    b.events.addAll(listOf(connected(), catchup(false), catchup(true)))
    b.install()
    var walked = 0L
    var said = false
    NativeFake.onPoll = {
      if (walked == 0L && b.asked.contains("chatlist get")) walked = System.currentTimeMillis()
      if (walked != 0L && !said && System.currentTimeMillis() - walked >= PushConnect.QUIET_MS + 1_000) {
        said = true
        assertTrue("the ring stood until the word", shell.coordinator.hasCalls())
        // As native_calls.rs hands it over, on the backend's thread.
        NativeCalls.onCallEvent(NativeCalls.BLOCKED, """{"acc":"ann@x","from":"eve@y","reason":"stranger"}""")
        shadowOf(android.os.Looper.getMainLooper()).idle()
      }
    }
    run()
    assertTrue(said)
    assertFalse(shell.coordinator.hasCalls())
    assertNull(Robo.notices()[CallNotifier.id(CallCoordinator.ringKey("ann@x", "eve@y"))])
    assertTrue(NativeFake.requests.none { it.startsWith("calls reject") })
    assertEquals(1, NativeFake.stopped)
  }

  @Test fun aBlockForAnotherReasonStopsNoRing() {
    val shell = CallsShell.get(app)
    shell.coordinator.pushRinging("ann@x", "bob@x", "s1")
    NativeCalls.onCallEvent(NativeCalls.BLOCKED, """{"acc":"ann@x","from":"bob@x","reason":"blocked"}""")
    NativeCalls.onCallEvent(NativeCalls.BLOCKED, "not json")
    shadowOf(android.os.Looper.getMainLooper()).idle()
    assertTrue(shell.coordinator.hasCalls())
    shell.coordinator.refused("ann@x", "bob@x")
  }

  @Test fun nothingKeptAndNoCallRingingStartsNoBackend() {
    CallsShell.get(app)
    run()
    assertEquals(0, NativeFake.attached)
  }

  @Test fun theAppTakingTheBackendOverBetweenTwoFramesIsNoBrokenRun() {
    pushFor("bob@x")
    val b = Backend()
    b.install()
    val answer = NativeFake.onSend
    // Adopted as the run looks elsewhere: its next frame is refused.
    NativeFake.onSend = { text ->
      answer(text)
      if (text.contains("storage") && text.contains("status")) {
        NativeFake.adopted = true
        NativeFake.sendOk = false
      }
    }
    run()
    assertEquals(0, NativeFake.stopped)
    assertNull(chat("ann@x", "bob@x"))
    assertTrue(PushConnect.pending(app).isEmpty())
  }

  @Test fun theNoticeOfAPushThatDidNotDecryptGoesOnceAnAccountIsConnected() {
    pushFor("bob@x")
    ShellNotifications.showSealed(app, "\u001f", "another.im", "New message", "", "", 1, silent = true, quietChannel = true)
    assertNotNull(Robo.chat("\u001f"))
    val b = Backend()
    b.events.addAll(listOf(connected(), catchup(false), catchup(true)))
    b.install()
    run()
    assertNull(Robo.chat("\u001f"))
  }

  @Test fun aRunWhoseEndThrowsDoesNotKeepTheNextOneOut() {
    pushFor("bob@x")
    NativeFake.startThrows = IllegalStateException("boom")
    ShellNotifications.clock = { throw IllegalStateException("the notice too") }
    runCatching { run() }
    ShellNotifications.clock = { System.currentTimeMillis() }
    assertEquals(ListenableWorker.Result.success(), run())
  }

  @Test fun aCallAnsweredOnTheRunsBackendIsNotCutWhenTheRunIsOver() {
    // A headset's Answer, the app not up: this backend is the call's until it ends.
    val shell = CallsShell.get(app)
    val key = CallCoordinator.ringKey("ann@x", "bob@x")
    shell.coordinator.backendEvent("Incoming", "ann@x", "s1", "bob@x", false)
    shell.coordinator.answer(key)
    Backend().install()
    var polls = 0
    NativeFake.onPoll = {
      polls++
      if (polls == 3) shell.coordinator.backendEvent("Active", "ann@x", "s1", "", false)
      if (polls == 20) {
        assertEquals(0, NativeFake.stopped)
        shell.coordinator.backendEvent("Ended", "ann@x", "s1", "", false, "ended")
      }
    }
    HeadlessSession(app, shell, halted = { if (polls > 5) "stopped by the system" else null }, over = { _, _, _ -> "budget" }, pollMs = 1).go()
    assertTrue("$polls polls", polls >= 20)
    assertEquals(1, NativeFake.stopped)
  }

  /** What an earlier push told of and was swiped away: the run tells the backend first, so it tells of the new message alone (NoticeTold). */
  @Test fun aRunTellsTheBackendWhatWasSwipedAwayBeforeTheArchiveIsRead() {
    ShellNotifications.showSealed(app, PushNotices.keyOf("ann@x", "bob@x"), "bob", "1 new message", "ann@x", "bob@x", 1, ids = listOf("o1", "A1"))
    Robo.nm.cancelAll()
    ShellNotifications.clock = { System.currentTimeMillis() + 60_000 }
    pushFor("mira@x")
    val told = ArrayList<String>()
    val backend = Backend().apply { events.addAll(listOf(connected(), catchup(false), catchup(true))) }
    backend.install()
    val answer = NativeFake.onSend
    NativeFake.onSend = { text ->
      val f = JSONArray(text)
      if (f.getString(1) == "told") {
        told.add("after ${backend.asked.last()}: ${f.getJSONObject(2)}")
        NativeFake.frames.add(result(f.getString(3), 1))
      }
      answer(text)
    }
    run()
    assertEquals(1, told.size)
    assertTrue(told[0], told[0].startsWith("after account list") && "\"ids\":[\"A1\"]" in told[0])
    assertTrue(NoticeTold.owed(app).isEmpty())
  }
}
