package im.another.messenger

import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** A tray's picture out in the phone's editor (forge #275): "JPG…" and "PNG…" are pictures here, nothing else is. */
class PictureEditsTest {
  @get:Rule val tmp = TemporaryFolder()

  private lateinit var inbox: ShareInbox
  private lateinit var edits: PictureEdits
  private val cache get() = tmp.root
  private val granted get() = File(cache, "shared")

  private fun edits(inbox: ShareInbox, max: Long = 100) = PictureEdits(
    cache, inbox,
    mimeOf = { f -> f.readText().let { if (it.startsWith("JPG")) "image/jpeg" else if (it.startsWith("PNG")) "image/png" else null } },
    describe = { f, _ -> if (f.readText().endsWith("cut")) throw IOException("cut off") else ShareInbox.Extras(ShareInbox.Pic("data:image/webp;base64,", 1, 1), null) },
    maxBytes = max,
  )

  @Before fun setUp() {
    inbox = ShareInbox(cache)
    edits = edits(inbox)
  }

  private fun src(name: String, text: String, mime: String = "image/jpeg", move: Boolean = true) =
    PictureEdits.Source(tmp.newFile().apply { writeText(text) }, name, mime, move)

  private fun album() = edits.begin("ann@h", "bob@h", 1, listOf(src("a.jpg", "JPG a"), src("b.jpg", "JPG b"), src("c.mp4", "clip", "video/mp4")))

  private fun file(s: PictureEdits.Session) = JSONObject(edits.answer(s.id)).optJSONObject("file")

  private fun nothingGranted() = assertTrue(granted.listFiles().orEmpty().isEmpty())

  @Test fun onlyACopyOfTheOnePictureIsLaidOutForTheEditor() {
    val moved = src("b.jpg", "JPG b")
    val s = edits.begin("ann@h", "bob@h", 1, listOf(src("a.jpg", "JPG a"), moved))
    assertFalse(moved.file.exists())
    assertEquals(listOf("b.jpg"), granted.walk().filter { it.isFile }.map { it.name }.toList())
    assertEquals("JPG b", edits.granted(s).readText())
    assertEquals("", edits.answer(s.id))
    // Still out: offered to nobody.
    assertNull(edits.waiting())
  }

  @Test fun anEditorThatWritesTheFileItWasGiven() {
    val s = album()
    edits.granted(s).writeText("JPG b, cropped")
    // Some say nothing of it (RESULT_CANCELED), having saved.
    edits.finish(ok = false, returned = null)
    val f = file(s)!!
    assertEquals("edited", JSONObject(edits.answer(s.id)).getString("result"))
    assertEquals("JPG b, cropped", File(f.getString("path")).readText())
    assertEquals("b.jpg", f.getString("name"))
    assertTrue(f.has("preview"))
    // Where file_adopt takes it from: incoming/<id>/<n>.
    assertEquals(File(cache, "incoming/${s.id}"), File(f.getString("path")).parentFile)
    nothingGranted()
  }

  @Test fun anEditorThatGivesAUriOfItsOwnNamedByWhatItIs() {
    val s = album()
    edits.finish(ok = true) { ByteArrayInputStream("PNG b".toByteArray()) }
    assertEquals("b.png", file(s)!!.getString("name"))
    assertEquals("image/png", file(s)!!.getString("mime"))
    nothingGranted()
  }

  @Test fun anEditorThatGivesNothingBackOrIsBackedOutOfLeavesThePicture() {
    val saved = album()
    edits.finish(ok = true, returned = null)
    assertEquals("""{"result":"none"}""", edits.answer(saved.id))
    val left = album()
    edits.finish(ok = false, returned = null)
    assertEquals("""{"result":"same"}""", edits.answer(left.id))
    nothingGranted()
  }

  @Test fun whatIsNoPictureOrTooLargeOrCannotBeReadIsNotTaken() {
    for (bad in listOf("store.db", "JPG cut", "JPG " + "x".repeat(200))) {
      val s = album()
      edits.finish(ok = true) { ByteArrayInputStream(bad.toByteArray()) }
      assertEquals(bad, """{"result":"failed"}""", edits.answer(s.id))
      assertFalse(File(cache, "incoming/${s.id}/3").exists())
    }
    val s = album()
    edits.finish(ok = true) { throw SecurityException("no") }
    assertEquals("""{"result":"failed"}""", edits.answer(s.id))
    // A refused URI does not cost what the editor wrote in place.
    val both = album()
    edits.granted(both).writeText("JPG b2")
    edits.finish(ok = true) { throw IOException("not another app's file") }
    assertEquals("JPG b2", File(file(both)!!.getString("path")).readText())
  }

  @Test fun aPageThatCameMeanwhileGetsTheWholeTrayWithTheEditedPicture() {
    val s = album()
    assertFalse(edits.pageStarted())
    edits.granted(s).writeText("JPG b2")
    edits.finish(ok = true, returned = null)
    val share = edits.waiting()!!
    assertEquals(s.id, share.id)
    assertEquals("ann@h" to "bob@h", share.acc to share.jid)
    assertEquals(listOf("a.jpg", "b.jpg", "c.mp4"), share.files.map { it.name })
    assertEquals(listOf("JPG a", "JPG b2", "clip"), share.files.map { File(it.path).readText() })
    assertTrue(share.files.all { it.extras?.preview != null })
    edits.settle(s.id)
    assertNull(edits.waiting())
    assertTrue(File(share.files[0].path).exists())
    edits.discard(s.id)
    assertFalse(File(cache, "incoming/${s.id}").exists())
  }

  // The lock's reload comes after the editor's return was already drawn.
  @Test fun aPageGoneWithTheEditedPictureInItsTrayGivesItToTheNext() {
    val s = album()
    edits.granted(s).writeText("JPG b2")
    edits.finish(ok = true, returned = null)
    // The page's early upload moved its copy away.
    assertTrue(File(file(s)!!.getString("path")).delete())
    assertNull(edits.waiting())
    assertTrue(edits.pageStarted())
    assertEquals(listOf("JPG a", "JPG b2", "clip"), edits.waiting()!!.files.map { File(it.path).readText() })
  }

  @Test fun backedOutOfUnderAReloadTheTrayComesBackAsItWas() {
    val s = album()
    edits.pageStarted()
    edits.finish(ok = false, returned = null)
    assertEquals(listOf("JPG a", "JPG b", "clip"), edits.waiting()!!.files.map { File(it.path).readText() })
    assertEquals(s.id, edits.waiting()!!.id)
  }

  @Test fun aSecondEditOfTheChatReplacesTheFirstsTray() {
    val one = album()
    edits.granted(one).writeText("JPG b2")
    edits.finish(ok = true, returned = null)
    val given = File(file(one)!!.getString("path"))
    val two = edits.begin("ann@h", "bob@h", 0, listOf(PictureEdits.Source(given, "b.jpg", "image/jpeg", move = false)))
    // Its picture may still be in the page's tray: the page removes it.
    assertTrue(given.exists())
    edits.pageStarted()
    edits.finish(ok = false, returned = null)
    assertEquals(two.id, edits.waiting()!!.id)
    edits.settle(two.id)
    assertNull(edits.waiting())
  }

  @Test fun aProcessKilledUnderTheEditorStillGivesTheTrayBack() {
    val s = album()
    // A new process: nothing in memory. A share that comes first must not sweep the tray away.
    val inbox2 = ShareInbox(cache)
    val edits2 = edits(inbox2)
    edits2.restore()
    inbox2.take(ShareInbox.Request("hi", "", emptyList(), 0), emptyList())
    assertNull(edits2.waiting())
    edits2.granted(s).writeText("JPG b2")
    edits2.finish(ok = true, returned = null)
    assertEquals(listOf("JPG a", "JPG b2", "clip"), edits2.waiting()!!.files.map { File(it.path).readText() })
    assertEquals("bob@h", edits2.waiting()!!.jid)
  }

  @Test fun aFreshTaskKeepsNothingOnDisk() {
    album()
    edits(ShareInbox(cache)).clear()
    nothingGranted()
    assertTrue(File(cache, "incoming").listFiles()!!.isEmpty())
  }

  @Test fun aRestoredWindowKeepsNoTrayButTheOneInTheEditor() {
    val back = album()
    edits.finish(ok = false, returned = null)
    edits(ShareInbox(cache)).restore()
    assertFalse(File(cache, "incoming/${back.id}").exists())
  }

  @Test fun anEarlierEditorsReturnIsNotTheNextOnes() {
    val old = album()
    val s = edits.begin("ann@h", "bob@h", 0, listOf(src("d.jpg", "JPG d")))
    assertNull(edits.finish(ok = true, asked = old) { ByteArrayInputStream("JPG x".toByteArray()) })
    assertEquals(s, edits.awaited())
    assertEquals("JPG d", edits.granted(s).readText())
  }

  @Test fun aReturnForADroppedTrayCountsForNothing() {
    val s = album()
    edits.discard(s.id)
    nothingGranted()
    assertNull(edits.finish(ok = true) { ByteArrayInputStream("JPG x".toByteArray()) })
    assertFalse(File(cache, "incoming/${s.id}").exists())
  }

  @Test fun thePageNamesOnlyFilesHeldForItOrItsUploads() {
    val outbox = tmp.newFolder("data", "outbox")
    val held = File(cache, "incoming/x/0").apply { parentFile!!.mkdirs(); writeText("JPG") }
    val up = File(outbox, "a.jpg").apply { writeText("JPG") }
    val store = File(outbox.parentFile, "store.db").apply { writeText("secret") }
    assertNotNull(PictureEdits.own(held.path, cache, outbox))
    assertNotNull(PictureEdits.own(up.path, cache, outbox))
    assertNull(PictureEdits.own(store.path, cache, outbox))
    assertNull(PictureEdits.own("${outbox.path}/../store.db", cache, outbox))
    assertNull(PictureEdits.own("${cache.path}/incoming/x/none", cache, outbox))
    val link = File(outbox, "link.jpg")
    java.nio.file.Files.createSymbolicLink(link.toPath(), store.toPath())
    assertNull(PictureEdits.own(link.path, cache, outbox))
  }
}
