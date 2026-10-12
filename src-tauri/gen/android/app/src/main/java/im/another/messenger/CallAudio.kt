package im.another.messenger

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build

/**
 * A call's audio, for the time [CallService] lives: audio focus for voice
 * communication (music pauses, the ringtone of a message notice ducks), the
 * communication mode (the earpiece and the mic's voice path, which
 * libwebrtc's Java audio device leaves to the app), and the speaker switch
 * the page asks for (the bridge's callSpeaker). The route is reported to the
 * page as `__anotherCallAudioRoute(route)` whenever it is set or asked for:
 * `earpiece`, `speaker`, `wired` or `bluetooth`.
 *
 * Bluetooth is only reported, not driven: choosing a headset and following
 * the system's audio routing as cellular calls do is Telecom's work, the
 * follow-up docs/android-calls.md describes.
 */
class CallAudio(private val context: Context) {
  private val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
  private var focus: AudioFocusRequest? = null

  fun begin() {
    if (focus != null) return
    val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
      .setAudioAttributes(
        AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
          .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
          .build()
      )
      .setOnAudioFocusChangeListener { }
      .build()
    am.requestAudioFocus(request)
    focus = request
    am.mode = AudioManager.MODE_IN_COMMUNICATION
    report()
  }

  fun end() {
    focus?.let { am.abandonAudioFocusRequest(it) }
    focus = null
    route(false)
    am.mode = AudioManager.MODE_NORMAL
  }

  /** The speaker on or off; the route that resulted. */
  fun setSpeaker(on: Boolean): String {
    route(on)
    return report()
  }

  @Suppress("DEPRECATION")
  private fun route(speaker: Boolean) {
    if (Build.VERSION.SDK_INT >= 31) {
      if (speaker) {
        am.availableCommunicationDevices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }?.let { am.setCommunicationDevice(it) }
      } else {
        am.clearCommunicationDevice()
      }
    } else {
      am.isSpeakerphoneOn = speaker
    }
  }

  /** Where the call's sound goes right now. */
  @Suppress("DEPRECATION")
  fun route(): String {
    if (Build.VERSION.SDK_INT >= 31) {
      return when (am.communicationDevice?.type) {
        AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> "speaker"
        AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_BLE_HEADSET, AudioDeviceInfo.TYPE_BLE_SPEAKER, AudioDeviceInfo.TYPE_HEARING_AID -> "bluetooth"
        AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_USB_DEVICE -> "wired"
        else -> "earpiece"
      }
    }
    return when {
      am.isSpeakerphoneOn -> "speaker"
      am.isBluetoothScoOn -> "bluetooth"
      am.isWiredHeadsetOn -> "wired"
      else -> "earpiece"
    }
  }

  /** Tell the page the route, if it is there; the route. */
  fun report(): String {
    val r = route()
    MainActivity.page?.audioRoute(r)
    return r
  }
}
