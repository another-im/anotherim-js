package im.another.messenger

/**
 * The background path's constants (the page's state/delivery.ts, docs/delivery.md):
 * with no UnifiedPush distributor installed nothing wakes the app for a
 * message, so the one way a message arrives while the app is out of sight
 * is for the app to stay connected -- the foreground "connected" service
 * (ConnectedService.kt) keeps the process alive and the battery-optimisation
 * exemption keeps Doze off its socket. What the page is told about it is
 * worded here.
 *
 * Plain JVM, no Android types, so src/test runs it without a device, as
 * LogExport is.
 */
object Background {
  /** The preferences file the choice is kept in, and its keys. */
  const val PREFS = "background"
  const val KEY_SERVICE = "service"

  /**
   * The build without Google: the reader's answer to "Stay connected in the
   * background" (state/delivery.ts `confirmStay`), `yes` or `no`, absent
   * while never asked. Kept apart from [KEY_SERVICE]: a push app picked
   * turns the service off, not the answer, so the service comes back when
   * the push app goes ([fallsBack]).
   */
  const val KEY_STAY = "stay"

  /**
   * The foreground service type: `specialUse` (ServiceInfo
   * .FOREGROUND_SERVICE_TYPE_SPECIAL_USE, 1 shl 30), declared in the manifest
   * with its PROPERTY_SPECIAL_USE_FGS_SUBTYPE, and the one type whose rules fit a connection
   * held open indefinitely. `dataSync` is for a bounded transfer and Android
   * 15 stops it after six hours a day; `remoteMessaging` is for carrying
   * messages between the user's own devices, not for receiving them; and a
   * persistent XMPP stream is neither.
   */
  const val SERVICE_TYPE_SPECIAL_USE = 1 shl 30

  /** The notice's channel and id; the id is outside hashCode's range of a chat key only by convention, so it is kept well apart. */
  const val CHANNEL = "connection"
  const val NOTICE_ID = 0x7f0a0001

  /** "Disconnected": the service the reader wants could not go on (ConnectedService.refused), on [CHANNEL]. */
  const val DISCONNECTED_ID = 0x7f0a0004

  /** What the page reads (`ShellBridge.backgroundStatus`, `__anotherBackgroundChanged`). */
  fun statusJson(exempt: Boolean, service: Boolean, stay: String = ""): String =
    "{\"exempt\":$exempt,\"service\":$service,\"stay\":\"${stayWord(stay)}\"}"

  /** The answer as kept: `yes`, `no`, else '' (never asked). */
  fun stayWord(answer: String?): String = when (answer) {
    "yes" -> "yes"
    "no" -> "no"
    else -> ""
  }

  /**
   * The build without Google, the push app in use uninstalled
   * (DistributorGone): whether the service comes back on its own. Only
   * where the reader said yes to staying connected, the service is not on
   * already, and no other push app took over ([pushLeft]: another one
   * settled on, or Google's push), and the reader has not turned push off
   * ([pushOff]: then staying connected is left as the reader set it).
   * Never asked or said no: nothing starts
   * here; the page asks, or says that messages come only while it is open.
   */
  fun fallsBack(free: Boolean, stay: String?, wanted: Boolean, pushLeft: Boolean, pushOff: Boolean = false): Boolean =
    free && stay == "yes" && !wanted && !pushLeft && !pushOff

  // -- coming back without the activity --

  /** Intent.ACTION_BOOT_COMPLETED and Intent.ACTION_MY_PACKAGE_REPLACED, as the platform spells them. */
  const val ACTION_BOOT = "android.intent.action.BOOT_COMPLETED"
  const val ACTION_REPLACED = "android.intent.action.MY_PACKAGE_REPLACED"

  /**
   * Whether a broadcast to BootReceiver starts the service: the phone
   * booted, or this app was updated (the update killed the process and the
   * service with it), and the user asked to stay connected. Both broadcasts
   * are among Android 12's exemptions for starting a foreground service from
   * the background, and `specialUse` is not on Android 15's list of types a
   * BOOT_COMPLETED receiver may not start (dataSync, camera, mediaPlayback,
   * phoneCall, mediaProjection, microphone).
   */
  fun startsOn(action: String?, wanted: Boolean): Boolean =
    wanted && (action == ACTION_BOOT || action == ACTION_REPLACED)

  /**
   * ConnectedService.onStartCommand: whether the service goes on. A start of
   * the app's own (an intent) always does; the system's restart of a sticky
   * service after it killed the process (no intent) only while the user
   * still wants it -- it then brings the connection back itself, through
   * the headless backend, instead of stopping as it did until android-5.
   */
  fun goesOn(restart: Boolean, wanted: Boolean): Boolean = !restart || wanted

  /**
   * Whether the service starts the headless backend's session: no activity
   * and so no page ([pageUp]), the app's own backend not up in the process
   * ([appUp]), and no session of the service's running already. With the
   * activity up its own backend is the connection, and the service only
   * keeps the process alive, as before.
   */
  fun headless(pageUp: Boolean, appUp: Boolean, sessionUp: Boolean): Boolean = !pageUp && !appUp && !sessionUp

  /**
   * The service's session ends only when it cannot go on: the run broken (the
   * store shut to this device, the backend gone) or no enabled account to
   * keep connected. Never on PushConnect's budget, which is a push run's.
   */
  fun held(run: PushConnect.Run): String? {
    run.broken?.let { return it }
    if (run.expected?.isEmpty() == true) {
      run.broke("no enabled account")
      return run.broken
    }
    return null
  }

  /** A headless backend another run holds (a push's): asked again this often, this many times, before the service gives up. */
  const val BEGIN_RETRY_MS = 5_000L
  const val BEGIN_RETRIES = 60

  // -- the keepalive alarm -------------------------------------------

  /**
   * How often the alarm pokes the connection while the service runs. A
   * foreground service keeps the process, not the CPU: in Doze and in
   * ordinary screen-off suspend libtacky's own keepalive timer (90 s, its
   * `-ping-interval`) does not fire, and a carrier NAT that drops the idle
   * flow (5-30 min on mobile) leaves a dead link nobody notices. An inexact
   * AlarmManager.setAndAllowWhileIdle every 15 minutes (Doze stretches it
   * to its own window, at least 9 minutes apart) wakes the app to probe:
   * no exact alarm, no SCHEDULE_EXACT_ALARM.
   */
  const val KEEPALIVE_MS = 15 * 60_000L

  /**
   * The partial wake lock a poke holds, released by its own timeout: long
   * enough for the probe (an `<r/>` or a ping) to be answered within its
   * grace or found unanswered and the redial begun, and no longer.
   */
  const val KEEPALIVE_WAKE_MS = 15_000L

  /** The alarm's PendingIntent request code. */
  const val KEEPALIVE_REQUEST = 0x7f0a0003

  /** When the next poke is due on the elapsed-realtime clock, from `now` on it. */
  fun nextKeepalive(now: Long): Long = now + KEEPALIVE_MS

  /**
   * Whether a poke is sent: the service up in this process, and the network
   * there as far as NetworkWatch knows (offline, `network_changed` would only
   * dial into nothing; the network's own callback says when it is back).
   * Without the callback registered there is no knowing, so it pokes.
   */
  fun pokes(serviceUp: Boolean, watching: Boolean, online: Boolean): Boolean = serviceUp && (!watching || online)
}
