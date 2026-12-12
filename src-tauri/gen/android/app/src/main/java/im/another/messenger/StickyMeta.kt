package im.another.messenger

import android.view.KeyEvent

/**
 * Alt and Shift pressed and let go on their own, kept for the next key, as
 * a hardware keyboard does in a native text field (a Unihertz Titan's "."
 * is Alt then B, one after the other).
 *
 * An EditText does this itself (MetaKeyKeyListener keeps the state in the
 * text); the WebView's fields do not, so the next key reached the page
 * without its Alt and typed its plain letter. Here the activity keeps it
 * instead: a key that types something else with the kept Alt or Shift goes
 * on to the page as if the modifier were held ([key] gives the meta state
 * to send it with) -- the same event a held Alt+B makes, which already
 * types its "." in every layout.
 *
 * The Android way: pressed and let go once, the modifier counts for the
 * next key ([Mode.ONCE]); twice, for every key until it is pressed a third
 * time ([Mode.LOCKED]). A modifier held while another key goes down is a
 * plain combination and keeps nothing. A key that types nothing different
 * with it (Enter, an arrow, Back, Escape), a key with Ctrl or Meta (a
 * shortcut), a key from an on-screen keyboard and a touch or the window
 * losing focus ([clear]) all drop a one-time modifier, never a locked one.
 *
 * Keys an input method takes itself never reach the activity, so a
 * keyboard IME that keeps its own Alt sees nothing changed here; one that
 * already sent its Alt with the key is not given a second.
 */
class StickyMeta {
  enum class Mode { OFF, ONCE, LOCKED }

  /** Alt's and Shift's states, for a test or a log line. */
  var alt = Mode.OFF
    private set
  var shift = Mode.OFF
    private set

  /** Down and not yet joined by another key: let go like this, it is kept. */
  private var altAlone = false
  private var shiftAlone = false
  /** Keys sent down with kept modifiers, by key code: their repeats and up go with the same. */
  private val sent = HashMap<Int, Int>()

  /**
   * One key event from the activity. `charFor(keyCode, meta)` is the
   * character the device's keyboard map gives (0 for none). Returns the
   * meta state to send the event with: `metaState` itself when nothing
   * changes.
   */
  fun key(action: Int, keyCode: Int, repeat: Int, metaState: Int, physical: Boolean, charFor: (Int, Int) -> Int): Int {
    if (!physical) {
      if (action == KeyEvent.ACTION_DOWN && !isModifier(keyCode)) { altAlone = false; shiftAlone = false; spend() }
      return metaState
    }
    val down = action == KeyEvent.ACTION_DOWN
    val up = action == KeyEvent.ACTION_UP
    when (keyCode) {
      KeyEvent.KEYCODE_ALT_LEFT, KeyEvent.KEYCODE_ALT_RIGHT -> {
        if (down && repeat == 0) { altAlone = true; shiftAlone = false }
        if (up && altAlone) { altAlone = false; alt = next(alt) }
        return metaState
      }
      KeyEvent.KEYCODE_SHIFT_LEFT, KeyEvent.KEYCODE_SHIFT_RIGHT -> {
        if (down && repeat == 0) { shiftAlone = true; altAlone = false }
        if (up && shiftAlone) { shiftAlone = false; shift = next(shift) }
        return metaState
      }
    }
    if (isModifier(keyCode)) {
      // Ctrl, Meta, Sym, Fn, a lock: a combination under way, nothing kept from these presses.
      if (down) { altAlone = false; shiftAlone = false }
      return metaState
    }
    if (up) return sent.remove(keyCode)?.let { metaState or it } ?: metaState
    if (!down) return metaState
    altAlone = false
    shiftAlone = false
    sent[keyCode]?.let { return metaState or it }
    if (repeat > 0) return metaState
    var add = 0
    if (alt != Mode.OFF && metaState and KeyEvent.META_ALT_ON == 0) add = add or ALT
    if (shift != Mode.OFF && metaState and KeyEvent.META_SHIFT_ON == 0) add = add or SHIFT
    val shortcut = metaState and (KeyEvent.META_CTRL_ON or KeyEvent.META_META_ON) != 0
    val types = add != 0 && !shortcut && charFor(keyCode, metaState or add).let { it != 0 && it != charFor(keyCode, metaState) }
    spend()
    if (!types) return metaState
    sent[keyCode] = add
    return metaState or add
  }

  /** A touch, the window's focus gone: a one-time modifier no longer meant for the next key. */
  fun clear() {
    altAlone = false
    shiftAlone = false
    spend()
  }

  /** The one-time modifiers used up (the locked ones stay). */
  private fun spend() {
    if (alt == Mode.ONCE) alt = Mode.OFF
    if (shift == Mode.ONCE) shift = Mode.OFF
  }

  companion object {
    private const val ALT = KeyEvent.META_ALT_ON or KeyEvent.META_ALT_LEFT_ON
    private const val SHIFT = KeyEvent.META_SHIFT_ON or KeyEvent.META_SHIFT_LEFT_ON

    /** Pressed alone: off, once, locked, off again. */
    fun next(m: Mode): Mode = when (m) {
      Mode.OFF -> Mode.ONCE
      Mode.ONCE -> Mode.LOCKED
      Mode.LOCKED -> Mode.OFF
    }

    /** A modifier or a lock key (KeyEvent.isModifierKey's and the locks). */
    fun isModifier(keyCode: Int): Boolean = when (keyCode) {
      KeyEvent.KEYCODE_SHIFT_LEFT, KeyEvent.KEYCODE_SHIFT_RIGHT, KeyEvent.KEYCODE_ALT_LEFT, KeyEvent.KEYCODE_ALT_RIGHT,
      KeyEvent.KEYCODE_CTRL_LEFT, KeyEvent.KEYCODE_CTRL_RIGHT, KeyEvent.KEYCODE_META_LEFT, KeyEvent.KEYCODE_META_RIGHT,
      KeyEvent.KEYCODE_SYM, KeyEvent.KEYCODE_FUNCTION, KeyEvent.KEYCODE_NUM,
      KeyEvent.KEYCODE_CAPS_LOCK, KeyEvent.KEYCODE_NUM_LOCK, KeyEvent.KEYCODE_SCROLL_LOCK -> true
      else -> false
    }

    /** The process's state, for every window. */
    val keys by lazy { StickyMeta() }
  }
}
