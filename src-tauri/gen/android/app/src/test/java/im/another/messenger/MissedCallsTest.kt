package im.another.messenger

import android.app.Notification
import android.os.Looper
import androidx.core.app.NotificationManagerCompat
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf

/*
 * libtacky's `notify <MissedCall>` while the messages are locked, and the
 * phone's own missed rings: one notice a caller, a call told once
 * (MissedCalls).
 */
@RunWith(RobolectricTestRunner::class)
class MissedCallsTest {
  private val app get() = Robo.app
  private val now get() = System.currentTimeMillis()

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
    CallsShell.get(app)
  }

  private fun event(name: String, args: String) {
    NativeCalls.onCallEvent(name, args)
    shadowOf(Looper.getMainLooper()).idle()
  }

  private fun missed(sid: String, at: Long = now, jid: String = "bob@x", nick: String = "") = event(
    NativeCalls.MISSED,
    JSONObject().put("acc", "ann@x").put("jid", jid).put("nick", nick).put("sid", sid).put("reason", "retracted").put("video", false).put("timestamp", at * 1000).toString(),
  )

  private fun shown(jid: String = "bob@x"): Notification? =
    shadowOf(app.getSystemService(android.app.NotificationManager::class.java)).getNotification(NoticeIds.missedTag("ann@x", jid), NoticeIds.MISSED_ID)

  private fun title(n: Notification?) = n?.extras?.getCharSequence(Notification.EXTRA_TITLE)?.toString()
  private fun text(n: Notification?) = n?.extras?.getCharSequence(Notification.EXTRA_TEXT)?.toString()
  /** NotificationCompat's setSilent puts a notice of no group into this one. */
  private fun silent(n: Notification?) = n?.group == "silent"

  /** A new process: what is on disk alone is left. */
  private fun newProcess() {
    (Robo.getStatic(MissedCalls::class.java, "names") as MutableMap<*, *>).clear()
    (Robo.getStatic(MissedCalls::class.java, "postedAt") as MutableMap<*, *>).clear()
  }

  @Test fun oneNoticeACallerWithTheCountAndTheLastTime() {
    val t = now
    missed("s1", t - 3 * 3_600_000)
    assertEquals("Missed call", text(shown()))
    assertTrue("hours old", silent(shown()))
    missed("s2", t - 1_000)
    assertEquals("nobody the person named: the address", "bob@x", title(shown()))
    assertEquals("2 missed calls", text(shown()))
    assertTrue("a call of now sounds", !silent(shown()))
    // The archive's order is not promised: an older one leaves the time.
    missed("s3", t - 7_200_000)
    assertEquals("3 missed calls", text(shown()))
    assertEquals(t - 1_000, shown()!!.`when`)
    missed("s4", t, jid = "eve@x")
    assertEquals("Missed call", text(shown("eve@x")))
  }

  @Test fun aCallIsToldOnceOverAKillAndASwipe() {
    missed("s1")
    NotificationManagerCompat.from(app).cancelAll()
    newProcess()
    missed("s1")
    assertNull(shown())
    // The next one counts from one: the notice was put away.
    missed("s2")
    assertEquals("Missed call", text(shown()))
  }

  @Test fun aRingOfThisPhoneAndTheEventAreOneCall() {
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x"}""")
    missed("s1")
    event("Ended", """{"acc":"ann@x","sid":"s1","outcome":"missed"}""")
    assertEquals("Missed call", text(shown()))
    // A push's ring that named no call, given up; the run's word of it after.
    MissedCalls.rang(app, "ann@x", "eve@x", "")
    missed("s2", now - 20_000, jid = "eve@x")
    assertEquals("Missed call", text(shown("eve@x")))
    missed("s3", now, jid = "eve@x")
    assertEquals("2 missed calls", text(shown("eve@x")))
  }

  @Test fun aCallDeclinedOnItsPushsRingIsNotMissed() {
    val c = CallsShell.get(app).coordinator
    c.pushRinging("ann@x", "bob@x", "s1")
    c.decline(CallCoordinator.ringKey("ann@x", "bob@x"))
    missed("s1")
    assertNull(shown())
  }

  @Test fun theChatsMuteIsApplied() {
    PushMutes.save(app, "ann@x", """[{"jid":"bob@x","until":"never","mentions":false},{"jid":"eve@x","until":"never","mentions":false,"quiet":true}]""")
    Thread.sleep(5)
    missed("s1")
    assertTrue("a mute takes the sound, not the call", silent(shown()))
    missed("s2", jid = "eve@x")
    assertNotNull(shown("eve@x"))
    assertTrue(silent(shown("eve@x")))
  }

  @Test fun theNameIsTheOneTheChatsNoticeHas() {
    // As libtacky's `<Sealed>` names a gateway's contact, whose address is a number.
    event(NativeCalls.SEALED, """{"acc":"ann@x","chat":"5550001234@tg.x","kind":"chat","name":"Boris","server_id":"A1","timestamp":${now * 1000}}""")
    missed("s1", jid = "5550001234@tg.x")
    assertEquals("Boris (5550001234@tg.x)", title(shown("5550001234@tg.x")))
    // Read since, its notice gone: still by name.
    ShellNotifications.withdraw(app, "ann@x\u001f5550001234@tg.x")
    missed("s2", jid = "5550001234@tg.x")
    assertEquals("Boris (5550001234@tg.x)", title(shown("5550001234@tg.x")))
  }

  @Test fun oneOfTheOpenMessagesIsTheRingsOwn() {
    missed("s1", nick = "Bob")
    assertNull(shown())
  }

  @Test fun aBurstOfCallsEndsInOneNoticeWithThemAll() {
    // The system drops updates past five a second (NotificationManagerService): the last counts must not be among them.
    for (i in 1..9) missed("b$i", now - 3_600_000L * (10 - i))
    missed("b10", now)
    missed("e1", now - 7_200_000, jid = "eve@x")
    shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofSeconds(2))
    assertEquals("10 missed calls", text(shown()))
    assertTrue("the last was of now", !silent(shown()))
    assertEquals("Missed call", text(shown("eve@x")))
  }

  @Test fun aRingWithNoSidTakesOneNamedCallNotTwo() {
    MissedCalls.rang(app, "ann@x", "bob@x", "")
    missed("s1", now - 10_000)
    assertEquals("Missed call", text(shown()))
    missed("s2", now + 10)
    assertEquals("2 missed calls", text(shown()))
  }

  @Test fun anAccountGoneLeavesNothing() {
    missed("s1")
    MissedCalls.forget(app, "Ann@x")
    assertTrue(app.getSharedPreferences("missed_calls", 0).all.keys.none { it.startsWith("n") })
    assertEquals("[]", app.getSharedPreferences("missed_calls", 0).getString("told", ""))
  }
}
