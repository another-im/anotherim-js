package im.another.messenger

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.RandomAccessFile
import java.util.Base64
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

/**
 * What another app shares with us from its share sheet (ACTION_SEND and
 * ACTION_SEND_MULTIPLE, the manifest's filters on MainActivity; the user,
 * 2026-10-18: "in android, the app does not appear in 'share with..'
 * menu"): words (EXTRA_TEXT, EXTRA_SUBJECT) and files (EXTRA_STREAM's
 * content:// URIs, one or many). The files are copied at once into
 * cache/incoming/<share id>/, each under its index, while the sender's
 * read grant holds; the page is told a share waits (`__anotherShare`),
 * takes its description once (`takeShare`: `{id, text, subject, files:
 * [{path, name, mime, size}], skipped}`) and reads each file back in
 * base64 pieces (`read`), as Save and Share hand bytes the other way
 * (FileHandout), then makes its own File of them for the composer's tray
 * (ui/src/state/share-in.ts). The page removes the copies when it has
 * read them or the share was cancelled (`discard`); whatever a process
 * that died left is removed at the next share.
 *
 * Only content:// URIs from another app are taken: a file:// URI, or one
 * of this app's own providers (the log, a shared attachment), could name
 * the app's private files, and a sender has no business pointing us at
 * those. At most MAX_FILES files and MAX_BYTES together; what is refused or
 * does not fit is counted in `skipped` for the page to say.
 *
 * Plain JVM (java.io, org.json), no Android types, so src/test runs it;
 * MainActivity reads the intent and opens the streams.
 */
class ShareInbox(
  private val cacheDir: File,
  private val maxFiles: Int = MAX_FILES,
  private val maxBytes: Long = MAX_BYTES,
) {
  /** A file copied in: where, under which name and type, how many bytes. */
  class Item(val path: String, val name: String, val mime: String, val size: Long)

  /**
   * A share copied in; `acc` and `jid` the chat it was sent to from the
   * share sheet's direct-share row (ChatShortcuts), "" when the page is to
   * ask.
   */
  class Share(val id: String, val text: String, val subject: String, val files: List<Item>, val skipped: Int, val acc: String = "", val jid: String = "") {
    fun toJson(): JSONObject {
      val files = JSONArray()
      for (f in this.files) {
        files.put(JSONObject().put("path", f.path).put("name", f.name).put("mime", f.mime).put("size", f.size))
      }
      return JSONObject()
        .put("id", id)
        .put("text", text)
        .put("subject", subject)
        .put("files", files)
        .put("skipped", skipped)
        .apply { if (jid.isNotEmpty()) put("acc", acc).put("jid", jid) }
    }
  }

  /** One stream to copy: the sender's display name and type, and how to open it (null, or a throw, when it cannot be). */
  class Source(val name: String, val mime: String, val open: () -> InputStream?)

  /** What the intent asks: its words and the URIs taken, and how many were refused. */
  class Request(val text: String, val subject: String, val uris: List<String>, val refused: Int)

  /** The shares copied in and not yet discarded, by id. */
  private val live = HashMap<String, Share>()

  private val root: File get() = File(cacheDir, INCOMING_DIR)

  /**
   * Copy a request's streams in as a new share; null when nothing is left
   * of it (no words, no file that could be read). What earlier processes
   * left under cache/incoming goes first. `acc` and `jid`: the chat it was
   * sent to (Share), "" for none.
   */
  @Synchronized
  fun take(request: Request, sources: List<Source>, acc: String = "", jid: String = ""): Share? {
    val dir = root
    if (!dir.isDirectory && !dir.mkdirs()) throw IOException("cannot create $dir")
    dir.listFiles()?.forEach { if (it.name !in live) it.deleteRecursively() }
    val id = UUID.randomUUID().toString()
    val here = File(dir, id)
    if (!here.mkdirs()) throw IOException("cannot create $here")
    val files = ArrayList<Item>()
    var skipped = request.refused
    var total = 0L
    for (s in sources) {
      if (files.size >= maxFiles) {
        skipped++
        continue
      }
      val file = File(here, files.size.toString())
      val size = try {
        val input = s.open() ?: throw IOException("no stream")
        input.use { copy(it, file, maxBytes - total) }
      } catch (e: Exception) {
        file.delete()
        skipped++
        continue
      }
      total += size
      files.add(Item(file.path, FileHandout.cleanName(s.name), FileHandout.cleanMime(s.mime), size))
    }
    if (files.isEmpty() && request.text.isEmpty() && request.subject.isEmpty()) {
      here.deleteRecursively()
      return null
    }
    val share = Share(id, request.text, request.subject, files, skipped, acc, jid)
    live[id] = share
    return share
  }

  /**
   * One piece of a share's file as base64, PIECE bytes from `piece *
   * PIECE`; "" past its end. Only a file of a share not yet discarded.
   */
  @Synchronized
  fun read(path: String, piece: Int): String {
    if (piece < 0) throw IOException("no such piece")
    val item = live.values.firstNotNullOfOrNull { s -> s.files.firstOrNull { it.path == path } }
      ?: throw IOException("not a shared file")
    RandomAccessFile(File(item.path), "r").use { f ->
      val at = piece.toLong() * PIECE
      if (at >= f.length()) return ""
      val buf = ByteArray(minOf(PIECE.toLong(), f.length() - at).toInt())
      f.seek(at)
      f.readFully(buf)
      return Base64.getEncoder().encodeToString(buf)
    }
  }

  /** A share's copies removed: read by the page, cancelled, or replaced before the page took it. */
  @Synchronized
  fun discard(id: String) {
    if (live.remove(id) == null) return
    File(root, id).deleteRecursively()
  }

  /** `input` into `file`, at most `room` bytes; the size, or [IOException] past it (the file left for the caller). */
  private fun copy(input: InputStream, file: File, room: Long): Long {
    var size = 0L
    val buf = ByteArray(64 * 1024)
    FileOutputStream(file).use { out ->
      while (true) {
        val n = input.read(buf)
        if (n < 0) break
        size += n
        if (size > room) throw IOException("past the share's cap")
        out.write(buf, 0, n)
      }
    }
    return size
  }

  companion object {
    const val ACTION_SEND = "android.intent.action.SEND"
    const val ACTION_SEND_MULTIPLE = "android.intent.action.SEND_MULTIPLE"

    /** Under the cache dir; no provider serves it. */
    const val INCOMING_DIR = "incoming"

    /** At most this many files in one share; the rest are skipped. */
    const val MAX_FILES = 32

    /** At most this many bytes in one share, FileHandout's bound the other way. */
    const val MAX_BYTES = FileHandout.MAX_BYTES

    /** The words, at most this many characters: a field's worth, not a book. */
    const val MAX_TEXT = 64 * 1024

    /** One piece the page reads: a multiple of 3, so whole base64 quads (1 MiB of text), as the page's hand-out pieces. */
    const val PIECE = 768 * 1024

    /**
     * What a share intent asks for, or null for another action or a share
     * with nothing in it: the words trimmed and capped, the URIs this app
     * takes (`accepts`, each once, at most `maxFiles`) and how many it
     * refused.
     */
    fun request(
      action: String?,
      text: CharSequence?,
      subject: CharSequence?,
      streams: List<String>,
      packageName: String,
      maxFiles: Int = MAX_FILES,
      ownProvider: ((String) -> Boolean)? = null,
    ): Request? {
      if (action != ACTION_SEND && action != ACTION_SEND_MULTIPLE) return null
      val words = cap(text)
      val about = cap(subject)
      val unique = streams.distinct()
      val ok = unique.filter { accepts(it, packageName, ownProvider) }
      val uris = ok.take(maxFiles)
      val refused = unique.size - uris.size
      if (words.isEmpty() && about.isEmpty() && uris.isEmpty()) return null
      return Request(words, about, uris, refused)
    }

    /**
     * A content:// URI of another app's provider; never file://, never one
     * of ours. The authority is compared as the resolver reads it (the
     * audit of 2026-10-27, finding 6): up to the first `/`, `?` or `#`,
     * percent-decoded (`im%2Eanother%2Emessenger.shared` is our own
     * provider to android.net.Uri), then without the user id a
     * cross-profile URI carries (`10@media`); an encoding that does not
     * decode is refused. [ownProvider], where a PackageManager is at hand,
     * says whether an authority resolves to a provider of this package
     * under any name.
     */
    fun accepts(uri: String, packageName: String, ownProvider: ((String) -> Boolean)? = null): Boolean {
      if (!uri.startsWith("content://", ignoreCase = true)) return false
      val raw = uri.substring("content://".length).takeWhile { it != '/' && it != '?' && it != '#' }
      val decoded = decode(raw) ?: return false
      val authority = decoded.substringAfterLast('@').lowercase()
      if (authority.isEmpty()) return false
      val own = packageName.lowercase()
      if (authority == own || authority.startsWith("$own.")) return false
      return ownProvider?.let { ours -> !(try { ours(authority) } catch (_: RuntimeException) { true }) } ?: true
    }

    /** `%XX` decoded as UTF-8 (android.net.Uri.decode's way, `+` kept), or null where an escape is broken. */
    private fun decode(s: String): String? {
      if (!s.contains('%')) return s
      val out = java.io.ByteArrayOutputStream()
      var i = 0
      while (i < s.length) {
        val c = s[i]
        if (c == '%') {
          if (i + 2 >= s.length) return null
          val hi = Character.digit(s[i + 1], 16)
          val lo = Character.digit(s[i + 2], 16)
          if (hi < 0 || lo < 0) return null
          out.write(hi * 16 + lo)
          i += 3
        } else {
          out.write(c.toString().toByteArray(Charsets.UTF_8))
          i++
        }
      }
      return out.toString("UTF-8")
    }

    private fun cap(s: CharSequence?): String {
      val t = s?.toString()?.trim() ?: return ""
      if (t.length <= MAX_TEXT) return t
      // Never between the halves of a surrogate pair.
      var cut = MAX_TEXT
      if (t[cut - 1].isHighSurrogate()) cut--
      return t.substring(0, cut)
    }
  }
}
