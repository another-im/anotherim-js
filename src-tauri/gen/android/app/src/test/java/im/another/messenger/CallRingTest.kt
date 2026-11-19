package im.another.messenger

import android.app.Notification
import android.app.NotificationManager
import android.content.ContextWrapper
import android.content.Intent
import android.content.pm.ServiceInfo
import android.content.res.Configuration
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.os.Looper
import android.widget.FrameLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.NotificationCompat
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowDialog

/*
 * The ringing call as the system's call notification (r14, the user on
 * 0.8.13: on the lock screen the ring was an ordinary collapsed notice, its
 * Answer and Decline only after expanding it): CallStyle.forIncomingCall
 * held by RingService, a phoneCall foreground service, so the system pins it
 * with its buttons showing; the one-time offer of the full-screen
 * permission; and the lock-screen call screen laid out as the page's.
 */
@RunWith(RobolectricTestRunner::class)
class CallRingTest {
  private val app get() = Robo.app
  private val shell get() = CallsShell.get(app)
  private val key = CallCoordinator.ringKey("ann@x", "bob@x")

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
    RingService.wanting.clear()
    RingService.instance = null
    RingService.refused = null
    CallNotifier.fullScreenOverride = true
    IncomingCallActivity.loadAvatar = { _, _ -> null }
  }

  @After fun tearDown() {
    CallNotifier.fullScreenOverride = null
    IncomingCallActivity.loadAvatar = { acc, jid -> IncomingCallActivity.backendAvatar(acc, jid) }
  }

  private fun idle() = shadowOf(Looper.getMainLooper()).idle()

  private fun event(name: String, json: String) {
    NativeCalls.onCallEvent(name, json)
    idle()
  }

  /** The services started since the last look, by class. */
  private fun started(): List<Intent> = generateSequence { shadowOf(app).nextStartedService }.toList()

  /** The service stopped itself with the start it was last given. */
  private fun stopped(s: RingService) = shadowOf(s).isStoppedBySelf || shadowOf(s).stopSelfResultId >= 1

  private fun ringService(intent: Intent) = Robolectric.buildService(RingService::class.java, intent).create().startCommand(0, 1)

  @Test fun theRingIsCallStyleForAnIncomingCallWithTheCallerDeclineAndAnswer() {
    shell
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x","video":true}""")
    val n = Robo.notices()[CallNotifier.id(key)]!!
    assertEquals(CallNotifier.CHANNEL_RINGING, n.channelId)
    assertEquals(Notification.CATEGORY_CALL, n.category)
    assertEquals("android.app.Notification\$CallStyle", n.extras.getString(Notification.EXTRA_TEMPLATE))
    assertEquals(Notification.CallStyle.CALL_TYPE_INCOMING, n.extras.getInt(Notification.EXTRA_CALL_TYPE))
    assertTrue(n.extras.getBoolean("android.callIsVideo"))
    // Ongoing, insistent, coloured, the lock screen's to show whole.
    assertTrue(n.flags and Notification.FLAG_ONGOING_EVENT != 0)
    assertTrue(n.flags and Notification.FLAG_INSISTENT != 0)
    assertTrue(n.extras.getBoolean(Notification.EXTRA_COLORIZED))
    assertEquals(CallNotifier.CALL_COLOR, n.color)
    assertEquals(Notification.VISIBILITY_PUBLIC, n.visibility)
    // The caller as its Person, with a face (their initial until the picture comes).
    val who = n.extras.getParcelable(Notification.EXTRA_CALL_PERSON, android.app.Person::class.java)!!
    assertEquals("bob@x", who.name.toString())
    assertNotNull(who.icon)
    // Decline is the receiver's, Answer opens the app on the call.
    val decline = n.extras.getParcelable(Notification.EXTRA_DECLINE_INTENT, android.app.PendingIntent::class.java)!!
    assertEquals(CallActionReceiver.ACTION_DECLINE, shadowOf(decline).savedIntent.action)
    val answer = n.extras.getParcelable(Notification.EXTRA_ANSWER_INTENT, android.app.PendingIntent::class.java)!!
    assertEquals(CallNotifier.ACTION_ANSWER, shadowOf(answer).savedIntent.action)
    // The full-screen intent: the lock-screen call screen.
    assertEquals(IncomingCallActivity::class.java.name, shadowOf(n.fullScreenIntent).savedIntent.component!!.className)
    // The channel: high importance, the ringtone, vibration.
    val ch = Robo.nm.getNotificationChannel(CallNotifier.CHANNEL_RINGING)
    assertEquals(NotificationManager.IMPORTANCE_HIGH, ch.importance)
    assertNotNull(ch.sound)
    assertTrue(ch.shouldVibrate())
  }

  @Test fun theRingIsHeldByAPhoneCallForegroundServiceAndLetGoWhenItEnds() {
    shell
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x"}""")
    val intent = started().single { it.component?.className == RingService::class.java.name }
    val ring = RingService.ringingFrom(intent)!!
    assertEquals(CallCoordinator.Ringing(key, "ann@x", "bob@x", false, "s1"), ring)
    val c = ringService(intent)
    val s = c.get()
    // Its notice is the ring's own id: the same notice, now the service's.
    assertEquals(CallNotifier.id(key), shadowOf(s).lastForegroundNotificationId)
    assertEquals(ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL, s.foregroundServiceType)
    assertEquals(
      "android.app.Notification\$CallStyle",
      shadowOf(s).lastForegroundNotification.extras.getString(Notification.EXTRA_TEMPLATE),
    )
    assertTrue(s.holds(key))
    // Over: the service lets go of the notice and stops itself.
    event("Ended", """{"acc":"ann@x","sid":"s1","outcome":"missed"}""")
    assertFalse(s.holds(key))
    assertTrue(shadowOf(s).isForegroundStopped)
    assertTrue(shadowOf(s).notificationShouldRemoved)
    assertTrue(stopped(s))
    c.destroy()
    assertNull(RingService.instance)
  }

  @Test fun aRingOverBeforeItsServiceCameUpIsLetGoAtOnce() {
    shell
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x"}""")
    val intent = started().single { it.component?.className == RingService::class.java.name }
    event("Ended", """{"acc":"ann@x","sid":"s1","outcome":"retracted"}""")
    // The service still has to go foreground once (or the system kills the
    // app), then lets go in the same breath.
    val s = ringService(intent).get()
    assertEquals(CallNotifier.id(key), shadowOf(s).lastForegroundNotificationId)
    assertFalse(s.holds(key))
    assertTrue(shadowOf(s).isForegroundStopped)
    assertTrue(stopped(s))
  }

  @Test fun answeredTheCallsOwnServiceStartsBeforeTheRingLetsGo() {
    shell
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x"}""")
    val s = ringService(started().single { it.component?.className == RingService::class.java.name }).get()
    shell.coordinator.answer(key)
    NativeCalls.onCallEvent("Active", """{"acc":"ann@x","sid":"s1"}""")
    // Before the main looper turns: the ongoing call's service is asked for
    // while the ring still holds the app in the foreground.
    assertTrue(started().any { it.component?.className == CallService::class.java.name })
    assertTrue(s.holds(key))
    idle()
    assertFalse(s.holds(key))
    assertTrue(stopped(s))
  }

  @Test fun theAppInFrontTakesTheRingAndTheServiceLetsGo() {
    shell
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x"}""")
    val s = ringService(started().single { it.component?.className == RingService::class.java.name }).get()
    shell.coordinator.inFront = true
    idle()
    assertFalse(s.holds(key))
    assertNull(Robo.notices()[CallNotifier.id(key)])
    // Away again: rung again, and held again.
    shell.coordinator.inFront = false
    idle()
    assertNotNull(Robo.notices()[CallNotifier.id(key)])
    assertEquals(key, RingService.wanted)
  }

  @Test fun twoRingsAtOnceKeepBothNoticesAndTheServiceMovesToTheOneLeft() {
    shell
    val eve = CallCoordinator.ringKey("ann@x", "eve@x")
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x"}""")
    val c = ringService(started().single { it.component?.className == RingService::class.java.name })
    val s = c.get()
    assertTrue(s.holds(key))
    // A second call rings: the service takes its notice, the first is posted again beside it.
    event("Incoming", """{"acc":"ann@x","sid":"s2","from":"eve@x"}""")
    c.withIntent(started().single { it.component?.className == RingService::class.java.name }).startCommand(0, 2)
    assertTrue(s.holds(eve))
    assertEquals(CallNotifier.id(eve), shadowOf(s).lastForegroundNotificationId)
    assertNotNull(Robo.notices()[CallNotifier.id(key)])
    assertNotNull(Robo.notices()[CallNotifier.id(eve)])
    // The second is declined: the service holds the first again, it does not stop.
    shell.coordinator.decline(eve)
    idle()
    assertTrue(s.holds(key))
    assertEquals(CallNotifier.id(key), shadowOf(s).lastForegroundNotificationId)
    assertFalse(stopped(s))
    assertNotNull(Robo.notices()[CallNotifier.id(key)])
    assertNull(Robo.notices()[CallNotifier.id(eve)])
    // The first ends too: now the service lets go and stops.
    event("Ended", """{"acc":"ann@x","sid":"s1","outcome":"missed"}""")
    assertFalse(s.holds(key))
    assertTrue(stopped(s))
  }

  @Test fun whereTheSystemWillNotStartTheServiceThePlainNoticeRingsAlone() {
    val refusing = object : ContextWrapper(app) {
      override fun startForegroundService(service: Intent?) = throw IllegalStateException("ForegroundServiceStartNotAllowedException")
    }
    assertFalse(RingService.hold(refusing, CallCoordinator.Ringing(key, "ann@x", "bob@x", false, "s1")))
    // A service the system started refusing phoneCall keeps nothing.
    val intent = RingService.intent(app, CallCoordinator.Ringing(key, "ann@x", "bob@x", false, "s1"))
    val c = Robolectric.buildService(RingService::class.java, intent).create()
    shadowOf(c.get()).setThrowInStartForeground(SecurityException("no MANAGE_OWN_CALLS"))
    c.startCommand(0, 1)
    assertFalse(c.get().holds(key))
    // And one restarted with no intent stops.
    val bare = Robolectric.buildService(RingService::class.java, null).create().startCommand(0, 2).get()
    assertTrue(stopped(bare))
  }

  @Test fun aRingWhoseServiceWasRefusedIsHeldAgainOnceTheCallIsInTelecom() {
    val refusing = object : ContextWrapper(app) {
      override fun startForegroundService(service: Intent?) = throw IllegalStateException("ForegroundServiceStartNotAllowedException")
    }
    val ring = CallCoordinator.Ringing(key, "ann@x", "bob@x", false, "")
    assertFalse(RingService.hold(refusing, ring))
    started()
    // Another call's Telecom session: nothing.
    RingService.retry(app, CallCoordinator.ringKey("ann@x", "eve@x"))
    assertTrue(started().none { it.component?.className == RingService::class.java.name })
    // This one's: the service is asked for again, with the ring.
    RingService.retry(app, key)
    val again = started().single { it.component?.className == RingService::class.java.name }
    assertEquals(ring, RingService.ringingFrom(again))
    // Once.
    RingService.retry(app, key)
    assertTrue(started().none { it.component?.className == RingService::class.java.name })
  }

  @Test fun aRingOverBeforeTelecomHadItIsNotHeldAgain() {
    val refusing = object : ContextWrapper(app) {
      override fun startForegroundService(service: Intent?) = throw IllegalStateException("ForegroundServiceStartNotAllowedException")
    }
    assertFalse(RingService.hold(refusing, CallCoordinator.Ringing(key, "ann@x", "bob@x", false, "")))
    RingService.release(key)
    started()
    RingService.retry(app, key)
    assertTrue(started().none { it.component?.className == RingService::class.java.name })
  }

  @Test fun theShellRetriesTheRingWhenTelecomSaysTheCallIsReady() {
    shell
    RingService.refused = CallCoordinator.Ringing(key, "ann@x", "bob@x", false, "")
    RingService.wanting[key] = RingService.refused!!
    started()
    // SystemCalls' ready, as Telecom's addCall block tells it.
    shell.system.onReady(key)
    assertTrue(started().any { it.component?.className == RingService::class.java.name })
  }

  private val png = android.graphics.Bitmap.createBitmap(8, 8, android.graphics.Bitmap.Config.ARGB_8888).let { b ->
    java.io.ByteArrayOutputStream().also { b.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
  }

  /** Turn the main looper until `done`, or 5 s. */
  private fun until(done: () -> Boolean) {
    val end = System.currentTimeMillis() + 5000
    while (!done() && System.currentTimeMillis() < end) {
      idle()
      Thread.sleep(5)
    }
  }

  @Test fun theCallersPictureReplacesTheirInitialInTheHeldNotice() {
    // The picture comes only once the service holds the ring.
    val gate = java.util.concurrent.CountDownLatch(1)
    IncomingCallActivity.loadAvatar = { _, _ -> gate.await(5, java.util.concurrent.TimeUnit.SECONDS); png }
    shell
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x"}""")
    val s = ringService(started().single { it.component?.className == RingService::class.java.name }).get()
    val first = shadowOf(s).lastForegroundNotification
    gate.countDown()
    until { shadowOf(s).lastForegroundNotification !== first }
    // The service's notice re-posted with the picture.
    assertTrue(shadowOf(s).lastForegroundNotification !== first)
    assertEquals(CallNotifier.id(key), shadowOf(s).lastForegroundNotificationId)
    assertNotNull(CallNotifier.faceFor(key))
    // Over: the picture is forgotten with the ring.
    event("Ended", """{"acc":"ann@x","sid":"s1","outcome":"missed"}""")
    assertNull(CallNotifier.faceFor(key))
  }

  @Test fun aPictureThatCameBeforeTheServiceIsTheServicesFromItsFirstNotice() {
    IncomingCallActivity.loadAvatar = { _, _ -> png }
    shell
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x"}""")
    val intent = started().single { it.component?.className == RingService::class.java.name }
    until { CallNotifier.faceFor(key) != null }
    val face = CallNotifier.faceFor(key)!!
    val s = ringService(intent).get()
    val who = shadowOf(s).lastForegroundNotification.extras.getParcelable(Notification.EXTRA_CALL_PERSON, android.app.Person::class.java)!!
    // The plain notice carried it already, and the service's starts with it.
    assertEquals(face.width, (who.icon!!.loadDrawable(app) as android.graphics.drawable.BitmapDrawable).bitmap.width)
  }

  @Test fun aPictureThatComesLateDoesNotTurnAVideoRingBackIntoAVoiceOne() {
    // The push's ring (a voice call as far as it knows) asks for the picture;
    // the propose then says video, and that ring's own load finds nothing.
    val gate = java.util.concurrent.CountDownLatch(1)
    val loads = java.util.concurrent.atomic.AtomicInteger()
    IncomingCallActivity.loadAvatar = { _, _ ->
      if (loads.incrementAndGet() == 1) { gate.await(5, java.util.concurrent.TimeUnit.SECONDS); png } else null
    }
    shell.coordinator.pushRinging("ann@x", "bob@x", "s1")
    idle()
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x","video":true}""")
    assertTrue(Robo.notices()[CallNotifier.id(key)]!!.extras.getBoolean("android.callIsVideo"))
    gate.countDown()
    until { CallNotifier.faceFor(key) != null }
    idle()
    val n = Robo.notices()[CallNotifier.id(key)]!!
    assertTrue(n.extras.getBoolean("android.callIsVideo"))
    assertEquals("s1", RingService.wanting[key]?.sid)
  }

  @Test fun theFacesAreDiscs() {
    val d = CallFaces.initialDisc("bob", 64)
    assertEquals(64, d.width)
    val src = android.graphics.Bitmap.createBitmap(30, 10, android.graphics.Bitmap.Config.ARGB_8888)
    assertEquals(48, CallFaces.circle(src, 48).height)
  }

  // -- the full-screen permission, offered once ------------------------------------

  private fun themed(): AppCompatActivity {
    val c = Robolectric.buildActivity(AppCompatActivity::class.java)
    c.get().setTheme(R.style.Theme_anotherim_tauri)
    return c.setup().get()
  }

  @Test fun aCallThatRangWithoutTheLockScreenIsOfferedTheSettingOnce() {
    CallNotifier.fullScreenOverride = false
    shell
    assertNull(FullScreenOffer.maybeShow(themed(), busy = false))
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x"}""")
    assertTrue(FullScreenOffer.isDue(app))
    // Not while a call is going.
    val a = themed()
    assertNull(FullScreenOffer.maybeShow(a, busy = true))
    assertTrue(FullScreenOffer.isDue(app))
    val d = FullScreenOffer.maybeShow(a, busy = false) as androidx.appcompat.app.AlertDialog
    assertTrue(d.isShowing)
    assertTrue(ShadowDialog.getLatestDialog() === d)
    d.getButton(android.content.DialogInterface.BUTTON_POSITIVE).performClick()
    idle()
    assertEquals(android.provider.Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, shadowOf(a).nextStartedActivity.action)
    // Once: another call without it offers nothing more.
    event("Ended", """{"acc":"ann@x","sid":"s1","outcome":"missed"}""")
    event("Incoming", """{"acc":"ann@x","sid":"s2","from":"bob@x"}""")
    assertFalse(FullScreenOffer.isDue(app))
    assertNull(FullScreenOffer.maybeShow(themed(), busy = false))
  }

  @Test fun aPermissionGrantedMeanwhileEndsTheOffer() {
    CallNotifier.fullScreenOverride = false
    FullScreenOffer.due(app)
    assertTrue(FullScreenOffer.isDue(app))
    CallNotifier.fullScreenOverride = true
    assertNull(FullScreenOffer.maybeShow(themed(), busy = false))
    assertFalse(FullScreenOffer.isDue(app))
  }

  @Config(sdk = [33])
  @Test fun beforeAndroid14ThereIsNothingToOffer() {
    FullScreenOffer.due(app)
    assertFalse(FullScreenOffer.isDue(app))
    assertNull(FullScreenOffer.maybeShow(themed(), busy = false))
    // And NotificationCompat's CallStyle draws the ring there too.
    shell
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x"}""")
    val n = Robo.notices()[CallNotifier.id(key)]!!
    assertEquals(NotificationCompat.CATEGORY_CALL, n.category)
  }

  // -- the lock-screen call screen, the page's layout --------------------------------

  private fun views(v: android.view.View): List<android.view.View> =
    if (v is android.view.ViewGroup) listOf(v) + (0 until v.childCount).flatMap { views(v.getChildAt(it)) } else listOf(v)

  @Test fun theLockScreenCallScreenIsThePagesNameStatusFaceAndRoundDeclineThenAnswer() {
    shell
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x","video":true}""")
    val c = Robolectric.buildActivity(IncomingCallActivity::class.java, Intent(app, IncomingCallActivity::class.java).putExtra(CallNotifier.EXTRA_KEY, key)).setup()
    val root = c.get().window.decorView
    val all = views(root)
    val name = all.single { it.tag == IncomingCallActivity.TAG_NAME } as TextView
    val status = all.single { it.tag == IncomingCallActivity.TAG_STATUS } as TextView
    assertEquals("bob@x", name.text.toString())
    assertEquals(app.getString(R.string.call_incoming_video), status.text.toString())
    // Decline on the left, Answer on the right, as the page's row and Android's own call screen.
    val buttons = all.filter { it.tag == IncomingCallActivity.ACTION_DECLINE || it.tag == IncomingCallActivity.ACTION_ANSWER }
    assertEquals(listOf(IncomingCallActivity.ACTION_DECLINE, IncomingCallActivity.ACTION_ANSWER), buttons.map { it.tag })
    // Each a round disc with its word under it.
    for (b in buttons) {
      val g = b as android.view.ViewGroup
      val disc = g.getChildAt(0)
      assertTrue((disc.background as GradientDrawable).shape == GradientDrawable.OVAL)
      assertTrue(g.getChildAt(1) is TextView)
    }
    assertEquals(app.getString(R.string.call_decline), buttons[0].contentDescription)
    assertEquals(app.getString(R.string.call_answer), buttons[1].contentDescription)
    // The ground is a wash, not the old flat navy.
    val content = c.get().findViewById<android.view.ViewGroup>(android.R.id.content).getChildAt(0) as FrameLayout
    assertTrue(content.background is GradientDrawable)
    assertFalse(content.background is ColorDrawable)
    c.destroy()
  }

  @Config(qualifiers = "night")
  @Test fun atNightTheScreenTakesThePagesNightInk() {
    shell
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x"}""")
    val c = Robolectric.buildActivity(IncomingCallActivity::class.java, Intent(app, IncomingCallActivity::class.java).putExtra(CallNotifier.EXTRA_KEY, key)).setup()
    assertEquals(Configuration.UI_MODE_NIGHT_YES, c.get().resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK)
    val name = views(c.get().window.decorView).single { it.tag == IncomingCallActivity.TAG_NAME } as TextView
    assertEquals(0xFFE9E9E9.toInt(), name.currentTextColor)
    c.destroy()
  }

  @Test fun blendMixesTowardTheSecondColour() {
    assertEquals(0xFF000000.toInt(), IncomingCallActivity.blend(0xFFFFFFFF.toInt(), 0xFF000000.toInt(), 1f))
    assertEquals(0xFFFFFFFF.toInt(), IncomingCallActivity.blend(0xFFFFFFFF.toInt(), 0xFF000000.toInt(), 0f))
  }
}
