package im.another.messenger

import java.io.File
import java.io.IOException
import java.util.Calendar
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class LogExportTest {
  @get:Rule val tmp = TemporaryFolder()

  private fun at(h: Int, m: Int, s: Int) =
    Calendar.getInstance().apply { set(2026, Calendar.OCTOBER, 1, h, m, s) }.time

  @Test fun namesTheFileByLocalDateAndTime() {
    assertEquals("another-im-log-20261001-090507.txt", LogExport.fileName(at(9, 5, 7)))
  }

  @Test fun writesTheTextAsUtf8UnderCacheLogs() {
    val cache = tmp.newFolder("cache")
    val f = LogExport.write(cache, "[x] étés\n", at(12, 0, 0))
    assertEquals(File(cache, "logs/another-im-log-20261001-120000.txt"), f)
    assertEquals("[x] étés\n", f.readText(Charsets.UTF_8))
  }

  @Test fun theNextExportRemovesTheEarlierOnesAndNothingElse() {
    val cache = tmp.newFolder("cache")
    val first = LogExport.write(cache, "one", at(12, 0, 0))
    val second = LogExport.write(cache, "two", at(12, 0, 1))
    val other = File(cache, "logs/notes.txt").apply { writeText("keep") }
    val beside = File(cache, "another-im-log-20261001-110000.txt").apply { writeText("outside") }
    val third = LogExport.write(cache, "three", at(12, 0, 2))
    assertFalse(first.exists())
    assertFalse(second.exists())
    assertTrue(third.exists())
    assertTrue(other.exists())
    assertTrue(beside.exists())
    assertEquals(listOf("another-im-log-20261001-120002.txt", "notes.txt"), File(cache, "logs").list()!!.sorted())
  }

  @Test fun pruneOnAMissingDirectoryRemovesNothing() {
    assertEquals(0, LogExport.prune(File(tmp.root, "absent")))
  }

  @Test(expected = IOException::class) fun refusesTextPastTheBound() {
    LogExport.write(tmp.newFolder("cache"), "x".repeat(LogExport.MAX_BYTES + 1))
  }
}
