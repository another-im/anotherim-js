package im.another.messenger

import android.content.ComponentName
import android.content.ContextWrapper
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageInfo
import android.content.pm.ResolveInfo
import android.provider.Settings
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf

/*
 * The vendor's autostart switch (forge #277): the right screen per
 * manufacturer where the phone has it, the app's own settings page where it
 * has none, no line anywhere else, and gone once its button was pressed.
 */
@RunWith(RobolectricTestRunner::class)
class VendorAutostartTest {
  private val app get() = Robo.app
  private val phone = VendorAutostart.manufacturer
  private val screens = mapOf(
    "HUAWEI" to "com.huawei.systemmanager/com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity",
    "HONOR" to "com.hihonor.systemmanager/com.hihonor.systemmanager.startupmgr.ui.StartupNormalAppListActivity",
    "Xiaomi" to "com.miui.securitycenter/com.miui.permcenter.autostart.AutoStartManagementActivity",
    "Redmi" to "com.miui.securitycenter/com.miui.permcenter.autostart.AutoStartManagementActivity",
    "POCO" to "com.miui.securitycenter/com.miui.permcenter.autostart.AutoStartManagementActivity",
    "OPPO" to "com.coloros.safecenter/com.coloros.safecenter.permission.startup.StartupAppListActivity",
    "realme" to "com.oplus.safecenter/com.oplus.safecenter.permission.startup.StartupAppListActivity",
    "OnePlus" to "com.oplus.safecenter/com.oplus.safecenter.permission.startup.StartupAppListActivity",
    "vivo" to "com.vivo.permissionmanager/com.vivo.permissionmanager.activity.BgStartUpManagerActivity",
  )

  @Before fun setUp() {
    Robo.reset()
    ConnectedService.prefs(app).edit().clear().commit()
  }

  @After fun tearDown() {
    VendorAutostart.manufacturer = phone
    ConnectedService.prefs(app).edit().clear().commit()
  }

  private fun has(component: String) {
    val c = ComponentName.unflattenFromString(component)!!
    val info = ActivityInfo().apply { packageName = c.packageName; name = c.className; exported = true }
    shadowOf(app.packageManager).installPackage(PackageInfo().apply { packageName = c.packageName })
    shadowOf(app.packageManager).addOrUpdateActivity(info)
    shadowOf(app.packageManager).addResolveInfoForIntent(Intent().setComponent(c), ResolveInfo().apply { activityInfo = info })
  }

  private fun offered(): String = JSONObject(ConnectedService.status(app)).getString("autostart")

  private fun assertAppDetails(i: Intent) {
    assertEquals(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, i.action)
    assertEquals("package:${app.packageName}", i.dataString)
  }

  @Test fun eachVendorsOwnScreenThenTheAppsPage() {
    for ((name, screen) in screens) {
      VendorAutostart.manufacturer = name
      // Not on this phone: the app's own page.
      assertAppDetails(VendorAutostart.intents(app).single())
      has(screen)
      val found = VendorAutostart.intents(app)
      assertEquals(name, ComponentName.unflattenFromString(screen), found.first().component)
      assertAppDetails(found.last())
      shadowOf(app.packageManager).removePackage(screen.substringBefore('/'))
    }
  }

  @Test fun anOlderHuaweiHasTheOlderScreen() {
    VendorAutostart.manufacturer = "HUAWEI"
    has("com.huawei.systemmanager/com.huawei.systemmanager.optimize.process.ProtectActivity")
    assertEquals("com.huawei.systemmanager.optimize.process.ProtectActivity", VendorAutostart.intents(app).first().component!!.className)
  }

  @Test fun theLineIsForTheseVendorsAloneAndGoesOnceItsButtonWasPressed() {
    for (name in listOf("Google", "samsung", "Fairphone", "")) {
      VendorAutostart.manufacturer = name
      assertEquals(name, "", offered())
    }
    VendorAutostart.manufacturer = "Redmi"
    assertEquals("xiaomi", offered())
    has(screens.getValue("Redmi"))
    VendorAutostart.open(app)
    assertEquals("com.miui.securitycenter", shadowOf(app).nextStartedActivity.component!!.packageName)
    assertEquals("", offered())
  }

  @Test fun aScreenThatRefusesUsLeavesTheAppsPage() {
    VendorAutostart.manufacturer = "vivo"
    has(screens.getValue("vivo"))
    val started = ArrayList<Intent>()
    val refusing = object : ContextWrapper(app) {
      override fun startActivity(intent: Intent) {
        if (intent.component?.packageName == "com.vivo.permissionmanager") throw SecurityException("not exported")
        started.add(intent)
      }
    }
    VendorAutostart.open(refusing)
    assertAppDetails(started.single())
  }

  @Test fun theManifestMayAskAboutEachVendorsPackage() {
    // Read from the source: PackageManager does not tell an app its own <queries>.
    val manifest = listOf("src/main/AndroidManifest.xml", "app/src/main/AndroidManifest.xml").map { java.io.File(it) }.first { it.exists() }.readText()
    for (pkg in screens.values.map { it.substringBefore('/') }.toSet()) assertTrue(pkg, manifest.contains("<package android:name=\"$pkg\" />"))
  }
}
