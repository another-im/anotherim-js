package im.another.messenger

import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioManager
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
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

  @Test fun theRoutesAreTheCommunicationDevicesAndABluetoothHeadsetCanBePicked() {
    val audio = CallAudio(app)
    val bt = device(AudioDeviceInfo.TYPE_BLUETOOTH_SCO)
    shadowOf(am).setAvailableCommunicationDevices(
      listOf(device(AudioDeviceInfo.TYPE_BUILTIN_EARPIECE), device(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER), bt, device(AudioDeviceInfo.TYPE_TELEPHONY)),
    )
    assertEquals(listOf("earpiece", "speaker", "bluetooth"), audio.routes())
    assertEquals("bluetooth", audio.setRoute("bluetooth"))
    assertEquals(AudioDeviceInfo.TYPE_BLUETOOTH_SCO, am.communicationDevice!!.type)
    assertEquals("earpiece", audio.setRoute("earpiece"))
    assertEquals(AudioDeviceInfo.TYPE_BUILTIN_EARPIECE, am.communicationDevice!!.type)
    // Not there, or none: the automatic route, the Bluetooth headset.
    assertEquals("bluetooth", audio.setRoute("wired"))
    assertEquals("earpiece", audio.setRoute("earpiece"))
    assertEquals("bluetooth", audio.setRoute(""))
    assertEquals("earpiece", audio.setRoute("earpiece"))
    assertEquals("bluetooth", audio.setSpeaker(false))
  }

  private fun idle() = shadowOf(android.os.Looper.getMainLooper()).idle()

  @Test fun theAutomaticRouteIsABluetoothHeadsetWhenThereIsOneElseTheSystemsChoice() {
    assertEquals("bluetooth", CallAudio.automatic(listOf("earpiece", "speaker", "wired", "bluetooth")))
    assertEquals("", CallAudio.automatic(listOf("earpiece", "speaker", "wired")))
    assertEquals("", CallAudio.automatic(emptyList()))
  }

  // The system routes a call's sound to the earpiece (or a wired
  // headset) by itself, never to Bluetooth: the call asks for the headset.
  @Test fun aBluetoothHeadsetConnectedWhenTheCallBeginsTakesItsSound() {
    val audio = CallAudio(app)
    shadowOf(am).setAvailableCommunicationDevices(
      listOf(device(AudioDeviceInfo.TYPE_BUILTIN_EARPIECE), device(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER), device(AudioDeviceInfo.TYPE_BLUETOOTH_SCO)),
    )
    audio.begin()
    assertEquals(AudioDeviceInfo.TYPE_BLUETOOTH_SCO, am.communicationDevice!!.type)
    assertEquals("bluetooth", audio.route())
    assertEquals(listOf("earpiece", "speaker", "bluetooth"), audio.routes())
    // The page's pick holds while it is there.
    assertEquals("speaker", audio.setRoute("speaker"))
    idle()
    assertEquals("speaker", audio.route())
    audio.end()
    assertNull(am.communicationDevice)
  }

  @Test fun anLeAudioHeadsetTooAndAWiredOneIsLeftToTheSystem() {
    val audio = CallAudio(app)
    shadowOf(am).setAvailableCommunicationDevices(listOf(device(AudioDeviceInfo.TYPE_BUILTIN_EARPIECE), device(AudioDeviceInfo.TYPE_BLE_HEADSET)))
    audio.begin()
    assertEquals(AudioDeviceInfo.TYPE_BLE_HEADSET, am.communicationDevice!!.type)
    audio.end()
    shadowOf(am).setAvailableCommunicationDevices(listOf(device(AudioDeviceInfo.TYPE_BUILTIN_EARPIECE), device(AudioDeviceInfo.TYPE_WIRED_HEADSET)))
    audio.begin()
    assertNull(am.communicationDevice)
    audio.end()
  }

  @Test fun aHeadsetConnectedDuringTheCallTakesItAndItsGoingFallsBack() {
    val audio = CallAudio(app)
    val earpiece = device(AudioDeviceInfo.TYPE_BUILTIN_EARPIECE)
    val speaker = device(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER)
    shadowOf(am).setAvailableCommunicationDevices(listOf(earpiece, speaker))
    audio.begin()
    idle()
    assertNull(am.communicationDevice)
    assertEquals("speaker", audio.setSpeaker(true))
    // Paired and switched on mid-call: the headset takes the call, the speaker the page picked or not.
    val bt = device(AudioDeviceInfo.TYPE_BLUETOOTH_SCO)
    shadowOf(am).setAvailableCommunicationDevices(listOf(earpiece, speaker, bt))
    shadowOf(am).addOutputDevice(bt, true)
    idle()
    assertEquals(AudioDeviceInfo.TYPE_BLUETOOTH_SCO, am.communicationDevice!!.type)
    assertEquals(listOf("earpiece", "speaker", "bluetooth"), audio.routes())
    // Another device that is no headset changes nothing.
    assertEquals("earpiece", audio.setRoute("earpiece"))
    shadowOf(am).addOutputDevice(device(AudioDeviceInfo.TYPE_TELEPHONY), true)
    idle()
    assertEquals(AudioDeviceInfo.TYPE_BUILTIN_EARPIECE, am.communicationDevice!!.type)
    assertEquals("bluetooth", audio.setRoute("bluetooth"))
    // Switched off: the route picked is gone, the automatic one is back.
    shadowOf(am).setAvailableCommunicationDevices(listOf(earpiece, speaker))
    shadowOf(am).removeOutputDevice(bt, true)
    idle()
    assertNull(am.communicationDevice)
    assertEquals("earpiece", audio.route())
    assertEquals(listOf("earpiece", "speaker"), audio.routes())
    audio.end()
    // Over: a headset now routes nothing.
    shadowOf(am).setAvailableCommunicationDevices(listOf(earpiece, speaker, bt))
    shadowOf(am).addOutputDevice(bt, true)
    idle()
    assertNull(am.communicationDevice)
  }

  @Test fun theRouteIsReadAgainWhenTheCommunicationDeviceChanges() {
    // A Bluetooth headset's audio link comes up after it was asked for: the
    // system says so, and the route (here, the proximity lock) follows.
    val audio = CallAudio(app)
    shadowOf(am).setAvailableCommunicationDevices(listOf(device(AudioDeviceInfo.TYPE_BUILTIN_EARPIECE)))
    val pm = app.getSystemService(Context.POWER_SERVICE) as android.os.PowerManager
    shadowOf(pm).setIsWakeLockLevelSupported(android.os.PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, true)
    audio.begin()
    assertEquals(true, audio.proximityHeld)
    val bt = device(AudioDeviceInfo.TYPE_BLUETOOTH_SCO)
    shadowOf(am).setAvailableCommunicationDevices(listOf(device(AudioDeviceInfo.TYPE_BUILTIN_EARPIECE), bt))
    am.setCommunicationDevice(bt)
    shadowOf(am).callOnCommunicationDeviceChangedListeners(bt)
    idle()
    assertEquals("bluetooth", audio.route())
    assertEquals(false, audio.proximityHeld)
    audio.end()
  }

  @Config(sdk = [30])
  @Test fun beforeAndroid12ABluetoothHeadsetIsTakenWithSco() {
    val audio = CallAudio(app)
    shadowOf(app.packageManager).setSystemFeature("android.hardware.telephony", true)
    shadowOf(am).setIsBluetoothScoAvailableOffCall(true)
    shadowOf(am).addOutputDevice(device(AudioDeviceInfo.TYPE_BLUETOOTH_SCO), false)
    audio.begin()
    @Suppress("DEPRECATION")
    assertTrue(am.isBluetoothScoOn)
    assertEquals("bluetooth", audio.route())
    assertEquals("earpiece", audio.setRoute("earpiece"))
    @Suppress("DEPRECATION")
    assertFalse(am.isBluetoothScoOn)
    audio.end()
  }

  @Test fun theScreenGoesOffAtTheEarOnlyOnTheEarpieceOfAVoiceCall() {
    val audio = CallAudio(app)
    shadowOf(am).setAvailableCommunicationDevices(listOf(device(AudioDeviceInfo.TYPE_BUILTIN_EARPIECE), device(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER)))
    val pm = app.getSystemService(Context.POWER_SERVICE) as android.os.PowerManager
    shadowOf(pm).setIsWakeLockLevelSupported(android.os.PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, true)
    assertEquals(false, audio.proximityHeld)
    audio.begin()
    assertEquals(true, audio.proximityHeld)
    audio.setSpeaker(true)
    assertEquals(false, audio.proximityHeld)
    audio.setSpeaker(false)
    assertEquals(true, audio.proximityHeld)
    audio.setVideo(true)
    assertEquals(false, audio.proximityHeld)
    audio.setVideo(false)
    assertEquals(true, audio.proximityHeld)
    audio.end()
    assertEquals(false, audio.proximityHeld)
  }

  @Test fun anotherAppTakingTheAudioIsToldAndSoIsItsReturn() {
    val audio = CallAudio(app)
    val heard = ArrayList<Boolean>()
    audio.onFocus = { heard.add(it) }
    audio.begin()
    val listener = shadowOf(am).lastAudioFocusRequest.listener
    listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT)
    listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS)
    listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK)
    am.mode = AudioManager.MODE_NORMAL
    listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_GAIN)
    listener.onAudioFocusChange(AudioManager.AUDIOFOCUS_GAIN)
    assertEquals(listOf(true, false), heard)
    assertEquals(AudioManager.MODE_IN_COMMUNICATION, am.mode)
    audio.end()
  }

  /** The system's router (SystemCalls) as a test sets it. */
  private class Router : AudioRouter {
    var owning = true
    var current = "bluetooth"
    var available = listOf("earpiece", "speaker", "bluetooth")
    val asked = ArrayList<String>()
    override fun owns() = owning
    override fun route() = current
    override fun routes() = available
    override fun setRoute(route: String) {
      asked.add(route)
    }
  }

  @Test fun whileTelecomOwnsTheCallNoFocusOrModeIsAskedAndTheRouteIsItsEndpoints() {
    val audio = CallAudio(app)
    val router = Router()
    audio.router = router
    audio.begin()
    assertTrue(audio.active)
    assertNull(shadowOf(am).lastAudioFocusRequest)
    assertEquals(AudioManager.MODE_NORMAL, am.mode)
    assertEquals("bluetooth", audio.route())
    assertEquals(listOf("earpiece", "speaker", "bluetooth"), audio.routes())
    audio.setRoute("speaker")
    assertEquals(listOf("speaker"), router.asked)
    // Telecom dropped the call mid-way: the focus and the mode are taken here, as before.
    router.owning = false
    audio.ownerChanged()
    assertNotNull(shadowOf(am).lastAudioFocusRequest)
    assertEquals(AudioManager.MODE_IN_COMMUNICATION, am.mode)
    // And handed over again when Telecom has it back.
    router.owning = true
    audio.ownerChanged()
    assertEquals(shadowOf(am).lastAudioFocusRequest.audioFocusRequest, shadowOf(am).lastAbandonedAudioFocusRequest)
    audio.end()
    assertFalse(audio.active)
  }

  @Test fun aCallBegunBeforeTelecomHadItHandsTheAudioOverWhenItDoes() {
    val audio = CallAudio(app)
    val router = Router().apply { owning = false }
    audio.router = router
    audio.begin()
    val focus = shadowOf(am).lastAudioFocusRequest
    assertNotNull(focus)
    router.owning = true
    audio.ownerChanged()
    assertEquals(focus.audioFocusRequest, shadowOf(am).lastAbandonedAudioFocusRequest)
    assertEquals("bluetooth", audio.route())
    // Over before Telecom gave it up: nothing of ours left to give back.
    audio.end()
    // Told after the end: nothing happens.
    audio.ownerChanged()
    assertFalse(audio.active)
  }

  @Test fun theModeTakenBeforeTelecomHadTheCallIsGivenBackAtItsEnd() {
    val audio = CallAudio(app)
    val router = Router().apply { owning = false }
    audio.router = router
    audio.begin()
    assertEquals(AudioManager.MODE_IN_COMMUNICATION, am.mode)
    router.owning = true
    audio.ownerChanged()
    // Hung up from a headset: over with Telecom still the owner.
    audio.end()
    assertEquals(AudioManager.MODE_NORMAL, am.mode)
  }
}
