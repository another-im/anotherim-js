package im.another.messenger

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/*
 * The native call surface's decisions (CallCoordinator), on the JVM: what
 * the notifications are told, what the backend is asked, and how a push's
 * ringing is reconciled with the propose that follows it -- or does not.
 */
class CallCoordinatorTest {
  private class Ui : CallUi {
    val log = ArrayList<String>()
    /** The ongoing call the notification shows, null once it is down. */
    var ongoing: CallCoordinator.Ongoing? = null
    override fun showIncoming(call: CallCoordinator.Ringing) {
      log.add("incoming ${call.key} sid=${call.sid} video=${call.video}")
    }
    override fun hideIncoming(key: String) {
      log.add("hide-incoming $key")
    }
    override fun showOngoing(call: CallCoordinator.Ongoing) {
      log.add("ongoing ${call.sid} connected=${call.connected} started=${call.startedAt}")
      ongoing = call
    }
    override fun hideOngoing() {
      log.add("hide-ongoing")
      ongoing = null
    }
    override fun showMissed(acc: String, peer: String) {
      log.add("missed $peer")
    }
    override fun openCall(sid: String) {
      log.add("open $sid")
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
    override fun poke() {
      log.add("poke")
    }
    override fun mute(on: Boolean) {
      log.add("mute $on")
    }
    override fun hold(acc: String, sid: String, on: Boolean) {
      log.add("hold $sid $on")
    }
    fun take(): List<String> = log.toList().also { log.clear() }
  }

  /** Time by hand: `advance` runs what fell due. */
  private class Clock : Scheduler {
    var now = 1_000_000L
    private val due = ArrayList<Pair<Long, () -> Unit>>()
    override fun after(ms: Long, run: () -> Unit): () -> Unit {
      val entry = (now + ms) to run
      due.add(entry)
      return { due.remove(entry) }
    }
    fun advance(ms: Long) {
      now += ms
      val ready = due.filter { it.first <= now }
      due.removeAll(ready)
      ready.forEach { it.second() }
    }
  }

  private val ui = Ui()
  private val backend = Backend()
  private val clock = Clock()
  private val c = CallCoordinator(ui, backend, clock) { clock.now }

  private val ACC = "ann@example.org"
  private val PAVEL = "pavel@example.org"
  private val KEY = CallCoordinator.ringKey(ACC, PAVEL)

  // -- the backend's own calls -------------------------------------------------

  @Test fun anIncomingCallRingsInTheBackgroundAndIsAnsweredThroughTheBackend() {
    c.backendEvent("Incoming", ACC, "s1", PAVEL, video = false)
    assertEquals(listOf("incoming $KEY sid=s1 video=false"), ui.take())
    assertEquals(listOf(CallCoordinator.Ringing(KEY, ACC, PAVEL, false, "s1")), c.ringingCalls())

    c.answer(KEY)
    assertEquals(listOf("accept $ACC s1"), backend.take())
    assertEquals(listOf("hide-incoming $KEY", "ongoing s1 connected=false started=0", "open s1"), ui.take())
    assertNull(c.ringing(KEY))

    c.backendEvent("Active", ACC, "s1", "", video = false)
    assertEquals(listOf("hide-incoming $KEY", "ongoing s1 connected=true started=${clock.now}"), ui.take())
    assertEquals(true, ui.ongoing?.connected)

    c.backendEvent("Ended", ACC, "s1", "", video = false, outcome = "ended")
    assertEquals(listOf("hide-incoming $KEY", "hide-ongoing"), ui.take())
    assertFalse(c.hasCalls())
    assertTrue(backend.take().isEmpty())
  }

  @Test fun inFrontThePageRingsAndTheNotificationFollowsTheAppOutAndBack() {
    c.inFront = true
    c.backendEvent("Incoming", ACC, "s1", PAVEL, video = true)
    assertEquals(listOf("hide-incoming $KEY"), ui.take())
    c.inFront = false
    assertEquals(listOf("incoming $KEY sid=s1 video=true"), ui.take())
    c.inFront = true
    assertEquals(listOf("hide-incoming $KEY"), ui.take())
  }

  @Test fun thePagesOwnAnswerEndsTheRingingAndStartsTheOngoingCall() {
    c.backendEvent("Incoming", ACC, "s1", PAVEL, video = false)
    ui.take()
    c.pageAccepted("s1")
    assertEquals(listOf("hide-incoming $KEY", "ongoing s1 connected=false started=0"), ui.take())
    assertTrue(backend.take().isEmpty())
    // Said twice (a reload), it is said once.
    c.pageAccepted("s1")
    assertTrue(ui.take().isEmpty())
    c.hangup("s1")
    assertEquals(listOf("hangup $ACC s1"), backend.take())
    assertEquals(listOf("hide-incoming $KEY", "hide-ongoing"), ui.take())
  }

  @Test fun declineRejectsAndShowsNoMissedCall() {
    c.backendEvent("Incoming", ACC, "s1", PAVEL, video = false)
    ui.take()
    c.decline(KEY)
    assertEquals(listOf("reject $ACC s1"), backend.take())
    assertEquals(listOf("hide-incoming $KEY", "hide-ongoing"), ui.take())
    c.backendEvent("Ended", ACC, "s1", "", video = false, outcome = "declined")
    assertTrue(ui.take().isEmpty())
  }

  @Test fun aCallThatRangOutIsMissedOneTakenElsewhereIsNot() {
    c.backendEvent("Incoming", ACC, "s1", PAVEL, video = false)
    ui.take()
    c.backendEvent("Ended", ACC, "s1", "", video = false, outcome = "missed")
    assertEquals(listOf("hide-incoming $KEY", "hide-ongoing", "missed $PAVEL"), ui.take())

    c.backendEvent("Incoming", ACC, "s2", PAVEL, video = false)
    ui.take()
    c.backendEvent("Ended", ACC, "s2", "", video = false, outcome = "other_device")
    assertEquals(listOf("hide-incoming $KEY", "hide-ongoing"), ui.take())
  }

  @Test fun anOutgoingCallIsOngoingFromTheStartAndGoesWhenItFails() {
    c.backendEvent("Outgoing", ACC, "s1", PAVEL, video = false)
    assertEquals(listOf("ongoing s1 connected=false started=0"), ui.take())
    c.backendEvent("Active", ACC, "s1", "", video = false)
    ui.take()
    c.backendEvent("Failed", ACC, "s1", "", video = false, outcome = "failed")
    assertEquals(listOf("hide-incoming $KEY", "hide-ongoing"), ui.take())
  }

  @Test fun theOngoingNotificationStaysForTheCallThatRemains() {
    c.backendEvent("Outgoing", ACC, "s1", PAVEL, video = false)
    c.backendEvent("Active", ACC, "s1", "", video = false)
    c.backendEvent("Incoming", ACC, "s2", "mira@example.org", video = false)
    ui.take()
    c.backendEvent("Ended", ACC, "s2", "", video = false, outcome = "missed")
    assertEquals(
      listOf("hide-incoming ${CallCoordinator.ringKey(ACC, "mira@example.org")}", "ongoing s1 connected=true started=${clock.now}", "missed mira@example.org"),
      ui.take(),
    )
  }

  @Test fun whenTheBackendGoesItsCallsEndARingingOneAsMissed() {
    c.backendEvent("Incoming", ACC, "s1", PAVEL, video = false)
    // a push's call still waiting for its propose stays: the app's backend may bring it
    val other = CallCoordinator.ringKey(ACC, "olga@example.org")
    c.pushRinging(ACC, "olga@example.org")
    ui.take()
    backend.take()
    var heard = 0
    c.addListener { heard++ }
    c.backendGone()
    assertEquals(listOf("hide-incoming $KEY", "missed $PAVEL", "hide-ongoing"), ui.take())
    assertNull(c.ringing(KEY))
    assertNotNull(c.ringing(other))
    assertEquals(1, heard)
    assertTrue(backend.take().isEmpty())
    // nothing left of the backend's: nothing more to do
    c.backendGone()
    assertTrue(ui.take().isEmpty())
    assertEquals(1, heard)
  }

  @Test fun whenTheBackendGoesAnAnsweredCallEndsQuietly() {
    c.backendEvent("Incoming", ACC, "s1", PAVEL, video = false)
    c.answer(KEY)
    ui.take()
    c.backendGone()
    assertEquals(listOf("hide-incoming $KEY", "hide-ongoing"), ui.take())
    assertFalse(c.hasCalls())
  }

  @Test fun eventsWithoutASidOrOfUnknownCallsChangeNothing() {
    c.backendEvent("Incoming", ACC, "", PAVEL, video = false)
    c.backendEvent("Active", ACC, "nope", "", video = false)
    c.backendEvent("Ended", ACC, "nope", "", video = false)
    c.backendEvent("Ringing", ACC, "s9", "", video = false)
    c.answer("ring:nobody")
    c.decline("ring:nobody")
    c.hangup("nope")
    assertTrue(ui.take().isEmpty())
    assertTrue(backend.take().isEmpty())
    assertFalse(c.hasCalls())
  }

  // -- a push, then the propose ------------------------------------------------

  @Test fun aPushRingsAtOnceAndTheProposeReplacesItInPlace() {
    c.pushRinging(ACC, PAVEL)
    assertEquals(listOf("incoming $KEY sid= video=false"), ui.take())
    assertEquals(listOf("poke"), backend.take())
    assertNotNull(c.ringing(KEY))

    c.backendEvent("Incoming", ACC, "s1", PAVEL, video = true)
    assertEquals(listOf("incoming $KEY sid=s1 video=true"), ui.take())
    assertEquals(1, c.ringingCalls().size)
    // The push's deadline no longer applies.
    clock.advance(CallCoordinator.PUSH_RING_MS + 1)
    assertTrue(ui.take().isEmpty())
  }

  @Test fun answerPressedBeforeTheProposeAnswersItWhenItArrives() {
    c.pushRinging(ACC, PAVEL)
    ui.take()
    backend.take()
    c.answer(KEY)
    assertEquals(listOf("hide-incoming $KEY", "ongoing  connected=false started=0"), ui.take())
    assertNull(c.ringing(KEY))
    assertTrue(backend.take().isEmpty())

    c.backendEvent("Incoming", ACC, "s1", PAVEL, video = false)
    assertEquals(listOf("accept $ACC s1"), backend.take())
    assertEquals(listOf("hide-incoming $KEY", "ongoing s1 connected=false started=0", "open s1"), ui.take())
    assertEquals("s1", ui.ongoing?.sid)
  }

  @Test fun declinePressedBeforeTheProposeRejectsItWhenItArrives() {
    c.pushRinging(ACC, PAVEL)
    ui.take()
    backend.take()
    c.decline(KEY)
    assertEquals(listOf("hide-incoming $KEY", "hide-ongoing"), ui.take())
    assertNull(c.ringing(KEY))
    assertTrue(c.hasCalls())

    c.backendEvent("Incoming", ACC, "s1", PAVEL, video = false)
    assertEquals(listOf("reject $ACC s1"), backend.take())
    assertEquals(listOf("hide-incoming $KEY"), ui.take())
    assertFalse(c.hasCalls())
  }

  @Test fun aPushWithNoProposeBehindItIsMissedAfterThirtySeconds() {
    c.pushRinging(ACC, PAVEL)
    ui.take()
    clock.advance(CallCoordinator.PUSH_RING_MS - 1)
    assertTrue(ui.take().isEmpty())
    clock.advance(1)
    assertEquals(listOf("hide-incoming $KEY", "missed $PAVEL"), ui.take())
    assertFalse(c.hasCalls())
    // Declined meanwhile: nothing was missed.
    c.pushRinging(ACC, PAVEL)
    c.decline(KEY)
    ui.take()
    clock.advance(CallCoordinator.PUSH_RING_MS)
    assertEquals(listOf("hide-incoming $KEY"), ui.take())
    // Answered meanwhile and never arrived: the connecting notification goes too.
    c.pushRinging(ACC, PAVEL)
    c.answer(KEY)
    ui.take()
    clock.advance(CallCoordinator.PUSH_RING_MS)
    assertEquals(listOf("hide-incoming $KEY", "hide-ongoing", "missed $PAVEL"), ui.take())
  }

  @Test fun aPushForACallAlreadyRingingOrAlreadyPushedIsIgnored() {
    c.backendEvent("Incoming", ACC, "s1", PAVEL, video = false)
    ui.take()
    c.pushRinging(ACC, PAVEL)
    assertTrue(ui.take().isEmpty())
    assertTrue(backend.take().isEmpty())

    c.pushRinging(ACC, "mira@example.org")
    c.pushRinging(ACC, "mira@example.org")
    assertEquals(listOf("incoming ${CallCoordinator.ringKey(ACC, "mira@example.org")} sid= video=false"), ui.take())
    assertEquals(listOf("poke"), backend.take())
  }

  @Test fun aPushInFrontIsKeptQuietUntilTheAppGoesAway() {
    c.inFront = true
    c.pushRinging(ACC, PAVEL)
    assertTrue(ui.take().isEmpty())
    assertEquals(listOf("poke"), backend.take())
    c.inFront = false
    assertEquals(listOf("incoming $KEY sid= video=false"), ui.take())
  }

  @Test fun listenersHearEveryChange() {
    var heard = 0
    val fn: () -> Unit = { heard++ }
    c.addListener(fn)
    c.pushRinging(ACC, PAVEL)
    c.backendEvent("Incoming", ACC, "s1", PAVEL, video = false)
    c.answer(KEY)
    c.backendEvent("Ended", ACC, "s1", "", video = false)
    assertEquals(4, heard)
    c.removeListener(fn)
    c.pushRinging(ACC, PAVEL)
    assertEquals(4, heard)
  }

  // -- mute, hold, and the service again in front ------------------------------

  @Test fun theNoticesMuteTellsTheBackendAndTheNoticeAndEndsWithTheCall() {
    c.setMuted(true)
    assertTrue(backend.take().isEmpty())
    c.backendEvent("Outgoing", ACC, "s1", PAVEL, video = false)
    ui.take()
    c.setMuted(true)
    c.setMuted(true)
    assertEquals(listOf("mute true"), backend.take())
    assertTrue(ui.ongoing!!.muted)
    c.setMuted(false)
    assertEquals(listOf("mute false"), backend.take())
    assertFalse(ui.ongoing!!.muted)
    // Muted at the end: the gain comes back, so the next call is not muted.
    c.setMuted(true)
    backend.take()
    c.backendEvent("Ended", ACC, "s1", "", video = false)
    assertEquals(listOf("mute false"), backend.take())
    assertFalse(c.muted)
  }

  @Test fun thePagesMuteOnlyMovesTheNotice() {
    c.backendEvent("Outgoing", ACC, "s1", PAVEL, video = false)
    ui.take()
    c.pageMuted(true)
    assertTrue(ui.ongoing!!.muted)
    assertEquals(listOf("ongoing s1 connected=false started=0"), ui.take())
    c.pageMuted(true)
    assertTrue(ui.take().isEmpty())
    assertTrue(backend.take().isEmpty())
  }

  @Test fun anotherAppsCallHoldsTheCallsThatAreUpAndGivesThemBack() {
    c.backendEvent("Outgoing", ACC, "s1", PAVEL, video = false)
    c.backendEvent("Outgoing", ACC, "s2", "mira@example.org", video = false)
    c.backendEvent("Active", ACC, "s1", "", video = false)
    c.audioFocus(lost = true)
    c.audioFocus(lost = true)
    // Only the connected one: s2 still rings out.
    assertEquals(listOf("hold s1 true"), backend.take())
    c.audioFocus(lost = false)
    assertEquals(listOf("hold s1 false"), backend.take())
    c.audioFocus(lost = false)
    assertTrue(backend.take().isEmpty())
    // A call that ended while held is not resumed.
    c.audioFocus(lost = true)
    c.hangup("s1")
    backend.take()
    c.audioFocus(lost = false)
    assertTrue(backend.take().isEmpty())
  }

  @Test fun backInFrontTheOngoingCallIsShownAgain() {
    c.backendEvent("Outgoing", ACC, "s1", PAVEL, video = false)
    ui.take()
    c.inFront = true
    assertEquals(listOf("ongoing s1 connected=false started=0"), ui.take())
    c.inFront = false
    assertTrue(ui.take().isEmpty())
  }
}
