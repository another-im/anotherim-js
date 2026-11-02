package im.another.messenger

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Log
import androidx.core.app.Person
import androidx.core.content.LocusIdCompat
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import org.json.JSONArray
import org.json.JSONException
import java.net.URLDecoder
import java.net.URLEncoder
import java.util.Base64

/**
 * The chats as Android's conversations (the shell audit of 2026-11-02,
 * android-3): a long-lived dynamic shortcut per recent chat, with the
 * contact's picture, which is what puts a chat's notice in the shade's
 * Conversations section (ShellNotifications sets its id on the notice), lists
 * the chat in the launcher's long-press menu and in the share sheet's
 * direct-share row (res/xml/shortcuts.xml's share target; a share sent so
 * comes to MainActivity with the shortcut's id, and the page opens that
 * chat instead of its picker).
 *
 * The page says which chats (`chatShortcuts`, ui/src/state/shell-shortcuts.ts:
 * the most recent, each with its name and picture); a readable notice for a
 * chat not among them adds one of its own ([ensure]), with the picture the
 * page gave its notice, if any ([remember]). The pictures are kept in
 * memory only, never written by the shell.
 *
 * A shortcut shows who the chat is with, outside the app, so they exist only
 * while the messages are open: when the messages lock with the phone
 * (ShellNotifications.sealAll) every shortcut goes ([drop]); the person's
 * return publishes the last list again ([reopen]). A sealed notice never
 * names one.
 */
object ChatShortcuts {
  /** The share sheet's category, as res/xml/shortcuts.xml declares it. */
  const val SHARE_CATEGORY = "im.another.messenger.category.SHARE_TARGET"

  /** The most chats published: what the share sheet's row and a launcher's menu show, at most. */
  const val MAX = 8

  /** The largest side a picture is kept at, in pixels: a notice's or a shortcut's icon needs no more. */
  const val ICON_PX = 256

  /** The most pictures kept, by chat: a notice's and a shortcut's. */
  private const val MAX_PICTURES = 64

  private const val ID_PREFIX = "chat:"

  private const val TAG = "anotherim-shortcuts"

  /** A chat the page listed: `jid` as the page names it (a room's `?join` kept), `avatar` a `data:` URL or "". */
  data class Entry(val acc: String, val jid: String, val name: String, val avatar: String = "")

  /** The page's last list, newest first, kept to publish again at the person's return. */
  private var last: List<Entry> = emptyList()

  /** The ids published now, with the chat each opens (the page's JID, for a direct share). */
  private val live = LinkedHashMap<String, Entry>()

  /** The pictures, by chat key (ChatNotices.key), least recently used first. */
  private val pictures = object : LinkedHashMap<String, Bitmap>(16, 0.75f, true) {
    override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Bitmap>?): Boolean = size > MAX_PICTURES
  }

  /** Whether the messages are locked with the phone: nothing is published until [reopen]. */
  @Volatile
  private var closed = false

  // -- pure ---------------------------------------------------------------------

  /** A chat's shortcut id (and LocusId): its notice key, escaped, as the system persists ids in XML. */
  fun idOf(key: String): String = ID_PREFIX + URLEncoder.encode(ChatNotices.key(key), "UTF-8")

  /** The chat key a shortcut id names, or null for an id that is not one of ours. */
  fun keyOf(id: String?): String? {
    if (id == null || !id.startsWith(ID_PREFIX)) return null
    return try {
      URLDecoder.decode(id.substring(ID_PREFIX.length), "UTF-8").takeIf { it.contains('\u001f') }
    } catch (_: IllegalArgumentException) {
      null
    }
  }

  /** The page's list (`[{acc, jid, name, avatar}]`), newest first: a row with no account or JID dropped, one chat once, at most [MAX]. */
  fun parse(json: String): List<Entry> {
    val a = try {
      JSONArray(json)
    } catch (_: JSONException) {
      return emptyList()
    }
    val out = ArrayList<Entry>()
    val seen = HashSet<String>()
    for (i in 0 until a.length()) {
      val o = a.optJSONObject(i) ?: continue
      val acc = o.optString("acc")
      val jid = o.optString("jid")
      if (acc.isEmpty() || jid.isEmpty()) continue
      if (!seen.add(ChatNotices.key(PushNotices.keyOf(acc, jid)))) continue
      out.add(Entry(acc, jid, o.optString("name").ifEmpty { jid }, o.optString("avatar")))
      if (out.size == MAX) break
    }
    return out
  }

  /** The bytes of a `data:` URL's base64 picture, or null for anything else. */
  fun bytesOf(dataUrl: String): ByteArray? {
    if (!dataUrl.startsWith("data:image/")) return null
    val comma = dataUrl.indexOf(',')
    if (comma < 0 || !dataUrl.substring(0, comma).endsWith(";base64")) return null
    return try {
      Base64.getMimeDecoder().decode(dataUrl.substring(comma + 1)).takeIf { it.isNotEmpty() }
    } catch (_: IllegalArgumentException) {
      null
    }
  }

  // -- the system ---------------------------------------------------------------

  /** A picture from a `data:` URL, scaled to at most [ICON_PX]; null when there is none or it does not decode. */
  fun decode(dataUrl: String): Bitmap? {
    val bytes = bytesOf(dataUrl) ?: return null
    val b = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return null
    val side = maxOf(b.width, b.height)
    if (side <= ICON_PX) return b
    val scale = ICON_PX.toFloat() / side
    return Bitmap.createScaledBitmap(b, maxOf(1, (b.width * scale).toInt()), maxOf(1, (b.height * scale).toInt()), true)
  }

  /** The chat's picture as the page gave it with a notice (`data:` URL, "" for none): kept for its notice and shortcut. */
  @Synchronized
  fun remember(key: String, dataUrl: String) {
    if (dataUrl.isEmpty()) return
    decode(dataUrl)?.let { pictures[ChatNotices.key(key)] = it }
  }

  /** The chat's picture, if the page gave one. */
  @Synchronized
  fun picture(key: String): Bitmap? = pictures[ChatNotices.key(key)]

  /** The chat's icon: its picture, or none (the system draws the name's initial or the app's icon). */
  fun icon(key: String): IconCompat? = picture(key)?.let { IconCompat.createWithBitmap(it) }

  /** The page's recent chats (`chatShortcuts`): published as the shortcuts, the ones it no longer lists removed. */
  @Synchronized
  fun publish(context: Context, json: String) {
    val list = parse(json)
    for (e in list) if (e.avatar.isNotEmpty()) decode(e.avatar)?.let { pictures[ChatNotices.key(PushNotices.keyOf(e.acc, e.jid))] = it }
    // The pictures are in [pictures] now; the list kept holds none.
    last = list.map { it.copy(avatar = "") }
    if (closed) return
    apply(context)
  }

  /**
   * A readable notice's chat as a conversation (ShellNotifications.post):
   * its shortcut, made from the notice when the page has not listed the
   * chat; the id to set on the notice, or null while the messages are
   * locked or the system refuses.
   */
  @Synchronized
  fun ensure(context: Context, n: ChatNotices.Notice): String? {
    if (closed) return null
    val id = idOf(n.key)
    if (live.containsKey(id)) return id
    val e = Entry(n.acc, n.jid, n.title.ifEmpty { n.jid })
    return if (push(context, e, live.size)) id else null
  }

  /** The chat a direct share names (MainActivity.receiveShare): the account and the JID as the page knows it, or null. */
  @Synchronized
  fun chatOf(id: String?): Pair<String, String>? {
    if (id == null) return null
    live[id]?.let { return it.acc to it.jid }
    last.firstOrNull { idOf(PushNotices.keyOf(it.acc, it.jid)) == id }?.let { return it.acc to it.jid }
    val key = keyOf(id) ?: return null
    val at = key.indexOf('\u001f')
    return key.substring(0, at) to key.substring(at + 1)
  }

  /** The messages lock with the phone: every shortcut goes, published or kept by the system for a notice. */
  @Synchronized
  fun drop(context: Context) {
    closed = true
    val ids = (live.keys + ShortcutManagerCompat.getDynamicShortcuts(context).map { it.id }.filter { it.startsWith(ID_PREFIX) }).distinct()
    live.clear()
    if (ids.isEmpty()) return
    try {
      ShortcutManagerCompat.removeLongLivedShortcuts(context, ids)
      ShortcutManagerCompat.removeAllDynamicShortcuts(context)
    } catch (e: RuntimeException) {
      Log.w(TAG, "the shortcuts could not be removed: $e")
    }
  }

  /** The person is back: the page's last list published again. */
  @Synchronized
  fun reopen(context: Context) {
    if (!closed) return
    closed = false
    apply(context)
  }

  /** Nothing kept, as a new process starts (the tests). */
  @Synchronized
  fun forget() {
    last = emptyList()
    live.clear()
    pictures.clear()
    closed = false
  }

  /** [last] as the published set: each pushed, newest ranked first; ours not in it removed. */
  private fun apply(context: Context) {
    val want = last.map { idOf(PushNotices.keyOf(it.acc, it.jid)) }
    val stale = live.keys.filter { it !in want }
    if (stale.isNotEmpty()) {
      try {
        ShortcutManagerCompat.removeDynamicShortcuts(context, stale)
      } catch (e: RuntimeException) {
        Log.w(TAG, "old shortcuts not removed: $e")
      }
      stale.forEach { live.remove(it) }
    }
    last.forEachIndexed { i, e -> push(context, e, i) }
  }

  private fun push(context: Context, e: Entry, rank: Int): Boolean {
    val key = PushNotices.keyOf(e.acc, e.jid)
    val id = idOf(key)
    val icon = icon(key) ?: IconCompat.createWithResource(context, R.mipmap.ic_launcher)
    val person = Person.Builder().setName(e.name).setKey(id).setIcon(icon).setImportant(true).build()
    val open = ShellNotifications.openIntent(context, e.acc, e.jid)
    val info = ShortcutInfoCompat.Builder(context, id)
      .setShortLabel(e.name)
      .setLongLabel(e.name)
      .setIcon(icon)
      .setPerson(person)
      .setLongLived(true)
      .setLocusId(LocusIdCompat(id))
      .setCategories(setOf(SHARE_CATEGORY))
      .setRank(rank)
      .setIntent(open)
      .build()
    return try {
      ShortcutManagerCompat.pushDynamicShortcut(context, info)
      live[id] = e
      true
    } catch (ex: RuntimeException) {
      Log.w(TAG, "a shortcut was refused: $ex")
      false
    }
  }

  /** Whether `intent` (a share) names one of our chats' shortcuts. */
  fun sharedTo(intent: Intent): Pair<String, String>? = chatOf(intent.getStringExtra(ShortcutManagerCompat.EXTRA_SHORTCUT_ID))
}
