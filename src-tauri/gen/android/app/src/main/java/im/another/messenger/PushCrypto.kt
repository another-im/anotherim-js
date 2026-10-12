package im.another.messenger

import android.content.Context
import java.io.File

/**
 * The Rust side of a push (src-tauri/src/push_android.rs), in the app's
 * library: the envelope key for a registration, the tag → account map, and
 * the notice a decrypted push becomes. Every call names the key file, so it
 * works in a process the distributor started for one push, with no activity
 * and no Tauri app behind it.
 */
object PushCrypto {
  init {
    System.loadLibrary("anotherim_tacky")
  }

  /** Where the X25519 key and the tag map live, 0600, the desktop's `unifiedpush.json` shape. */
  fun keysPath(context: Context): String = File(context.filesDir, "unifiedpush.json").absolutePath

  external fun envelopeKey(path: String): String
  external fun map(path: String, tag: String, acc: String)
  external fun open(path: String, content: ByteArray): String
}
