package im.another.messenger

import android.app.Service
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
  }

  @Test fun nothingIsWantedUntilTheUserSaysSo() {
    assertFalse(ConnectedService.wanted(ctx))
    assertEquals("{\"exempt\":false,\"service\":false}", ConnectedService.status(ctx))
  }

  @Test fun switchingOnKeepsTheChoiceAndStartsTheService() {
    ConnectedService.set(ctx, true)
    assertTrue(ConnectedService.wanted(ctx))
    assertEquals(true, ctx.prefs(Background.PREFS).values[Background.KEY_SERVICE])
    assertEquals(listOf("start"), ctx.services)
    // No PowerManager here: not exempt, as a device that cannot say would be.
    assertEquals("{\"exempt\":false,\"service\":true}", ConnectedService.status(ctx))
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
    assertEquals(setOf(Background.PREFS), ctx.prefs.keys)
  }

  @Test fun aStickyRestartWithNoIntentStopsAndIsNotRunning() {
    // START_STICKY after the process died: no activity, no backend, so no
    // connection to announce (ConnectedService.onStartCommand).
    val s = ConnectedService()
    assertEquals(Service.START_NOT_STICKY, s.onStartCommand(null, 0, 1))
    assertFalse(ConnectedService.running)
  }

  @Test fun destroyedIsNotRunning() {
    ConnectedService.running = true
    ConnectedService().onDestroy()
    assertFalse(ConnectedService.running)
  }
}
