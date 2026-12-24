package im.another.messenger

import java.io.File
import java.io.IOException
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * The log the page hands over ("Open as text file", ShellBridge.openLog) as a
 * file in the app's cache, under the one directory LogFileProvider serves
 * (res/xml/log_paths.xml), so a text viewer or the share target can read it
 * by a content:// URI and nothing else of the app's is reachable that way.
 * Each export removes the ones before it: the log holds who the user talks
 * to, and a copy is kept no longer than the next one.
 *
 * Plain JVM, no Android types, so src/test runs it without a device.
 */
object LogExport {
  /** Under the cache dir; log_paths.xml names the same. */
  const val DIR = "logs"
  const val PREFIX = "another-im-log-"
  const val SUFFIX = ".txt"

  /**
   * A bound on what is written: `log read` answers at most 2 MiB of the
   * file, and replacement characters for bytes that were not UTF-8 can grow
   * that a little, never by four times.
   */
  const val MAX_BYTES = 8 * 1024 * 1024

  /** `another-im-log-20261001-153012.txt`, in local time, as the page's Save names it. */
  fun fileName(now: Date): String =
    PREFIX + SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(now) + SUFFIX

  /** Whether a name in the directory is one of ours. */
  fun isExport(name: String): Boolean = name.startsWith(PREFIX) && name.endsWith(SUFFIX)

  /** Remove the earlier exports from dir, and only them; how many went. */
  fun prune(dir: File): Int {
    val old = dir.listFiles { f -> f.isFile && isExport(f.name) } ?: return 0
    return old.count { it.delete() }
  }

  /** Write text into cacheDir/logs as a new export, the earlier ones removed first; the file. */
  fun write(cacheDir: File, text: String, now: Date = Date()): File {
    val bytes = LogMask.mask(text).toByteArray(Charsets.UTF_8)
    if (bytes.size > MAX_BYTES) throw IOException("the log is ${bytes.size} bytes, more than $MAX_BYTES")
    val dir = File(cacheDir, DIR)
    if (!dir.isDirectory && !dir.mkdirs()) throw IOException("cannot create $dir")
    prune(dir)
    val file = File(dir, fileName(now))
    file.writeBytes(bytes)
    return file
  }
}
