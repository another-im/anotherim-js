package im.another.messenger

import android.content.Context
import android.content.res.Configuration
import android.hardware.input.InputManager
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent

/**
 * A keyboard that is also a touchpad, kept from scrolling the chat while
 * the person types (the user, 2026-11-27, on a BlackBerry KEY2: "the sensor
 * keyboard scrolls chat up and down when I'm typing").
 *
 * The KEY2's (and the KEYone's, the Priv's) keys are a capacitive surface:
 * BlackBerry's own developer notes describe it as an InputDevice of its own
 * with source SOURCE_TOUCHPAD beside the keyboard device that sends the
 * keys, its swipes turned into mouse scrolls (ACTION_SCROLL) further down
 * the pipeline for apps that do not take touchpad events. The app needs
 * Android 11, so a KEY2 here runs a later ROM (LineageOS, /e/OS), whose
 * own way of exposing the pad nobody documents; one report has it clicking
 * in the interface. So the guard is defensive: while the person is typing,
 * every pointer-like event that is not the touchscreen's is dropped before
 * the WebView sees it -- a touchpad's, a mouse's (the fallback scroll), a
 * trackball's -- and so is anything at all from a device recognised as the
 * keyboard's pad ([isPad]), whatever source it claims. A finger on the
 * screen always goes through.
 *
 * Typing ([typing]): a key from a physical keyboard in the last [TYPING_MS],
 * or a text field focused in the page (`setTyping`, state/keyboard-pad.ts)
 * while the hardware keyboard is out. Only where such a pad is present
 * ([present]) and the person has not switched it off (Settings, "Ignore
 * keyboard touchpad while typing", on by default); everywhere else nothing
 * changes.
 *
 * A gesture is dropped whole: one whose down was dropped stays dropped to
 * its up, and one that was going to the page when typing began is ended
 * there with a cancel ([Verdict.CANCEL]) so no view is left mid-drag.
 */
class KeyboardTouchpad(private val clock: () -> Long = { SystemClock.uptimeMillis() }) {
  /** What to do with one motion event. */
  enum class Verdict { PASS, DROP, CANCEL }

  /** An input device as far as [isPad] looks at it. */
  data class Device(val id: Int, val name: String, val sources: Int, val virtual: Boolean, val alphabetic: Boolean)

  /** Switched on in Settings (the page's `setKeyboardPadGuard`); on until the page says otherwise. */
  @Volatile var enabled = true
  /** A text field is focused in the page (`setTyping`). */
  @Volatile var fieldFocused = false
  /** The hardware keyboard is out (Configuration.hardKeyboardHidden), from the activity. */
  @Volatile var keyboardOut = false
  /** The keyboard pads found on the device, by id ([refresh]). */
  @Volatile var pads: Set<Int> = emptySet()

  private var lastKey = Long.MIN_VALUE / 2
  /** Devices whose gesture under way is being dropped, and those whose gesture is going to the page. */
  private val dropping = HashSet<Int>()
  private val passing = HashSet<Int>()
  private var dropped = 0
  private var loggedAt = Long.MIN_VALUE / 2

  /** A pad is present: the guard can do anything here (and Settings shows its switch). */
  val present: Boolean get() = pads.isNotEmpty()

  /** A key from a physical keyboard: the person is typing. */
  fun key(source: Int, virtual: Boolean, keyCode: Int) {
    if (typingKey(source, virtual, keyCode)) typed()
  }

  /**
   * Text went into a field (the page's `typed`): a keyboard IME that takes
   * the hardware keys itself (BlackBerry's does, for its predictions)
   * commits text without a key event reaching the activity.
   */
  fun typed() {
    lastKey = clock()
  }

  /** Whether the person counts as typing now. */
  fun typing(): Boolean = typing(clock() - lastKey, fieldFocused, keyboardOut)

  /** The verdict on one motion event (from the activity's dispatch). */
  fun motion(action: Int, source: Int, deviceId: Int): Verdict {
    // Touch gestures only: a hover (a pad's pointer) may never see its exit, each of its events is judged alone.
    val start = action == MotionEvent.ACTION_DOWN
    val end = action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL
    val drop = enabled && present && typing() && foreign(source, deviceId in pads)
    val verdict = when {
      // One gesture, one fate: once dropped it stays dropped to its end.
      deviceId in dropping -> Verdict.DROP
      drop && deviceId in passing && !start -> Verdict.CANCEL
      drop -> Verdict.DROP
      else -> Verdict.PASS
    }
    when {
      end -> { dropping.remove(deviceId); passing.remove(deviceId) }
      verdict == Verdict.PASS && start -> passing.add(deviceId)
      verdict == Verdict.DROP && start -> dropping.add(deviceId)
      verdict == Verdict.CANCEL -> { passing.remove(deviceId); dropping.add(deviceId) }
    }
    if (verdict != Verdict.PASS) note()
    return verdict
  }

  /** The pads among `devices` ([isPad]). */
  fun refresh(devices: List<Device>) {
    pads = devices.filter(::isPad).map { it.id }.toSet()
  }

  /** A debug line a KEY2 owner can look for: at most one each [LOG_MS]. */
  private fun note() {
    dropped++
    val now = clock()
    if (now - loggedAt < LOG_MS) return
    loggedAt = now
    Log.d(TAG, "keyboard touchpad: $dropped event(s) dropped while typing")
    dropped = 0
  }

  companion object {
    const val TAG = "anotherim-shell"
    /** How long after a key the person still counts as typing. */
    const val TYPING_MS = 1500L
    /** At most one log line in this long. */
    const val LOG_MS = 5000L

    private const val POINTERISH = InputDevice.SOURCE_CLASS_POINTER or InputDevice.SOURCE_CLASS_POSITION or InputDevice.SOURCE_CLASS_TRACKBALL
    private val PAD_NAME = Regex("keyboard|keypad|kbd", RegexOption.IGNORE_CASE)

    /**
     * Typing: a key in the last [TYPING_MS] (`sinceKey` 0 or more), or a
     * text field focused while the hardware keyboard is out.
     */
    fun typing(sinceKey: Long, fieldFocused: Boolean, keyboardOut: Boolean): Boolean =
      sinceKey in 0..TYPING_MS || (fieldFocused && keyboardOut)

    /**
     * Not the screen: anything from a keyboard pad, else a pointer-like
     * source (touchpad, mouse, trackball, ...) that is neither the
     * touchscreen nor a stylus on it. Joysticks and keys are not motion
     * this is about.
     */
    fun foreign(source: Int, fromPad: Boolean): Boolean {
      if (fromPad) return true
      if (source and InputDevice.SOURCE_TOUCHSCREEN == InputDevice.SOURCE_TOUCHSCREEN) return false
      if (source and InputDevice.SOURCE_STYLUS == InputDevice.SOURCE_STYLUS) return false
      return source and POINTERISH != 0
    }

    /** A key that is typing: a physical keyboard's, not a volume, power or navigation key. */
    fun typingKey(source: Int, virtual: Boolean, keyCode: Int): Boolean {
      if (virtual || source and InputDevice.SOURCE_KEYBOARD != InputDevice.SOURCE_KEYBOARD) return false
      return when (keyCode) {
        KeyEvent.KEYCODE_BACK, KeyEvent.KEYCODE_HOME, KeyEvent.KEYCODE_APP_SWITCH, KeyEvent.KEYCODE_POWER,
        KeyEvent.KEYCODE_VOLUME_UP, KeyEvent.KEYCODE_VOLUME_DOWN, KeyEvent.KEYCODE_VOLUME_MUTE,
        KeyEvent.KEYCODE_CAMERA, KeyEvent.KEYCODE_FOCUS, KeyEvent.KEYCODE_HEADSETHOOK,
        KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_MEDIA_PLAY, KeyEvent.KEYCODE_MEDIA_PAUSE,
        KeyEvent.KEYCODE_MEDIA_NEXT, KeyEvent.KEYCODE_MEDIA_PREVIOUS, KeyEvent.KEYCODE_UNKNOWN -> false
        else -> true
      }
    }

    /**
     * A keyboard's touch surface: a real (not virtual) device that is a
     * touchpad, or one that both types letters and points (the KEY2 kind
     * if its ROM merges the two), or one whose name says keyboard with a
     * pointer-like source -- a pad a ROM exposes as a "touchscreen" of its
     * own included. The phone's own touchscreen is none of these.
     */
    fun isPad(d: Device): Boolean {
      if (d.virtual) return false
      if (d.sources and InputDevice.SOURCE_TOUCHPAD == InputDevice.SOURCE_TOUCHPAD) return true
      val pointerish = d.sources and POINTERISH != 0
      if (!pointerish) return false
      return d.alphabetic || PAD_NAME.containsMatchIn(d.name)
    }

    /** The system's input devices as [Device]s. */
    fun devices(): List<Device> = InputDevice.getDeviceIds().toList().mapNotNull { id ->
      val d = InputDevice.getDevice(id) ?: return@mapNotNull null
      Device(id, d.name ?: "", d.sources, d.isVirtual, d.keyboardType == InputDevice.KEYBOARD_TYPE_ALPHABETIC)
    }

    /** The hardware keyboard is out (a slider) or always there (the KEY2's). */
    fun keyboardOut(config: Configuration): Boolean =
      config.keyboard == Configuration.KEYBOARD_QWERTY && config.hardKeyboardHidden != Configuration.HARDKEYBOARDHIDDEN_YES

    /** The process's guard, for every window. */
    val guard by lazy { KeyboardTouchpad() }
    private var watching = false

    /** The pads looked for now and whenever a device comes, goes or changes; once a process. */
    fun watch(context: Context) {
      if (watching) return
      watching = true
      var told: Set<Int>? = null
      val found = {
        guard.refresh(devices())
        if (guard.pads != told) {
          told = guard.pads
          Log.i(TAG, "keyboard touchpad: ${guard.pads.size} pad(s) found " + guard.pads + (if (guard.present) "; ignored while typing unless switched off" else ""))
        }
      }
      found()
      val im = context.applicationContext.getSystemService(InputManager::class.java) ?: return
      im.registerInputDeviceListener(object : InputManager.InputDeviceListener {
        override fun onInputDeviceAdded(deviceId: Int) = found()
        override fun onInputDeviceRemoved(deviceId: Int) = found()
        override fun onInputDeviceChanged(deviceId: Int) = found()
      }, Handler(Looper.getMainLooper()))
    }
  }
}
