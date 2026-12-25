package im.another.messenger

import android.content.Context
import android.os.PowerManager

/**
 * The wait before a connect-on-push run for pushes that name no chat (an
 * account on another server, docs/push.md "A push that names no chat"):
 * such a server pushes for every message of a muted or encrypted room, and
 * each run costs the battery and Android's job time.
 *
 * Only for an account where a push may well be for nothing ([applies]): it
 * has a chat muted outright, or an encrypted room on mentions only. There,
 * a run that found nothing to tell puts the next one off for 30 s, and the
 * one after that for 60 s at most; one that told of something ends the
 * wait. None while the screen is on. The pushes of a wait are kept, and one
 * run at its end takes them (PushConnectWorker.later). A push that names
 * its chat, a call's and a sealed wake never wait, and their run takes what
 * is kept along.
 *
 * A wake whose envelope did not open (PushConnect.Pending.unopened) names no
 * account that can be believed, and anybody who has the token can send one:
 * it has a wait of its own, under the empty account, whatever the chats are.
 *
 * Kept per account in the `push_connect` preferences: Android may end the
 * process between two pushes.
 */
object PushWait {
  const val FIRST_MS = 30_000L
  const val MAX_MS = 60_000L

  /** The wait after a run that found nothing, by the one before it (0 for none). */
  fun next(last: Long): Long = if (last <= 0L) FIRST_MS else MAX_MS

  /** What is left at `now` of a wait `length` long that ends at `until`; a clock set back ends it. */
  fun left(until: Long, length: Long, now: Long): Long = (until - now).takeIf { it in 1..length } ?: 0L

  /** Whether the account's own rules make a push for nothing likely. */
  fun applies(rules: Map<String, PushMutes.Rule>, now: Long): Boolean =
    rules.values.any { PushMutes.holds(it.until, now) && !it.quiet && (!it.mentions || it.sealed) }

  private fun applies(context: Context, acc: String, now: Long): Boolean = acc.isEmpty() || applies(PushMutes.rules(context, acc), now)

  private fun prefs(context: Context) = context.getSharedPreferences("push_connect", Context.MODE_PRIVATE)
  private fun name(acc: String) = "wait:" + PushNotices.noticeJid(acc)

  /** How long a push of `acc` that names no chat waits for its run at `now`: 0, at once. */
  @Synchronized
  fun delay(context: Context, acc: String, now: Long): Long {
    val kept = prefs(context).getString(name(acc), null) ?: return 0L
    if (screenOn(context) || !applies(context, acc, now)) return 0L
    val until = kept.substringBefore(':').toLongOrNull() ?: return 0L
    return left(until, kept.substringAfter(':').toLongOrNull() ?: 0L, now)
  }

  /** A run read `acc`'s messages for such a push: `told` whether anything was told of. */
  @Synchronized
  fun ended(context: Context, acc: String, told: Boolean, now: Long) {
    val p = prefs(context)
    if (told || !applies(context, acc, now)) {
      p.edit().remove(name(acc)).apply()
      return
    }
    val length = next(p.getString(name(acc), null)?.substringAfter(':')?.toLongOrNull() ?: 0L)
    p.edit().putString(name(acc), "${now + length}:$length").apply()
    PushLog.say("connect-on-push: nothing to tell, the next run for a push naming no chat in ${length / 1000} s at the earliest (${PushLog.chat(acc, "")})")
  }

  private fun screenOn(context: Context): Boolean = context.getSystemService(PowerManager::class.java)?.isInteractive == true
}
