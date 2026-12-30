package im.another.messenger

import android.content.Context
import android.graphics.Bitmap
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import androidx.core.app.NotificationCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.security.KeyStore
import java.util.Base64
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * What the app calls the chats it showed lately and their pictures, small,
 * for the notices of a process that cannot ask: one a push started, or one
 * whose messages are closed. Without it such a notice named a contact as
 * it names a stranger, "Name (address)", with no picture (docs/push.md,
 * "Who it is from").
 *
 * Only a name the app itself shows alone is kept, as the page's list of
 * recent chats says it (`chatShortcuts`, stranger-name.ts `chatTitle`): a
 * title with an address or a network beside the name is a stranger's, and
 * takes away what was kept for that chat. Nothing of a push or of a
 * message gets in here, and a name is found by the whole address alone, so
 * nobody comes to a contact's name by calling themselves so. Where there is
 * any doubt nothing is kept, and the notice shows the address. The page
 * lists a few chats only: the room left goes to the other contacts of the
 * backend's chat list, the latest first, by the name their notices with
 * words have (PushConnect.aloneName), with no picture.
 *
 * On the disk it is one file, sealed under a Keystore key of its own that
 * needs nobody there (as the call tier's, DeviceUnlock: a push behind the
 * lock screen reads it), out of the backups; at most [MAX] chats, a picture
 * of [SIDE] pixels and [PICTURE_MAX] bytes each. It goes with the account
 * and with the store (Leaving).
 *
 * A store that opens only with a passphrase (the phone keeps no key to it)
 * lets nothing about its contacts out without one: nothing is kept beside
 * it, and what was goes as "Unlock with this device" is turned off
 * (DeviceUnlock.forget), or at the latest as the store is next open
 * ([allowed]).
 */
object ChatFaces {
  const val FILE = "chat-faces.sealed"

  /** The most chats kept, the ones the page named last. */
  const val MAX = 64

  /** A picture's longest side, in pixels, and its most bytes: one larger is not kept. */
  const val SIDE = 128
  const val PICTURE_MAX = 16 * 1024

  /** The longest name kept, in characters. */
  private const val NAME_MAX = 200

  private const val VERSION: Byte = 1
  private const val KEY_BYTES = 32
  private const val IV_BYTES = 12
  private const val TRANSFORM = "AES/GCM/NoPadding"
  private val AAD = "another.im chat faces v1".toByteArray()

  /** `acc` as the app spells it; `tag`: what the picture was made from (ChatShortcuts.tagOf), "" for none. */
  private class Face(val acc: String, val name: String, val room: Boolean, val tag: String, val picture: ByteArray?) {
    val bitmap: Bitmap? by lazy { picture?.let { SmallBitmap.decode(it, SIDE) } }
  }

  /** Seals the file's key. */
  @Volatile
  internal var sealer: DeviceUnlock.Sealer = KeystoreSealer

  /** By chat key (ChatNotices.key), least recently named first; null until read. */
  private var faces: LinkedHashMap<String, Face>? = null

  /** Counts the removals: a list on its way to the worker since before one is not kept. */
  private var gone = 0

  /** The chats of the page's last list, by key; the worker's. */
  private var listed: Set<String> = emptySet()

  /** One write at a time, each of what is kept as it begins. */
  private val disk = Any()

  @Volatile
  private var worker: ExecutorService? = null

  private fun worker(): ExecutorService = worker ?: synchronized(this) {
    worker ?: Executors.newSingleThreadExecutor { r -> Thread(r, "chat-faces").apply { isDaemon = true } }.also { worker = it }
  }

  private fun file(context: Context) = File(context.noBackupFilesDir, FILE)

  // -- what is kept -------------------------------------------------------------

  /** A chat as the page's list has it, and its picture with what that was made from. */
  class Told(val entry: ChatShortcuts.Entry, val tag: String, val picture: Bitmap?)

  /**
   * The name the app shows alone for `jid`, or "": a title with something in
   * brackets at its end is a stranger's (the address, or the network), or
   * cannot be told from one; the address itself is no name.
   */
  internal fun known(title: String, jid: String): String {
    val name = title.trim()
    if (name.isEmpty() || name.length > NAME_MAX || (name.endsWith(")") && '(' in name)) return ""
    val address = NoticeWho.address(jid)
    if (name.equals(jid, ignoreCase = true) || name.equals(address, ignoreCase = true) || name == NoticeWho.title("", address)) return ""
    return name
  }

  /** A chat of a name of its own: not a room's private message nor a device's (a resource), a Telegram secret chat, nor the chat with oneself. */
  private fun keeps(acc: String, jid: String): Boolean =
    '/' !in jid && !PushConnect.telegramSecret(jid) && PushNotices.noticeJid(acc) != PushNotices.noticeJid(jid)

  /**
   * Whether anything may be kept here: beside a store this phone keeps the
   * key to, or a plain one. `status` is the store's own (`storage status`),
   * asked where the phone keeps no key; null where nobody answers, and then
   * nothing is added.
   */
  private fun allowed(context: Context, status: () -> String?): Boolean? =
    if (DeviceUnlock.saved(context)) true else status()?.let { it == "plaintext" }

  private fun status(): String? =
    runCatching { JSONObject(NativeCalls.requestOrError("storage", "status", "{}")).opt("ok") as? String }.getOrNull()

  /**
   * The store is open, as `status` has it, or `acc`'s session is up over it
   * (LiveNotices.opened): what is kept goes where it may not be, else is
   * held against the chat list.
   */
  fun opened(context: Context, status: String, acc: String = "") {
    if (allowed(context) { status } == false) forget(context, "") else check(context, acc)
  }

  /**
   * The page's recent chats, newest first (ChatShortcuts.publish): kept on a
   * thread of its own. One that left the list may be of somebody removed,
   * which the list does not say: the backend is asked ([check]).
   */
  fun told(context: Context, chats: List<Told>) {
    val app = context.applicationContext ?: context
    val since = synchronized(this) { gone }
    worker().execute {
      when (allowed(app, ::status)) {
        true -> Unit
        false -> return@execute forget(app, "")
        null -> return@execute
      }
      val made = chats.filter { keeps(it.entry.acc, it.entry.jid) }
      val changed = synchronized(this) {
        if (since != gone) return@execute
        val kept = load(app) ?: return@execute
        var changed = false
        for (t in made.asReversed()) {
          val key = PushNotices.keyOf(t.entry.acc, t.entry.jid)
          val was = kept.remove(key)
          val name = known(t.entry.name, t.entry.jid.removeSuffix("?join"))
          if (name.isEmpty()) {
            changed = changed || was != null
            continue
          }
          // No picture named is one not loaded yet: the one kept stays.
          val same = was != null && (t.picture == null || was.tag == t.tag)
          val room = t.entry.jid.endsWith("?join")
          val now = if (same) Face(t.entry.acc, name, room, was!!.tag, was.picture) else Face(t.entry.acc, name, room, t.tag, t.picture?.let(::small))
          val unchanged = same && was!!.name == name && was.room == room
          kept[key] = if (unchanged) was!! else now
          changed = changed || !unchanged
        }
        while (kept.size > MAX) {
          kept.remove(kept.keys.first())
          changed = true
        }
        changed
      }
      if (changed) save(app)
      val now = chats.map { PushNotices.keyOf(it.entry.acc, it.entry.jid) }.toSet()
      val left = synchronized(this) { (listed - now).mapNotNull { faces?.get(it)?.acc } }.toSet()
      listed = now
      for (acc in left) ask(app, acc, since)
    }
  }

  /** What is kept of `acc`, "" for every account, held against the backend's chat lists, where it gives them. */
  fun check(context: Context, acc: String = "") {
    val app = context.applicationContext ?: context
    val since = synchronized(this) { gone }
    worker().execute {
      val of = if (acc.isEmpty()) "" else PushNotices.keyOf(acc, "")
      val accs = synchronized(this) { load(app)?.filterKeys { it.startsWith(of) }?.values?.map { it.acc }?.toMutableSet() } ?: return@execute
      if (acc.isNotEmpty() && accs.none { PushNotices.noticeJid(it) == PushNotices.noticeJid(acc) }) accs.add(acc)
      for (a in accs) ask(app, a, since)
    }
  }

  /** On the worker, so that a list of the page's said after the answer comes after it. A refusal (the messages closed) changes nothing. */
  private fun ask(context: Context, acc: String, since: Int) {
    val list = runCatching { JSONObject(NativeCalls.requestOrError("chatlist", "get", JSONObject().put("acc", acc).toString())).opt("ok") as? JSONArray }.getOrNull() ?: return
    if (hold(context, acc, PushConnect.chats(list), since, allowed(context, ::status) == true)) save(context)
  }

  /** `acc`'s whole chat list as a headless run has it; an empty one is one not known. */
  fun checked(context: Context, acc: String, chats: Map<String, PushConnect.Chat>) {
    if (chats.isEmpty()) return
    val app = context.applicationContext ?: context
    val since = synchronized(this) { gone }
    worker().execute { if (hold(app, acc, chats, since, allowed(app) { null } == true)) save(app) }
  }

  /**
   * What the page would show alone for a chat now, of what is kept of it:
   * the name as the list has it, the one kept where the list has none, or
   * null, and it goes: no contact any more, or a name that came with their
   * own message. Such a name stands alone only behind a gateway that vouches
   * for it, which the page alone knows: it stays as the page said it, and
   * another is not taken here.
   */
  private fun alone(face: Face, row: PushConnect.Chat?, jid: String): String? = when {
    row == null -> null
    face.room -> face.name
    row.stranger || !row.contact -> null
    row.carried -> PushConnect.aloneName(row, jid, face.name).ifEmpty { null }
    else -> known(row.name, jid).ifEmpty { face.name }
  }

  /** What is kept of `acc` held against its chat list, its other contacts added where there is room (`add`); whether that changed it. */
  private fun hold(context: Context, acc: String, chats: Map<String, PushConnect.Chat>, since: Int, add: Boolean): Boolean = synchronized(this) {
    if (since != gone) return false
    val kept = load(context) ?: return false
    val rows = HashMap<String, PushConnect.Chat>()
    for ((jid, c) in chats) rows[PushNotices.keyOf(acc, jid)] = c
    val of = PushNotices.keyOf(acc, "")
    var changed = false
    for (key in kept.keys.filter { it.startsWith(of) }) {
      val face = kept[key]!!
      val name = alone(face, rows[key], key.substring(of.length))
      if (name == face.name) continue
      changed = true
      if (name == null) kept.remove(key) else kept[key] = Face(face.acc, name, face.room, face.tag, face.picture)
    }
    if (!add) return changed
    val more = chats.entries.filter { (jid, _) -> keeps(acc, jid) && PushNotices.keyOf(acc, jid) !in kept }
      .mapNotNull { (jid, c) -> known(PushConnect.aloneName(c, jid), jid).ifEmpty { null }?.let { Triple(PushNotices.keyOf(acc, jid), it, c.last) } }
      .sortedByDescending { it.third }.take(maxOf(0, MAX - kept.size))
    if (more.isEmpty()) return changed
    // Before the page's own, so that these are the first to go.
    val before = LinkedHashMap(kept)
    kept.clear()
    for ((key, name, _) in more.asReversed()) kept[key] = Face(acc, name, false, "", null)
    kept.putAll(before)
    true
  }

  private fun small(b: Bitmap): ByteArray? {
    val long = maxOf(b.width, b.height)
    val s = if (long <= SIDE) b else Bitmap.createScaledBitmap(b, maxOf(1, b.width * SIDE / long), maxOf(1, b.height * SIDE / long), true)
    val out = ByteArrayOutputStream()
    if (!s.compress(Bitmap.CompressFormat.WEBP_LOSSY, 80, out)) return null
    return out.toByteArray().takeIf { it.size in 1..PICTURE_MAX }
  }

  // -- what the notices ask -----------------------------------------------------

  private fun face(context: Context, key: String): Face? = synchronized(this) { load(context)?.get(ChatNotices.key(key)) }

  /** What the app calls the person of a one-to-one chat, "" for one not known. */
  fun nameOf(context: Context, key: String): String = face(context, key)?.takeIf { !it.room }?.name.orEmpty()

  /**
   * The title of a notice for `key`'s chat with `jid`: a contact's own name
   * in place of the address, alone or beside a name nobody vouched for. Any
   * other title ("nick · room", "Secret chat") stays.
   */
  fun titled(context: Context, key: String, jid: String, title: String): String =
    if (!NoticeWho.addressed(title, NoticeWho.address(jid))) title else nameOf(context, key).ifEmpty { title }

  /** The kept picture of `key`'s chat, or null. Reads nothing: null before [ready]. */
  fun picture(key: String): Bitmap? = synchronized(this) { faces?.get(ChatNotices.key(key)) }?.bitmap

  /** What is kept, read from the disk where it was not yet ([picture]). */
  fun ready(context: Context) {
    synchronized(this) { load(context) }
  }

  /** The picture on a notice that shows no words, beside the name the app knows: never beside an address. */
  fun onto(b: NotificationCompat.Builder, n: ChatNotices.Notice) {
    if (NoticeWho.addressed(n.title, NoticeWho.address(n.jid))) return
    val p = picture(n.key) ?: return
    b.setLargeIcon(p)
  }

  // -- the end of it ------------------------------------------------------------

  /** `acc` was removed here, "" for every account. */
  fun forget(context: Context, acc: String) {
    val all = synchronized(this) {
      gone++
      val kept = if (acc.isEmpty()) null else load(context)
      val of = PushNotices.keyOf(acc, "")
      kept?.keys?.removeAll { it.startsWith(of) }
      // Not to be read now: all of it goes rather than the account's names staying.
      if (kept.isNullOrEmpty()) faces = null
      kept.isNullOrEmpty()
    }
    if (!all) return save(context)
    synchronized(disk) {
      file(context).delete()
      File(file(context).path + ".new").delete()
    }
    if (acc.isEmpty()) runCatching { sealer.forget() }.onFailure { PushLog.warn("the chats' names: the Keystore entry stays: $it") }
  }

  // -- the disk -----------------------------------------------------------------

  /** Under the lock: what is kept, or null while the Keystore does not answer (asked again next time). A file that opens no more is taken away. */
  private fun load(context: Context): LinkedHashMap<String, Face>? {
    faces?.let { return it }
    val f = file(context)
    if (!f.isFile) return LinkedHashMap<String, Face>().also { faces = it }
    return try {
      parse(open(f.readBytes())).also { faces = it }
    } catch (e: Exception) {
      val passing = e !is AEADBadTagException && e !is IllegalArgumentException && e !is IndexOutOfBoundsException && e !is org.json.JSONException &&
        UnlockFailure.fromKeystore(e).let { it == UnlockFailure.KEYSTORE || it == UnlockFailure.NOT_CONFIRMED }
      PushLog.warn("the chats' names could not be read (${e.javaClass.simpleName})${if (passing) "" else ", taken away"}")
      if (passing) return null
      f.delete()
      LinkedHashMap<String, Face>().also { faces = it }
    }
  }

  private fun save(context: Context) {
    synchronized(disk) { write(context, synchronized(this) { faces?.let(::toJson) } ?: return) }
  }

  private fun write(context: Context, text: String) {
    val f = file(context)
    val next = File(f.path + ".new")
    try {
      next.writeBytes(seal(text.toByteArray()))
      if (!next.renameTo(f)) throw java.io.IOException("not put in place")
    } catch (e: Exception) {
      // The old file may name somebody who is to be forgotten.
      PushLog.warn("the chats' names were not kept (${e.javaClass.simpleName})")
      next.delete()
      f.delete()
    }
  }

  private fun toJson(kept: Map<String, Face>): String {
    val a = JSONArray()
    for ((key, f) in kept) a.put(JSONObject().put("k", key).put("a", f.acc).put("n", f.name).put("r", f.room).put("t", f.tag).put("p", f.picture?.let { Base64.getEncoder().encodeToString(it) } ?: ""))
    return a.toString()
  }

  private fun parse(plain: ByteArray): LinkedHashMap<String, Face> {
    val a = JSONArray(String(plain))
    val out = LinkedHashMap<String, Face>()
    for (i in 0 until a.length()) {
      val o = a.getJSONObject(i)
      out[o.getString("k")] = Face(o.getString("a"), o.getString("n"), o.optBoolean("r"), o.optString("t"), o.optString("p").ifEmpty { null }?.let { Base64.getDecoder().decode(it) })
    }
    return out
  }

  /** `version | length of the sealed key (2) | the sealed key | iv | ciphertext+tag`, the key a new one each time. */
  private fun seal(plain: ByteArray): ByteArray {
    val key = ByteArray(KEY_BYTES).also { java.security.SecureRandom().nextBytes(it) }
    try {
      val sealed = sealer.seal(key)
      val c = Cipher.getInstance(TRANSFORM)
      c.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"))
      c.updateAAD(AAD)
      return byteArrayOf(VERSION, (sealed.size shr 8).toByte(), sealed.size.toByte()) + sealed + c.iv + c.doFinal(plain)
    } finally {
      key.fill(0)
    }
  }

  private fun open(blob: ByteArray): ByteArray {
    require(blob.size > 3 && blob[0] == VERSION) { "not of this version" }
    val at = 3 + (((blob[1].toInt() and 0xff) shl 8) or (blob[2].toInt() and 0xff))
    val key = sealer.open(blob.copyOfRange(3, at))
    try {
      val c = Cipher.getInstance(TRANSFORM)
      c.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, blob, at, IV_BYTES))
      c.updateAAD(AAD)
      return c.doFinal(blob, at + IV_BYTES, blob.size - at - IV_BYTES)
    } finally {
      key.fill(0)
    }
  }

  /** An AES-256-GCM key of the Keystore (the TEE: StrongBox is slow, and nothing here opens a message), with no person asked. */
  object KeystoreSealer : DeviceUnlock.Sealer {
    const val ALIAS = "anotherim-chat-faces"
    private const val STORE = "AndroidKeyStore"

    private fun keyStore() = KeyStore.getInstance(STORE).apply { load(null) }

    private fun make(): SecretKey = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE).run {
      init(
        KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
          .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
          .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
          .setKeySize(256)
          .build(),
      )
      generateKey()
    }

    override fun seal(plain: ByteArray): ByteArray {
      val c = Cipher.getInstance(TRANSFORM)
      c.init(Cipher.ENCRYPT_MODE, keyStore().getKey(ALIAS, null) as? SecretKey ?: make())
      c.updateAAD(AAD)
      return c.iv + c.doFinal(plain)
    }

    override fun open(sealed: ByteArray): ByteArray {
      val key = keyStore().getKey(ALIAS, null) as? SecretKey ?: throw PresenceUnlock.KeyGone("no Keystore key")
      val c = Cipher.getInstance(TRANSFORM)
      c.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, sealed, 0, IV_BYTES))
      c.updateAAD(AAD)
      return c.doFinal(sealed, IV_BYTES, sealed.size - IV_BYTES)
    }

    override fun forget() = keyStore().deleteEntry(ALIAS)
  }

  // -- the tests ----------------------------------------------------------------

  internal fun drain() {
    worker().submit { }.get(10, TimeUnit.SECONDS)
  }

  /** As a new process has it. */
  internal fun restartedForTest() {
    drain()
    synchronized(this) { faces = null }
    worker().submit { listed = emptySet() }.get(10, TimeUnit.SECONDS)
  }
}
