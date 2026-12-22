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
  private fun pick(d: Distributors, play: Boolean = false, google: Boolean = false) = PushRegistration.pick(d, play, google)

  @Test fun chatAppsCarryingADistributorAreKnownAsSuch() {
    for (p in listOf(conversations, "eu.siacs.conversations.legacy", monocles, "de.monocles.mod", "com.cheogram.android", "de.pixart.messenger", "im.quicksy.client")) {
      assertTrue(p, PushRegistration.embedded(p))
    }
    for (p in listOf(ntfyPkg, sunup, "org.unifiedpush.distributor.nextpush", "eu.siacs.conversationsx", "de.monoclesx")) {
      assertFalse(p, PushRegistration.embedded(p))
    }
  }

  @Test fun notByInstallOrderTheDedicatedOneBesideAChatApp() {
    // Monocles listed first, as the package manager had it: ntfy all the same.
    assertEquals(PushRegistration.Pick.Use(ntfyPkg), pick(Distributors(listOf(monocles, ntfyPkg), null)))
    // Saved by an older build's install-order pick: Monocles is not kept.
    assertEquals(PushRegistration.Pick.Use(ntfyPkg), pick(Distributors(listOf(monocles, ntfyPkg), monocles)))
    // ... nor taken as the system's default.
    assertEquals(PushRegistration.Pick.Use(ntfyPkg), pick(Distributors(listOf(monocles, ntfyPkg), monocles, systemDefault = monocles)))
  }

  @Test fun aChatAppsDistributorIsNeverPickedForTheReaderOnlyOffered() {
    assertEquals(PushRegistration.Pick.Ask(null), pick(Distributors(listOf(monocles), null)))
    assertEquals(PushRegistration.Pick.Ask(null), pick(Distributors(listOf(monocles, conversations), monocles, systemDefault = monocles)))
    // Picked by the reader: used.
    assertEquals(PushRegistration.Pick.Use(monocles), pick(Distributors(listOf(monocles, ntfyPkg), ntfyPkg, chosen = monocles)))
  }

  @Test fun severalDedicatedOnesTheSystemsDefaultElseTheReaderIsAsked() {
    val both = listOf(sunup, ntfyPkg, monocles)
    val labels = mapOf(sunup to "Sunup", ntfyPkg to "ntfy", monocles to "monocles chat")
    assertEquals(PushRegistration.Pick.Use(sunup), pick(Distributors(both, null, systemDefault = sunup, labels = labels)))
    // No default: asked, the first dedicated one by name suggested, never the chat app.
    assertEquals(PushRegistration.Pick.Ask(ntfyPkg), pick(Distributors(both, null, labels = labels)))
    // The saved one, dedicated and still there, goes on as it was.
    assertEquals(PushRegistration.Pick.Use(sunup), pick(Distributors(both, sunup, labels = labels)))
  }

  @Test fun theReadersPickWinsWhileInstalledAndIsForgottenOnceGone() {
    val d = Distributors(listOf(ntfyPkg, sunup), ntfyPkg, chosen = sunup, systemDefault = ntfyPkg)
    assertEquals(PushRegistration.Pick.Use(sunup), pick(d))
    // Sunup uninstalled: the pick is gone, the saved ntfy goes on.
    assertEquals(null, PushRegistration.chosenStill(sunup, listOf(ntfyPkg)))
    assertEquals(sunup, PushRegistration.chosenStill(sunup, listOf(ntfyPkg, sunup)))
    // The saved Sunup gone with it: asked, ntfy suggested, never moved to it unasked.
    assertEquals(PushRegistration.Pick.Ask(ntfyPkg), pick(Distributors(listOf(ntfyPkg, monocles), sunup, chosen = null)))
    // The only one left a chat app's: asked again, not taken.
    assertEquals(PushRegistration.Pick.Ask(null), pick(Distributors(listOf(monocles), sunup, chosen = null)))
  }

  @Test fun googlesPushPickedBeatsAskingButNotADistributorSettledOn() {
    val two = listOf(ntfyPkg, sunup)
    assertEquals(PushRegistration.Pick.Google, pick(Distributors(two, null), play = true, google = true))
    assertEquals(PushRegistration.Pick.Google, pick(Distributors(listOf(monocles), null), play = true, google = true))
    // A distributor installed after Google's push was picked does not take over (B5-L1).
    assertEquals(PushRegistration.Pick.Google, pick(Distributors(listOf(ntfyPkg), null), play = true, google = true))
    assertEquals(PushRegistration.Pick.Google, pick(Distributors(listOf(ntfyPkg), null, systemDefault = ntfyPkg), play = true, google = true))
    // Saved, it was the reader's way before Google's: it goes on.
    assertEquals(PushRegistration.Pick.Use(ntfyPkg), pick(Distributors(listOf(ntfyPkg), ntfyPkg), play = true, google = true))
    assertEquals(PushRegistration.Pick.Use(sunup), pick(Distributors(two, null, chosen = sunup), play = true, google = true))
    assertEquals(PushRegistration.Pick.None, pick(Distributors(emptyList(), null), play = true, google = false))
    // Without Play services (the free build) Google's pick counts for nothing.
    assertEquals(PushRegistration.Pick.Ask(ntfyPkg), pick(Distributors(two, null), play = false, google = true))
  }

  @Test fun aNewDistributorDoesNotTakeOverFromOneThatWasInUse() {
    val evil = "com.example.newpush"
    // ntfy in use and still there: a newcomer, even the system's default now, changes nothing.
    assertEquals(PushRegistration.Pick.Use(ntfyPkg), pick(Distributors(listOf(ntfyPkg, evil), ntfyPkg, systemDefault = evil)))
    // ntfy uninstalled, the newcomer the only one left: asked, not taken.
    assertEquals(PushRegistration.Pick.Ask(evil), pick(Distributors(listOf(evil), ntfyPkg)))
    assertEquals(PushRegistration.Pick.Ask(evil), pick(Distributors(listOf(evil), ntfyPkg, systemDefault = evil)))
    // Nothing was in use (a first start): the only one is taken, as before.
    assertEquals(PushRegistration.Pick.Use(evil), pick(Distributors(listOf(evil), null)))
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

  // H9: the gms build's UnifiedPush app gone or its registration dropped, Play services there:
  // Google's push takes over by itself rather than leave the phone with none.
  @Test fun withThePushAppGoneTheGmsBuildFallsBackToGoogle() {
    assertTrue(PushRegistration.fallsToGoogle(PushRegistration.Pick.None, playServices = true, off = false))
    assertTrue(PushRegistration.fallsToGoogle(PushRegistration.Pick.Ask(null), playServices = true, off = false))
    assertFalse("another app took over", PushRegistration.fallsToGoogle(PushRegistration.Pick.Use("org.unifiedpush.distributor.sunup"), playServices = true, off = false))
    assertFalse("the free build, or no Play services", PushRegistration.fallsToGoogle(PushRegistration.Pick.None, playServices = false, off = false))
    assertFalse("push turned off", PushRegistration.fallsToGoogle(PushRegistration.Pick.None, playServices = true, off = true))
    assertFalse("Google's already", PushRegistration.fallsToGoogle(PushRegistration.Pick.Google, playServices = true, off = false))
  }
}
