package im.another.messenger

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf

/*
 * The app swiped from Recents with a call up or "Stay connected" on (review
 * K5-1): the window's end ends the Tauri app and the process, unless the
 * Rust side is told of a configuration change. What the next window is then
 * given is the old one's id, by which wry and tao take it for the same.
 * That the process does live on, and the new window draws, no JVM test can
 * say: it was seen on the emulator (docs/android-calls.md).
 */
@RunWith(RobolectricTestRunner::class)
class KeptWindowTest {
  @Before fun setUp() = Robo.reset()

  private fun swipe(s: Shell) {
    s.activity.finish()
    s.controller.pause().stop().destroy()
  }

  @Test fun withStayConnectedTheWindowIsKeptForTheNextActivityAndThePageEnds() {
    ConnectedService.running = true
    val first = Shell()
    swipe(first)
    assertTrue("the Rust side must keep its window", first.activity.isChangingConfigurations)
    assertTrue("the page must not run on", shadowOf(first.page).wasDestroyCalled())
    assertNull(first.page.parent)
    assertNull(MainActivity.page)
    val second = Shell()
    assertEquals(first.activity.id, second.activity.id)
    assertFalse(second.activity.isChangingConfigurations)
    // And once more, from the second.
    swipe(second)
    assertEquals(first.activity.id, Shell().activity.id)
  }

  @Test fun withACallToo() {
    CallService.wanted = true
    val first = Shell()
    swipe(first)
    assertTrue(first.activity.isChangingConfigurations)
    CallService.wanted = false
    // The call ended meanwhile: the next window is still the kept one's.
    val second = Shell()
    assertEquals(first.activity.id, second.activity.id)
    // Nothing holds the process now: the end is the end.
    swipe(second)
    assertFalse(second.activity.isChangingConfigurations)
  }

  @Test fun withNothingToHoldTheProcessTheAppEndsWithItsWindow() {
    val first = Shell()
    swipe(first)
    assertFalse(first.activity.isChangingConfigurations)
    assertNotEquals(first.activity.id, Shell().activity.id)
  }
}
