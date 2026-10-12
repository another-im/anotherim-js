package im.another.messenger

import im.another.messenger.PushRegistration.Distributors
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PushRegistrationTest {
  private val ntfy = Distributors(listOf("io.heckel.ntfy"), "io.heckel.ntfy")

  @Test fun theDistributorsAreListedOnceUntilForgotten() {
    // Each listing is a binder call and a "Found distributor" line per distributor.
    var listings = 0
    val cache = PushRegistration.Cache { listings++; ntfy }
    repeat(100) { assertEquals(ntfy, cache.get()) }
    assertEquals(1, listings)
    cache.forget()
    cache.get()
    cache.get()
    assertEquals(2, listings)
  }

  @Test fun aKeyRegisteredInThisProcessWithItsEndpointKeptIsNotRegisteredAgain() {
    assertFalse(PushRegistration.needed("BVapid", "BVapid", "https://ntfy.sh/up1", ntfy))
  }

  @Test fun theFirstRegisterOfAProcessGoesToTheDistributor() {
    assertTrue(PushRegistration.needed(null, "BVapid", "https://ntfy.sh/up1", ntfy))
  }

  @Test fun anotherKeyNoEndpointOrAMissingDistributorRegisterAgain() {
    assertTrue(PushRegistration.needed("BOld", "BVapid", "https://ntfy.sh/up1", ntfy))
    assertTrue(PushRegistration.needed("BVapid", "BVapid", "", ntfy))
    assertTrue(PushRegistration.needed("BVapid", "BVapid", "https://ntfy.sh/up1", Distributors(listOf("io.heckel.ntfy"), null)))
    assertTrue(PushRegistration.needed("BVapid", "BVapid", "https://ntfy.sh/up1", Distributors(emptyList(), "io.heckel.ntfy")))
  }

  @Test fun aRendererThatKeepsDyingIsRecoveredFromThreeTimesAMinute() {
    var now = 0L
    val p = RendererGuard.Policy { now }
    assertTrue(p.recover())
    now += 1000
    assertTrue(p.recover())
    now += 1000
    assertTrue(p.recover())
    now += 1000
    assertFalse(p.recover())
    // A minute after the first deaths, a new one is recovered from again.
    now += RendererGuard.Policy.WINDOW_MS
    assertTrue(p.recover())
  }
}
