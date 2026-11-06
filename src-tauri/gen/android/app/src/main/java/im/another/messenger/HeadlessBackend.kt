package im.another.messenger

import android.util.Log

/**
 * The Rust side of the backend a push starts while no activity is up
 * (src-tauri/src/headless.rs): the same libtacky on the same store, with no
 * WebView, which PushConnectWorker drives. Its frames are read by [poll], a
 * wait on Rust's queue, so the backend thread never calls into Java for them.
 *
 * Only one backend may open the store. [start] refuses while the Tauri app's
 * backend runs in this process ([appUp]), and when the activity is created
 * while this one runs, the app's setup takes it over: [adopted] turns true,
 * its frames go to the page from then on, and the job leaves it running.
 *
 * Instance methods of the object (`external fun`, no `@JvmStatic`), as
 * PushCrypto's are: JNI hands Rust the singleton, which it does not use.
 */
object HeadlessBackend {
  init {
    // The push service's process has the library (PushCrypto loads it); on
    // the JVM of src/test there is none, and only the externals need it.
    try {
      System.loadLibrary("anotherim_tacky")
    } catch (e: UnsatisfiedLinkError) {
      Log.w(PushConnect.TAG, "anotherim_tacky not loadable here: ${e.message}")
    }
  }

  /** Start over the app's `dataDir` and `cacheDir`: "" when it started, else why not. */
  external fun start(dataDir: String, cacheDir: String): String

  /**
   * Start it on a thread of its own for the activity being created, before
   * Tauri's setup, which then adopts it (headless.rs, "Started early by the
   * activity"): true when a start is under way.
   */
  external fun startEarly(dataDir: String, cacheDir: String): Boolean

  /** One frame (`["module","method",{args},token]`); false when none runs. */
  external fun send(frame: String): Boolean

  /** The next frame, waiting up to `timeoutMs`; null when none came or the app has adopted it. */
  external fun poll(timeoutMs: Long): String?

  /** The poll waiting now, or the next one, returns at once with nothing (a long-polling session's stop). */
  external fun wake()

  /** [wake] where the library may be missing (the JVM of src/test) or no session polls: never throws. */
  fun nudge() {
    try {
      wake()
    } catch (_: UnsatisfiedLinkError) {
    }
  }

  /** Whether the app's setup has taken the backend over. */
  external fun adopted(): Boolean

  /** Whether the Tauri app, and so its own backend, runs in this process. */
  external fun appUp(): Boolean

  /** Stop it, unless adopted: the streams and the stores closed. Blocks; never on the main thread. */
  external fun stop()
}
