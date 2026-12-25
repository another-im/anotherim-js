package im.another.messenger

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
    /** No incoming call ended in the run that never rang here and no other device of the person's took (UnrungCalls). */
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
 * Incoming calls that were over before anything here rang for them: a locked
 * run finds them in the archive, and libtacky says `calls <Ended>` with no
 * caller's name. When the last one of each account was heard of.
 */
object UnrungCalls {
  private val rang = LinkedHashSet<String>()
  private val at = HashMap<String, Long>()

  /** One `calls <name>` event with its arguments, on the backend's own thread, before a run can end over it. */
  @Synchronized
  fun heard(name: String, args: JSONObject, now: Long = System.currentTimeMillis()) {
    val sid = args.optString("sid")
    if (name == "Incoming") {
      rang.add(sid)
      if (rang.size > KEPT) rang.remove(rang.first())
    }
    if ((name != "Ended" && name != "Failed") || sid in rang) return
    if (args.optString("direction") == "out" || args.optString("outcome") in setOf("other_device", "declined")) return
    at[PushNotices.noticeJid(args.optString("acc"))] = now
  }

  /** Whether `acc` had one since `from`. */
  @Synchronized
  fun since(acc: String, from: Long): Boolean = (at[PushNotices.noticeJid(acc)] ?: 0L) >= from

  @Synchronized
  fun forget() {
    rang.clear()
    at.clear()
  }

  private const val KEPT = 32
}
