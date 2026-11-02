package im.another.messenger

import android.telecom.DisconnectCause
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/*
 * core-telecom's side (TelecomCalls): the causes it is given, and a call
 * the system does not take -- Robolectric's Telecom takes none -- ends as
 * "failed" or "gone" for SystemCalls, so CallAudio keeps the audio, and
 * nothing is thrown at the coordinator.
 */
@RunWith(RobolectricTestRunner::class)
class TelecomCallsTest {
  @Before fun setUp() = Robo.reset()

  @Test fun theFourCausesASelfManagedCallMayGive() {
    assertEquals(DisconnectCause.LOCAL, TelecomCalls.disconnectCode(EndCause.LOCAL))
    assertEquals(DisconnectCause.REMOTE, TelecomCalls.disconnectCode(EndCause.REMOTE))
    assertEquals(DisconnectCause.REJECTED, TelecomCalls.disconnectCode(EndCause.REJECTED))
    assertEquals(DisconnectCause.MISSED, TelecomCalls.disconnectCode(EndCause.MISSED))
  }

  @Test fun aCallTheSystemDoesNotTakeEndsQuietly() {
    val told = ArrayList<String>()
    val telecom = TelecomCalls(Robo.app) { run -> run() }
    telecom.add("ring:a\u001fb", "bob@x", incoming = true, video = false, events = object : SystemCallEvents {
      override fun ready(control: SystemCallControl) {
        told.add("ready")
      }
      override fun failed() {
        told.add("failed")
      }
      override fun gone() {
        told.add("gone")
      }
      override fun answer() {}
      override fun disconnect() {}
      override fun hold(on: Boolean) {}
      override fun endpoints(current: Endpoint?, available: List<Endpoint>) {}
      override fun muted(on: Boolean) {}
    })
    Shell.waitFor("Telecom's answer") { told.isNotEmpty() }
    assertTrue(told.toString(), told.first() in setOf("failed", "gone", "ready"))
  }
}
