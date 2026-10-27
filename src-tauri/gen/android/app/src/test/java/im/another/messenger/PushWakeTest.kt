package im.another.messenger

import androidx.work.ListenableWorker
import androidx.work.testing.TestListenableWorkerBuilder
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/*
 * A push for the app's own backend, out of sight (PushWakeWorker; the user,
 * 2026-10-27: "Or when push received"): the backend is told to look at its
 * session (`conn network_changed`) and the process held awake meanwhile.
 */
@RunWith(RobolectricTestRunner::class)
class PushWakeTest {
  private val app get() = Robo.app

  @Before fun setUp() {
    Robo.reset()
    PushWake.holdMs = 10
  }

  private fun run(): ListenableWorker.Result =
    (TestListenableWorkerBuilder.from(app, PushWakeWorker::class.java).build() as PushWakeWorker).doWork()

  @Test fun onlyTheAppsBackendOutOfSightIsWoken() {
    assertTrue(PushWake.wanted(inFront = false, appUp = true))
    assertFalse(PushWake.wanted(inFront = true, appUp = true))
    assertFalse(PushWake.wanted(inFront = false, appUp = false))
  }

  @Test fun theWakeAsksTheSessionToLookAndHolds() {
    NativeFake.appUp = true
    assertEquals(ListenableWorker.Result.success(), run())
    assertEquals(listOf("conn network_changed {}"), NativeFake.requests.toList())
  }

  @Test fun nothingWhenTheBackendIsGoneOrThePageInFront() {
    assertEquals(ListenableWorker.Result.success(), run())
    NativeFake.appUp = true
    MainActivity.inFront = true
    run()
    assertTrue(NativeFake.requests.isEmpty())
  }
}
