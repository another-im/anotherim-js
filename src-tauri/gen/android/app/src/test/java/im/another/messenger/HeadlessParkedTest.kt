package im.another.messenger

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The owner, 2026-12-08: "62 messages" from a chat answered on the laptop
 * all along. A headless run's catch-up told its messages (`notify
 * <Notify>`) before the account's chat list was read, so they were parked;
 * the read point (`message <OwnRead>`) came next and withdrew nothing yet;
 * the flush then posted the parked ones. A read drops what it covers.
 */
class HeadlessParkedTest {
  private fun notify(jid: String, ts: Long) = JSONObject().put("acc", "ann@x").put("jid", jid).put("timestamp", ts)

  @Test
  fun aReadDropsTheParkedNoticesItCovers() {
    val parked = mutableListOf(notify("bob@x", 10), notify("bob@x", 20), notify("bob@x", 30), notify("carol@x", 5))
    HeadlessSession.readParked(parked, "bob@x", 20)
    assertEquals(listOf("bob@x" to 30L, "carol@x" to 5L), parked.map { it.optString("jid") to it.optLong("timestamp") })
  }

  @Test
  fun aReadWithNoPointDropsTheChatsAndCaseAndRoomsJoinAreOneChat() {
    val parked = mutableListOf(notify("Bob@X", 10), notify("room@muc.x?join", 7), notify("carol@x", 5))
    HeadlessSession.readParked(parked, "bob@x", 0)
    HeadlessSession.readParked(parked, "room@muc.x", 7)
    assertEquals(listOf("carol@x"), parked.map { it.optString("jid") })
  }
}
