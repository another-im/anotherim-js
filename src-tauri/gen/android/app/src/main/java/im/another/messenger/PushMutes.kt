package im.another.messenger

import android.content.Context
import org.json.JSONArray
import java.time.OffsetDateTime

/**
 * The chats muted on this account (NOTIFY.md §2), as the page last told the
 * shell (the bridge's `pushMutes`, state/shell-mutes.ts), so a push for one
 * of them stays quiet while no page is up to ask. A push names its chat by the
 * sealed summary's `last-message-sender`: the contact's bare JID, or the
 * room's for a groupchat message (mod_another_fpush `include_sender`).
 *
 *  - muted outright (`notify` none): the push shows nothing;
 *  - muted with mentions getting through (a room's default): a push the
 *    server flagged as a mention of this user (the summary's `mention`,
 *    PushCrypto.open's `mention`) is shown as any message is, with sound;
 *    one without the flag shows nothing, as the server's own filter
 *    (mod_apush, apushMentionsOnly) and the live session (notify.tcl
 *    ShouldNotify) treat it: a silent "1 new message" from a room the user
 *    sees as muted read as a notification from a muted chat;
 *  - quiet (`quiet`, every message without sound): a mention rings, any
 *    other push is shown silent;
 *  - a mention in a chat muted outright is dropped too: a mention does not
 *    get past a mute that let none through;
 *  - a push with no sender, a call, or a chat not in the list: as before.
 *
 * Kept per account in the `push_mutes` preferences (not `push`, which an
 * unregistration clears), each account's list replaced whole. The decision
 * itself is plain JVM (PushMutesTest).
 */
object PushMutes {
  enum class Decision { SHOW, SILENT, DROP }

  /** One muted chat: until "" or `never` (no end) or an RFC 3339 stamp; `quiet` a chat on every message without sound. */
  data class Rule(val until: String, val mentions: Boolean, val quiet: Boolean = false)

  /** The page's list, `[{"jid","until","mentions","quiet"}]`, by lower-cased bare JID; junk reads as no rules. */
  fun parse(json: String?): Map<String, Rule> {
    if (json.isNullOrEmpty()) return emptyMap()
    val out = HashMap<String, Rule>()
    try {
      val a = JSONArray(json)
      for (i in 0 until a.length()) {
        val o = a.optJSONObject(i) ?: continue
        val jid = o.optString("jid").trim().lowercase()
        if (jid.isEmpty() || o.optBoolean("all", false)) continue
        out[jid] = Rule(o.optString("until"), o.optBoolean("mentions", false), o.optBoolean("quiet", false))
      }
    } catch (_: org.json.JSONException) {
      return emptyMap()
    }
    return out
  }

  /**
   * The rooms the page's list names as on every message (`all`): no rule of
   * a mute, and what the call tier's word of a room's message rings by
   * (SealedNotices): the room's setting lies in the closed tier.
   */
  fun loud(json: String?): Set<String> = try {
    val a = JSONArray(json ?: "[]")
    (0 until a.length()).mapNotNull { a.optJSONObject(it) }.filter { it.optBoolean("all", false) }.map { it.optString("jid").trim().lowercase() }.toSet()
  } catch (_: org.json.JSONException) {
    emptySet()
  }

  fun loud(context: Context, acc: String, room: String): Boolean =
    room.lowercase() in loud(prefs(context).getString(PushNotices.noticeJid(acc), null))

  /** Whether a mute that runs `until` still holds at `now` (ms); an unreadable stamp holds, as the page reads it. */
  fun holds(until: String, now: Long): Boolean {
    if (until.isEmpty() || until == "never") return true
    return try {
      OffsetDateTime.parse(until).toInstant().toEpochMilli() > now
    } catch (_: java.time.format.DateTimeParseException) {
      true
    }
  }

  /** What becomes of a push for `jid` (the summary's sender, maybe empty), `call` a call's, `mention` one flagged a mention of this user. */
  fun decide(rules: Map<String, Rule>, jid: String, call: Boolean, now: Long = System.currentTimeMillis(), mention: Boolean = false): Decision {
    if (call || jid.isEmpty()) return Decision.SHOW
    // A push's sender is a bare JID; a MUC PM's notice key (room/nick) is
    // its own chat, never the room's.
    val rule = rules[jid.lowercase()] ?: return Decision.SHOW
    if (!holds(rule.until, now)) return Decision.SHOW
    if (rule.quiet) return if (mention) Decision.SHOW else Decision.SILENT
    if (!rule.mentions) return Decision.DROP
    return if (mention) Decision.SHOW else Decision.DROP
  }

  /** Whether a notice keyed `acc\u001fjid` (ShellNotifications) is for a chat of `acc` muted outright. */
  fun silenced(rules: Map<String, Rule>, acc: String, key: String, now: Long = System.currentTimeMillis()): Boolean {
    val at = key.indexOf('\u001f')
    if (at < 0 || PushNotices.noticeJid(key.substring(0, at)) != PushNotices.noticeJid(acc)) return false
    val jid = key.substring(at + 1)
    if (jid.isEmpty()) return false
    // Muted outright only: a mentions-only room's notice may be a mention's.
    val rule = rules[jid.lowercase()] ?: return false
    return holds(rule.until, now) && !rule.mentions && !rule.quiet
  }

  /**
   * What the page's own mute cache says of a live notice (state/mute.ts
   * `silences`), for the notices a push's backend posts with no page up
   * (PushConnect.notice): quiet while the chat's mute holds, unless this is
   * a mention and mentions get through. `jid` is the chat's own, a room's
   * `room@service?join`, whose rule the page keeps under the bare JID.
   */
  fun silences(rules: Map<String, Rule>, jid: String, mention: Boolean, now: Long = System.currentTimeMillis()): Boolean {
    val rule = rules[jid.removeSuffix("?join").lowercase()] ?: return false
    if (!holds(rule.until, now)) return false
    // A quiet chat's notices are tacky's to make silent (`silent`), not ours to drop.
    if (rule.quiet) return false
    return !(mention && rule.mentions)
  }

  /**
   * The page's list for `acc`, as last told. Kept by the account lower-cased:
   * the page names it as typed, a push as the server keeps it (mod_apush,
   * nodeprep).
   */
  fun rules(context: Context, acc: String): Map<String, Rule> = parse(prefs(context).getString(PushNotices.noticeJid(acc), null))

  /** The page's list for `acc` as it came, null for none yet. */
  fun json(context: Context, acc: String): String? = prefs(context).getString(PushNotices.noticeJid(acc), null)

  private fun prefs(context: Context) = context.getSharedPreferences("push_mutes", Context.MODE_PRIVATE)

  /** The page's list for `acc`, replacing the one before. */
  fun save(context: Context, acc: String, json: String) {
    if (acc.isEmpty()) return
    prefs(context).edit().putString(PushNotices.noticeJid(acc), json).apply()
  }

  /** `acc` was removed here, "" for every account. */
  fun forget(context: Context, acc: String) {
    prefs(context).edit().apply { if (acc.isEmpty()) clear() else remove(PushNotices.noticeJid(acc)) }.commit()
  }

  fun decide(context: Context, acc: String, jid: String, call: Boolean, mention: Boolean = false): Decision =
    decide(rules(context, acc), jid, call, mention = mention)
}
