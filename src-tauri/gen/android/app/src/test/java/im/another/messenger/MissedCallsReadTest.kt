package im.another.messenger
import android.app.Notification
import android.os.Looper
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf

/** The second reader's cases (2026-12-25): a call that ends in silence. */
@RunWith(RobolectricTestRunner::class)
class MissedCallsReadTest {
  private val app get() = Robo.app
  private val now get() = System.currentTimeMillis()
  @Before fun setUp() { Robo.reset(); Robo.grantNotifications(); CallsShell.get(app) }
  private fun event(name: String, args: String) { NativeCalls.onCallEvent(name, args); shadowOf(Looper.getMainLooper()).idle() }
  private fun missed(sid: String, at: Long = now) = event(NativeCalls.MISSED, JSONObject().put("acc", "ann@x").put("jid", "bob@x").put("nick", "").put("sid", sid).put("reason", "retracted").put("timestamp", at * 1000).toString())
  private fun shown(): Notification? = shadowOf(app.getSystemService(android.app.NotificationManager::class.java)).getNotification(NoticeIds.missedTag("ann@x", "bob@x"), NoticeIds.MISSED_ID)
  private fun text() = shown()?.extras?.getCharSequence(Notification.EXTRA_TEXT)?.toString()
  private fun mute() { PushMutes.save(app, "ann@x", """[{"jid":"bob@x","until":"never","mentions":false}]"""); Thread.sleep(5) }

  @Test fun aMutedChatsCallThatRangHereIsTold() {
    mute()
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x"}""")
    event("Ended", """{"acc":"ann@x","sid":"s1","outcome":"missed"}""")
    assertNotNull(shown())
  }
  @Test fun andWithLibtackysWordFirst() {
    mute()
    event("Incoming", """{"acc":"ann@x","sid":"s1","from":"bob@x"}""")
    missed("s1")
    event("Ended", """{"acc":"ann@x","sid":"s1","outcome":"missed"}""")
    assertNotNull(shown())
  }
  @Test fun aSecondCallAMinuteLaterByAPushWithNoSid() {
    missed("s1", now - 60_000)
    MissedCalls.rang(app, "ann@x", "bob@x", "")
    assertEquals("2 missed calls", text())
  }
  @Test fun twoRingsWithNoSidAreTwo() {
    MissedCalls.rang(app, "ann@x", "bob@x", "", now - 70_000)
    MissedCalls.rang(app, "ann@x", "bob@x", "")
    assertEquals("2 missed calls", text())
  }
  @Test fun oneKilledBeforeItsNoticeWasUpIsToldByTheNextWord() {
    // what note() left on disk; the process went before notify()
    val m = MissedCalls.Missed("ann@x", "bob@x", "s1", now)
    val f = MissedCalls::class.java.getDeclaredMethod("note", android.content.Context::class.java, MissedCalls.Missed::class.java); f.isAccessible = true
    f.invoke(MissedCalls, app, m)
    missed("s1")
    assertNotNull(shown())
  }
}
