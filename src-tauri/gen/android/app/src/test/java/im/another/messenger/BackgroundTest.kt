package im.another.messenger

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BackgroundTest {
  @Test fun statusIsTheFlagsAndTheAnswerAsJsonThePageReads() {
    assertEquals("{\"exempt\":true,\"service\":false,\"stay\":\"\"}", Background.statusJson(exempt = true, service = false))
    assertEquals("{\"exempt\":false,\"service\":true,\"stay\":\"yes\"}", Background.statusJson(exempt = false, service = true, stay = "yes"))
    assertEquals("{\"exempt\":false,\"service\":false,\"stay\":\"no\"}", Background.statusJson(exempt = false, service = false, stay = "no"))
    // Anything else kept is no answer.
    assertEquals("{\"exempt\":false,\"service\":false,\"stay\":\"\"}", Background.statusJson(exempt = false, service = false, stay = "maybe"))
    assertEquals("", Background.stayWord(null))
  }

  // -- the build without Google: staying connected is the way with no push app --------

  @Test fun thePushAppGoneBringsTheServiceBackOnlyWhereTheReaderSaidYes() {
    assertTrue(Background.fallsBack(free = true, stay = "yes", wanted = false, pushLeft = false))
    // Said no, or never asked: the page says so or asks, nothing starts here.
    assertFalse(Background.fallsBack(free = true, stay = "no", wanted = false, pushLeft = false))
    assertFalse(Background.fallsBack(free = true, stay = null, wanted = false, pushLeft = false))
    // On already, or another push app took over.
    assertFalse(Background.fallsBack(free = true, stay = "yes", wanted = true, pushLeft = false))
    assertFalse(Background.fallsBack(free = true, stay = "yes", wanted = false, pushLeft = true))
    // The gms build is as before.
    assertFalse(Background.fallsBack(free = false, stay = "yes", wanted = false, pushLeft = false))
    // Push turned off by the reader (Settings' Push switch): staying connected is left as the reader set it.
    assertFalse(Background.fallsBack(free = true, stay = "yes", wanted = false, pushLeft = false, pushOff = true))
  }

  @Test fun theServiceTypeIsSpecialUse() {
    // ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE, as the platform defines it.
    assertEquals(1 shl 30, Background.SERVICE_TYPE_SPECIAL_USE)
    assertEquals(0x40000000, Background.SERVICE_TYPE_SPECIAL_USE)
    // The notice's id is nowhere near a chat key's hashCode by accident, and is not 0 (which Android refuses).
    assertTrue(Background.NOTICE_ID != 0)
  }

  // -- android-5: back after a reboot, an update, a kill ------------------------------

  @Test fun aRebootOrAnUpdateStartsTheServiceOnlyWhenWanted() {
    assertTrue(Background.startsOn("android.intent.action.BOOT_COMPLETED", wanted = true))
    assertTrue(Background.startsOn("android.intent.action.MY_PACKAGE_REPLACED", wanted = true))
    assertFalse(Background.startsOn("android.intent.action.BOOT_COMPLETED", wanted = false))
    assertFalse(Background.startsOn("android.intent.action.MY_PACKAGE_REPLACED", wanted = false))
    // Anything else, or nothing, starts nothing.
    assertFalse(Background.startsOn("android.intent.action.LOCKED_BOOT_COMPLETED", wanted = true))
    assertFalse(Background.startsOn("android.intent.action.PACKAGE_REPLACED", wanted = true))
    assertFalse(Background.startsOn(null, wanted = true))
  }

  @Test fun theSystemsRestartGoesOnWhileWantedTheAppsOwnStartAlways() {
    assertTrue(Background.goesOn(restart = true, wanted = true))
    assertFalse(Background.goesOn(restart = true, wanted = false))
    assertTrue(Background.goesOn(restart = false, wanted = true))
    assertTrue(Background.goesOn(restart = false, wanted = false))
  }

  @Test fun theServiceConnectsHeadlessOnlyWithNoOtherBackend() {
    assertTrue(Background.headless(pageUp = false, appUp = false, sessionUp = false))
    assertFalse(Background.headless(pageUp = true, appUp = false, sessionUp = false))
    assertFalse(Background.headless(pageUp = false, appUp = true, sessionUp = false))
    assertFalse(Background.headless(pageUp = false, appUp = false, sessionUp = true))
  }

  @Test fun theHeldSessionEndsOnlyWhenBrokenOrWithNoAccountNeverOnTheBudget() {
    val run = PushConnect.Run(0)
    assertNull("accounts not listed yet", Background.held(run))
    run.expect(listOf("ann@x"))
    // Far past a push run's budget, with nothing settled: still held.
    assertNull(Background.held(run))
    assertEquals("budget", run.over(PushConnect.RINGING_MAX_MS + 1, ringing = false))
    run.broke("the store is locked (locked)")
    assertEquals("the store is locked (locked)", Background.held(run))

    val none = PushConnect.Run(0)
    none.expect(emptyList())
    assertEquals("no enabled account", Background.held(none))
  }

  // -- android-6: the keepalive alarm ---------------------------------------------------

  @Test fun theKeepaliveIsInexactAndNoMoreOftenThanAQuarterHour() {
    assertEquals(15 * 60_000L, Background.KEEPALIVE_MS)
    assertEquals(1_000L + 15 * 60_000L, Background.nextKeepalive(1_000L))
    // The poke's wake lock: seconds, not minutes.
    assertTrue(Background.KEEPALIVE_WAKE_MS in 1_000L..30_000L)
    assertTrue(Background.KEEPALIVE_REQUEST != Background.NOTICE_ID)
  }

  @Test fun aPokeGoesOnlyWithTheServiceUpAndNotKnownOffline() {
    assertTrue(Background.pokes(serviceUp = true, watching = true, online = true))
    assertTrue("no callback: no knowing, so it pokes", Background.pokes(serviceUp = true, watching = false, online = false))
    assertFalse(Background.pokes(serviceUp = true, watching = true, online = false))
    assertFalse(Background.pokes(serviceUp = false, watching = true, online = true))
    assertFalse(Background.pokes(serviceUp = false, watching = false, online = false))
  }
}
