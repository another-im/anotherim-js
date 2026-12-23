package im.another.messenger

/**
 * When the shell goes to the UnifiedPush connector, apart from Android so
 * the JVM tests can read it (PushRegistrationTest).
 *
 * Every call into the connector's distributor lookup -- getDistributors,
 * and getSavedDistributor, which runs it too -- asks the package manager
 * over binder and logs "Found distributor with package name ..." once per
 * distributor. The page asked through pushStatus on every change of its
 * store and through pushRegister on every account's every `connected`, the
 * register on the main thread; logcat filled with those lines, each register made the
 * distributor send the endpoint again (the "getWebPushKeys: keys found"
 * lines every 2-3 s), and the main thread waited on the binder calls. So:
 *
 * - the distributors are listed once and kept ([Cache]) until something can
 *   have changed them: a register or unregister, the connector's own word,
 *   or the activity coming back from wherever the user may have installed
 *   or removed one;
 * - a register for the key this process has already registered, with the
 *   endpoint kept and the distributor still there, does not go to the
 *   distributor again ([needed]): the page hears the endpoint it has. Once
 *   per process it does go, as the connector asks of an app at each start,
 *   and once a day ([RENEW_MS]) in a process that lives longer.
 */
object PushRegistration {
  /**
   * What the connector said about distributors, read once: those
   * [installed], the one it has [saved], the reader's own pick
   * ([chosen], ours, `push_route`), the system's default for UnifiedPush's
   * LINK ([systemDefault], `UnifiedPush.resolveDefaultDistributor`), and
   * each one's name as the launcher shows it ([labels]); [label] is the one
   * in use's, or the saved one's.
   */
  data class Distributors(
    val installed: List<String>,
    val saved: String?,
    val label: String = "",
    val chosen: String? = null,
    val systemDefault: String? = null,
    val labels: Map<String, String> = emptyMap(),
  )

  /**
   * Chat apps that carry a UnifiedPush distributor of their own
   * (Conversations' "UnifiedPush distributor" and its forks): it works only
   * through the reader's XMPP account and a push server set up there, so a
   * phone with one installed is no sign that it pushes. Never picked for
   * the reader, only offered (the owner's report, 2026-12-06: Monocles
   * installed beside ntfy took another.im's registration and gave no
   * endpoint). A package or a family of them (its prefix).
   */
  val EMBEDDED = listOf(
    "eu.siacs.conversations",
    "im.conversations.android",
    "de.monocles",
    "eu.monocles",
    "com.cheogram.android",
    "de.pixart.messenger",
    "im.quicksy.client",
    "org.snikket.android",
  )

  /** Whether [pkg] is a chat app's embedded distributor ([EMBEDDED]). */
  fun embedded(pkg: String): Boolean = EMBEDDED.any { pkg == it || pkg.startsWith("$it.") }

  /** Which way pushes come, and through which distributor ([pick]). */
  sealed class Pick {
    /** UnifiedPush through [pkg]. */
    data class Use(val pkg: String) : Pick()

    /** UnifiedPush, but the reader has to pick among [Distributors.installed]; [suggested] a dedicated one, if any. */
    data class Ask(val suggested: String?) : Pick()

    /** Google's push (the gms build, picked by the reader). */
    object Google : Pick()

    /** Nothing: no distributor, Google's push not picked or not there. */
    object None : Pick()
  }

  /**
   * The distributor, never by install order (the connector's list is in
   * the package manager's order, which put Monocles before ntfy):
   *
   * 1. the reader's own pick, while it is installed;
   * 2. the one saved before, unless it is a chat app's ([embedded]): an
   *    install that pushes through ntfy goes on as it was;
   * 3. Google's push, where the reader picked it ([google]) and Play
   *    services are there ([play]): a distributor installed since does
   *    not take over, the reader picks it if they want it;
   * 4. the system's default for UnifiedPush, unless a chat app's;
   * 5. the only dedicated one (ntfy, Sunup, NextPush, ...) installed;
   * 6. several dedicated ones, or only chat apps': the reader is asked
   *    ([Pick.Ask]), a dedicated one suggested;
   * 7. none.
   *
   * 4 and 5 only where no distributor was in use: once the saved one is
   * uninstalled the reader is asked (6), never moved to another unasked.
   * Any app can declare itself a distributor, and the one that holds the
   * endpoint sees when pushes come and can drop or replay them (the native
   * audit 2026-12-07, B5-L1).
   */
  fun pick(d: Distributors, play: Boolean, google: Boolean): Pick {
    val installed = d.installed
    d.chosen?.takeIf { it in installed }?.let { return Pick.Use(it) }
    d.saved?.takeIf { it in installed && !embedded(it) }?.let { return Pick.Use(it) }
    if (play && google) return Pick.Google
    val dedicated = installed.filterNot(::embedded)
    val carrierGone = d.saved != null && d.saved !in installed && !embedded(d.saved)
    if (!carrierGone) {
      d.systemDefault?.takeIf { it in installed && !embedded(it) }?.let { return Pick.Use(it) }
      if (dedicated.size == 1) return Pick.Use(dedicated[0])
    }
    if (installed.isNotEmpty()) return Pick.Ask(dedicated.minByOrNull { d.labels[it]?.lowercase() ?: it })
    return Pick.None
  }

  /** The pick, or null where the reader's pick has gone (uninstalled): to be forgotten. */
  fun chosenStill(chosen: String?, installed: List<String>): String? = chosen?.takeIf { it in installed }

  /** One snapshot at a time, filled by [load] on first use after [forget]. */
  class Cache(private val load: () -> Distributors) {
    @Volatile
    private var known: Distributors? = null

    fun get(): Distributors = known ?: synchronized(this) { known ?: load().also { known = it } }

    fun forget() {
      known = null
    }
  }

  /**
   * Whether `UnifiedPush.register` has to run for [vapid]: not when this
   * process registered the same key already, an endpoint is kept, and the
   * distributor it was made with is still installed and still the one to
   * [use] (the reader may have picked another).
   */
  fun needed(
    registeredHere: String?, vapid: String, endpoint: String, d: Distributors, use: String? = d.saved,
    registeredAt: Long = 0L, now: Long = 0L,
  ): Boolean =
    registeredHere != vapid || endpoint.isEmpty() || d.saved == null || d.saved !in d.installed || d.saved != use ||
      (registeredAt > 0L && now - registeredAt >= RENEW_MS)

  /**
   * How long a register with the distributor holds before the next one
   * goes to it again, in a process that lives that long (Stay connected):
   * a distributor whose endpoint died at its server (forge #267: a 404
   * there, which nothing tells this app) gets the chance to make a new one,
   * which comes back as a new endpoint and is declared (PushServiceImpl.moved).
   */
  const val RENEW_MS = 24 * 3_600_000L
}
