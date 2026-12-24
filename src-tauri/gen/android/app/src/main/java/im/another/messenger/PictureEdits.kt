package im.another.messenger

import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import org.json.JSONArray
import org.json.JSONObject

/**
 * A picture of the composer's tray out in the phone's own picture editor
 * (ACTION_EDIT; the page's half is ui/src/state/picture-edit.ts, forge
 * #275). The page hands over the whole tray, since a page that reloads
 * while the editor is up (the phone's lock) loses it: the files go into a
 * folder of ShareInbox's (cache/incoming/<id>/), which no provider serves,
 * and one copy of the picture alone into cache/shared/edit-<id>/, the one
 * file the editor is granted. What comes back is copied in again, never
 * used in place, and taken only when it decodes as a picture:
 * - a content:// URI of the editor's own (the caller refuses any other),
 * - else the granted file, where the editor wrote into it,
 * - else nothing, and the picture stays as it was.
 * The granted file is then removed.
 *
 * The page that asked is told ([finish]) and takes the edited picture as a
 * file the shell holds, a copy of its own, so its early upload may move it.
 * The tray here stays until the page says the picture left its tray
 * ([settle]). A page that starts meanwhile ([pageStarted]) never asked: the
 * tray, with the edited picture in it, comes to it as a share to the chat
 * it was in ([waiting]). `edit.json` beside the files does the same for a
 * process killed under the editor ([restore]).
 *
 * Plain JVM, so src/test runs it; `mimeOf` says what a file's bytes are
 * (null for no picture) and `describe` makes its pictures (ShareThumbs).
 */
class PictureEdits(
  private val cacheDir: File,
  private val inbox: ShareInbox,
  private val mimeOf: (File) -> String?,
  private val describe: (File, String) -> ShareInbox.Extras?,
  private val maxBytes: Long = MAX_BYTES,
) {
  /** A file of the tray: where it is now, moved in (a staged hand-out) or copied. */
  class Source(val file: File, val name: String, val mime: String, val move: Boolean)

  class Session internal constructor(val id: String, val acc: String, val jid: String, internal val at: Int, internal val dir: File, internal val files: MutableList<ShareInbox.Item>) {
    /** `edited`, `same` (backed out), `none` (done, and nothing came back), `failed` (what came back is no picture), or "" while the editor is up. */
    var result = ""
      internal set
    /** The page that asked is gone: the tray is offered to the next one. */
    var orphan = false
      internal set
    /** The picture's type, for the editor's intent. */
    val mime: String get() = files[at].mime
    internal var given: ShareInbox.Item? = null
    internal var described = false
  }

  /** By id, the oldest first. */
  private val sessions = LinkedHashMap<String, Session>()
  /** Read without the lock too: the main thread asks as the editor returns. */
  @Volatile private var out: Session? = null

  /** The trays a page took ([settle]) and has not done with ([discard]), by id. */
  private val settled = HashSet<String>()

  private val sharedDir: File get() = File(cacheDir, FileHandout.SHARED_DIR)

  /** The file the editor is granted. */
  fun granted(s: Session): File = File(File(sharedDir, OUT_PREFIX + s.id), s.files[s.at].name)

  /**
   * The tray's files taken in and the one at `at` laid out for the editor.
   * One editor at a time: an earlier one's return counts for nothing, and
   * an earlier tray of the same chat is this one's past.
   */
  @Synchronized
  fun begin(acc: String, jid: String, at: Int, sources: List<Source>): Session {
    if (at !in sources.indices) throw IOException("no such picture")
    out?.let { drop(it) }
    val (id, dir) = inbox.folder()
    try {
      val files = sources.mapIndexed { i, s ->
        val dest = File(dir, i.toString())
        if (!(s.move && s.file.renameTo(dest))) s.file.copyTo(dest)
        ShareInbox.Item(dest.path, FileHandout.cleanName(s.name), FileHandout.cleanMime(s.mime), dest.length())
      }
      val s = Session(id, acc, jid, at, dir, files.toMutableList())
      File(files[at].path).copyTo(granted(s))
      File(dir, STATE).writeText(
        JSONObject().put("acc", acc).put("jid", jid).put("at", at)
          .put("files", JSONArray(files.map { JSONObject().put("name", it.name).put("mime", it.mime) })).toString(),
      )
      sessions.values.removeAll { it.acc == acc && it.jid == jid }
      sessions[id] = s
      out = s
      return s
    } catch (e: Exception) {
      File(sharedDir, OUT_PREFIX + id).deleteRecursively()
      inbox.discard(id)
      throw e
    } finally {
      for (s in sources) if (s.move) s.file.delete()
    }
  }

  /** The editor whose return is awaited, if any. */
  fun awaited(): Session? = out

  /**
   * The editor of `asked` returned: `ok` as it said, `returned` the stream of a URI it
   * gave of its own, null for none. Copies and decodes, so off the main
   * thread; not under the lock, which the page's asks wait for. The
   * session, or null for one dropped meanwhile.
   */
  fun finish(ok: Boolean, asked: Session? = awaited(), returned: (() -> InputStream?)?): Session? {
    val s = synchronized(this) { out?.takeIf { it === asked }?.also { out = null } } ?: return null
    val file = granted(s)
    val was = File(s.files[s.at].path)
    var came = returned != null
    var edited = returned?.let { receive(s, it) }
    if (edited == null && written(file, was)) {
      came = true
      edited = receive(s) { FileInputStream(file) }
    }
    file.parentFile?.deleteRecursively()
    // The page's own copy: its early upload moves it (`file_adopt`), and the tray here keeps its own.
    val given = edited?.let { e ->
      try {
        val copy = File(e.path).copyTo(File(s.dir, (s.files.size + 1).toString()), overwrite = true)
        ShareInbox.Item(copy.path, e.name, e.mime, e.size, e.extras)
      } catch (_: IOException) {
        null
      }
    }
    synchronized(this) {
      if (sessions[s.id] !== s) return null
      if (edited != null && given != null) {
        s.files[s.at] = edited
        s.given = given
      }
      s.result = when {
        s.given != null -> "edited"
        !ok -> "same"
        came -> "failed"
        else -> "none"
      }
    }
    if (s.orphan) picture(s)
    return s
  }

  /** What came back, copied in and looked at; null when it is no picture, too large, or cannot be read. */
  private fun receive(s: Session, open: () -> InputStream?): ShareInbox.Item? {
    val dest = File(s.dir, s.files.size.toString())
    try {
      val size = (open() ?: return null).use { copy(it, dest) }
      val mime = mimeOf(dest)?.takeIf { it.startsWith("image/") }
      val extras = mime?.let { describe(dest, it) }
      if (mime != null && extras != null) return ShareInbox.Item(dest.path, named(s.files[s.at], mime), mime, size, extras)
    } catch (_: Exception) {
      // An editor's provider that fails, or bytes no decoder takes: no picture.
    }
    dest.delete()
    return null
  }

  private fun copy(input: InputStream, dest: File): Long {
    var size = 0L
    val buf = ByteArray(64 * 1024)
    FileOutputStream(dest).use { to ->
      while (true) {
        val n = input.read(buf)
        if (n < 0) return size
        size += n
        if (size > maxBytes) throw IOException("larger than $maxBytes bytes")
        to.write(buf, 0, n)
      }
    }
  }

  /**
   * What became of session `id`, for the page that asked: `{result, file?}`,
   * the file as a share's; "" for none of this process's.
   */
  @Synchronized
  fun answer(id: String): String {
    val s = sessions[id]?.takeIf { it.result.isNotEmpty() } ?: return ""
    val o = JSONObject().put("result", s.result)
    s.given?.let { o.put("file", ShareInbox.Share("", "", "", listOf(it), 0).toJson().getJSONArray("files").getJSONObject(0)) }
    return o.toString()
  }

  /** A page started: it asked for none of these. Whether one waits for it now. Off the main thread. */
  fun pageStarted(): Boolean {
    val done = synchronized(this) {
      sessions.values.forEach { it.orphan = true }
      sessions.values.filter { it.result.isNotEmpty() }
    }
    done.forEach { picture(it) }
    return waiting() != null
  }

  /** The tray's files drawn, before a page that never had them is given them. */
  private fun picture(s: Session) {
    val files = synchronized(this) { s.files.toList() }.map { f ->
      if (f.extras != null) f
      else ShareInbox.Item(f.path, f.name, f.mime, f.size, try { describe(File(f.path), f.mime) } catch (_: Exception) { null })
    }
    synchronized(this) {
      files.forEachIndexed { i, f -> s.files[i] = f }
      s.described = true
    }
  }

  /** A tray whose page is gone and whose editor is back, as a share to its chat. */
  @Synchronized
  fun waiting(): ShareInbox.Share? =
    sessions.values.firstOrNull { it.orphan && it.described }?.let { ShareInbox.Share(it.id, "", "", it.files.toList(), 0, it.acc, it.jid) }

  /** The picture left the tray it was in, or a new page has the tray: offered no more. Its files stay till [discard]. */
  @Synchronized
  fun settle(id: String) {
    if (sessions.remove(id) != null) settled.add(id)
  }

  /** A page starts: the one before is gone with the trays it took, and nothing will discard their files. Before this one takes any. */
  @Synchronized
  fun pageGone() = settled.toList().forEach { discard(it) }

  /** Session `id`'s files removed. */
  @Synchronized
  fun discard(id: String) {
    settled.remove(id)
    val s = sessions[id]
    if (s != null) drop(s) else inbox.discard(id)
  }

  private fun drop(s: Session) {
    if (out === s) out = null
    sessions.remove(s.id)
    granted(s).parentFile?.deleteRecursively()
    inbox.discard(s.id)
  }

  /** The task is gone, or a fresh one starts: no editor of ours is up and no page has a tray; what an earlier process left goes too. */
  @Synchronized
  fun clear() {
    sessions.values.toList().forEach { drop(it) }
    sharedDir.listFiles()?.forEach { if (it.name.startsWith(OUT_PREFIX)) it.deleteRecursively() }
    left().forEach { dir ->
      inbox.discard(dir.name)
      dir.deleteRecursively()
    }
  }

  /** The folders of trays on disk, this process's and an earlier one's. */
  private fun left(): List<File> =
    File(cacheDir, ShareInbox.INCOMING_DIR).listFiles { d -> File(d, STATE).isFile }?.toList() ?: emptyList()

  /**
   * A new process whose window is restored: the one before was killed under
   * the editor, whose return is still to come. Its tray from `edit.json`;
   * any other an earlier process left goes.
   */
  @Synchronized
  fun restore() {
    if (sessions.isEmpty()) left().filter { !inbox.keeps(it.name) }.maxByOrNull { File(it, STATE).lastModified() }?.let { restore(it) }
    left().forEach { if (!inbox.keeps(it.name)) it.deleteRecursively() }
  }

  private fun restore(dir: File) {
    try {
      val o = JSONObject(File(dir, STATE).readText())
      val names = o.getJSONArray("files")
      val files = (0 until names.length()).map { i ->
        val f = File(dir, i.toString())
        if (!f.isFile) throw IOException("no $f")
        val n = names.getJSONObject(i)
        ShareInbox.Item(f.path, n.getString("name"), n.getString("mime"), f.length())
      }
      val s = Session(dir.name, o.getString("acc"), o.getString("jid"), o.getInt("at"), dir, files.toMutableList())
      if (s.at !in files.indices || !granted(s).isFile) return
      s.orphan = true
      inbox.keep(s.id)
      sessions[s.id] = s
      out = s
    } catch (_: Exception) {
      // Cut off while it was written: nothing to give back.
    }
  }

  companion object {
    private var shared: PictureEdits? = null

    /** The process's, as ShareInbox.of: it outlives a window recreated under the editor. */
    @Synchronized
    fun of(cacheDir: File, inbox: ShareInbox): PictureEdits =
      shared?.takeIf { it.inbox === inbox } ?: PictureEdits(cacheDir, inbox, ShareThumbs::mimeOf, ShareThumbs::of).also { shared = it }

    /** The folder under cache/shared the editor's file is in: this and the session's id. */
    const val OUT_PREFIX = "edit-"

    /** What a new process reads a tray back from. */
    const val STATE = "edit.json"

    /** The most an editor may give back. */
    const val MAX_BYTES = 64L * 1024 * 1024

    private val EXT = mapOf(
      "image/jpeg" to "jpg", "image/png" to "png", "image/webp" to "webp", "image/gif" to "gif",
      "image/heic" to "heic", "image/heif" to "heif", "image/avif" to "avif", "image/bmp" to "bmp",
    )

    /** The picture's own name, with the extension of what it is now where that changed. */
    fun named(was: ShareInbox.Item, mime: String): String {
      val ext = EXT[mime]
      if (mime == was.mime || ext == null) return was.name
      val dot = was.name.lastIndexOf('.')
      return FileHandout.cleanName((if (dot > 0) was.name.substring(0, dot) else was.name) + "." + ext)
    }

    /**
     * `path` where it is a file the page may name: one the shell holds for
     * it (cache/incoming/<id>/<n>) or one of its uploads (`outbox`), a
     * plain file and no link; else null.
     */
    fun own(path: String, cacheDir: File, outbox: File): File? {
      val given = File(path)
      val f = given.canonicalFile
      val held = f.parentFile?.parentFile == File(cacheDir, ShareInbox.INCOMING_DIR).canonicalFile
      if (!held && f.parentFile != outbox.canonicalFile) return null
      return f.takeIf { it.isFile && !java.nio.file.Files.isSymbolicLink(given.toPath()) }
    }

    /** Whether the editor wrote into the `file` it was given, a copy of `was`; not where either is gone. */
    private fun written(file: File, was: File): Boolean =
      try {
        file.isFile && !same(file, was)
      } catch (_: IOException) {
        false
      }

    private fun same(a: File, b: File): Boolean {
      if (a.length() != b.length()) return false
      a.inputStream().buffered().use { x ->
        b.inputStream().buffered().use { y ->
          while (true) {
            val n = x.read()
            if (n != y.read()) return false
            if (n < 0) return true
          }
        }
      }
    }
  }
}
