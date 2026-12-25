package im.another.messenger

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The cases of ui/test/notice-who.test.ts and push_notice.rs. */
class NoticeWhoTest {
  @Test fun somebodyUnknownIsNamedWithTheAddressInOneLine() {
    val hex = Regex("<([0-9a-f]+)>")
    val cases = File("../../../../ui/test/notice-who-cases.tsv").readLines().filter { it.isNotEmpty() && !it.startsWith("#") }
      .map { l -> l.split('\t').map { f -> hex.replace(f) { String(Character.toChars(it.groupValues[1].toInt(16))) } } }
    assertTrue(cases.size > 10)
    for ((name, address, title) in cases) assertEquals(title, NoticeWho.title(name, address))
  }

  @Test fun anAddressIsShownWithItsEscapesUndone() {
    assertEquals("bob@example.org@mail.x", NoticeWho.address("bob\\40example.org@mail.x/phone"))
    assertEquals("x.example", NoticeWho.address("x.example"))
  }
}
