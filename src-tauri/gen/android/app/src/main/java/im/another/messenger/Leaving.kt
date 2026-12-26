package im.another.messenger

import android.app.NotificationManager
import android.content.Context
import java.io.File

/**
 * An account that is not here any more, logged out, removed or wiped with the
 * whole store: what the shell keeps of it goes, so nothing shows a notice for
 * it, whatever its server goes on sending (push_notice.rs `nobodys` drops
 * those pushes, by the tags forgotten here). The server itself hears of it
 * from the page while there is a session (state/push.ts); with no account left
 * the push app or Google lets go of the phone's registration too, which ends
 * the pushes of a server that could not be told.
 */
object Leaving {
  /** `acc` was removed. Said twice, the second time does nothing. */
  fun account(context: Context, acc: String) {
    if (acc.isEmpty()) return
    NoticeMarks.forgetAccount(context, acc)
    NoticeTold.forgetAccount(context, acc)
    RoomsHeld.forgetAccount(context, acc)
    UnrungCalls.forgetAccount(context, acc)
    MissedCalls.forget(context, acc)
    PushStamps.forgetAccount(context, acc)
    PushTargets.forget(context, acc)
    PushMutes.forget(context, acc)
    NoticeActions.forget(context, acc)
    ShellNotifications.forgetRequests(context, acc)
    AccountNames.save(context, acc, "")
    ChatShortcuts.forgetAccount(context, acc)
    FileHandout.forgetAccount(context.cacheDir, acc)
    val last = PushCrypto.forget(PushCrypto.keysPath(context), acc)
    notices(context, PushNotices.keyOf(acc, ""))
    if (last) letGo(context)
  }

  /** The store was started over: every account's, by its files, since the page may never have opened it. */
  fun everyone(context: Context) {
    NoticeMarks.forget(context)
    NoticeTold.forget(context)
    RoomsHeld.forget(context)
    UnrungCalls.forget(context)
    MissedCalls.forget(context)
    PushStamps.forget(context)
    PushTargets.clear(context)
    PushMutes.forget(context, "")
    NoticeActions.forget(context, "")
    ShellNotifications.forgetRequests(context, "")
    context.getSharedPreferences("account_names", Context.MODE_PRIVATE).edit().clear().commit()
    ChatShortcuts.forgetAll(context)
    FileHandout.prune(File(context.cacheDir, FileHandout.SHARED_DIR))
    PushCrypto.forget(PushCrypto.keysPath(context), "")
    notices(context, "")
    letGo(context)
  }

  /** The notices up and the ones kept for a run, of the keys beginning with `of` ("" for all). */
  private fun notices(context: Context, of: String) {
    val mine = { key: String -> key.startsWith(of) }
    PushConnect.takeWhere(context) { mine(ChatNotices.key(it.key)) }
    ShellNotifications.withdrawWhere(context, mine)
    MentionNotices.withdrawWhere(context, mine)
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    val missed = NoticeIds.missedTag("", "").substringBefore('\u001f') + "\u001f"
    for (n in runCatching { nm.activeNotifications.toList() }.getOrDefault(emptyList())) {
      if (n.id == NoticeIds.MISSED_ID && mine(ChatNotices.key(n.tag.orEmpty().removePrefix(missed)))) nm.cancel(n.tag, n.id)
    }
  }

  /** The registration behind the pushes withdrawn; the next account to sign in makes a new one. */
  fun letGo(context: Context) {
    PushLog.say("push: no account left, the registration let go")
    val app = context.applicationContext ?: context
    MainActivity.pushWork.execute { runCatching { PushServiceImpl.unregister(app) }.onFailure { PushLog.warn("push: the registration not let go: $it") } }
  }
}
