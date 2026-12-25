package im.another.messenger

import android.app.Notification
import androidx.core.app.NotificationCompat
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/*
 * A message a push told of does not ring again as the app opens, and a new
 * one rings once (NoticeTold); the words of what was told come back over a
 * wordless notice as the messages open (LiveNotices.opened).
 */
@RunWith(RobolectricTestRunner::class)
@Config(shadows = [ShadowNativeCalls::class, ShadowHeadlessBackend::class])
class NoticeToldTest {
  private val app get() = Robo.app
  private var now = 0L
  private val bob = PushNotices.keyOf("ann@x", "bob@x")
  private val team = PushNotices.keyOf("ann@x", "team@muc.x")
  /** What `message history` answers, by chat. */
  private val history = HashMap<String, JSONArray>()
  private var status = "unlocked"
  private var tolds = true

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
    now = System.currentTimeMillis()
    ShellNotifications.clock = { now }
    CallsShell.get(app)
    NativeFake.appUp = true
    NativeFake.reply = { module, method, args ->
      when ("$module $method") {
        "storage status" -> """{"ok":"$status"}"""
        "notify told" -> if (tolds) """{"ok":1}""" else """{"error":"the main tier is closed"}"""
        "chatlist get" -> JSONObject().put("ok", JSONArray(history.map { (jid, rows) ->
          JSONObject().put("jid", jid).put("name", jid.substringBefore('@')).put("groupchat", jid.endsWith("?join")).put("unread", rows.length())
        })).toString()
        "message history" -> JSONObject().put("ok", history[JSONObject(args).getString("chat")] ?: JSONArray()).toString()
        else -> """{"ok":null}"""
      }
    }
  }

  private fun quiet(n: Notification) = NotificationCompat.getGroupAlertBehavior(n) == NotificationCompat.GROUP_ALERT_SUMMARY
  private fun texts(key: String) = Robo.chat(key)?.let { NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(it)?.messages?.map { m -> m.text.toString() } }

  private fun newProcess() {
    PushNotices.forgetTold()
    NoticeMarks.dropCache()
    NoticeTold.dropCache()
    (Robo.getStatic(ShellNotifications::class.java, "posted") as HashMap<*, *>).clear()
  }

  private fun push(key: String, jid: String, id: String, count: Int = 1, acc: String = "ann@x", t: Long = now) =
    ShellNotifications.showSealed(app, key, "bob", "$count new", acc, jid, count, ids = listOf("o-$id", id), t = t)

  private fun swipe() {
    Robo.nm.cancelAll()
    now += 60_000
  }

  private fun opens() {
    NativeCalls.onCallEvent(NativeCalls.CONN_UP, """{"acc":"ann@x"}""")
    LiveNotices.drain()
  }

  private fun told() = NativeFake.requests.filter { it.startsWith("notify told ") }.map { JSONObject(it.removePrefix("notify told ")) }
    .associate { "${it.getString("acc")} ${it.getString("chat")}" to it.getJSONArray("ids").let { a -> (0 until a.length()).map(a::getString) } }

  private fun tells(jid: String, body: String, id: String, ts: Long, acc: String = "ann@x") {
    MainActivity.inFront = false
    NativeCalls.onCallEvent(NativeCalls.NOTIFY, JSONObject().put("acc", acc).put("jid", jid).put("nick", "bob").put("body", body)
      .put("timestamp", ts * 1000).put("unread", 1).put("id", "o-$id").put("server_id", id).toString())
    LiveNotices.drain()
  }

  private fun row(id: String, body: String, ts: Long, more: JSONObject.() -> Unit = {}) = JSONObject().put("id", "r-$id").put("origin_id", "o-$id").put("server_id", id)
    .put("timestamp", ts * 1000).put("nick", "bob").put("content", JSONObject().put("type", "text").put("body", body)).apply(more)

  @Test fun swipedAwayItIsToldToLibtackyByEachIdOnceAndDoesNotRing() {
    val sent = now - 1000
    push(bob, "bob@x", "A1")
    push(bob, "bob@x", "A2", 2)
    push(team, "team@muc.x?join", "R1")
    push(PushNotices.keyOf("olga@x", "bob@x"), "bob@x", "B1", acc = "olga@x")
    swipe()
    newProcess()
    opens()
    assertEquals(
      mapOf("ann@x bob@x" to listOf("A1", "A2"), "ann@x team@muc.x?join" to listOf("R1"), "olga@x bob@x" to listOf("B1")),
      told(),
    )
    tells("bob@x", "one", "A1", sent)
    assertNull(Robo.chat(bob))
    // Taken: not said again at the next start.
    NativeFake.requests.clear()
    newProcess()
    opens()
    assertTrue(told().isEmpty())
  }

  @Test fun aNewOneRingsOnceThoughItCameJustAfterTheToldOne() {
    push(bob, "bob@x", "A1", t = now - 500)
    val next = now + 5_000
    swipe()
    newProcess()
    opens()
    tells("bob@x", "two", "A2", next)
    assertEquals(listOf("two"), texts(bob))
    assertFalse("rings", quiet(Robo.chat(bob)!!))
    // Another chat's and another account's message of the same id is no other.
    tells("mira@x", "hi", "A1", next)
    assertFalse(quiet(Robo.chat(PushNotices.keyOf("ann@x", "mira@x"))!!))
  }

  @Test fun oneOfABurstThatNoPushNamedPassesForToldUpToTheNewestCounted() {
    push(bob, "bob@x", "A1", t = now - 9_000)
    push(bob, "bob@x", "A3", 3, t = now - 1_000)
    val between = now - 5_000
    swipe()
    newProcess()
    tells("bob@x", "two", "A2", between)
    assertNull(Robo.chat(bob))
  }

  @Test fun stillShowingItGetsItsWordsQuietlyAndLibtackyIsNotToldBefore() {
    push(bob, "bob@x", "A1")
    now += 60_000
    newProcess()
    opens()
    assertTrue(told().isEmpty())
    tells("bob@x", "one", "A1", now - 60_000)
    assertEquals(listOf("one"), texts(bob))
    assertTrue(quiet(Robo.chat(bob)!!))
  }

  @Test fun aCallsPushIsNoMessage() {
    ShellNotifications.showSealed(app, bob, "Call from bob", "", "ann@x", "bob@x", 0, ids = listOf("sid"))
    swipe()
    opens()
    assertTrue(told().isEmpty())
  }

  @Test fun notTakenOrClosedItIsKept() {
    push(bob, "bob@x", "A1")
    swipe()
    status = "call"
    opens()
    assertTrue(told().isEmpty())
    status = "unlocked"
    tolds = false
    opens()
    tolds = true
    NativeFake.requests.clear()
    opens()
    assertEquals(setOf("ann@x bob@x"), told().keys)
  }

  @Test fun theWordsOfWhatWasToldComeBackAsTheMessagesOpenAndANewOneStillRings() {
    tells("bob@x", "one", "A1", now)
    ShellNotifications.sealAll(app)
    now += 30_000
    SealedNotices.show(app, JSONObject().put("acc", "ann@x").put("chat", "bob@x").put("kind", "chat").put("id", "o-A2").put("server_id", "A2").put("timestamp", now * 1000), now)
    assertNull(texts(bob))
    val second = now
    now += 60_000
    history["bob@x"] = JSONArray(listOf(row("A1", "one", now - 90_000), row("A2", "", second) { put("spoiler", 1).put("content", JSONObject().put("body", "the butler")) }, row("A3", "three", now)))
    ShellNotifications.present()
    opens()
    val was = Robo.chat(bob)!!
    assertTrue("no sound", quiet(was))
    val words = texts(bob)!!
    assertEquals("one", words.first())
    assertEquals(2, words.size)
    assertFalse("a spoiler stays covered", words.any { "butler" in it })
    // The one that came in the same moment has its own <Notify>.
    tells("bob@x", "three", "A3", now)
    assertEquals("three", texts(bob)!!.last())
    assertFalse(quiet(Robo.chat(bob)!!))
  }

  @Test fun swipedWhileLockedNoWordsComeBack() {
    tells("bob@x", "one", "A1", now)
    ShellNotifications.sealAll(app)
    swipe()
    history["bob@x"] = JSONArray(listOf(row("A1", "one", now - 60_000)))
    ShellNotifications.present()
    opens()
    assertNull(Robo.chat(bob))
  }

  @Test fun aRoomOnEveryMessageRingsWhileLockedAndOneOnMentionsDoesNot() {
    PushMutes.save(app, "ann@x", """[{"jid":"team@muc.x","until":"","mentions":false,"all":true},{"jid":"quiet@muc.x","until":"never","mentions":true}]""")
    fun sealed(room: String) = SealedNotices.show(app, JSONObject().put("acc", "ann@x").put("chat", room).put("nick", "mira").put("kind", "groupchat").put("server_id", "R").put("timestamp", now * 1000), now)
    sealed("team@muc.x")
    sealed("quiet@muc.x")
    assertFalse(quiet(Robo.chat(team)!!))
    assertNull(Robo.chat(PushNotices.keyOf("ann@x", "quiet@muc.x")))
    // No mute: a push for it shows as before.
    assertEquals(PushMutes.Decision.SHOW, PushMutes.decide(app, "ann@x", "team@muc.x", false))
  }

  @Test fun aHeadlessRunTellsItToo() {
    push(bob, "bob@x", "A1")
    Robo.nm.cancelAll()
    now += 60_000
    assertEquals(mapOf(("ann@x" to "bob@x") to listOf("A1")), NoticeTold.owed(app))
    NoticeTold.taken(app, "ann@x", "bob@x", listOf("A1"))
    newProcess()
    assertTrue(NoticeTold.owed(app).isEmpty())
    assertTrue(NoticeTold.has(app, bob, listOf("o-A1")))
    NoticeTold.forgetAccount(app, "Ann@x")
    assertFalse(NoticeTold.has(app, bob, listOf("A1")))
  }

  @Test fun aNewMessageUnderAnOwnIdUsedBeforeRings() {
    // A bot counts its ids from 1 at each start: another message, another archive id.
    push(bob, "bob@x", "A1")
    swipe()
    now += 24 * 3600_000L
    newProcess()
    opens()
    MainActivity.inFront = false
    NativeCalls.onCallEvent(NativeCalls.NOTIFY, JSONObject().put("acc", "ann@x").put("jid", "bob@x").put("nick", "bob").put("body", "disk full")
      .put("timestamp", now * 1000).put("unread", 1).put("id", "o-A1").put("server_id", "A77").toString())
    LiveNotices.drain()
    assertEquals(listOf("disk full"), texts(bob))
  }

  @Test fun aMentionInAQuietRoomIsNotToldByItsSilentPush() {
    PushMutes.save(app, "ann@x", """[{"jid":"team@muc.x","until":"","mentions":true,"quiet":true}]""")
    NativeFake.opened = JSONObject().put("acc", "ann@x").put("jid", "team@muc.x").put("chat", "team@muc.x?join").put("title", "Team").put("count", 1).put("ids", JSONArray(listOf("o-R9", "R9"))).toString()
    NativeFake.appUp = true
    PushServiceImpl.deliver(app, byteArrayOf(1))
    assertTrue("shown silently", quiet(Robo.chat(team)!!))
    swipe()
    opens()
    assertTrue("not told as naming us: " + told(), told().isEmpty())
    // libtacky says it names us: news, though the push's ids are known.
    MainActivity.inFront = false
    NativeCalls.onCallEvent(NativeCalls.NOTIFY, JSONObject().put("acc", "ann@x").put("jid", "team@muc.x").put("nick", "cy").put("body", "ann: look").put("mention", 1)
      .put("timestamp", now * 1000).put("unread", 1).put("id", "o-R9").put("server_id", "R9").toString())
    LiveNotices.drain()
    assertFalse("it rings", quiet(Robo.chat(team)!!))
  }

  @Test fun whatLibtackyHasLongKnownIsNotKept() {
    push(bob, "bob@x", "A1")
    Robo.nm.cancelAll()
    now += 60_000
    NoticeTold.taken(app, "ann@x", "bob@x", listOf("A1"))
    now += NoticeTold.KNOWN_MS - 120_000
    NoticeTold.tell(app)
    newProcess()
    assertTrue(NoticeTold.has(app, bob, listOf("A1")))
    now += 120_000
    NoticeTold.tell(app)
    newProcess()
    assertFalse(NoticeTold.has(app, bob, listOf("A1")))
  }

  @Test fun whatLibtackyDoesNotKnowYetIsKept() {
    push(bob, "bob@x", "A1")
    Robo.nm.cancelAll()
    now += 30 * 24 * 3600_000L
    push(team, "team@muc.x", "R1")
    newProcess()
    assertTrue(NoticeTold.has(app, bob, listOf("A1")))
  }
}
