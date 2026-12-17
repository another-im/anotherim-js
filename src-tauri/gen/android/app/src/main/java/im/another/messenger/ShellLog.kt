package im.another.messenger

import android.util.Log
import org.json.JSONObject
import java.util.concurrent.Executors

/**
 * A line of the shell's own in the app's log (libtacky's `log write`, the
 * file "Send log" sends), as well as in logcat: what the shell did about a
 * page that did not come up (BootWatch) is read from a log the person sends,
 * where no logcat is to be had. Off the main thread, in order; a backend
 * that is not up (or refuses) leaves the line in logcat alone.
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

  private fun write(level: String, text: String) {
    if (level == "warning") Log.w(TAG, text) else Log.i(TAG, text)
    work.execute { NativeCalls.requestOrError("log", "write", args(level, text)) }
  }

  /** Everything handed over so far written (src/test). */
  internal fun drain() {
    work.submit {}.get()
  }
}
