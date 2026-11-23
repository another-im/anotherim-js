package im.another.messenger

import org.junit.Assert.assertEquals
import org.junit.Test

/** The presence check's rule (PresenceCheck.confirm); the system's prompt itself is the phone's. */
class PresenceCheckTest {
  private class Says(val answer: String) : PresenceCheck.Asker {
    var asked = 0
    var title = ""
    var subtitle = ""

    override fun ask(title: String, subtitle: String): String {
      asked++
      this.title = title
      this.subtitle = subtitle
      return answer
    }
  }

  @Test
  fun `a phone with a secure lock asks, with the page's words, and passes the answer on`() {
    val yes = Says("")
    assertEquals("", PresenceCheck.confirm(true, yes, "Send history?", "To your laptop"))
    assertEquals(1, yes.asked)
    assertEquals("Send history?", yes.title)
    assertEquals("To your laptop", yes.subtitle)

    assertEquals(PresenceUnlock.CANCELLED, PresenceCheck.confirm(true, Says(PresenceUnlock.CANCELLED), "t", ""))
    assertEquals("error:no hardware", PresenceCheck.confirm(true, Says("error:no hardware"), "t", ""))
  }

  @Test
  fun `a phone with no secure lock has nothing to ask`() {
    val never = Says("")
    assertEquals(PresenceCheck.NO_LOCK, PresenceCheck.confirm(false, never, "t", ""))
    assertEquals(0, never.asked)
  }
}
