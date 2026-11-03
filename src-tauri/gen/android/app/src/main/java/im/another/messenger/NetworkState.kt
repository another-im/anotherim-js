package im.another.messenger

/**
 * What the backend is told about the network (`conn set_online`,
 * `conn network_changed`; LIVENESS.md §9), decided from the default
 * network's callbacks (NetworkWatch.kt) -- the rules, apart from Android.
 *
 * The default network existing is not enough. When Android cuts a
 * backgrounded app off -- Doze, app standby, background data restricted,
 * Data Saver -- the device's default network stays up: there is no onLost,
 * `NET_CAPABILITY_INTERNET` is still there, and what changes is the
 * blocked status this app is given for it (onBlockedStatusChanged). Before,
 * only onAvailable and onLost were heard, so a phone put away kept a session
 * redialling a network it could not use, every 5 s, each dial "failed to
 * lookup address information" (the user, 2026-10-02: "There is attempt to
 * reconnect I guess in background. Aren't we aware of that").
 *
 * Online is: a default network, with INTERNET, not blocked for this app.
 * VALIDATED is not required -- a network the system could not validate
 * (its check servers filtered, a captive portal half-passed) may still
 * reach the XMPP server, and saying `offline` there would hold the
 * session for good -- but its arrival is news: a session waiting out its
 * backoff dials now. So the frames are:
 *
 * - offline: `set_online 0` (the session holds as `offline`, nothing
 *   counted, no attempt every few seconds);
 * - online: `set_online 1` and `network_changed` (dial now, or probe);
 * - changed: `network_changed` alone, when, already online, the default
 *   network is another one or has just been validated.
 *
 * A new default network is decided on once Android has said all it says
 * of it: its capabilities AND its blocked status. Since API 29 (minSdk is
 * 30) a network's arrival is one bundle in this order -- onAvailable,
 * onCapabilitiesChanged, onLinkPropertiesChanged, onBlockedStatusChanged
 * (ConnectivityManager.NetworkCallback's four-argument onAvailable) -- so
 * deciding at the capabilities took the network as unblocked for a moment:
 * a hand-over to a network blocked for this app (cellular under Data
 * Saver, any network in the background under Doze, app standby or
 * Android 15's background restriction) said `online` and dialled, then
 * `offline` a millisecond later; a hand-over to an unblocked one said its
 * `network_changed` one callback early, before anything was known.
 *
 * Plain JVM, no Android types (a network is its handle), so src/test runs
 * it as it runs Background.
 */
class NetworkState {
  enum class Say { NOTHING, OFFLINE, ONLINE, CHANGED }

  private var network: Long? = null
  /** Whether capabilities have been heard for [network] yet (onAvailable comes before them). */
  private var known = false
  /** Whether its blocked status has been heard yet (the last of the arrival's callbacks). */
  private var blockedKnown = false
  private var internet = false
  private var validated = false
  private var blocked = false
  /** What the backend was last told: null before anything. */
  private var said: Boolean? = null
  /** The network the last word was about, so a switch is news. */
  private var saidFor: Long? = null
  private var saidValidated = false

  /** Online as the callbacks say it now. */
  val online: Boolean
    @Synchronized get() = network != null && known && blockedKnown && internet && !blocked

  /** The default network is [net]: a new one starts unknown, its capabilities and blocked status follow. */
  @Synchronized
  fun available(net: Long): Say {
    if (net != network) {
      network = net
      known = false
      blockedKnown = false
      internet = false
      validated = false
      blocked = false
    }
    return decide()
  }

  @Synchronized
  fun capabilities(net: Long, hasInternet: Boolean, isValidated: Boolean): Say {
    if (net != network) available(net)
    known = true
    internet = hasInternet
    validated = isValidated
    return decide()
  }

  @Synchronized
  fun blocked(net: Long, isBlocked: Boolean): Say {
    if (net != network) available(net)
    blockedKnown = true
    blocked = isBlocked
    return decide()
  }

  /** onLost: only the current default network's loss is news (a switch reports the new one first). */
  @Synchronized
  fun lost(net: Long): Say {
    if (net != network) return Say.NOTHING
    network = null
    known = false
    blockedKnown = false
    return decide()
  }

  companion object {
    /**
     * The shell's own requests for a word, `module method args` each, in
     * order: set_online before network_changed, so a dial it starts is one
     * the session counts as online. No `acc`: the backend fans them out to
     * every account and remembers set_online for accounts built later.
     */
    fun frames(say: Say): List<Triple<String, String, String>> = when (say) {
      Say.NOTHING -> emptyList()
      Say.OFFLINE -> listOf(Triple("conn", "set_online", "{\"online\":0}"))
      Say.ONLINE -> listOf(Triple("conn", "set_online", "{\"online\":1}"), Triple("conn", "network_changed", "{}"))
      Say.CHANGED -> listOf(Triple("conn", "network_changed", "{}"))
    }

    /**
     * Whether a default network with these capabilities is metered, as the
     * page's auto-download asks it (ShellBridge.metered, state/metered.ts):
     * not when the system says NOT_METERED, or TEMPORARILY_NOT_METERED (a
     * mobile plan's unmetered spell), and not without a network at all --
     * nothing downloads there anyway, and a false "metered" would hold the
     * pictures after the network comes back. Conversations' Wi-Fi rule.
     */
    fun metered(hasNetwork: Boolean, notMetered: Boolean, temporarilyNotMetered: Boolean): Boolean =
      hasNetwork && !notMetered && !temporarilyNotMetered

    /**
     * Whether a request's reply (NativeCalls.request) says the backend was
     * not there yet -- a callback before the Tauri app's setup has made it,
     * or a backend busy past the shell's timeout -- rather than that it
     * refused the frame: only the first is worth sending again.
     */
    fun notThereYet(reply: String): Boolean =
      reply.contains("\"error\"") &&
        (reply.contains("the app is not up") || reply.contains("backend is not running") || reply.contains("did not answer"))
  }

  private fun decide(): Say {
    // Between onAvailable and the last of its callbacks (the blocked
    // status) nothing is known: wait for them rather than call a new
    // network offline, or online, for a moment.
    if (network != null && !(known && blockedKnown)) return Say.NOTHING
    val now = online
    val was = said
    val switched = now && saidFor != null && saidFor != network
    val newlyValid = now && validated && !saidValidated
    said = now
    saidFor = if (now) network else null
    saidValidated = now && validated
    return when {
      was != now -> if (now) Say.ONLINE else Say.OFFLINE
      switched || newlyValid -> Say.CHANGED
      else -> Say.NOTHING
    }
  }
}
