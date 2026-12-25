package im.another.messenger

import android.os.SystemClock

/**
 * The read points a backend tells of as it starts, apart from a real read.
 *
 * With the messages locked, libtacky's call tier asks the server where the
 * chats were read as its session comes up and says `notify <SealedRead>`
 * for those that moved. libtacky 1.5.0-rc1 and -rc2 say it also of a chat
 * whose last read message was told here before, at every new process, and
 * stamp it with the time of asking: newer than any notice of the chat, the
 * one whose push started that process as well as one still unread from
 * before it. The notice rang and was gone three seconds later (the
 * emulator, 2026-12-25). Nothing in the event tells the two apart, so for
 * [WINDOW_MS] of an account's first session of a backend it takes down and
 * marks nothing. The price: a chat read on the desktop while no process of
 * the app lived keeps its notice until the server's read push, a later read
 * or the unlock. A notice too many is better than one too few.
 *
 * Needless from libtacky 1.5.0-rc3, whose event carries the time of the
 * message the read point names.
 */
object ReadStart {
  /** How long after the session is up its own comparison may still be told: the node's answer is waited for, on a slow network too. */
  const val WINDOW_MS = 60_000L

  internal var clock: () -> Long = { SystemClock.elapsedRealtime() }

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
}
