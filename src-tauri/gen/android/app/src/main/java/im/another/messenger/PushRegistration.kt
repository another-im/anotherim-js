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
   * [installed] that can be used (no chat app's, [embedded]), the one it
   * has [saved] (whatever it is), the reader's own pick ([chosen], ours,
   * `push_route`), and each one's name as the launcher shows it
   * ([labels]); [label] is the one in use's, or the saved one's.
   */
  data class Distributors(
    val installed: List<String>,
    val saved: String?,
    val label: String = "",
    val chosen: String? = null,
    val labels: Map<String, String> = emptyMap(),
  )

  /**
   * Chat apps that carry a UnifiedPush distributor of their own
   * (Conversations' "UnifiedPush distributor" and its forks): it works only
   * through the reader's XMPP account and a push server set up there, so a
   * phone with one installed is no sign that it pushes. Neither picked nor
   * offered (forge #267: pushes lost through one). A list of packages, since
   * a distributor declares nothing that tells the two apart; a package or a
   * family of them (its prefix).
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

    /** UnifiedPush, but the reader has to pick among [Distributors.installed]. */
    object Ask : Pick()

    /** Google push. */
    object Google : Pick()

    /** Nothing: no distributor, and no Google push here or none wanted by itself. */
    object None : Pick()
  }

  /**
   * The way pushes come:
   *
   * 1. the reader's own way while it is possible: their distributor
   *    ([Distributors.chosen]), or Google push where Play services are
   *    there ([play]) and [google] is true;
   * 2. the distributor in use before, never moved unasked: any app can
   *    declare itself one, and the one that holds the endpoint sees when
   *    pushes come and can drop or replay them (the native audit
   *    2026-12-07, B5-L1);
   * 3. Google push by itself where Play services are there, unless [google]
   *    is false: the reader turned it down, or came from the build without
   *    Google (PushMigration), and it is only offered;
   * 4. the only distributor there; several, or one that is not the one
   *    that was in use and went: the reader is asked;
   * 5. none.
   */
  fun pick(d: Distributors, play: Boolean, google: Boolean?): Pick {
    val installed = d.installed.filterNot(::embedded)
    d.chosen?.takeIf { it in installed }?.let { return Pick.Use(it) }
    if (play && google == true) return Pick.Google
    d.saved?.takeIf { it in installed }?.let { return Pick.Use(it) }
    if (play && google == null) return Pick.Google
    if (installed.isEmpty()) return Pick.None
    val gone = d.saved != null && !embedded(d.saved)
    return if (installed.size == 1 && !gone) Pick.Use(installed[0]) else Pick.Ask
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
