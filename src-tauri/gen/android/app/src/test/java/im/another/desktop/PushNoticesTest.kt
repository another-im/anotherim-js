package im.another.desktop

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
}
