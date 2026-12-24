package im.another.messenger

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/*
 * The "Stay connected in the background" switch around ConnectedService:
 * what is kept, when the service is started or stopped, and what the page
 * reads back -- over a FakeContext, so the choice survives in its
 * preferences and the starts are counted.
 */
class ConnectedServiceTest {
  private val ctx = FakeContext()

  @Before @After fun notRunning() {
    ConnectedService.running = false
    PushMigration.forget()
  }

  @Test fun nothingIsWantedUntilTheUserSaysSo() {
    assertFalse(ConnectedService.wanted(ctx))
    assertEquals("{\"exempt\":false,\"service\":false,\"stay\":\"\",\"autostart\":\"\"}", ConnectedService.status(ctx))
  }

  @Test fun switchingOnKeepsTheChoiceAndStartsTheService() {
    ConnectedService.set(ctx, true)
    assertTrue(ConnectedService.wanted(ctx))
    assertEquals(true, ctx.prefs(Background.PREFS).values[Background.KEY_SERVICE])
    assertEquals(listOf("start"), ctx.services)
    // No PowerManager here: not exempt, as a device that cannot say would be.
    assertEquals("{\"exempt\":false,\"service\":true,\"stay\":\"\",\"autostart\":\"\"}", ConnectedService.status(ctx))
  }

  @Test fun switchingOffKeepsTheChoiceStopsTheServiceAndForgetsItRan() {
    ConnectedService.set(ctx, true)
    ConnectedService.running = true
    ctx.services.clear()
    ConnectedService.set(ctx, false)
    assertFalse(ConnectedService.wanted(ctx))
    assertEquals(listOf("stop"), ctx.services)
    assertFalse(ConnectedService.running)
  }

  /** Issue #278: stopped before its startForeground, a service started with startForegroundService crashes the app. */
  @Test fun switchedOffBeforeTheServiceCameUpItIsNotStoppedFromOutside() {
    ConnectedService.set(ctx, true)
    ConnectedService.set(ctx, false)
    assertEquals(listOf("start"), ctx.services)
  }

  @Test fun aServiceAlreadyUpIsNotStartedAgain() {
    ConnectedService.running = true
    ConnectedService.start(ctx)
    ConnectedService.set(ctx, true)
    assertTrue(ctx.services.isEmpty())
  }

  @Test fun theResumeStartsTheServiceOnlyWhenWantedAndDown() {
    ConnectedService.onResume(ctx)
    assertTrue("not wanted", ctx.services.isEmpty())

    ctx.prefs(Background.PREFS).edit().putBoolean(Background.KEY_SERVICE, true).apply()
    ConnectedService.running = true
    ConnectedService.onResume(ctx)
    assertTrue("wanted and up", ctx.services.isEmpty())

    // The system took it down while the app was away: the resume brings it back.
    ConnectedService.running = false
    ConnectedService.onResume(ctx)
    assertEquals(listOf("start"), ctx.services)
  }

  @Test fun theChoiceIsKeptInItsOwnFileNotPushOrMutes() {
    ConnectedService.set(ctx, true)
    // Beside the note that an apk before 0.11 was looked for (PushMigration).
    ctx.prefs["push_route"]?.values?.remove(PushMigration.KEY)
    assertEquals(setOf(Background.PREFS), ctx.prefs.filterValues { it.values.isNotEmpty() }.keys)
  }

  /** Stopped and started again quickly: the old session's end must not take the new one's hold (the native audit, B5-L3). */
  @Test fun anOldSessionsEndLeavesTheNewSessionHeld() {
    val first = ConnectedService.beginSession()
    assertTrue(ConnectedService.current(first))
    // The service stopped (onDestroy) and started again before the first session's thread ended.
    ConnectedService.running = true
    ConnectedService().onDestroy()
    assertFalse(ConnectedService.current(first))
    val second = ConnectedService.beginSession()
    assertFalse(ConnectedService.current(first))
    assertTrue(ConnectedService.current(second))
    // The first one's thread ends now: not the newest, nothing cleared.
    assertEquals(false to true, ConnectedService.endSession(first))
    assertTrue(ConnectedService.holding)
    assertTrue(ConnectedService.current(second))
    // The second ends on its own: it was the newest, not stopped, so the service stops itself.
    assertEquals(true to false, ConnectedService.endSession(second))
    assertFalse(ConnectedService.holding)
    // Stopped first, then ended: the newest, stopped.
    val third = ConnectedService.beginSession()
    ConnectedService.holding = false
    assertEquals(true to true, ConnectedService.endSession(third))
  }

  @Test fun destroyedIsNotRunning() {
    ConnectedService.running = true
    ConnectedService().onDestroy()
    assertFalse(ConnectedService.running)
  }
}
