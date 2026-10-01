package im.another.desktop

import android.os.Handler
import android.os.Looper
import android.util.Log
import org.json.JSONObject

/**
 * The Rust side of the native call surface (src-tauri/src/native_calls.rs):
 * the backend's call events arrive at [onCallEvent], and [request] sends the
 * backend a frame of the shell's own -- `calls accept`, `reject`, `hangup`,
 * `conn network_changed` -- past the page, which may be asleep.
 *
 * [attach] is called once the activity has loaded the library, so Rust holds
 * the VM and this class; before that the events go nowhere, which is right,
 * since there is no backend before the activity either.
 */
object NativeCalls {
  init {
    System.loadLibrary("anotherim_tacky")
  }

  /** Keep the VM and this class on the Rust side, for onCallEvent. */
  external fun attach()

  /**
   * `module method args` to the backend; the reply JSON, `{"ok":…}` or
   * `{"error":"…"}`. Blocks until the backend answers (at most 30 s), so it
   * is never called on the main thread.
   */
  external fun request(module: String, method: String, args: String): String

  /**
   * Called from Rust on the backend thread with one of call_events::WANTED
   * and the event's arguments. Posted to the main thread and nothing more:
   * the backend's emit callback must not block or re-enter the backend, and
   * answering a call here would do both.
   */
  @JvmStatic
  fun onCallEvent(name: String, json: String) {
    Handler(Looper.getMainLooper()).post {
      val shell = CallsShell.current() ?: return@post
      try {
        val o = JSONObject(json)
        val outcome = o.optString("outcome")
        shell.coordinator.backendEvent(
          name,
          o.optString("acc"),
          o.optString("sid"),
          if (name == "Outgoing") o.optString("to") else o.optString("from"),
          isTrue(o.opt("video")),
          outcome,
        )
      } catch (e: Exception) {
        Log.w(TAG, "call event $name not understood: ${e.message}")
      }
    }
  }

  /** The schema makes `video` a boolean; older backends sent "1". */
  fun isTrue(v: Any?): Boolean = v == true || v == 1 || v == "1" || v == "true"

  const val TAG = "anotherim-calls"
}
