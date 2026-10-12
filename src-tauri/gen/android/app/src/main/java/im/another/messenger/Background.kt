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
  /** The preferences file the choice is kept in, and its one key. */
  const val PREFS = "background"
  const val KEY_SERVICE = "service"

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

  /** What the page reads (`ShellBridge.backgroundStatus`, `__anotherBackgroundChanged`). */
  fun statusJson(exempt: Boolean, service: Boolean): String =
    "{\"exempt\":$exempt,\"service\":$service}"
}
