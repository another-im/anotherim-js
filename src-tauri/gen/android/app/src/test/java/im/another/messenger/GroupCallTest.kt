package im.another.messenger

import android.Manifest
import android.app.Notification
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Looper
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

/*
 * A group call or a voice channel in the background: libtacky's `groupcall
 * <State>` through NativeCalls into the coordinator, the service that keeps
 * the microphone (GroupCallService) and its notice with Leave.
 */
@RunWith(RobolectricTestRunner::class)
class GroupCallTest {
  private val app get() = Robo.app
  private val shell get() = CallsShell.get(app)
  private val c get() = shell.coordinator
  private val MIC = ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
  private val CAMERA = ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
    shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO, Manifest.permission.CAMERA)
    shell
  }

  private fun event(name: String, json: String) {
    NativeCalls.onCallEvent(name, json)
    shadowOf(Looper.getMainLooper()).idle()
  }

  private fun state(phase: String, more: String = "", jid: String = "team@rooms.x", since: Long = 5_000) =
    event(NativeCalls.GROUP, """{"acc":"ann@x","jid":"$jid","chat":"$jid","phase":"$phase","since":${if (phase == "live" || since != 5_000L) since * 1000 else 0},"participants":[]$more}""")

  private fun started(): Intent? = shadowOf(app).nextStartedService
  private fun up(intent: Intent) = Robolectric.buildService(GroupCallService::class.java, intent).create().startCommand(0, 1).get()
  private fun notice(): Notification? = Robo.notices()[CallNotifier.GROUP_ID]
  private fun words(n: Notification) = "${n.extras.getCharSequence(Notification.EXTRA_TITLE)}|${n.extras.getCharSequence(Notification.EXTRA_TEXT)}"

  private fun requests(n: Int): List<String> {
    val until = System.currentTimeMillis() + 5000
    fun asked() = NativeFake.requests.toList().filter { it.startsWith("groupcall") || it.startsWith("calls") }
    while (asked().size < n && System.currentTimeMillis() < until) Thread.sleep(5)
    return asked()
  }

  @Test fun fromTheJoinToTheLeaveAServiceHoldsTheMicrophone() {
    state("joining")
    val start = started()!!
    assertEquals(GroupCallService::class.java.name, start.component!!.className)
    val service = up(start)
    assertEquals(MIC, service.foregroundServiceType)
    assertEquals(CallNotifier.GROUP_ID, shadowOf(service).lastForegroundNotificationId)
    val n = shadowOf(service).lastForegroundNotification!!
    assertEquals("team@rooms.x|${app.getString(R.string.call_connecting)}", words(n))
    assertEquals(listOf(app.getString(R.string.call_leave)), n.actions.map { it.title.toString() })
    // Live, and named by the page: the notice alone, no second start, which the background would refuse.
    state("live")
    c.groupNamed("ann@x", "team@rooms.x", "Team")
    assertNull(started())
    assertEquals("Team|${app.getString(R.string.call_ongoing)}", words(notice()!!))
    assertEquals(5000L, notice()!!.`when`)
    assertTrue(notice()!!.extras.getBoolean(Notification.EXTRA_SHOW_CHRONOMETER))
    state("ended")
    assertEquals(GroupCallService::class.java.name, shadowOf(app).nextStoppedService.component!!.className)
    assertNull(notice())
    assertFalse(GroupCallService.wanted)
  }

  @Test fun aCallUpAgainGoesOnWithItsClock() {
    state("live")
    up(started()!!)
    // Its media down, its server joined anew: libtacky's `since` is the new session's.
    state("joining", since = 90_000)
    assertEquals("team@rooms.x|${app.getString(R.string.call_connecting)}", words(notice()!!))
    state("live", since = 90_000)
    assertEquals(5000L, notice()!!.`when`)
    // Another call in the room has its own.
    state("ended")
    state("live", since = 120_000)
    up(started()!!)
    assertEquals(120_000L, notice()!!.`when`)
  }

  @Test fun leaveGoesToTheBackendAndTheNoticeWithItsWord() {
    state("live")
    val service = up(started()!!)
    val n = shadowOf(service).lastForegroundNotification!!
    val leave = shadowOf(n.actions.single().actionIntent).savedIntent
    CallActionReceiver().onReceive(app, leave)
    assertEquals(listOf("""groupcall leave {"acc":"ann@x","jid":"team@rooms.x"}"""), requests(1))
    assertTrue(GroupCallService.wanted)
    state("ended")
    assertFalse(GroupCallService.wanted)
    // A tap opens the app on it, by the shell's own intent.
    val open = shadowOf(n.contentIntent).savedIntent
    assertEquals(CallNotifier.ACTION_OPEN_GROUP, open.action)
    assertTrue(ShellIntents.trusted(app, open))
  }

  @Test fun aCallInARoomWeAreNotInHoldsNothing() {
    state("idle", ""","count":3""")
    state("ended")
    event(NativeCalls.GROUP, "not json")
    assertNull(started())
    assertFalse(GroupCallService.wanted)
  }

  @Test fun aOneToOneCallBesideItTakesNothingAway() {
    state("live")
    up(started()!!)
    event("Outgoing", """{"acc":"ann@x","sid":"s1","to":"bob@x"}""")
    val call = started()!!
    assertEquals(CallService::class.java.name, call.component!!.className)
    Robolectric.buildService(CallService::class.java, call).create().startCommand(0, 1)
    event("Ended", """{"acc":"ann@x","sid":"s1","outcome":"hangup"}""")
    assertEquals(CallService::class.java.name, shadowOf(app).nextStoppedService.component!!.className)
    assertNull(shadowOf(app).nextStoppedService)
    assertTrue(GroupCallService.running && GroupCallService.wanted)
    assertFalse(CallService.wanted)
  }

  @Test fun aCallAnsweredOnTheNoticeLeavesTheGroupCallAsThePageWould() {
    state("live")
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x"}""")
    c.answer(CallCoordinator.ringKey("ann@x", "bob@x"))
    assertEquals(setOf("""groupcall leave {"acc":"ann@x","jid":"team@rooms.x"}""", """calls accept {"acc":"ann@x","sid":"s1"}"""), requests(2).toSet())
  }

  @Test fun theCameraTurnedOnWidensTheServiceAndOffKeepsIt() {
    state("live")
    val service = up(started()!!)
    assertEquals(MIC, service.foregroundServiceType)
    state("live", ""","video":true,"camera":true""")
    val wider = started()!!
    service.onStartCommand(wider, 0, 2)
    assertEquals(MIC or CAMERA, service.foregroundServiceType)
    // Off as the app goes out of sight: nothing is started from there.
    state("live", ""","video":false,"camera":false""")
    assertNull(started())
    assertEquals(MIC or CAMERA, service.foregroundServiceType)
  }

  @Test fun aStartRefusedInTheBackgroundIsMadeUpForInFront() {
    state("live")
    val controller = Robolectric.buildService(GroupCallService::class.java, started()!!).create()
    shadowOf(controller.get()).setThrowInStartForeground(IllegalStateException("not now"))
    controller.startCommand(0, 1)
    assertNotNull(notice())
    c.inFront = true
    val again = started()!!
    assertEquals(GroupCallService.ACTION_SHOW, again.action)
    shadowOf(controller.get()).setThrowInStartForeground(null)
    controller.get().onStartCommand(again, 0, 2)
    assertEquals(MIC, controller.get().foregroundServiceType)
    c.inFront = false
    c.inFront = true
    assertNull(started())
  }

  @Test fun leftBeforeItsServiceCameUpTheServiceStopsItself() {
    state("joining")
    val start = started()!!
    state("ended")
    assertNull(shadowOf(app).nextStoppedService)
    val service = up(start)
    assertEquals(CallNotifier.GROUP_ID, shadowOf(service).lastForegroundNotificationId)
    assertTrue(shadowOf(service).isStoppedBySelf)
    assertFalse(GroupCallService.running)
  }

  @Test fun theLastOfTwoShowsAndTheOtherComesBackWithItsEnd() {
    state("live")
    up(started()!!)
    state("live", jid = "voice@rooms.x")
    assertEquals("voice@rooms.x", words(notice()!!).substringBefore('|'))
    state("ended", jid = "voice@rooms.x")
    assertEquals("team@rooms.x", words(notice()!!).substringBefore('|'))
    assertTrue(GroupCallService.wanted)
  }

  @Test fun theBackendGoneOrAServiceWithNoCallEndsIt() {
    state("live")
    up(started()!!)
    c.backendGone()
    assertFalse(GroupCallService.wanted)
    val s = Robolectric.buildService(GroupCallService::class.java, null).create()
    s.get().onStartCommand(null, 0, 1)
    assertTrue(shadowOf(s.get()).isStoppedBySelf)
  }

  @Test fun swipedFromRecentsTheProcessAndTheCallGoOn() {
    GroupCallService.wanted = true
    val s = Shell()
    s.activity.finish()
    s.controller.pause().stop().destroy()
    assertTrue(s.activity.isChangingConfigurations)
  }
}
