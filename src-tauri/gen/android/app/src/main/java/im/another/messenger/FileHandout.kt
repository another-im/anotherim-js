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

    /** The account whose chat it is from ([ownedBy]); "" for none (a log, a backup). */
    var acc: String = ""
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
   * id. No cap -- it never passes through the page or the bridge. Since
   * 0.10.0 the shell writes into a run folder of its own under it
   * (`xfer/run-<pid>-<n>`, xfer_runs.rs), so a file there is one too; its
   * lock is not (forge #284: every Save by path was refused). Nothing
   * outside, nothing deeper, a link included.
   */
  @Synchronized
  fun adopt(path: String, name: String, mime: String): String {
    val xfer = File(cacheDir, XFER_DIR).canonicalFile
    val given = File(path)
    val src = given.canonicalFile
    val parent = src.parentFile
    val inXfer = parent == xfer ||
      (parent?.parentFile == xfer && parent.name.startsWith(RUN_PREFIX) && src.name != RUN_LOCK)
    if (!inXfer || java.nio.file.Files.isSymbolicLink(given.toPath()) || !src.isFile) {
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

  /**
   * The day's log file (`anotherim-YYYY-MM-DD.log`, ui/src/state/log-days.ts)
   * as a hand-out of `name`, with everything kept beside it: the days
   * before it and, within each day, the pieces the shell moved aside as the
   * file grew (`<file>.2`, `.3`, …, src-tauri/src/log_days.rs) and
   * libtacky's own `<file>.1`, the oldest first, each headed by its name,
   * copied (the backend goes on writing) into staging; its id. The log's
   * Open and Send in Settings sent the page's `log read`, the last 2 MiB,
   * which at the Debug level is two minutes (2026-12-17); then the day's
   * file and its `.1` alone, 8 MiB at most, which a catch-up fills in
   * minutes (forge #283). Past [maxLog] bytes the oldest files are left
   * out, and the first line says how many. Only a file of that name under
   * [root] (the app's own data), no link.
   */
  @Synchronized
  fun adoptLog(path: String, name: String, root: File, maxLog: Long = LOG_MAX_BYTES): String {
    val given = File(path)
    val src = given.canonicalFile
    val under = root.canonicalFile
    if (!DAY_LOG.matches(src.name) || java.nio.file.Files.isSymbolicLink(given.toPath()) || !src.isFile ||
      !src.path.startsWith(under.path + File.separator)
    ) {
      throw IOException("not a log file")
    }
    val files = logFiles(src)
    // The newest that fit, the file itself always.
    var room = maxLog
    var first = files.size - 1
    room -= files[first].length()
    while (first > 0 && files[first - 1].length() <= room) {
      first--
      room -= files[first].length()
    }
    val dir = staging
    if (!dir.isDirectory && !dir.mkdirs()) throw IOException("cannot create $dir")
    val id = UUID.randomUUID().toString()
    val file = File(dir, "$id.part")
    FileOutputStream(file).use { out ->
      if (first > 0) out.write("==> $first earlier file${if (first == 1) "" else "s"} left out <==\n".toByteArray())
      for (f in files.subList(first, files.size)) {
        out.write("==> ${f.name} <==\n".toByteArray())
        val n = f.inputStream().use { it.copyTo(out) }
        // A file being written may end mid-line: the next heading on a line of its own.
        if (n > 0 && lastByte(f) != '\n'.code) out.write('\n'.code)
      }
    }
    open[id] = Staged(file, cleanName(name), "text/plain").also { it.size = file.length() }
    return id
  }

  private fun lastByte(f: File): Int =
    java.io.RandomAccessFile(f, "r").use { r -> if (r.length() == 0L) -1 else r.run { seek(length() - 1); read() } }

  /** The hand-out `id` is a file of a chat of `acc`'s: its shared copy goes with the account ([forgetAccount]). */
  @Synchronized
  fun ownedBy(id: String, acc: String) {
    open[id]?.acc = acc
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
    val root = File(cacheDir, SHARED_DIR)
    prune(root)
    val dir = if (s.acc.isEmpty()) root else File(root, accountDir(s.acc))
    if (!dir.isDirectory && !dir.mkdirs()) throw IOException("cannot create $dir")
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
    /** A run folder's name starts so, and its lock is named so (xfer_runs.rs RUN_PREFIX, LOCK). */
    const val RUN_PREFIX = "run-"
    const val RUN_LOCK = ".lock"

    /** A day's log file's name (log-days.ts `dailyLogName`). */
    val DAY_LOG = Regex("^anotherim-\\d{4}-\\d{2}-\\d{2}\\.log$")

    /** A day's log file or a piece of one (log_days.rs `place_of`): the day, and the number of a piece. */
    private val DAY_PIECE = Regex("^anotherim-(\\d{4}-\\d{2}-\\d{2})\\.log(?:\\.([1-9]\\d*))?$")

    /**
     * The most a log hand-out carries: the shell keeps 64 MiB of days
     * (log_days.rs TOTAL_BYTES), and the day's file and libtacky's `.1`
     * may each run a few MiB past it.
     */
    const val LOG_MAX_BYTES = 80L * 1024 * 1024

    /**
     * The day's files beside `today` up to its day, the oldest first: by day,
     * within a day the pieces by number (2 up), then `.1`, then the file;
     * `today` last. No link, nothing else of the folder.
     */
    fun logFiles(today: File): List<File> {
      val day = DAY_PIECE.matchEntire(today.name)!!.groupValues[1]
      val all = today.parentFile?.listFiles() ?: emptyArray()
      val ranked = all.mapNotNull { f ->
        val m = DAY_PIECE.matchEntire(f.name) ?: return@mapNotNull null
        if (!f.isFile || java.nio.file.Files.isSymbolicLink(f.toPath())) return@mapNotNull null
        val d = m.groupValues[1]
        if (d > day) return@mapNotNull null
        val n = m.groupValues[2]
        val at = when {
          n.isEmpty() -> Long.MAX_VALUE
          n == "1" -> Long.MAX_VALUE - 1
          else -> n.toLongOrNull() ?: return@mapNotNull null
        }
        Triple(d, at, f)
      }
      return ranked.sortedWith(compareBy<Triple<String, Long, File>>({ it.first }, { it.second })).map { it.third }
    }

    /**
     * The most one hand-out carries. The page holds the whole file in
     * memory already (it is a decrypted copy from its cache), and the pieces
     * keep the bridge's own share small, so this is a bound on a runaway and
     * not on what a phone records; the page checks it first and says so.
     */
    const val MAX_BYTES = 512L * 1024 * 1024

    /**
     * What an earlier share, open or log export left, a day on: decrypted
     * copies, which only the next hand-out removed. How many went.
     */
    fun pruneOld(cacheDir: File, now: Long = System.currentTimeMillis()): Int =
      listOf(SHARED_DIR, LogExport.DIR).flatMap { File(cacheDir, it).listFiles().orEmpty().toList() }
        .count { now - it.lastModified() > HANDED_MS && it.deleteRecursively() }

    /** The folder under cache/shared for a copy of a file of `acc`'s: a folder's name whatever the address. */
    fun accountDir(acc: String): String =
      "acc-" + java.security.MessageDigest.getInstance("SHA-256").digest(acc.lowercase().toByteArray(Charsets.UTF_8))
        .take(16).joinToString("") { "%02x".format(it) }

    /**
     * `acc` was logged out: the copy of a file of its handed to another app
     * goes. An app that has it open reads on from what it opened.
     */
    fun forgetAccount(cacheDir: File, acc: String): Boolean = File(File(cacheDir, SHARED_DIR), accountDir(acc)).deleteRecursively()

    /** How long a file opened or shared, or a log export, is left for the app it went to. */
    const val HANDED_MS = 24 * 60 * 60 * 1000L

    /** Everything in `dir`; how many entries went. */
    fun prune(dir: File): Int {
      val old = dir.listFiles() ?: return 0
      return old.count { it.deleteRecursively() }
    }

    /**
     * A sender's name made safe to be a file name in Downloads, by the
     * shell's rule (src-tauri/src/open.rs `clean`), its letters kept in
     * any script: the last path segment, no control or bidi characters
     * (they hide the real extension in a label) and none of the ones
     * Android's FAT-style volumes refuse, no leading dots (a hidden file
     * nobody would find), no trailing dot or space, no Windows device name,
     * at most 200 bytes of UTF-8 with the extension kept; "file" when
     * nothing is left.
     */
    fun cleanName(name: String): String {
      var s = name.substringAfterLast('/').substringAfterLast('\\')
      s = s.filter { !it.isISOControl() && it !in "<>:\"|?*" && !isBidi(it) }
      s = s.trim().trimStart('.').trimEnd('.', ' ').trim()
      if (s.isEmpty()) return "file"
      if (s.substringBefore('.').trimEnd().lowercase() in RESERVED) s = "_$s"
      if (utf8(s) > MAX_NAME) {
        val dot = s.lastIndexOf('.')
        val ext = if (dot > 0 && utf8(s.substring(dot)) <= 16) s.substring(dot) else ""
        val room = MAX_NAME - utf8(ext)
        // By code point, never between the halves of a surrogate pair: an
        // emoji cut in two made the saved file's name differ from the one
        // reported.
        val stem = StringBuilder()
        var bytes = 0
        var i = 0
        val body = s.substring(0, s.length - ext.length)
        while (i < body.length) {
          val cp = body.codePointAt(i)
          val n = utf8(String(Character.toChars(cp)))
          if (bytes + n > room) break
          stem.appendCodePoint(cp)
          bytes += n
          i += Character.charCount(cp)
        }
        s = stem.toString().trimEnd('.', ' ') + ext
      }
      return s
    }

    private fun utf8(s: String): Int = s.toByteArray(Charsets.UTF_8).size

    private fun isBidi(c: Char): Boolean =
      c == '\u200e' || c == '\u200f' || c in '\u202a'..'\u202e' || c in '\u2066'..'\u2069'

    /** Names Windows keeps for devices, whatever the extension: a file saved here may be copied there. */
    private val RESERVED = setOf("con", "prn", "aux", "nul") +
      (1..9).flatMap { listOf("com$it", "lpt$it") }

    private const val MAX_NAME = 200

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
