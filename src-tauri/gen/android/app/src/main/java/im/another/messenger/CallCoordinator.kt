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
 * - **A call the backend knows**, keyed by its account and sid ([callId]:
 *   two accounts of this device may share a sid, one calling the other): `calls <Incoming>`,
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
 *   says so (mod_apush's, [pushEnded]), when the backend turned the caller
 *   away as a stranger ([refused]), or after [PUSH_RING_MS] as missed.
 *   A push for a sid already over here rings nothing: FCM can land after
 *   the stream brought the propose and another device's answer.
 *
 * Beside them the group calls we are in (Muji, MatrixRTC, a voice channel),
 * by `groupcall <State>` ([groupState]): nothing rings and Telecom hears of
 * none; each has the ongoing notice with Leave, and the service that keeps
 * the microphone while the app is out of sight (GroupCallService), its own,
 * so a one-to-one call that comes and goes takes nothing from it.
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
   * SystemCalls, TelecomCalls),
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
   * self-managed Telecom call and its communication mode leave unheard.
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

  /**
   * A group call we are in, as its notice shows it; `startedAt` is 0 until we are in and while its media or server is
   * down, `firstAt` when we were in first, `name` "" until the page said it.
   */
  data class Group(val acc: String, val jid: String, val chat: String, val name: String, val video: Boolean, val startedAt: Long, val firstAt: Long = startedAt)

  private enum class Phase { RINGING, ANSWERING, CALLING, ACTIVE }

  private class Call(val sid: String, val acc: String, val peer: String, val video: Boolean, val incoming: Boolean, var phase: Phase) {
    var startedAt = 0L
    /** When it began ringing here (a push's ring counts), for [RING_MAX_MS]. */
    var ringFrom = 0L
    val key get() = ringKey(acc, peer)
    val id get() = callId(acc, sid)
  }

  /** A push's call, until the propose names its sid; `sid` is the push summary's (`id`), "" from an older server. */
  private class Expected(val acc: String, val peer: String, val sid: String, val since: Long) {
    var answered = false
    var declined = false
    var cancel: () -> Unit = {}
  }

  private val calls = LinkedHashMap<String, Call>()
  private val expected = LinkedHashMap<String, Expected>()

  /** The group calls we are in or joining, by [callId] of the account and the room, the last joined last. */
  private val groups = LinkedHashMap<String, Group>()

  /** The key of the call the system is answering now, until its screen is handed to the app ([systemAnswer]). */
  private var handOff: String? = null

  /**
   * The longest a call rings here: libtacky's `offer_timeout` (setting.tcl
   * tacky_offer_timeout_ms, the ring calls.tcl's RingMs times), which
   * CallsShell reads from the backend ([offerMs]); [RING_MAX_MS] until it has.
   */
  var ringMaxMs = RING_MAX_MS

  /** The calls ([callId]) the backend or a push said are over, and when: a push for one rings nothing ([OVER_KEPT_MS]). */
  private val over = LinkedHashMap<String, Long>()

  /** The pushes' calls ([callId]) declined whose propose had not come by the ring's end: declined when it does. */
  private val turnedDown = HashSet<String>()
  private val listeners = ArrayList<() -> Unit>()

  /** The callers ([ringKey]) the backend turned away as strangers, and when ([REFUSED_MS]). */
  private val refused = HashMap<String, Long>()

  /** The pushes' rings shown missed with no propose behind them, by [ringKey], and when ([refused] takes such a notice back). */
  private val missedPush = HashMap<String, Long>()

  /**
   * Our microphone muted, as the page or the notification's Mute last set
   * it. The backend's gain is process-wide (the page's mute is `audio
   * set_volume capture 0` too), so it is one flag for every call; it goes
   * back to off when the last call is over.
   */
  var muted = false
    private set

  /** [muted] as it is shown: a mute only once the microphone is off. */
  private var mutedShown = false

  /** Moves with each word on [muted]: a refusal that comes after a newer one says nothing. */
  private var muteSeq = 0

  /** The system mutes the microphone itself ([systemMuted]: a headset's or a car's button). */
  private var systemMute = false
  /** We took that mute off ([liftSystemMute]): the system's word of it is still to come. */
  private var systemMuteLifted = false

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
      if (value) groups.values.lastOrNull()?.let { ui.showGroup(it) }
    }

  // -- what the push says ----------------------------------------------------

  /**
   * A `voip` push for `acc` from `peer`: ring now, and wake the backend so
   * the propose comes. `sid` is the summary's call id, "" when it names none:
   * a call this app already has under it (answered, up), or one already over
   * here, rings nothing. Whether a ring is up for it now: false for a call
   * over or already taken here, for which no run need connect. `backendUp`:
   * a backend runs here, so the caller it turned away a moment ago
   * ([refused]) before this push landed is this call's.
   */
  fun pushRinging(acc: String, peer: String, sid: String = "", backendUp: Boolean = true): Boolean {
    val key = ringKey(acc, peer)
    if (backendUp && refused[key]?.let { now() - it <= REFUSED_MS } == true) return false
    if (calls.values.any { it.key == key && it.incoming && it.phase == Phase.RINGING }) return true
    if (expected.containsKey(key)) return true
    if (sid.isNotEmpty() && (calls.containsKey(callId(acc, sid)) || isOver(acc, sid))) return false
    val exp = Expected(acc, peer, sid, now())
    expected[key] = exp
    UnrungCalls.rang(sid)
    exp.cancel = scheduler.after(PUSH_RING_MS) { expire(key) }
    system.added(key, acc, peer, video = false, incoming = true)
    if (!inFront) ui.showIncoming(Ringing(key, acc, peer, false, ""))
    backend.poke()
    changed()
    return true
  }

  private fun expire(key: String) {
    val exp = expected.remove(key) ?: return
    noteOver(exp.acc, exp.sid)
    if (exp.declined && exp.sid.isNotEmpty()) turnedDown.add(callId(exp.acc, exp.sid))
    gone(key, if (exp.declined) EndCause.REJECTED else if (exp.answered) EndCause.REMOTE else EndCause.MISSED)
    // The answered push's screen goes, another live call's stays (or comes back).
    if (exp.answered) showOngoingOrNone()
    if (!exp.declined) missed(key, exp)
    changed()
  }

  private fun missed(key: String, exp: Expected) {
    val t = now()
    missedPush.entries.removeAll { t - it.value > REFUSED_MS }
    missedPush[key] = t
    ui.showMissed(exp.acc, exp.peer, exp.sid)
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
        calls[c.id] = c
        system.added(c.key, acc, peer, video, incoming = false)
        ui.showOngoing(ongoingOf(c))
      }
      "Active" -> {
        val c = calls[callId(acc, sid)] ?: return
        c.phase = Phase.ACTIVE
        if (c.startedAt == 0L) c.startedAt = now()
        // A cellular call answered while ours was connecting: ours comes up on hold, not over it.
        if (c.id in heldBySystem) backend.hold(c.acc, c.sid, true) else system.active(c.key)
        ui.hideIncoming(c.key)
        ui.showOngoing(ongoingOf(c))
      }
      "Ended", "Failed" -> {
        noteOver(acc, sid)
        val c = calls.remove(callId(acc, sid)) ?: return endExpected(acc, sid, outcome)
        if (name == "Ended" && !c.incoming && c.phase == Phase.CALLING && outcome == "declined") busyDue = true
        val missed = c.incoming && c.phase == Phase.RINGING && outcome == "missed"
        gone(c.key, if (missed) EndCause.MISSED else EndCause.REMOTE)
        showOngoingOrNone()
        if (missed) ui.showMissed(c.acc, c.peer, c.sid)
      }
      else -> return
    }
    changed()
  }

  /**
   * libtacky's `groupcall <State>`: in the call (`live`) or on the way into
   * it (`joining`), and out of it with any other phase. The service comes
   * with the first of them, while the app is still in front, as Android
   * wants of one that uses the microphone. `since` in ms, 0 while joining.
   */
  fun groupState(acc: String, jid: String, chat: String, phase: String, video: Boolean, since: Long) {
    if (jid.isEmpty()) return
    val id = callId(acc, jid)
    val was = groups[id]
    if (phase != "joining" && phase != "live") {
      if (groups.remove(id) != null) showGroupOrNone()
      return
    }
    // Video for good once it had any: out of sight the camera goes off and comes back.
    // Up again (its server joined anew, with a later `since`): the clock goes on from the first.
    val live = phase == "live"
    val firstAt = was?.firstAt?.takeIf { it > 0 } ?: if (live) since else 0
    val now = Group(acc, jid, chat, was?.name ?: "", video || was?.video == true, if (live) firstAt else 0, firstAt)
    if (now == was) return
    groups[id] = now
    showGroupOrNone()
  }

  /** The page's name for a group call it shows (a room's, a voice channel's). */
  fun groupNamed(acc: String, jid: String, name: String) {
    val id = callId(acc, jid)
    val was = groups[id] ?: return
    if (was.name == name) return
    groups[id] = was.copy(name = name)
    showGroupOrNone()
  }

  /** The notice's Leave. The notice goes with the backend's word that we are out, as the microphone does. */
  fun leaveGroup(acc: String, jid: String) = backend.leaveGroup(acc, jid)

  private fun showGroupOrNone() {
    val g = groups.values.lastOrNull()
    if (g != null) ui.showGroup(g) else ui.hideGroup()
  }

  private fun incoming(acc: String, sid: String, peer: String, video: Boolean) {
    // A propose for a call already over here (a `callend` push ended it, or
    // the backend's own <Ended>): offline storage handed it to a headless
    // run that connected after the answer elsewhere. Nothing rings, nothing
    // reaches Telecom; its late <Ended> finds no call and changes nothing.
    // One declined here meanwhile is still told so, or its caller rings out.
    if (isOver(acc, sid)) {
      if (turnedDown.remove(callId(acc, sid))) backend.reject(acc, sid)
      return
    }
    val c = Call(sid, acc, peer, video, incoming = true, phase = Phase.RINGING)
    calls[c.id] = c
    var exp = expected.remove(c.key)
    if (exp != null && exp.sid.isNotEmpty() && exp.sid != sid && (exp.answered || exp.declined)) {
      // Answer or Decline was pressed on the push of another call from the
      // same peer (the caller rang again): it is not this call's. The push's
      // call is over here (its declined Telecom entry is gone already), and
      // this one rings as new.
      exp.cancel()
      noteOver(exp.acc, exp.sid)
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
        calls.remove(c.id)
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
    if (calls[c.id] !== c || c.phase != Phase.RINGING) return
    // The offer timeout read since the ring began, and longer: what is left.
    val left = ringMaxMs - (now() - c.ringFrom)
    if (left > 0) {
      scheduler.after(left) { ringOut(c) }
      return
    }
    calls.remove(c.id)
    noteOver(c.acc, c.sid)
    gone(c.key, EndCause.MISSED)
    showOngoingOrNone()
    ui.showMissed(c.acc, c.peer, c.sid)
    changed()
  }

  /**
   * The backend ended `sid`, a call it never told of: a push rang for it,
   * and the archive says another device of ours took or declined it
   * (`other_device`) or the caller gave up (`missed`). The push's ring
   * goes; a missed call is shown unless Decline was pressed.
   */
  private fun endExpected(acc: String, sid: String, outcome: String) {
    val (key, exp) = expected.entries.firstOrNull { it.value.acc == acc && it.value.sid == sid }?.toPair() ?: return
    dropExpected(key, exp, missed = outcome == "missed")
  }

  private fun dropExpected(key: String, exp: Expected, missed: Boolean) {
    expected.remove(key)
    exp.cancel()
    gone(key, if (exp.declined) EndCause.REJECTED else if (missed) EndCause.MISSED else EndCause.REMOTE)
    if (exp.answered) showOngoingOrNone()
    if (missed && !exp.declined) missed(key, exp)
    changed()
  }

  /**
   * The backend turned `peer` away as a stranger (`message <Blocked>`
   * reason `stranger`): the ring a push of theirs started stops, and no
   * notice of the call stays, the missed one of a caller who gave up before
   * the backend had decided neither. The event names no call and, with the
   * messages open, comes for a message too: a call the backend itself told
   * of stands, and one it tells of after this rings.
   */
  fun refused(acc: String, peer: String) {
    val key = ringKey(acc, peer)
    val t = now()
    refused.entries.removeAll { t - it.value > REFUSED_MS }
    refused[key] = t
    if (missedPush.remove(key)?.let { t - it <= REFUSED_MS } == true) ui.hideMissed(acc, peer)
    expected[key]?.let { dropExpected(key, it, missed = false) }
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
    noteOver(acc, sid)
    val c = if (sid.isNotEmpty()) calls[callId(acc, sid)] else ringingCall(key)
    if (c != null) {
      if (!c.incoming || c.phase != Phase.RINGING) return
      calls.remove(c.id)
      noteOver(c.acc, c.sid)
      gone(c.key, if (retracted) EndCause.MISSED else EndCause.REMOTE)
      showOngoingOrNone()
      if (retracted) ui.showMissed(c.acc, c.peer, c.sid)
      changed()
      return
    }
    val exp = expected[key] ?: return
    if (sid.isNotEmpty() && exp.sid.isNotEmpty() && exp.sid != sid) return
    dropExpected(key, exp, missed = retracted)
  }

  /** Whether the call `sid` of `peer` was declined here on its push's ring, its propose still to come: no missed call to the person. */
  fun declinedHere(acc: String, peer: String, sid: String): Boolean =
    callId(acc, sid) in turnedDown || expected[ringKey(acc, peer)]?.let { it.declined && (it.sid.isEmpty() || it.sid == sid) } == true

  private fun noteOver(acc: String, sid: String) {
    if (sid.isEmpty()) return
    val t = now()
    over.entries.removeAll { t - it.value > OVER_KEPT_MS }
    over[callId(acc, sid)] = t
  }

  private fun isOver(acc: String, sid: String): Boolean = over[callId(acc, sid)]?.let { now() - it <= OVER_KEPT_MS } ?: false

  /**
   * The backend these calls were on is gone (a push's headless run
   * stopped), and no event will end them now: each ends here, a call still
   * ringing as missed, and its notifications go -- or the ringtone, which
   * loops until its notification goes, would ring on. A push's call that
   * waits for its propose stays: the app's own backend may still bring it.
   */
  fun backendGone() {
    if (groups.isNotEmpty()) {
      groups.clear()
      ui.hideGroup()
    }
    if (calls.isEmpty()) return
    val gone = calls.values.toList()
    calls.clear()
    for (c in gone) {
      system.ended(c.key, if (c.incoming && c.phase == Phase.RINGING) EndCause.MISSED else EndCause.REMOTE)
      ui.hideIncoming(c.key)
      if (c.incoming && c.phase == Phase.RINGING) ui.showMissed(c.acc, c.peer, c.sid)
    }
    showOngoingOrNone()
    changed()
  }

  // -- what the person does, on the native surface ---------------------------

  /** The calls ([ringKey]) answered behind the phone's lock with no picture of ours to go out ([answerBehindLock]), until accepted. */
  private val cameraKept = HashSet<String>()

  /**
   * [answer] on the native screen over a locked phone, which shows no
   * picture: our camera stays off (a video call goes on as sound) until the
   * page is in sight after the unlock.
   */
  fun answerBehindLock(key: String) {
    cameraKept.add(key)
    answer(key)
  }

  /** The call under `key` answered here and not over, as its screen shows it; null for none. */
  fun ongoing(key: String): Ongoing? =
    calls.values.lastOrNull { it.key == key && it.phase != Phase.RINGING }?.let { ongoingOf(it) }
      ?: expected[key]?.takeIf { it.answered }?.let { ongoingOf(it) }

  /** Answer the call ringing under `key`: the backend's, or the push's once its propose arrives. */
  fun answer(key: String) {
    val c = ringingCall(key)
    if (c != null) {
      accept(c)
      changed()
      return
    }
    val exp = expected[key] ?: return
    endOthers(key)
    exp.answered = true
    exp.declined = false
    system.answered(key, video = false)
    ui.hideIncoming(key)
    ui.showOngoing(ongoingOf(exp))
    changed()
  }

  private fun accept(c: Call) {
    endOthers(c.key, c)
    c.phase = Phase.ANSWERING
    // Before the accept: libtacky keeps the word for when the media comes, so the camera never opens.
    // Unlocked by now (a push's call, answered before its propose came): the page is in sight, and the camera with it.
    if (cameraKept.remove(c.key) && c.video && backend.behindLock()) {
      backend.cameraOff(c.acc, c.sid)
      ui.cameraAway(c.acc, c.sid)
    }
    backend.accept(c.acc, c.sid)
    // Muted while a push's call waited for its propose: no backend may have been up to take the word.
    if (muted) backend.mute(true, listOf(c.acc to c.sid))
    system.answered(c.key, c.video)
    ui.hideIncoming(c.key)
    ui.showOngoing(ongoingOf(c))
    ui.openCall(c.acc, c.sid, answered = true)
  }

  /**
   * One call at a time (the page's rule, state/one-call.ts): Answer on the
   * native surface while another call is up -- answered, ours going out or
   * up, on any account, or a push's answered before its propose came --
   * ends that call first, as the page's "Leave the current call?" does once
   * agreed: the Answer pressed is the agreement. Its ongoing notification
   * gives way to the answered call's; a call only ringing here is left to
   * ring. `keep` (under `key`) is the call being answered. A group call is
   * left too: the page, which would, may be asleep.
   */
  private fun endOthers(key: String, keep: Call? = null) {
    val others = calls.values.filter { it !== keep && it.phase != Phase.RINGING }
    for (o in others) {
      calls.remove(o.id)
      noteOver(o.acc, o.sid)
      backend.hangup(o.acc, o.sid)
      // A crossing call under the same key is the one answered now: its system entry stays.
      if (o.key != key) system.ended(o.key, EndCause.LOCAL)
    }
    for ((k, exp) in expected.entries.toList()) {
      if (k == key || !exp.answered) continue
      // A push's call answered and still waiting for its propose: declined when the propose comes.
      exp.answered = false
      exp.declined = true
      system.ended(k, EndCause.LOCAL)
    }
    for (g in groups.values) backend.leaveGroup(g.acc, g.jid)
    heldForFocus.retainAll(calls.keys)
    heldBySystem.retainAll(calls.keys)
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
  fun systemAnswer(key: String, behindLock: Boolean = false) {
    val r = ringing(key) ?: return answer(key)
    handOff = key
    if (behindLock) cameraKept.add(key)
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
    ui.openCall(c.acc, c.sid, answered = false)
  }

  /** Decline the call ringing under `key`; a push's is declined when its propose arrives. */
  fun decline(key: String) {
    val c = ringingCall(key)
    if (c != null) {
      calls.remove(c.id)
      backend.reject(c.acc, c.sid)
      gone(c.key, EndCause.REJECTED)
      showOngoingOrNone()
      changed()
      return
    }
    val exp = expected[key] ?: return
    exp.declined = true
    exp.answered = false
    gone(key, EndCause.REJECTED)
    // As a known call's decline: another live call keeps its screen.
    showOngoingOrNone()
    changed()
  }

  /** Hang up `acc`'s call `sid`, ours or answered; `acc` "" (an older notification's) is the first call under `sid`. */
  fun hangup(acc: String, sid: String) {
    val c = callOf(acc, sid) ?: return
    calls.remove(c.id)
    backend.hangup(c.acc, c.sid)
    gone(c.key, EndCause.LOCAL)
    showOngoingOrNone()
    changed()
  }
  /** [hangup] by sid alone: the first call under it. */
  fun hangup(sid: String) = hangup("", sid)


  /**
   * The notification's Mute: our microphone off, or back on. The backend is
   * told (its gain, which the page hears as `audio <Volume>` and shows on
   * its own Mute, and the own mute of every call we are in, which the gain
   * does not lift), and the ongoing notification follows. An unmute the
   * backend refuses leaves the microphone off, and shown so; a mute is
   * shown once the microphone is off, and not when it was refused.
   */
  fun setMuted(on: Boolean) {
    if (muted == on || (ongoingCall() == null && expected.values.none { it.answered })) return
    muted = on
    val seq = ++muteSeq
    if (!on) {
      liftSystemMute()
      mutedShown = false
      showOngoingOrNone()
      changed()
    }
    backend.mute(on, calls.values.filter { it.phase != Phase.RINGING }.map { it.acc to it.sid },
      refused = { if (seq == muteSeq) muteRefused(on) },
      done = { if (seq == muteSeq && on) showMuted() })
  }

  /** The backend left the microphone as it was: an unmute's stays off, a mute's on, unless the system holds it off (a headset). */
  private fun muteRefused(on: Boolean) {
    if (on && systemMute) return showMuted()
    if (ongoingCall() == null) return
    if (!on) return pageMuted(true)
    muted = false
    muteSeq++
    showOngoingOrNone()
    changed()
  }

  /** The microphone is off: said so, if a call is still on. */
  private fun showMuted() {
    if (!muted || mutedShown || !hasCalls()) return
    mutedShown = true
    showOngoingOrNone()
    changed()
  }

  /**
   * Our microphone on again by the page or the notification: a mute the
   * system holds goes too, or it would stay silent. The system's own word
   * of it, which comes later, is then no press ([systemMuted]).
   */
  private fun liftSystemMute() {
    if (!systemMute) return
    systemMute = false
    systemMuteLifted = true
    backend.liftSystemMute()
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
        if (c.phase == Phase.ACTIVE && heldForFocus.add(c.id)) backend.hold(c.acc, c.sid, true)
      }
    } else {
      for (id in heldForFocus) calls[id]?.let { backend.hold(it.acc, it.sid, false) }
      heldForFocus.clear()
    }
  }

  // -- what the page did -----------------------------------------------------

  /** The page muted or unmuted our microphone: the notification's Mute follows. */
  fun pageMuted(on: Boolean) {
    if (muted == on && mutedShown == on) return
    muted = on
    mutedShown = on
    muteSeq++
    if (!on) liftSystemMute()
    if (ongoingCall() != null) showOngoingOrNone()
    changed()
  }

  /** The page answered `acc`'s `sid` itself (its dialog, after its own one-call rule): the ringing is over, the call is being set up. `acc` "" is an older page's. */
  fun pageAccepted(acc: String, sid: String) {
    val c = callOf(acc, sid) ?: return
    if (c.phase != Phase.RINGING) return
    c.phase = Phase.ANSWERING
    system.answered(c.key, c.video)
    ui.hideIncoming(c.key)
    ui.showOngoing(ongoingOf(c))
    changed()
  }
  /** [pageAccepted] by sid alone (an older page's `callAccepted(sid)`). */
  fun pageAccepted(sid: String) = pageAccepted("", sid)


  // -- what the system asks (Telecom: a headset, a car, a watch, the dialer) --

  /**
   * The system ends the call under `key`: one ringing is declined (a push's
   * when its propose comes), one up is hung up, a push's answered before
   * its propose came is given up.
   */
  fun systemDisconnect(key: String) {
    if (ringing(key) != null) return decline(key)
    calls.values.lastOrNull { it.key == key }?.let { return hangup(it.acc, it.sid) }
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
    val c = calls.values.lastOrNull { it.key == key && it.phase != Phase.RINGING } ?: return
    val changed = if (on) heldBySystem.add(c.id) else heldBySystem.remove(c.id)
    // One not up yet is held as it comes up (backendEvent's Active).
    if (changed && c.phase == Phase.ACTIVE) backend.hold(c.acc, c.sid, on)
  }

  /** The system's mute (a headset's, a car's or a watch's button): as the notification's Mute. */
  fun systemMuted(on: Boolean) {
    val ours = systemMuteLifted && !on
    systemMuteLifted = false
    if (ours) return
    systemMute = on
    setMuted(on)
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

  /** Whether anything is ringing, up, or expected. */
  fun hasCalls(): Boolean = calls.isNotEmpty() || expected.isNotEmpty()

  /** Whether calls only ring here: none answered or placed, no group call. False with no call at all. */
  fun onlyRings(): Boolean = calls.isNotEmpty() && calls.values.all { it.phase == Phase.RINGING } && groups.isEmpty()

  /** The key of a call that is up here, `but` aside: the one another call's ring took the screen from. */
  fun upBeside(but: String): String? =
    calls.values.lastOrNull { it.phase != Phase.RINGING && it.key != but }?.key
      ?: expected.entries.lastOrNull { it.key != but && it.value.answered }?.key

  /** Whether a call is answered here or placed, and not over: one only ringing is not. */
  fun inCall(): Boolean = calls.values.any { it.phase != Phase.RINGING }

  /** Told after every change, on the coordinator's thread. */
  fun addListener(fn: () -> Unit) {
    listeners.add(fn)
  }

  fun removeListener(fn: () -> Unit) {
    listeners.remove(fn)
  }

  // -- inside ----------------------------------------------------------------

  private fun callOf(acc: String, sid: String): Call? =
    if (acc.isEmpty()) calls.values.firstOrNull { it.sid == sid } else calls[callId(acc, sid)]

  private fun ringingCall(key: String): Call? = calls.values.firstOrNull { it.key == key && it.incoming && it.phase == Phase.RINGING }

  private fun ongoingCall(): Call? = calls.values.lastOrNull { it.phase != Phase.RINGING }

  private fun ringingOf(c: Call) = Ringing(c.key, c.acc, c.peer, c.video, c.sid)

  private fun ongoingOf(c: Call) = Ongoing(c.sid, c.acc, c.peer, c.video, c.incoming, c.phase == Phase.ACTIVE, c.startedAt, mutedShown)

  /** A push's call answered before its propose came: "Connecting…". */
  private fun ongoingOf(e: Expected) = Ongoing("", e.acc, e.peer, false, incoming = true, connected = false, startedAt = 0, muted = mutedShown)

  /**
   * A call under `key` is over and out of [calls] or [expected]: its system
   * entry and its ring go, but for what a call that crossed it still has
   * under the same key, a push's too (the two rang each other, issue #279).
   */
  private fun gone(key: String, cause: EndCause) {
    cameraKept.remove(key)
    if (calls.values.none { it.key == key } && expected[key]?.declined != false) system.ended(key, cause)
    if (ringing(key) == null) ui.hideIncoming(key)
  }

  private fun showOngoingOrNone() {
    heldForFocus.retainAll(calls.keys)
    heldBySystem.retainAll(calls.keys)
    val c = ongoingCall()
    val waiting = expected.values.firstOrNull { it.answered }
    if (c != null) ui.showOngoing(ongoingOf(c))
    else if (waiting != null) ui.showOngoing(ongoingOf(waiting))
    else {
      // The microphone's gain is the process's: the next call does not start muted.
      if (muted) backend.mute(false)
      muted = false
      mutedShown = false
      muteSeq++
      // The system's mute ends with its call.
      systemMute = false
      systemMuteLifted = false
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

    /** How long a caller turned away stays so for a push landing late: a push's ring. */
    const val REFUSED_MS = PUSH_RING_MS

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

    /** A call's own key: its account and sid (the page's `callKey`), for two accounts here may share a sid. */
    fun callId(acc: String, sid: String): String = "$acc\u001f$sid"
  }
}

/** The notifications and the screen: what the coordinator shows. */
interface CallUi {
  fun showIncoming(call: CallCoordinator.Ringing)
  fun hideIncoming(key: String)
  fun showOngoing(call: CallCoordinator.Ongoing)
  fun hideOngoing()
  /** The group call we are in: its notice, and the service that keeps its microphone. */
  fun showGroup(call: CallCoordinator.Group) {}
  /** In no group call any more. */
  fun hideGroup() {}
  fun showMissed(acc: String, peer: String, sid: String)
  /** The missed call's notice of `peer` goes: the backend turned them away. */
  fun hideMissed(acc: String, peer: String) {}
  /** The call was answered here: the app shows its call screen. */
  fun openCall(sid: String)

  /**
   * Show `acc`'s call `sid`; `answered`: just answered on the native
   * surface, so the page ends its own other calls (a group call it holds,
   * one it is placing) as its one-call rule would have.
   */
  fun openCall(acc: String, sid: String, answered: Boolean) = openCall(sid)
  /** `acc`'s video call `sid` was answered with our camera off (behind the lock): the page turns it on once in sight. */
  fun cameraAway(acc: String, sid: String) {}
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
  /** Whether the phone is still locked: a call answered behind the lock may be accepted only later. */
  fun behindLock(): Boolean = true
  /** Our camera off in this call (`calls set_video`), said before its media comes too. */
  fun cameraOff(acc: String, sid: String) {}
  fun reject(acc: String, sid: String)
  fun hangup(acc: String, sid: String)
  /** Out of the group call held in `jid` (`groupcall leave`). */
  fun leaveGroup(acc: String, jid: String) {}
  /** A push rang: a hibernated stream dials now (`conn network_changed`). */
  fun poke()
  /**
   * Our microphone off or on again, for every call (`audio set_volume
   * capture`), with the own mute of each of `calls` (acc, sid: `calls
   * set_mute`), which the peer hears of. On the main thread, one of the two:
   * `done` once it is so, `refused` when it is still as it was.
   */
  fun mute(on: Boolean, calls: List<Pair<String, String>> = emptyList(), refused: () -> Unit = {}, done: () -> Unit = {}) {}
  /** The system's own mute of the microphone off (AudioManager). */
  fun liftSystemMute() {}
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
