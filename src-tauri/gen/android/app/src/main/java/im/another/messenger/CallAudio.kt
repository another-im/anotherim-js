package im.another.messenger

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.util.Log

/**
 * A call's audio, for the time a call is up (CallNotifier.showOngoing to
 * hideOngoing, [CallService]'s life where the service runs): audio focus
 * for voice communication (music pauses, the ringtone of a message notice
 * ducks), the communication mode (the earpiece and the mic's voice path,
 * which libwebrtc's Java audio device leaves to the app), the route the
 * page picks (the bridge's callSpeaker and callSetRoute), and the proximity
 * sensor's screen-off while the sound is on the earpiece.
 *
 * - **Route**: `earpiece`, `speaker`, `wired` or `bluetooth`, reported to
 *   the page as `__anotherCallAudioRoute(route, routes)` whenever it is set,
 *   asked for or changes (a headset plugged in or paired), `routes` being
 *   the ones it can pick now ([routes]). From Android 12 a route is the
 *   communication device; before, the speakerphone and Bluetooth SCO flags.
 *   A route not set by the page is the automatic one ([automatic]): a
 *   Bluetooth headset when one is connected, else the system's (a wired
 *   headset, else the earpiece). The system never picks Bluetooth for a
 *   call by itself (AOSP's STRATEGY_PHONE leaves SCO and LE Audio to an
 *   explicit communication device), so it is asked for here, as a
 *   phone call has it: at the start, and when a headset connects during
 *   the call (which drops a route the page picked, the new headset taking
 *   the call); a route picked that goes away (the headset switched off)
 *   falls back to the automatic one. A Bluetooth headset's audio link comes
 *   up a moment after it is asked for, and the system says when
 *   (OnCommunicationDeviceChangedListener): the page is told then.
 *
 * - **Focus**: lost to another app's call (a GSM call ringing or answered),
 *   [onFocus] hears `true` and the coordinator puts the call on hold; given
 *   back, `false` and it resumes. A transient loss that may duck is a
 *   notification sound and changes nothing.
 *
 * - **The system's**: while Telecom holds the call that is up ([router],
 *   SystemCalls over core-telecom) it owns the focus, the mode and the route: no focus is asked
 *   and no mode set here, and the route is read from and asked of
 *   Telecom's endpoints. Should Telecom drop the call, this takes them
 *   back as above ([ownerChanged]).
 *
 * - **Proximity**: a PROXIMITY_SCREEN_OFF wake lock while the sound goes to
 *   the earpiece of a voice call, as a phone call has it, so a cheek does
 *   not press buttons; released on the speaker, a headset, the camera on,
 *   and at the end (waiting for the face to move away first).
 */
class CallAudio(private val context: Context) {
  private val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
  private val main = Handler(Looper.getMainLooper())
  private var focus: AudioFocusRequest? = null
  private var proximity: PowerManager.WakeLock? = null
  private var video = false
  private var lostFocus = false
  /** The communication mode is ours to give back: Telecom that took the call since does not reset it at the end. */
  private var moded = false
  private var watching: AudioDeviceCallback? = null
  private var following: AudioManager.OnCommunicationDeviceChangedListener? = null
  private var up = false
  /** The route the page picked for this call; "" while it is the automatic one ([automatic]). */
  private var picked = ""

  /** Told `true` when another app's call took the audio, `false` when it gave it back; on the main thread. */
  var onFocus: (Boolean) -> Unit = {}

  /** The system's call audio (SystemCalls), when it has a call; null: all of it is done here. */
  var router: AudioRouter? = null

  private val system: AudioRouter? get() = router?.takeIf { it.owns() }

  /** Whether a call's audio is set up now. */
  val active: Boolean get() = up

  fun begin() {
    if (up) return
    up = true
    picked = ""
    if (system == null) {
      take()
      apply()
    }
    watchDevices()
    report()
  }

  /** Focus and the communication mode, asked here: no system holds the call. */
  private fun take() {
    if (focus != null) return
    val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
      .setAudioAttributes(
        AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
          .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
          .build()
      )
      .setOnAudioFocusChangeListener({ change -> focusChanged(change) }, main)
      .build()
    am.requestAudioFocus(request)
    focus = request
    lostFocus = false
    am.mode = AudioManager.MODE_IN_COMMUNICATION
    moded = true
  }

  /** What [take] asked given back: the system took the call, or it is over. */
  private fun release() {
    val f = focus ?: return
    am.abandonAudioFocusRequest(f)
    focus = null
    lostFocus = false
    route("")
  }

  fun end() {
    if (!up) return
    up = false
    release()
    if (moded) am.mode = AudioManager.MODE_NORMAL
    moded = false
    watching?.let { runCatching { am.unregisterAudioDeviceCallback(it) } }
    watching = null
    if (Build.VERSION.SDK_INT >= 31) following?.let { runCatching { am.removeOnCommunicationDeviceChangedListener(it) } }
    following = null
    picked = ""
    video = false
    proximity(false)
  }

  /**
   * The system took the call's audio or gave it back (SystemCalls), or its
   * routes changed: hand over or take back, and tell the page.
   */
  fun ownerChanged() {
    if (!up) return
    if (system != null) {
      // Telecom sets the mode and the route for its call; the focus asked
      // here and a route set here go, so neither fights it.
      focus?.let {
        am.abandonAudioFocusRequest(it)
        route("")
      }
      focus = null
      lostFocus = false
    } else {
      val taking = focus == null
      take()
      if (taking) apply()
    }
    report()
  }

  /** The call shows video (ours or theirs): the screen is looked at, so no proximity screen-off. */
  fun setVideo(on: Boolean) {
    if (video == on) return
    video = on
    proximity(wantsProximity())
  }

  /** The speaker on or off; the route that resulted. Off is the automatic route: a headset, else the earpiece. */
  fun setSpeaker(on: Boolean): String = setRoute(if (on) "speaker" else "")

  /**
   * Send the sound to `route` (`earpiece`, `speaker`, `wired`, `bluetooth`;
   * "" for the automatic one), where it is one of [routes], else the
   * automatic one; the route that resulted.
   */
  fun setRoute(route: String): String {
    val s = system
    if (s != null) {
      s.setRoute(route)
    } else {
      picked = route
      apply()
    }
    return report()
  }

  /** Set the route this call should have now: the one picked while it is there, else the automatic one. */
  private fun apply() {
    val there = localRoutes()
    if (picked !in there) picked = ""
    route(picked.ifEmpty { automatic(there) })
  }

  @Suppress("DEPRECATION")
  private fun route(to: String) {
    if (Build.VERSION.SDK_INT >= 31) {
      val device = deviceFor(to)
      if (device != null) am.setCommunicationDevice(device) else am.clearCommunicationDevice()
      return
    }
    am.isSpeakerphoneOn = to == "speaker"
    if (to == "bluetooth") {
      runCatching { am.startBluetoothSco() }
      am.isBluetoothScoOn = true
    } else if (am.isBluetoothScoOn) {
      am.isBluetoothScoOn = false
      runCatching { am.stopBluetoothSco() }
    }
  }

  private fun deviceFor(route: String): AudioDeviceInfo? {
    if (Build.VERSION.SDK_INT < 31 || route.isEmpty()) return null
    return am.availableCommunicationDevices.firstOrNull { routeOf(it.type) == route }
  }

  /** Where the call's sound goes right now. */
  @Suppress("DEPRECATION")
  fun route(): String {
    system?.let { s -> return s.route().ifEmpty { "earpiece" } }
    if (Build.VERSION.SDK_INT >= 31) return am.communicationDevice?.let { routeOf(it.type).ifEmpty { null } } ?: "earpiece"
    return when {
      am.isSpeakerphoneOn -> "speaker"
      am.isBluetoothScoOn -> "bluetooth"
      am.isWiredHeadsetOn -> "wired"
      else -> "earpiece"
    }
  }

  /**
   * The routes there are to pick now, in the order a picker shows them:
   * the earpiece (where the phone has one), the speaker, a wired headset, a
   * Bluetooth one.
   */
  fun routes(): List<String> {
    system?.let { s -> return s.routes().ifEmpty { listOf(route()) } }
    return localRoutes()
  }

  /** [routes] as the audio manager has them, the system's call aside. */
  @Suppress("DEPRECATION")
  private fun localRoutes(): List<String> {
    val there = HashSet<String>()
    if (Build.VERSION.SDK_INT >= 31) {
      for (d in am.availableCommunicationDevices) there.add(routeOf(d.type))
    } else {
      there.add("speaker")
      if (context.packageManager.hasSystemFeature("android.hardware.telephony")) there.add("earpiece")
      if (am.isWiredHeadsetOn) there.add("wired")
      if (am.isBluetoothScoAvailableOffCall && am.getDevices(AudioManager.GET_DEVICES_OUTPUTS).any { routeOf(it.type) == "bluetooth" }) there.add("bluetooth")
    }
    there.add(route())
    there.remove("")
    return ROUTES.filter { it in there }
  }

  /** Tell the page the route and the choices, if it is there; the route. */
  fun report(): String {
    val r = route()
    MainActivity.page?.audioRoute(r, routes())
    proximity(wantsProximity())
    return r
  }

  // -- inside ------------------------------------------------------------------

  private fun focusChanged(change: Int) {
    when (change) {
      AudioManager.AUDIOFOCUS_LOSS, AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> {
        if (focus == null || lostFocus) return
        lostFocus = true
        onFocus(true)
      }
      AudioManager.AUDIOFOCUS_GAIN -> {
        if (!lostFocus) return
        lostFocus = false
        // The other call left the mode as it had it.
        if (focus != null) am.mode = AudioManager.MODE_IN_COMMUNICATION
        onFocus(false)
      }
    }
  }

  private fun watchDevices() {
    if (watching != null) return
    val cb = object : AudioDeviceCallback() {
      override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>?) {
        if (!up) return
        // A headset connected now takes the call, as on a phone call.
        if (added.orEmpty().any { routeOf(it.type) in HEADSETS }) picked = ""
        devicesChanged()
      }

      override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>?) {
        if (up) devicesChanged()
      }
    }
    runCatching { am.registerAudioDeviceCallback(cb, main) }.onSuccess { watching = cb }
    if (Build.VERSION.SDK_INT >= 31 && following == null) {
      val l = AudioManager.OnCommunicationDeviceChangedListener { if (up) report() }
      runCatching { am.addOnCommunicationDeviceChangedListener({ main.post(it) }, l) }.onSuccess { following = l }
    }
  }

  /** A device came or went: the route again, where it is set here, and the page told. */
  private fun devicesChanged() {
    if (system == null && focus != null) apply()
    report()
  }

  private fun wantsProximity(): Boolean = up && !video && route() == "earpiece"

  private fun proximity(on: Boolean) {
    val held = proximity?.isHeld == true
    if (on == held) return
    if (on) {
      val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
      if (!pm.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK)) return
      val lock = proximity ?: pm.newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "anotherim:call-proximity").also {
        it.setReferenceCounted(false)
        proximity = it
      }
      try {
        lock.acquire(PROXIMITY_MAX_MS)
      } catch (e: Exception) {
        Log.w(NativeCalls.TAG, "the proximity lock was refused: ${e.message}")
      }
    } else {
      runCatching { proximity?.release(PowerManager.RELEASE_FLAG_WAIT_FOR_NO_PROXIMITY) }
    }
  }

  /** Whether the proximity lock is held (tests). */
  internal val proximityHeld: Boolean get() = proximity?.isHeld == true

  companion object {
    /** Every route, in the picker's order. */
    val ROUTES = listOf("earpiece", "speaker", "wired", "bluetooth")

    /** The routes whose device, connected during a call, takes it. */
    val HEADSETS = setOf("wired", "bluetooth")

    /**
     * The route a call has when the page picked none, among `routes`: a
     * Bluetooth headset when one is there; else "", the system's own choice
     * (a wired headset, else the earpiece), which never is Bluetooth.
     */
    fun automatic(routes: Collection<String>): String = if ("bluetooth" in routes) "bluetooth" else ""

    /** A bound on the proximity lock, should an end never come: a long call's worth. */
    const val PROXIMITY_MAX_MS = 6 * 60 * 60 * 1000L

    fun routeOf(type: Int): String = when (type) {
      AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> "earpiece"
      AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> "speaker"
      AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, AudioDeviceInfo.TYPE_BLE_HEADSET,
      AudioDeviceInfo.TYPE_BLE_SPEAKER, AudioDeviceInfo.TYPE_HEARING_AID -> "bluetooth"
      AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_USB_HEADSET,
      AudioDeviceInfo.TYPE_USB_DEVICE -> "wired"
      else -> ""
    }
  }
}
