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
 *   started for the push). It rings at once from the push's sealed summary,
 *   in Telecom too (a headset's, a car's or a watch's Answer works from then),
 *   and is reconciled with the propose when it arrives: the same key, so
 *   the notification is replaced in place; an Answer or Decline pressed
 *   meanwhile is carried out then. It ends without a propose when the
 *   backend's `<Ended>`/`<Failed>` names the push's sid (libtacky reads the
 *   call's end from the archive when the propose never came live: another
 *   device of ours took it, or the caller gave up), when a `callend` push
 *   says so (mod_apush's, [pushEnded]), or after [PUSH_RING_MS] as missed.
 *   A push for a sid already over here rings nothing: FCM can land after
 *   the stream brought the propose and another device's answer (the user,
 *   2026-11-18: "when I accepted the call on the PC, the phone kept ringing
 *   for quite a long time").
 *
 * No call rings here longer than [ringMaxMs], libtacky's offer timeout (the
 * caller's ring), whatever the backend says or fails to say.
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
  /**
   * The caller's call progress tones ([CallTones]): the European ringback
   * while a call of ours goes out and has not been taken, the busy tone
   * once when the peer declines it (or is busy). Played here on the
   * voice-call stream rather than by the page, whose WebView media the
   * self-managed Telecom call and its communication mode leave unheard
   * (the user, 2026-11-21: "no ringback beeps when I'm calling").
   */
  private val tones: CallTones = CallTones.NONE,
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
    /** When it began ringing here (a push's ring counts), for [RING_MAX_MS]. */
    var ringFrom = 0L
    val key get() = ringKey(acc, peer)
  }

  /** A push's call, until the propose names its sid; `sid` is the push summary's (`id`), "" from an older server. */
  private class Expected(val acc: String, val peer: String, val sid: String, val since: Long) {
    var answered = false
    var declined = false
    var cancel: () -> Unit = {}
  }

  private val calls = LinkedHashMap<String, Call>()
  private val expected = LinkedHashMap<String, Expected>()

  /** The key of the call the system is answering now, until its screen is handed to the app ([systemAnswer]). */
  private var handOff: String? = null

  /**
   * The longest a call rings here: libtacky's `offer_timeout` (setting.tcl
   * tacky_offer_timeout_ms, the ring calls.tcl's RingMs times), which
   * CallsShell reads from the backend ([offerMs]); [RING_MAX_MS] until it has.
   */
  var ringMaxMs = RING_MAX_MS

  /** The sids the backend or a push said are over, and when: a push for one rings nothing ([OVER_KEPT_MS]). */
  private val over = LinkedHashMap<String, Long>()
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

  /**
   * A `voip` push for `acc` from `peer`: ring now, and wake the backend so
   * the propose comes. `sid` is the summary's call id, "" when it names none:
   * a call this app already has under it (answered, up), or one already over
   * here, rings nothing. Whether a ring is up for it now: false for a call
   * over or already taken here, for which no run need connect.
   */
  fun pushRinging(acc: String, peer: String, sid: String = ""): Boolean {
    val key = ringKey(acc, peer)
    if (calls.values.any { it.key == key && it.incoming && it.phase == Phase.RINGING }) return true
    if (expected.containsKey(key)) return true
    if (sid.isNotEmpty() && (calls.containsKey(sid) || isOver(sid))) return false
    val exp = Expected(acc, peer, sid, now())
    expected[key] = exp
    exp.cancel = scheduler.after(PUSH_RING_MS) { expire(key) }
    system.added(key, acc, peer, video = false, incoming = true)
    if (!inFront) ui.showIncoming(Ringing(key, acc, peer, false, ""))
    backend.poke()
    changed()
    return true
  }

  private fun expire(key: String) {
    val exp = expected.remove(key) ?: return
    noteOver(exp.sid)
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
        noteOver(sid)
        val c = calls.remove(sid) ?: return endExpected(sid, outcome)
        if (name == "Ended" && !c.incoming && c.phase == Phase.CALLING && outcome == "declined") busyDue = true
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
    // A propose for a call already over here (a `callend` push ended it, or
    // the backend's own <Ended>): offline storage handed it to a headless
    // run that connected after the answer elsewhere. Nothing rings, nothing
    // reaches Telecom; its late <Ended> finds no call and changes nothing.
    if (isOver(sid)) return
    val c = Call(sid, acc, peer, video, incoming = true, phase = Phase.RINGING)
    calls[sid] = c
    var exp = expected.remove(c.key)
    if (exp != null && exp.sid.isNotEmpty() && exp.sid != sid && (exp.answered || exp.declined)) {
      // Answer or Decline was pressed on the push of another call from the
      // same peer (the caller rang again): it is not this call's. The push's
      // call is over here (its declined Telecom entry is gone already), and
      // this one rings as new.
      exp.cancel()
      noteOver(exp.sid)
      if (exp.answered) {
        system.ended(c.key, EndCause.REMOTE)
        showOngoingOrNone()
      }
      exp = null
    }
    c.ringFrom = exp?.since ?: now()
    // Never longer than the caller's offer: a backend frozen again, or one
    // whose <Ended> never comes, leaves no phone ringing on.
    scheduler.after(maxOf(0L, ringMaxMs - (now() - c.ringFrom))) { ringOut(c) }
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

  /** The ring of `c` ran past [ringMaxMs] with the call still ringing here: missed. */
  private fun ringOut(c: Call) {
    if (calls[c.sid] !== c || c.phase != Phase.RINGING) return
    // The offer timeout read since the ring began, and longer: what is left.
    val left = ringMaxMs - (now() - c.ringFrom)
    if (left > 0) {
      scheduler.after(left) { ringOut(c) }
      return
    }
    calls.remove(c.sid)
    noteOver(c.sid)
    system.ended(c.key, EndCause.MISSED)
    ui.hideIncoming(c.key)
    showOngoingOrNone()
    ui.showMissed(c.acc, c.peer)
    changed()
  }

  /**
   * The backend ended `sid`, a call it never told of: a push rang for it,
   * and the archive says another device of ours took or declined it
   * (`other_device`) or the caller gave up (`missed`). The push's ring
   * goes; a missed call is shown unless Decline was pressed.
   */
  private fun endExpected(sid: String, outcome: String) {
    val (key, exp) = expected.entries.firstOrNull { it.value.sid == sid }?.toPair() ?: return
    dropExpected(key, exp, missed = outcome == "missed")
  }

  private fun dropExpected(key: String, exp: Expected, missed: Boolean) {
    expected.remove(key)
    exp.cancel()
    system.ended(key, if (exp.declined) EndCause.REJECTED else if (missed) EndCause.MISSED else EndCause.REMOTE)
    ui.hideIncoming(key)
    if (exp.answered) showOngoingOrNone()
    if (missed && !exp.declined) ui.showMissed(exp.acc, exp.peer)
    changed()
  }

  /**
   * A `callend` push (mod_apush): the call `sid` from `peer` to `acc` was
   * answered or declined on another device of the account, or the caller
   * gave up (`retracted`). Whatever rings here for it stops -- the push's
   * ring, or the backend's while its stream has not caught up -- and a
   * call the caller gave up is shown missed. A call answered here is not
   * touched. `sid` "" (an older summary) means the caller's ringing call.
   */
  fun pushEnded(acc: String, peer: String, sid: String, retracted: Boolean) {
    val key = ringKey(acc, peer)
    noteOver(sid)
    val c = if (sid.isNotEmpty()) calls[sid] else ringingCall(key)
    if (c != null) {
      if (!c.incoming || c.phase != Phase.RINGING) return
      calls.remove(c.sid)
      noteOver(c.sid)
      system.ended(c.key, if (retracted) EndCause.MISSED else EndCause.REMOTE)
      ui.hideIncoming(c.key)
      showOngoingOrNone()
      if (retracted) ui.showMissed(c.acc, c.peer)
      changed()
      return
    }
    val exp = expected[key] ?: return
    if (sid.isNotEmpty() && exp.sid.isNotEmpty() && exp.sid != sid) return
    dropExpected(key, exp, missed = retracted)
  }

  private fun noteOver(sid: String) {
    if (sid.isEmpty()) return
    val t = now()
    over.entries.removeAll { t - it.value > OVER_KEPT_MS }
    over[sid] = t
  }

  private fun isOver(sid: String): Boolean = over[sid]?.let { now() - it <= OVER_KEPT_MS } ?: false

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

  /**
   * The system answered the call ringing under `key` (Telecom's onAnswer: a
   * Bluetooth headset, a car, a watch): answered as the notification's
   * Answer is, and then handed to the app's call screen the same way
   * ([CallUi.handOff]: MainActivity's ACTION_ANSWER, over the lock screen),
   * unless a listener took the hand-off first ([takeHandOff]: the lock-screen
   * call screen, which is up and may start the activity where the app in
   * the background may not). A push's call (no propose yet) is handed off
   * too: the page opens on it when the propose comes.
   */
  fun systemAnswer(key: String) {
    val r = ringing(key) ?: return answer(key)
    handOff = key
    answer(key)
    if (handOff != key) return
    handOff = null
    if (answeredHere(key)) ui.handOff(r)
  }

  /** The call under `key` was answered by the system and its screen is still to be shown: true once, for whoever shows it. */
  fun takeHandOff(key: String): Boolean {
    if (handOff != key) return false
    handOff = null
    return true
  }

  /** Whether the incoming call under `key` was answered here and is not over: the backend's being set up or up, or a push's waiting for its propose. */
  fun answeredHere(key: String): Boolean =
    calls.values.any { it.key == key && it.incoming && it.phase != Phase.RINGING } || expected[key]?.answered == true

  /** The app came up for the call answered under `key` (ACTION_ANSWER after the system's answer): the page shows it, if the backend has it yet. */
  fun reopen(key: String) {
    val c = calls.values.lastOrNull { it.key == key && it.incoming && it.phase != Phase.RINGING } ?: return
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
    updateTones()
    for (fn in listeners.toList()) fn()
  }

  /** Whether the ringback is on, as [tones] was last told. */
  private var ringingBack = false

  /** A call of ours going out was just declined: the busy tone, once, at the next [updateTones]. */
  private var busyDue = false

  /** The ringback while any call of ours is still going out; the busy tone once a decline ended one, unless another still rings out. */
  private fun updateTones() {
    val want = calls.values.any { !it.incoming && it.phase == Phase.CALLING }
    if (want != ringingBack) {
      ringingBack = want
      tones.ringback(want)
    }
    if (busyDue) {
      busyDue = false
      if (!want) tones.busy()
    }
  }

  companion object {
    /** How long a push's call rings with no propose behind it. */
    const val PUSH_RING_MS = 30_000L

    /**
     * libtacky's default offer timeout (setting.tcl `offer_timeout` unset:
     * 60 s, the caller's ring), after which the caller has given up whatever
     * this device heard: [ringMaxMs] until the backend's own is read.
     */
    const val RING_MAX_MS = 60_000L

    /** How long a call's sid is remembered as over, for a push arriving late: two of the longest rings. */
    const val OVER_KEPT_MS = 2 * 600_000L

    /**
     * `setting get {key: offer_timeout}`'s answer as the ring's length in ms:
     * whole seconds within 10..600, as setting.tcl takes them, else the
     * default (unset, or a reply that is an error).
     */
    fun offerMs(reply: String): Long {
      val s = try {
        org.json.JSONObject(reply).opt("ok")?.toString()?.trim().orEmpty()
      } catch (_: org.json.JSONException) {
        ""
      }
      val v = s.toLongOrNull() ?: return RING_MAX_MS
      return if (v in 10..600) v * 1000 else RING_MAX_MS
    }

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
  /**
   * The system answered `call` (a headset, a car, a watch): the app's call
   * screen comes up as from the notification's Answer (CallNotifier:
   * MainActivity's ACTION_ANSWER, over the lock screen).
   */
  fun handOff(call: CallCoordinator.Ringing) {}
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

/**
 * The caller's call progress tones, played by the shell (CallsShell's
 * ToneGenerator on the voice-call stream: TONE_SUP_RINGTONE, CEPT 425 Hz 1 s
 * on 4 s off; TONE_SUP_BUSY, 425 Hz 0.5 s on 0.5 s off).
 */
interface CallTones {
  /** The ringback on (a call of ours goes out) or off. */
  fun ringback(on: Boolean)
  /** The busy tone, once: the peer declined our call, or was busy. */
  fun busy()

  companion object {
    val NONE = object : CallTones {
      override fun ringback(on: Boolean) {}
      override fun busy() {}
    }
  }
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
