package im.another.messenger

import android.net.Uri
import java.net.URLEncoder

/**
 * Who a notice and its PendingIntents are, apart from what a sender can
 * choose (the native audit N3-1, the desktop's B2-M2).
 *
 * A chat's notice was `key.hashCode()` of its `acc\u001fjid` key, and so
 * were its intents' request codes: a 32-bit linear hash, so a stranger
 * could pick a JID whose key hashed to a contact's chat (and take over its
 * notice and its Reply's record), to the ongoing call's id or to a
 * service's. Now:
 *
 * - every chat notice is posted under one fixed id, [CHAT_ID], with the
 *   full key as its tag: two chats are two notices whatever their keys
 *   hash to, and no chat reaches an untagged id (a service's, the call's,
 *   the summary's);
 * - every PendingIntent of a chat carries the full key as its data
 *   ([chatData]): `Intent.filterEquals` tells two chats apart, so each
 *   has a record of its own, and the receiver checks the extras it reads
 *   against that data ([sameChat]);
 * - a ringing call's notice, which a foreground service must hold by id
 *   alone (`startForeground` takes no tag), gets an id handed out here
 *   from a range of its own ([ring]), never derived from the caller.
 */
object NoticeIds {
  /** Every chat's notice, tagged by its key. Apart from every untagged id. */
  const val CHAT_ID = 0x0C4A7

  /** Every missed call's notice, tagged by [missedTag]. */
  const val MISSED_ID = 0x0C4A8

  /** Every "Saved to Downloads" notice, tagged by the file's URI. */
  const val SAVED_ID = 0x0C4A9

  /** Every "Somebody was mentioned" notice, tagged by its room's key (MentionNotices). */
  const val MENTION_ID = 0x0C4AA

  /** The rings' ids: [RING_BASE] + 4 × slot, each slot with room for its three request codes (+1..+3). */
  const val RING_BASE = 0x0D0000
  const val RING_SLOTS = 1024

  /** The data scheme of the shell's own notice intents; nothing outside the app handles it. */
  const val SCHEME = "anotherim-notice"

  /** A missed call's tag. */
  fun missedTag(acc: String, peer: String): String = "missed\u001f$acc\u001f$peer"

  /** The data string of `kind`'s intent for `key` ("chat", "missed"): the whole key, encoded. */
  fun dataString(kind: String, key: String): String = "$SCHEME://$kind/" + URLEncoder.encode(key, "UTF-8")

  fun chatData(key: String): Uri = Uri.parse(dataString("chat", key))

  fun mentionData(key: String): Uri = Uri.parse(dataString("mention", key))

  fun missedData(acc: String, peer: String): Uri = Uri.parse(dataString("missed", missedTag(acc, peer)))

  /**
   * Whether a press's extras name one chat throughout: `data` is the record's
   * own for `key`, and `key` is `acc`'s chat with `jid`. Pure.
   */
  fun sameChat(data: String?, key: String, acc: String, jid: String): Boolean =
    key.isNotEmpty() && acc.isNotEmpty() && jid.isNotEmpty() &&
      data == dataString("chat", key) &&
      key == ChatNotices.key(PushNotices.keyOf(acc, jid))

  private val rings = LinkedHashMap<String, Int>()

  /** The ring notice id of `key`, handed out once per ringing key (the oldest's slot taken back when all are out). */
  @Synchronized
  fun ring(key: String): Int {
    rings[key]?.let { return it }
    val used = rings.values.toHashSet()
    val free = (0 until RING_SLOTS).map { RING_BASE + 4 * it }.firstOrNull { it !in used }
    val id = free ?: rings.remove(rings.keys.first())!!
    rings[key] = id
    return id
  }

  /** The id `key` rings under now, or null. */
  @Synchronized
  fun ringOf(key: String): Int? = rings[key]

  /** `key` rings no more: its slot is free again. */
  @Synchronized
  fun releaseRing(key: String) {
    rings.remove(key)
  }

  /** Whether `id` is one [ring] hands out. */
  fun isRing(id: Int): Boolean = id >= RING_BASE && id < RING_BASE + 4 * RING_SLOTS && (id - RING_BASE) % 4 == 0
}
