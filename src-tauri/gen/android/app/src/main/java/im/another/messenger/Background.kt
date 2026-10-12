package im.another.messenger

/**
 * The background path's rules (the page's state/delivery.ts, docs/delivery.md):
 * with no UnifiedPush distributor installed nothing wakes the app for a
 * message, so the one way a message arrives while the app is out of sight
 * is for the app to stay connected -- the foreground "connected" service
 * (ConnectedService.kt) keeps the process alive and the battery-optimisation
 * exemption keeps Doze off its socket. What the page is told about it, and
 * what the activity does about it on each resume, is decided here.
 *
 * Plain JVM, no Android types, so src/test runs it without a device, as
 * LogExport is.
 */
object Background {
  /** The preferences file the choice is kept in, and its one key. */
  const val PREFS = "background"
  const val KEY_SERVICE = "service"

  /**
   * The foreground service type: `specialUse` (ServiceInfo
   * .FOREGROUND_SERVICE_TYPE_SPECIAL_USE, 1 shl 30), declared in the manifest
   * with the subtype below, and the one type whose rules fit a connection
   * held open indefinitely. `dataSync` is for a bounded transfer and Android
   * 15 stops it after six hours a day; `remoteMessaging` is for carrying
   * messages between the user's own devices, not for receiving them; and a
   * persistent XMPP stream is neither.
   */
  const val SERVICE_TYPE_SPECIAL_USE = 1 shl 30

  /** What the manifest says the special use is (PROPERTY_SPECIAL_USE_FGS_SUBTYPE). */
  const val SPECIAL_USE_SUBTYPE = "Keeps the XMPP connection open so messages arrive without a push distributor"

  /** The notice's channel and id; the id is outside hashCode's range of a chat key only by convention, so it is kept well apart. */
  const val CHANNEL = "connection"
  const val NOTICE_ID = 0x7f0a0001

  /** What the page reads (`ShellBridge.backgroundStatus`, `__anotherBackgroundChanged`). */
  fun statusJson(exempt: Boolean, service: Boolean): String =
    "{\"exempt\":$exempt,\"service\":$service}"

  /**
   * Whether the activity, coming to the front, should (re)start the service:
   * wanted by the user and not already running. Starting it from the
   * activity is what Android allows; from the background it would not be.
   */
  fun startOnResume(wanted: Boolean, running: Boolean): Boolean = wanted && !running

  /**
   * Whether the system's exemption dialog is worth opening: not when the
   * app is exempt already (the dialog would only confuse), and only on the
   * releases that have it (API 23+; this app's minimum is 30, so always).
   */
  fun askExemption(exempt: Boolean, sdk: Int): Boolean = !exempt && sdk >= 23

  /**
   * A restart with no intent (START_STICKY after the process was killed)
   * finds the process without the activity, and so without the backend
   * that held the connection: nothing to keep alive, so the service stops
   * rather than announce a connection that does not exist.
   */
  fun keepAfterRestart(hasIntent: Boolean): Boolean = hasIntent
}
