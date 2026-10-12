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
 * register on the main thread; logcat filled with those lines (the user,
 * 2026-10-02: "I think too many entries in the log"), each register made the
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
 *   per process it does go, as the connector asks of an app at each start.
 */
object PushRegistration {
  /** What the connector said about distributors, read once. */
  data class Distributors(val installed: List<String>, val saved: String?)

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
   * distributor it was made with is still installed.
   */
  fun needed(registeredHere: String?, vapid: String, endpoint: String, d: Distributors): Boolean =
    registeredHere != vapid || endpoint.isEmpty() || d.saved == null || d.saved !in d.installed
}
