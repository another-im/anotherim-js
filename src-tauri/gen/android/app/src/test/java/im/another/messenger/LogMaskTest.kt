package im.another.messenger

import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.shadows.ShadowLog

/** A backup code in what the shell logs and hands out (LogMask), on the page's own cases (ui/test/log-mask-cases.json). */
@RunWith(RobolectricTestRunner::class)
class LogMaskTest {
  @get:Rule val tmp = TemporaryFolder()

  private val code = "K7QM-2VXH-9TRB-4WNE-L3ZC-8DPY"
  private val cases = JSONObject(File("../../../../ui/test/log-mask-cases.json").readText())

  private fun each(of: String, look: (JSONArray) -> Unit) = cases.getJSONArray(of).let { a ->
    assertTrue(a.length() >= 20)
    for (i in 0 until a.length()) look(a.getJSONArray(i))
  }

  @Test fun thePagesCases() {
    each("masked") {
      assertEquals(it.getString(0), it.getString(2), LogMask.mask(it.getString(1)))
      assertEquals(it.getString(0), it.getString(2), LogMask.mask(it.getString(2)))
    }
    each("kept") { assertEquals(it.getString(0), it.getString(1), LogMask.mask(it.getString(1))) }
  }

  @Test fun theTimeGoesByTheLengthWhateverIsInIt() {
    val long = cases.getJSONArray("long")
    for (i in 0 until long.length()) for (size in listOf(64 * 1024, 1024 * 1024)) {
      val line = long.getString(i)
      val text = line.repeat(size / line.length + 1)
      val t0 = System.nanoTime()
      assertEquals(text, LogMask.mask(text))
      val took = (System.nanoTime() - t0) / 1_000_000
      assertTrue("$line: $size bytes in $took ms", took < 2000)
    }
  }

  @Test fun bytesThatAreNoTextAreLeft() {
    val odd = byteArrayOf(-1, -2, 10)
    assertArrayEquals(odd + "[code]".toByteArray() + odd, LogMask.mask(odd + code.toByteArray() + odd))
  }

  @Test fun aLineOfTheShellsHasNoneInLogcatOrInTheAppsLog() {
    ShellLog.info("restore: $code")
    ShellLog.line("anotherim-push", "restore: $code", warn = true)
    ShellLog.warn("restore failed", IllegalStateException("ox restore $code"))
    ShellLog.drain()
    val said = ShadowLog.getLogs().filter { it.tag == "anotherim-shell" || it.tag == "anotherim-push" }.map { "${it.msg}${it.throwable ?: ""}" }
    assertEquals(3, said.count { it.contains("[code]") })
    assertFalse(said.any { it.contains("K7QM") })
    assertEquals("restore: [code]", JSONObject(ShellLog.args("info", "restore: $code")).getString("text"))
  }

  @Test fun aLogHandedOutHasNone() {
    val data = tmp.newFolder("data")
    val cache = File(data, "cache").apply { mkdirs() }
    File(cache, "anotherim-2026-12-23.log").writeText("old $code\n")
    val day = File(cache, "anotherim-2026-12-24.log").apply { writeText("été $code") }
    val h = FileHandout(cache)
    assertEquals(
      "==> anotherim-2026-12-23.log <==\nold [code]\n==> anotherim-2026-12-24.log <==\nété [code]\n",
      h.take(h.adoptLog(day.path, day.name, data)).file.readText(),
    )
    assertEquals("été [code]", LogExport.write(cache, "été $code").readText())
  }
}
