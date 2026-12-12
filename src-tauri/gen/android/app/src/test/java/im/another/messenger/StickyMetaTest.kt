package im.another.messenger

import android.view.KeyEvent
import im.another.messenger.StickyMeta.Mode
import org.junit.Assert.assertEquals
import org.junit.Test

/*
 * StickyMeta: Alt or Shift pressed alone counts for the next key (twice:
 * locked), as in a native field; held combinations, shortcuts, keys that
 * type nothing else and an IME's own events are left as they come.
 */
class StickyMetaTest {
  private val keys = StickyMeta()

  private val alt = KeyEvent.META_ALT_ON or KeyEvent.META_ALT_LEFT_ON
  private val shift = KeyEvent.META_SHIFT_ON or KeyEvent.META_SHIFT_LEFT_ON
  private val ctrl = KeyEvent.META_CTRL_ON or KeyEvent.META_CTRL_LEFT_ON

  /** A Titan-like map: B is b, B with Alt ".", with Shift "B"; Enter "\n" whatever; arrows nothing. */
  private val map: (Int, Int) -> Int = { code, meta ->
    when (code) {
      KeyEvent.KEYCODE_B -> when {
        meta and KeyEvent.META_ALT_ON != 0 -> '.'.code
        meta and KeyEvent.META_SHIFT_ON != 0 -> 'B'.code
        else -> 'b'.code
      }
      KeyEvent.KEYCODE_ENTER -> '\n'.code
      KeyEvent.KEYCODE_SPACE -> ' '.code
      else -> 0
    }
  }

  private fun ev(action: Int, code: Int, meta: Int = 0, repeat: Int = 0, physical: Boolean = true) =
    keys.key(action, code, repeat, meta, physical, map)

  private fun down(code: Int, meta: Int = 0, repeat: Int = 0, physical: Boolean = true) = ev(KeyEvent.ACTION_DOWN, code, meta, repeat, physical)
  private fun up(code: Int, meta: Int = 0, physical: Boolean = true) = ev(KeyEvent.ACTION_UP, code, meta, physical = physical)

  private fun tap(code: Int, meta: Int = 0, physical: Boolean = true): Int {
    val d = down(code, meta, physical = physical)
    assertEquals(d, up(code, meta, physical = physical))
    return d
  }

  private fun altAlone() { down(KeyEvent.KEYCODE_ALT_LEFT, alt); up(KeyEvent.KEYCODE_ALT_LEFT) }
  private fun shiftAlone() { down(KeyEvent.KEYCODE_SHIFT_LEFT, shift); up(KeyEvent.KEYCODE_SHIFT_LEFT) }

  @Test fun aPlainKeyIsLeftAlone() {
    assertEquals(0, tap(KeyEvent.KEYCODE_B))
  }

  @Test fun altAloneThenAKeyTypesItsAltCharacterOnce() {
    altAlone()
    assertEquals(Mode.ONCE, keys.alt)
    assertEquals(alt, tap(KeyEvent.KEYCODE_B))
    assertEquals(Mode.OFF, keys.alt)
    assertEquals(0, tap(KeyEvent.KEYCODE_B))
  }

  @Test fun theRightAltCountsToo() {
    down(KeyEvent.KEYCODE_ALT_RIGHT, KeyEvent.META_ALT_ON or KeyEvent.META_ALT_RIGHT_ON)
    up(KeyEvent.KEYCODE_ALT_RIGHT)
    assertEquals(alt, tap(KeyEvent.KEYCODE_B))
  }

  @Test fun heldAltWithAKeyIsUnchangedAndKeepsNothing() {
    down(KeyEvent.KEYCODE_ALT_LEFT, alt)
    assertEquals(alt, down(KeyEvent.KEYCODE_B, alt))
    assertEquals(alt, up(KeyEvent.KEYCODE_B, alt))
    up(KeyEvent.KEYCODE_ALT_LEFT)
    assertEquals(Mode.OFF, keys.alt)
    assertEquals(0, tap(KeyEvent.KEYCODE_B))
  }

  @Test fun altAutoRepeatWhileHeldIsStillAlone() {
    down(KeyEvent.KEYCODE_ALT_LEFT, alt)
    down(KeyEvent.KEYCODE_ALT_LEFT, alt, repeat = 1)
    up(KeyEvent.KEYCODE_ALT_LEFT)
    assertEquals(Mode.ONCE, keys.alt)
  }

  @Test fun altTwiceLocksAThirdTimeUnlocks() {
    altAlone(); altAlone()
    assertEquals(Mode.LOCKED, keys.alt)
    assertEquals(alt, tap(KeyEvent.KEYCODE_B))
    assertEquals(alt, tap(KeyEvent.KEYCODE_B))
    tap(KeyEvent.KEYCODE_ENTER)
    assertEquals(Mode.LOCKED, keys.alt)
    keys.clear()
    assertEquals(alt, tap(KeyEvent.KEYCODE_B))
    altAlone()
    assertEquals(Mode.OFF, keys.alt)
    assertEquals(0, tap(KeyEvent.KEYCODE_B))
  }

  @Test fun aKeyThatTypesNothingElseDropsAOneTimeAlt() {
    altAlone()
    assertEquals(0, tap(KeyEvent.KEYCODE_ENTER))
    assertEquals(0, tap(KeyEvent.KEYCODE_B))
    altAlone()
    assertEquals(0, tap(KeyEvent.KEYCODE_DPAD_LEFT))
    assertEquals(0, tap(KeyEvent.KEYCODE_B))
    altAlone()
    assertEquals(0, tap(KeyEvent.KEYCODE_BACK))
    assertEquals(Mode.OFF, keys.alt)
    altAlone()
    assertEquals(0, tap(KeyEvent.KEYCODE_ESCAPE))
    assertEquals(Mode.OFF, keys.alt)
  }

  @Test fun aTouchOrFocusLossDropsAOneTimeAlt() {
    altAlone()
    keys.clear()
    assertEquals(0, tap(KeyEvent.KEYCODE_B))
  }

  @Test fun aShortcutIsLeftAloneAndSpendsTheAlt() {
    altAlone()
    assertEquals(ctrl, tap(KeyEvent.KEYCODE_B, ctrl))
    assertEquals(0, tap(KeyEvent.KEYCODE_B))
  }

  @Test fun ctrlBetweenSpoilsTheLonePress() {
    down(KeyEvent.KEYCODE_ALT_LEFT, alt)
    down(KeyEvent.KEYCODE_CTRL_LEFT, alt or ctrl)
    up(KeyEvent.KEYCODE_CTRL_LEFT, alt)
    up(KeyEvent.KEYCODE_ALT_LEFT)
    assertEquals(Mode.OFF, keys.alt)
  }

  @Test fun anAltAlreadyOnTheKeyIsNotGivenTwice() {
    // An IME that keeps its own Alt and sends the key with it.
    altAlone()
    assertEquals(alt, tap(KeyEvent.KEYCODE_B, alt))
    assertEquals(Mode.OFF, keys.alt)
  }

  @Test fun anOnScreenKeyboardsEventsAreLeftAloneAndSpendTheAlt() {
    altAlone()
    assertEquals(0, tap(KeyEvent.KEYCODE_B, physical = false))
    assertEquals(0, tap(KeyEvent.KEYCODE_B))
    // An IME's own Alt presses keep nothing.
    down(KeyEvent.KEYCODE_ALT_LEFT, alt, physical = false); up(KeyEvent.KEYCODE_ALT_LEFT, physical = false)
    assertEquals(Mode.OFF, keys.alt)
  }

  @Test fun theKeysRepeatsAndUpGoWithTheAlt() {
    altAlone()
    assertEquals(alt, down(KeyEvent.KEYCODE_B))
    assertEquals(alt, down(KeyEvent.KEYCODE_B, repeat = 1))
    assertEquals(alt, up(KeyEvent.KEYCODE_B))
    assertEquals(0, tap(KeyEvent.KEYCODE_B))
  }

  @Test fun shiftAloneCapitalisesTheNextLetter() {
    shiftAlone()
    assertEquals(shift, tap(KeyEvent.KEYCODE_B))
    assertEquals(0, tap(KeyEvent.KEYCODE_B))
    shiftAlone()
    // Space is a space either way: the Shift is spent, nothing changed.
    assertEquals(0, tap(KeyEvent.KEYCODE_SPACE))
    assertEquals(0, tap(KeyEvent.KEYCODE_B))
  }

  @Test fun shiftTwiceLocks() {
    shiftAlone(); shiftAlone()
    assertEquals(shift, tap(KeyEvent.KEYCODE_B))
    assertEquals(shift, tap(KeyEvent.KEYCODE_B))
    shiftAlone()
    assertEquals(0, tap(KeyEvent.KEYCODE_B))
  }

  @Test fun heldShiftWithAKeyKeepsNothing() {
    down(KeyEvent.KEYCODE_SHIFT_LEFT, shift)
    assertEquals(shift, tap(KeyEvent.KEYCODE_B, shift))
    up(KeyEvent.KEYCODE_SHIFT_LEFT)
    assertEquals(Mode.OFF, keys.shift)
  }

  @Test fun shiftThenAltAloneBothCount() {
    shiftAlone(); altAlone()
    // The map's B with Alt and Shift is ".", unlike B with Shift alone: both go on.
    assertEquals(alt or shift, tap(KeyEvent.KEYCODE_B))
  }
}
