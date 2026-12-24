package im.another.messenger

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/*
 * The shade's rules (ChatNotices) through a batch, the way
 * ShellNotifications applies them: each post reads the shade, the rule
 * gives the chat's notice, the summary is made from what is then showing.
 * A batch from several senders must not mix a sealed "4 new messages"
 * with readable notices.
 */
class ChatNoticesTest {
  // The words in English whatever a Robolectric test before this one left in NoticeWords.current.
  @Before fun englishWords() {
    NoticeWords.current = NoticeWords.English
  }

  private val acc = "ann@example.org"
  private fun k(jid: String) = ChatNotices.key("$acc\u001f$jid")

  /** The shade as ShellNotifications keeps it: the notices by key, and what rang. */
  private class Shade {
    val notices = LinkedHashMap<String, ChatNotices.Notice>()
    val rang = ArrayList<String>()

    fun message(rawKey: String, title: String, text: String, sender: String = "", unread: Int = 0, now: Long) {
      val key = ChatNotices.key(rawKey)
      val at = rawKey.indexOf('\u001f')
      val p = ChatNotices.readable(notices[key], key, rawKey.substring(0, at), rawKey.substring(at + 1), title, sender, text, unread, now)
      notices[key] = p.notice
      if (p.alert) rang.add(key)
    }

    fun push(rawKey: String, title: String, count: Int, now: Long) {
      val key = ChatNotices.key(rawKey)
      val at = rawKey.indexOf('\u001f')
      val p = ChatNotices.sealed(notices[key], key, rawKey.substring(0, at), rawKey.substring(at + 1), title, PushNotices.newMessages(count), count, now) ?: return
      notices[key] = p.notice
      if (p.alert) rang.add(key)
    }

    fun locked(rawKey: String, title: String, count: Int, now: Long) {
      val key = ChatNotices.key(rawKey)
      val at = rawKey.indexOf('\u001f')
      val p = ChatNotices.locked(notices[key], key, rawKey.substring(0, at), rawKey.substring(at + 1), title, PushNotices.newMessages(count), count, now)
      notices[key] = p.notice
      if (p.alert) rang.add(key)
    }

    fun summary() = ChatNotices.summary(notices.values)
  }

  // The shade titles a 1:1 by its shortcut and draws the notice's other
  // name again as a line.
  @Test fun aNoticeTakesTheNameItsShortcutCarries() {
    val n = ChatNotices.readable(null, k("tlasol@x"), acc, "tlasol@x", "tlasol (tlasol@x)", "", "hi", 1, 1_000L).notice
    assertEquals("tlasol@x", ChatNotices.titled(n, "tlasol@x").title)
    assertEquals(n.copy(title = "tlasol@x"), ChatNotices.titled(n, "tlasol@x"))
    // No shortcut, or one of no name: the notice's own.
    assertTrue(ChatNotices.titled(n, null) === n)
    assertTrue(ChatNotices.titled(n, "") === n)
    assertTrue(ChatNotices.titled(n, n.title) === n)
  }

  @Test fun aBatchFromFourSendersReadByTheLiveSessionIsFourChatsOfMessagesAndASummaryThatCountsThem() {
    val s = Shade()
    val t0 = 1_000_000L
    // The pushes come first (the session was asleep), sealed, one per sender.
    s.push("$acc\u001falice@example.org", "alice", 1, t0)
    s.push("$acc\u001fbob@example.org", "bob", 2, t0 + 10)
    s.push("$acc\u001fcarol@example.org", "carol", 1, t0 + 20)
    s.push("$acc\u001fteam@rooms.example.org", "Team", 1, t0 + 30)
    assertEquals("5 new messages", s.summary()!!.title)
    // The session wakes and reads them: each chat's sealed notice becomes its messages.
    s.message("$acc\u001falice@example.org", "Alice", "hi", unread = 1, now = t0 + 2_000)
    s.message("$acc\u001fbob@example.org", "Bob", "one", unread = 1, now = t0 + 2_010)
    s.message("$acc\u001fbob@example.org", "Bob", "two", unread = 2, now = t0 + 2_020)
    s.message("$acc\u001fcarol@example.org", "Carol", "yo", unread = 1, now = t0 + 2_030)
    // a room: the page names it by its bookmark, `?join`, the push by the bare address
    s.message("$acc\u001fteam@rooms.example.org?join", "Team", "lunch?", sender = "mira", unread = 1, now = t0 + 2_040)
    assertEquals(4, s.notices.size)
    assertTrue("no chat is left sealed", s.notices.values.all { it.readable })
    assertEquals(listOf("one", "two"), s.notices[k("bob@example.org")]!!.lines.map { it.text })
    val sum = s.summary()!!
    assertEquals("5 new messages", sum.title)
    assertEquals("from 4 chats", sum.text)
    assertEquals(listOf("Alice: hi", "Bob: two", "Carol: yo", "Team: mira: lunch?"), sum.lines)
    // The pushes rang; reading the messages they counted did not ring again.
    assertEquals(listOf("alice", "bob", "carol", "team").map { j -> s.notices.keys.first { it.contains(j) } }, s.rang)
    // a message no push counted does
    s.message("$acc\u001fcarol@example.org", "Carol", "and another", unread = 2, now = t0 + 3_000)
    assertEquals(k("carol@example.org"), s.rang.last())
    assertEquals(5, s.rang.size)
  }

  @Test fun theTrailingCoalescedPushNeverTurnsMessagesReadBackIntoACount() {
    val s = Shade()
    val t0 = 1_000_000L
    s.message("$acc\u001falice@example.org", "Alice", "hi", unread = 1, now = t0)
    s.message("$acc\u001fbob@example.org", "Bob", "one", unread = 1, now = t0 + 5)
    s.message("$acc\u001fbob@example.org", "Bob", "two", unread = 2, now = t0 + 6_000)
    s.message("$acc\u001fbob@example.org", "Bob", "three", unread = 3, now = t0 + 12_000)
    val before = LinkedHashMap(s.notices)
    // mod_apush's push window: the burst's trailing push, 20 s on, counting 3.
    s.push("$acc\u001fbob@example.org", "bob", 3, t0 + 20_000)
    s.push("$acc\u001falice@example.org", "alice", 1, t0 + 20_001)
    assertEquals(before, s.notices)
    assertEquals("4 new messages", s.summary()!!.title)
    assertEquals(listOf("Alice: hi", "Bob: three"), s.summary()!!.lines)
    // a push long after, counting no more than was read: the same messages
    s.push("$acc\u001fbob@example.org", "bob", 3, t0 + 300_000)
    assertEquals(before, s.notices)
  }

  @Test fun aPushThatCountsMoreThanWasReadLongAfterAddsALineAndTheReaderTakesItBack() {
    val s = Shade()
    val t0 = 1_000_000L
    s.message("$acc\u001fbob@example.org", "Bob", "one", unread = 1, now = t0)
    // within the cover window, whatever it counts, the reader is about to show it
    s.push("$acc\u001fbob@example.org", "bob", 2, t0 + 1_000)
    assertEquals(0, s.notices[k("bob@example.org")]!!.more)
    // long after, 3 counted, 1 read: the messages read stay, a line says two more
    s.push("$acc\u001fbob@example.org", "bob", 3, t0 + 60_000)
    val n = s.notices[k("bob@example.org")]!!
    assertTrue(n.readable)
    assertEquals(listOf("one"), n.lines.map { it.text })
    assertEquals(2, n.more)
    assertEquals(3, n.count)
    assertEquals("2 more new messages", ChatNotices.moreText(n.more))
    // and it rang, for messages nothing has shown
    assertEquals(k("bob@example.org"), s.rang.last())
    // a repeat of that push changes nothing
    val was = s.rang.size
    s.push("$acc\u001fbob@example.org", "bob", 3, t0 + 61_000)
    assertEquals(was, s.rang.size)
    // the reader reaches them: the line goes, the messages are the reader's
    s.message("$acc\u001fbob@example.org", "Bob", "three", unread = 3, now = t0 + 62_000)
    val m = s.notices[k("bob@example.org")]!!
    assertEquals(0, m.more)
    assertEquals(3, m.count)
    assertEquals(listOf("one", "three"), m.lines.map { it.text })
  }

  @Test fun whileTheStoreIsShutTheChatsAreSealedAndTheFirstMessageReadReplacesEach() {
    val s = Shade()
    val t0 = 1_000_000L
    s.push("$acc\u001falice@example.org", "alice", 3, t0)
    s.push("$acc\u001fbob@example.org", "bob", 1, t0 + 1)
    assertTrue(s.notices.values.none { it.readable })
    assertEquals(listOf("3 new messages from alice", "1 new message from bob"), s.summary()!!.lines)
    assertEquals("4 new messages", s.summary()!!.title)
    // Opened a minute later: alice's three read, bob's not yet.
    s.message("$acc\u001falice@example.org", "Alice", "c", unread = 3, now = t0 + 60_000)
    assertEquals(listOf("Alice: c", "1 new message from bob"), s.summary()!!.lines)
    assertEquals("4 new messages", s.summary()!!.title)
    // and they ring again, being past the window the pushes rang in
    assertEquals(3, s.rang.size)
  }

  @Test fun whileTheMessagesAreLockedWithThePhoneTheyAreCountedOnTopOfWhatWasReadAndTheReaderTakesThemBack() {
    // The messages lock with the phone; what comes then
    // is sealed (libtacky's notify <Sealed>), who and how many, never what.
    val s = Shade()
    val t0 = 1_000_000L
    s.message("$acc\u001falice@example.org", "Alice", "a", unread = 2, now = t0)
    // Locked; a minute later two more from alice, one from bob.
    s.locked("$acc\u001falice@example.org", "Alice", 1, t0 + 60_000)
    s.locked("$acc\u001falice@example.org", "Alice", 2, t0 + 61_000)
    s.locked("$acc\u001fbob@example.org", "bob", 1, t0 + 62_000)
    val alice = s.notices[k("alice@example.org")]!!
    // Never the words from before the lock: the chat and how many.
    assertFalse(alice.readable)
    assertTrue(alice.lines.isEmpty())
    assertEquals("4 new messages", alice.text)
    assertEquals(4, alice.count)
    assertFalse(s.notices[k("bob@example.org")]!!.readable)
    assertEquals("5 new messages", s.summary()!!.title)
    // each one rang: they are new
    assertEquals(4, s.rang.size)
    // Opened: the four of alice's read replace the count.
    s.message("$acc\u001falice@example.org", "Alice", "d", unread = 4, now = t0 + 120_000)
    assertEquals(0, s.notices[k("alice@example.org")]!!.more)
  }

  @Test fun aLockedCountNeverShowsFewerThanAPushAlreadyDid() {
    val s = Shade()
    val t0 = 1_000_000L
    s.push("$acc\u001fbob@example.org", "bob", 3, t0)
    s.locked("$acc\u001fbob@example.org", "bob", 1, t0 + 1_000)
    assertEquals(3, s.notices[k("bob@example.org")]!!.count)
    s.locked("$acc\u001fbob@example.org", "bob", 4, t0 + 2_000)
    assertEquals(4, s.notices[k("bob@example.org")]!!.count)
  }

  @Test fun aSealedChatIsReplacedNotJoinedAndAReadOneKeepsItsNewestLines() {
    val s = Shade()
    val t0 = 1_000_000L
    s.push("$acc\u001fbob@example.org", "bob", 1, t0)
    s.push("$acc\u001fbob@example.org", "bob", 2, t0 + 100)
    assertEquals(1, s.notices.size)
    assertEquals(2, s.notices[k("bob@example.org")]!!.count)
    assertNull(s.summary())
    for (i in 1..10) s.message("$acc\u001fbob@example.org", "Bob", "m$i", now = t0 + 1_000 + i)
    val n = s.notices[k("bob@example.org")]!!
    assertEquals(ChatNotices.MAX_LINES, n.lines.size)
    assertEquals("m10", n.lines.last().text)
    // no unread said: one more each time
    assertEquals(10, n.count)
  }

  @Test fun aRoomIsOneChatWhetherNamedByItsBookmarkOrItsAddress() {
    assertEquals(ChatNotices.key("Ann@Example.org\u001fTeam@rooms.example.org?join"), ChatNotices.key("ann@example.org\u001fteam@rooms.example.org"))
    // a room PM's resource is kept as it is
    assertEquals("a@x\u001fteam@rooms.example.org/Mira", ChatNotices.key("A@X\u001fTeam@Rooms.example.org/Mira"))
  }

  @Test fun theShadeTakesWhatWasJustPostedUntilTheSystemListsItAndForgetsWhatWasSwipedAway() {
    val t0 = 1_000_000L
    val a = ChatNotices.readable(null, k("alice@example.org"), acc, "alice@example.org", "Alice", "", "hi", 1, t0).notice
    val b = ChatNotices.readable(null, k("bob@example.org"), acc, "bob@example.org", "Bob", "", "yo", 1, t0 + 10).notice
    // the system lists alice only, bob just posted: both are showing, and the summary goes up
    val shade = ChatNotices.shade(listOf(a), mapOf(a.key to a, b.key to b), t0 + 20)
    assertEquals(setOf(a.key, b.key), shade.keys)
    assertNotNull(ChatNotices.summary(shade.values))
    // a newer post than the list's copy wins
    val a2 = ChatNotices.readable(a, a.key, acc, "alice@example.org", "Alice", "", "again", 2, t0 + 30).notice
    assertEquals(a2, ChatNotices.shade(listOf(a), mapOf(a.key to a2), t0 + 40)[a.key])
    // long after, bob not listed: swiped away
    assertFalse(b.key in ChatNotices.shade(listOf(a), mapOf(b.key to b), t0 + ChatNotices.RECENT_MS + 10))
  }

  @Test fun aNoticeRidesInItsExtrasAndComesBackTheSame() {
    val t0 = 1_000_000L
    val read = ChatNotices.readable(null, k("team@rooms.example.org"), acc, "team@rooms.example.org?join", "Team", "mira", "lunch?", 4, t0).notice
    assertEquals(read, ChatNotices.fromJson(ChatNotices.toJson(read)))
    val sealed = ChatNotices.sealed(null, k("bob@example.org"), acc, "bob@example.org", "bob", "Mentioned you", 2, t0)!!.notice
    assertEquals(sealed, ChatNotices.fromJson(ChatNotices.toJson(sealed)))
    assertNull(ChatNotices.fromJson(""))
    assertNull(ChatNotices.fromJson("{"))
    assertNull(ChatNotices.fromJson("{}"))
  }

  @Test fun theSummaryWordsEachKind() {
    val t0 = 1_000_000L
    val call = ChatNotices.sealed(null, "$acc\u001f", acc, "", "another.im", "New message (ann@example.org)", 0, t0)!!.notice
    val alice = ChatNotices.sealed(null, k("alice@example.org"), acc, "alice@example.org", "alice", "3 new messages", 3, t0)!!.notice
    assertNull(ChatNotices.summary(listOf(alice)))
    val s = ChatNotices.summary(listOf(alice, call))!!
    // a senderless push counts one and is listed by its title
    assertEquals("4 new messages", s.title)
    assertEquals(listOf("3 new messages from alice", "another.im"), s.lines)
    assertEquals("1 new message", PushNotices.newMessages(1))
  }

  @Test fun theLockSealsWhatWasReadAndCountsWhatComesOnTopOfIt() {
    val s = Shade()
    val t0 = 1_000_000L
    s.message("$acc\u001falice@example.org", "Alice", "the door code is 4711", unread = 1, now = t0)
    s.message("$acc\u001falice@example.org", "Alice", "and the alarm 1234", unread = 2, now = t0 + 1_000)
    s.push("$acc\u001fbob@example.org", "bob", 3, t0 + 2_000)
    // The phone locks: each readable notice sealed, a sealed one left as it is.
    for ((key, n) in s.notices.toMap()) ChatNotices.seal(n, t0 + 3_000)?.let { s.notices[key] = it }
    assertNull(ChatNotices.seal(s.notices[k("bob@example.org")]!!, t0 + 3_000))
    val alice = s.notices[k("alice@example.org")]!!
    assertFalse(alice.readable)
    assertEquals("2 new messages", alice.text)
    assertEquals(2, alice.count)
    assertFalse(ChatNotices.toJson(alice).contains("4711"))
    assertEquals("2 new messages from Alice", ChatNotices.line(alice))
    assertEquals("5 new messages", s.summary()!!.title)
    // One more from alice while locked: three, never the old lines.
    s.locked("$acc\u001falice@example.org", "Alice", 1, t0 + 60_000)
    assertEquals(3, s.notices[k("alice@example.org")]!!.count)
    assertTrue(s.notices[k("alice@example.org")]!!.lines.isEmpty())
    // A message the page had in hand as the tier closed: sealed too, by tacky's count.
    val p = ChatNotices.readWhileSealed(s.notices[k("alice@example.org")], k("alice@example.org"), acc, "alice@example.org", "Alice", 4, t0 + 61_000)
    assertTrue(p.alert)
    assertFalse(p.notice.readable)
    assertEquals(4, p.notice.count)
    // tacky's count unknown: one more than shown
    assertEquals(5, ChatNotices.readWhileSealed(p.notice, p.notice.key, acc, "alice@example.org", "Alice", 0, t0 + 62_000).notice.count)
    assertEquals(1, ChatNotices.readWhileSealed(null, k("carol@example.org"), acc, "carol@example.org", "carol", 0, t0).notice.count)
  }

  // -- the conversation -----------------------------------------

  @Test fun aReadableNoticeKeepsItsNewestMessageIdForMarkAsReadAndOffersBothActions() {
    val bob = k("bob@example.org")
    val one = ChatNotices.readable(null, bob, acc, "bob@example.org", "Bob", "", "hi", 1, 1_000, row = "m500").notice
    assertEquals("m500", one.row)
    // A later line with no id keeps the one known; a newer one moves it.
    assertEquals("m500", ChatNotices.readable(one, bob, acc, "bob@example.org", "Bob", "", "and", 2, 2_000).notice.row)
    assertEquals("m900", ChatNotices.readable(one, bob, acc, "bob@example.org", "Bob", "", "more", 2, 2_000, row = "m900").notice.row)
    assertEquals(listOf(ChatNotices.Action.REPLY, ChatNotices.Action.MARK_READ), ChatNotices.actions(one))
    assertEquals(listOf(ChatNotices.Action.REPLY), ChatNotices.actions(one.copy(row = "")))
    // Sealed -- a push's, or one sealed at the lock -- offers nothing, and keeps no message id.
    val sealed = ChatNotices.seal(one, 3_000)!!
    assertTrue(ChatNotices.actions(sealed).isEmpty())
    assertEquals("", sealed.row)
    assertTrue(ChatNotices.actions(ChatNotices.sealed(null, bob, acc, "bob@example.org", "bob", "1 new message", 1, 0)!!.notice).isEmpty())
  }

  @Test fun aReplyFromTheNoticeIsALineOfTheirsThatNeitherRingsNorCountsNorLeadsTheSummary() {
    val bob = k("bob@example.org")
    val read = ChatNotices.readable(null, bob, acc, "bob@example.org", "Bob", "", "tea?", 1, 1_000, row = "m5").notice
    val replied = ChatNotices.replied(read, "yes", 2_000)!!
    assertEquals(listOf(false, true), replied.lines.map { it.mine })
    assertEquals(read.count, replied.count)
    assertEquals(read.rung, replied.rung)
    assertEquals("tea?", replied.text)
    assertEquals("m5", replied.row)
    // Bob's next message comes under it, and the reply stays a line of theirs.
    val next = ChatNotices.readable(replied, bob, acc, "bob@example.org", "Bob", "", "great", 2, 3_000).notice
    assertEquals(listOf("tea?", "yes", "great"), next.lines.map { it.text })
    assertEquals("great", next.text)
    // Nothing to answer under: gone, or sealed meanwhile.
    assertNull(ChatNotices.replied(null, "yes", 2_000))
    assertNull(ChatNotices.replied(ChatNotices.seal(read, 1_500), "yes", 2_000))
  }

  @Test fun theReplyAndTheMessageIdRideInTheExtrasAndARoomIsKnownByItsJoin() {
    val read = ChatNotices.readable(null, k("room@muc.example.org"), acc, "room@muc.example.org?join", "Room", "", "hi", 1, 1_000, row = "m77").notice
    assertTrue(read.room)
    val back = ChatNotices.fromJson(ChatNotices.toJson(ChatNotices.replied(read, "me too", 2_000)!!))!!
    assertEquals("m77", back.row)
    assertEquals(listOf(false, true), back.lines.map { it.mine })
    assertFalse(ChatNotices.readable(null, k("bob@example.org"), acc, "bob@example.org", "Bob", "", "hi", 1, 1_000).notice.room)
    // An older build's extras (a stamp, no id): no Mark as read.
    assertEquals("", ChatNotices.fromJson("""{"key":"a\u001fb","lines":[{"s":"","t":"x","at":1}],"stamp":5}""")!!.row)
  }

  @Test fun noMoreThanTheCapShowTheOldestTakenDownFirst() {
    fun n(key: String, at: Long) = ChatNotices.Notice(key, "a", key, key, emptyList(), 0, 1, "1 new message", at)
    val shade = linkedMapOf("x" to n("x", 30), "y" to n("y", 10), "z" to n("z", 20))
    assertEquals(emptyList<String>(), ChatNotices.overflow(shade, "w", cap = 4))
    assertEquals(listOf("y"), ChatNotices.overflow(shade, "w", cap = 3))
    assertEquals(listOf("y", "z"), ChatNotices.overflow(shade, "w", cap = 2))
    // One showing already is replaced, nothing taken down.
    assertEquals(emptyList<String>(), ChatNotices.overflow(shade, "x", cap = 2))
  }

  @Test fun aVeryLongMessageIsCutSoItsNoticeIsStillPosted() {
    // Whole, seven of them pass the megabyte Android takes in one call, and notify() throws.
    val n = ChatNotices.readable(null, "k", "ann@x", "bob@x", "Bob", "", "x".repeat(200_000), 1, 1L).notice
    assertTrue(n.lines.single().text.length < 5_000)
    assertEquals("hi", ChatNotices.readable(n, "k", "ann@x", "bob@x", "Bob", "", "hi", 2, 2L).notice.lines.last().text)
  }
}
