package im.another.messenger

import android.content.Context
import android.content.Intent
import java.security.MessageDigest
import java.security.SecureRandom

/**
 * The shell's own intents to MainActivity -- a notice's tap
 * (ShellNotifications.ACTION_OPEN), Answer (CallNotifier.ACTION_ANSWER), the
 * ongoing call (CallNotifier.ACTION_OPEN_CALL, ACTION_OPEN_GROUP) -- carry this install's
 * random token, and MainActivity acts on one of those actions only when the
 * token is there. The activity is exported for the launcher and xmpp: links,
 * so any other app could otherwise send it the same actions: answer a
 * ringing call with the microphone, open a chat.
 *
 * The token is made once and kept in the app's private preferences, which
 * no backup or transfer carries (the manifest's backup rules).
 */
object ShellIntents {
  const val EXTRA_TOKEN = "im.another.messenger.token"
  private const val PREFS = "shell_intents"
  private const val KEY = "token"

  /** This install's token, made on first use. */
  @Synchronized
  fun token(context: Context): String {
    val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    prefs.getString(KEY, null)?.takeIf { it.isNotEmpty() }?.let { return it }
    val bytes = ByteArray(32)
    SecureRandom().nextBytes(bytes)
    val made = bytes.joinToString("") { "%02x".format(it) }
    prefs.edit().putString(KEY, made).commit()
    return made
  }

  /** `intent` with the token, for a PendingIntent or a start of the shell's own. */
  fun stamp(context: Context, intent: Intent): Intent = intent.putExtra(EXTRA_TOKEN, token(context))

  /** Whether `intent` came from the shell itself. */
  fun trusted(context: Context, intent: Intent): Boolean = matches(intent.getStringExtra(EXTRA_TOKEN), token(context))

  /** `given` is the token, compared in constant time. */
  fun matches(given: String?, token: String): Boolean =
    given != null && token.isNotEmpty() && MessageDigest.isEqual(given.toByteArray(), token.toByteArray())
}
