package im.another.messenger

import android.content.Context

/**
 * Each account's name as the page shows it (the name given it, else its
 * nickname; state/shell-account-names.ts, the bridge's `accountName`), so a
 * push that names no chat says "New message (Ann)" while no page is up,
 * the account's JID only when it has no name (issue #282). Kept by the
 * account lower-cased, as PushMutes keeps its lists.
 */
object AccountNames {
  private fun prefs(context: Context) = context.getSharedPreferences("account_names", Context.MODE_PRIVATE)

  /** `acc`'s name, replacing the one before; a blank one forgets it. */
  fun save(context: Context, acc: String, name: String) {
    if (acc.isEmpty()) return
    val key = PushNotices.noticeJid(acc)
    val kept = name.trim()
    prefs(context).edit().apply { if (kept.isEmpty()) remove(key) else putString(key, kept) }.apply()
  }

  /** `acc`'s name as last told, "" for none. */
  fun of(context: Context, acc: String): String =
    if (acc.isEmpty()) "" else prefs(context).getString(PushNotices.noticeJid(acc), null).orEmpty()
}
