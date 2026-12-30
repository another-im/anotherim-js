package im.another.messenger

import android.Manifest
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.content.ContextCompat
import androidx.core.content.LocusIdCompat

/**
 * The app's notices, one per chat as the page keeps them (state/notifications.ts:
 * `key` is `acc\u001fjid`, `withdraw` when the chat is read). Shown for the
 * live session by the page through the bridge ([showMessage]), for a push
 * by PushServiceImpl and the push worker's fallback ([showSealed]), and for
 * the messages the push worker's headless backend read ([showMessage]); a
 * tap opens the activity on that chat (ACTION_OPEN with the account and the
 * JID as extras).
 *
 * What each chat's notice holds and how a message or a push changes it are
 * ChatNotices' rules: a chat's messages read out of the store are drawn as
 * MessagingStyle, one line a message, and replace the push's sealed "3 new
 * messages" for that chat; a push never replaces messages already read.
 * The state rides in the notice's extras, so a process the distributor
 * started only for one push reads back what the last one left.
 *
 * A message sent quietly (https://ns.another.im/silent/0: the page's and the headless
 * backend's `notify <Notify>` `silent`, a push's sealed `silent`) is posted
 * on a second channel, "Quiet messages" (PushNotices.QUIET_CHANNEL, low
 * importance): in the shade, counted and grouped as any other, but with no
 * sound, no vibration and no peek. A chat's next loud message moves its
 * notice back to "Messages" and rings.
 *
 * A readable notice is a conversation: Reply and Mark as read (NoticeActions, which
 * Android Auto and Wear OS take as they are), the chat's shortcut
 * (ChatShortcuts: the shade's Conversations section) and the contact's
 * picture. A sealed notice says who and how many, nothing that can be done
 * from the lock screen; a contact by the name and the picture the app shows
 * for them, in a process that has neither page nor messages too (ChatFaces).
 *
 * They are one group: when two or more chats have a notice, an InboxStyle
 * summary counts their messages and lists them, a line a chat ("Bob: hi",
 * "3 new messages from alice"; ChatNotices.summary).
 *
 * Synchronized: the page's bridge thread, the push service and the push
 * worker post from threads of their own, and each post reads what the last
 * one left.
 */
object ShellNotifications {
  const val CHANNEL = PushNotices.CHANNEL
  const val QUIET_CHANNEL = PushNotices.QUIET_CHANNEL
  const val ACTION_OPEN = "im.another.messenger.OPEN_CHAT"
  const val EXTRA_ACC = "acc"
  const val EXTRA_JID = "jid"
  const val GROUP = "im.another.messenger.MESSAGES"
  private const val EXTRA_KEY = "im.another.messenger.key"
  /** An older build's push count, read back from a notice it left. */
  private const val EXTRA_COUNT = "im.another.messenger.pushCount"
  /** The chat's ChatNotices.Notice, as JSON. */
  private const val EXTRA_STATE = "im.another.messenger.notice"
  /** The group summary's id, untagged (the value an older build used too); no chat reaches it, every chat's notice being tagged (NoticeIds). */
  private val SUMMARY_ID = "\u001f\u001fsummary".hashCode()

  /** The time, in ms: the wall clock; the tests' own. */
  @Volatile
  var clock: () -> Long = { System.currentTimeMillis() }

  /** What this process posted last, by key, until the active list shows it (ChatNotices.shade). */
  private val posted = HashMap<String, ChatNotices.Notice>()

  /**
   * Whether the messages are locked with the phone ([sealAll], until
   * [present]): a message read meanwhile (one the page had in hand as the
   * tier closed) is shown sealed, never its words.
   */
  @Volatile
  private var sealing = false

  fun allowed(context: Context): Boolean {
    if (Build.VERSION.SDK_INT >= 33 &&
      ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    ) return false
    return NotificationManagerCompat.from(context).areNotificationsEnabled()
  }

  /** The two message channels, named in the app's language (renamed when it changes). */
  private fun channel(context: Context) {
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    NoticeWords.channel(nm, CHANNEL, context.getString(R.string.channel_messages), NotificationManager.IMPORTANCE_HIGH) {
      description = context.getString(R.string.channel_messages_description)
    }
    NoticeWords.channel(nm, QUIET_CHANNEL, context.getString(R.string.channel_quiet), NotificationManager.IMPORTANCE_LOW) {
      description = context.getString(R.string.channel_quiet_description)
      enableVibration(false)
      setSound(null, null)
    }
  }

  /**
   * Take a chat's notice down: the tagged one (NoticeIds), and one an older
   * build left under its untagged `key.hashCode()` -- only where that
   * notice is this chat's own by its extras, never another's that happens
   * to share the number (the call's, a service's, another chat's).
   */
  private fun cancelChat(context: Context, key: String) {
    NotificationManagerCompat.from(context).cancel(key, NoticeIds.CHAT_ID)
    cancelLegacy(context, key)
  }

  private fun cancelLegacy(context: Context, key: String) {
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    val active = try {
      nm.activeNotifications.toList()
    } catch (_: RuntimeException) {
      return
    }
    for (sbn in active) {
      if (sbn.tag != null || sbn.id == SUMMARY_ID || sbn.notification.group != GROUP) continue
      val k = sbn.notification.extras.getString(EXTRA_KEY) ?: continue
      if (ChatNotices.key(k) == key) nm.cancel(null, sbn.id)
    }
  }

  /** Whether `sbn` is `key`'s chat notice: tagged by it, or an older build's carrying it. */
  private fun isChat(sbn: android.service.notification.StatusBarNotification, key: String): Boolean =
    if (sbn.tag != null) sbn.tag == key && sbn.id == NoticeIds.CHAT_ID
    else sbn.id != SUMMARY_ID && sbn.notification.extras.getString(EXTRA_KEY)?.let { ChatNotices.key(it) } == key

  /** A tap that opens `acc`'s chat with `jid`: MainActivity, with the shell's token (ShellIntents). */
  fun openIntent(context: Context, acc: String, jid: String): Intent =
    ShellIntents.stamp(
      context,
      Intent(context, MainActivity::class.java)
        .setAction(ACTION_OPEN)
        .putExtra(EXTRA_ACC, acc)
        .putExtra(EXTRA_JID, jid)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
    )

  /**
   * A message read out of the store: the page's own notice, or the push
   * worker's headless backend's. `text` is the message, `sender` a room
   * member's nick ("" in a 1:1), `unread` the chat's unread count as tacky
   * says it (0: not known). `silent`: shown without sound or vibration;
   * `quietChannel`: the message was sent quietly, posted on [QUIET_CHANNEL].
   * `row`: the message's id (libtacky's Message.id; "" not known), what
   * Mark as read reads up to; `icon` the chat's picture as a
   * `data:` URL, "" for none (ChatShortcuts.remember). `ts` the
   * message's stamp in ms (`notify <Notify>` `timestamp`; 0 not known):
   * one a push, a sealed notice or an earlier notice told of already
   * (NoticeMarks) does not ring again. `burst`: of several that would ring
   * for the chat inside PushNotices' window only the first does.
   */
  @Synchronized
  fun showMessage(
    context: Context, rawKey: String, title: String, text: String, acc: String, jid: String,
    sender: String = "", unread: Int = 0, silent: Boolean = false, quietChannel: Boolean = false,
    ids: List<String> = emptyList(), row: String = "", icon: String = "", ts: Long = 0, burst: Boolean = false,
  ) {
    if (!allowed(context)) return
    NoticeWords.install(context)
    val key = ChatNotices.key(rawKey)
    ChatShortcuts.remember(key, icon)
    val now = clock()
    val shade = shade(context, now)
    // A message a push already rang for (by its ids): its words replace the
    // push's, quietly, while that notice still shows; one withdrawn as read,
    // cancelled or swiped away is not put back (the owner's Pixel, rc3: a
    // message read on the computer came back from the unlock's catch-up).
    // By a process gone since too (NoticeTold).
    val named = NoticeTold.has(context, key, ids)
    // Read elsewhere, by its ids or by the chat's read point: never posted.
    val read = PushNotices.wasRead(key, ids)
    // By its stamp: read, told of by a push or a sealed notice, or shown
    // already (a new process's or a rebuilt client's catch-up names no ids).
    val seen = NoticeMarks.seen(NoticeMarks.load(context)[key], ts, unnamed = ids.isNotEmpty() && !named && NoticeTold.names(context, key))
    val pushed = PushNotices.toldByPush(key, ids) || (named && seen != NoticeMarks.Seen.SHOWN && !PushNotices.told(key, ids))
    // Its push made no sound, for a room that is quiet but for mentions, and
    // the message names the person after all: news (the review of LT15, M4).
    val hushed = !silent && !quietChannel && !read && seen != NoticeMarks.Seen.READ && NoticeTold.hushed(context, key, ids) && !PushNotices.told(key, ids)
    // An app's words have no stamp a mark could know: the page and the shell may both tell them, by the same ids.
    val twice = ts <= 0 && !pushed && !hushed && PushNotices.told(key, ids)
    val act = if (hushed) NoticeMarks.Act.POST else if (twice) NoticeMarks.Act.SKIP else NoticeMarks.decide(seen, pushed, read, shade[key])
    if (act == NoticeMarks.Act.SKIP) {
      if (read || seen == NoticeMarks.Seen.READ) PushLog.say("notice: read elsewhere already, not posted (${PushLog.chat(acc, jid)})")
      else PushLog.say("notice: told of already and not showing, not posted again (${PushLog.chat(acc, jid)})")
      PushNotices.noteTold(key, ids, byPush = false)
      return
    }
    val post = if (sealing || locked(context)) ChatNotices.readWhileSealed(shade[key], key, acc, jid, title, unread, now)
    else ChatNotices.readable(shade[key], key, acc, jid, title, sender, text, unread, now, row)
    val quiet = act == NoticeMarks.Act.QUIET
    if (quiet) PushLog.say("notice: a push or a notice told of this message already, updated quietly (${PushLog.chat(acc, jid)})")
    // Asked only for one that would ring: an older message of the chat, told
    // of already and still unread, comes first in a catch-up and must not
    // take the ring of the new one after it.
    // Nor does the silent push's place in that window, or its count, hold back the mention it was for (`hushed`).
    val alert = post.alert || hushed
    val repeat = burst && !silent && !quiet && alert && !PushNotices.alerts(key, now) && !hushed
    // Put back quietly, it rang for nothing: what did ring stays as counted,
    // or the new message after it would pass for rung (ChatNotices.readable).
    val was = shade[key].takeIf { quiet }
    val notice = if (was != null) post.notice.copy(rung = was.rung, rungAt = was.rungAt) else post.notice
    post(context, notice, silent || quiet || repeat || !alert, shade, quietChannel)
    chatTold(context, key, shade, now)
    PushNotices.noteTold(key, ids, byPush = false)
    NoticeMarks.markShown(context, key, ts, now)
    // A read push stamped before this message leaves its notice (PushStamps):
    // a live-told message is as new as a pushed one (the push review, M10).
    PushStamps.note(context, key, ts)
  }

  /**
   * When each account's chat was last told of by a chat's own notice
   * ([chatTold]), by the account's senderless key (`acc\u001f`): a
   * senderless push for it inside [PushNotices.REPEAT_WINDOW_MS] is that
   * message's, and not posted ([showSealed]). In memory: the page, the
   * push service and the headless run share the process.
   */
  private val chatToldAt = HashMap<String, Long>()

  /**
   * An account's senderless notice key ("another.im", "New message
   * (ann@x)"): the key of a push whose summary names no chat -- a
   * contentless one (another server's account through the public App
   * Server, docs/push.md) or one whose envelope did not open.
   */
  fun senderlessKey(key: String): String = key.substringBefore('\u001f') + "\u001f"

  private fun isSenderless(key: String): Boolean = key.endsWith("\u001f")

  /**
   * A message of `key`'s chat was told of by its own notice: the account's
   * senderless push notice goes, since the chat's says better what came
   * (the owner, 2026-12-07: "another.im · New message (acc)" beside
   * "elena · 1 new message" for one message -- the push woke the phone out
   * of Doze as the connected session got the message, and the senderless
   * notice was withdrawn only when an account connects). Its time is kept
   * for a senderless push that comes just after ([showSealed]).
   */
  private fun chatTold(context: Context, key: String, shade: LinkedHashMap<String, ChatNotices.Notice>, now: Long) {
    if (isSenderless(key) || key.endsWith("\u001f" + REQUESTS_JID)) return
    val senderless = senderlessKey(key)
    chatToldAt[senderless] = now
    // That one may be a missed call's, which no chat's notice tells of.
    if (UnrungCalls.stands(context, senderless.removeSuffix("\u001f"))) return
    val shown = shade.remove(senderless) != null
    if (posted.remove(senderless) == null && !shown) return
    PushLog.say("notice: a chat's notice tells of what the account's senderless push did, that one withdrawn")
    cancelChat(context, senderless)
    PushNotices.forgetAlert(senderless)
    summarize(context, shade)
  }

  /** Whether a chat of the senderless key's account was told of within the repeat window of `now`. */
  private fun chatToldLately(senderless: String, now: Long): Boolean {
    val at = chatToldAt[senderless] ?: return false
    return now >= at && now - at < PushNotices.REPEAT_WINDOW_MS
  }

  /** For the tests: a new process. */
  internal fun forgetChatTold() {
    chatToldAt.clear()
  }

  /** Whether the chat `key` has a notice of its own showing. */
  @Synchronized
  fun showing(context: Context, key: String): Boolean = ChatNotices.key(key) in shade(context, clock())

  /**
   * The messages lock with the phone (DeviceLock's close): every chat's notice that shows messages is
   * posted again sealed -- the chat and how many, never what -- without a
   * sound, so the words read before the lock are not left on the lock
   * screen; until [present], a message read is shown sealed too.
   * [forLock]: closed for the screen going off, which may come back within
   * the phone's lock delay with no keyguard: the shortcuts are then only held back until a keyguard is seen
   * locked (ChatShortcuts.hold, DeviceLock's screen-on).
   */
  @Synchronized
  fun sealAll(context: Context, forLock: Boolean = false) {
    sealing = true
    // What the call tier tells from here on is counted from the lock
    // (ChatNotices.locked adds it to what the notice sealed below had
    // read): a count left from an earlier lock would be counted again on
    // top of the unlock's notice of the same messages.
    SealedNotices.forget()
    NoticeWords.install(context)
    SavedFiles.sealAll(context)
    // A shortcut names the chat outside the app: none while locked (ChatShortcuts).
    if (forLock && !locked(context)) ChatShortcuts.hold() else ChatShortcuts.drop(context)
    val now = clock()
    val shade = shade(context, now)
    for (n in shade.values.toList()) {
      val sealed = ChatNotices.seal(n, now) ?: continue
      // On the channel the notice is on now, so the update moves nothing.
      val quiet = channelOf(context, n.key) == QUIET_CHANNEL
      post(context, sealed, true, shade, quiet)
    }
  }

  /**
   * Whether the phone is behind a secure keyguard right now: during a call DeviceLock learns of a lock only
   * when the screen comes on again, and a message read meanwhile (shown at
   * once on an ambient display) must not carry its words. A keyguard that
   * is not secure locks nothing, as in DeviceLock.
   */
  private fun locked(context: Context): Boolean = try {
    val km = context.getSystemService(KeyguardManager::class.java)
    km != null && km.isDeviceSecure && km.isKeyguardLocked
  } catch (_: RuntimeException) {
    false
  }

  /** Whether a notice posted now is to say who and how many only. */
  fun sealedNow(context: Context): Boolean = sealing || locked(context)

  /** The person is back (the phone unlocked, or the screen on again with no keyguard): messages read from here on show their words again. */
  fun present() {
    sealing = false
  }

  /** The chats whose notice waits for words -- a push's or one sealed by the lock, and one that shows some and counts more (ChatNotices.Notice.more) -- by key. */
  @Synchronized
  fun waiting(context: Context): Set<String> = shade(context, clock()).filterValues { !it.readable || it.more > 0 }.keys

  /** The wordless notices of chats' messages showing now, for their words ([reworded]). */
  @Synchronized
  fun wordlessChats(context: Context): List<ChatNotices.Notice> =
    shade(context, clock()).values.filter { !it.readable && it.acc.isNotEmpty() && it.jid.isNotEmpty() && it.sealed > 0 && it.key != requestsKey(it.acc) }

  /**
   * The words of the messages a wordless notice stands for, read from the
   * store as the messages open: over that notice, without a sound, and for
   * nothing where it went meanwhile. libtacky tells each message once, so no
   * `<Notify>` brings them again. Only the messages told of already: a new
   * one among `said` (oldest first) has its own `<Notify>` coming, which
   * rings. `unread` the chat's count.
   */
  @Synchronized
  fun reworded(context: Context, key: String, title: String, said: List<Said>, unread: Int) {
    if (!allowed(context) || sealing || locked(context)) return
    val now = clock()
    val shade = shade(context, now)
    val prev = shade[key] ?: return
    if (prev.readable) return
    val upTo = NoticeMarks.newest(NoticeMarks.load(context)[key])
    val told = said.filter { it.line.at in 1..upTo || PushNotices.told(key, it.ids) || NoticeTold.has(context, key, it.ids) }
    if (told.isEmpty()) return
    val n = ChatNotices.Notice(
      key, prev.acc, prev.jid, title, told.map { it.line }.takeLast(ChatNotices.MAX_LINES), maxOf(unread - (said.size - told.size), told.size), 0, "", now, now,
      rung = maxOf(prev.rung, prev.count), rungAt = prev.rungAt, row = told.last().row,
    )
    post(context, n, true, shade, channelOf(context, key) == QUIET_CHANNEL)
    PushNotices.noteTold(key, told.flatMap { it.ids }, byPush = false)
    NoticeMarks.markShown(context, key, told.last().line.at, now)
  }

  /** One message for [reworded]: its line (`at` its stamp, ms), its ids and its id in the store. */
  data class Said(val line: ChatNotices.Line, val ids: List<String>, val row: String)

  /** The title of the chat's notice showing now, or null (SealedNotices: the name the page gave it). */
  @Synchronized
  fun titleOf(context: Context, rawKey: String): String? =
    shade(context, clock())[ChatNotices.key(rawKey)]?.title?.ifEmpty { null }

  /** The channel a chat's notice showing is on, or null. */
  private fun channelOf(context: Context, key: String): String? {
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    return try {
      nm.activeNotifications.firstOrNull { isChat(it, key) }?.notification?.channelId
    } catch (_: RuntimeException) {
      null
    }
  }

  /**
   * What the lock screen shows of a notice when the person chose to hide
   * sensitive content, or a notice is PRIVATE there: the chat, or the app,
   * and how many, never a message's words.
   */
  private fun publicVersion(context: Context, channel: String, title: String, count: Int): Notification =
    NotificationCompat.Builder(context, channel)
      .setSmallIcon(R.drawable.ic_stat_notify)
      .setAllowSystemGeneratedContextualActions(false)
      .setContentTitle(title)
      .setContentText(PushNotices.newMessages(count))
      .setNumber(count)
      .setCategory(Notification.CATEGORY_MESSAGE)
      .setGroup(GROUP)
      .build()

  /**
   * A push's own summary ("3 new messages", PushNotices): `count` the
   * push's message count, 0 for a call or a senderless push. Not shown
   * over the chat's messages already read (ChatNotices.sealed). `silent`:
   * a repeat, or a chat muted with mentions on (PushMutes); `quietChannel`:
   * the summary says the message was sent quietly.
   */
  @Synchronized
  fun showSealed(
    context: Context, rawKey: String, called: String, body: String, acc: String, jid: String, count: Int,
    silent: Boolean = false, quietChannel: Boolean = false, ids: List<String> = emptyList(), t: Long = 0,
    hushed: Boolean = false, beside: Boolean = false,
  ): Boolean {
    if (!allowed(context)) return false
    NoticeWords.install(context)
    val key = ChatNotices.key(rawKey)
    // A contact goes by the name the app shows, whatever the push calls them.
    val title = ChatFaces.titled(context, key, jid, called)
    // A message the chat was read past already (its push overtaken by the
    // read's, or replayed): nothing to tell. `t` the push's server time.
    if (NoticeMarks.seen(NoticeMarks.load(context)[key], t) == NoticeMarks.Seen.READ) {
      PushLog.say("push: a message read elsewhere already, not shown (${PushLog.chat(acc, jid)})")
      return false
    }
    // The live session (or an earlier push) told of this message already
    // (PushNotices.told): nothing to add, whether its notice still shows,
    // was read, or was swiped away.
    if (PushNotices.told(key, ids) || (hushed && NoticeTold.has(context, key, ids))) {
      PushLog.say("push: the message was told of already, not shown again (${PushLog.chat(acc, jid)})")
      // A sealed notice that could name the chat only by its address takes
      // the push's name, quietly (ChatNotices.named).
      val at = clock()
      val shade = shade(context, at)
      ChatNotices.named(shade[key], title, at)?.let {
        PushLog.say("push: the told notice takes the push's name, quietly (${PushLog.chat(acc, jid)})")
        post(context, it, true, shade, channelOf(context, key) == QUIET_CHANNEL)
      }
      return false
    }
    val now = clock()
    // A push naming no chat just after a chat's notice of the account
    // told of a message (the connected session had it as the push woke
    // the phone): that message's, said already.
    if (!beside && isSenderless(key) && chatToldLately(key, now)) {
      PushLog.say("push: a senderless push just after the account's chat notice, not shown (${PushLog.chat(acc, jid)})")
      return false
    }
    val shade = shade(context, now)
    val post = ChatNotices.sealed(shade[key], key, acc, jid, title, body, count, now) ?: return false
    post(context, post.notice, silent || !post.alert, shade, quietChannel)
    chatTold(context, key, shade, now)
    // A hushed one is kept on disk alone, where it is known for one (NoticeTold).
    if (!hushed) PushNotices.noteTold(key, ids, byPush = true)
    // A call's push (`count` 0) names the call.
    if (count > 0) NoticeTold.shown(context, acc, jid, ids, hushed)
    // Every message stamped up to now, or up to the push's server time
    // where the phone's clock is behind, is one this push announced
    // (NoticeMarks; the push review, M14).
    NoticeMarks.markTold(context, key, now, serverT = t)
    return true
  }

  /** The key of `acc`'s gathered contact requests: no JID is `<requests>`. */
  fun requestsKey(acc: String): String = ChatNotices.key(PushNotices.keyOf(acc, REQUESTS_JID))

  private const val REQUESTS_JID = "<requests>"

  private fun requests(context: Context) = context.getSharedPreferences("requests", Context.MODE_PRIVATE)

  /** `acc` was removed here, "" for every account: who asked it goes. */
  @Synchronized
  fun forgetRequests(context: Context, acc: String) {
    requests(context).edit().apply { if (acc.isEmpty()) clear() else remove(requestsKey(acc)) }.commit()
  }

  /**
   * A contact request's push (mod_apush's `kind: "subscribe"`): one notice
   * per account for them all, so fifty strangers asking make one notice,
   * not fifty (the native audit 2026-12-07, B5-L2). One request shows as
   * before (who, and the line they sent); from the second on "Contact
   * requests", "3 people want to be your contact". A tap opens the newest
   * one's chat. Who asked is kept (the `requests` preferences) while the
   * notice shows, so a push to a new process counts on.
   */
  @Synchronized
  fun showRequest(context: Context, acc: String, jid: String, title: String, body: String, silent: Boolean = false): Boolean {
    if (!allowed(context)) return false
    NoticeWords.install(context)
    val key = requestsKey(acc)
    val now = clock()
    val shade = shade(context, now)
    val prefs = requests(context)
    val who = if (shade.containsKey(key)) LinkedHashSet(prefs.getStringSet(key, emptySet()).orEmpty()) else LinkedHashSet()
    who.add(PushNotices.noticeJid(jid))
    prefs.edit().putStringSet(key, who).apply()
    val words = NoticeWords.current
    val n = if (who.size <= 1) ChatNotices.Notice(key, acc, jid, title, emptyList(), 0, 1, body, now, rung = 1, rungAt = now)
    else ChatNotices.Notice(key, acc, jid, words.contactRequests(), emptyList(), 0, 1, words.peopleWantContact(who.size), now, rung = 1, rungAt = now)
    post(context, n, silent, shade)
    return true
  }

  /**
   * A message kept sealed while the messages are locked with the phone
   * (ChatNotices.locked): `count` how many came for the chat since the
   * lock, `body` the page's words for them ("2 new messages");
   * `quietChannel`: `notify <Sealed>` says it was sent quietly; `another`:
   * libtacky knows it for one more than the chat was told of.
   */
  @Synchronized
  fun showLocked(
    context: Context, rawKey: String, called: String, body: String, acc: String, jid: String, count: Int,
    silent: Boolean = false, quietChannel: Boolean = false, ids: List<String> = emptyList(), ts: Long = 0, another: Boolean = false,
  ) {
    if (!allowed(context)) return
    NoticeWords.install(context)
    val key = ChatNotices.key(rawKey)
    // A contact goes by the name the app shows, as in [showSealed].
    val title = ChatFaces.titled(context, key, jid, called)
    val now = clock()
    val shade = shade(context, now)
    // A message a push already rang for: counted, without a second sound,
    // over that push's notice while it shows; one read elsewhere, or told
    // of already (by a push or the live session) whose notice was withdrawn
    // or swiped away, is not put back.
    val pushed = PushNotices.toldByPush(key, ids)
    if (sealedRead(context, key, ids, ts) || (shade[key] == null && PushNotices.told(key, ids))) {
      PushLog.say("notice: a sealed message read or told of already and not showing, not posted again (${PushLog.chat(acc, jid)})")
      PushNotices.noteTold(key, ids, byPush = false)
      return
    }
    val post = ChatNotices.locked(shade[key], key, acc, jid, title, body, count, now, another = another && !pushed)
    if (pushed) PushLog.say("notice: a push told of this sealed message already, updated quietly (${PushLog.chat(acc, jid)})")
    post(context, post.notice, silent || pushed || !post.alert, shade, quietChannel)
    chatTold(context, key, shade, now)
    // Told as a push tells, who and never what: the unlock's readable
    // notice of the same message (by its ids, whatever its stamp says)
    // only replaces this one quietly, and is not put back once this one
    // was swiped away (showMessage, NoticeMarks.decide).
    PushNotices.noteTold(key, ids, byPush = true)
    // Its words, read at the unlock, replace this notice quietly (NoticeMarks);
    // `ts` the message's arrival as libtacky stamped it (0: now).
    NoticeMarks.markTold(context, key, now, ts = ts)
    // A read push stamped before it leaves this notice (PushStamps, M10).
    PushStamps.note(context, key, if (ts > 0) ts else now)
  }

  /**
   * Whether a sealed message of `key`'s chat was read elsewhere already:
   * by its `ids`, or stamped (`ts`, ms; 0 not known) before the chat's
   * read point (NoticeMarks) by more than NoticeMarks.SKEW_MS. The call
   * tier's archive walk tells messages the chat was read past; they are
   * never posted. The allowance is for a live message: its stamp is its
   * arrival by this phone's clock, a read push's the server's, and a reply
   * that came just after the read must not fall behind it.
   */
  fun sealedRead(context: Context, key: String, ids: List<String>, ts: Long): Boolean {
    if (PushNotices.wasRead(key, ids)) return true
    val readTs = NoticeMarks.load(context)[ChatNotices.key(key)]?.readTs ?: 0L
    return ts > 0 && readTs > 0 && ts + NoticeMarks.SKEW_MS <= readTs
  }

  private fun post(
    context: Context, notice: ChatNotices.Notice, silent: Boolean, shade: LinkedHashMap<String, ChatNotices.Notice>,
    quietChannel: Boolean = false,
  ) {
    channel(context)
    ChatFaces.ready(context)
    // Never so many that Android refuses the next one: the oldest go first (ChatNotices.MAX_CHATS).
    val over = ChatNotices.overflow(shade, notice.key)
    for (key in over) {
      cancelChat(context, key)
      posted.remove(key)
      shade.remove(key)
    }
    if (over.isNotEmpty()) PushLog.say("notice: ${over.size} older chat notice(s) taken down, ${ChatNotices.MAX_CHATS} at most")
    // A readable notice is the chat's conversation (its shortcut), and
    // the shade titles a conversation by the shortcut's label, not by the
    // notice: SystemUI sets MessagingStyle's conversation title to it, and
    // a 1:1's sender whose name differs from that title is drawn as a line
    // of its own above the messages. The notice takes the name its shortcut has
    // (ChatNotices.titled), so the chat is named once.
    val shortcut = if (notice.readable) ChatShortcuts.ensure(context, notice) else null
    val n = ChatNotices.titled(notice, shortcut?.let { ChatShortcuts.labelOf(it) })
    // One record per chat: told apart by the whole key as its data, not by a hash (NoticeIds).
    val tap = PendingIntent.getActivity(
      context, NoticeIds.CHAT_ID, openIntent(context, n.acc, n.jid).setData(NoticeIds.chatData(n.key)),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
    val b = NotificationCompat.Builder(context, PushNotices.channelFor(quietChannel))
      .setSmallIcon(R.drawable.ic_stat_notify)
      // Our actions alone: Android's own (since 10) took a JID for an
      // e-mail address and offered "Email contact" (issue #282).
      .setAllowSystemGeneratedContextualActions(false)
      .setContentTitle(n.title)
      .setContentText(n.text)
      .setNumber(n.count)
      .setCategory(Notification.CATEGORY_MESSAGE)
      // Below API 26 there are no channels: the priority and setSilent say it.
      .setPriority(if (quietChannel) NotificationCompat.PRIORITY_LOW else NotificationCompat.PRIORITY_HIGH)
      .setAutoCancel(true)
      // A quiet update (a push's notice given its words, a repeat) must not
      // buzz: only-alert-once and silent both, so neither the channel nor a
      // re-post of a notice showing alerts.
      .setOnlyAlertOnce(silent)
      .setSilent(silent || quietChannel)
      .setContentIntent(tap)
      .setGroup(GROUP)
      // The words only where the phone shows private content; elsewhere
      // the chat and how many.
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setPublicVersion(publicVersion(context, PushNotices.channelFor(quietChannel), n.title, n.count))
      .addExtras(Bundle().apply {
        putString(EXTRA_KEY, n.key)
        putString(EXTRA_STATE, ChatNotices.toJson(n))
      })
    if (n.readable) {
      b.setStyle(messaging(n))
      if (n.room && n.more > 0) b.setSubText(ChatNotices.moreText(n.more))
      // The chat as a conversation: its shortcut, and what can be done from here.
      shortcut?.let { b.setShortcutId(it).setLocusId(LocusIdCompat(it)) }
      NoticeActions.actions(context, n).forEach { b.addAction(it) }
    } else {
      b.setStyle(NotificationCompat.BigTextStyle().bigText(n.body))
      ChatFaces.onto(b, n)
    }
    NotificationManagerCompat.from(context).notify(n.key, NoticeIds.CHAT_ID, b.build())
    PushLog.say("notice: posted (${if (silent || quietChannel) "quiet" else "alert"}, ${if (n.readable) "readable" else "sealed"}, ${PushLog.chat(n.acc, n.jid)})")
    // An older build's notice of the chat (untagged), replaced by this one.
    cancelLegacy(context, n.key)
    // The chat's own notice says more than "Somebody was mentioned".
    MentionNotices.withdraw(context, n.key)
    posted[n.key] = n
    shade[n.key] = n
    summarize(context, shade)
  }

  /**
   * A readable notice's messages: a room's under its name, each by its
   * sender, marked a group conversation; a 1:1's by the chat, with its
   * picture; the person's own replies from the notice as theirs.
   */
  private fun messaging(n: ChatNotices.Notice): NotificationCompat.MessagingStyle {
    val style = NotificationCompat.MessagingStyle(Person.Builder().setName(NoticeWords.current.you()).build())
    if (n.room) {
      style.setConversationTitle(n.title)
      style.setGroupConversation(true)
    }
    val chat = Person.Builder().setName(if (n.room) ChatNotices.roomVoice(n) else n.title).setKey(n.key).apply { ChatShortcuts.icon(n.key)?.let { setIcon(it) } }.build()
    for (l in n.lines) {
      val who = when {
        l.mine -> null
        l.sender.isEmpty() -> chat
        else -> Person.Builder().setName(l.sender).build()
      }
      style.addMessage(l.text, l.at, who)
    }
    // A room's stands in the header ([post]): nobody in it says so.
    if (n.more > 0 && !n.room) style.addMessage(ChatNotices.moreText(n.more), n.at, chat)
    return style
  }

  /**
   * The person answered from the chat's notice (NoticeActions): `line` the
   * reply, or the words saying it was not sent, under the messages as
   * theirs, without a sound; null re-posts the notice as it is (an empty
   * reply), which Android needs to end the reply's spinner. Nothing when
   * the notice is gone or no longer readable. `pending`: the reply's words
   * while it waits for a backend, `line` then saying so ([settled] later).
   */
  @Synchronized
  fun replied(context: Context, rawKey: String, line: String?, pending: String = "") {
    if (!allowed(context)) return
    NoticeWords.install(context)
    val key = ChatNotices.key(rawKey)
    val now = clock()
    val shade = shade(context, now)
    val prev = shade[key] ?: return
    val n = if (line == null) prev.takeIf { it.readable }?.copy(at = now) else ChatNotices.replied(prev, line, now, pending)
    if (n == null) return
    post(context, n, true, shade, channelOf(context, key) == QUIET_CHANNEL)
  }

  /**
   * A reply that waited for a backend (NoticeActions.done): its "Sending:
   * …" line now says `line`. With no such line left, `append` adds `line`
   * as a new one (a "Not sent" is still said, on a notice of its own where
   * the chat's is gone or sealed: ChatNotices.unsent), else nothing changes.
   */
  @Synchronized
  fun settled(context: Context, e: NoticeActions.Errand, line: String, append: Boolean) {
    if (!allowed(context)) return
    NoticeWords.install(context)
    val key = ChatNotices.key(e.key)
    val now = clock()
    val shade = shade(context, now)
    val prev = shade[key]
    val n = ChatNotices.settled(prev, e.text, line, now) ?: (
      if (append) ChatNotices.unsent(prev, key, e.acc, e.jid, e.title, line, NoticeWords.current.replyNotSent(), sealing || locked(context), now) else null
    ) ?: return
    post(context, n, true, shade, channelOf(context, key) == QUIET_CHANNEL)
  }

  fun withdraw(context: Context, rawKey: String) {
    MentionNotices.withdraw(context, rawKey)
    withdrawChat(context, rawKey)
  }

  @Synchronized
  private fun withdrawChat(context: Context, rawKey: String) {
    val key = ChatNotices.key(rawKey)
    // The account's session coming up behind the lock is no sight of a missed call (UnrungCalls).
    if (isSenderless(key) && UnrungCalls.stands(context, key.removeSuffix("\u001f"))) return
    PushLog.say("notice: withdrawn (${PushLog.chat(key.substringBefore('\u001f'), key.substringAfter('\u001f', ""))})")
    PushNotices.forgetAlert(key)
    SealedNotices.forget(key)
    cancelChat(context, key)
    val shade = shade(context, clock())
    posted.remove(key)
    shade.remove(key)
    summarize(context, shade)
  }

  /**
   * Withdraw the chat's notice if it is still a push's summary: one the
   * messages read have not replaced (PushConnectWorker, a run that found
   * nothing to alert for in the chat). A readable notice stays.
   */
  @Synchronized
  fun withdrawSealed(context: Context, rawKey: String) {
    val key = ChatNotices.key(rawKey)
    val n = shade(context, clock())[key] ?: return
    if (!n.readable) withdraw(context, key)
  }

  /**
   * The person read or wrote `acc`'s chat `chat` somewhere -- on another
   * device, which the call tier hears as `notify <SealedRead>` and a full
   * session as `message <OwnRead>`, or the server's read push (a summary of
   * kind `read`, PushNotices.fromOpen) -- so its notice goes, as Conversations
   * and Monal withdraw theirs (else hundreds pile up on the phone for a
   * chat answered on the desktop), and a
   * summary kept for a push job (PushConnect.Pending) goes with it rather
   * than showing later. Counting starts again from one (SealedNotices).
   *
   * The read is kept as the chat's read point: every message told of so far
   * and the read push's `ids` are read (PushNotices.noteRead), and so is
   * every message stamped up to `t` (the read push's server time, or the
   * read point's message stamp of `<OwnRead>`; 0: this phone's clock now,
   * NoticeMarks.markRead). A catch-up after the unlock telling one of them
   * again posts nothing (showMessage, showLocked).
   *
   * A read stamped before the newest message the notice told of (another
   * device's read point for an older message, landing after a newer one
   * rang here) leaves the notice up and marks read only up to `t`
   * (NoticeMarks.readCovers; the push review of 2026-12-22, H4).
   */
  fun readElsewhere(context: Context, acc: String, chat: String, t: Long = 0, ids: List<String> = emptyList()) {
    if (acc.isEmpty() || chat.isEmpty()) return
    val key = PushNotices.keyOf(acc, chat)
    val k0 = ChatNotices.key(key)
    MentionNotices.read(context, k0, t)
    if (!NoticeMarks.readCovers(NoticeMarks.load(context)[k0], t)) {
      PushLog.say("notice: read elsewhere up to an older message, the notice kept (${PushLog.chat(acc, chat)})")
      PushNotices.noteRead(k0, ids, told = false)
      NoticeMarks.markRead(context, k0, t, clock())
      return
    }
    PushLog.say("notice: read elsewhere (${PushLog.chat(acc, chat)})")
    withdrawChat(context, key)
    PushConnect.forget(context, key, t)
    val k = ChatNotices.key(key)
    val now = clock()
    PushNotices.noteRead(k, ids)
    NoticeMarks.markRead(context, k, if (t > 0) t else now, now)
  }

  /**
   * The chats' notices showing now (ChatNotices.shade): the active list's,
   * read back from their extras, and what this process just posted.
   */
  private fun shade(context: Context, now: Long): LinkedHashMap<String, ChatNotices.Notice> {
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    val active = try {
      nm.activeNotifications.toList()
    } catch (_: RuntimeException) {
      emptyList()
    }
    val read = active
      .filter { !(it.tag == null && it.id == SUMMARY_ID) && it.notification.group == GROUP && it.notification.flags and Notification.FLAG_GROUP_SUMMARY == 0 }
      .mapNotNull { sbn -> notice(sbn.notification, sbn.postTime) }
    val out = ChatNotices.shade(read, posted, now)
    // What is neither listed nor recent was swiped away: forgotten.
    posted.keys.retainAll(out.keys)
    return out
  }

  /** A chat's notice read back from its extras; one an older build left is taken by its title, count and words. */
  private fun notice(n: Notification, postTime: Long): ChatNotices.Notice? {
    val x = n.extras
    ChatNotices.fromJson(x.getString(EXTRA_STATE))?.let { return it }
    val key = x.getString(EXTRA_KEY) ?: return null
    val title = x.getCharSequence(Notification.EXTRA_TITLE)?.toString() ?: ""
    val text = x.getCharSequence(Notification.EXTRA_TEXT)?.toString() ?: ""
    val count = x.getInt(EXTRA_COUNT, 0)
    val at = key.indexOf('\u001f')
    val acc = if (at < 0) "" else key.substring(0, at)
    val jid = if (at < 0) "" else key.substring(at + 1)
    return if (count > 0) {
      ChatNotices.Notice(ChatNotices.key(key), acc, jid, title, emptyList(), 0, count, text, postTime)
    } else {
      ChatNotices.Notice(ChatNotices.key(key), acc, jid, title, listOf(ChatNotices.Line("", text, postTime)), 1, 0, "", postTime, postTime)
    }
  }

  /**
   * When this process last posted the group summary, 0 once it took it
   * down: the active list may not show one just posted yet
   * (ChatNotices.RECENT_MS, as for a chat's notice).
   */
  @Volatile
  private var summaryAt = 0L

  /** Whether the group summary is up: on the system's active list, or posted here just now. */
  private fun summaryShowing(context: Context): Boolean {
    val at = summaryAt
    if (at > 0 && clock() - at in 0 until ChatNotices.RECENT_MS) return true
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    return try {
      nm.activeNotifications.any { it.tag == null && it.id == SUMMARY_ID }
    } catch (_: RuntimeException) {
      false
    }
  }

  /**
   * Post, update or remove the group summary for the chats' notices
   * showing: removed only with the last of them, since Android takes a
   * summary's children down with it (ChatNotices.summaryStep).
   */
  private fun summarize(context: Context, shade: Map<String, ChatNotices.Notice>) {
    val step = ChatNotices.summaryStep(shade.size, summaryShowing(context))
    if (step == ChatNotices.SummaryStep.CANCEL) {
      NotificationManagerCompat.from(context).cancel(SUMMARY_ID)
      summaryAt = 0L
      PushLog.say("notice: the group summary taken down with the last chat's notice")
      return
    }
    val summary = (if (step == ChatNotices.SummaryStep.POST) ChatNotices.summary(shade.values, one = true) else null) ?: return
    if (!allowed(context)) return
    channel(context)
    val inbox = NotificationCompat.InboxStyle().setBigContentTitle(summary.title)
    // No summary text: the shade drew "from 4 chats" as a heading over those very chats.
    summary.lines.forEach { inbox.addLine(it) }
    val open = Intent(context, MainActivity::class.java)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    val tap = PendingIntent.getActivity(
      context, SUMMARY_ID, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
    val n = NotificationCompat.Builder(context, CHANNEL)
      .setSmallIcon(R.drawable.ic_stat_notify)
      .setAllowSystemGeneratedContextualActions(false)
      .setContentTitle(summary.title)
      .setContentText(summary.text)
      .setNumber(shade.values.sumOf { it.count })
      .setStyle(inbox)
      .setCategory(Notification.CATEGORY_MESSAGE)
      .setGroup(GROUP)
      .setGroupSummary(true)
      // the chat's own notice alerts; the summary only gathers them
      .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
      .setOnlyAlertOnce(true)
      .setAutoCancel(true)
      .setContentIntent(tap)
      // Its lines are the chats' newest words: private, as theirs are.
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setPublicVersion(
        NotificationCompat.Builder(context, CHANNEL)
          .setSmallIcon(R.drawable.ic_stat_notify)
          .setAllowSystemGeneratedContextualActions(false)
          .setContentTitle(summary.title)
          .setContentText(summary.text)
          .setGroup(GROUP)
          .setGroupSummary(true)
          .build()
      )
      .build()
    NotificationManagerCompat.from(context).notify(SUMMARY_ID, n)
    summaryAt = clock()
  }

  /**
   * A chat's notice was tapped (MainActivity, ACTION_OPEN): the system
   * cancelled it (auto-cancel), so it leaves the shade here too, and the
   * group summary goes with the last one (the push review of 2026-12-22,
   * NL6: a summary left with no chat under it shows as a notice of its
   * own). Over one chat left it stays, as after a read ([summarize]): the
   * shade does not draw it, and taking it down would take that chat's
   * notice with it.
   */
  @Synchronized
  fun tapped(context: Context, acc: String, jid: String) {
    if (acc.isEmpty() || jid.isEmpty()) return
    val key = ChatNotices.key(PushNotices.keyOf(acc, jid))
    cancelChat(context, key)
    MentionNotices.withdraw(context, key)
    posted.remove(key)
    val shade = shade(context, clock())
    shade.remove(key)
    summarize(context, shade)
  }

  /**
   * Withdraw every chat notice whose key (`acc\u001fjid`) `drop` picks -- the
   * chats the page has just said are muted outright -- and gather the rest.
   */
  @Synchronized
  fun withdrawWhere(context: Context, drop: (String) -> Boolean) {
    MentionNotices.withdrawWhere(context, drop)
    val shade = shade(context, clock())
    val gone = shade.keys.filter(drop)
    for (key in gone) {
      cancelChat(context, key)
      posted.remove(key)
      shade.remove(key)
    }
    if (gone.isNotEmpty()) summarize(context, shade)
  }
}
