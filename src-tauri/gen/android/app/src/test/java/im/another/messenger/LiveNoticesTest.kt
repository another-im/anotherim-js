package im.another.messenger

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/*
 * LiveNotices' rules, plain JVM: when an account's chat list is asked for
 * again, and which queued `notify <Notify>` a chat read meanwhile drops.
 */
class LiveNoticesTest {
  private val bob = PushConnect.Chat("Bob", false)

  @Test fun aListIsAskedOnceThenAgainWhenOldOrWithoutTheChat() {
    val c = LiveNotices.Chats(freshMs = 600_000, refusedMs = 30_000)
    // nothing kept: asked
    assertTrue(c.wanted("ann@x", "bob@x", 1_000))
    c.answered("ann@x", mapOf("bob@x" to bob), 1_000)
    // kept and fresh, the chat in it: not asked; the account named in another case is the same
    assertFalse(c.wanted("ann@x", "bob@x", 2_000))
    assertFalse(c.wanted("Ann@X", "bob@x", 2_000))
    assertEquals(mapOf("bob@x" to bob), c.known("ANN@x"))
    // a chat the copy does not have (new since): asked, but not at each of its messages
    assertFalse(c.wanted("ann@x", "carol@x", 2_000))
    assertTrue(c.wanted("ann@x", "carol@x", 31_000))
    // a room is in it under its bare JID or its ?join row alike
    c.answered("ann@x", mapOf("bob@x" to bob, "room@muc.x?join" to PushConnect.Chat("Room", true)), 1_000)
    assertFalse(c.wanted("ann@x", "room@muc.x", 31_000))
    assertFalse(c.wanted("ann@x", "room@muc.x?join", 31_000))
    assertFalse(c.wanted("ann@x", "bob@x?join", 31_000))
    // old: asked
    assertTrue(c.wanted("ann@x", "bob@x", 601_000))
    // a clock gone back: asked rather than trusted
    assertTrue(c.wanted("ann@x", "bob@x", 500))
    // another account is its own
    assertTrue(c.wanted("cid@x", "bob@x", 2_000))
    assertEquals(emptyMap<String, PushConnect.Chat>(), c.known("cid@x"))
  }

  @Test fun aRefusedListIsNotAskedForAWhileAndWhatWasKnownStays() {
    val c = LiveNotices.Chats(freshMs = 600_000, refusedMs = 30_000)
    c.answered("ann@x", mapOf("bob@x" to bob), 0)
    c.refused("ann@x", 700_000)
    // old, but refused just now: not asked, the old copy is what is known
    assertFalse(c.wanted("ann@x", "bob@x", 710_000))
    assertFalse(c.wanted("ann@x", "carol@x", 710_000))
    assertEquals(mapOf("bob@x" to bob), c.known("ann@x"))
    // the refusal's while over: asked again
    assertTrue(c.wanted("ann@x", "bob@x", 730_000))
    // answered: the refusal forgotten
    c.answered("ann@x", mapOf("bob@x" to bob), 730_000)
    assertFalse(c.wanted("ann@x", "bob@x", 731_000))
  }

  @Test fun aReadDropsTheQueuedNoticesItCoversOnly() {
    val r = LiveNotices.Reads()
    val first = r.take()
    val second = r.take()
    // read up to the first's stamp, after both were queued
    r.read("ann@x\u001fbob@x", 100)
    val third = r.take()
    assertTrue(r.covers("ann@x\u001fbob@x", first, 100))
    // a later message of the chat, queued before the read: not covered by its stamp
    assertFalse(r.covers("ann@x\u001fbob@x", second, 200))
    // one queued after the read: never
    assertFalse(r.covers("ann@x\u001fbob@x", third, 50))
    // another chat: never
    assertFalse(r.covers("ann@x\u001fcarol@x", first, 100))
    // read wholly (no stamp): every one queued before it
    r.read("ann@x\u001fcarol@x", 0)
    assertTrue(r.covers("ann@x\u001fcarol@x", second, 999_999))
    assertFalse(r.covers("ann@x\u001fcarol@x", r.take(), 1))
  }

  @Test fun theReadsKeptAreBounded() {
    val r = LiveNotices.Reads(kept = 2)
    val at = r.take()
    r.read("a", 0)
    r.read("b", 0)
    r.read("c", 0)
    assertFalse(r.covers("a", at, 1))
    assertTrue(r.covers("c", at, 1))
  }
}
