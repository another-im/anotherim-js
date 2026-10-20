package im.another.messenger

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PushNoticesTest {
  private fun open(vararg kv: Pair<String, Any>) = PushNotices.fromOpen(JSONObject(mapOf(*kv)))

  @Test fun countsFromTheSenderAndKeysByChat() {
    val p = open("acc" to "ann@another.im", "jid" to "alice@example.org", "kind" to "alert", "title" to "alice", "body" to "3 new messages", "count" to 3)
    assertEquals("alice", p.title)
    assertEquals("3 new messages", p.body)
    assertEquals(3, p.count)
    assertFalse(p.call)
    assertEquals("ann@another.im\u001falice@example.org", p.key)
    assertEquals("1 new message", open("jid" to "bob@example.org", "title" to "bob", "count" to 1).body)
  }

  @Test fun aMentionIsReadOnlyWhenTrueAndSaysSo() {
    val room = arrayOf<Pair<String, Any>>("acc" to "ann@another.im", "jid" to "team@conf.another.im", "kind" to "alert", "title" to "carol · Team", "count" to 1)
    val m = open(*room, "mention" to true)
    assertTrue(m.mention)
    assertEquals("carol · Team", m.title)
    assertEquals("Mentioned you", m.body)
    assertEquals("Mentioned you · 3 new messages", open(*room, "mention" to true, "count" to 3).body)
    assertFalse(open(*room).mention)
    assertEquals("1 new message", open(*room).body)
    assertFalse(open(*room, "mention" to false).mention)
    assertFalse(open(*room, "mention" to "true").mention)
  }

  @Test fun anUpperCaseAccountKeysAsTheServerAndThePageWriteIt() {
    // PushCrypto.open gives the account as the page typed it, the sender as the server keeps it
    val p = open("acc" to "Ann@Another.IM", "jid" to "Alice@Example.org", "title" to "alice", "count" to 1)
    assertEquals("ann@another.im\u001falice@example.org", p.key)
    // the page's key (state/notifications.ts keyFor) and an older spelling meet it
    assertEquals(p.key, PushNotices.normKey("Ann@Another.IM\u001fAlice@Example.org"))
    assertEquals(p.key, PushNotices.keyOf("ann@another.im", "alice@example.org"))
    // a room PM's nick keeps its case
    assertEquals("ann@another.im\u001flobby@rooms.example.org/Mira K", PushNotices.keyOf("Ann@Another.IM", "Lobby@Rooms.Example.org/Mira K"))
    assertEquals("ann@another.im\u001f", PushNotices.normKey("Ann@Another.IM\u001f"))
  }

  @Test fun neverShowsAMessageText() {
    // a body that is not the count, with a sender: the count is shown instead
    val p = open("acc" to "a@x", "jid" to "alice@example.org", "title" to "alice", "body" to "the secret plan")
    assertEquals("1 new message", p.body)
    assertEquals(1, p.count)
    assertFalse(p.toString().contains("secret"))
    assertEquals("1 new message", PushNotices.newMessages(0))
    assertEquals("21 new messages", PushNotices.newMessages(21))
  }

  @Test fun withoutASenderSaysOnlyThatSomethingCame() {
    val p = open("acc" to "ann@another.im", "jid" to "", "title" to "another.im", "body" to "New message (ann@another.im)")
    assertEquals("New message (ann@another.im)", p.body)
    assertEquals("ann@another.im\u001f", p.key)
  }

  @Test fun aCallIsACall() {
    val p = open("acc" to "a@x", "jid" to "mira@example.org", "kind" to "voip", "title" to "Call from mira", "body" to "Open another.im to answer.")
    assertTrue(p.call)
    assertEquals("Call from mira", p.title)
  }

  @Test fun theGroupSummaryListsTheChats() {
    val alice = PushNotices.Pending("a@x\u001falice@example.org", "alice", 3)
    val bob = PushNotices.Pending("a@x\u001fbob@example.org", "bob", 1)
    assertNull(PushNotices.summary(listOf(alice)))
    // the same chat twice is one chat, the newer notice counting
    assertNull(PushNotices.summary(listOf(alice.copy(count = 2), alice)))
    val s = PushNotices.summary(listOf(alice, bob))!!
    assertEquals("4 new messages", s.title)
    assertEquals("from 2 chats", s.text)
    assertEquals(listOf("3 new messages from alice", "1 new message from bob"), s.lines)
    // the page's own notice (no count) is listed by its title, one message
    val live = PushNotices.Pending("a@x\u001fcarol@example.org", "Carol", 0)
    assertEquals(listOf("3 new messages from alice", "Carol"), PushNotices.summary(listOf(alice, live))!!.lines)
    assertEquals("4 new messages", PushNotices.summary(listOf(alice, live))!!.title)
  }

  @Test fun aBurstForOneChatAlertsOnce() {
    val k = "ann@another.im\u001fanother.im"
    val other = "ann@another.im\u001falice@example.org"
    val t0 = 1_000_000L
    assertTrue(PushNotices.alerts(k, t0))
    // the same message pushed again and again: updated, not rung
    assertFalse(PushNotices.alerts(k, t0 + 200))
    assertFalse(PushNotices.alerts(k, t0 + PushNotices.REPEAT_WINDOW_MS - 1))
    // another chat is its own
    assertTrue(PushNotices.alerts(other, t0 + 300))
    // after the window, a new push rings again
    assertTrue(PushNotices.alerts(k, t0 + PushNotices.REPEAT_WINDOW_MS))
    // read (withdrawn): the next push rings at once
    PushNotices.forgetAlert(k)
    assertTrue(PushNotices.alerts(k, t0 + PushNotices.REPEAT_WINDOW_MS + 1))
    PushNotices.forgetAlert(k)
    PushNotices.forgetAlert(other)
  }

  // -- edges -------------------------------------------------------------------

  @Test fun aCountMissingZeroOrNegativeIsOne() {
    assertEquals(1, open("jid" to "alice@example.org", "title" to "alice").count)
    assertEquals(1, open("jid" to "alice@example.org", "count" to 0).count)
    assertEquals(1, open("jid" to "alice@example.org", "count" to -4).count)
    assertEquals("1 new message", open("jid" to "alice@example.org", "count" to -4).body)
  }

  @Test fun aSenderlessPushWithNoWordsSaysANewMessage() {
    val p = open("acc" to "ann@another.im", "title" to "another.im")
    assertEquals("New message", p.body)
    assertEquals("", p.jid)
    assertFalse(p.call)
  }

  @Test fun aCallKeepsItsOwnWordsWithOrWithoutACaller() {
    assertEquals("Open another.im to answer.", open("kind" to "voip", "body" to "Open another.im to answer.").body)
    val named = open("acc" to "a@x", "jid" to "mira@example.org", "kind" to "voip", "body" to "Incoming call", "count" to 7)
    assertEquals("Incoming call", named.body)
    assertTrue(named.call)
    // Only `voip` is a call.
    assertFalse(open("jid" to "mira@example.org", "kind" to "VOIP").call)
  }

  @Test fun theSummaryKeepsAChatInItsPlaceWithItsNewestCount() {
    val alice = PushNotices.Pending("a@x\u001falice@example.org", "alice", 3)
    val bob = PushNotices.Pending("a@x\u001fbob@example.org", "bob", 1)
    val carol = PushNotices.Pending("a@x\u001fcarol@example.org", "carol", 2)
    val s = PushNotices.summary(listOf(alice, bob, carol, alice.copy(count = 5)))!!
    assertEquals(listOf("5 new messages from alice", "1 new message from bob", "2 new messages from carol"), s.lines)
    assertEquals("8 new messages", s.title)
    assertEquals("from 3 chats", s.text)
    assertNull(PushNotices.summary(emptyList()))
  }

  @Test fun aClockThatWentBackAlertsAgain() {
    val k = "edge@another.im\u001fclock"
    val t0 = 5_000_000L
    assertTrue(PushNotices.alerts(k, t0))
    // Set back (a time sync): not inside the window as it is measured, so it rings.
    assertTrue(PushNotices.alerts(k, t0 - 1_000))
    assertFalse(PushNotices.alerts(k, t0))
    PushNotices.forgetAlert(k)
  }
}
