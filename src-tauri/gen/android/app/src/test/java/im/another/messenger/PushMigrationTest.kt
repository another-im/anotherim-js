package im.another.messenger

import android.content.Context
import im.another.messenger.PushMigration.Was
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.unifiedpush.android.connector.UnifiedPush
import java.io.File

/*
 * The choices of the two apks before 0.11 as the one build takes them over
 * (PushMigration): a test per row of its table, on the preferences as those
 * apks left them, read back through what the page reads; then once only,
 * killed halfway, and a new install.
 */
@RunWith(RobolectricTestRunner::class)
class PushMigrationTest {
  private val app get() = Robo.app
  private val ntfy = "io.heckel.ntfy"
  private val monocles = "de.monocles.chat"
  private val sunup = "org.unifiedpush.distributor.sunup"
  private val play = PushServiceImpl.playServices

  @Before fun setUp() {
    Robo.reset()
    for (f in listOf("push", "push_fcm", "push_route", "push_targets", "background")) prefs(f).edit().clear().commit()
    UnifiedPush.forceRemoveDistributor(app)
    for (pkg in listOf(ntfy, monocles, sunup)) runCatching { Robo.uninstallDistributor(pkg) }
    File(PushCrypto.keysPath(app)).delete()
    File(app.filesDir, "datastore").deleteRecursively()
    PushServiceImpl.playServices = { true }
    PushMigration.forget()
  }

  @After fun tearDown() {
    PushServiceImpl.playServices = play
    UnifiedPush.forceRemoveDistributor(app)
    prefs("push_route").edit().clear().commit()
    prefs("background").edit().clear().commit()
  }

  private fun prefs(name: String) = app.getSharedPreferences(name, Context.MODE_PRIVATE)

  private fun install(pkg: String) = Robo.installDistributor(pkg)

  /** An install that ran before: the push keys are there; the gms apk's, Firebase's files too. */
  private fun ran(gms: Boolean) {
    File(PushCrypto.keysPath(app)).apply { parentFile!!.mkdirs() }.writeText("{}")
    if (gms) File(app.filesDir, "datastore").apply { mkdirs() }.resolve("FirebaseHeartBeatX.preferences_pb").writeText("")
  }

  /** The distributor in use, saved with the connector as a register does. */
  private fun inUse(pkg: String, picked: Boolean) {
    install(pkg)
    UnifiedPush.saveDistributor(app, pkg)
    prefs("push_route").edit().putString("using", pkg).commit()
    if (picked) prefs("push_route").edit().putString("distributor", pkg).commit()
    prefs("push").edit().putString("endpoint", "https://push.example/old").commit()
    PushServiceImpl.forgetDistributors()
  }

  private fun stay(service: Boolean, answer: String) {
    prefs("background").edit().putBoolean("service", service).commit()
    if (answer.isNotEmpty()) prefs("background").edit().putString("stay", answer).commit()
  }

  private fun push(): JSONObject = PushServiceImpl.status(app)
  private fun background(): JSONObject = JSONObject(ConnectedService.status(app))

  /** Which way pushes come, whether staying connected is on, its answer. */
  private fun said() = listOf(push().getString("via"), background().getBoolean("service"), background().getString("stay"))

  // -- the rows -------------------------------------------------------------------

  @Test fun gmsWithGooglePushGoesOnThroughGoogle() {
    ran(gms = true)
    prefs("push_route").edit().putBoolean("google", true).commit()
    prefs("push_fcm").edit().putString("token", "tok").commit()
    assertEquals(listOf("fcm", false, ""), said())
    assertEquals("tok", push().getString("token"))
    assertEquals("", push().getString("fallback"))
    assertEquals(true, PushServiceImpl.google(app))
  }

  @Test fun gmsWithATokenFromBeforeThePickWasAskedForGoesOnThroughGoogle() {
    ran(gms = true)
    prefs("push_fcm").edit().putString("token", "tok").commit()
    // A push app installed since does not take it over.
    install(ntfy)
    assertEquals(listOf("fcm", false, ""), said())
    assertEquals(true, PushServiceImpl.google(app))
  }

  @Test fun aRealDistributorInUseIsKeptInEitherApkAndNeverMovedToGoogle() {
    for (gms in listOf(true, false)) for (picked in listOf(true, false)) {
      setUp()
      ran(gms)
      inUse(ntfy, picked)
      val at = "gms $gms, picked $picked"
      assertEquals(at, listOf("unifiedpush", false, ""), said())
      assertEquals(at, ntfy, push().getString("distributor"))
      assertEquals(at, "", push().getString("fallback"))
      assertEquals(at, "https://push.example/old", push().getString("endpoint"))
      // The reader's pick now: a second push app does not make it a question.
      install(sunup)
      PushServiceImpl.forgetDistributors()
      assertEquals(at, ntfy, push().getString("distributor"))
      tearDown()
    }
  }

  @Test fun gmsWithAChatAppsDistributorIsMovedToGooglePushAndSaysSo() {
    for (picked in listOf(true, false)) {
      setUp()
      ran(gms = true)
      inUse(monocles, picked)
      assertEquals(listOf("fcm", false, ""), said())
      assertEquals("moved", push().getString("fallback"))
      // A failure of Google push is not said of the chat app still registered.
      assertEquals("", push().getString("distributor_label"))
      // The old registration stands until Google push is in its place.
      assertEquals(monocles, UnifiedPush.getSavedDistributor(app))
      assertEquals("https://push.example/old", push().getString("endpoint"))
      tearDown()
    }
  }

  @Test fun gmsWithAChatAppsDistributorAndNoPlayServicesIsAskedAboutStayingConnected() {
    PushServiceImpl.playServices = { false }
    ran(gms = true)
    inUse(monocles, picked = true)
    assertEquals(listOf("", false, ""), said())
    assertEquals("", push().getString("fallback"))
    // Its registration still stands, and the page is told to withdraw it once that is answered.
    assertTrue(push().getBoolean("left"))
  }

  @Test fun freeWithAChatAppsDistributorStaysConnectedWhereTheReaderSaidYes() {
    ran(gms = false)
    inUse(monocles, picked = true)
    // Off for the push app, as the free apk had it.
    stay(service = false, answer = "yes")
    assertEquals(listOf("", true, "yes"), said())
    assertTrue(push().getBoolean("google_offered"))
    assertFalse(push().getBoolean("google"))
    assertTrue(push().getBoolean("left"))
  }

  @Test fun freeWithAChatAppsDistributorIsAskedWhereTheReaderSaidNoOrNothing() {
    for (answer in listOf("", "no")) {
      setUp()
      ran(gms = false)
      inUse(monocles, picked = true)
      stay(service = false, answer = answer)
      assertEquals(answer, listOf("", false, ""), said())
      assertEquals("", push().getString("fallback"))
      tearDown()
    }
  }

  @Test fun freeWithNoDistributorStaysConnectedAsItWasAndGooglePushIsOnlyOffered() {
    for ((service, answer) in listOf(true to "yes", false to "no", false to "")) {
      setUp()
      ran(gms = false)
      stay(service, answer)
      assertEquals(listOf("", service, answer), said())
      assertTrue(push().getBoolean("google_offered"))
      assertFalse(push().getBoolean("available"))
      assertFalse(push().getBoolean("off"))
      tearDown()
    }
  }

  @Test fun pushTurnedOffStaysOffInEitherApk() {
    for (gms in listOf(true, false)) for (pkg in listOf(ntfy, monocles)) {
      setUp()
      ran(gms)
      inUse(pkg, picked = true)
      prefs("push_route").edit().putBoolean("off", true).commit()
      stay(service = false, answer = if (gms) "" else "yes")
      val at = "gms $gms, $pkg"
      assertTrue(at, push().getBoolean("off"))
      assertEquals(at, "", push().getString("fallback"))
      // Off is the reader's word: staying connected is not turned on for it.
      assertFalse(at, background().getBoolean("service"))
      tearDown()
    }
  }

  // -- beside the table -----------------------------------------------------------

  @Test fun gmsWithNothingChosenTakesTheNewDefaultUnlessItStaysConnectedOrTurnedGoogleDown() {
    ran(gms = true)
    assertEquals(listOf("fcm", false, ""), said())
    setUp()
    ran(gms = true)
    stay(service = true, answer = "")
    assertEquals(listOf("", true, ""), said())
    setUp()
    ran(gms = true)
    prefs("push_route").edit().putBoolean("google", false).commit()
    assertEquals(listOf("", false, ""), said())
    assertTrue(push().getBoolean("google_offered"))
  }

  @Test fun bothOnStayBothOn() {
    ran(gms = false)
    inUse(ntfy, picked = false)
    stay(service = true, answer = "yes")
    assertEquals(listOf("unifiedpush", true, "yes"), said())
  }

  @Test fun aNewInstallPushesThroughGoogleWhereItCanAndElseIsAsked() {
    assertEquals(listOf("fcm", false, ""), said())
    assertNull(PushServiceImpl.google(app))
    setUp()
    PushServiceImpl.playServices = { false }
    assertEquals(listOf("", false, ""), said())
    // The keys the page has made since do not make it an old one.
    PushMigration.forget()
    ran(gms = false)
    PushServiceImpl.playServices = { true }
    assertEquals(listOf("fcm", false, ""), said())
  }

  // -- once, whatever happens -------------------------------------------------------

  @Test fun itRunsOnceAndLaterChoicesStand() {
    ran(gms = false)
    inUse(monocles, picked = true)
    stay(service = false, answer = "yes")
    assertEquals(listOf("", true, "yes"), said())
    // The reader takes Google push and turns staying connected off; the next processes leave it so.
    PushServiceImpl.chooseGoogle(app)
    ConnectedService.set(app, false)
    ConnectedService.setStay(app, "")
    repeat(3) {
      PushMigration.forget()
      PushServiceImpl.forgetDistributors()
      assertEquals(listOf("fcm", false, ""), said())
      assertEquals("", push().getString("fallback"))
    }
  }

  /** Killed after any of its writes, the next start ends where an undisturbed one does. */
  @Test fun killedHalfwayItEndsTheSame() {
    val cases = listOf<() -> Unit>(
      { ran(gms = true); inUse(monocles, picked = true) },
      { ran(gms = false); inUse(monocles, picked = true); stay(false, "yes") },
      { ran(gms = false); inUse(monocles, picked = true); stay(false, "no") },
      { ran(gms = false); inUse(ntfy, picked = false); stay(false, "yes") },
      { ran(gms = false); stay(true, "yes") },
      { ran(gms = true); stay(true, "") },
    )
    for ((i, case) in cases.withIndex()) {
      setUp()
      case()
      val whole = said()
      val route = prefs("push_route").all.toMap()
      tearDown()

      setUp()
      case()
      val before = prefs("push_route").all.toMap()
      PushMigration.run(app)
      // As a kill between the two commits leaves it: the first written, the second not.
      prefs("push_route").edit().clear().apply {
        for ((k, v) in before) if (v is Boolean) putBoolean(k, v) else if (v is String) putString(k, v)
      }.commit()
      PushMigration.forget()
      PushServiceImpl.forgetDistributors()
      assertEquals("case $i", whole, said())
      assertEquals("case $i", route, prefs("push_route").all.toMap())
      tearDown()
    }
  }

  @Test fun distributorsThatCannotBeListedLeaveItForTheNextLook() {
    ran(gms = false)
    inUse(ntfy, picked = true)
    val broken = object : android.content.ContextWrapper(app) {
      override fun getPackageManager(): android.content.pm.PackageManager = throw IllegalStateException("the package manager is away")
      override fun getApplicationContext(): Context = this
    }
    PushMigration.run(broken)
    assertFalse(prefs("push_route").contains(PushMigration.KEY))
    assertEquals(listOf("unifiedpush", false, ""), said())
    assertTrue(prefs("push_route").contains(PushMigration.KEY))
  }

  @Test fun theUpdateItselfStartsStayingConnectedAgainForTheFreeReaderWhoSaidYes() {
    ran(gms = false)
    inUse(monocles, picked = true)
    stay(service = false, answer = "yes")
    BootReceiver().onReceive(app, android.content.Intent(android.content.Intent.ACTION_MY_PACKAGE_REPLACED))
    assertEquals(ConnectedService::class.java.name, shadowOf(app).nextStartedService?.component?.className)
  }

  // -- the rule alone ---------------------------------------------------------------

  /** Whoever had a delivery before has one after, or is asked: over every combination an old install can be in. */
  @Test fun nobodyWhoHadDeliveryIsLeftWithNoneUnasked() {
    val some = listOf(null, true, false)
    for (gms in listOf(true, false)) for (inUse in listOf(null, ntfy, monocles)) for (picked in listOf(true, false))
      for (google in some) for (token in listOf(true, false)) for (off in listOf(true, false))
        for (service in listOf(true, false)) for (stay in listOf("", "yes", "no")) for (play in listOf(true, false)) {
          if (!gms && (google != null || token)) continue
          if (gms && stay.isNotEmpty()) continue
          val was = Was(true, gms, listOfNotNull(inUse), inUse, inUse?.takeIf { picked }, google, token, off, service, stay)
          val now = PushMigration.plan(was)
          assertEquals("$was", now, PushMigration.plan(was.copy(service = now.service, stay = now.stay)))
          val way = PushRegistration.pick(PushRegistration.Distributors(listOfNotNull(inUse), inUse, chosen = now.distributor), play, now.google)
          val had = service || (!off && (inUse != null || (gms && play && (google == true || token))))
          val has = now.service || (!off && way != PushRegistration.Pick.None)
          val asked = way == PushRegistration.Pick.None && !now.service && now.stay.isEmpty() && !off
          assertTrue("$was -> $now", !had || has || asked)
          // Google push never by itself for the free apk's reader, a real distributor never moved.
          if (!gms) assertFalse("$was", way == PushRegistration.Pick.Google)
          if (inUse == ntfy) assertEquals("$was", PushRegistration.Pick.Use(ntfy), way)
          if (service) assertTrue("$was", now.service)
        }
  }
}
