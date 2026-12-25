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
  fun keysPath(context: Context): String = File(context.filesDir, KEYS_FILE).absolutePath

  /** [keysPath]'s name: a constant, read without loading the library (PushMigration). */
  const val KEYS_FILE = "unifiedpush.json"

  external fun envelopeKey(path: String): String
  /** `tag` is `acc`'s; an empty `acc` forgets it, and answers whether it was the last. */
  external fun map(path: String, tag: String, acc: String): Boolean
  /** `acc`'s tags go, "" for every one's with the keys; whether it was the last account there. */
  external fun forget(path: String, acc: String): Boolean
  /**
   * The notice a push becomes (push_android.rs). [fcm]: it came over FCM,
   * where the sealed summary names the account; over UnifiedPush only the
   * push's tag does, and a summary naming another account is dropped.
   */
  external fun open(path: String, content: ByteArray, fcm: Boolean): String
}
