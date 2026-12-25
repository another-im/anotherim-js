package im.another.messenger

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/*
 * W255's native follow-ups (CallCoordinator): a call is its account's and
 * its sid's, never its sid's alone -- two accounts of this device may share
 * one, the one calling the other -- and Answer on the native surface while
 * another call is up keeps the app's one-call rule (state/one-call.ts): the
 * other call is ended first, never two live calls, never a notification
 * left for a call that is gone.
 */
class CallAccountsTest {
  private class Ui : CallUi {
    val log = ArrayList<String>()
    var ongoing: CallCoordinator.Ongoing? = null
    override fun showIncoming(call: CallCoordinator.Ringing) {
      log.add("incoming ${call.key} sid=${call.sid}")
    }
    override fun hideIncoming(key: String) {
      log.add("hide-incoming $key")
    }
    override fun showOngoing(call: CallCoordinator.Ongoing) {
      log.add("ongoing ${call.acc} ${call.sid}")
      ongoing = call
    }
    override fun hideOngoing() {
      log.add("hide-ongoing")
      ongoing = null
    }
    override fun showMissed(acc: String, peer: String, sid: String) {
      log.add("missed $acc $peer")
    }
    override fun openCall(sid: String) {
      log.add("open-sid $sid")
    }
    override fun openCall(acc: String, sid: String, answered: Boolean) {
      log.add("open $acc $sid answered=$answered")
    }
    fun take(): List<String> = log.toList().also { log.clear() }
  }

  private class Backend : CallBackend {
    val log = ArrayList<String>()
    override fun accept(acc: String, sid: String) {
      log.add("accept $acc $sid")
    }
    override fun reject(acc: String, sid: String) {
      log.add("reject $acc $sid")
    }
    override fun hangup(acc: String, sid: String) {
      log.add("hangup $acc $sid")
    }
    override fun poke() {}
    override fun hold(acc: String, sid: String, on: Boolean) {
      log.add("hold $acc $sid $on")
    }
    fun take(): List<String> = log.toList().also { log.clear() }
  }

  private class System : CallSystem {
    val log = ArrayList<String>()
    override fun added(key: String, acc: String, peer: String, video: Boolean, incoming: Boolean) {
      log.add("added $key")
    }
    override fun answered(key: String, video: Boolean) {
      log.add("answered $key")
    }
    override fun active(key: String) {
      log.add("active $key")
    }
    override fun ended(key: String, cause: EndCause) {
      log.add("ended $key $cause")
    }
    fun take(): List<String> = log.toList().also { log.clear() }
  }

  private val ui = Ui()
  private val backend = Backend()
  private val system = System()
  private var now = 1_000_000L
  private val c = CallCoordinator(ui, backend, { _, _ -> {} }, system) { now }

  private val ANN = "ann@example.org"
  private val BOB = "bob@example.org"
  private val MIRA = "mira@example.org"

  // -- account + sid ----------------------------------------------------------

  @Test fun twoAccountsSharingASidAreTwoCalls() {
    // Ann calls Bob, both accounts on this device: one sid, both legs.
    c.backendEvent("Outgoing", ANN, "s1", BOB, video = false)
    c.backendEvent("Incoming", BOB, "s1", ANN, video = false)
    val bobRings = CallCoordinator.ringKey(BOB, ANN)
    assertNotNull(c.ringing(bobRings))
    // Ann's leg ends: Bob's ringing is untouched.
    c.backendEvent("Ended", ANN, "s1", "", video = false, outcome = "ended")
    assertNotNull(c.ringing(bobRings))
    assertTrue(c.hasCalls())
    // And a hang-up names the account: Bob's leg is not Ann's.
    c.backendEvent("Outgoing", ANN, "s2", BOB, video = false)
    c.backendEvent("Incoming", BOB, "s2", ANN, video = false)
    backend.take()
    c.hangup(ANN, "s2")
    assertEquals(listOf("hangup $ANN s2"), backend.take())
    assertNotNull(c.ringing(CallCoordinator.ringKey(BOB, ANN)))
  }

  @Test fun theEndOfOneAccountsCallDoesNotMarkTheOthersOver() {
    // Ann's s1 is over; a push for Bob's s1 still rings.
    c.backendEvent("Outgoing", ANN, "s1", MIRA, video = false)
    c.backendEvent("Ended", ANN, "s1", "", video = false, outcome = "ended")
    assertTrue(c.pushRinging(BOB, MIRA, "s1"))
    // An Active for Ann's s1 under Bob's account changes nothing of Ann's.
    c.backendEvent("Incoming", BOB, "s1", MIRA, video = false)
    assertNotNull(c.ringing(CallCoordinator.ringKey(BOB, MIRA)))
  }

  @Test fun thePagesAnswerNamesItsAccount() {
    c.backendEvent("Incoming", ANN, "s1", MIRA, video = false)
    c.backendEvent("Incoming", BOB, "s1", MIRA, video = false)
    ui.take()
    c.pageAccepted(BOB, "s1")
    assertEquals(listOf("hide-incoming ${CallCoordinator.ringKey(BOB, MIRA)}", "ongoing $BOB s1"), ui.take())
    assertNotNull(c.ringing(CallCoordinator.ringKey(ANN, MIRA)))
  }

  @Test fun theOngoingNotificationsHangUpNamesItsAccount() {
    // Mira calls both of our accounts under one sid; Bob's is answered, Ann's still rings.
    c.backendEvent("Incoming", ANN, "s1", MIRA, video = false)
    c.backendEvent("Incoming", BOB, "s1", MIRA, video = false)
    c.answer(CallCoordinator.ringKey(BOB, MIRA))
    backend.take()
    // The notification's Hang up for Bob's ends Bob's, and Ann's rings on.
    c.hangup(BOB, "s1")
    assertEquals(listOf("hangup $BOB s1"), backend.take())
    assertNull(ui.ongoing)
    assertNotNull(c.ringing(CallCoordinator.ringKey(ANN, MIRA)))
  }

  // -- Answer during another call ---------------------------------------------

  @Test fun answerWhileACallIsUpEndsThatCallFirst() {
    c.backendEvent("Incoming", ANN, "s1", MIRA, video = false)
    c.answer(CallCoordinator.ringKey(ANN, MIRA))
    c.backendEvent("Active", ANN, "s1", "", video = false)
    // A second call, on the other account, rings; Answer on its notification.
    c.backendEvent("Incoming", BOB, "s2", MIRA, video = true)
    backend.take()
    ui.take()
    system.take()
    c.answer(CallCoordinator.ringKey(BOB, MIRA))
    // The call that was up is hung up before the new one is accepted.
    assertEquals(listOf("hangup $ANN s1", "accept $BOB s2"), backend.take())
    assertEquals(listOf("ended ${CallCoordinator.ringKey(ANN, MIRA)} LOCAL", "answered ${CallCoordinator.ringKey(BOB, MIRA)}"), system.take())
    // One ongoing notification, the new call's; the page is told it was answered here.
    assertEquals(BOB, ui.ongoing?.acc)
    assertEquals("s2", ui.ongoing?.sid)
    assertTrue(ui.take().contains("open $BOB s2 answered=true"))
    // The first call's late <Ended> takes nothing down.
    c.backendEvent("Ended", ANN, "s1", "", video = false, outcome = "ended")
    assertTrue(ui.take().none { it == "hide-ongoing" })
    assertEquals("s2", ui.ongoing?.sid)
  }

  @Test fun answerWhileOurCallGoesOutEndsItAndStopsTheRingback() {
    c.backendEvent("Outgoing", ANN, "s1", BOB, video = false)
    c.backendEvent("Incoming", ANN, "s2", MIRA, video = false)
    backend.take()
    c.answer(CallCoordinator.ringKey(ANN, MIRA))
    assertEquals(listOf("hangup $ANN s1", "accept $ANN s2"), backend.take())
    assertEquals("s2", ui.ongoing?.sid)
  }

  @Test fun anotherCallOnlyRingingHereIsLeftToRing() {
    c.backendEvent("Incoming", ANN, "s1", BOB, video = false)
    c.backendEvent("Incoming", ANN, "s2", MIRA, video = false)
    backend.take()
    c.answer(CallCoordinator.ringKey(ANN, MIRA))
    assertEquals(listOf("accept $ANN s2"), backend.take())
    assertNotNull(c.ringing(CallCoordinator.ringKey(ANN, BOB)))
  }

  @Test fun answerOnAPushWhileACallIsUpEndsThatCall() {
    c.backendEvent("Outgoing", ANN, "s1", BOB, video = false)
    c.backendEvent("Active", ANN, "s1", "", video = false)
    c.pushRinging(BOB, MIRA, "s9")
    backend.take()
    c.answer(CallCoordinator.ringKey(BOB, MIRA))
    assertEquals(listOf("hangup $ANN s1"), backend.take())
    // Its propose comes: accepted, nothing else to end.
    c.backendEvent("Incoming", BOB, "s9", MIRA, video = false)
    assertEquals(listOf("accept $BOB s9"), backend.take())
    assertEquals("s9", ui.ongoing?.sid)
  }

  @Test fun aPushAnsweredBeforeAnotherAnswerIsGivenUp() {
    c.pushRinging(ANN, BOB, "s1")
    c.answer(CallCoordinator.ringKey(ANN, BOB))
    c.backendEvent("Incoming", ANN, "s2", MIRA, video = false)
    c.answer(CallCoordinator.ringKey(ANN, MIRA))
    backend.take()
    // The first push's propose arrives after: declined, not a second live call.
    c.backendEvent("Incoming", ANN, "s1", BOB, video = false)
    assertEquals(listOf("reject $ANN s1"), backend.take())
    assertEquals("s2", ui.ongoing?.sid)
  }
}
