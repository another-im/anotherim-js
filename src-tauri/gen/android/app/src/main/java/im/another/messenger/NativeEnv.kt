package im.another.messenger

import android.content.Context
import android.system.Os
import android.util.Log
import java.io.File

/**
 * HOME and TMPDIR for the backend, set from here before anything native
 * runs, rather than by Rust's `set_var` while the backend, a headless
 * session or the WebView may already have threads reading the environment
 * (bionic's setenv beside a getenv is a use-after-free in theory; the
 * native audit 2026-12-07, B3-L3). The same values Rust's `store_dirs`
 * names (app.rs): HOME the store's data directory, TMPDIR the app's cache
 * (Tcl's `file tempfile`, the call tier's throwaway store). Rust sets them
 * only where they are not so already.
 *
 * Set once, before the first library load of the process: MainActivity's
 * onCreate (before Tauri's Rust.kt and the early backend) and a headless
 * session's start. Each is set only when it differs, so a second call
 * writes nothing.
 */
object NativeEnv {
  /** app.rs `args::PRODUCT_SEGMENT`. */
  const val SEGMENT = "libtacky/another-im-js"

  /** Where HOME points: `<dataDir>/<SEGMENT>/data`. */
  fun home(dataDir: File): File = File(File(dataDir, SEGMENT), "data")

  /** The variables as Rust's store_dirs would set them. */
  fun wanted(dataDir: File, cacheDir: File): List<Pair<String, String>> =
    listOf("HOME" to home(dataDir).path, "TMPDIR" to cacheDir.path)

  /** The environment, a test's own. */
  interface Env {
    fun get(name: String): String?
    fun set(name: String, value: String)
  }

  @Volatile
  var env: Env = object : Env {
    override fun get(name: String): String? = Os.getenv(name)
    override fun set(name: String, value: String) = Os.setenv(name, value, true)
  }

  fun prepare(context: Context) {
    for ((name, value) in wanted(context.dataDir, context.cacheDir)) {
      try {
        if (env.get(name) != value) env.set(name, value)
      } catch (e: Exception) {
        // Rust sets it then, as it always did.
        Log.w("anotherim", "$name not set from Kotlin: $e")
      } catch (e: LinkageError) {
        Log.w("anotherim", "$name not set from Kotlin: $e")
      }
    }
  }
}
