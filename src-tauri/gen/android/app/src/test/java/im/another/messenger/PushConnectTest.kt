package im.another.messenger

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/*
 * Connect-on-push's rules (PushConnect): when a push may start the backend,
 * the summaries kept meanwhile, the backend's frames, what a `notify
 * <Notify>` becomes (state/notifications.ts's words), and when a run is over
 * and which summaries it leaves to show.
 */
class PushConnectTest {
  // The words in English whatever a Robolectric test before this one left in NoticeWords.current.
  @Before fun englishWords() {
    NoticeWords.current = NoticeWords.English
  }

  private val ctx = FakeContext()
  private val t0 = 1_790_000_000_000L

  private fun push(acc: String, jid: String, count: Int = 1) =
    PushNotices.Push(acc, jid, false, jid.substringBefore('@'), PushNotices.newMessages(count), count)

  private fun pending(acc: String, jid: String, at: Long = t0) =
    PushConnect.Pending(PushNotices.keyOf(acc, jid), acc, jid, jid, "1 new message", 1, false, at)

  @Test fun onlyWithNoActivityAndNoBackendInTheProcess() {
    assertTrue(PushConnect.canTry(activityUp = false, appUp = false))
    assertFalse(PushConnect.canTry(activityUp = true, appUp = false))
    // the activity gone, the Tauri app and its backend still in the process
    assertFalse(PushConnect.canTry(activityUp = false, appUp = true))
  }

  @Test fun aCallsPushStartsARunWhenNothingElseCanTakeThePropose() {
    assertTrue(PushConnect.callRun("bob@x", activityUp = false, appUp = false, holding = false))
    // No caller: nothing rang, the summary is the notice.
    assertFalse(PushConnect.callRun("", activityUp = false, appUp = false, holding = false))
    // The page's backend, the app's without it, or "Stay connected"'s session takes it.
    assertFalse(PushConnect.callRun("bob@x", activityUp = true, appUp = false, holding = false))
    assertFalse(PushConnect.callRun("bob@x", activityUp = false, appUp = true, holding = false))
    assertFalse(PushConnect.callRun("bob@x", activityUp = false, appUp = false, holding = true))
  }

  @Test fun aRunHasWorkForASummaryATargetAPressOrACallRinging() {
    assertFalse(PushConnect.wanted(pending = false, targets = false, errands = false, ringing = false))
    assertTrue(PushConnect.wanted(pending = true, targets = false, errands = false, ringing = false))
    assertTrue(PushConnect.wanted(pending = false, targets = true, errands = false, ringing = false))
    assertTrue(PushConnect.wanted(pending = false, targets = false, errands = true, ringing = false))
    // A call rung from a push, nothing else kept: the run is what brings its propose.
    assertTrue(PushConnect.wanted(pending = false, targets = false, errands = false, ringing = true))
  }

  @Test fun summariesAreKeptOnePerChatAndTakenByTime() {
    PushConnect.remember(ctx, push("ann@example.org", "bob@example.org", 1), false, t0)
    PushConnect.remember(ctx, push("ann@example.org", "bob@example.org", 3), false, t0 + 10)
    PushConnect.remember(ctx, push("ann@example.org", "team@rooms.example.org"), true, t0 + 20)
    val all = PushConnect.pending(ctx)
    assertEquals(2, all.size)
    assertEquals("3 new messages", all.first { it.jid == "bob@example.org" }.body)
    assertTrue(all.first { it.jid == "team@rooms.example.org" }.quiet)
    // a run decided at t0+15 takes what came before; the later one waits for the next run
    val mine = PushConnect.take(ctx, t0 + 15)
    assertEquals(listOf("bob@example.org"), mine.map { it.jid })
    assertEquals(listOf("team@rooms.example.org"), PushConnect.pending(ctx).map { it.jid })
    // kept in their own file, apart from push (an unregistration clears it) and the mutes
    assertEquals(setOf("push_connect"), ctx.prefs.keys)
  }

  @Test fun aSummaryShownAtOnceKeepsItsIdsAndIsNoFallback() {
    PushConnect.remember(ctx, push("ann@example.org", "bob@example.org").copy(ids = listOf("m1", "A1")), false, t0, shown = true)
    PushConnect.remember(ctx, push("ann@example.org", "team@rooms.example.org"), false, t0, shown = true)
    PushConnect.remember(ctx, push("ann@example.org", "carol@example.org"), false, t0)
    val all = PushConnect.pending(ctx)
    assertEquals(listOf("m1", "A1"), all.first { it.jid == "bob@example.org" }.ids)
    assertTrue(all.first { it.jid == "bob@example.org" }.shown)
    // only an older build's kept summary is still to show
    assertEquals(listOf("carol@example.org"), PushConnect.unshown(all).map { it.jid })
    // an idless shown summary quiets the room's notice, under its ?join too; one with ids leaves that to the ids
    assertTrue(PushConnect.quietOver(all, "ann@example.org\u001fteam@rooms.example.org?join"))
    assertFalse(PushConnect.quietOver(all, "ann@example.org\u001fbob@example.org"))
    assertFalse(PushConnect.quietOver(all, "ann@example.org\u001fcarol@example.org"))
  }

  @Test fun aRunSettlingAShownSummarysAccountWithNoNoticeCallsItStale() {
    val run = PushConnect.Run(t0)
    run.expect(listOf("ann@example.org"))
    run.state("ann@example.org", "connected", t0)
    run.catchup("ann@example.org", true, t0 + 1)
    run.shown.add(PushConnect.chatKey(PushNotices.keyOf("ann@example.org", "bob@example.org")))
    val bob = pending("ann@example.org", "bob@example.org").copy(shown = true)
    val cid = pending("ann@example.org", "cid@example.org").copy(shown = true)
    val old = pending("ann@example.org", "dan@example.org")
    val zed = pending("zed@example.org", "eve@example.org").copy(shown = true)
    // H3 (the push review of 2026-12-22): no <Notify> alone is no evidence;
    // the summary stays.
    assertEquals(emptyList<String>(), run.stale(listOf(bob, cid, old, zed), t0 + 10).map { it.jid })
    // the chat list counts it, then says it is read: it goes
    run.item("ann@example.org", "cid@example.org", 1)
    run.item("ann@example.org", "cid@example.org", 0)
    assertEquals(listOf("cid@example.org"), run.stale(listOf(bob, cid, old, zed), t0 + 10).map { it.jid })
    run.item("ann@example.org", "cid@example.org", 2)
    assertEquals(emptyList<String>(), run.stale(listOf(bob, cid, old, zed), t0 + 10).map { it.jid })
    // read elsewhere at or past the push: it goes; up to an older message: it stays
    run.read("ann@example.org", "cid@example.org", cid.at - NoticeMarks.SKEW_MS - 60_000)
    assertEquals(emptyList<String>(), run.stale(listOf(bob, cid, old, zed), t0 + 10).map { it.jid })
    run.read("ann@example.org", "cid@example.org", cid.at)
    assertEquals(listOf("cid@example.org"), run.stale(listOf(bob, cid, old, zed), t0 + 10).map { it.jid })
  }

  // A chat's row told with nothing unread before its message was read out
  // of the archive (a contact's presence at the connect, a room joined
  // whose own catch-up outlasts the run) is not a read: the summary stays.
  @Test fun aChatListsZeroBeforeTheMessageWasCountedIsNoEvidence() {
    val run = PushConnect.Run(t0)
    run.expect(listOf("ann@example.org"))
    run.state("ann@example.org", "connected", t0)
    run.item("ann@example.org", "team@rooms.example.org?join", 0)
    run.catchup("ann@example.org", true, t0 + 1)
    val team = pending("ann@example.org", "team@rooms.example.org").copy(shown = true)
    assertEquals(emptyList<String>(), run.stale(listOf(team), t0 + 10).map { it.jid })
    // counted, then read: that is one
    run.item("ann@example.org", "team@rooms.example.org?join", 1)
    assertEquals(emptyList<String>(), run.stale(listOf(team), t0 + 10).map { it.jid })
    run.item("ann@example.org", "team@rooms.example.org?join", 0)
    assertEquals(listOf("team@rooms.example.org"), run.stale(listOf(team), t0 + 10).map { it.jid })
    // a message and its read brought together by the catch-up: no <Notify>,
    // a count never above 0, and the chat's <CatchupDone> says it was read out
    val bob = pending("ann@example.org", "bob@example.org").copy(shown = true)
    run.item("ann@example.org", "bob@example.org", 0)
    assertEquals(listOf("team@rooms.example.org"), run.stale(listOf(team, bob), t0 + 10).map { it.jid })
    run.fetched("ann@example.org", "bob@example.org", 0)
    assertEquals(listOf("team@rooms.example.org"), run.stale(listOf(team, bob), t0 + 10).map { it.jid })
    run.fetched("ann@example.org", "bob@example.org", 2)
    assertEquals(listOf("team@rooms.example.org", "bob@example.org"), run.stale(listOf(team, bob), t0 + 10).map { it.jid })
  }

  @Test fun aRunWaitsOutLibtackysReadPointsHoldAfterTheCatchup() {
    val run = PushConnect.Run(t0)
    run.expect(listOf("ann@example.org"))
    run.state("ann@example.org", "connected", t0)
    run.catchup("ann@example.org", true, t0 + 1000)
    // quiet for QUIET_MS, but libtacky may still be holding the catch-up's alerts
    assertNull(run.over(t0 + 1000 + PushConnect.QUIET_MS, false))
    assertNull(run.over(t0 + 1000 + PushConnect.READ_HOLD_MS - 1, false))
    assertEquals("done", run.over(t0 + 1000 + PushConnect.READ_HOLD_MS, false))
  }

  @Test fun aChatReadElsewhereLosesItsKeptSummaryAndNoOtherDoes() {
    PushConnect.remember(ctx, push("ann@example.org", "bob@example.org", 2), false, t0)
    PushConnect.remember(ctx, push("ann@example.org", "team@rooms.example.org"), false, t0)
    // the page's spelling of the account, a room's ?join: the same chat
    PushConnect.forget(ctx, "Ann@Example.org\u001fBob@Example.org")
    assertEquals(listOf("team@rooms.example.org"), PushConnect.pending(ctx).map { it.jid })
    PushConnect.forget(ctx, "ann@example.org\u001fteam@rooms.example.org?join")
    assertTrue(PushConnect.pending(ctx).isEmpty())
    // nothing kept: nothing written
    PushConnect.forget(ctx, "ann@example.org\u001fbob@example.org")
    assertTrue(PushConnect.pending(ctx).isEmpty())
  }

  @Test fun aSummarySentQuietlyKeepsItsFlagForTheRunsFallback() {
    PushConnect.remember(ctx, push("ann@example.org", "bob@example.org").copy(silent = true), false, t0)
    PushConnect.remember(ctx, push("ann@example.org", "carol@example.org"), false, t0)
    val all = PushConnect.take(ctx, t0 + 1)
    assertTrue(all.first { it.jid == "bob@example.org" }.silent)
    assertFalse(all.first { it.jid == "carol@example.org" }.silent)
    // not the mute's quiet: that is apart
    assertFalse(all.first { it.jid == "bob@example.org" }.quiet)
  }

  @Test fun aNotifySentQuietlySaysSoHoweverTheWireSpellsIt() {
    val chats = mapOf("bob@example.org" to PushConnect.Chat("Bob", false))
    for (v in listOf("true", "1", "\"1\"")) {
      val n = PushConnect.notice(notify("""{"acc":"a","jid":"bob@example.org","nick":"bob","body":"night","silent":$v}"""), chats, emptyMap(), t0)!!
      assertTrue(v, n.silent)
      assertEquals("night", n.text)
    }
    assertFalse(PushConnect.notice(notify("""{"acc":"a","jid":"bob@example.org","body":"x"}"""), chats, emptyMap(), t0)!!.silent)
    assertFalse(PushConnect.notice(notify("""{"acc":"a","jid":"bob@example.org","body":"x","silent":false}"""), chats, emptyMap(), t0)!!.silent)
  }

  @Test fun theBackendsFramesAreReadAsTheWireWritesThem() {
    assertEquals(PushConnect.Frame.Result("headless-status", "plaintext"), PushConnect.parse("""["result","headless-status","plaintext"]"""))
    assertEquals(PushConnect.Frame.Error("headless-accounts", "no"), PushConnect.parse("""["error","headless-accounts","no"]"""))
    val bare = PushConnect.parse("""["event","notify","Notify",{"acc":"a@x","jid":"b@x"}]""") as PushConnect.Frame.Event
    val bracketed = PushConnect.parse("""["event","notify","<Notify>",{"acc":"a@x"}]""") as PushConnect.Frame.Event
    assertEquals("Notify", bare.name)
    assertEquals("b@x", bare.args.optString("jid"))
    assertEquals("Notify", bracketed.name)
    assertNull(PushConnect.parse("not json"))
    assertNull(PushConnect.parse("""["nonsense"]"""))
    assertEquals("""["storage","status",{},"headless-status"]""", PushConnect.request("storage", "status", JSONObject(), "headless-status"))
    assertEquals("""["conn","set_active",{"active":0}]""", PushConnect.request("conn", "set_active", JSONObject().put("active", 0)))
    assertTrue(PushConnect.gated("locked"))
    assertTrue(PushConnect.gated("pending-encrypt"))
    assertFalse(PushConnect.gated("plaintext"))
    assertFalse(PushConnect.gated("unlocked"))
    // The split vault: the call tier open is still shut for a run
    assertTrue(PushConnect.gated("call"))
  }

  private fun notify(json: String) = JSONObject(json)

  private val chats = PushConnect.chats(
    JSONArray(
      """[{"jid":"bob@example.org","name":"Bob","groupchat":false},
          {"jid":"team@rooms.example.org?join","name":"Team","groupchat":true},
          {"jid":"carol@example.org","groupchat":false}]"""
    )
  )

  @Test fun aNoticeIsWordedAsThePageWordsIt() {
    // a 1:1: the chat's name over the text
    val n = PushConnect.notice(notify("""{"acc":"ann@example.org","jid":"bob@example.org","nick":"bob","body":"hi","mention":0}"""), chats, emptyMap(), t0)!!
    assertEquals(PushConnect.Notice("ann@example.org\u001fbob@example.org", "Bob", "hi", "ann@example.org", "bob@example.org"), n)
    // a 1:1 the list has no name for: the sender's name with the address, then the JID
    assertEquals("Carol C (carol@example.org)", PushConnect.notice(notify("""{"acc":"a","jid":"carol@example.org","nick":"Carol C","body":"x"}"""), chats, emptyMap(), t0)!!.title)
    assertEquals("dan@example.org", PushConnect.notice(notify("""{"acc":"a","jid":"dan@example.org","body":"x"}"""), chats, emptyMap(), t0)!!.title)
    // a room: its name, the nick leading the words, keyed by the room's chat JID
    val room = PushConnect.notice(notify("""{"acc":"a","jid":"team@rooms.example.org?join","nick":"mira","body":"lunch?","mention":1}"""), chats, emptyMap(), t0)!!
    assertEquals("Team", room.title)
    assertEquals("mira: lunch?", room.body)
    // the shell draws a room's message under its sender: the nick and the words apart
    assertEquals("mira", room.sender)
    assertEquals("lunch?", room.text)
    assertEquals("a\u001fteam@rooms.example.org", room.key)
    // a room not in the list: no nick for a title, the JID instead
    assertEquals("x@rooms.example.org", PushConnect.notice(notify("""{"acc":"a","jid":"x@rooms.example.org?join","nick":"mira","body":"b"}"""), emptyMap(), emptyMap(), t0)!!.title)
    // nothing without an account or a chat
    assertNull(PushConnect.notice(notify("""{"jid":"bob@example.org","body":"x"}"""), chats, emptyMap(), t0))
    assertNull(PushConnect.notice(notify("""{"acc":"a","body":"x"}"""), chats, emptyMap(), t0))
  }

  @Test fun aFileWithoutACaptionSaysWhatItIsAndNothingIsNeverBlank() {
    fun row(json: String) = JSONObject(json)
    fun one(att: String) = row("""{"content":{"type":"media","caption":"","attachments":[$att]}}""")
    assertEquals("Picture", PushConnect.mediaWord(one("""{"type":"image","mime":"image/jpeg","name":"cat.jpg"}""")))
    assertEquals("Video", PushConnect.mediaWord(one("""{"type":"file","mime":"video/mp4","name":"clip.mp4"}""")))
    assertEquals("Voice message", PushConnect.mediaWord(one("""{"type":"file","kind":"voice","mime":"audio/ogg","name":"rec.ogg"}""")))
    assertEquals("Video message", PushConnect.mediaWord(one("""{"type":"video","kind":"video_note","mime":"video/mp4"}""")))
    assertEquals("plan.pdf", PushConnect.mediaWord(one("""{"type":"file","mime":"application/pdf","name":"plan.pdf"}""")))
    assertEquals("File", PushConnect.mediaWord(one("""{"type":"file"}""")))
    assertEquals("2 attachments", PushConnect.mediaWord(one("""{"type":"image"},{"type":"image"}""")))
    assertEquals("Sticker", PushConnect.mediaWord(row("""{"sticker":1,"content":{"type":"media","caption":"","attachments":[{"type":"image"}]}}""")))
    assertNull(PushConnect.mediaWord(row("""{"content":{"type":"text","body":"hi"}}""")))
    assertNull(PushConnect.mediaWord(row("""{"retracted":true,"content":{"type":"media","attachments":[{"type":"image"}]}}""")))
    assertNull(PushConnect.mediaWord(null))
    // The notice: its caption when tacky gave one, else the row's word, else "New message".
    val blank = notify("""{"acc":"a","jid":"team@rooms.example.org?join","nick":"mira","body":""}""")
    assertEquals("mira: Picture", PushConnect.notice(blank, chats, emptyMap(), t0, "Picture")!!.body)
    assertEquals("Picture", PushConnect.notice(blank, chats, emptyMap(), t0, "Picture")!!.text)
    assertEquals("mira: New message", PushConnect.notice(blank, chats, emptyMap(), t0)!!.body)
    assertEquals("the pond", PushConnect.notice(notify("""{"acc":"a","jid":"bob@example.org","body":"the pond"}"""), chats, emptyMap(), t0, "Picture")!!.body)
    // One this device cannot read (issue #271): said in the notice's own words, not libtacky's placeholder.
    val sealed = notify("""{"acc":"a","jid":"bob@example.org","nick":"bob","body":"[OMEMO] Message not encrypted for this device","unreadable":"not_for_us"}""")
    assertEquals("Encrypted message you can't read on this device", PushConnect.notice(sealed, chats, emptyMap(), t0)!!.body)
  }

  @Test fun aFileIsNamedByTheEventItselfWithItsLength() {
    // libtacky 1.5.0's file_kind and file_duration (ms): no row was seen, or the row's word is the more exact one
    fun said(kind: String, ms: Long = 0, body: String = "", word: String? = null): String {
      val o = JSONObject().put("acc", "a").put("jid", "bob@example.org").put("nick", "bob").put("body", body)
      if (kind.isNotEmpty()) o.put("file_kind", kind)
      if (ms > 0) o.put("file_duration", ms)
      return PushConnect.notice(o, chats, emptyMap(), t0, word)!!.text
    }
    assertEquals("Voice message, 0:12", said("voice", 12_000))
    assertEquals("Video, 1:02:05", said("video", 3_725_400))
    assertEquals("Voice message", said("voice"))
    assertEquals("Picture", said("picture"))
    assertEquals("Audio", said("audio", 12_000))
    assertEquals("File", said("file"))
    assertEquals("Video message, 0:07", said("video", 7_000, word = "Video message"))
    assertEquals("plan.pdf", said("file", word = "plan.pdf"))
    assertEquals("2 attachments", said("video", 7_000, word = "2 attachments"))
    // a caption is said in its place; a kind not known, and none, are a message as before
    assertEquals("look", said("voice", 12_000, body = "look"))
    assertEquals("New message", said("hologram"))
    assertEquals("New message", said(""))
  }

  @Test fun aNoticeThatHidesItsWordsHidesTheFilesKindToo() {
    val list = PushConnect.chats(JSONArray("""[{"jid":"bob@x/phone","kind":"secret"},{"jid":"1+e2e-2@tg.x","name":"Bob","kind":"mtproto","peer":"1@tg.x"}]"""))
    for (jid in listOf("bob@x/phone", "1+e2e-2@tg.x", "carol@x/phone")) {
      val n = PushConnect.notice(notify("""{"acc":"a","jid":"$jid","nick":"bob","body":"","file_kind":"voice","file_duration":12000}"""), list, emptyMap(), t0, "Voice message")!!
      assertFalse(jid, listOf(n.title, n.body, n.text).any { it.contains("Voice") || it.contains("0:12") })
    }
    val dark = PushConnect.notice(notify("""{"acc":"a","jid":"bob@example.org","nick":"bob","body":"","unreadable":"crypto","file_kind":"voice","file_duration":12000}"""), chats, emptyMap(), t0)!!
    assertEquals("Encrypted message you can't read on this device", dark.body)
  }

  @Test fun ourMuteListKeepsANoticeQuietAsThePageDoes() {
    val rules = PushMutes.parse(
      """[{"jid":"team@rooms.example.org","until":"","mentions":true},
          {"jid":"lobby@rooms.example.org","until":"never","mentions":false},
          {"jid":"bob@example.org","until":"2020-01-01T00:00:00Z","mentions":false}]"""
    )
    val team = """{"acc":"a","jid":"team@rooms.example.org?join","nick":"mira","body":"b","mention":%s}"""
    // muted with mentions on: a plain message stays quiet, a mention shows
    assertNull(PushConnect.notice(notify(team.format("0")), chats, rules, t0))
    assertEquals("Team", PushConnect.notice(notify(team.format("true")), chats, rules, t0)!!.title)
    assertEquals("Team", PushConnect.notice(notify(team.format("\"1\"")), chats, rules, t0)!!.title)
    // muted outright: not even a mention
    assertNull(PushConnect.notice(notify("""{"acc":"a","jid":"lobby@rooms.example.org?join","body":"b","mention":1}"""), chats, rules, t0))
    // an expired mute is no mute
    assertEquals("Bob", PushConnect.notice(notify("""{"acc":"a","jid":"bob@example.org","body":"b"}"""), chats, rules, t0)!!.title)
  }

  @Test fun aRunWaitsForEveryAccountToCatchUpAndForQuiet() {
    val run = PushConnect.Run(t0)
    assertNull(run.over(t0 + 1000, false))
    run.expect(listOf("ann@example.org", "work@example.org"))
    run.state("ann@example.org", "connected", t0 + 1000)
    run.catchup("ann@example.org", false, t0 + 1100)
    run.state("work@example.org", "connected", t0 + 1200)
    run.catchup("work@example.org", false, t0 + 1300)
    run.catchup("ann@example.org", true, t0 + 3000)
    // ann is done; work is still catching up, long past SETTLE_MS
    assertNull(run.over(t0 + 1300 + PushConnect.SETTLE_MS + 5000, false))
    run.catchup("work@example.org", true, t0 + 20_000)
    // both done, but a message came a moment ago (later than the read points' hold)
    run.activity(t0 + 20_000 + PushConnect.READ_HOLD_MS)
    val quiet = t0 + 20_000 + PushConnect.READ_HOLD_MS + PushConnect.QUIET_MS
    assertNull(run.over(quiet - 1, false))
    // a call ringing keeps it up
    assertNull(run.over(quiet, true))
    assertEquals("done", run.over(quiet, false))
    assertTrue(run.succeeded("ann@example.org", t0 + 30_000))
    assertTrue(run.succeeded("work@example.org", t0 + 30_000))
  }

  @Test fun aRingingCallKeepsTheRunPastItsBudgetButNotForEver() {
    val run = PushConnect.Run(t0)
    run.expect(listOf("ann@example.org"))
    run.state("ann@example.org", "connected", t0 + 500)
    // only this backend can answer or decline the call that rings on it
    assertNull(run.over(t0 + PushConnect.BUDGET_MS, true))
    assertNull(run.over(t0 + PushConnect.RINGING_MAX_MS - 1, true))
    assertEquals("budget", run.over(t0 + PushConnect.RINGING_MAX_MS, true))
    assertEquals("budget", run.over(t0 + PushConnect.BUDGET_MS, false))
    assertTrue(PushConnect.RINGING_MAX_MS > PushConnect.BUDGET_MS)
  }

  @Test fun aResumedStreamWithNoCatchupSettlesAfterAWhile() {
    val run = PushConnect.Run(t0)
    run.expect(listOf("ann@example.org"))
    run.state("ann@example.org", "connected", t0 + 500)
    assertFalse(run.settled("ann@example.org", t0 + 500 + PushConnect.SETTLE_MS - 1))
    assertNull(run.over(t0 + 500 + PushConnect.SETTLE_MS - 1, false))
    assertTrue(run.settled("ann@example.org", t0 + 500 + PushConnect.SETTLE_MS))
    assertEquals("done", run.over(t0 + 500 + PushConnect.SETTLE_MS, false))
  }

  @Test fun theSummariesShowForWhatTheRunDidNotSettle() {
    val run = PushConnect.Run(t0)
    run.expect(listOf("ann@example.org", "work@example.org", "off@example.org"))
    run.state("ann@example.org", "connected", t0 + 500)
    run.catchup("ann@example.org", true, t0 + 2000)
    // work connected but never finished its catch-up
    run.state("work@example.org", "connected", t0 + 600)
    run.catchup("work@example.org", false, t0 + 700)
    // off never connected: failed at CONNECT_MS
    assertNull(run.over(t0 + PushConnect.CONNECT_MS, false))
    // a real notice went up for one of work's chats
    run.shown.add(PushConnect.chatKey("work@example.org\u001fteam@rooms.example.org?join"))
    val at = t0 + PushConnect.BUDGET_MS
    assertEquals("budget", run.over(at, false))
    val left = run.fallback(
      listOf(
        pending("ann@example.org", "bob@example.org"),
        pending("work@example.org", "team@rooms.example.org"),
        pending("work@example.org", "carol@example.org"),
        pending("off@example.org", "dan@example.org"),
        pending("gone@example.org", "eve@example.org"),
      ),
      at,
    )
    // ann settled: tacky said what alerts. work's room has its real notice.
    // work's other chat, off's, and an account not enabled get their summaries.
    assertEquals(listOf("carol@example.org", "dan@example.org", "eve@example.org"), left.map { it.jid })
  }

  @Test fun anUpperCaseAccountIsSettledAndItsSummaryReplacedByTheRealNotice() {
    // The backend names the account as typed; the push (FCM: the summary's
    // `account`, mod_apush's nodeprep) lower-cased, and a sender may differ
    // in case from the chat's row too.
    val run = PushConnect.Run(t0)
    run.expect(listOf("Ann@Example.org"))
    run.state("Ann@Example.org", "connected", t0 + 500)
    run.catchup("Ann@Example.org", true, t0 + 2000)
    val n = PushConnect.notice(notify("""{"acc":"Ann@Example.org","jid":"Bob@Example.org","nick":"bob","body":"hi"}"""), chats, emptyMap(), t0)!!
    assertEquals("ann@example.org\u001fbob@example.org", n.key)
    run.shown.add(PushConnect.chatKey(n.key))
    val p = push("ann@example.org", "bob@example.org")
    assertEquals(n.key, p.key)
    assertTrue(run.succeeded("ann@example.org", t0 + 30_000))
    assertTrue(run.succeeded("Ann@Example.org", t0 + 30_000))
    val at = t0 + PushConnect.BUDGET_MS
    assertEquals("budget", run.over(at, false))
    // a summary for another chat of the same account: settled, so not shown either
    assertEquals(emptyList<String>(), run.fallback(listOf(pending("ann@example.org", "bob@example.org"), pending("ann@example.org", "carol@example.org")), at).map { it.jid })
  }

  @Test fun aFailedAccountDoesNotHoldTheRunAndABrokenRunShowsEverything() {
    val run = PushConnect.Run(t0)
    run.expect(listOf("ann@example.org", "bad@example.org"))
    run.state("ann@example.org", "connected", t0 + 500)
    run.catchup("ann@example.org", true, t0 + 1000)
    run.fail("bad@example.org")
    assertEquals("done", run.over(t0 + 1000 + PushConnect.READ_HOLD_MS, false))
    assertFalse(run.succeeded("bad@example.org", t0 + 6000))

    val locked = PushConnect.Run(t0)
    locked.broke("the store is locked (locked)")
    assertEquals("the store is locked (locked)", locked.over(t0 + 10, false))
    assertEquals(1, locked.fallback(listOf(pending("ann@example.org", "bob@example.org")), t0 + 10).size)

    val none = PushConnect.Run(t0)
    none.expect(emptyList())
    assertEquals("no enabled account", none.over(t0 + 10, false))
  }

  @Test fun aRunWhoseStoreOpenedForCallsOnlyGoesOnAndShowsTheSummaries() {
    // the status asked again after `unlock {key}`: a split store says
    // `call`, where the run goes on sealing
    assertNull(PushConnect.afterUnlock("call"))
    assertNull(PushConnect.afterUnlock("unlocked"))
    assertNull(PushConnect.afterUnlock("plaintext"))
    assertEquals("the store is locked (locked)", PushConnect.afterUnlock("locked"))

    val run = PushConnect.Run(t0)
    run.callOnly = true
    run.expect(listOf("ann@example.org"))
    run.state("ann@example.org", "connected", t0 + 10)
    run.catchup("ann@example.org", true, t0 + 20)
    assertEquals("done", run.over(t0 + 20 + PushConnect.READ_HOLD_MS, false))
    // Settled, but nothing read: the summaries are the notices.
    assertFalse(run.succeeded("ann@example.org", t0 + 20 + PushConnect.QUIET_MS))
    val left = run.fallback(listOf(pending("ann@example.org", "bob@example.org"), pending("ann@example.org", "carol@example.org")), t0 + 10)
    assertEquals(listOf("bob@example.org", "carol@example.org"), left.map { it.jid })
  }

  @Test fun aSplitStoreIsACallTierRun() {
    // `storage info` asked first: split means the call tier, where the
    // run seals; nothing more is opened
    assertTrue(PushConnect.callOnly(JSONObject().put("status", "locked").put("split", true)))
    assertTrue(PushConnect.callOnly(JSONObject().put("split", 1)))
    assertFalse(PushConnect.callOnly(JSONObject().put("status", "locked").put("split", false)))
    // an older backend's answer without `split`, or none at all: the status after the unlock says
    assertFalse(PushConnect.callOnly(JSONObject().put("status", "locked")))
    assertFalse(PushConnect.callOnly(null))
    assertFalse(PushConnect.callOnly("locked"))
  }

  @Test fun aTelegramSecretChatsNoticeNamesTheNetworkBesideAStrangersName() {
    fun title(rows: String) =
      PushConnect.notice(notify("""{"acc":"a","jid":"7+e2e-2@tg.example.org","body":"x"}"""), PushConnect.chats(JSONArray(rows)), emptyMap(), t0)!!.title
    fun row(source: String, more: String = "") =
      """{"jid":"7+e2e-2@tg.example.org","name":"Mari Kask","kind":"mtproto","peer":"7@tg.example.org","name_source":"$source"$more}"""
    assertEquals("Mari Kask (Telegram)", title("[" + row("carried") + "]"))
    assertEquals("Mari Kask (Telegram)", title("[" + row("pep") + "]"))
    // the person's own name for them, and one the transport vouches for as a contact
    assertEquals("Mari Kask", title("[" + row("roster") + "]"))
    assertEquals("Mari Kask", title("[" + row("carried") + """,{"jid":"7@tg.example.org","name":"Mari Kask","source":"roster"}]"""))
  }

  @Test fun aSecretChatsNoticeShowsNoWordsAndNoDevice() {
    val secret = PushConnect.chats(
      JSONArray(
        """[{"jid":"bob@example.org/phone","name":"Bob","groupchat":false,"kind":"secret","peer":"bob@example.org"},
            {"jid":"bob+e2e-7@tg.example.org","name":"","groupchat":false,"kind":"mtproto","peer":"Bob T"},
            {"jid":"team@rooms.example.org?join","name":"Team","groupchat":true}]"""
      )
    )
    // an OTR secret chat's row: "Secret message" under "Secret chat", nothing of the words, the sender or the device
    val otr = PushConnect.notice(notify("""{"acc":"a","jid":"bob@example.org/phone","nick":"bob","body":"the code is 42","message_id":"7"}"""), secret, emptyMap(), t0)!!
    assertEquals(SealedNotices.SECRET_TITLE, otr.title)
    assertEquals(SealedNotices.SECRET_BODY, otr.body)
    assertEquals(SealedNotices.SECRET_BODY, otr.text)
    assertEquals("", otr.sender)
    assertEquals("a\u001fbob@example.org/phone", otr.key)
    // no row (the list refused, or not listed yet) and a JID with a device: the same
    val unknown = PushConnect.notice(notify("""{"acc":"a","jid":"dan@example.org/laptop","nick":"dan","body":"psst"}"""), emptyMap(), emptyMap(), t0)!!
    assertEquals(SealedNotices.SECRET_TITLE, unknown.title)
    assertEquals(SealedNotices.SECRET_BODY, unknown.text)
    // a Telegram one not listed, known by its address
    val tgNew = PushConnect.notice(notify("""{"acc":"a","jid":"bob+e2e-9@tg.example.org","nick":"bob","body":"Secret message","spoiler":false}"""), emptyMap(), emptyMap(), t0)!!
    assertEquals(SealedNotices.SECRET_TITLE to SealedNotices.SECRET_BODY, tgNew.title to tgNew.body)
    // but a room's private message, its room listed, is told as any message
    val pm = PushConnect.notice(notify("""{"acc":"a","jid":"team@rooms.example.org/mira","nick":"mira","body":"psst"}"""), secret, emptyMap(), t0)!!
    assertEquals("psst", pm.text)
    // a Telegram secret chat: only that a message came, under the chat's name or its contact's
    val tg = PushConnect.notice(notify("""{"acc":"a","jid":"bob+e2e-7@tg.example.org","nick":"bob","body":"secret words"}"""), secret, emptyMap(), t0)!!
    assertEquals("Bob T", tg.title)
    assertEquals(NoticeWords.English.newMessage(), tg.text)
    assertEquals("", tg.sender)
    // a quiet one stays quiet (`silent`, or a quiet chat's `quiet`)
    assertTrue(PushConnect.notice(notify("""{"acc":"a","jid":"bob@example.org/phone","body":"x","silent":true}"""), secret, emptyMap(), t0)!!.silent)
    assertTrue(PushConnect.notice(notify("""{"acc":"a","jid":"bob@example.org","body":"x","quiet":1}"""), chats, emptyMap(), t0)!!.silent)
    // and muted, nothing
    val rules = mapOf("bob@example.org/phone" to PushMutes.Rule("", false))
    assertNull(PushConnect.notice(notify("""{"acc":"a","jid":"bob@example.org/phone","body":"x"}"""), secret, rules, t0))
  }

  @Test fun aStoreBehindThePassphraseAloneHasNoUnlockArguments() {
    // strict passphrase mode: no key kept (DeviceUnlockTest has the rest)
    assertNull(PushConnect.unlock(ctx))
  }

  @Test fun aNameNobodyVouchedForNeverTitlesANoticeAlone() {
    fun title(row: JSONObject?, nick: String = "Mom") = PushConnect.notice(
      JSONObject().put("acc", "ann@x").put("jid", "eve@y").put("body", "hi").put("nick", nick),
      PushConnect.chats(JSONArray().apply { row?.let { put(it.put("jid", "eve@y")) } }), emptyMap(), 1L,
    )!!.title
    val named = { source: String, from: String -> JSONObject().put("name", "Mom").put("name_source", from).put("source", source) }
    assertEquals("Mom (eve@y)", title(named("chat", "carried")))
    assertEquals("Mom (eve@y)", title(named("chat", "pep")))
    assertEquals("Mom", title(named("roster", "roster")))
    assertEquals("Mom", title(named("roster", "pep")))
    // A contact without a name: as the chat list calls them, whatever the message says.
    assertEquals("eve", title(JSONObject().put("source", "roster")))
    // A mail gateway's: the escapes of its address undone (XEP-0106), any other backslash as it is.
    assertEquals("bob@example.org", ChatNotices.addressTitle("bob\\40example.org@mail.example"))
    assertEquals("d'art \\41 /\\", ChatNotices.addressTitle("d\\27art\\20\\41\\20\\2F\\5c@x/phone"))
    // Not listed: the nick is the sender's own word.
    assertEquals("Mom (eve@y)", title(null))
    assertEquals("eve@y", title(null, nick = ""))
  }
}
