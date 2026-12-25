package im.another.messenger

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/*
 * CallCoordinator past its main paths (CallCoordinatorTest): two calls at
 * once, events out of the usual order, repeated words, and what a listener
 * may do while it is being told.
 */
class CallCoordinatorEdgeTest {
  private class Ui : CallUi {
    val log = ArrayList<String>()
    /** The ongoing call the notification shows, null once it is down. */
    var ongoing: CallCoordinator.Ongoing? = null
    override fun showIncoming(call: CallCoordinator.Ringing) {
      log.add("incoming ${call.peer} sid=${call.sid} video=${call.video}")
    }
    override fun hideIncoming(key: String) {
      log.add("hide-incoming ${key.substringAfter('\u001f')}")
    }
    override fun showOngoing(call: CallCoordinator.Ongoing) {
      log.add("ongoing ${call.peer} sid=${call.sid} connected=${call.connected} video=${call.video} incoming=${call.incoming}")
      ongoing = call
    }
    override fun hideOngoing() {
      log.add("hide-ongoing")
      ongoing = null
    }
    override fun showMissed(acc: String, peer: String, sid: String) {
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
      log.add("accept $sid")
    }
    override fun reject(acc: String, sid: String) {
      log.add("reject $sid")
    }
    override fun hangup(acc: String, sid: String) {
      log.add("hangup $sid")
    }
    override fun poke() {
      log.add("poke")
    }
    fun take(): List<String> = log.toList().also { log.clear() }
  }

  private class Clock : Scheduler {
    var now = 2_000_000L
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
    val pending: Int get() = due.size
  }

  private val ui = Ui()
  private val backend = Backend()
  private val clock = Clock()
  private val c = CallCoordinator(ui, backend, clock) { clock.now }

  private val ACC = "ann@example.org"
  private val PAVEL = "pavel@example.org"
  private val MIRA = "mira@example.org"
  private val PAVEL_KEY = CallCoordinator.ringKey(ACC, PAVEL)
  private val MIRA_KEY = CallCoordinator.ringKey(ACC, MIRA)

  /** An outgoing call to Mira, connected; the notifications so far dropped. */
  private fun inACallWithMira() {
    c.backendEvent("Outgoing", ACC, "m1", MIRA, video = false)
    c.backendEvent("Active", ACC, "m1", "", video = false)
    ui.take()
    backend.take()
  }

  // -- keys --------------------------------------------------------------------

  @Test fun theRingKeyIsPerAccountAndPeer() {
    assertEquals("ring:$ACC\u001f$PAVEL", PAVEL_KEY)
    assertFalse(CallCoordinator.ringKey(ACC, PAVEL) == CallCoordinator.ringKey("pavel@another.im", PAVEL))
    assertFalse(CallCoordinator.ringKey(ACC, PAVEL) == CallCoordinator.ringKey(ACC, MIRA))
    // Never a chat notice's key (`acc\u001fjid`, ShellNotifications), which it must not replace.
    assertFalse(PAVEL_KEY == PushNotices.Push(ACC, PAVEL, false, "", "", 1).key)
  }

  // -- one call, out of the usual order ------------------------------------------

  @Test fun theCallStartsCountingAtItsFirstActiveNotAtARepeat() {
    c.backendEvent("Outgoing", ACC, "s1", PAVEL, video = true)
    c.backendEvent("Active", ACC, "s1", "", video = true)
    val started = clock.now
    clock.advance(5_000)
    c.backendEvent("Active", ACC, "s1", "", video = true)
    assertEquals(started, ui.ongoing?.startedAt)
    assertEquals(true, ui.ongoing?.video)
    assertEquals(false, ui.ongoing?.incoming)
  }

  @Test fun aRingingCallThatGoesActiveWithoutAnAnswerHereStopsRinging() {
    // Answered by the page before it could say so (pageAccepted lost to a reload).
    c.backendEvent("Incoming", ACC, "s1", PAVEL, video = false)
    ui.take()
    c.backendEvent("Active", ACC, "s1", "", video = false)
    assertEquals(listOf("hide-incoming $PAVEL", "ongoing $PAVEL sid=s1 connected=true video=false incoming=true"), ui.take())
    assertTrue(c.ringingCalls().isEmpty())
    // Ending it now is no missed call.
    c.backendEvent("Ended", ACC, "s1", "", video = false, outcome = "missed")
    assertEquals(listOf("hide-incoming $PAVEL", "hide-ongoing"), ui.take())
  }

  @Test fun anAnsweredCallThatEndsUnansweredIsNotMissed() {
    c.backendEvent("Incoming", ACC, "s1", PAVEL, video = false)
    c.answer(PAVEL_KEY)
    ui.take()
    c.backendEvent("Failed", ACC, "s1", "", video = false, outcome = "missed")
    assertFalse(ui.take().any { it.startsWith("missed") })
  }

  @Test fun theVideoFlagReachesTheRingingAndTheOngoingNotification() {
    c.backendEvent("Incoming", ACC, "s1", PAVEL, video = true)
    assertEquals(listOf("incoming $PAVEL sid=s1 video=true"), ui.take())
    assertEquals(true, c.ringing(PAVEL_KEY)?.video)
    c.answer(PAVEL_KEY)
    assertTrue(ui.take().contains("ongoing $PAVEL sid=s1 connected=false video=true incoming=true"))
  }

  @Test fun thePageAcceptingAnOutgoingOrUnknownCallChangesNothing() {
    c.backendEvent("Outgoing", ACC, "s1", PAVEL, video = false)
    ui.take()
    var heard = 0
    c.addListener { heard++ }
    c.pageAccepted("s1")
    c.pageAccepted("nope")
    assertTrue(ui.take().isEmpty())
    assertEquals(0, heard)
  }

  @Test fun hangingUpARingingCallHangsUpRatherThanRejects() {
    c.backendEvent("Incoming", ACC, "s1", PAVEL, video = false)
    ui.take()
    c.hangup("s1")
    assertEquals(listOf("hangup s1"), backend.take())
    assertFalse(c.hasCalls())
  }

  @Test fun aSecondAnswerOrDeclineOfTheSameCallIsNotSentTwice() {
    c.backendEvent("Incoming", ACC, "s1", PAVEL, video = false)
    c.answer(PAVEL_KEY)
    c.answer(PAVEL_KEY)
    c.decline(PAVEL_KEY)
    assertEquals(listOf("accept s1"), backend.take())
    assertEquals("s1", ui.ongoing?.sid)
  }

  // -- two calls -------------------------------------------------------------

  @Test fun twoCallsRingSideBySideAndDecliningOneLeavesTheOther() {
    c.backendEvent("Incoming", ACC, "p1", PAVEL, video = false)
    c.backendEvent("Incoming", ACC, "m1", MIRA, video = true)
    ui.take()
    assertEquals(listOf(PAVEL, MIRA), c.ringingCalls().map { it.peer })
    c.decline(PAVEL_KEY)
    assertEquals(listOf("reject p1"), backend.take())
    assertEquals(listOf("hide-incoming $PAVEL", "hide-ongoing"), ui.take())
    assertEquals(listOf(MIRA), c.ringingCalls().map { it.peer })
    assertEquals("m1", c.ringing(MIRA_KEY)?.sid)
  }

  @Test fun decliningACallThatRingsDuringAnotherKeepsTheOtherOnScreen() {
    inACallWithMira()
    c.backendEvent("Incoming", ACC, "p1", PAVEL, video = false)
    ui.take()
    c.decline(PAVEL_KEY)
    assertEquals(listOf("reject p1"), backend.take())
    assertEquals(listOf("hide-incoming $PAVEL", "ongoing $MIRA sid=m1 connected=true video=false incoming=false"), ui.take())
    assertEquals("m1", ui.ongoing?.sid)
  }

  @Test fun aPushThatRingsOutDuringACallLeavesThatCallAlone() {
    inACallWithMira()
    c.pushRinging(ACC, PAVEL)
    ui.take()
    clock.advance(CallCoordinator.PUSH_RING_MS)
    assertEquals(listOf("hide-incoming $PAVEL", "missed $PAVEL"), ui.take())
    assertEquals("m1", ui.ongoing?.sid)
  }

  /*
   * A regression test (CallCoordinator.kt): declining a *push's* call (no propose yet)
   * hides the ongoing notification unconditionally, even while another call
   * is up -- CallNotifier.hideOngoing then stops CallService, its foreground
   * notification and the call's audio focus, with Mira's call still active.
   * The backend's own ringing call goes through showOngoingOrNone() instead
   * (the test above), which keeps the call that remains.
   */
  @Test fun decliningAPushsCallDuringAnotherKeepsTheOtherOnScreen() {
    inACallWithMira()
    c.pushRinging(ACC, PAVEL)
    ui.take()
    c.decline(PAVEL_KEY)
    val shown = ui.take()
    assertFalse("the active call's notification was taken down: $shown", shown.contains("hide-ongoing"))
    assertEquals("m1", ui.ongoing?.sid)
  }

  /*
   * A push's call answered before its propose while another call is up: the
   * one-call rule (W255) ends the call that was up at the Answer, as the
   * page's "Leave the current call?" does once agreed. When the propose then
   * never comes, nothing is left: the ongoing notification goes with it, and
   * no notice stays up for Mira's call, which is over.
   */
  @Test fun anAnsweredPushDuringAnotherCallEndsThatCallAndLeavesNoNoticeWhenItNeverArrives() {
    inACallWithMira()
    c.pushRinging(ACC, PAVEL)
    c.answer(PAVEL_KEY)
    assertEquals(listOf("poke", "hangup m1"), backend.take())
    ui.take()
    clock.advance(CallCoordinator.PUSH_RING_MS)
    assertTrue(ui.take().contains("hide-ongoing"))
    assertNull(ui.ongoing)
    assertFalse(c.hasCalls())
  }

  // -- a push's call ---------------------------------------------------------

  @Test fun hangingUpAPushsAnsweredCallBeforeItsProposeDeclinesIt() {
    // CallActionReceiver's Hang up with no sid yet is a decline of the key.
    c.pushRinging(ACC, PAVEL)
    c.answer(PAVEL_KEY)
    ui.take()
    backend.take()
    c.decline(PAVEL_KEY)
    assertEquals(listOf("hide-incoming $PAVEL", "hide-ongoing"), ui.take())
    c.backendEvent("Incoming", ACC, "p1", PAVEL, video = false)
    assertEquals(listOf("reject p1"), backend.take())
    assertFalse(c.hasCalls())
  }

  @Test fun anAnsweredOrDeclinedPushIsNoLongerRinging() {
    c.pushRinging(ACC, PAVEL)
    c.pushRinging(ACC, MIRA)
    c.answer(PAVEL_KEY)
    c.decline(MIRA_KEY)
    assertNull(c.ringing(PAVEL_KEY))
    assertNull(c.ringing(MIRA_KEY))
    assertTrue(c.ringingCalls().isEmpty())
    // Both still expected until their proposes or the deadline.
    assertTrue(c.hasCalls())
    clock.advance(CallCoordinator.PUSH_RING_MS)
    assertFalse(c.hasCalls())
  }

  @Test fun theProposeCancelsThePushsDeadline() {
    c.pushRinging(ACC, PAVEL)
    assertEquals(1, clock.pending)
    c.backendEvent("Incoming", ACC, "p1", PAVEL, video = false)
    // Only the ring's cap (CallCoordinator.ringMaxMs) is left.
    assertEquals(1, clock.pending)
  }

  @Test fun aPushRingingInFrontShowsNothingAndRingsWhenTheAppGoes() {
    c.inFront = true
    c.pushRinging(ACC, PAVEL)
    c.backendEvent("Incoming", ACC, "m1", MIRA, video = false)
    ui.take()
    c.inFront = true // the same again: nothing
    assertTrue(ui.take().isEmpty())
    c.inFront = false
    assertEquals(setOf("incoming $PAVEL sid= video=false", "incoming $MIRA sid=m1 video=false"), ui.take().toSet())
  }

  @Test fun aPushForAnotherAccountOfTheSamePeerRingsOnItsOwn() {
    c.pushRinging(ACC, PAVEL)
    c.pushRinging("ann@another.im", PAVEL)
    assertEquals(2, c.ringingCalls().size)
    assertEquals(listOf("poke", "poke"), backend.take())
  }

  // -- listeners -------------------------------------------------------------

  @Test fun aListenerMayRemoveItselfWhileBeingTold() {
    // IncomingCallActivity's listener finishes the activity, which removes it.
    var first = 0
    var second = 0
    lateinit var once: () -> Unit
    once = {
      first++
      c.removeListener(once)
    }
    c.addListener(once)
    c.addListener { second++ }
    c.pushRinging(ACC, PAVEL)
    c.decline(PAVEL_KEY)
    assertEquals(1, first)
    assertEquals(2, second)
  }

  @Test fun eventsThatChangeNothingTellNoListener() {
    var heard = 0
    c.addListener { heard++ }
    c.backendEvent("Ringing", ACC, "s1", PAVEL, video = false)
    c.backendEvent("Active", ACC, "nope", "", video = false)
    c.answer("ring:nobody")
    c.hangup("nope")
    c.inFront = true
    assertEquals(0, heard)
  }

  @Test fun aDeclinedPushsCallIsDeclinedThoughItsProposeComesLate() {
    c.pushRinging(ACC, PAVEL, "p1")
    c.decline(PAVEL_KEY)
    clock.advance(CallCoordinator.PUSH_RING_MS)
    backend.take()
    c.backendEvent("Incoming", ACC, "p1", PAVEL, video = false)
    assertEquals(listOf("reject p1"), backend.take())
    assertFalse(c.hasCalls())
    // One that only rang out is not turned down for the person.
    c.pushRinging(ACC, MIRA, "m1")
    clock.advance(CallCoordinator.PUSH_RING_MS)
    backend.take()
    c.backendEvent("Incoming", ACC, "m1", MIRA, video = false)
    assertEquals(emptyList<String>(), backend.take())
  }
}
