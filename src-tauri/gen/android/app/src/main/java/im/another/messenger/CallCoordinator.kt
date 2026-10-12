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
    if (!inFront) ui.showIncoming(Ringing(key, acc, peer, false, ""))
    backend.poke()
    changed()
  }

  private fun expire(key: String) {
    val exp = expected.remove(key) ?: return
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
        ui.showOngoing(ongoingOf(c))
      }
      "Active" -> {
        val c = calls[sid] ?: return
        c.phase = Phase.ACTIVE
        if (c.startedAt == 0L) c.startedAt = now()
        ui.hideIncoming(c.key)
        ui.showOngoing(ongoingOf(c))
      }
      "Ended", "Failed" -> {
        val c = calls.remove(sid) ?: return
        ui.hideIncoming(c.key)
        showOngoingOrNone()
        if (c.incoming && c.phase == Phase.RINGING && outcome == "missed") ui.showMissed(c.acc, c.peer)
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
    ui.hideIncoming(key)
    ui.showOngoing(Ongoing("", exp.acc, exp.peer, false, incoming = true, connected = false, startedAt = 0))
    changed()
  }

  private fun accept(c: Call) {
    c.phase = Phase.ANSWERING
    backend.accept(c.acc, c.sid)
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
      ui.hideIncoming(key)
      showOngoingOrNone()
      changed()
      return
    }
    val exp = expected[key] ?: return
    exp.declined = true
    exp.answered = false
    ui.hideIncoming(key)
    // As a known call's decline: another live call keeps its screen.
    showOngoingOrNone()
    changed()
  }

  /** Hang up the call `sid`, ours or answered. */
  fun hangup(sid: String) {
    val c = calls.remove(sid) ?: return
    backend.hangup(c.acc, c.sid)
    ui.hideIncoming(c.key)
    showOngoingOrNone()
    changed()
  }

  // -- what the page did -----------------------------------------------------

  /** The page answered `sid` itself (its dialog): the ringing is over, the call is being set up. */
  fun pageAccepted(sid: String) {
    val c = calls[sid] ?: return
    if (c.phase != Phase.RINGING) return
    c.phase = Phase.ANSWERING
    ui.hideIncoming(c.key)
    ui.showOngoing(ongoingOf(c))
    changed()
  }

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

  /** The call that is up or being set up, if one is. */
  fun ongoing(): Ongoing? = ongoingCall()?.let { ongoingOf(it) }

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

  private fun ongoingOf(c: Call) = Ongoing(c.sid, c.acc, c.peer, c.video, c.incoming, c.phase == Phase.ACTIVE, c.startedAt)

  private fun showOngoingOrNone() {
    val c = ongoingCall()
    if (c != null) ui.showOngoing(ongoingOf(c))
    else if (expected.values.none { it.answered }) ui.hideOngoing()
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
}

/** Time, so a test can run it. `after` answers the cancel. */
fun interface Scheduler {
  fun after(ms: Long, run: () -> Unit): () -> Unit
}
