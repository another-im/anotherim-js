package im.another.messenger

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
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
 * The chats as Android's conversations: a long-lived dynamic shortcut per recent chat, with the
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
 * memory; a small copy of each, sealed, is ChatFaces'.
 *
 * A shortcut shows who the chat is with, outside the app, so they exist only
 * while the messages are open: when the messages lock with the phone
 * (ShellNotifications.sealAll) every shortcut goes ([drop]); the person's
 * return publishes the last list again ([reopen]). A sealed notice never
 * names one. A screen that goes off and comes back within the phone's lock
 * delay never showed a keyguard: the set is only held back meanwhile
 * ([hold]), not torn down and pushed again with its pictures; the teardown waits for a keyguard that locked.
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

  /** A shortcut as pushed: the chat, its rank and the picture it carries (the same object while the page's `data:` URL is the same). */
  private data class Live(val entry: Entry, val rank: Int, val picture: Bitmap?)

  /** The ids published now, with the chat each opens (the page's JID, for a direct share). */
  private val live = LinkedHashMap<String, Live>()

  /** A chat's picture and what it was decoded from ([tagOf]): the same `data:` URL again is not decoded again (A-9). */
  private class Picture(val tag: String, val bitmap: Bitmap)

  /** The pictures, by chat key (ChatNotices.key), least recently used first. */
  private val pictures = object : LinkedHashMap<String, Picture>(16, 0.75f, true) {
    override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Picture>?): Boolean = size > MAX_PICTURES
  }

  /** Whether the messages are locked with the phone: nothing is published until [reopen]. */
  @Volatile
  private var closed = false

  /** Whether the system's set is not [last] as it stands: torn down ([drop]), or the page's list changed while [closed]. */
  private var stale = false

  /** Whether the set is held back ([hold]) and not torn down: a keyguard found locked takes it ([keyguardLocked]). */
  private var held = false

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

  /** What a `data:` URL is told apart by: its length and hash, cheap beside a base64 and a bitmap decode. */
  fun tagOf(dataUrl: String): String = "${dataUrl.length}:${dataUrl.hashCode()}"

  // -- the system ---------------------------------------------------------------

  /** A picture from a `data:` URL, scaled to at most [ICON_PX]; null when there is none or it does not decode. */
  fun decode(dataUrl: String): Bitmap? {
    val bytes = bytesOf(dataUrl) ?: return null
    // Never decoded whole: the page hands the published bytes over as they are (SmallBitmap).
    return SmallBitmap.decode(bytes, ICON_PX)
  }

  /** The chat's picture as the page gave it with a notice (`data:` URL, "" for none): kept for its notice and shortcut. */
  @Synchronized
  fun remember(key: String, dataUrl: String) {
    if (dataUrl.isEmpty()) return
    val k = ChatNotices.key(key)
    val tag = tagOf(dataUrl)
    // Every notice brings the picture: decoded once, until it changes.
    if (pictures[k]?.tag == tag) return
    decode(dataUrl)?.let { pictures[k] = Picture(tag, it) }
  }

  /** The chat's picture, if the page gave one, to this process or to one before it (ChatFaces). */
  @Synchronized
  fun picture(key: String): Bitmap? = pictures[ChatNotices.key(key)]?.bitmap ?: ChatFaces.picture(key)

  /** The chat's icon: its picture, or none (the system draws the name's initial or the app's icon). */
  fun icon(key: String): IconCompat? = picture(key)?.let { IconCompat.createWithBitmap(it) }

  /** The page's recent chats (`chatShortcuts`): published as the shortcuts, the ones it no longer lists removed. */
  @Synchronized
  fun publish(context: Context, json: String) {
    val list = parse(json)
    for (e in list) remember(PushNotices.keyOf(e.acc, e.jid), e.avatar)
    // What a notice of a process without the page names them by (ChatFaces).
    ChatFaces.told(context, list.map { e -> pictures[ChatNotices.key(PushNotices.keyOf(e.acc, e.jid))]?.takeIf { e.avatar.isNotEmpty() }.let { ChatFaces.Told(e, it?.tag.orEmpty(), it?.bitmap) } })
    // The pictures are in [pictures] now; the list kept holds none.
    val next = list.map { it.copy(avatar = "") }
    if (next != last) stale = true
    last = next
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

  /**
   * The name a published shortcut (`id`, [idOf]) carries as its label, or
   * null when it is not up: what the shade titles the chat's conversation
   * by (ShellNotifications.post, ChatNotices.titled).
   */
  @Synchronized
  fun labelOf(id: String): String? = live[id]?.entry?.name?.ifEmpty { null }

  /**
   * The chat a direct share names (MainActivity.receiveShare): the account
   * and the JID as the page knows it, or null. Only an id this app
   * published counts: any app can put
   * an EXTRA_SHORTCUT_ID on a share, and an id made up for a chat would
   * skip the picker; the system's own direct share names a shortcut it
   * still holds. Even so the id is derived, so an app that knows the
   * account and the JID can name a published one: the page opens that
   * chat with the share in its composer, nothing sent, the user sees
   * where it goes (ui/src/state/share-in.ts).
   */
  @Synchronized
  fun chatOf(context: Context, id: String?): Pair<String, String>? {
    if (id == null) return null
    live[id]?.let { return it.entry.acc to it.entry.jid }
    last.firstOrNull { idOf(PushNotices.keyOf(it.acc, it.jid)) == id }?.let { return it.acc to it.jid }
    val key = keyOf(id) ?: return null
    val held = try {
      ShortcutManagerCompat.getShortcuts(context, ShortcutManagerCompat.FLAG_MATCH_DYNAMIC or ShortcutManagerCompat.FLAG_MATCH_CACHED).any { it.id == id }
    } catch (e: RuntimeException) {
      Log.w(TAG, "the shortcuts could not be read: $e")
      false
    }
    if (!held) return null
    val at = key.indexOf('\u001f')
    return key.substring(0, at) to key.substring(at + 1)
  }

  /**
   * The messages close while the keyguard is not (yet) locked (a screen off
   * within the phone's lock delay): nothing published or added from here
   * on, the set left as it is for a [reopen] that pushes nothing. A
   * keyguard found locked later tears it down ([drop]).
   */
  @Synchronized
  fun hold() {
    closed = true
    held = true
  }

  /** The keyguard locked while the set was held back (the screen on at a lock screen): it goes now, before anyone unlocks. */
  @Synchronized
  fun keyguardLocked(context: Context) {
    if (held) drop(context)
  }

  /** The messages lock with the phone: every shortcut goes, published or kept by the system for a notice. */
  @Synchronized
  fun drop(context: Context) {
    closed = true
    held = false
    val ids = (live.keys + ShortcutManagerCompat.getDynamicShortcuts(context).map { it.id }.filter { it.startsWith(ID_PREFIX) }).distinct()
    live.clear()
    stale = true
    if (ids.isEmpty()) return
    try {
      ShortcutManagerCompat.removeLongLivedShortcuts(context, ids)
      ShortcutManagerCompat.removeAllDynamicShortcuts(context)
    } catch (e: RuntimeException) {
      Log.w(TAG, "the shortcuts could not be removed: $e")
    }
  }

  /** `acc` was logged out: its chats' shortcuts go, those the system keeps for a notice too, and their names and pictures. */
  fun forgetAccount(context: Context, acc: String) {
    if (acc.isEmpty()) return
    forgetOf(context, PushNotices.noticeJid(acc) + "\u001f")
    ChatFaces.forget(context, acc)
  }

  /** Every account's (Start over), an earlier process's too. */
  fun forgetAll(context: Context) {
    forgetOf(context, "")
    ChatFaces.forget(context, "")
  }

  @Synchronized
  private fun forgetOf(context: Context, of: String) {
    fun mine(id: String) = keyOf(id)?.startsWith(of) == true
    last = last.filter { !mine(idOf(PushNotices.keyOf(it.acc, it.jid))) }
    pictures.keys.removeAll { it.startsWith(of) }
    live.keys.removeAll { mine(it) }
    try {
      val held = ShortcutManagerCompat.getShortcuts(context, ShortcutManagerCompat.FLAG_MATCH_DYNAMIC or ShortcutManagerCompat.FLAG_MATCH_CACHED)
      val ids = held.map { it.id }.filter { mine(it) }.distinct()
      if (ids.isNotEmpty()) {
        ShortcutManagerCompat.removeLongLivedShortcuts(context, ids)
        ShortcutManagerCompat.removeDynamicShortcuts(context, ids)
      }
    } catch (e: RuntimeException) {
      Log.w(TAG, "a removed account's shortcuts could not be removed: $e")
    }
  }

  /** The person is back: the page's last list published again, where it is not up as it stands already. */
  @Synchronized
  fun reopen(context: Context) {
    if (!closed) return
    closed = false
    held = false
    if (stale) apply(context)
  }

  /** Nothing kept, as a new process starts (the tests). */
  @Synchronized
  fun forget() {
    last = emptyList()
    live.clear()
    pictures.clear()
    closed = false
    stale = false
    held = false
  }

  /**
   * [last] as the published set: each pushed, newest ranked first; ours not
   * in it removed. One the system holds already, as pushed (the same chat,
   * rank and picture), is not pushed again: every push rewrites the
   * system's files and a background app's are rate-limited (A-4).
   */
  private fun apply(context: Context) {
    val want = last.map { idOf(PushNotices.keyOf(it.acc, it.jid)) }
    val old = live.keys.filter { it !in want }
    if (old.isNotEmpty()) {
      try {
        ShortcutManagerCompat.removeDynamicShortcuts(context, old)
      } catch (e: RuntimeException) {
        Log.w(TAG, "old shortcuts not removed: $e")
      }
      old.forEach { live.remove(it) }
    }
    val have = try {
      ShortcutManagerCompat.getDynamicShortcuts(context).map { it.id }.toSet()
    } catch (e: RuntimeException) {
      emptySet()
    }
    var all = true
    last.forEachIndexed { i, e ->
      val key = PushNotices.keyOf(e.acc, e.jid)
      val id = idOf(key)
      if (id in have && live[id] == Live(e, i, picture(key))) return@forEachIndexed
      if (!push(context, e, i)) all = false
    }
    stale = !all
  }

  private fun push(context: Context, e: Entry, rank: Int): Boolean {
    val key = PushNotices.keyOf(e.acc, e.jid)
    val id = idOf(key)
    val picture = picture(key)
    val icon = picture?.let { IconCompat.createWithBitmap(it) } ?: IconCompat.createWithResource(context, R.mipmap.ic_launcher)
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
      live[id] = Live(e, rank, picture)
      true
    } catch (ex: RuntimeException) {
      Log.w(TAG, "a shortcut was refused: $ex")
      false
    }
  }

  /** Whether `intent` (a share) names one of our chats' shortcuts. */
  fun sharedTo(context: Context, intent: Intent): Pair<String, String>? = chatOf(context, intent.getStringExtra(ShortcutManagerCompat.EXTRA_SHORTCUT_ID))
}
