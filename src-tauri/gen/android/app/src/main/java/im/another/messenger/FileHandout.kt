package im.another.messenger

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.util.Base64
import java.util.UUID

/**
 * A file the page hands out of the app (the media viewer's and the bubble's
 * Save and Share, ui/src/state/android-files.ts): its bytes arrive over the
 * bridge as base64 in pieces (`begin`, `append`), each under 1 MiB of text,
 * so no one string the size of a video crosses the bridge or sits in the
 * WebView's memory twice, and land in cache/staging, which no provider
 * serves. `take` hands the finished file over: Save copies it into the
 * public Downloads folder (MediaStore) and removes it; Share moves it into
 * cache/shared (`toShared`), the one directory SharedFileProvider serves
 * (res/xml/shared_paths.xml), after removing what an earlier share left
 * there -- a receiving app reads the URI while its activity runs, and the
 * next share is the first moment the old file is surely no longer wanted.
 *
 * Why bytes and not the backend's `file export`: in the Tauri shells the
 * page downloads an attachment itself through `http download` and keeps it
 * in its own Cache Storage, decrypting an aesgcm:// share in the page, so
 * the backend has no copy of most files to export.
 *
 * Plain JVM (java.util.Base64, java.io), no Android types, so src/test runs it.
 */
class FileHandout(private val cacheDir: File, private val maxBytes: Long = MAX_BYTES) {
  class Staged(val file: File, val name: String, val mime: String) {
    var size: Long = 0
      internal set
  }

  private val open = HashMap<String, Staged>()

  private val staging: File get() = File(cacheDir, STAGING_DIR)

  /** A new hand-out of `name` (`mime`); its id. Parts left by a process that died are removed first. */
  @Synchronized
  fun begin(name: String, mime: String): String {
    val dir = staging
    if (!dir.isDirectory && !dir.mkdirs()) throw IOException("cannot create $dir")
    val mine = open.values.map { it.file }.toSet()
    dir.listFiles()?.forEach { if (it !in mine) it.deleteRecursively() }
    val id = UUID.randomUUID().toString()
    val file = File(dir, "$id.part")
    file.writeBytes(ByteArray(0))
    open[id] = Staged(file, cleanName(name), cleanMime(mime))
    return id
  }

  /** One piece of base64; past the cap the hand-out is dropped and this throws [TooLarge]. */
  @Synchronized
  fun append(id: String, base64: String) {
    val s = open[id] ?: throw IOException("no such file")
    val bytes = try {
      Base64.getDecoder().decode(base64)
    } catch (e: IllegalArgumentException) {
      abort(id)
      throw IOException("not base64")
    }
    if (s.size + bytes.size > maxBytes) {
      abort(id)
      throw TooLarge(maxBytes)
    }
    FileOutputStream(s.file, true).use { it.write(bytes) }
    s.size += bytes.size
  }

  /**
   * A file already on disk in the app's transfer folder (cache/xfer, where
   * the shell's files.rs and the backend's `file export` leave one) taken as
   * a hand-out of `name` (`mime`), moved into staging and never read: its
   * id. No cap -- it never passes through the page or the bridge (forge
   * #112: a 720 MB file). Nothing outside that folder, a link included.
   */
  @Synchronized
  fun adopt(path: String, name: String, mime: String): String {
    val xfer = File(cacheDir, XFER_DIR).canonicalFile
    val given = File(path)
    val src = given.canonicalFile
    if (src.parentFile != xfer || java.nio.file.Files.isSymbolicLink(given.toPath()) || !src.isFile) {
      throw IOException("not a transfer file")
    }
    val dir = staging
    if (!dir.isDirectory && !dir.mkdirs()) throw IOException("cannot create $dir")
    val id = UUID.randomUUID().toString()
    val file = File(dir, "$id.part")
    if (!src.renameTo(file)) {
      src.copyTo(file, overwrite = true)
      src.delete()
    }
    open[id] = Staged(file, cleanName(name), cleanMime(mime)).also { it.size = file.length() }
    return id
  }

  /** The finished file, no longer tracked here: the caller moves or removes it. */
  @Synchronized
  fun take(id: String): Staged = open.remove(id) ?: throw IOException("no such file")

  @Synchronized
  fun abort(id: String) {
    open.remove(id)?.file?.delete()
  }

  /**
   * Move a taken file into cache/shared under its own name, once whatever
   * an earlier share left there is gone; the file to put in the URI.
   */
  fun toShared(s: Staged): File {
    val dir = File(cacheDir, SHARED_DIR)
    if (!dir.isDirectory && !dir.mkdirs()) throw IOException("cannot create $dir")
    prune(dir)
    val dest = File(dir, s.name)
    if (!s.file.renameTo(dest)) {
      s.file.copyTo(dest, overwrite = true)
      s.file.delete()
    }
    return dest
  }

  class TooLarge(val cap: Long) : IOException("larger than $cap bytes")

  companion object {
    /** Under the cache dir; shared_paths.xml names the same. */
    const val SHARED_DIR = "shared"
    const val STAGING_DIR = "staging"
    /** The shell's transfer folder under the same cache (files.rs XFER). */
    const val XFER_DIR = "xfer"

    /**
     * The most one hand-out carries. The page holds the whole file in
     * memory already (it is a decrypted copy from its cache), and the pieces
     * keep the bridge's own share small, so this is a bound on a runaway and
     * not on what a phone records; the page checks it first and says so.
     */
    const val MAX_BYTES = 512L * 1024 * 1024

    /** Everything in `dir`; how many entries went. */
    fun prune(dir: File): Int {
      val old = dir.listFiles() ?: return 0
      return old.count { it.deleteRecursively() }
    }

    /**
     * A sender's name made safe to be a file name in Downloads: the last
     * path segment, no control characters or the ones Android's FAT-style
     * volumes refuse, no leading dots (a hidden file nobody would find),
     * at most 120 characters with the extension kept; "file" when nothing
     * is left.
     */
    fun cleanName(name: String): String {
      var s = name.substringAfterLast('/').substringAfterLast('\\')
      s = s.filter { it >= ' ' && it != '\u007f' && it !in "<>:\"|?*" }
      s = s.trim().trimStart('.').trim()
      if (s.isEmpty()) return "file"
      if (s.length > MAX_NAME) {
        val dot = s.lastIndexOf('.')
        val ext = if (dot > 0 && s.length - dot <= 16) s.substring(dot) else ""
        // Never between the halves of a surrogate pair: an emoji cut in two
        // made the saved file's name differ from the one reported.
        var cut = MAX_NAME - ext.length
        if (cut > 0 && s[cut - 1].isHighSurrogate()) cut--
        s = s.substring(0, cut).trimEnd() + ext
      }
      return s
    }

    private const val MAX_NAME = 120

    /** A `type/subtype` as given, else application/octet-stream. */
    fun cleanMime(mime: String): String {
      val m = mime.substringBefore(';').trim().lowercase()
      return if (Regex("^[a-z0-9][a-z0-9!#$&^_.+-]*/[a-z0-9][a-z0-9!#$&^_.+-]*$").matches(m)) m
      else "application/octet-stream"
    }

    /** An Android package, by its type or its name: Open shares it rather than installing it. */
    fun isPackage(name: String, mime: String): Boolean =
      mime == "application/vnd.android.package-archive" ||
        name.lowercase().let { it.endsWith(".apk") || it.endsWith(".apks") || it.endsWith(".xapk") }

    /**
     * `name` if nothing has it, else "name (1).ext", "name (2).ext"... as a
     * mail app saves a second attachment of the same name, and as Android's
     * own Downloads names a duplicate.
     */
    fun dedupe(name: String, taken: (String) -> Boolean): String {
      if (!taken(name)) return name
      val dot = name.lastIndexOf('.')
      val (stem, ext) = if (dot > 0) name.substring(0, dot) to name.substring(dot) else name to ""
      var n = 1
      while (true) {
        val candidate = "$stem ($n)$ext"
        if (!taken(candidate)) return candidate
        n++
      }
    }
  }
}
