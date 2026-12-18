package im.another.messenger

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/*
 * BootWatch: what the shell does with the page's word on its start, looked
 * at each time the window comes to the front -- the black window of
 * 2026-12-17 (a page that never came up behind a tapped notice) is
 * reloaded, a window with no page at all is built again, a page that is
 * starting is left to its own watch, and none of it loops.
 */
class BootWatchTest {
  private var now = 1_000_000L
  private val watch = BootWatch { now }

  @Test fun aReadyPageIsLeftAlone() {
    assertEquals(BootWatch.Action.NONE, watch.verdict(hasPage = true, answer = "ready"))
  }

  @Test fun aPageThatShowsItsOwnStallIsLeftToItsRetry() {
    assertEquals(BootWatch.Action.NONE, watch.verdict(hasPage = true, answer = "stalled:backend"))
  }

  /** The verdict once the page has been out of reach for the whole grace: looked at again until then. */
  private fun afterGrace(hasPage: Boolean, answer: String?): BootWatch.Action {
    assertEquals(BootWatch.Action.ASK_AGAIN, watch.verdict(hasPage, answer))
    now += BootWatch.GRACE_MS - 1
    assertEquals(BootWatch.Action.ASK_AGAIN, watch.verdict(hasPage, answer))
    now += 1
    return watch.verdict(hasPage, answer)
  }

  @Test fun aPageThatNeverAnsweredIsReloaded() {
    assertEquals(BootWatch.Action.RELOAD, afterGrace(hasPage = true, answer = null))
  }

  @Test fun aWebViewWithoutThePageIsReloaded() {
    // A blank WebView, an error page, a page whose script never ran: no answer of ours.
    assertEquals(BootWatch.Action.RELOAD, afterGrace(hasPage = true, answer = ""))
  }

  @Test fun aWindowWithNoWebViewIsRecreated() {
    assertEquals(BootWatch.Action.RECREATE, afterGrace(hasPage = false, answer = null))
  }

  @Test fun aPageThatAnswersWithinTheGraceIsNotTouched() {
    // A cold start: the WebView late, then its page starting.
    assertEquals(BootWatch.Action.ASK_AGAIN, watch.verdict(false, null))
    now += BootWatch.GRACE_MS - 1
    assertEquals(BootWatch.Action.ASK_AGAIN, watch.verdict(true, "boot:script"))
    now += BootWatch.GRACE_MS
    assertEquals(BootWatch.Action.ASK_AGAIN, watch.verdict(true, ""))
    now += 1
    assertEquals("out of reach counted afresh", BootWatch.Action.ASK_AGAIN, watch.verdict(true, ""))
    assertEquals(BootWatch.Action.NONE, watch.verdict(true, "ready"))
  }

  @Test fun aStartingPageIsAskedAgainUntilItHasTakenTooLong() {
    assertEquals(BootWatch.Action.ASK_AGAIN, watch.verdict(true, "boot:backend"))
    now += BootWatch.BOOT_MAX_MS - 1
    assertEquals(BootWatch.Action.ASK_AGAIN, watch.verdict(true, "boot:backend"))
    now += 1
    assertEquals(BootWatch.Action.RELOAD, watch.verdict(true, "boot:backend"))
    // A new wait from the reload on.
    assertEquals(BootWatch.Action.ASK_AGAIN, watch.verdict(true, "boot:script"))
  }

  @Test fun aResumeStartsTheWaitAgain() {
    assertEquals(BootWatch.Action.ASK_AGAIN, watch.verdict(true, "boot:backend"))
    now += BootWatch.BOOT_MAX_MS - 1
    watch.resumed()
    now += 1
    assertEquals(BootWatch.Action.ASK_AGAIN, watch.verdict(true, "boot:backend"))
  }

  @Test fun restartsAreBoundedThenTheShellGivesUpAndRetryCountsAfresh() {
    repeat(BootWatch.Policy.MAX) {
      assertEquals("try ${it + 1}", BootWatch.Action.RELOAD, afterGrace(true, null))
    }
    assertEquals(BootWatch.Action.GIVE_UP, afterGrace(true, null))
    assertEquals(BootWatch.Action.GIVE_UP, afterGrace(false, null))
    // Out of the window: allowed again.
    now += BootWatch.Policy.WINDOW_MS
    assertEquals(BootWatch.Action.RECREATE, afterGrace(false, null))
    repeat(BootWatch.Policy.MAX - 1) { afterGrace(true, null) }
    assertEquals(BootWatch.Action.GIVE_UP, afterGrace(true, null))
    watch.policy.forget()
    assertEquals(BootWatch.Action.RELOAD, afterGrace(true, null))
  }

  @Test fun theReplyIsReadAsJson() {
    assertEquals("ready", BootWatch.parse("\"ready\""))
    assertEquals("boot:shell", BootWatch.parse("\"boot:shell\""))
    assertEquals("", BootWatch.parse("null"))
    assertEquals("", BootWatch.parse("0"))
    assertEquals("", BootWatch.parse(null))
    assertEquals("", BootWatch.parse("{not json"))
  }

  @Test fun theCoverGoesOnceThePageHasDrawnSomething() {
    assertFalse(BootWatch.drawn("script"))
    assertFalse(BootWatch.drawn("language"))
    assertFalse(BootWatch.drawn("transport"))
    // index.html's spinner, painted: the cover beside it was a second one (forge #263).
    assertTrue(BootWatch.drawn("splash"))
    assertTrue(BootWatch.drawn("shell"))
    assertTrue(BootWatch.drawn("ready"))
    assertTrue(BootWatch.drawn("stalled"))
  }

  @Test fun theShellsLineIsALogWriteOfItsOwn() {
    val args = org.json.JSONObject(ShellLog.args("warning", "a \"b\""))
    assertEquals("warning", args.getString("level"))
    assertEquals("a \"b\"", args.getString("text"))
    assertEquals("shell.android", args.getString("obj"))
  }
}
