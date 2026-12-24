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

  // -- which distributor (the owner's report 2026-12-06: Monocles beside ntfy) --

  private val monocles = "de.monocles.chat"
  private val conversations = "eu.siacs.conversations"
  private val sunup = "org.unifiedpush.distributor.sunup"
  private val ntfyPkg = "io.heckel.ntfy"
  private fun pick(d: Distributors, play: Boolean = false, google: Boolean? = null) = PushRegistration.pick(d, play, google)

  @Test fun chatAppsCarryingADistributorAreKnownAsSuch() {
    for (p in listOf(conversations, "eu.siacs.conversations.legacy", monocles, "de.monocles.mod", "com.cheogram.android", "de.pixart.messenger", "im.quicksy.client")) {
      assertTrue(p, PushRegistration.embedded(p))
    }
    for (p in listOf(ntfyPkg, sunup, "org.unifiedpush.distributor.nextpush", "eu.siacs.conversationsx", "de.monoclesx")) {
      assertFalse(p, PushRegistration.embedded(p))
    }
  }

  private val google = PushRegistration.Pick.Google
  private val ask = PushRegistration.Pick.Ask
  private val none = PushRegistration.Pick.None
  private fun use(pkg: String) = PushRegistration.Pick.Use(pkg)

  @Test fun aChatAppsDistributorIsNeitherPickedNorAskedAbout() {
    // Monocles listed first, as the package manager had it, or saved by an older build: ntfy all the same.
    assertEquals(use(ntfyPkg), pick(Distributors(listOf(monocles, ntfyPkg), null)))
    assertEquals(use(ntfyPkg), pick(Distributors(listOf(monocles, ntfyPkg), monocles)))
    // Alone it is no way at all, picked by the reader once or not.
    assertEquals(none, pick(Distributors(listOf(monocles, conversations), monocles)))
    assertEquals(none, pick(Distributors(listOf(monocles), monocles, chosen = monocles)))
    assertEquals(google, pick(Distributors(listOf(monocles), monocles, chosen = monocles), play = true))
  }

  @Test fun googlePushByItselfWherePlayServicesAreThereAndNothingWasInUse() {
    assertEquals(google, pick(Distributors(emptyList(), null), play = true))
    assertEquals(google, pick(Distributors(listOf(ntfyPkg), null), play = true))
    assertEquals(google, pick(Distributors(listOf(ntfyPkg, sunup), null), play = true))
    assertEquals(none, pick(Distributors(emptyList(), null), play = false, google = true))
  }

  @Test fun googlePushTurnedDownIsNeverTakenByItself() {
    assertEquals(none, pick(Distributors(emptyList(), null), play = true, google = false))
    assertEquals(use(ntfyPkg), pick(Distributors(listOf(ntfyPkg), null), play = true, google = false))
    assertEquals(ask, pick(Distributors(listOf(ntfyPkg, sunup), null), play = true, google = false))
  }

  @Test fun theReadersPickWinsWhileInstalledAndIsForgottenOnceGone() {
    for (play in listOf(false, true)) {
      assertEquals(use(sunup), pick(Distributors(listOf(ntfyPkg, sunup), ntfyPkg, chosen = sunup), play))
    }
    assertEquals(null, PushRegistration.chosenStill(sunup, listOf(ntfyPkg)))
    assertEquals(sunup, PushRegistration.chosenStill(sunup, listOf(ntfyPkg, sunup)))
    // Google push picked beats one saved before.
    assertEquals(google, pick(Distributors(listOf(ntfyPkg), ntfyPkg), play = true, google = true))
    // The one in use before goes on, never moved to Google unasked.
    assertEquals(use(ntfyPkg), pick(Distributors(listOf(ntfyPkg, sunup), ntfyPkg), play = true))
  }

  @Test fun severalAndNoneInUseTheReaderIsAsked() {
    assertEquals(ask, pick(Distributors(listOf(sunup, ntfyPkg, monocles), null)))
    assertEquals(use(ntfyPkg), pick(Distributors(listOf(ntfyPkg), null)))
    assertEquals(none, pick(Distributors(emptyList(), null)))
  }

  @Test fun aNewDistributorDoesNotTakeOverFromOneThatWasInUse() {
    val evil = "com.example.newpush"
    assertEquals(use(ntfyPkg), pick(Distributors(listOf(ntfyPkg, evil), ntfyPkg)))
    // ntfy uninstalled, the newcomer the only one left: asked, not taken; Google push instead where it is there.
    assertEquals(ask, pick(Distributors(listOf(evil), ntfyPkg)))
    assertEquals(google, pick(Distributors(listOf(evil), ntfyPkg), play = true))
    assertEquals(use(evil), pick(Distributors(listOf(evil), null)))
  }

  @Test fun anotherDistributorToUseRegistersAgain() {
    val d = Distributors(listOf(ntfyPkg, sunup), ntfyPkg)
    assertFalse(PushRegistration.needed("BVapid", "BVapid", "https://ntfy.sh/up1", d, ntfyPkg))
    assertTrue(PushRegistration.needed("BVapid", "BVapid", "https://ntfy.sh/up1", d, sunup))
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

  // Forge #267: a distributor whose endpoint died at its server is asked again once a day, in a process that lives that long.
  @Test fun aRegisterGoesToTheDistributorAgainOnceADay() {
    val ntfy = Distributors(listOf("io.heckel.ntfy"), "io.heckel.ntfy")
    val at = 5_000_000L
    assertFalse(PushRegistration.needed("BVapid", "BVapid", "https://ntfy.sh/up1", ntfy, registeredAt = at, now = at + PushRegistration.RENEW_MS - 1))
    assertTrue(PushRegistration.needed("BVapid", "BVapid", "https://ntfy.sh/up1", ntfy, registeredAt = at, now = at + PushRegistration.RENEW_MS))
  }
}
