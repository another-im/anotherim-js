package im.another.messenger

import android.util.Log
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors

/**
 * A line of the shell's own in the app's log (libtacky's `log write`, the
 * file "Send log" sends), as well as in logcat: what the shell did about a
 * page that did not come up (BootWatch) is read from a log the person sends,
 * where no logcat is to be had. Off the main thread, in order; a backend
 * that is not up (or refuses) leaves the line in logcat alone.
 *
 * The push path's and the notices' lines ([line]: PushLog) keep their own
 * logcat tag and carry the shell's own time: the backend writes a line
 * when it takes it, and one handed over while it was held (a process
 * frozen in the background, woken only for a push) lands later, so the
 * file's stamp is not when it happened.
 */
object ShellLog {
  private const val TAG = "anotherim-shell"
  const val OBJ = "shell.android"

  private val work = Executors.newSingleThreadExecutor { r -> Thread(r, "anotherim-shell-log").apply { isDaemon = true } }

  /** The `log write` arguments for one line. Pure. */
  fun args(level: String, text: String): String =
    JSONObject().put("level", level).put("text", text).put("obj", OBJ).toString()

  fun warn(text: String) = write("warning", text)

  fun info(text: String) = write("info", text)

  /**
   * A caught exception: logcat with its stack (Log.w), the app's log with
   * its class, message and first frames (forge #284: a Save that failed
   * left nothing in either).
   */
  fun warn(text: String, e: Throwable) {
    Log.w(TAG, text, e)
    val frames = e.stackTrace.take(STACK_FRAMES).joinToString(" < ") { "${it.className.substringAfterLast('.')}.${it.methodName}:${it.lineNumber}" }
    val line = "$text: ${e.javaClass.name}: ${e.message}" + if (frames.isEmpty()) "" else " at $frames"
    send("warning", line)
  }

  private const val STACK_FRAMES = 6

  /**
   * A line under logcat's `tag`, and in the app's log as `[tag HH:mm:ss.SSS] text`,
   * the time this one's ([clock]), local as the log's.
   */
  fun line(tag: String, text: String, warn: Boolean = false) {
    if (warn) Log.w(tag, text) else Log.i(tag, text)
    send(if (warn) "warning" else "info", stamped(tag, text, clock()))
  }

  /** `[tag HH:mm:ss.SSS] text`. Pure. */
  fun stamped(tag: String, text: String, at: Long): String =
    "[$tag ${SimpleDateFormat("HH:mm:ss.SSS", Locale.US).format(Date(at))}] $text"

  /** The time, in ms: the wall clock; the tests' own. */
  @Volatile
  var clock: () -> Long = { System.currentTimeMillis() }

  private fun write(level: String, text: String) {
    if (level == "warning") Log.w(TAG, text) else Log.i(TAG, text)
    send(level, text)
  }

  private fun send(level: String, text: String) {
    work.execute { NativeCalls.requestOrError("log", "write", args(level, text)) }
  }

  /** Everything handed over so far written (src/test). */
  internal fun drain() {
    work.submit {}.get()
  }
}
