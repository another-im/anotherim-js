package im.another.messenger

import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioManager
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.AudioDeviceInfoBuilder

/*
 * A call's audio (CallAudio): focus and the communication mode while the
 * call service lives, the speaker switch, and the route the page is told --
 * through the communication device from Android 12, the old speakerphone
 * flags before.
 */
@RunWith(RobolectricTestRunner::class)
class CallAudioTest {
  private val app get() = Robo.app
  private val am get() = app.getSystemService(Context.AUDIO_SERVICE) as AudioManager

  @Before fun setUp() = Robo.reset()

  private fun device(type: Int): AudioDeviceInfo = AudioDeviceInfoBuilder.newBuilder().setType(type).build()

  @Test fun aCallHoldsFocusInCommunicationModeAndGivesThemBackAfter() {
    val audio = CallAudio(app)
    audio.begin()
    assertEquals(AudioManager.MODE_IN_COMMUNICATION, am.mode)
    val focus = shadowOf(am).lastAudioFocusRequest
    assertNotNull(focus)
    assertEquals(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT, focus.durationHint)
    assertEquals(android.media.AudioAttributes.USAGE_VOICE_COMMUNICATION, focus.audioFocusRequest.audioAttributes.usage)
    // Once: a second begin asks for nothing more.
    audio.begin()
    assertEquals(focus.audioFocusRequest, shadowOf(am).lastAudioFocusRequest.audioFocusRequest)
    audio.end()
    assertEquals(AudioManager.MODE_NORMAL, am.mode)
    assertEquals(focus.audioFocusRequest, shadowOf(am).lastAbandonedAudioFocusRequest)
    // Ending again abandons nothing new.
    audio.end()
  }

  @Test fun theSpeakerIsTheCommunicationDeviceAndTheRouteSaysWhereTheSoundGoes() {
    val audio = CallAudio(app)
    val speaker = device(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER)
    shadowOf(am).setAvailableCommunicationDevices(listOf(device(AudioDeviceInfo.TYPE_BUILTIN_EARPIECE), speaker))
    assertEquals("earpiece", audio.route())
    assertEquals("speaker", audio.setSpeaker(true))
    assertEquals(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER, am.communicationDevice!!.type)
    assertEquals("earpiece", audio.setSpeaker(false))
    assertNull(am.communicationDevice)
    for ((type, word) in listOf(
      AudioDeviceInfo.TYPE_BLUETOOTH_SCO to "bluetooth",
      AudioDeviceInfo.TYPE_BLE_HEADSET to "bluetooth",
      AudioDeviceInfo.TYPE_HEARING_AID to "bluetooth",
      AudioDeviceInfo.TYPE_WIRED_HEADSET to "wired",
      AudioDeviceInfo.TYPE_USB_HEADSET to "wired",
      AudioDeviceInfo.TYPE_BUILTIN_EARPIECE to "earpiece",
    )) {
      val d = device(type)
      shadowOf(am).setAvailableCommunicationDevices(listOf(d))
      am.setCommunicationDevice(d)
      assertEquals(word, audio.route())
    }
  }

  @Test fun noSpeakerAmongTheDevicesLeavesTheRouteAsItWas() {
    val audio = CallAudio(app)
    shadowOf(am).setAvailableCommunicationDevices(listOf(device(AudioDeviceInfo.TYPE_BUILTIN_EARPIECE)))
    assertEquals("earpiece", audio.setSpeaker(true))
  }

  @Config(sdk = [30])
  @Test fun beforeAndroid12TheSpeakerphoneFlagsSayIt() {
    val audio = CallAudio(app)
    assertEquals("speaker", audio.setSpeaker(true))
    assertEquals(true, am.isSpeakerphoneOn)
    assertEquals("earpiece", audio.setSpeaker(false))
    am.isBluetoothScoOn = true
    assertEquals("bluetooth", audio.route())
    am.isBluetoothScoOn = false
    @Suppress("DEPRECATION")
    am.isWiredHeadsetOn = true
    assertEquals("wired", audio.route())
  }
}
