package im.another.messenger

import android.content.Context
import org.json.JSONObject

/**
 * libtacky's `notify <Sealed>` told by the shell, so a message is told
 * with the messages locked too, before the fingerprint. While the
 * messages' tier is closed every account is connected in its call tier
 * (DeviceLock.kt), which keeps each message sealed for the main tier and
 * says who wrote, never what. The page tells that when it runs
 * (state/notifications.ts onSealed), but in the background its WebView is
 * paused, and the call tier's session is up, so the server pushes nothing
 * either: here the shell tells it, from the backend's own frame
 * (native_calls.rs forwards it as `notify.Sealed`), for the app's backend
 * out of sight and for a push job's (PushConnectWorker) alike.
 *
 * As the page words it, with what the shell knows: the chat's name as a
 * notice showing for it has it, else the address's local part; "N new
 * messages", N counted since the lock (or the chat's notice went). Never for a
 * room's message: whether a room alerts at every message is the room's
 * setting, which lives in the closed tier, and the shell knows nothing of
 * it (the page alerts a room only where it was set so); a room's private
 * message and a one-to-one are, unless the page's mute list (PushMutes)
 * drops the chat, and quietly where it lets only mentions through. A
 * repeat inside PushNotices' window updates the notice without a ring, so
 * a push's summary of the same message and this notice ring once.
 *
 * The decision is plain JVM (SealedNoticesTest).
 */
object SealedNotices {
  /**
   * One `notify <Sealed>`: `kind` chat, pm, groupchat or
   * secret; for a pm `chat` is the room and `nick` the member, for a secret
   * chat's OTR message the sender's full JID, the secret chat's own.
   */
  data class Sealed(
    val acc: String, val chat: String, val nick: String, val kind: String, val silent: Boolean,
    /**
     * The name a 1:1 message gives its sender (libtacky 1.4.3's `name`, its
     * XEP-0172 `<nick/>`, as a gateway names its contacts), "" for none:
     * the roster is in the closed tier, and without it a gateway's contact
     * was named by its number (the owner, 2026-12-21: "1332845929").
     */
    val name: String = "",
  ) {
    /** The page's key for the chat (state/notifications.ts keyFor(acc, chat)). */
    val key: String get() = PushNotices.keyOf(acc, chat)

    /**
     * The chat the notice's tap opens: a room's own `room?join` (the call
     * tier names it bare), a private message's `room/nick`, never a 1:1
     * chat with the room's address; [key] stays [chat]'s.
     */
    val opens: String get() = when {
      kind == "groupchat" && !chat.endsWith("?join") && '/' !in chat -> "$chat?join"
      kind == "pm" && nick.isNotEmpty() && '/' !in chat -> "$chat/$nick"
      else -> chat
    }
  }

  fun parse(args: JSONObject): Sealed? {
    val acc = args.optString("acc")
    val chat = args.optString("chat").ifEmpty { args.optString("jid") }
    if (acc.isEmpty() || chat.isEmpty()) return null
    val silent = when (val v = args.opt("silent")) {
      is Boolean -> v
      is Number -> v.toInt() != 0
      is String -> v == "1" || v == "true"
      else -> false
    }
    return Sealed(acc, chat, args.optString("nick"), args.optString("kind").ifEmpty { "chat" }, silent, args.optString("name").trim())
  }

  /** Whether and how it shows, by the page's mute list for the account. */
  fun decide(s: Sealed, rules: Map<String, PushMutes.Rule>, now: Long): PushMutes.Decision {
    if (s.kind == "groupchat") return PushMutes.Decision.DROP
    if (s.kind == "secret") {
      // Quiet where the page muted the secret chat or the contact's
      // ordinary chat, whichever says less.
      val own = PushMutes.decide(rules, s.chat, false, now)
      val contact = PushMutes.decide(rules, s.chat.substringBefore('/'), false, now)
      return listOf(own, contact).firstOrNull { it == PushMutes.Decision.DROP }
        ?: listOf(own, contact).firstOrNull { it == PushMutes.Decision.SILENT }
        ?: PushMutes.Decision.SHOW
    }
    return PushMutes.decide(rules, s.chat, false, now)
  }

  private fun local(jid: String): String = jid.substringBefore('/').substringBefore('@').ifEmpty { jid }

  /**
   * The notice's title: the name a notice showing for the chat has
   * (`known`), else the name a 1:1 message gives its sender (as a push's
   * summary names them, mod_apush's `<nick/>` fallback), else the address's.
   */
  fun title(s: Sealed, known: String?): String {
    // A secret chat's notice names no one, as the page's does: its device's address is no title for a lock screen.
    if (s.kind == "secret") return SECRET_TITLE
    if (!known.isNullOrEmpty()) return known
    if (s.kind == "chat" && s.name.isNotEmpty()) return s.name
    return if (s.kind == "pm" && s.nick.isNotEmpty()) "${s.nick} · ${local(s.chat)}" else local(s.chat)
  }

  /** The page's words for a secret chat's notice (state/notifications.ts). */
  const val SECRET_TITLE = "Secret chat"
  const val SECRET_BODY = "Secret message"

  /** The notice's text: how many, or for a secret chat only that there is one. */
  fun body(s: Sealed, n: Int): String = if (s.kind == "secret") SECRET_BODY else PushNotices.newMessages(n)

  private val counts = HashMap<String, Int>()

  /** How many came for the chat since the lock (ShellNotifications.sealAll) or its notice went, this one counted. */
  @Synchronized
  fun count(key: String): Int {
    val n = (counts[key] ?: 0) + 1
    counts[key] = n
    return n
  }

  /** The chat was read or the messages opened: counted from one again. */
  @Synchronized
  fun forget(key: String? = null) {
    if (key == null) counts.clear() else counts.remove(key)
  }

  /** Show one, as decided. */
  fun show(context: Context, args: JSONObject, now: Long = System.currentTimeMillis()) {
    val s = parse(args) ?: return
    NoticeWords.install(context)
    val decision = decide(s, PushMutes.rules(context, s.acc), now)
    if (decision == PushMutes.Decision.DROP) return
    val key = ChatNotices.key(s.key)
    val n = count(key)
    val repeat = !PushNotices.alerts(key, now)
    ShellNotifications.showLocked(
      context, s.key, title(s, ShellNotifications.titleOf(context, s.key)), body(s, n), s.acc, s.opens, n,
      silent = decision == PushMutes.Decision.SILENT || repeat, quietChannel = s.silent,
      ids = PushNotices.idsOf(args),
    )
  }
}
