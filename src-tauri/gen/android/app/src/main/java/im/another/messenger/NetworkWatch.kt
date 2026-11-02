package im.another.messenger

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.util.Log
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * The default network, as this app may use it, told to the backend
 * straight from Kotlin (NativeCalls.request, the path the call buttons
 * take), not through the page: `conn set_online 0|1` and
 * `conn network_changed` as NetworkState decides them.
 *
 * One per process, registered when the activity is first created and kept
 * for the life of the process -- the backend lives as long as the process
 * does, with or without the activity (ConnectedService keeps it so), and so
 * must its word on the network. The callbacks come on the system's
 * connectivity thread; the requests go out in order on a thread of their
 * own, since each waits for the backend's reply.
 *
 * In the background without ConnectedService, Android cuts this app's
 * network a few seconds after the activity stops (Doze, app standby,
 * restricted background data): the callback hears it as blocked, the
 * session is told offline and holds -- no dial, no attempt counted -- and
 * the push distributor is what wakes the app for a message. When the
 * system lets the app through again (back in front, the service started, a
 * maintenance window) the callback hears that too, and the session dials at
 * once. With ConnectedService running the app is not blocked, so the same
 * rule keeps it reconnecting as before.
 */
object NetworkWatch {
  const val TAG = "anotherim-net"

  /** How often, and how many times, a word the backend was not up for is sent again. */
  private const val RETRY_MS = 2000L
  private const val RETRIES = 30

  private val state = NetworkState()
  private val sender = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "anotherim-net") }

  /** A retry is scheduled (the sender's thread only): it sends what is true then, so one is enough. */
  private var retrying = false

  /** Whether the callback is registered; when it is not, the activity's resume tells the page instead. */
  @Volatile
  var watching: Boolean = false
    private set

  private val callback = object : ConnectivityManager.NetworkCallback() {
    override fun onAvailable(network: Network) = take(state.available(network.networkHandle), "available", network)

    override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) = take(
      state.capabilities(
        network.networkHandle,
        caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET),
        caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED),
      ),
      "capabilities",
      network,
    )

    override fun onBlockedStatusChanged(network: Network, blocked: Boolean) =
      take(state.blocked(network.networkHandle, blocked), if (blocked) "blocked for this app" else "unblocked", network)

    override fun onLost(network: Network) = take(state.lost(network.networkHandle), "lost", network)
  }

  /**
   * Whether a default network this app may use reaches the internet right
   * now, as ConnectivityManager sees it (activeNetwork is null while the
   * app's network is blocked). True when the manager is unavailable: the
   * sessions then dial and find out.
   */
  fun hasInternet(context: Context): Boolean {
    val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return true
    val active = cm.activeNetwork ?: return false
    val caps = cm.getNetworkCapabilities(active) ?: return false
    return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
  }

  /**
   * Whether the default network is metered right now (NetworkState.metered),
   * for the page's auto-download. False when the manager is unavailable: a
   * phone that cannot say is treated as the desktop is.
   */
  fun metered(context: Context): Boolean {
    val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return false
    val active = cm.activeNetwork
    val caps = active?.let { cm.getNetworkCapabilities(it) }
    return NetworkState.metered(
      hasNetwork = caps != null,
      notMetered = caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) == true,
      temporarilyNotMetered = caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_TEMPORARILY_NOT_METERED) == true,
    )
  }

  /** Register once per process; later calls do nothing. */
  @Synchronized
  fun start(context: Context) {
    if (watching) return
    val cm = context.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
    // Too many callbacks, or the permission missing: the resume still tells
    // the page what ConnectivityManager says, and the sessions find a dead
    // link on their own.
    watching = runCatching { cm.registerDefaultNetworkCallback(callback) }
      .onFailure { Log.w(TAG, "no network callback: $it") }
      .isSuccess
  }

  private fun take(say: NetworkState.Say, why: String, network: Network) {
    if (say == NetworkState.Say.NOTHING) return
    Log.i(TAG, "${say.name.lowercase()}: network $network $why")
    sender.execute { deliver(say, 0) }
  }

  /**
   * On the sender's thread: the word's frames, in order. When the backend
   * was not up yet, the word is sent again later -- as what is true by
   * then, not as it was, so a retry never undoes a newer word (set_online
   * is idempotent, and a later network_changed is only a dial now).
   */
  private fun deliver(say: NetworkState.Say, attempt: Int) {
    for ((module, method, args) in NetworkState.frames(say)) {
      val reply = NativeCalls.requestOrError(module, method, args)
      if (NetworkState.notThereYet(reply)) {
        retry(attempt, "$module $method: $reply")
        return
      }
      if (reply.contains("\"error\"")) Log.w(TAG, "$module $method $args: $reply")
      else Log.i(TAG, "$module $method $args: $reply")
    }
  }

  private fun retry(attempt: Int, why: String) {
    if (retrying && attempt == 0) return
    if (attempt >= RETRIES) {
      Log.w(TAG, "gave up: $why")
      return
    }
    retrying = true
    val again = Runnable {
      retrying = false
      deliver(if (state.online) NetworkState.Say.ONLINE else NetworkState.Say.OFFLINE, attempt + 1)
    }
    sender.schedule(again, RETRY_MS, TimeUnit.MILLISECONDS)
  }

  /** Whether the last word was that a usable network is there (the keepalive's test, Background.pokes). */
  val online: Boolean get() = state.online

  /**
   * The keepalive alarm's poke (KeepaliveReceiver, android-6): `conn
   * network_changed`, the probe the resume uses -- a live stream is asked
   * for an `<r/>` or pinged and redialled when the answer does not come
   * within its grace, a waiting reconnect dials now. In order with the
   * network's own words, on their thread. Not retried: a backend not up has
   * no stream to probe.
   */
  fun keepalive() {
    sender.execute {
      val reply = NativeCalls.requestOrError("conn", "network_changed", "{}")
      if (reply.contains("\"error\"")) Log.w(TAG, "keepalive: conn network_changed: $reply")
      else Log.i(TAG, "keepalive: conn network_changed: $reply")
    }
  }

  /**
   * The activity came to the front or went away, told to the backend the
   * same way and in the same order as the network: in front, `conn
   * set_active 1` (XEP-0352: the user is looking) and `conn network_changed`
   * (a waiting reconnect dials now, a live stream is probed); away, `conn
   * set_active 0`. Through the page these waited for the next resume --
   * a paused WebView holds its scripts -- so the server heard "inactive"
   * only together with "active" again, and kept sending a backgrounded app
   * every presence and chat state at full rate. Not retried: a backend not
   * up yet starts active and has no stream to probe.
   */
  fun foreground(inFront: Boolean) {
    val frames = if (inFront) {
      listOf("set_active" to JSONObject().put("active", 1), "network_changed" to JSONObject())
    } else {
      listOf("set_active" to JSONObject().put("active", 0))
    }
    sender.execute {
      for ((method, args) in frames) {
        val reply = NativeCalls.requestOrError("conn", method, args.toString())
        if (reply.contains("\"error\"")) Log.w(TAG, "conn $method $args: $reply")
      }
    }
  }
}
