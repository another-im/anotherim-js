package im.another.messenger

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/*
 * The calls in Telecom (SystemCalls), on the JVM against a fake Telecom: what the system is told as
 * the coordinator's calls change, what a headset's, a car's or a watch's
 * buttons and the dialer's hold do to the call, and the audio route asked
 * through the system's endpoints while it owns the call.
 */
class SystemCallsTest {
  private val acc = "ann@x"
  private val bob = "bob@x"
  private val key = CallCoordinator.ringKey(acc, bob)

  private val earpiece = Endpoint(SystemCalls.TYPE_EARPIECE, "Phone", "e")
  private val speaker = Endpoint(SystemCalls.TYPE_SPEAKER, "Speaker", "s")
  private val headset = Endpoint(SystemCalls.TYPE_BLUETOOTH, "Buds", "b")
  private val wired = Endpoint(SystemCalls.TYPE_WIRED_HEADSET, "Wired", "w")

  /** One call the fake Telecom took: its requests logged, its events to fire. */
  private class Taken(val key: String, val peer: String, val incoming: Boolean, val video: Boolean, val events: SystemCallEvents, val log: MutableList<String>) :
    SystemCallControl {
    override fun answer(video: Boolean) {
      log.add("answer $key video=$video")
    }
    override fun setActive() {
      log.add("active $key")
    }
    override fun disconnect(cause: EndCause) {
      log.add("disconnect $key $cause")
    }
    override fun requestEndpoint(endpoint: Endpoint) {
      log.add("endpoint ${endpoint.id}")
    }
    fun ready() = events.ready(this)
  }

  private class FakeTelecom : Telecom {
    val log = ArrayList<String>()
    val taken = LinkedHashMap<String, Taken>()
    var refuse = false
    override fun add(key: String, peer: String, incoming: Boolean, video: Boolean, events: SystemCallEvents) {
      log.add("add $key ${if (incoming) "in" else "out"} video=$video")
      val t = Taken(key, peer, incoming, video, events, log)
      taken[key] = t
      if (refuse) events.failed()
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
    override fun poke() {}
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

  private object QuietUi : CallUi {
    override fun showIncoming(call: CallCoordinator.Ringing) {}
    override fun hideIncoming(key: String) {}
    override fun showOngoing(call: CallCoordinator.Ongoing) {}
    override fun hideOngoing() {}
    override fun showMissed(acc: String, peer: String, sid: String) {}
    override fun openCall(sid: String) {}
  }

  /** The hand-offs to the app's call screen, and the calls opened on the page. */
  private class HandOffUi : CallUi {
    val log = ArrayList<String>()
    override fun showIncoming(call: CallCoordinator.Ringing) {}
    override fun hideIncoming(key: String) {}
    override fun showOngoing(call: CallCoordinator.Ongoing) {}
    override fun hideOngoing() {}
    override fun showMissed(acc: String, peer: String, sid: String) {
      log.add("missed $peer")
    }
    override fun openCall(sid: String) {
      log.add("open $sid")
    }
    override fun handOff(call: CallCoordinator.Ringing) {
      log.add("handoff ${call.key} sid=${call.sid} video=${call.video}")
    }
    fun take(): List<String> = log.toList().also { log.clear() }
  }

  private class Rig(val ui: CallUi = QuietUi) {
    val telecom = FakeTelecom()
    val system = SystemCalls(telecom)
    val backend = Backend()
    val pending = ArrayList<() -> Unit>()
    val coordinator = CallCoordinator(ui, backend, { _, run -> pending.add(run); { pending.remove(run) } }, system) { 5L }
    var audioTold = 0
    val ready = ArrayList<String>()

    init {
      system.onReady = { ready.add(it) }
      system.actions = object : SystemActions {
        override fun answer(key: String) = coordinator.systemAnswer(key)
        override fun systemDisconnect(key: String) = coordinator.systemDisconnect(key)
        override fun systemHold(key: String, on: Boolean) = coordinator.systemHold(key, on)
        override fun systemMuted(on: Boolean) = coordinator.systemMuted(on)
      }
      system.onAudio = { audioTold++ }
    }
  }

  @Test fun anIncomingCallIsInTelecomFromItsRingAndAnsweredThereWhenAnsweredHere() {
    val r = Rig()
    r.coordinator.backendEvent("Incoming", acc, "s1", bob, true)
    assertEquals(listOf("add $key in video=true"), r.telecom.take())
    // Answered before Telecom had it: done the moment it is there.
    r.coordinator.answer(key)
    assertEquals(listOf("accept s1"), r.backend.take())
    assertEquals(emptyList<String>(), r.telecom.take())
    r.telecom.taken[key]!!.ready()
    assertEquals(listOf("answer $key video=true"), r.telecom.take())
    // Up: answered once, not again.
    r.coordinator.backendEvent("Active", acc, "s1", bob, true)
    assertEquals(emptyList<String>(), r.telecom.take())
    r.coordinator.hangup("s1")
    assertEquals(listOf("disconnect $key LOCAL"), r.telecom.take())
  }

  @Test fun aHeadsetsAnswerAnswersTheCallAndItsHangUpEndsIt() {
    val r = Rig()
    r.coordinator.backendEvent("Incoming", acc, "s1", bob, false)
    val t = r.telecom.taken[key]!!
    t.ready()
    r.telecom.take()
    t.events.answer()
    assertEquals(listOf("accept s1"), r.backend.take())
    // Telecom answered it itself: not asked again.
    assertEquals(emptyList<String>(), r.telecom.take())
    r.coordinator.backendEvent("Active", acc, "s1", bob, false)
    t.events.disconnect()
    assertEquals(listOf("hangup s1"), r.backend.take())
    assertEquals(emptyList<String>(), r.telecom.take())
    // The backend's Ended after that changes nothing in Telecom.
    r.coordinator.backendEvent("Ended", acc, "s1", bob, false)
    assertEquals(emptyList<String>(), r.telecom.take())
  }

  @Test fun aCarsDeclineRejectsARingingCallAndAMissedOneIsMissedInTelecom() {
    val r = Rig()
    r.coordinator.backendEvent("Incoming", acc, "s1", bob, false)
    r.telecom.taken[key]!!.ready()
    r.telecom.take()
    r.telecom.taken[key]!!.events.disconnect()
    assertEquals(listOf("reject s1"), r.backend.take())
    r.coordinator.backendEvent("Incoming", acc, "s2", bob, false)
    r.telecom.taken[key]!!.ready()
    r.telecom.take()
    r.coordinator.backendEvent("Ended", acc, "s2", bob, false, "missed")
    assertEquals(listOf("disconnect $key MISSED"), r.telecom.take())
  }

  @Test fun aCallEndedBeforeTelecomHadItGoesAsSoonAsItIs() {
    val r = Rig()
    r.coordinator.backendEvent("Incoming", acc, "s1", bob, false)
    r.coordinator.decline(key)
    r.telecom.take()
    r.telecom.taken[key]!!.ready()
    assertEquals(listOf("disconnect $key REJECTED"), r.telecom.take())
    assertFalse(r.system.owns())
  }

  @Test fun anOutgoingCallIsAddedThenMadeActive() {
    val r = Rig()
    r.coordinator.backendEvent("Outgoing", acc, "o1", bob, false)
    r.telecom.taken[key]!!.ready()
    assertEquals(listOf("add $key out video=false"), r.telecom.take())
    r.coordinator.backendEvent("Active", acc, "o1", bob, false)
    assertEquals(listOf("active $key"), r.telecom.take())
    r.coordinator.backendEvent("Failed", acc, "o1", bob, false)
    assertEquals(listOf("disconnect $key REMOTE"), r.telecom.take())
  }

  @Test fun aPushsCallRingsInTelecomAndIsReconciledWithItsPropose() {
    val r = Rig()
    r.coordinator.pushRinging(acc, bob)
    assertEquals(listOf("add $key in video=false"), r.telecom.take())
    r.telecom.taken[key]!!.ready()
    // Answered from a watch before the propose came: carried out then.
    r.telecom.taken[key]!!.events.answer()
    r.coordinator.backendEvent("Incoming", acc, "s1", bob, false)
    assertEquals(listOf("accept s1"), r.backend.take())
    // One Telecom call for both.
    assertEquals(emptyList<String>(), r.telecom.take())
    // Never proposed: missed in Telecom too.
    val other = CallCoordinator.ringKey(acc, "eve@x")
    r.coordinator.pushRinging(acc, "eve@x")
    r.telecom.taken[other]!!.ready()
    r.telecom.take()
    r.pending.toList().forEach { it() }
    assertEquals(listOf("disconnect $other MISSED"), r.telecom.take())
  }

  @Test fun aCellularCallHoldsOursAndTheSwapResumesIt() {
    val r = Rig()
    r.coordinator.backendEvent("Outgoing", acc, "o1", bob, false)
    val t = r.telecom.taken[key]!!
    t.ready()
    r.coordinator.backendEvent("Active", acc, "o1", bob, false)
    t.events.hold(true)
    assertEquals(listOf("hold o1 true"), r.backend.take())
    t.events.hold(true)
    assertEquals(emptyList<String>(), r.backend.take())
    t.events.hold(false)
    assertEquals(listOf("hold o1 false"), r.backend.take())
    // Not held by the system: a resume does nothing.
    t.events.hold(false)
    assertEquals(emptyList<String>(), r.backend.take())
  }

  @Test fun aCarsMuteMutesTheMicrophone() {
    val r = Rig()
    r.coordinator.backendEvent("Outgoing", acc, "o1", bob, false)
    val t = r.telecom.taken[key]!!
    t.ready()
    t.events.muted(true)
    assertTrue(r.coordinator.muted)
    assertEquals(listOf("mute true o1"), r.backend.take())
    t.events.muted(false)
    assertFalse(r.coordinator.muted)
    assertEquals(listOf("mute false o1"), r.backend.take())
  }

  @Test fun whileTelecomHoldsTheCallItRoutesTheAudio() {
    val r = Rig()
    r.coordinator.backendEvent("Incoming", acc, "s1", bob, false)
    val t = r.telecom.taken[key]!!
    t.ready()
    // Ringing, not answered: the audio is not Telecom's yet.
    assertFalse(r.system.owns())
    r.coordinator.answer(key)
    assertTrue(r.system.owns())
    val told = r.audioTold
    t.events.endpoints(earpiece, listOf(speaker, earpiece, headset))
    assertTrue(r.audioTold > told)
    assertEquals("earpiece", r.system.route())
    assertEquals(listOf("earpiece", "speaker", "bluetooth"), r.system.routes())
    r.telecom.take()
    r.system.setRoute("speaker")
    assertEquals(listOf("endpoint s"), r.telecom.take())
    // "" is the system's choice: a headset first.
    r.system.setRoute("")
    assertEquals(listOf("endpoint b"), r.telecom.take())
    r.system.setRoute("wired")
    assertEquals(emptyList<String>(), r.telecom.take())
    // Gone from Telecom: the audio is CallAudio's again.
    t.events.gone()
    assertFalse(r.system.owns())
    assertEquals("", r.system.route())
    assertEquals(emptyList<String>(), r.system.routes())
  }

  @Test fun theSystemsChoiceIsAHeadsetThenTheEarpieceThenTheSpeaker() {
    assertEquals(wired, SystemCalls.pick(listOf(speaker, earpiece, wired), ""))
    assertEquals(earpiece, SystemCalls.pick(listOf(speaker, earpiece), ""))
    assertEquals(speaker, SystemCalls.pick(listOf(speaker), ""))
    assertNull(SystemCalls.pick(emptyList(), ""))
    assertEquals("", SystemCalls.routeOf(5))
  }

  @Test fun whereTelecomWillNotTakeACallNothingChanges() {
    val r = Rig()
    r.telecom.refuse = true
    r.coordinator.backendEvent("Incoming", acc, "s1", bob, false)
    r.coordinator.answer(key)
    assertEquals(listOf("accept s1"), r.backend.take())
    assertFalse(r.system.owns())
    r.coordinator.hangup("s1")
    assertEquals(listOf("add $key in video=false"), r.telecom.take())
  }

  // -- r14 FU3: the push's ring in Telecom, the system's answer handed to the call screen --

  @Test fun aHeadsetsAnswerHandsTheCallToTheAppsCallScreenAsTheNotificationsAnswerDoes() {
    val ui = HandOffUi()
    val r = Rig(ui)
    r.coordinator.backendEvent("Incoming", acc, "s1", bob, true)
    val t = r.telecom.taken[key]!!
    t.ready()
    t.events.answer()
    assertEquals(listOf("accept s1"), r.backend.take())
    assertEquals(listOf("open s1", "handoff $key sid=s1 video=true"), ui.take())
    // Handed off once: nobody takes it again.
    assertFalse(r.coordinator.takeHandOff(key))
    assertTrue(r.coordinator.answeredHere(key))
    // The activity it starts shows the call again, without a second accept.
    r.coordinator.reopen(key)
    assertEquals(listOf("open s1"), ui.take())
    assertEquals(emptyList<String>(), r.backend.take())
  }

  @Test fun theNotificationsOwnAnswerHandsNothingOff() {
    val ui = HandOffUi()
    val r = Rig(ui)
    r.coordinator.backendEvent("Incoming", acc, "s1", bob, false)
    r.coordinator.answer(key)
    assertEquals(listOf("open s1"), ui.take())
  }

  @Test fun theLockScreenCallScreenTakesTheHandOffFirst() {
    val ui = HandOffUi()
    val r = Rig(ui)
    r.coordinator.backendEvent("Incoming", acc, "s1", bob, false)
    var took = false
    r.coordinator.addListener { if (r.coordinator.ringing(key) == null && r.coordinator.takeHandOff(key)) took = true }
    r.telecom.taken[key]!!.ready()
    r.telecom.taken[key]!!.events.answer()
    assertTrue(took)
    assertEquals(listOf("open s1"), ui.take())
  }

  @Test fun aWatchsAnswerToAPushsRingHandsOffAndTheProposeOpensTheCall() {
    val ui = HandOffUi()
    val r = Rig(ui)
    r.coordinator.pushRinging(acc, bob, "s1")
    assertEquals(listOf("add $key in video=false"), r.telecom.take())
    val t = r.telecom.taken[key]!!
    t.ready()
    assertEquals(listOf(key), r.ready)
    t.events.answer()
    assertEquals(listOf("handoff $key sid= video=false"), ui.take())
    assertTrue(r.coordinator.answeredHere(key))
    // Nothing to open before the propose; it opens when the propose comes, in the same Telecom call.
    r.coordinator.reopen(key)
    assertEquals(emptyList<String>(), ui.take())
    r.coordinator.backendEvent("Incoming", acc, "s1", bob, false)
    assertEquals(listOf("accept s1"), r.backend.take())
    assertEquals(listOf("open s1"), ui.take())
    assertEquals(emptyList<String>(), r.telecom.take())
    r.coordinator.backendEvent("Active", acc, "s1", bob, false)
    assertEquals(emptyList<String>(), r.telecom.take())
  }

  @Test fun aPushsRingTakenOnAnotherDeviceIsDisconnectedInTelecomAsRemote() {
    val r = Rig()
    r.coordinator.pushRinging(acc, bob, "s1")
    r.telecom.taken[key]!!.ready()
    r.telecom.take()
    r.coordinator.backendEvent("Ended", acc, "s1", bob, false, "other_device")
    assertEquals(listOf("disconnect $key REMOTE"), r.telecom.take())
    // A push for it again rings nothing, in Telecom too.
    r.coordinator.pushRinging(acc, bob, "s1")
    assertEquals(emptyList<String>(), r.telecom.take())
  }

  @Test fun aPushsRingTheCallerGaveUpIsMissedInTelecomByTheArchiveOrByCallend() {
    val r = Rig()
    r.coordinator.pushRinging(acc, bob, "s1")
    r.telecom.taken[key]!!.ready()
    r.telecom.take()
    r.coordinator.backendEvent("Ended", acc, "s1", bob, false, "missed")
    assertEquals(listOf("disconnect $key MISSED"), r.telecom.take())
    r.coordinator.pushRinging(acc, bob, "s2")
    r.telecom.taken[key]!!.ready()
    r.telecom.take()
    r.coordinator.pushEnded(acc, bob, "s2", retracted = true)
    assertEquals(listOf("disconnect $key MISSED"), r.telecom.take())
    r.coordinator.pushRinging(acc, bob, "s3")
    r.telecom.taken[key]!!.ready()
    r.telecom.take()
    r.coordinator.pushEnded(acc, bob, "s3", retracted = false)
    assertEquals(listOf("disconnect $key REMOTE"), r.telecom.take())
    r.coordinator.pushRinging(acc, bob, "s4")
    r.telecom.taken[key]!!.ready()
    r.telecom.take()
    r.coordinator.decline(key)
    assertEquals(listOf("disconnect $key REJECTED"), r.telecom.take())
  }

  @Test fun aPushsRingTelecomRefusedRingsAndIsAnsweredAsBefore() {
    val ui = HandOffUi()
    val r = Rig(ui)
    r.telecom.refuse = true
    r.coordinator.pushRinging(acc, bob, "s1")
    assertTrue(r.coordinator.ringing(key) != null)
    assertEquals(emptyList<String>(), r.ready)
    r.coordinator.answer(key)
    r.coordinator.backendEvent("Incoming", acc, "s1", bob, false)
    assertEquals(listOf("accept s1"), r.backend.take())
    assertEquals(listOf("open s1"), ui.take())
  }

  @Test fun aCallEndedBeforeTelecomHadItIsNotReady() {
    val r = Rig()
    r.coordinator.pushRinging(acc, bob, "s1")
    r.coordinator.decline(key)
    r.telecom.taken[key]!!.ready()
    assertEquals(emptyList<String>(), r.ready)
  }

  @Test fun aCellularCallAnsweredWhileOursConnectsHoldsItAsItComesUp() {
    val r = Rig()
    r.coordinator.backendEvent("Outgoing", acc, "o1", bob, false)
    val t = r.telecom.taken[key]!!
    t.ready()
    t.events.hold(true)
    assertEquals(emptyList<String>(), r.backend.take())
    r.telecom.take()
    r.coordinator.backendEvent("Active", acc, "o1", bob, false)
    assertEquals(listOf("hold o1 true"), r.backend.take())
    assertEquals("not made active over the cellular call", emptyList<String>(), r.telecom.take())
    t.events.hold(false)
    assertEquals(listOf("hold o1 false"), r.backend.take())
  }

  @Test fun muteOnAPushsAnsweredCallHoldsOnceItsProposeComes() {
    val r = Rig()
    r.coordinator.pushRinging(acc, bob)
    r.coordinator.answer(key)
    r.coordinator.setMuted(true)
    assertTrue(r.coordinator.muted)
    r.backend.take()
    // No backend took the word before: said again as it answers the call.
    r.coordinator.backendEvent("Incoming", acc, "i1", bob, false)
    assertEquals(listOf("accept i1", "mute true i1"), r.backend.take())
  }

  @Test fun theRouteAskedOnThePagesThreadWhileCallsComeAndGo() {
    val r = Rig()
    val until = System.nanoTime() + 500_000_000L
    var failed: Throwable? = null
    val page = Thread {
      try {
        while (System.nanoTime() < until) r.system.routes()
      } catch (e: Throwable) {
        failed = e
      }
    }
    page.start()
    while (System.nanoTime() < until) {
      for (i in 0 until 20) r.system.added("k$i", acc, bob, video = false, incoming = false)
      for (i in 0 until 20) r.system.ended("k$i", EndCause.LOCAL)
    }
    page.join()
    assertEquals(null, failed)
  }
}
