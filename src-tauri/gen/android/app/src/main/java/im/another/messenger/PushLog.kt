package im.another.messenger

import java.security.MessageDigest

/**
 * What the push path says in the log (tag `anotherim-push`, PushServiceImpl.TAG):
 * that a push came, which way it went and why it stopped where it did, so a
 * notice that never showed (or showed twice) can be followed in `adb logcat`
 * or the log Settings' "Send log" sends ([say], ShellLog.line: before
 * 2026-12-22 these lines went to logcat alone, and a phone's own log had
 * nothing of a push). Never a message's content, never an address: a JID is
 * a short hash ([jid]), the same for the same JID, so the lines for one chat
 * can be told apart without naming it.
 */
object PushLog {
  /** A line of the push path's, in logcat under `tag` and in the app's log. */
  fun say(text: String, tag: String = PushServiceImpl.TAG) = ShellLog.line(tag, text)

  /** [say] as a warning. */
  fun warn(text: String, tag: String = PushServiceImpl.TAG) = ShellLog.line(tag, text, warn = true)

  /** A JID as the log names it: `#` and the first 8 hex digits of SHA-256 of its lower-cased form; "-" for none. */
  fun jid(jid: String): String {
    if (jid.isEmpty()) return "-"
    val d = MessageDigest.getInstance("SHA-256").digest(PushNotices.noticeJid(jid).toByteArray())
    return "#" + d.take(4).joinToString("") { "%02x".format(it) }
  }

  /** An account and a chat: `acc #… chat #…`. */
  fun chat(acc: String, jid: String): String = "acc ${jid(acc)} chat ${jid(jid)}"
}
