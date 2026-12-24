package im.another.messenger

import android.content.Context
import android.content.SharedPreferences
import java.io.File
import org.unifiedpush.android.connector.UnifiedPush

/**
 * Up to 0.10 there were two apks, `free` (no Google code) and `gms`; since
 * 0.11 there is one, and it installs over either in place. The choices made
 * in the old one become the new one's (PushRegistration.pick), once, before
 * anything reads them (PushServiceImpl.choicePrefs, ConnectedService.prefs):
 *
 * | was | becomes |
 * |---|---|
 * | Google push in use | Google push, as the reader's pick |
 * | a distributor such as ntfy in use | that one, as the reader's pick |
 * | gms, a chat app's distributor in use | Google push, and Settings says so |
 * | free, a chat app's distributor in use | no push; staying connected as answered, else asked |
 * | free, no distributor | no push; staying connected as it was |
 * | push turned off | off |
 *
 * Whoever had the free apk chose one without Google, so Google push is only
 * offered to them (`google` false), and so to a gms reader who stayed
 * connected and never picked it. A chat app's distributor never delivered:
 * its endpoint only answered 404 (the owner, 2026-12-24), so whoever had
 * picked one had no push. Its registration is no push to count on; it is
 * withdrawn with the next registration (PushServiceImpl.settle) or once
 * staying connected is answered (the page's withdraw of a `left` one).
 *
 * Killed halfway it runs again: the mark goes with the choices in one
 * commit, last, and what is written before it changes no answer.
 */
object PushMigration {
  const val KEY = "migrated"

  /** What an install from before 0.11 had; [ran] false where this is a new one. */
  data class Was(
    val ran: Boolean,
    /** The apk was the gms one. */
    val gms: Boolean,
    /** The distributors installed, a chat app's too; the connector's; the reader's pick. */
    val installed: List<String> = emptyList(),
    val saved: String? = null,
    val chosen: String? = null,
    /** The reader's word on Google push (null none), and whether a token is kept. */
    val google: Boolean? = null,
    val token: Boolean = false,
    val off: Boolean = false,
    val service: Boolean = false,
    /** `yes`, `no` or '' (Background.KEY_STAY). */
    val stay: String = "",
  )

  /** The choices as they go on; [moved]: from a chat app's distributor to Google push. */
  data class Becomes(
    val google: Boolean? = null,
    val distributor: String? = null,
    val moved: Boolean = false,
    val service: Boolean = false,
    val stay: String = "",
  )

  fun plan(w: Was): Becomes {
    if (!w.ran) return Becomes()
    // Asked again should the push go one day, unless staying connected is on beside it.
    val beside = if (w.service) w.stay else ""
    val real = listOf(w.chosen, w.saved).firstOrNull { it != null && it in w.installed && !PushRegistration.embedded(it) }
    if (real != null && w.chosen?.let { it in w.installed && PushRegistration.embedded(it) } != true) {
      return Becomes(google = if (w.gms && w.google != false) null else false, distributor = real, service = w.service, stay = beside)
    }
    val picked = w.chosen != null && w.chosen in w.installed
    if (w.gms && (w.google ?: w.token) && !picked) return Becomes(google = true, service = w.service, stay = beside)
    val chatApp = picked || (w.saved != null && w.saved in w.installed)
    if (w.gms) {
      return when {
        chatApp && !w.off -> Becomes(google = true, moved = true, service = w.service, stay = beside)
        else -> Becomes(google = if (w.google == false || w.service) false else null, service = w.service, stay = w.stay)
      }
    }
    return Becomes(
      google = false,
      // The free apk turned the service off while a push app carried, and on again without one.
      service = w.service || (w.stay == "yes" && !w.off),
      // A "no" said before the chat app was picked is asked again: that app delivered no push.
      stay = if (chatApp && w.stay == "no" && !w.off) "" else w.stay,
    )
  }

  @Volatile
  private var done = false

  /** The tests' fresh process. */
  fun forget() {
    done = false
  }

  private fun file(context: Context, name: String): SharedPreferences = context.getSharedPreferences(name, Context.MODE_PRIVATE)

  fun run(context: Context) {
    if (done) return
    synchronized(this) {
      if (done) return
      val choices = file(context, "push_route")
      if (!choices.contains(KEY)) {
        // A phone that cannot be asked now (the distributors not listed) is asked at the next look.
        val was = try {
          was(context, choices)
        } catch (e: Exception) {
          PushLog.warn("push: the earlier apk's choices not read yet: $e")
          return
        }
        val now = plan(was)
        if (was.ran) {
          PushLog.say("push: the choices of the ${if (was.gms) "gms" else "free"} apk kept: google ${now.google}, distributor ${now.distributor ?: "-"}, moved ${now.moved}, stay ${now.service}")
          file(context, Background.PREFS).edit().apply {
            putBoolean(Background.KEY_SERVICE, now.service)
            if (now.stay.isEmpty()) remove(Background.KEY_STAY) else putString(Background.KEY_STAY, now.stay)
          }.commit()
        }
        choices.edit().apply {
          if (was.ran) {
            if (now.google == null) remove("google") else putBoolean("google", now.google)
            if (now.distributor == null) remove("distributor").remove("using") else putString("distributor", now.distributor)
            if (now.moved) putString(PushServiceImpl.KEY_FALLBACK, "moved")
          }
          putInt(KEY, 1)
        }.commit()
      }
      done = true
    }
  }

  private fun was(context: Context, choices: SharedPreferences): Was {
    val background = file(context, Background.PREFS)
    val token = !file(context, "push_fcm").getString("token", "").isNullOrEmpty()
    // The push keys are made at the page's first start (PushServiceImpl.status), in either apk.
    val ran = File(context.filesDir, PushCrypto.KEYS_FILE).exists() || choices.all.isNotEmpty() || background.all.isNotEmpty() || token
    if (!ran) return Was(ran = false, gms = false)
    return Was(
      ran = true,
      gms = choices.contains("google") || token || firebaseRan(context),
      installed = UnifiedPush.getDistributors(context),
      saved = UnifiedPush.getSavedDistributor(context),
      chosen = choices.getString("distributor", null),
      google = if (choices.contains("google")) choices.getBoolean("google", false) else null,
      token = token,
      off = choices.getBoolean(PushServiceImpl.KEY_OFF, false),
      service = background.getBoolean(Background.KEY_SERVICE, false),
      stay = Background.stayWord(background.getString(Background.KEY_STAY, null)),
    )
  }

  /**
   * Whether the apk before had Firebase in it, which started with every
   * process there and wrote its files whatever the way of push was (seen in
   * both 0.10.3 apks); this one starts it only for Google push (Fcm).
   */
  private fun firebaseRan(context: Context): Boolean =
    File(context.dataDir, "shared_prefs/com.google.firebase.messaging.xml").exists() ||
      File(context.filesDir, "datastore").list()?.any { it.startsWith("FirebaseHeartBeat") } == true
}
