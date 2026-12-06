package im.another.messenger

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PushStampsTest {
  @Test fun aReadWithdrawsUnlessItIsOlderThanTheNewestMessagePushed() {
    // the read of message 1 came after the push for message 2: the notice stays
    assertFalse(PushStamps.readWithdraws(1_000L, 2_000L))
    // a read at or after the newest message pushed: withdrawn
    assertTrue(PushStamps.readWithdraws(2_000L, 2_000L))
    assertTrue(PushStamps.readWithdraws(3_000L, 2_000L))
  }

  @Test fun aReadOrAPushWithNoStampIsAsBefore() {
    // an older server stamps no read: withdrawn, whatever was pushed
    assertTrue(PushStamps.readWithdraws(0L, 2_000L))
    // no message pushed with a stamp (an older server, or none kept): withdrawn
    assertTrue(PushStamps.readWithdraws(1_000L, null))
    assertTrue(PushStamps.readWithdraws(0L, null))
  }

  @Test fun aNoteKeepsTheNewestStampAndIgnoresNone() {
    var s = PushStamps.noted(emptyMap(), "k", 2_000L)
    assertEquals(2_000L, s["k"])
    // an older push arriving late does not move it back
    s = PushStamps.noted(s, "k", 1_000L)
    assertEquals(2_000L, s["k"])
    s = PushStamps.noted(s, "k", 3_000L)
    assertEquals(3_000L, s["k"])
    // no stamp: nothing kept
    assertNull(PushStamps.noted(emptyMap(), "k", 0L)["k"])
  }

  @Test fun atMostKeptChatsTheOldestStampsDroppedFirst() {
    var s: Map<String, Long> = emptyMap()
    for (i in 1..PushStamps.KEPT) s = PushStamps.noted(s, "k$i", 1_000L + i)
    assertEquals(PushStamps.KEPT, s.size)
    s = PushStamps.noted(s, "new", 99_999L)
    assertEquals(PushStamps.KEPT, s.size)
    assertNull(s["k1"])
    assertEquals(99_999L, s["new"])
    assertEquals(1_002L, s["k2"])
  }

  @Test fun theStampsRoundTripAndJunkReadsAsNone() {
    val s = PushStamps.noted(PushStamps.noted(emptyMap(), "ann@x\u001falice@x", 5L), "ann@x\u001fteam@conf.x", 7L)
    assertEquals(s, PushStamps.parse(PushStamps.format(s)))
    assertTrue(PushStamps.parse(null).isEmpty())
    assertTrue(PushStamps.parse("").isEmpty())
    assertTrue(PushStamps.parse("[1,2]").isEmpty())
    assertTrue(PushStamps.parse("not json").isEmpty())
    // a stamp that is not a positive number is none
    assertEquals(mapOf("a" to 3L), PushStamps.parse("""{"a":3,"b":0,"c":-4,"d":"x"}"""))
  }

  @Test fun aPushsStampIsReadFromTheOpenedSummary() {
    // fromOpen words the body: in English here, whatever a test before installed
    NoticeWords.current = NoticeWords.English
    val open = { t: Any? -> PushNotices.fromOpen(org.json.JSONObject().put("acc", "ann@x").put("jid", "alice@x").put("kind", "read").apply { if (t != null) put("t", t) }) }
    assertEquals(1_764_979_200_123L, open(1_764_979_200_123L).t)
    assertEquals(0L, open(null).t)
    assertEquals(0L, open(-5L).t)
  }
}
