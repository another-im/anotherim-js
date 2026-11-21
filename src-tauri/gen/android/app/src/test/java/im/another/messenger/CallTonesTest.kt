package im.another.messenger

import org.junit.Assert.assertEquals
import org.junit.Test

/*
 * The caller's call progress tones on Android (CallCoordinator's CallTones,
 * 2026-11-21: "no ringback beeps when I'm calling"): the ringback while a
 * call of ours goes out and has not been taken, stopped when it connects,
 * ends or is hung up here; the busy tone once when the peer declines it.
 */
class CallTonesTest {
  private class Tones : CallTones {
    val log = ArrayList<String>()
    override fun ringback(on: Boolean) {
      log.add(if (on) "ringback" else "silence")
    }
    override fun busy() {
      log.add("busy")
    }
    fun take(): List<String> = log.toList().also { log.clear() }
  }

  private val quietUi = object : CallUi {
    override fun showIncoming(call: CallCoordinator.Ringing) {}
    override fun hideIncoming(key: String) {}
    override fun showOngoing(call: CallCoordinator.Ongoing) {}
    override fun hideOngoing() {}
    override fun showMissed(acc: String, peer: String) {}
    override fun openCall(sid: String) {}
  }

  private val quietBackend = object : CallBackend {
    override fun accept(acc: String, sid: String) {}
    override fun reject(acc: String, sid: String) {}
    override fun hangup(acc: String, sid: String) {}
    override fun poke() {}
  }

  private fun coordinator(tones: Tones) =
    CallCoordinator(quietUi, quietBackend, { _, _ -> {} }, tones = tones)

  private val acc = "ann@another.im"
  private val peer = "pavel@example.test"

  @Test
  fun `the ringback plays while our call goes out and stops when it connects`() {
    val tones = Tones()
    val c = coordinator(tones)
    c.backendEvent("Outgoing", acc, "s1", peer, false)
    assertEquals(listOf("ringback"), tones.take())
    c.backendEvent("Active", acc, "s1", peer, false)
    assertEquals(listOf("silence"), tones.take())
    c.backendEvent("Ended", acc, "s1", peer, false, "ended")
    assertEquals(emptyList<String>(), tones.take())
  }

  @Test
  fun `the busy tone sounds once when the peer declines, not when it rings out or we hang up`() {
    val tones = Tones()
    val c = coordinator(tones)
    c.backendEvent("Outgoing", acc, "s1", peer, false)
    c.backendEvent("Ended", acc, "s1", peer, false, "declined")
    assertEquals(listOf("ringback", "silence", "busy"), tones.take())

    c.backendEvent("Outgoing", acc, "s2", peer, false)
    c.backendEvent("Ended", acc, "s2", peer, false, "unanswered")
    assertEquals(listOf("ringback", "silence"), tones.take())

    c.backendEvent("Outgoing", acc, "s3", peer, false)
    c.hangup("s3")
    assertEquals(listOf("ringback", "silence"), tones.take())

    c.backendEvent("Outgoing", acc, "s4", peer, false)
    c.backendEvent("Failed", acc, "s4", peer, false)
    assertEquals(listOf("ringback", "silence"), tones.take())
  }

  @Test
  fun `an incoming call plays no caller tone, and a decline of it no busy tone`() {
    val tones = Tones()
    val c = coordinator(tones)
    c.backendEvent("Incoming", acc, "i1", peer, false)
    c.backendEvent("Ended", acc, "i1", peer, false, "declined")
    assertEquals(emptyList<String>(), tones.take())
  }

  @Test
  fun `a decline while another call of ours still rings out keeps the ringback and plays no busy tone`() {
    val tones = Tones()
    val c = coordinator(tones)
    c.backendEvent("Outgoing", acc, "s1", peer, false)
    c.backendEvent("Outgoing", acc, "s2", "mira@example.net", false)
    c.backendEvent("Ended", acc, "s1", peer, false, "declined")
    assertEquals(listOf("ringback"), tones.take())
  }
}
