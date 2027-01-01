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
    override fun showMissed(acc: String, peer: String, sid: String) {
      log.add("missed $peer")
    }
    override fun hideMissed(acc: String, peer: String) {
      log.add("hide-missed $peer")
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
    /** Whether a mute is answered, and with no answer whether it is refused. */
    var answers = true
    var refuses = false
    override fun mute(on: Boolean, calls: List<Pair<String, String>>, refused: () -> Unit, done: () -> Unit) {
      log.add((listOf("mute $on") + calls.map { it.second }).joinToString(" "))
      if (answers) done() else if (refuses) refused()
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

  @Test fun aCallThatEndedFailedDoesNotRingAgain() {
    c.backendEvent("Incoming", ACC, "s1", PAVEL, video = false)
    c.backendEvent("Ended", ACC, "s1", "", video = false, outcome = "failed")
    ui.take()
    c.backendEvent("Incoming", ACC, "s1", PAVEL, video = false)
    assertTrue(ui.take().isEmpty())
    assertTrue(c.ringingCalls().isEmpty())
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

  // -- a call answered on another device stops the ring here --------------------

  @Test fun aPushForACallAlreadyOverHereRingsNothing() {
    // The stream brought the propose and the PC's answer before FCM's push landed.
    c.backendEvent("Incoming", ACC, "s1", PAVEL, video = false)
    c.backendEvent("Ended", ACC, "s1", "", video = false, outcome = "other_device")
    ui.take()
    backend.take()
    c.pushRinging(ACC, PAVEL, "s1")
    assertTrue(ui.take().isEmpty())
    assertTrue(backend.take().isEmpty())
    assertFalse(c.hasCalls())
    // Answered here and up: its push rings nothing either.
    c.backendEvent("Incoming", ACC, "s2", PAVEL, video = false)
    c.answer(KEY)
    ui.take()
    c.pushRinging(ACC, PAVEL, "s2")
    assertNull(c.ringing(KEY))
    assertTrue(ui.take().isEmpty())
    // Long after, a sid is forgotten (two rings): only its own push could name it.
    clock.advance(CallCoordinator.OVER_KEPT_MS + 1)
    c.pushRinging(ACC, PAVEL, "s1")
    assertNotNull(c.ringing(KEY))
  }

  @Test fun aStrangersCallTheBackendTurnsAwayStopsThePushsRingAndLeavesNoNotice() {
    c.pushRinging(ACC, PAVEL, "s1")
    assertNotNull(c.ringing(KEY))
    ui.take()
    c.refused(ACC, PAVEL)
    assertEquals(listOf("hide-incoming $KEY"), ui.take())
    assertFalse(c.hasCalls())
    // The caller gives up: no missed call either, by the push's end or by time.
    c.pushEnded(ACC, PAVEL, "s1", retracted = true)
    clock.advance(CallCoordinator.PUSH_RING_MS + 1)
    assertTrue(ui.take().isEmpty())
    // Given up before the backend had decided: that missed call goes too.
    c.pushRinging(ACC, PAVEL, "s2")
    c.pushEnded(ACC, PAVEL, "s2", retracted = true)
    assertTrue(ui.take().contains("missed $PAVEL"))
    c.refused(ACC, PAVEL)
    assertEquals(listOf("hide-missed $PAVEL"), ui.take())
    // Answered on the push already: the call's notification goes as well.
    clock.advance(CallCoordinator.REFUSED_MS + 1)
    c.pushRinging(ACC, PAVEL, "s3")
    c.answer(KEY)
    ui.take()
    c.refused(ACC, PAVEL)
    assertEquals(listOf("hide-incoming $KEY", "hide-ongoing"), ui.take())
    assertNull(ui.ongoing)
  }

  @Test fun aStrangersPushLandingAfterTheRefusalRingsNothingUnlessNoBackendRuns() {
    c.refused(ACC, PAVEL)
    assertFalse(c.pushRinging(ACC, PAVEL, "s1"))
    assertTrue(ui.take().isEmpty())
    assertFalse(c.hasCalls())
    // No backend up now: the refusal may have been a message's, and a run decides.
    assertTrue(c.pushRinging(ACC, PAVEL, "s1", backendUp = false))
    assertNotNull(c.ringing(KEY))
  }

  @Test fun aRefusalOfAnotherOrOfAMessageTouchesNoCallTheBackendRings() {
    val mira = CallCoordinator.ringKey(ACC, "mira@example.org")
    // A contact's call rings from its push at once, and goes on through its propose.
    c.pushRinging(ACC, "mira@example.org", "m1")
    assertEquals(listOf("incoming $mira sid= video=false"), ui.take())
    c.refused(ACC, PAVEL)
    assertTrue(ui.take().isEmpty())
    c.backendEvent("Incoming", ACC, "m1", "mira@example.org", video = false)
    assertEquals(listOf("incoming $mira sid=m1 video=false"), ui.take())
    // With the messages open: a message was refused, calls are allowed. The propose rings.
    c.refused(ACC, "mira@example.org")
    assertNotNull(c.ringing(mira))
    c.pushRinging(ACC, "lena@example.org", "l1")
    c.refused(ACC, "lena@example.org")
    ui.take()
    c.backendEvent("Incoming", ACC, "l1", "lena@example.org", video = false)
    assertNotNull(c.ringing(CallCoordinator.ringKey(ACC, "lena@example.org")))
  }

  @Test fun aPushsRingEndsWhenTheBackendEndsItsSidWithoutAPropose() {
    // libtacky read the call's end from the archive: no <Incoming>, an <Ended> for the push's sid.
    c.pushRinging(ACC, PAVEL, "s3")
    ui.take()
    c.backendEvent("Ended", ACC, "s3", "", video = false, outcome = "other_device")
    assertEquals(listOf("hide-incoming $KEY"), ui.take())
    assertFalse(c.hasCalls())
    clock.advance(CallCoordinator.PUSH_RING_MS)
    assertTrue(ui.take().isEmpty())
    // The caller gave up: missed.
    c.pushRinging(ACC, PAVEL, "s4")
    ui.take()
    c.backendEvent("Ended", ACC, "s4", "", video = false, outcome = "missed")
    assertEquals(listOf("hide-incoming $KEY", "missed $PAVEL"), ui.take())
    // Answer pressed before: the connecting notification goes, nothing missed.
    c.pushRinging(ACC, PAVEL, "s5")
    c.answer(KEY)
    ui.take()
    c.backendEvent("Ended", ACC, "s5", "", video = false, outcome = "other_device")
    assertEquals(listOf("hide-incoming $KEY", "hide-ongoing"), ui.take())
    // Another sid's end leaves the push's ring.
    c.pushRinging(ACC, PAVEL, "s6")
    ui.take()
    c.backendEvent("Ended", ACC, "other", "", video = false, outcome = "other_device")
    assertNotNull(c.ringing(KEY))
  }

  @Test fun aCallEndPushStopsThePushsRingAndTheBackendsRing() {
    c.pushRinging(ACC, PAVEL, "s7")
    ui.take()
    c.pushEnded(ACC, PAVEL, "s7", retracted = false)
    assertEquals(listOf("hide-incoming $KEY"), ui.take())
    assertFalse(c.hasCalls())
    // Its push again (FCM's late copy) rings nothing.
    c.pushRinging(ACC, PAVEL, "s7")
    assertTrue(ui.take().isEmpty())
    // The backend's own ring, its stream behind: stopped too, and its late <Ended> changes nothing.
    c.backendEvent("Incoming", ACC, "s8", PAVEL, video = false)
    ui.take()
    c.pushEnded(ACC, PAVEL, "s8", retracted = true)
    assertEquals(listOf("hide-incoming $KEY", "hide-ongoing", "missed $PAVEL"), ui.take())
    c.backendEvent("Ended", ACC, "s8", "", video = false, outcome = "missed")
    assertTrue(ui.take().isEmpty())
    // A call answered here is not touched by another device's word.
    c.backendEvent("Incoming", ACC, "s9", PAVEL, video = false)
    c.answer(KEY)
    ui.take()
    c.pushEnded(ACC, PAVEL, "s9", retracted = false)
    assertTrue(ui.take().isEmpty())
    assertNotNull(ui.ongoing)
    // An older summary with no sid: the caller's ringing push.
    c.pushRinging(ACC, "mira@example.org")
    ui.take()
    c.pushEnded(ACC, "mira@example.org", "", retracted = false)
    assertEquals(listOf("hide-incoming ${CallCoordinator.ringKey(ACC, "mira@example.org")}"), ui.take())
    // Another call's end leaves a push's ring.
    c.pushRinging(ACC, "lena@example.org", "s10")
    ui.take()
    c.pushEnded(ACC, "lena@example.org", "s11", retracted = false)
    assertNotNull(c.ringing(CallCoordinator.ringKey(ACC, "lena@example.org")))
  }

  @Test fun aProposeForACallAlreadyOverHereRingsNothing() {
    // A push rang, the PC answered, the callend push ended the ring; then the
    // headless run connected and offline storage handed over the propose.
    c.pushRinging(ACC, PAVEL, "s20")
    c.pushEnded(ACC, PAVEL, "s20", retracted = false)
    ui.take()
    backend.take()
    c.backendEvent("Incoming", ACC, "s20", PAVEL, video = false)
    assertTrue(ui.take().isEmpty())
    assertTrue(backend.take().isEmpty())
    assertNull(c.ringing(KEY))
    assertFalse(c.hasCalls())
    // Its <Ended> from the archive changes nothing; no ring-out later either.
    c.backendEvent("Ended", ACC, "s20", "", video = false, outcome = "other_device")
    clock.advance(CallCoordinator.RING_MAX_MS + 1)
    assertTrue(ui.take().isEmpty())
    // Ended by the backend before: its repeat propose rings nothing either.
    c.backendEvent("Incoming", ACC, "s21", PAVEL, video = false)
    c.backendEvent("Ended", ACC, "s21", "", video = false, outcome = "other_device")
    ui.take()
    c.backendEvent("Incoming", ACC, "s21", PAVEL, video = false)
    assertTrue(ui.take().isEmpty())
    assertFalse(c.hasCalls())
  }

  @Test fun anAnswerOnOneCallsPushIsNotCarriedToAnotherCallFromThePeer() {
    // Answer pressed on the push of s22; the propose that comes is s23 (the caller rang again).
    c.pushRinging(ACC, PAVEL, "s22")
    c.answer(KEY)
    ui.take()
    backend.take()
    c.backendEvent("Incoming", ACC, "s23", PAVEL, video = false)
    assertTrue(backend.take().isEmpty())
    assertEquals(listOf("hide-ongoing", "incoming $KEY sid=s23 video=false"), ui.take())
    assertNotNull(c.ringing(KEY))
    // Decline on the push of s24, a propose s25: it rings, nothing is rejected.
    c.decline(KEY)
    ui.take()
    backend.take()
    c.pushRinging(ACC, PAVEL, "s24")
    c.decline(KEY)
    ui.take()
    backend.take()
    c.backendEvent("Incoming", ACC, "s25", PAVEL, video = false)
    assertTrue(backend.take().isEmpty())
    assertEquals(listOf("incoming $KEY sid=s25 video=false"), ui.take())
    // The push's own sid (or none named) still carries the press.
    c.decline(KEY)
    backend.take()
    c.pushRinging(ACC, PAVEL, "s26")
    c.decline(KEY)
    c.backendEvent("Incoming", ACC, "s26", PAVEL, video = false)
    assertEquals(listOf("poke", "reject $ACC s26"), backend.take())
  }

  @Test fun noCallRingsLongerThanTheCallersOffer() {
    // A push at 0 s, the propose at 10 s, then the backend frozen again: missed at 60 s.
    c.pushRinging(ACC, PAVEL, "s12")
    clock.advance(10_000)
    c.backendEvent("Incoming", ACC, "s12", PAVEL, video = false)
    ui.take()
    clock.advance(CallCoordinator.RING_MAX_MS - 10_001)
    assertTrue(ui.take().isEmpty())
    clock.advance(1)
    assertEquals(listOf("hide-incoming $KEY", "hide-ongoing", "missed $PAVEL"), ui.take())
    assertFalse(c.hasCalls())
    c.backendEvent("Ended", ACC, "s12", "", video = false, outcome = "missed")
    assertTrue(ui.take().isEmpty())
    // The backend's own call rings out the same; one answered meanwhile does not.
    c.backendEvent("Incoming", ACC, "s13", PAVEL, video = false)
    c.backendEvent("Incoming", ACC, "s14", "mira@example.org", video = false)
    c.answer(CallCoordinator.ringKey(ACC, "mira@example.org"))
    ui.take()
    clock.advance(CallCoordinator.RING_MAX_MS)
    assertEquals(listOf("hide-incoming $KEY", "ongoing s14 connected=false started=0", "missed $PAVEL"), ui.take())
  }

  @Test fun theRingsCapFollowsLibtackysOfferTimeout() {
    // offer_timeout 90 s read while the call rings (CallsShell.readOfferTimeout): it rings on to 90 s.
    c.backendEvent("Incoming", ACC, "s20", PAVEL, video = false)
    ui.take()
    c.ringMaxMs = CallCoordinator.offerMs("""{"ok":"90"}""")
    clock.advance(CallCoordinator.RING_MAX_MS)
    assertTrue(ui.take().isEmpty())
    clock.advance(30_000)
    assertEquals(listOf("hide-incoming $KEY", "hide-ongoing", "missed $PAVEL"), ui.take())
    // Shorter (20 s): the next call rings 20 s.
    c.ringMaxMs = CallCoordinator.offerMs("""{"ok":20}""")
    c.backendEvent("Incoming", ACC, "s21", PAVEL, video = false)
    ui.take()
    clock.advance(20_000)
    assertEquals(listOf("hide-incoming $KEY", "hide-ongoing", "missed $PAVEL"), ui.take())
    // What setting.tcl would not take, unset, or an error: the default.
    for (r in listOf("""{"ok":""}""", """{"ok":"5"}""", """{"ok":"601"}""", """{"ok":"x"}""", """{"error":"no backend"}""", "not json")) {
      assertEquals(r, CallCoordinator.RING_MAX_MS, CallCoordinator.offerMs(r))
    }
    assertEquals(600_000L, CallCoordinator.offerMs("""{"ok":"600"}"""))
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
    assertEquals(listOf("mute true s1"), backend.take())
    assertTrue(ui.ongoing!!.muted)
    c.setMuted(false)
    assertEquals(listOf("mute false s1"), backend.take())
    assertFalse(ui.ongoing!!.muted)
    // Muted at the end: the gain comes back, so the next call is not muted.
    c.setMuted(true)
    backend.take()
    c.backendEvent("Ended", ACC, "s1", "", video = false)
    assertEquals(listOf("mute false"), backend.take())
    assertFalse(c.muted)
  }

  @Test fun theNoticeSaysMutedOnceTheMicrophoneIsOffAndNotWhenItWasRefused() {
    c.backendEvent("Outgoing", ACC, "s1", PAVEL, video = false)
    backend.answers = false
    c.setMuted(true)
    assertEquals(listOf("mute true s1"), backend.take())
    assertFalse(ui.ongoing!!.muted)
    // The page heard the gain go: the same word.
    c.pageMuted(true)
    assertTrue(ui.ongoing!!.muted)
    c.setMuted(false)
    backend.take()
    backend.refuses = true
    c.setMuted(true)
    assertFalse(ui.ongoing!!.muted)
    // And the next press mutes again.
    c.setMuted(true)
    assertEquals(listOf("mute true s1", "mute true s1"), backend.take())
    // A headset's: the system holds the microphone off, whatever the backend said.
    c.systemMuted(true)
    assertTrue(ui.ongoing!!.muted)
    assertTrue(c.muted)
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
