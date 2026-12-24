package im.another.messenger

/**
 * The app's calls as the system holds them: each call the coordinator has is added to Telecom through
 * core-telecom ([TelecomCalls]), so a Bluetooth headset's, a car's or a
 * watch's buttons answer and hang up, Android Auto and Wear show the call,
 * and the dialer offers hold and swap when a cellular call comes in. While
 * the system holds a call that is up, it owns the call's audio: focus, the
 * communication mode and the route, which [CallAudio] then asks for
 * through here ([AudioRouter]: Telecom's endpoints) instead of setting them
 * itself. Where the system will not take a call (an old or odd device,
 * Telecom busy with an emergency call), nothing changes: CallAudio keeps
 * doing it all, as before.
 *
 * Plain Kotlin over two small interfaces -- [Telecom] the system,
 * [SystemActions] the coordinator -- so src/test runs it with fakes. One
 * thread: the coordinator's (TelecomCalls posts the system's calls to it).
 * The CallStyle notices and the full-screen intent stay CallNotifier's:
 * core-telecom draws none.
 */
class SystemCalls(private val telecom: Telecom) : CallSystem, AudioRouter {
  /** The coordinator, for what the system asks; set once both are made (CallsShell). */
  var actions: SystemActions? = null

  /** Told when who owns the audio may have changed, and when the routes changed: CallAudio re-reads them. */
  var onAudio: () -> Unit = {}

  /**
   * Told with the call's key once the system holds it (its session is up and
   * not ended): CallsShell retries the ringing call's foreground service
   * there (RingService.retry), which a call in Telecom may start from the
   * background where the push alone could not (docs/android-calls.md).
   */
  var onReady: (String) -> Unit = {}

  private class Entry(val key: String, val incoming: Boolean, val video: Boolean) {
    var control: SystemCallControl? = null
    /** Answered, here or by the system: never answered twice. */
    var answered = false
    /** Ended, here or by the system: told once. */
    var cause: EndCause? = null
    val waiting = ArrayList<(SystemCallControl) -> Unit>()
    var current: Endpoint? = null
    var available: List<Endpoint> = emptyList()
  }

  /** The coordinator's thread changes it; the page's bridge thread reads the audio's owner from it ([owner]). */
  private val calls: MutableMap<String, Entry> = java.util.Collections.synchronizedMap(LinkedHashMap())

  // -- the coordinator's changes, to the system ------------------------------

  override fun added(key: String, acc: String, peer: String, video: Boolean, incoming: Boolean) {
    if (calls.containsKey(key)) return
    val e = Entry(key, incoming, video)
    calls[key] = e
    try {
      telecom.add(key, peer, incoming, video, events(e))
    } catch (x: Exception) {
      calls.remove(key)
    }
  }

  override fun answered(key: String, video: Boolean) {
    val e = calls[key] ?: return
    if (!e.incoming || e.answered) return
    e.answered = true
    run(e) { it.answer(video) }
  }

  override fun active(key: String) {
    val e = calls[key] ?: return
    // An incoming call is made active by its answer; one answered on the page is answered now.
    if (e.incoming) return answered(key, e.video)
    run(e) { it.setActive() }
  }

  override fun ended(key: String, cause: EndCause) {
    val e = calls.remove(key) ?: return
    if (e.cause != null) return
    e.cause = cause
    e.control?.disconnect(cause)
    onAudio()
  }

  private fun run(e: Entry, op: (SystemCallControl) -> Unit) {
    val c = e.control
    if (c != null) op(c) else e.waiting.add(op)
  }

  // -- the system's, to the coordinator --------------------------------------

  private fun events(e: Entry) = object : SystemCallEvents {
    override fun ready(control: SystemCallControl) {
      // Ended before the system had it: it goes as soon as it is there.
      e.cause?.let { return control.disconnect(it) }
      e.control = control
      val ops = e.waiting.toList()
      e.waiting.clear()
      for (op in ops) op(control)
      onAudio()
      onReady(e.key)
    }

    override fun failed() = gone()

    override fun gone() {
      if (calls[e.key] === e) calls.remove(e.key)
      e.control = null
      onAudio()
    }

    override fun answer() {
      if (e.cause != null) return
      e.answered = true
      actions?.answer(e.key)
    }

    override fun disconnect() {
      if (e.cause != null) return
      e.cause = EndCause.LOCAL
      if (calls[e.key] === e) calls.remove(e.key)
      actions?.systemDisconnect(e.key)
      onAudio()
    }

    override fun hold(on: Boolean) {
      if (e.cause == null) actions?.systemHold(e.key, on)
    }

    override fun endpoints(current: Endpoint?, available: List<Endpoint>) {
      e.current = current
      e.available = available
      if (owner() === e) onAudio()
    }

    override fun muted(on: Boolean) {
      if (e.cause == null) actions?.systemMuted(on)
    }
  }

  // -- the audio, while the system owns it -----------------------------------

  /** The call whose audio the system routes: the last one it holds that is up or being placed. */
  private fun owner(): Entry? = synchronized(calls) { calls.values.lastOrNull { it.control != null && it.cause == null && (!it.incoming || it.answered) } }

  override fun owns(): Boolean = owner() != null

  override fun route(): String = owner()?.current?.let { routeOf(it.type) } ?: ""

  override fun routes(): List<String> {
    val there = owner()?.available?.map { routeOf(it.type) }?.toSet() ?: return emptyList()
    return CallAudio.ROUTES.filter { it in there }
  }

  override fun setRoute(route: String) {
    val e = owner() ?: return
    val to = pick(e.available, route) ?: return
    e.control?.requestEndpoint(to)
  }

  companion object {
    /** core-telecom's CallEndpointCompat types, as CallAudio names the routes. */
    const val TYPE_EARPIECE = 1
    const val TYPE_BLUETOOTH = 2
    const val TYPE_WIRED_HEADSET = 3
    const val TYPE_SPEAKER = 4

    fun routeOf(type: Int): String = when (type) {
      TYPE_EARPIECE -> "earpiece"
      TYPE_BLUETOOTH -> "bluetooth"
      TYPE_WIRED_HEADSET -> "wired"
      TYPE_SPEAKER -> "speaker"
      else -> ""
    }

    /**
     * The endpoint for `route` among `available`; "" is the system's own
     * choice as CallAudio has it: a headset (Bluetooth, then wired) when
     * one is there, else the earpiece, else the speaker.
     */
    fun pick(available: List<Endpoint>, route: String): Endpoint? {
      if (route.isNotEmpty()) return available.firstOrNull { routeOf(it.type) == route }
      for (r in listOf("bluetooth", "wired", "earpiece", "speaker")) available.firstOrNull { routeOf(it.type) == r }?.let { return it }
      return null
    }
  }
}

/** An audio endpoint as the system names it: core-telecom's type, its name, its id. */
data class Endpoint(val type: Int, val name: String, val id: String)

/** Where the call's sound goes while the system owns it (SystemCalls); CallAudio's routes by name. */
interface AudioRouter {
  fun owns(): Boolean
  fun route(): String
  fun routes(): List<String>
  fun setRoute(route: String)
}

/** The system's call service: core-telecom's CallsManager in the app (TelecomCalls), a fake in the tests. */
interface Telecom {
  /** Add a call; `events` hears it ready (or failed) and every request the system makes of it, till it is gone. */
  fun add(key: String, peer: String, incoming: Boolean, video: Boolean, events: SystemCallEvents)
}

/** One call as the system holds it (core-telecom's CallControlScope). */
interface SystemCallControl {
  fun answer(video: Boolean)
  fun setActive()
  fun disconnect(cause: EndCause)
  fun requestEndpoint(endpoint: Endpoint)
}

/** What the system says of one call, on the coordinator's thread. */
interface SystemCallEvents {
  fun ready(control: SystemCallControl)
  fun failed()
  /** The session is over (addCall returned). */
  fun gone()
  /** onAnswer: a headset, a car, a watch answered. */
  fun answer()
  /** onDisconnect: hung up or declined from there. */
  fun disconnect()
  /** onSetInactive (`true`) and onSetActive (`false`). */
  fun hold(on: Boolean)
  fun endpoints(current: Endpoint?, available: List<Endpoint>)
  fun muted(on: Boolean)
}

/** The coordinator's side of what the system asks. */
interface SystemActions {
  fun answer(key: String)
  fun systemDisconnect(key: String)
  fun systemHold(key: String, on: Boolean)
  fun systemMuted(on: Boolean)
}
