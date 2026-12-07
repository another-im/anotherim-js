package im.another.messenger

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/*
 * A replayed push (the native audit 2026-12-07, B5-M2): a call's push rings
 * only while its ring could still be on and once per sid, kept across
 * processes; a message's push a day old is not shown.
 */
class CallPushesTest {
  private val now = 1_800_000_000_000L
  private val ring = CallCoordinator.RING_MAX_MS

  @Test fun aCallsPushRingsOnlyWhileItsRingCouldBeOn() {
    assertTrue(CallPushes.fresh(now, now, ring))
    assertTrue(CallPushes.fresh(now - ring - CallPushes.SKEW_MS, now, ring))
    assertFalse(CallPushes.fresh(now - ring - CallPushes.SKEW_MS - 1, now, ring))
    assertFalse("hours old", CallPushes.fresh(now - 3_600_000, now, ring))
    // A server clock somewhat ahead is allowed, far ahead not.
    assertTrue(CallPushes.fresh(now + CallPushes.SKEW_MS, now, ring))
    assertFalse(CallPushes.fresh(now + CallPushes.SKEW_MS + 1, now, ring))
    // No time (an older server, the public path): rung, its sid kept from ringing twice.
    assertTrue(CallPushes.fresh(0, now, ring))
    // The backend's longer offer timeout counts.
    assertTrue(CallPushes.fresh(now - 300_000, now, 600_000))
  }

  @Test fun aMessagesPushIsStaleAfterADayAndNeverWithoutATime() {
    assertFalse(CallPushes.stale(0, now))
    assertFalse(CallPushes.stale(now - CallPushes.MESSAGE_MAX_MS, now))
    assertTrue(CallPushes.stale(now - CallPushes.MESSAGE_MAX_MS - 1, now))
  }

  @Test fun eachSidRingsOnceAndIsForgottenLater() {
    val ctx = FakeContext()
    assertTrue(CallPushes.first(ctx, "s1", now))
    assertFalse(CallPushes.first(ctx, "s1", now + 1000))
    assertTrue(CallPushes.first(ctx, "s2", now + 1000))
    // Kept for KEPT_MS, then forgotten.
    assertFalse(CallPushes.first(ctx, "s1", now + CallPushes.KEPT_MS))
    assertTrue(CallPushes.first(ctx, "s1", now + CallPushes.KEPT_MS + 1))
    // No sid (an older server): always a first.
    assertTrue(CallPushes.first(ctx, "", now))
    assertTrue(CallPushes.first(ctx, "", now))
  }

  @Test fun atMostTheNewestSidsAreKept() {
    val seen = (0 until CallPushes.KEPT + 10).associate { "s$it" to now + it }
    val kept = CallPushes.trimmed(seen, now + CallPushes.KEPT + 10)
    assertEquals(CallPushes.KEPT, kept.size)
    assertFalse(kept.containsKey("s0"))
    assertTrue(kept.containsKey("s${CallPushes.KEPT + 9}"))
  }
}
