package im.another.messenger

import android.util.Log
import java.io.File
import java.io.FileOutputStream
import java.nio.channels.FileChannel
import java.nio.file.StandardOpenOption

/**
 * Writes that are on the disk before they count (the audit of 2026-10-27,
 * finding 4): the sealed store keys (DeviceUnlock's K1, PresenceUnlock's
 * K2) are handed to the store only once their file is synced, and the
 * rename that puts one in place is synced through its directory, so a
 * power cut right after the store was re-keyed does not leave the store
 * under a key whose file was still only in the page cache.
 */
object Durable {
  private const val TAG = "anotherim"

  /** What was synced, in order (src/test): `"file:<name>"`, `"dir:<name>"`. */
  @Volatile internal var seen: ((String) -> Unit)? = null

  /** [bytes] into [f], synced to the disk before this returns; throws as writeBytes does. */
  fun write(f: File, bytes: ByteArray) {
    FileOutputStream(f).use { out ->
      out.write(bytes)
      out.flush()
      out.fd.sync()
    }
    seen?.invoke("file:${f.name}")
  }

  /** The directory's entries (a rename, a new file) synced; a failure is only logged, the rename stands. */
  fun syncDir(dir: File?) {
    if (dir == null) return
    try {
      FileChannel.open(dir.toPath(), StandardOpenOption.READ).use { it.force(true) }
      seen?.invoke("dir:${dir.name}")
    } catch (e: Exception) {
      Log.w(TAG, "could not sync ${dir.name}: $e")
    }
  }
}
