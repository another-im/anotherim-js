package im.another.messenger

import android.content.Context
import org.json.JSONObject

/**
 * Whether a push that names no chat may end in silence on a locked phone
 * (docs/push.md, "A push that names no chat"): the one place that says so.
 *
 * Such a push says only that something came. The rule is not a list of doubts
 * but of what has to be KNOWN: silence needs every line of [Seen] to be
 * plainly true, and anything else -- false, or null for not known -- is the
 * quiet notice. So something nobody thought of, an answer that did not come
 * or a new line of [Seen] left out by its caller falls on the side of the
 * notice. A phantom is a nuisance; a message nobody hears of is a loss.
 *
 * A chat's own notice of the same account is no line here: it answers for its
 * message, not for another push's.
 */
object PushSilence {
  /** What a locked run saw, by the end of it, for the account of a push. */
  data class Seen(
    /** The run was not broken off and the account's session was not refused. */
    val runStands: Boolean? = null,
    /** A walk of the account's archive began, and the last one went to its end. None begins without a key to seal with; a full inbox or a refused archive ends it short. */
    val walkWhole: Boolean? = null,
    /** No earlier locked run of the account was killed at its work: libtacky takes a message for told before the notice is up (PushConnect.walksBegin). */
    val earlierRunsEnded: Boolean? = null,
    /** The account's archive keeps every sender's messages (its XEP-0441 rule is `always`, with nobody on `never`): one it does not keep is in no walk. */
    val archiveKeepsAll: Boolean? = null,
    /** The push cannot be a room's, which are in no archive of the account's (RoomsHeld). */
    val noRoom: Boolean? = null,
    /** No incoming call ended that never rang here and no other device of the person's took, and the walk began soon enough after the push to say so (UnrungCalls). */
    val callsAnswered: Boolean? = null,
  )

  enum class Verdict {
    /** All of it is known: the push brought nothing that alerts, or what it brought has its own notice. */
    NOTHING,

    /** The same, but the push came as the walk was under way: the next run reads for it. */
    AGAIN,

    /** The quiet notice, beside whatever else is up. */
    SHOW,
  }

  /** `pushAt` when the newest push came, `walkFrom` when the walk began (ms, one clock); null or 0: not known. */
  fun of(seen: Seen, pushAt: Long?, walkFrom: Long?): Verdict {
    val known = seen.runStands == true && seen.walkWhole == true && seen.earlierRunsEnded == true &&
      seen.archiveKeepsAll == true && seen.noRoom == true && seen.callsAnswered == true
    if (!known || pushAt == null || pushAt <= 0 || walkFrom == null || walkFrom <= 0) return Verdict.SHOW
    return if (pushAt < walkFrom) Verdict.NOTHING else Verdict.AGAIN
  }
}

/**
 * Incoming calls that were over before anything here rang for them. A locked
 * run finds them in the archive, and libtacky names the missed ones
 * (`notify <MissedCall>`, MissedCalls), but for a caller the closed messages'
 * hints do not know: of that call it says `calls <Ended>` alone, or nothing.
 * There the quiet notice is all that tells of it, so what is known is kept on
 * disk for each account until the messages were open ([forgetAccount]), where
 * the call stands in its chat.
 *
 * All that is known of calls goes through here. A call named ([named]) has its
 * own notice, and answers for the pushes that came while it rang.
 */
object UnrungCalls {
  private val told = LinkedHashSet<String>()
  private val at = HashMap<String, Long>()

  /** When the calls named in this process were missed, by account. */
  private val namedAt = HashMap<String, ArrayList<Long>>()

  /** What is kept of an account: a call that never rang, or a push that may have been one. */
  private const val MAYBE = 1
  private const val HEARD = 2

  /** libtacky's offer timeout: a propose older than it is passed over in the archive without an event. */
  private const val RING_MS = 60_000L

  /** For a push that took its time and clocks a little apart. */
  private const val MARGIN_MS = 10_000L

  private fun prefs(context: Context) = context.getSharedPreferences("unrung_calls", Context.MODE_PRIVATE)

  /** The person was told of the call `sid`: it rang here, by libtacky's word or a push's. */
  @Synchronized
  fun rang(sid: String) {
    if (sid.isEmpty()) return
    told.add(sid)
    if (told.size > KEPT) told.remove(told.first())
  }

  /** The pushes each account's quiet notice stands for, `[first, last]` each: apart from [prefs], whose keys are the accounts a call may be missed of. */
  private fun pushes(context: Context) = context.getSharedPreferences("unrung_pushes", Context.MODE_PRIVATE)

  /** One `notify <MissedCall>` of the locked tier, before the `<Ended>` of the same call: it has, or needs, no quiet notice. */
  @Synchronized
  fun named(acc: String, sid: String, at: Long) {
    rang(sid)
    if (at > 0) namedAt.getOrPut(PushNotices.noticeJid(acc)) { ArrayList() }.add(at)
  }

  /** Whether the pushes of `acc` from `first` to `last` came while one call named here rang, or as it ended. */
  @Synchronized
  fun explained(acc: String, first: Long, last: Long): Boolean =
    first > 0 && namedAt[PushNotices.noticeJid(acc)].orEmpty().any { first >= it - RING_MS - MARGIN_MS && last <= it + MARGIN_MS }

  /** `acc`'s quiet notice went up for the pushes from `first` to `last`. */
  @Synchronized
  fun quieted(context: Context, acc: String, first: Long, last: Long) {
    val k = PushNotices.noticeJid(acc)
    val all = pushes(context).getString(k, null).orEmpty().split(' ').filter { it.isNotEmpty() } + "$first-$last"
    pushes(context).edit().putString(k, all.takeLast(KEPT).joinToString(" ")).commit()
  }

  /**
   * The newest push `acc`'s quiet notice stands for, where every one of them
   * was for a call named since and nothing else is known to be missed; null
   * else. What the run read may then take the notice down.
   */
  @Synchronized
  fun allNamed(context: Context, acc: String): Long? {
    val k = PushNotices.noticeJid(acc)
    if (prefs(context).getInt(k, 0) != MAYBE) return null
    val all = pushes(context).getString(k, null).orEmpty().split(' ').filter { it.isNotEmpty() }
      .map { it.substringBefore('-').toLong() to it.substringAfter('-').toLong() }
    return if (all.isNotEmpty() && all.size < KEPT && all.all { explained(acc, it.first, it.second) }) all.maxOf { it.second } else null
  }

  /** One `calls <name>` event with its arguments, on the backend's own thread, before a run can end over it. */
  @Synchronized
  fun heard(name: String, args: JSONObject, now: Long = System.currentTimeMillis()) {
    val sid = args.optString("sid")
    if (name == "Incoming") rang(sid)
    if ((name != "Ended" && name != "Failed") || sid in told) return
    if (args.optString("direction") == "out" || args.optString("outcome") in setOf("other_device", "declined")) return
    at[PushNotices.noticeJid(args.optString("acc"))] = now
  }

  /** Whether `acc` had one since `from`. */
  @Synchronized
  fun since(acc: String, from: Long): Boolean = (at[PushNotices.noticeJid(acc)] ?: 0L) >= from

  /** A locked run that began at `from` is over: what it heard of is kept, a push of the account waiting for it or not. */
  @Synchronized
  fun keep(context: Context, from: Long) {
    for ((acc, t) in at) if (t >= from) mark(context, acc, HEARD)
  }

  /** `acc`'s quiet notice may be for a call: it is not taken down for another message's sake ([stands]). */
  fun maybe(context: Context, acc: String) = mark(context, acc, MAYBE)

  private fun mark(context: Context, acc: String, what: Int) {
    val k = PushNotices.noticeJid(acc)
    if (prefs(context).getInt(k, 0) < what) prefs(context).edit().putInt(k, what).commit()
  }

  /**
   * Whether no call of `acc` went unheard: false where one did, null where a
   * walk that began at `walkFrom` can not say so of a push that came at
   * `pushAt`, longer ago than a ring, and no call named here was it (`last`:
   * the newest of the pushes since).
   */
  fun answered(context: Context, acc: String, from: Long, pushAt: Long, walkFrom: Long?, last: Long = pushAt): Boolean? = when {
    since(acc, from) || prefs(context).getInt(PushNotices.noticeJid(acc), 0) == HEARD -> false
    walkFrom != null && pushAt > 0 && walkFrom - pushAt <= RING_MS - MARGIN_MS -> true
    explained(acc, pushAt, last) -> true
    else -> null
  }

  /** Whether `acc`'s quiet notice, where it shows, tells of a call or may: it stays until the messages were open. */
  fun stands(context: Context, acc: String): Boolean = prefs(context).getInt(PushNotices.noticeJid(acc), 0) != 0

  /** The accounts something is kept of. */
  fun kept(context: Context): Set<String> = prefs(context).all.keys.toSet()

  /** The messages were open, `acc`'s session up over them: a missed call is in its chat. */
  fun forgetAccount(context: Context, acc: String): Boolean =
    pushes(context).edit().remove(PushNotices.noticeJid(acc)).commit() and prefs(context).edit().remove(PushNotices.noticeJid(acc)).commit()

  /** For the tests: as a new install has it. */
  @Synchronized
  fun forget(context: Context) {
    told.clear()
    at.clear()
    namedAt.clear()
    pushes(context).edit().clear().commit()
    prefs(context).edit().clear().commit()
  }

  private const val KEPT = 32
}
