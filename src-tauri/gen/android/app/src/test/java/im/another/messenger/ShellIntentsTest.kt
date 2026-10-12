package im.another.messenger

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/*
 * The token the shell's own intents to MainActivity carry (ShellIntents):
 * made once per install and kept, different for another install, and an
 * intent from anyone else -- no token, a wrong one -- is not taken.
 */
class ShellIntentsTest {
  @Test fun theTokenIsMadeOnceAndKept() {
    val ctx = FakeContext()
    val t = ShellIntents.token(ctx)
    assertEquals(64, t.length)
    assertTrue(t.all { it in '0'..'9' || it in 'a'..'f' })
    assertEquals(t, ShellIntents.token(ctx))
    assertNotEquals(t, ShellIntents.token(FakeContext()))
  }

  @Test fun onlyTheTokenMatches() {
    val t = ShellIntents.token(FakeContext())
    assertTrue(ShellIntents.matches(t, t))
    assertFalse(ShellIntents.matches(null, t))
    assertFalse(ShellIntents.matches("", t))
    assertFalse(ShellIntents.matches(t.dropLast(1), t))
    assertFalse(ShellIntents.matches(t.dropLast(1) + (if (t.last() == '0') '1' else '0'), t))
    // A shell without a token yet accepts nothing.
    assertFalse(ShellIntents.matches("", ""))
  }
}
