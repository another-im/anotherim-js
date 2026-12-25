package im.another.messenger

import android.content.Context
import android.os.Process
import android.os.SystemClock

/**
 * The read points a backend tells of as it starts, apart from a real read.
 *
 * With the messages locked, libtacky's call tier asks the server where the
 * chats were read as its session comes up and says `notify <SealedRead>`
 * for those that moved. libtacky 1.5.0-rc1 and -rc2 say it also of a chat
 * whose last message was told here and then read here, at every new process,
 * and stamp it with the time of asking: newer than the message whose push
 * started that process, whose notice rang and was gone three seconds later
 * (the emulator, 2026-12-25). So within [WINDOW_MS] of an account's first
 * session of a backend the event takes down only what a notice said before
 * this process ([ShellNotifications.readAtStart]). The price: a chat read
 * on the desktop in that minute keeps its notice until the unlock, a read
 * push or a later read.
 *
 * Needless from libtacky 1.5.0-rc3, whose event carries the time of the
 * message the read point names.
 */
object ReadStart {
  /** How long after the session is up its own comparison may still be told: the node's answer is waited for, on a slow network too. */
  const val WINDOW_MS = 60_000L

  internal var clock: () -> Long = { SystemClock.elapsedRealtime() }

  /** When this process began, by the wall clock the notices are stamped by (ms). */
  internal var began: Long = System.currentTimeMillis() - (SystemClock.elapsedRealtime() - Process.getStartElapsedRealtime())

  private val upAt = HashMap<String, Long>()

  /** `acc`'s session is up (`conn <State>` connected): the backend's first of it counts, a later one compares with what it knows. */
  @Synchronized
  fun up(acc: String) {
    upAt.putIfAbsent(PushNotices.noticeJid(acc), clock())
  }

  /** The backend is gone: the next one knows nothing again. */
  @Synchronized
  fun gone() = upAt.clear()

  /** Whether a `<SealedRead>` of `acc` may be the start's own comparison. */
  @Synchronized
  fun own(acc: String): Boolean = upAt[PushNotices.noticeJid(acc)]?.let { clock() - it < WINDOW_MS } ?: false

  /** Whether the chat's notice told of something since this process began, or for a push its run was started for. */
  fun told(context: Context, key: String): Boolean {
    val k = ChatNotices.key(key)
    return (NoticeMarks.load(context)[k]?.toldAt ?: 0) >= began || PushConnect.pending(context).any { ChatNotices.key(it.key) == k }
  }
}
