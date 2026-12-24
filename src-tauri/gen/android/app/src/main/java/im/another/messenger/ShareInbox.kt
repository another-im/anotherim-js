package im.another.messenger

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

/**
 * What another app shares with us from its share sheet (ACTION_SEND and
 * ACTION_SEND_MULTIPLE, the manifest's filters on MainActivity): words (EXTRA_TEXT, EXTRA_SUBJECT) and files (EXTRA_STREAM's
 * content:// URIs, one or many). The files are copied at once into
 * cache/incoming/<share id>/, each under its index, while the sender's
 * read grant holds; the page is told a share waits (`__anotherShare`),
 * takes its description (`takeShare`, the same one until the page settles
 * it: `shareTaken`, `discard`; [waiting]: `{id, text, subject, files:
 * [{path, name, mime, size, preview?, thumb?, duration?}], skipped}`) and
 * never reads the bytes: the composer's tray holds each file by its path,
 * drawn from the small pictures made here (`describe`, ShareThumbs), and
 * the backend sends it from where the shell moves it at the send
 * (`file_adopt`, src-tauri/src/files.rs) -- a 300 MB video crossing
 * the WebView as base64 into the page's memory and back gets the renderer killed on the
 * phones most people have (ui/src/state/share-in.ts). The page removes
 * what is left of a share once its files went or left the tray, or the
 * share was cancelled (`discard`); whatever a process that died left is
 * removed at the next share.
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
  val cacheDir: File,
  private val maxFiles: Int = MAX_FILES,
  private val maxBytes: Long = MAX_BYTES,
) {
  /** A file copied in: where, under which name and type, how many bytes, and its pictures where it has any. */
  class Item(val path: String, val name: String, val mime: String, val size: Long, val extras: Extras? = null)

  /** A picture as a data: URL, and its size. */
  class Pic(val dataUrl: String, val width: Int, val height: Int)

  /**
   * What the page would have made of the bytes itself (ui/src/protocol/
   * thumbs.ts): the tray's and the pending row's picture (`preview`, the
   * long side THUMB_MAX), the XEP-0264 one that goes with the file
   * (`thumb`, WIRE_MAX), a video's length in ms (0 unknown), and whether
   * an image moves.
   */
  class Extras(val preview: Pic?, val thumb: Pic?, val durationMs: Long = 0, val animated: Boolean = false)

  /**
   * A share copied in; `acc` and `jid` the chat it was sent to from the
   * share sheet's direct-share row (ChatShortcuts), "" when the page is to
   * ask.
   */
  class Share(val id: String, val text: String, val subject: String, val files: List<Item>, val skipped: Int, val acc: String = "", val jid: String = "") {
    fun toJson(): JSONObject {
      val files = JSONArray()
      for (f in this.files) {
        val o = JSONObject().put("path", f.path).put("name", f.name).put("mime", f.mime).put("size", f.size)
        f.extras?.let { x ->
          x.preview?.let { o.put("preview", pic(it)) }
          x.thumb?.let { o.put("thumb", pic(it)) }
          if (x.durationMs > 0) o.put("duration", x.durationMs)
          if (x.animated) o.put("animated", true)
        }
        files.put(o)
      }
      return JSONObject()
        .put("id", id)
        .put("text", text)
        .put("subject", subject)
        .put("files", files)
        .put("skipped", skipped)
        .apply { if (jid.isNotEmpty()) put("acc", acc).put("jid", jid) }
    }

    private fun pic(p: Pic) = JSONObject().put("src", p.dataUrl).put("width", p.width).put("height", p.height)
  }

  /** One stream to copy: the sender's display name and type, and how to open it (null, or a throw, when it cannot be). */
  class Source(val name: String, val mime: String, val open: () -> InputStream?)

  /** What the intent asks: its words and the URIs taken, and how many were refused. */
  class Request(val text: String, val subject: String, val uris: List<String>, val refused: Int)

  /** The shares copied in and not yet discarded, by id. */
  private val live = HashMap<String, Share>()

  /** Folders here that are no share's ([folder]), by id. */
  private val kept = HashSet<String>()

  /**
   * The share the page has not settled yet: handed out by every [waiting]
   * until the page says a chat took it ([taken]) or it was dropped
   * ([discard]). A page that took it and then reloaded before the picker
   * came up -- the phone's lock closing the messages reloads the page as
   * the app comes to the front with the share (DeviceLock.kt,
   * ui/src/state/device-lock.ts), a renderer gone -- gets it again: a
   * share handed out once and forgotten would go with that page.
   */
  private var pending: Share? = null

  /** [share] waits for the page; one it never settled gives way, its copies removed. */
  @Synchronized
  fun offer(share: Share) {
    val was = pending
    pending = share
    if (was != null && was.id != share.id) discard(was.id)
  }

  /** The share waiting for the page, if any; it stays until [taken] or [discard]. */
  @Synchronized
  fun waiting(): Share? = pending

  /** The page put share [id] into a chat: no longer handed out; its copies stay till [discard]. */
  @Synchronized
  fun taken(id: String) {
    if (pending?.id == id) pending = null
  }

  private val root: File get() = File(cacheDir, INCOMING_DIR)

  /**
   * Copy a request's streams in as a new share; null when nothing is left
   * of it (no words, no file that could be read). What earlier processes
   * left under cache/incoming goes first. `acc` and `jid`: the chat it was
   * sent to (Share), "" for none. `describe` makes a copied file's pictures
   * (ShareThumbs, Android's decoders); null, or a throw, for none. The
   * copying is not under the lock, which the page's asks wait for
   * ([waiting], on its one thread): a cloud file may take minutes.
   */
  fun take(
    request: Request,
    sources: List<Source>,
    acc: String = "",
    jid: String = "",
    describe: ((File, String) -> Extras?)? = null,
  ): Share? {
    val (id, here) = synchronized(this) {
      val dir = root
      if (!dir.isDirectory && !dir.mkdirs()) throw IOException("cannot create $dir")
      dir.listFiles()?.forEach { if (it.name !in live && it.name !in kept) it.deleteRecursively() }
      // Kept while it fills, so nothing taken meanwhile clears it away.
      folder()
    }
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
      val mime = FileHandout.cleanMime(s.mime)
      val extras = try {
        describe?.invoke(file, mime)
      } catch (e: Exception) {
        null
      }
      files.add(Item(file.path, FileHandout.cleanName(s.name), mime, size, extras))
    }
    if (files.isEmpty() && request.text.isEmpty() && request.subject.isEmpty()) {
      discard(id)
      return null
    }
    val share = Share(id, request.text, request.subject, files, skipped, acc, jid)
    synchronized(this) {
      live[id] = share
      kept.remove(id)
    }
    return share
  }

  /** A new folder beside the shares' for a tray whose picture is being edited (PictureEdits), its id; it stays until [discard]. */
  @Synchronized
  fun folder(): Pair<String, File> {
    val id = UUID.randomUUID().toString()
    val here = File(root, id)
    if (!here.mkdirs()) throw IOException("cannot create $here")
    kept.add(id)
    return Pair(id, here)
  }

  /** The folder `id` an earlier process made is still wanted. */
  @Synchronized
  fun keep(id: String) {
    kept.add(id)
  }

  /** Whether folder `id` is one of [folder]'s or [keep]'s still wanted. */
  @Synchronized
  fun keeps(id: String): Boolean = id in kept

  /** A share's copies removed: sent or dropped from the tray, cancelled, or replaced before the page took it. */
  @Synchronized
  fun discard(id: String) {
    if (pending?.id == id) pending = null
    val known = live.remove(id) != null
    if (!kept.remove(id) && !known) return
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
    private var shared: ShareInbox? = null

    /**
     * The process's inbox for [cacheDir]: one for every window of the
     * process, so a share waiting for the page outlives an activity
     * recreated under it (a renderer gone, a fresh window).
     */
    @Synchronized
    fun of(cacheDir: File): ShareInbox =
      shared?.takeIf { it.cacheDir == cacheDir } ?: ShareInbox(cacheDir).also { shared = it }

    /** A fresh process's inbox from the next [of] on (src/test, one per test). */
    @Synchronized
    internal fun forget() {
      shared = null
    }

    const val ACTION_SEND = "android.intent.action.SEND"
    const val ACTION_SEND_MULTIPLE = "android.intent.action.SEND_MULTIPLE"

    /** The URIs this process handed out last (Share, the log's Send), which a share back into it may name. */
    val handedOut = HandedOut()

    /** Under the cache dir; no provider serves it. */
    const val INCOMING_DIR = "incoming"

    /** At most this many files in one share; the rest are skipped. */
    const val MAX_FILES = 32

    /** At most this many bytes in one share, FileHandout's bound the other way. */
    const val MAX_BYTES = FileHandout.MAX_BYTES

    /** The words, at most this many characters: a field's worth, not a book. */
    const val MAX_TEXT = 64 * 1024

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
      handedOut: HandedOut? = null,
    ): Request? {
      if (action != ACTION_SEND && action != ACTION_SEND_MULTIPLE) return null
      val words = cap(text)
      val about = cap(subject)
      val unique = streams.distinct()
      // One of ours only as the very URI this app just handed out (HandedOut):
      // the log's Send, with this app picked in the share sheet to send it on.
      val ok = unique.filter { accepts(it, packageName, ownProvider) || handedOut?.take(it) == true }
      val uris = ok.take(maxFiles)
      val refused = unique.size - uris.size
      if (words.isEmpty() && about.isEmpty() && uris.isEmpty()) return null
      return Request(words, about, uris, refused)
    }

    /**
     * A content:// URI of another app's provider; never file://, never one
     * of ours. The authority is compared as the resolver reads it: up to the first `/`, `?` or `#`,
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

/**
 * The content:// URIs of our own providers this app has just handed to the
 * share sheet (FileHandout's Share, the log's Send), each taken back once
 * within [keepMs]. ShareInbox refuses every URI of ours -- no app may have
 * us copy our own private files into a chat -- and so refused the log the
 * owner sent from Settings to this very app, to send it on to a chat
 * (2026-12-17: four times, nothing happened). A URI the user handed out a
 * moment ago is no secret of ours: it is let back in, that one, once.
 *
 * Plain JVM, so src/test runs it.
 */
class HandedOut(
  private val keepMs: Long = KEEP_MS,
  private val max: Int = MAX,
  private val now: () -> Long = System::currentTimeMillis,
) {
  private val given = LinkedHashMap<String, Long>()

  /** `uri` handed out now. */
  @Synchronized
  fun add(uri: String) {
    prune()
    given.remove(uri)
    given[uri] = now()
    while (given.size > max) given.remove(given.keys.first())
  }

  /** Whether `uri` was handed out within [keepMs]; forgotten once asked. */
  @Synchronized
  fun take(uri: String): Boolean {
    prune()
    return given.remove(uri) != null
  }

  private fun prune() {
    val cut = now() - keepMs
    given.entries.removeAll { it.value < cut }
  }

  companion object {
    const val KEEP_MS = 10 * 60 * 1000L
    const val MAX = 8
  }
}
