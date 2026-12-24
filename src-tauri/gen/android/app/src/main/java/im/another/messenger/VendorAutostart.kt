package im.another.messenger

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log

/**
 * The battery managers that close an app in the background past Android's
 * own exemption (Huawei's EMUI, Xiaomi's MIUI, ColorOS, Funtouch): while
 * messages come over the app's own connection, Settings points at the
 * vendor's switch for it (forge #277). No app can read whether it is
 * allowed, so the line goes once its button was pressed ([opened]).
 *
 * The vendors' packages are in the manifest's <queries>: hidden otherwise,
 * so none would resolve.
 */
object VendorAutostart {
  /** A vendor's phones by Build.MANUFACTURER, its page on dontkillmyapp.com, and its screens, newest first. */
  private class Vendor(val names: List<String>, val page: String, val screens: List<Pair<String, String>>)

  private val HUAWEI = listOf(
    "com.huawei.systemmanager" to "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity",
    "com.huawei.systemmanager" to "com.huawei.systemmanager.optimize.process.ProtectActivity",
  )
  private val COLOROS = listOf(
    "com.coloros.safecenter" to "com.coloros.safecenter.permission.startup.StartupAppListActivity",
    "com.oplus.safecenter" to "com.oplus.safecenter.permission.startup.StartupAppListActivity",
  )
  private val VENDORS = listOf(
    Vendor(listOf("huawei"), "huawei", HUAWEI),
    Vendor(
      listOf("honor"), "huawei",
      listOf("com.hihonor.systemmanager" to "com.hihonor.systemmanager.startupmgr.ui.StartupNormalAppListActivity") + HUAWEI,
    ),
    Vendor(
      listOf("xiaomi", "redmi", "poco"), "xiaomi",
      listOf("com.miui.securitycenter" to "com.miui.permcenter.autostart.AutoStartManagementActivity"),
    ),
    Vendor(listOf("oppo"), "oppo", COLOROS),
    Vendor(listOf("realme"), "realme", COLOROS),
    Vendor(listOf("oneplus"), "oneplus", COLOROS),
    Vendor(listOf("vivo"), "vivo", listOf("com.vivo.permissionmanager" to "com.vivo.permissionmanager.activity.BgStartUpManagerActivity")),
  )

  /** Build.MANUFACTURER; a test sets it. */
  @Volatile
  var manufacturer: String = Build.MANUFACTURER ?: ""

  private fun vendor(): Vendor? = manufacturer.trim().lowercase().let { m -> VENDORS.firstOrNull { m in it.names } }

  /** The button was pressed once ([Background.PREFS]). */
  private const val KEY_OPENED = "autostart_opened"

  /** The vendor's page on dontkillmyapp.com where the line is due, else ''. */
  fun offer(context: Context): String =
    if (ConnectedService.prefs(context).getBoolean(KEY_OPENED, false)) "" else vendor()?.page.orEmpty()

  /** What to open, in order: the vendor's screens this phone has, then the app's own page in the system's settings. */
  fun intents(context: Context): List<Intent> =
    vendor()?.screens.orEmpty()
      .map { (pkg, cls) -> Intent().setComponent(ComponentName(pkg, cls)) }
      // Asked of the package manager: Intent.resolveActivity answers a named component unseen.
      .filter { context.packageManager.resolveActivity(it, 0) != null } +
      Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).setData(Uri.parse("package:${context.packageName}"))

  /** The line's button: the first that opens (a screen may be there and refuse other apps). */
  fun open(context: Context) {
    ConnectedService.prefs(context).edit().putBoolean(KEY_OPENED, true).apply()
    for (i in intents(context)) {
      try {
        context.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        return
      } catch (e: Exception) {
        Log.w(ConnectedService.TAG, "autostart: $i did not open: $e")
      }
    }
  }
}
