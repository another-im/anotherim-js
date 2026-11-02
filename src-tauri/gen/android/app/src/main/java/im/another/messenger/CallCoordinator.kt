package im.another.messenger

/**
 * The Android app's native call surface, the part that decides
 * (docs/android-calls.md): which call is ringing, which is up, what the
 * notifications show and what Answer, Decline and Hang up do. Plain Kotlin
 * behind three small interfaces -- the notifications ([CallUi]), the backend
 * ([CallBackend]) and time ([Scheduler]) -- so src/test runs it on the JVM
 * without a device. The Android halves are CallNotifier, CallsShell and
 * NativeCalls.
 *
 * Two kinds of entry:
 *
 * - **A call the backend knows**, keyed by its sid: `calls <Incoming>`,
 *   `<Outgoing>`, `<Active>`, `<Ended>` and `<Failed>`, which Rust reads off
 *   the backend's stream and hands here (native_calls.rs), so they arrive
 *   whether or not the page is awake.
 *
 * - **A call a push announced**, keyed by account and caller, with no sid
 *   yet: a `voip` push reaches the app before its backend has connected and
 *   received the XEP-0353 propose (or at all, in a process the distributor
 *   started for the push). It rings at once from the push's sealed summary
 *   and is reconciled with the propose when it arrives: the same key, so
 *   the notification is replaced in place; an Answer or Decline pressed
 *   meanwhile is carried out then. Nothing arriving within [PUSH_RING_MS]
 *   ends it as missed (the caller retracted, or answered elsewhere, or the
 *   app never got to connect).
 *
 * Every method runs on one thread (the Android side posts to the main
 * looper); nothing here blocks.
 */
class CallCoordinator(
  private val ui: CallUi,
  private val backend: CallBackend,
  private val scheduler: Scheduler,
  /**
   * The system's own record of the calls (Telecom, through core-telecom:
   * SystemCalls, TelecomCalls; the shell audit of 2026-11-02, android-7),
   * so a headset's, a car's or a watch's buttons answer and hang up, and a
   * cellular call puts ours on hold. Told every change; what it asks comes
   * back as [systemDisconnect], [systemHold], [systemMuted] and [answer].
   */
  private val system: CallSystem = CallSystem.NONE,
  private val now: () -> Long = System::currentTimeMillis,
) {
  /** What the notification layer draws for a call ringing here; `sid` is "" until the backend knows it. */
  data class Ringing(val key: String, val acc: String, val peer: String, val video: Boolean, val sid: String)

  /** What the ongoing notification shows; `startedAt` is 0 until the call connected. */
  data class Ongoing(
    val sid: String,
    val acc: String,
    val peer: String,
    val video: Boolean,
    val incoming: Boolean,
    val connected: Boolean,
    val startedAt: Long,
    /** Our microphone is muted (the notification's Mute says Unmute). */
    val muted: Boolean = false,
  )

  private enum class Phase { RINGING, ANSWERING, CALLING, ACTIVE }

  private class Call(val sid: String, val acc: String, val peer: String, val video: Boolean, val incoming: Boolean, var phase: Phase) {
    var startedAt = 0L
    val key get() = ringKey(acc, peer)
  }

  /** A push's call, until the propose names its sid. */
  private class Expected(val acc: String, val peer: String) {
    var answered = false
    var declined = false
    var cancel: () -> Unit = {}
  }

  private val calls = LinkedHashMap<String, Call>()
  private val expected = LinkedHashMap<String, Expected>()
  private val listeners = ArrayList<() -> Unit>()

  /**
   * Our microphone muted, as the page or the notification's Mute last set
   * it. The backend's gain is process-wide (the page's mute is `audio
   * set_volume capture 0` too), so it is one flag for every call; it goes
   * back to off when the last call is over.
   */
  var muted = false
    private set

  /** The calls put on hold here because another app's call took the audio, to resume when it gives it back. */
  private val heldForFocus = LinkedHashSet<String>()

  /** The calls the system put on hold (a cellular call answered over ours), to resume when it says. */
  private val heldBySystem = LinkedHashSet<String>()

  /**
   * Whether the page is in front (the activity resumed). In front, the page
   * draws its own incoming-call dialog and no notification rings; the moment
   * it goes away -- the screen locked, another app -- the ringing call is
   * shown the native way, and taken down again when it comes back.
   */
  var inFront = false
    set(value) {
      if (field == value) return
      field = value
      refresh()
      // Back in front: an ongoing call whose service could not start from
      // the background (Android 12's rule) gets it now.
      if (value) ongoingCall()?.let { ui.showOngoing(ongoingOf(it)) }
    }

  // -- what the push says ----------------------------------------------------

  /** A `voip` push for `acc` from `peer`: ring now, and wake the backend so the propose comes. */
  fun pushRinging(acc: String, peer: String) {
    val key = ringKey(acc, peer)
    if (calls.values.any { it.key == key && it.incoming && it.phase == Phase.RINGING }) return
    if (expected.containsKey(key)) return
    val exp = Expected(acc, peer)
    expected[key] = exp
    exp.cancel = scheduler.after(PUSH_RING_MS) { expire(key) }
    system.added(key, acc, peer, video = false, incoming = true)
    if (!inFront) ui.showIncoming(Ringing(key, acc, peer, false, ""))
    backend.poke()
    changed()
  }

  private fun expire(key: String) {
    val exp = expected.remove(key) ?: return
    system.ended(key, if (exp.declined) EndCause.REJECTED else if (exp.answered) EndCause.REMOTE else EndCause.MISSED)
    ui.hideIncoming(key)
    // The answered push's screen goes, another live call's stays (or comes back).
    if (exp.answered) showOngoingOrNone()
    if (!exp.declined) ui.showMissed(exp.acc, exp.peer)
    changed()
  }

  // -- what the backend says -------------------------------------------------

  /**
   * One `calls <name>` event (native_calls.rs hands over the ones in
   * call_events::WANTED): `peer` is `from` for Incoming and `to` for
   * Outgoing, `outcome` is Ended's word for how it ended.
   */
  fun backendEvent(name: String, acc: String, sid: String, peer: String, video: Boolean, outcome: String = "") {
    if (sid.isEmpty()) return
    when (name) {
      "Incoming" -> incoming(acc, sid, peer, video)
      "Outgoing" -> {
        val c = Call(sid, acc, peer, video, incoming = false, phase = Phase.CALLING)
        calls[sid] = c
        system.added(c.key, acc, peer, video, incoming = false)
        ui.showOngoing(ongoingOf(c))
      }
      "Active" -> {
        val c = calls[sid] ?: return
        c.phase = Phase.ACTIVE
        if (c.startedAt == 0L) c.startedAt = now()
        system.active(c.key)
        ui.hideIncoming(c.key)
        ui.showOngoing(ongoingOf(c))
      }
      "Ended", "Failed" -> {
        val c = calls.remove(sid) ?: return
        val missed = c.incoming && c.phase == Phase.RINGING && outcome == "missed"
        system.ended(c.key, if (missed) EndCause.MISSED else EndCause.REMOTE)
        ui.hideIncoming(c.key)
        showOngoingOrNone()
        if (missed) ui.showMissed(c.acc, c.peer)
      }
      else -> return
    }
    changed()
  }

  private fun incoming(acc: String, sid: String, peer: String, video: Boolean) {
    val c = Call(sid, acc, peer, video, incoming = true, phase = Phase.RINGING)
    calls[sid] = c
    val exp = expected.remove(c.key)
    if (exp != null) {
      exp.cancel()
      if (exp.declined) {
        calls.remove(sid)
        backend.reject(acc, sid)
        ui.hideIncoming(c.key)
        return
      }
      if (exp.answered) {
        accept(c)
        return
      }
    } else {
      system.added(c.key, acc, peer, video, incoming = true)
    }
    if (!inFront) ui.showIncoming(ringingOf(c)) else ui.hideIncoming(c.key)
  }

  /**
   * The backend these calls were on is gone (a push's headless run
   * stopped), and no event will end them now: each ends here, a call still
   * ringing as missed, and its notifications go -- or the ringtone, which
   * loops until its notification goes, would ring on. A push's call that
   * waits for its propose stays: the app's own backend may still bring it.
   */
  fun backendGone() {
    if (calls.isEmpty()) return
    val gone = calls.values.toList()
    calls.clear()
    for (c in gone) {
      system.ended(c.key, if (c.incoming && c.phase == Phase.RINGING) EndCause.MISSED else EndCause.REMOTE)
      ui.hideIncoming(c.key)
      if (c.incoming && c.phase == Phase.RINGING) ui.showMissed(c.acc, c.peer)
    }
    showOngoingOrNone()
    changed()
  }

  // -- what the person does, on the native surface ---------------------------

  /** Answer the call ringing under `key`: the backend's, or the push's once its propose arrives. */
  fun answer(key: String) {
    val c = ringingCall(key)
    if (c != null) {
      accept(c)
      changed()
      return
    }
    val exp = expected[key] ?: return
    exp.answered = true
    exp.declined = false
    system.answered(key, video = false)
    ui.hideIncoming(key)
    ui.showOngoing(Ongoing("", exp.acc, exp.peer, false, incoming = true, connected = false, startedAt = 0))
    changed()
  }

  private fun accept(c: Call) {
    c.phase = Phase.ANSWERING
    backend.accept(c.acc, c.sid)
    system.answered(c.key, c.video)
    ui.hideIncoming(c.key)
    ui.showOngoing(ongoingOf(c))
    ui.openCall(c.sid)
  }

  /** Decline the call ringing under `key`; a push's is declined when its propose arrives. */
  fun decline(key: String) {
    val c = ringingCall(key)
    if (c != null) {
      calls.remove(c.sid)
      backend.reject(c.acc, c.sid)
      system.ended(key, EndCause.REJECTED)
      ui.hideIncoming(key)
      showOngoingOrNone()
      changed()
      return
    }
    val exp = expected[key] ?: return
    exp.declined = true
    exp.answered = false
    system.ended(key, EndCause.REJECTED)
    ui.hideIncoming(key)
    // As a known call's decline: another live call keeps its screen.
    showOngoingOrNone()
    changed()
  }

  /** Hang up the call `sid`, ours or answered. */
  fun hangup(sid: String) {
    val c = calls.remove(sid) ?: return
    backend.hangup(c.acc, c.sid)
    system.ended(c.key, EndCause.LOCAL)
    ui.hideIncoming(c.key)
    showOngoingOrNone()
    changed()
  }

  /**
   * The notification's Mute: our microphone off, or back on. The backend is
   * told (its gain, which the page hears as `audio <Volume>` and shows on
   * its own Mute), and the ongoing notification follows.
   */
  fun setMuted(on: Boolean) {
    if (ongoingCall() == null || muted == on) return
    muted = on
    backend.mute(on)
    showOngoingOrNone()
    changed()
  }

  /**
   * Another app's call took the audio (`lost`: a GSM call rang or was
   * answered) or gave it back: every call that is up goes on hold, and the
   * ones held here resume. A call the person held some other way is not
   * touched on the way back.
   */
  fun audioFocus(lost: Boolean) {
    if (lost) {
      for (c in calls.values) {
        if (c.phase == Phase.ACTIVE && heldForFocus.add(c.sid)) backend.hold(c.acc, c.sid, true)
      }
    } else {
      for (sid in heldForFocus) calls[sid]?.let { backend.hold(it.acc, it.sid, false) }
      heldForFocus.clear()
    }
  }

  // -- what the page did -----------------------------------------------------

  /** The page muted or unmuted our microphone: the notification's Mute follows. */
  fun pageMuted(on: Boolean) {
    if (muted == on) return
    muted = on
    if (ongoingCall() != null) showOngoingOrNone()
    changed()
  }

  /** The page answered `sid` itself (its dialog): the ringing is over, the call is being set up. */
  fun pageAccepted(sid: String) {
    val c = calls[sid] ?: return
    if (c.phase != Phase.RINGING) return
    c.phase = Phase.ANSWERING
    system.answered(c.key, c.video)
    ui.hideIncoming(c.key)
    ui.showOngoing(ongoingOf(c))
    changed()
  }

  // -- what the system asks (Telecom: a headset, a car, a watch, the dialer) --

  /**
   * The system ends the call under `key`: one ringing is declined (a push's
   * when its propose comes), one up is hung up, a push's answered before
   * its propose came is given up.
   */
  fun systemDisconnect(key: String) {
    if (ringing(key) != null) return decline(key)
    calls.values.lastOrNull { it.key == key }?.let { return hangup(it.sid) }
    val exp = expected[key] ?: return
    if (!exp.answered) return
    exp.answered = false
    exp.declined = true
    showOngoingOrNone()
    changed()
  }

  /**
   * The system holds the call under `key` (`on`: a cellular call was
   * answered over it, the dialer's swap) or makes it active again: the
   * backend's hold (`calls set_hold`), and only a call the system held is
   * resumed by it.
   */
  fun systemHold(key: String, on: Boolean) {
    val c = calls.values.lastOrNull { it.key == key && it.phase == Phase.ACTIVE } ?: return
    if (on) {
      if (heldBySystem.add(c.sid)) backend.hold(c.acc, c.sid, true)
    } else if (heldBySystem.remove(c.sid)) {
      backend.hold(c.acc, c.sid, false)
    }
  }

  /** The system's mute (a car's or a watch's button): as the notification's Mute. */
  fun systemMuted(on: Boolean) = setMuted(on)

  // -- what the surface asks -------------------------------------------------

  /** The call ringing under `key`, if one is: the backend's or the push's. */
  fun ringing(key: String): Ringing? {
    ringingCall(key)?.let { return ringingOf(it) }
    val exp = expected[key] ?: return null
    if (exp.answered || exp.declined) return null
    return Ringing(key, exp.acc, exp.peer, false, "")
  }

  /** Every call ringing here, as the surface would show them. */
  fun ringingCalls(): List<Ringing> =
    calls.values.filter { it.incoming && it.phase == Phase.RINGING }.map { ringingOf(it) } +
      expected.filter { !it.value.answered && !it.value.declined }.map { (k, e) -> Ringing(k, e.acc, e.peer, false, "") }

  /** Whether anything is ringing, up, or expected. */
  fun hasCalls(): Boolean = calls.isNotEmpty() || expected.isNotEmpty()

  /** Told after every change, on the coordinator's thread. */
  fun addListener(fn: () -> Unit) {
    listeners.add(fn)
  }

  fun removeListener(fn: () -> Unit) {
    listeners.remove(fn)
  }

  // -- inside ----------------------------------------------------------------

  private fun ringingCall(key: String): Call? = calls.values.firstOrNull { it.key == key && it.incoming && it.phase == Phase.RINGING }

  private fun ongoingCall(): Call? = calls.values.lastOrNull { it.phase != Phase.RINGING }

  private fun ringingOf(c: Call) = Ringing(c.key, c.acc, c.peer, c.video, c.sid)

  private fun ongoingOf(c: Call) = Ongoing(c.sid, c.acc, c.peer, c.video, c.incoming, c.phase == Phase.ACTIVE, c.startedAt, muted)

  private fun showOngoingOrNone() {
    heldForFocus.retainAll(calls.keys)
    heldBySystem.retainAll(calls.keys)
    val c = ongoingCall()
    if (c != null) ui.showOngoing(ongoingOf(c))
    else if (expected.values.none { it.answered }) {
      // The microphone's gain is the process's: the next call does not start muted.
      if (muted) backend.mute(false)
      muted = false
      ui.hideOngoing()
    }
  }

  /** The front changed: every ringing call shown or hidden accordingly. */
  private fun refresh() {
    for (r in ringingCalls()) if (inFront) ui.hideIncoming(r.key) else ui.showIncoming(r)
  }

  private fun changed() {
    for (fn in listeners.toList()) fn()
  }

  companion object {
    /** How long a push's call rings with no propose behind it. */
    const val PUSH_RING_MS = 30_000L

    /** The notification key of a call from `peer` to `acc`: the push's and the backend's are the same, so one replaces the other. */
    fun ringKey(acc: String, peer: String): String = "ring:$acc\u001f$peer"
  }
}

/** The notifications and the screen: what the coordinator shows. */
interface CallUi {
  fun showIncoming(call: CallCoordinator.Ringing)
  fun hideIncoming(key: String)
  fun showOngoing(call: CallCoordinator.Ongoing)
  fun hideOngoing()
  fun showMissed(acc: String, peer: String)
  /** The call was answered here: the app shows its call screen. */
  fun openCall(sid: String)
}

/** The backend, past the page (NativeCalls → native_calls.rs). Nothing here waits for an answer. */
interface CallBackend {
  fun accept(acc: String, sid: String)
  fun reject(acc: String, sid: String)
  fun hangup(acc: String, sid: String)
  /** A push rang: a hibernated stream dials now (`conn network_changed`). */
  fun poke()
  /** Our microphone off or on again, for every call (`audio set_volume capture`). */
  fun mute(on: Boolean) {}
  /** Put the call on hold, or resume it (`calls set_hold`). */
  fun hold(acc: String, sid: String, on: Boolean) {}
}

/** Time, so a test can run it. `after` answers the cancel. */
fun interface Scheduler {
  fun after(ms: Long, run: () -> Unit): () -> Unit
}

/** How a call ended, as the system is told it (android.telecom.DisconnectCause's four a self-managed call may give). */
enum class EndCause { LOCAL, REMOTE, REJECTED, MISSED }

/**
 * The system's record of the calls (SystemCalls over core-telecom), told
 * each change by key ([CallCoordinator.ringKey]); nothing here waits.
 */
interface CallSystem {
  /** A call rings here (`incoming`) or is being placed. */
  fun added(key: String, acc: String, peer: String, video: Boolean, incoming: Boolean)
  /** The incoming call was answered here. */
  fun answered(key: String, video: Boolean)
  /** The call is up. */
  fun active(key: String)
  /** The call is over. */
  fun ended(key: String, cause: EndCause)

  companion object {
    /** No system: the tests', and a device where Telecom will not take the app's calls. */
    val NONE = object : CallSystem {
      override fun added(key: String, acc: String, peer: String, video: Boolean, incoming: Boolean) {}
      override fun answered(key: String, video: Boolean) {}
      override fun active(key: String) {}
      override fun ended(key: String, cause: EndCause) {}
    }
  }
}
