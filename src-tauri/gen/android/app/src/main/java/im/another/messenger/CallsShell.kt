package im.another.messenger

import android.content.Context
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import android.util.Log
import org.json.JSONObject
import java.util.concurrent.Executors

/**
 * The native call surface assembled for the app (docs/android-calls.md): one
 * [CallCoordinator] over the notifications ([CallNotifier]), the backend over
 * JNI ([NativeCalls]) and the main looper, plus the call's audio
 * ([CallAudio]). One per process, made by whichever entry runs first -- the
 * activity, the push service, a notification's button -- since each of them
 * may be the first thing the system starts.
 */
class CallsShell private constructor(context: Context) {
  val app: Context = context.applicationContext
  val audio = CallAudio(app)
  private val main = Handler(Looper.getMainLooper())
  private val requests = Executors.newSingleThreadExecutor { r -> Thread(r, "anotherim-calls") }

  /** The calls as Telecom holds them (core-telecom). */
  val system = SystemCalls(TelecomCalls(app) { run -> onMain(run) })

  val coordinator = CallCoordinator(
    CallNotifier(app),
    object : CallBackend {
      override fun accept(acc: String, sid: String) = send("calls", "accept", JSONObject().put("acc", acc).put("sid", sid))
      override fun behindLock() = DeviceLock.keyguardLocked(app)
      override fun cameraOff(acc: String, sid: String) = send("calls", "set_video", JSONObject().put("acc", acc).put("sid", sid).put("on", 0))
      override fun reject(acc: String, sid: String) = send("calls", "reject", JSONObject().put("acc", acc).put("sid", sid))
      override fun hangup(acc: String, sid: String) = send("calls", "hangup", JSONObject().put("acc", acc).put("sid", sid))
      override fun leaveGroup(acc: String, jid: String) = send("groupcall", "leave", JSONObject().put("acc", acc).put("jid", jid))
      override fun poke() = send("conn", "network_changed", JSONObject())
      override fun mute(on: Boolean, calls: List<Pair<String, String>>, refused: () -> Unit, done: () -> Unit) = setMuted(on, calls, refused, done)
      override fun liftSystemMute() {
        app.getSystemService(AudioManager::class.java)?.isMicrophoneMute = false
      }
      override fun hold(acc: String, sid: String, on: Boolean) =
        send("calls", "set_hold", JSONObject().put("acc", acc).put("sid", sid).put("on", on))
    },
    { ms, run ->
      val r = Runnable { run() }
      main.postDelayed(r, ms)
      ({ main.removeCallbacks(r) })
    },
    system = system,
    tones = ShellTones(),
  )

  /**
   * The caller's ringback and busy tone on the voice-call stream (what a
   * phone's dialler plays), through one ToneGenerator made when first
   * needed; a device that refuses one (ToneGenerator's constructor throws
   * where the audio service is busy) plays none, and the call goes on.
   */
  private class ShellTones : CallTones {
    private var gen: android.media.ToneGenerator? = null

    private fun generator(): android.media.ToneGenerator? {
      gen?.let { return it }
      return try {
        android.media.ToneGenerator(android.media.AudioManager.STREAM_VOICE_CALL, VOLUME).also { gen = it }
      } catch (e: RuntimeException) {
        Log.w(NativeCalls.TAG, "no call progress tone: ${e.message}")
        null
      }
    }

    override fun ringback(on: Boolean) {
      if (on) generator()?.startTone(android.media.ToneGenerator.TONE_SUP_RINGTONE) else gen?.stopTone()
    }

    override fun busy() {
      generator()?.startTone(android.media.ToneGenerator.TONE_SUP_BUSY, BUSY_MS)
    }

    companion object {
      /** ToneGenerator's 0..100. */
      const val VOLUME = 80
      /** Three of the busy tone's 1 s cycles. */
      const val BUSY_MS = 3000
    }
  }

  /** The microphone's gain before the notification's Mute set it to 0: what Unmute gives back. */
  @Volatile
  private var unmutedGain = 1.0

  init {
    // A new process rings nothing yet: a ring notice showing is an earlier one's, which nothing would end.
    CallNotifier.cancelOrphans(app)
    // Another app's call took the audio or gave it back: hold or resume.
    audio.onFocus = { lost -> coordinator.audioFocus(lost) }
    // What Telecom asks goes to the coordinator; while it holds the call that is up, it routes the audio.
    system.actions = object : SystemActions {
      // A headset's, a car's or a watch's Answer: as the notification's, the call screen with it.
      override fun answer(key: String) = coordinator.systemAnswer(key, DeviceLock.openBehindLock(app))
      override fun systemDisconnect(key: String) = coordinator.systemDisconnect(key)
      override fun systemHold(key: String, on: Boolean) = coordinator.systemHold(key, on)
      override fun systemMuted(on: Boolean) = coordinator.systemMuted(on)
    }
    audio.router = system
    system.onAudio = { audio.ownerChanged() }
    // In Telecom now: the ring's foreground service, if the system refused it before, may start.
    system.onReady = { key -> RingService.retry(app, key) }
  }

  /**
   * Mute as the page's Mute is with the backend's media (state/call-devices.ts):
   * the capture gain to 0, for every call, and back to what it was. The
   * page hears `audio <Volume>` and its Mute follows. The gain before is
   * kept in libtacky's settings while the mute stands ([MUTED_FROM]), by
   * whichever of the two muted, so the other gives back the same.
   *
   * libtacky keeps a mute of each call's own beside the gain (`calls
   * set_mute`, set by the page's Mute too), and such a call is silent
   * whatever the gain is: it goes with it, here as well, since the page may
   * be closed. Muting, the calls' own mutes go first and the gain after them,
   * and only then is the gain before written down, so nothing stands before
   * them; should the app die in between, an unmute goes to full gain.
   * Unmuting, the gain is last, and stays at 0 when none of the calls could
   * be unmuted. `done` once the microphone is off, `refused` when it stays as
   * it was.
   */
  private fun setMuted(muted: Boolean, calls: List<Pair<String, String>>, refused: () -> Unit, done: () -> Unit) {
    requests.execute {
      if (muted) {
        val told = calls.count { (acc, sid) -> setCallMute(acc, sid, true) } == calls.size
        val now = micGain()
        // With no call yet (a push's answered, its propose to come) there may be no backend to take it: said again at the accept.
        onMain(if (sendMicGain(0.0) || told) done else refused)
        if (now > 0) {
          unmutedGain = now
          setting(MUTED_FROM, now.toString())
        }
        return@execute
      }
      if (calls.isNotEmpty() && calls.count { (acc, sid) -> setCallMute(acc, sid, false) } == 0) {
        onMain(refused)
        return@execute
      }
      val now = micGain()
      val from = mutedFrom()
      if (from > 0) setting(MUTED_FROM, "")
      // Not muted any more (the page put it back as its call ended): left as it is.
      if (from > 0 || now <= 0) sendMicGain(if (from > 0) from else unmutedGain)
      onMain(done)
    }
  }

  /** `acc`'s call `sid` muted or not in libtacky, which tells the peer; whether it was taken. */
  private fun setCallMute(acc: String, sid: String, on: Boolean): Boolean {
    val args = JSONObject().put("acc", acc).put("sid", sid).put("media", "audio").put("on", if (on) 1 else 0)
    val reply = NativeCalls.requestOrError("calls", "set_mute", args.toString())
    if (!reply.contains("\"error\"")) return true
    Log.w(NativeCalls.TAG, "calls set_mute: $reply")
    return false
  }

  /**
   * A mute left by a run that ended in a muted call (a crash), before a call
   * this process takes with no window: put back, or the call would be silent
   * with nothing to tell. Not once a window was here: a group call of its
   * may be on, muted, which the coordinator does not know; the page looks to
   * the rest itself.
   */
  fun endLeftMute() {
    if (coordinator.muted || DeviceLock.hadActivity) return
    requests.execute {
      val from = mutedFrom()
      if (from <= 0 || micGain() > 0) return@execute
      setting(MUTED_FROM, "")
      sendMicGain(from)
      Log.i(NativeCalls.TAG, "the microphone was left muted by the last run: on again")
    }
  }

  private fun micGain(): Double =
    runCatching { JSONObject(NativeCalls.requestOrError("audio", "get_volume", JSONObject().put("kind", "capture").toString())).optDouble("ok", 1.0) }.getOrDefault(1.0)

  private fun mutedFrom(): Double =
    runCatching { JSONObject(NativeCalls.requestOrError("setting", "get", JSONObject().put("key", MUTED_FROM).toString())).optDouble("ok", 0.0) }.getOrDefault(0.0)

  private fun setting(key: String, value: String) {
    NativeCalls.requestOrError("setting", "set", JSONObject().put("key", key).put("value", value).toString())
  }

  /** The microphone's gain, for every call; whether it was taken. */
  private fun sendMicGain(gain: Double): Boolean {
    val reply = NativeCalls.requestOrError("audio", "set_volume", JSONObject().put("kind", "capture").put("volume", gain).toString())
    if (!reply.contains("\"error\"")) return true
    Log.w(NativeCalls.TAG, "audio set_volume: $reply")
    return false
  }

  /**
   * A request to the backend, off the main thread; the answer is logged and
   * nothing more. The call's state follows from the backend's events, which
   * reach the coordinator whatever the request answered.
   */
  private fun send(module: String, method: String, args: JSONObject) {
    requests.execute {
      val reply = NativeCalls.requestOrError(module, method, args.toString())
      if (reply.contains("\"error\"")) Log.w(NativeCalls.TAG, "$module $method: $reply")
    }
  }

  /**
   * libtacky's offer timeout (`offer_timeout`, the length of a call's ring)
   * read from the backend, off the main thread, for the coordinator's cap on
   * a ring here (CallCoordinator.ringMaxMs). Asked at each incoming call; a
   * backend not up yet answers an error and the default stands.
   */
  fun readOfferTimeout() {
    requests.execute {
      val ms = CallCoordinator.offerMs(NativeCalls.requestOrError("setting", "get", JSONObject().put("key", "offer_timeout").toString()))
      onMain { coordinator.ringMaxMs = ms }
    }
  }

  /** Run on the main thread: now when on it, else posted. */
  fun onMain(run: () -> Unit) {
    if (Looper.myLooper() == Looper.getMainLooper()) run() else main.post { run() }
  }

  companion object {
    /** The microphone's gain before a mute, while it stands (libtacky's setting; ui/src/state/call-devices.ts). */
    const val MUTED_FROM = "audio_input_muted_from"

    @Volatile
    private var instance: CallsShell? = null

    fun get(context: Context): CallsShell =
      instance ?: synchronized(this) { instance ?: CallsShell(context).also { instance = it } }

    /** The shell if an entry has made it; the backend's events before that have no app to go to. */
    fun current(): CallsShell? = instance
  }
}
