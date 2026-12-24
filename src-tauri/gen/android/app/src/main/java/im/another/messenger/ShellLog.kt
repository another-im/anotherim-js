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
 * where no logcat is to be had. Off the main thread, in order; a line no
 * backend takes (none is up yet, or it refuses) waits for the next that
 * one does ([send]).
 *
 * The push path's and the notices' lines ([line]: PushLog) keep their own
 * logcat tag and carry the shell's own time: the backend writes a line
 * when it takes it, and one handed over while it was held (a process
 * frozen in the background, woken only for a push) lands later, so the
 * file's stamp is not when it happened. A backup code in a line is masked
 * (LogMask), in logcat as in the log.
 */
object ShellLog {
  private const val TAG = "anotherim-shell"
  const val OBJ = "shell.android"

  private val work = Executors.newSingleThreadExecutor { r -> Thread(r, "anotherim-shell-log").apply { isDaemon = true } }

  /** The `log write` arguments for one line, masked. Pure. */
  fun args(level: String, text: String): String =
    JSONObject().put("level", level).put("text", LogMask.mask(text)).put("obj", OBJ).toString()

  fun warn(text: String) = write("warning", text)

  fun info(text: String) = write("info", text)

  /**
   * A caught exception: logcat with its stack (Log.w), the app's log with
   * its class, message and first frames (forge #284: a Save that failed
   * left nothing in either).
   */
  fun warn(text: String, e: Throwable) {
    val whole = "$text\n${Log.getStackTraceString(e)}"
    val said = LogMask.mask(whole)
    if (said == whole) Log.w(TAG, text, e) else Log.w(TAG, said)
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
    val said = LogMask.mask(text)
    if (warn) Log.w(tag, said) else Log.i(tag, said)
    send(if (warn) "warning" else "info", stamped(tag, text, clock()))
  }

  /** `[tag HH:mm:ss.SSS] text`. Pure. */
  fun stamped(tag: String, text: String, at: Long): String =
    "[$tag ${SimpleDateFormat("HH:mm:ss.SSS", Locale.US).format(Date(at))}] $text"

  /** The time, in ms: the wall clock; the tests' own. */
  @Volatile
  var clock: () -> Long = { System.currentTimeMillis() }

  private fun write(level: String, text: String) {
    val said = LogMask.mask(text)
    if (level == "warning") Log.w(TAG, said) else Log.i(TAG, said)
    send(level, text)
  }

  /** The most lines kept for a backend that is not up yet ([send]); the oldest go first. */
  const val WAITING_MAX = 256

  /** The lines no backend took yet, oldest first: the worker's own. */
  private val waiting = ArrayDeque<String>()

  /**
   * To the backend, behind the lines it has not taken yet: a push comes to
   * a process with no backend (its run starts one seconds later, or the
   * app is opened), and what the shell did with it meanwhile -- the push
   * received, its notice posted, the run asked for -- is what a log is
   * sent for. Those lines wait here, in memory, and go out in order with
   * the first line a backend takes.
   */
  private fun send(level: String, text: String) {
    work.execute {
      waiting.addLast(args(level, text))
      while (waiting.size > WAITING_MAX) waiting.removeFirst()
      while (waiting.isNotEmpty()) {
        if (NativeCalls.requestOrError("log", "write", waiting.first()).startsWith("{\"error\"")) break
        waiting.removeFirst()
      }
    }
  }

  /** Everything handed over so far written (src/test). */
  internal fun drain() {
    work.submit {}.get()
  }
}
