package im.another.messenger

import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import im.another.messenger.KeyboardTouchpad.Device
import im.another.messenger.KeyboardTouchpad.Verdict
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/*
 * KeyboardTouchpad: the keyboard's pad (the BlackBerry KEY2's) is dropped
 * while the person types, the touchscreen never; by source x time since the
 * last key x the switch, and only where a pad is present.
 */
@RunWith(RobolectricTestRunner::class)
class KeyboardTouchpadTest {
  private var now = 1_000_000L
  private val guard = KeyboardTouchpad { now }

  private val screen = Device(1, "synaptics_dsx", InputDevice.SOURCE_TOUCHSCREEN, virtual = false, alphabetic = false)
  private val keys = Device(2, "bbry_keyboard", InputDevice.SOURCE_KEYBOARD, virtual = false, alphabetic = true)
  private val pad = Device(3, "bbry_keyboard_touch", InputDevice.SOURCE_TOUCHPAD, virtual = false, alphabetic = false)
  private val virtualKeys = Device(-1, "Virtual", InputDevice.SOURCE_KEYBOARD or InputDevice.SOURCE_TOUCHPAD, virtual = true, alphabetic = true)

  private fun withPad() = guard.refresh(listOf(screen, keys, pad, virtualKeys))

  private fun typeKey() = guard.key(InputDevice.SOURCE_KEYBOARD, virtual = false, keyCode = KeyEvent.KEYCODE_A)

  // -- detection ---------------------------------------------------------------

  @Test fun theTouchpadIsAPadTheScreenAndTheKeysAreNot() {
    assertTrue(KeyboardTouchpad.isPad(pad))
    assertFalse(KeyboardTouchpad.isPad(screen))
    assertFalse(KeyboardTouchpad.isPad(keys))
    assertFalse(KeyboardTouchpad.isPad(virtualKeys))
  }

  @Test fun aPadARomExposesAsATouchscreenNamedForTheKeyboardIsAPad() {
    assertTrue(KeyboardTouchpad.isPad(Device(4, "BlackBerry Keyboard Touch", InputDevice.SOURCE_TOUCHSCREEN, false, false)))
    assertTrue(KeyboardTouchpad.isPad(Device(5, "mtp_kbd", InputDevice.SOURCE_MOUSE, false, false)))
  }

  @Test fun aBuiltInKeyboardThatAlsoPointsIsAPad() {
    assertTrue(KeyboardTouchpad.isPad(Device(6, "bbry_keyboard", InputDevice.SOURCE_KEYBOARD or InputDevice.SOURCE_MOUSE, false, true)))
  }

  @Test fun anExternalKeyboardWithATouchpadIsNoPad() {
    assertFalse(KeyboardTouchpad.isPad(Device(6, "Logitech K400", InputDevice.SOURCE_KEYBOARD or InputDevice.SOURCE_MOUSE, false, true, external = true)))
    assertFalse(KeyboardTouchpad.isPad(Device(8, "Logitech Keyboard Touch", InputDevice.SOURCE_TOUCHPAD, false, false, external = true)))
  }

  @Test fun aPlainMouseIsNoPad() {
    assertFalse(KeyboardTouchpad.isPad(Device(7, "USB Optical Mouse", InputDevice.SOURCE_MOUSE, false, false)))
  }

  @Test fun presentOnlyWithAPad() {
    guard.refresh(listOf(screen, keys, virtualKeys))
    assertFalse(guard.present)
    withPad()
    assertTrue(guard.present)
    assertEquals(setOf(3), guard.pads)
  }

  // -- the pure parts ----------------------------------------------------------

  @Test fun typingIsAKeyInTheLastSecondAndAHalfOnly() {
    assertTrue(KeyboardTouchpad.typing(0))
    assertTrue(KeyboardTouchpad.typing(KeyboardTouchpad.TYPING_MS))
    assertFalse(KeyboardTouchpad.typing(KeyboardTouchpad.TYPING_MS + 1))
    assertFalse(KeyboardTouchpad.typing(60_000))
  }

  @Test fun foreignIsEverythingPointerLikeButTheScreen() {
    assertFalse(KeyboardTouchpad.foreign(InputDevice.SOURCE_TOUCHSCREEN, false))
    assertFalse(KeyboardTouchpad.foreign(InputDevice.SOURCE_STYLUS, false))
    assertTrue(KeyboardTouchpad.foreign(InputDevice.SOURCE_TOUCHPAD, false))
    assertTrue(KeyboardTouchpad.foreign(InputDevice.SOURCE_MOUSE, false))
    assertTrue(KeyboardTouchpad.foreign(InputDevice.SOURCE_TRACKBALL, false))
    assertFalse(KeyboardTouchpad.foreign(InputDevice.SOURCE_JOYSTICK, false))
    // A pad that says it is a touchscreen is still the pad.
    assertTrue(KeyboardTouchpad.foreign(InputDevice.SOURCE_TOUCHSCREEN, true))
  }

  @Test fun volumeBackAndVirtualKeysAreNotTyping() {
    assertTrue(KeyboardTouchpad.typingKey(InputDevice.SOURCE_KEYBOARD, false, KeyEvent.KEYCODE_SPACE))
    assertFalse(KeyboardTouchpad.typingKey(InputDevice.SOURCE_KEYBOARD, false, KeyEvent.KEYCODE_VOLUME_DOWN))
    assertFalse(KeyboardTouchpad.typingKey(InputDevice.SOURCE_KEYBOARD, false, KeyEvent.KEYCODE_BACK))
    assertFalse(KeyboardTouchpad.typingKey(InputDevice.SOURCE_KEYBOARD, true, KeyEvent.KEYCODE_A))
    assertFalse(KeyboardTouchpad.typingKey(InputDevice.SOURCE_DPAD, false, KeyEvent.KEYCODE_A))
  }

  // -- the verdict: source x time since the key x the switch --------------------

  private fun scroll(source: Int = InputDevice.SOURCE_MOUSE, device: Int = 3) = guard.motion(MotionEvent.ACTION_SCROLL, source, device)

  @Test fun thePadsScrollIsDroppedRightAfterAKeyAndPassesLater() {
    withPad()
    typeKey()
    now += 200
    assertEquals(Verdict.DROP, scroll())
    assertEquals(Verdict.DROP, scroll(InputDevice.SOURCE_TOUCHPAD))
    now += KeyboardTouchpad.TYPING_MS
    assertEquals(Verdict.PASS, scroll())
  }

  @Test fun theTouchscreenAlwaysPasses() {
    withPad()
    typeKey()
    assertEquals(Verdict.PASS, guard.motion(MotionEvent.ACTION_DOWN, InputDevice.SOURCE_TOUCHSCREEN, 1))
    assertEquals(Verdict.PASS, guard.motion(MotionEvent.ACTION_MOVE, InputDevice.SOURCE_TOUCHSCREEN, 1))
    assertEquals(Verdict.PASS, guard.motion(MotionEvent.ACTION_UP, InputDevice.SOURCE_TOUCHSCREEN, 1))
  }

  @Test fun switchedOffNothingIsDropped() {
    withPad()
    guard.enabled = false
    typeKey()
    assertEquals(Verdict.PASS, scroll())
  }

  @Test fun withoutAPadNothingIsDropped() {
    guard.refresh(listOf(screen, keys))
    typeKey()
    // A real mouse's wheel on a phone without a keyboard pad: untouched.
    assertEquals(Verdict.PASS, scroll(device = 9))
  }

  @Test fun noKeyForAWhileThePadScrollsThoughAFieldMayBeFocused() {
    withPad()
    typeKey()
    now += KeyboardTouchpad.TYPING_MS + 1
    assertEquals(Verdict.PASS, scroll())
  }

  @Test fun aPadsClickPassesWhileTyping() {
    withPad()
    typeKey()
    val primary = MotionEvent.BUTTON_PRIMARY
    assertEquals(Verdict.PASS, guard.motion(MotionEvent.ACTION_DOWN, InputDevice.SOURCE_MOUSE, 3, primary))
    assertEquals(Verdict.PASS, guard.motion(MotionEvent.ACTION_BUTTON_PRESS, InputDevice.SOURCE_MOUSE, 3, primary))
    assertEquals(Verdict.PASS, guard.motion(MotionEvent.ACTION_MOVE, InputDevice.SOURCE_MOUSE, 3, primary))
    assertEquals(Verdict.PASS, guard.motion(MotionEvent.ACTION_BUTTON_RELEASE, InputDevice.SOURCE_MOUSE, 3))
    assertEquals(Verdict.PASS, guard.motion(MotionEvent.ACTION_UP, InputDevice.SOURCE_MOUSE, 3))
    // The click over, the pad's scroll is still kept away.
    assertEquals(Verdict.DROP, scroll())
    assertEquals(Verdict.DROP, guard.motion(MotionEvent.ACTION_DOWN, InputDevice.SOURCE_TOUCHPAD, 3))
  }

  @Test fun textTypedThroughTheImeCountsAsAKey() {
    withPad()
    guard.typed()
    assertEquals(Verdict.DROP, scroll())
  }

  @Test fun aDroppedGestureStaysDroppedToItsEnd() {
    withPad()
    typeKey()
    assertEquals(Verdict.DROP, guard.motion(MotionEvent.ACTION_DOWN, InputDevice.SOURCE_TOUCHPAD, 3))
    now += 5_000 // no longer typing
    assertEquals(Verdict.DROP, guard.motion(MotionEvent.ACTION_MOVE, InputDevice.SOURCE_TOUCHPAD, 3))
    assertEquals(Verdict.DROP, guard.motion(MotionEvent.ACTION_UP, InputDevice.SOURCE_TOUCHPAD, 3))
    assertEquals(Verdict.PASS, guard.motion(MotionEvent.ACTION_DOWN, InputDevice.SOURCE_TOUCHPAD, 3))
  }

  @Test fun aGestureUnderWayWhenTypingStartsIsCancelledThenDropped() {
    withPad()
    assertEquals(Verdict.PASS, guard.motion(MotionEvent.ACTION_DOWN, InputDevice.SOURCE_TOUCHPAD, 3))
    typeKey()
    assertEquals(Verdict.CANCEL, guard.motion(MotionEvent.ACTION_MOVE, InputDevice.SOURCE_TOUCHPAD, 3))
    assertEquals(Verdict.DROP, guard.motion(MotionEvent.ACTION_MOVE, InputDevice.SOURCE_TOUCHPAD, 3))
    assertEquals(Verdict.DROP, guard.motion(MotionEvent.ACTION_UP, InputDevice.SOURCE_TOUCHPAD, 3))
  }

  @Test fun aHoverIsJudgedEventByEventNeverHeldToAnExit() {
    withPad()
    typeKey()
    assertEquals(Verdict.DROP, guard.motion(MotionEvent.ACTION_HOVER_ENTER, InputDevice.SOURCE_MOUSE, 3))
    now += 5_000
    assertEquals(Verdict.PASS, guard.motion(MotionEvent.ACTION_HOVER_MOVE, InputDevice.SOURCE_MOUSE, 3))
  }

  @Test fun aPadThatCallsItselfATouchscreenIsDroppedByItsDevice() {
    guard.refresh(listOf(screen, Device(4, "keyboard_touch", InputDevice.SOURCE_TOUCHSCREEN, false, false)))
    typeKey()
    assertEquals(Verdict.DROP, guard.motion(MotionEvent.ACTION_DOWN, InputDevice.SOURCE_TOUCHSCREEN, 4))
    assertEquals(Verdict.PASS, guard.motion(MotionEvent.ACTION_DOWN, InputDevice.SOURCE_TOUCHSCREEN, 1))
  }

  @Test fun aRealMotionEventGoesThroughTheSameVerdict() {
    withPad()
    typeKey()
    val ev = MotionEvent.obtain(now, now, MotionEvent.ACTION_SCROLL, 0f, 0f, 0)
    ev.source = InputDevice.SOURCE_MOUSE
    assertEquals(Verdict.DROP, guard.motion(ev.actionMasked, ev.source, 3))
    ev.recycle()
  }
}
