package im.another.messenger

import java.io.File
import java.io.IOException
import java.util.Base64
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class FileHandoutTest {
  @get:Rule val tmp = TemporaryFolder()

  private fun b64(bytes: ByteArray) = Base64.getEncoder().encodeToString(bytes)

  // -- names ----------------------------------------------------------------

  @Test fun dedupeKeepsAFreeName() {
    assertEquals("photo.jpg", FileHandout.dedupe("photo.jpg") { false })
  }

  @Test fun dedupeNumbersBeforeTheExtensionAsAMailAppDoes() {
    val taken = setOf("photo.jpg", "photo (1).jpg", "photo (2).jpg")
    assertEquals("photo (3).jpg", FileHandout.dedupe("photo.jpg") { it in taken })
    assertEquals("notes (1)", FileHandout.dedupe("notes") { it == "notes" })
    assertEquals("clip.tar (1).gz", FileHandout.dedupe("clip.tar.gz") { it == "clip.tar.gz" })
  }

  @Test fun dedupeTreatsALeadingDotAsPartOfTheStem() {
    assertEquals(".profile (1)", FileHandout.dedupe(".profile") { it == ".profile" })
  }

  @Test fun cleanNameTakesTheLastSegmentAndDropsWhatAVolumeRefuses() {
    assertEquals("passwd", FileHandout.cleanName("../../etc/passwd"))
    assertEquals("evil.exe", FileHandout.cleanName("C:\\x\\evil.exe"))
    assertEquals("ab.txt", FileHandout.cleanName("a\u0000<b>.txt"))
    assertEquals("hidden", FileHandout.cleanName("...hidden"))
    assertEquals("file", FileHandout.cleanName(""))
    assertEquals("file", FileHandout.cleanName("  ..  "))
    assertEquals("file", FileHandout.cleanName("dir/"))
    assertEquals("Фото 1.jpg", FileHandout.cleanName("Фото 1.jpg"))
  }

  // libtacky's rule and the shell's (src-tauri/src/open.rs clean).
  @Test fun cleanNameKeepsAnyScriptAndDropsOnlyWhatIsUnsafe() {
    assertEquals("報告書 2026.pdf", FileHandout.cleanName("報告書 2026.pdf"))
    assertEquals("photognp.exe", FileHandout.cleanName("photo\u202egnp.exe"))
    assertEquals("report.pdf", FileHandout.cleanName("report.pdf. . "))
    assertEquals("_NUL.txt", FileHandout.cleanName("NUL.txt"))
    assertEquals("_com1", FileHandout.cleanName("com1"))
    assertEquals("console.txt", FileHandout.cleanName("console.txt"))
  }

  @Test fun cleanNameCapsBytesNotCharacters() {
    // 120 Cyrillic letters were 240 bytes and 120 emoji 480: past the 255
    // bytes a volume takes for a name.
    val n = FileHandout.cleanName("Ж".repeat(300) + ".jpeg")
    assertTrue(n.toByteArray(Charsets.UTF_8).size <= 200)
    assertTrue(n.endsWith("Ж.jpeg"))
    val e = FileHandout.cleanName("\uD83D\uDE00".repeat(100) + ".png")
    assertTrue(e.toByteArray(Charsets.UTF_8).size <= 200)
    assertTrue(e.endsWith("\uD83D\uDE00.png"))
  }

  @Test fun cleanNameShortensALongNameKeepingTheExtension() {
    val n = FileHandout.cleanName("x".repeat(300) + ".mp4")
    assertEquals(200, n.length)
    assertTrue(n.endsWith("x.mp4"))
  }

  @Test fun cleanMimeKeepsATypeAndRefusesTheRest() {
    assertEquals("video/mp4", FileHandout.cleanMime("Video/MP4; codecs=avc1"))
    assertEquals("application/octet-stream", FileHandout.cleanMime(""))
    assertEquals("application/octet-stream", FileHandout.cleanMime("text"))
    assertEquals("application/octet-stream", FileHandout.cleanMime("a/b\nc"))
  }

  @Test fun aPackageIsKnownByTypeOrName() {
    assertTrue(FileHandout.isPackage("x.bin", "application/vnd.android.package-archive"))
    assertTrue(FileHandout.isPackage("Game.APK", "application/octet-stream"))
    assertFalse(FileHandout.isPackage("clip.mp4", "video/mp4"))
  }

  // -- staging --------------------------------------------------------------

  @Test fun piecesAddUpToTheFileUnderStaging() {
    val cache = tmp.newFolder("cache")
    val h = FileHandout(cache)
    val id = h.begin("clip.mp4", "video/mp4")
    h.append(id, b64(byteArrayOf(1, 2, 3, 4)))
    h.append(id, b64(byteArrayOf(5)))
    h.append(id, "")
    val s = h.take(id)
    assertEquals("clip.mp4", s.name)
    assertEquals("video/mp4", s.mime)
    assertEquals(5L, s.size)
    assertEquals(File(cache, "staging"), s.file.parentFile)
    assertArrayEquals(byteArrayOf(1, 2, 3, 4, 5), s.file.readBytes())
  }

  @Test fun aTransferFileIsAdoptedByItsPathPastTheCapAndNothingElseIs() {
    val cache = tmp.newFolder("cache")
    val h = FileHandout(cache, maxBytes = 4)
    val xfer = File(cache, "xfer").apply { mkdirs() }
    val big = File(xfer, "export-1.bin").apply { writeBytes(byteArrayOf(1, 2, 3, 4, 5, 6)) }
    val id = h.adopt(big.path, "big film.mkv", "video/x-matroska")
    assertFalse("moved, not copied", big.exists())
    val s = h.take(id)
    assertEquals("big film.mkv", s.name)
    assertEquals(6L, s.size)
    assertEquals(File(cache, "staging"), s.file.parentFile)
    assertArrayEquals(byteArrayOf(1, 2, 3, 4, 5, 6), s.file.readBytes())
    val outside = tmp.newFile("secret.db").apply { writeBytes(byteArrayOf(9)) }
    val link = File(xfer, "link.bin")
    java.nio.file.Files.createSymbolicLink(link.toPath(), outside.toPath())
    for (p in listOf(outside.path, link.path, File(xfer, "../staging/x").path, File(xfer, "gone.bin").path)) {
      try {
        h.adopt(p, "x", "")
        fail("adopted $p")
      } catch (_: IOException) {
      }
    }
    assertTrue(outside.exists())
  }

  // Forge #284: the shell's transfer files are in a run folder of their own since 0.10.0.
  @Test fun aFileInARunFolderOfTheTransferFolderIsAdoptedNothingElseThere() {
    val cache = tmp.newFolder("cache-runs")
    val h = FileHandout(cache)
    val xfer = File(cache, "xfer").apply { mkdirs() }
    val run = File(xfer, "run-4242-1").apply { mkdirs() }
    val png = File(run, "photo.png").apply { writeBytes(byteArrayOf(1, 2)) }
    val s = h.take(h.adopt(png.path, "photo.png", "image/png"))
    assertArrayEquals(byteArrayOf(1, 2), s.file.readBytes())
    assertFalse(png.exists())
    // Not the run folder's lock, nothing deeper, no other folder, no linked run folder.
    File(run, ".lock").writeBytes(ByteArray(0))
    val deeper = File(run, "sub").apply { mkdirs() }
    val other = File(xfer, "other").apply { mkdirs() }
    val outside = tmp.newFolder("outside-run")
    val linked = File(xfer, "run-4242-2")
    java.nio.file.Files.createSymbolicLink(linked.toPath(), outside.toPath())
    for (f in listOf(File(run, ".lock"), File(deeper, "a.bin"), File(other, "a.bin"), File(outside, "a.bin"))) {
      f.writeBytes(byteArrayOf(9))
    }
    for (p in listOf(File(run, ".lock").path, File(deeper, "a.bin").path, File(other, "a.bin").path, File(linked, "a.bin").path)) {
      try {
        h.adopt(p, "x", "")
        fail("adopted $p")
      } catch (_: IOException) {
      }
    }
    assertTrue(File(outside, "a.bin").exists())
  }

  @Test fun pastTheCapTheFileGoesAndTheIdIsForgotten() {
    val cache = tmp.newFolder("cache")
    val h = FileHandout(cache, maxBytes = 4)
    val id = h.begin("big.bin", "")
    h.append(id, b64(byteArrayOf(1, 2, 3)))
    try {
      h.append(id, b64(byteArrayOf(4, 5)))
      fail("over the cap")
    } catch (e: FileHandout.TooLarge) {
      assertEquals(4L, e.cap)
    }
    assertEquals(0, File(cache, "staging").listFiles()!!.size)
    try {
      h.take(id)
      fail("taken after the cap")
    } catch (_: IOException) {
    }
  }

  @Test fun badBase64DropsTheFile() {
    val cache = tmp.newFolder("cache")
    val h = FileHandout(cache)
    val id = h.begin("a", "")
    try {
      h.append(id, "*not base64*")
      fail("accepted")
    } catch (e: IOException) {
      assertFalse(e is FileHandout.TooLarge)
    }
    assertEquals(0, File(cache, "staging").listFiles()!!.size)
  }

  @Test fun anUnknownIdIsAnError() {
    val h = FileHandout(tmp.newFolder("cache"))
    try {
      h.append("nope", b64(byteArrayOf(1)))
      fail("accepted")
    } catch (_: IOException) {
    }
    h.abort("nope")
  }

  @Test fun abortRemovesThePart() {
    val cache = tmp.newFolder("cache")
    val h = FileHandout(cache)
    val id = h.begin("a", "")
    h.append(id, b64(byteArrayOf(9)))
    h.abort(id)
    assertEquals(0, File(cache, "staging").listFiles()!!.size)
  }

  @Test fun aNewHandOutClearsPartsADeadProcessLeftAndKeepsOpenOnes() {
    val cache = tmp.newFolder("cache")
    val stale = File(cache, "staging").apply { mkdirs() }.resolve("old.part").apply { writeText("x") }
    val h = FileHandout(cache)
    val first = h.begin("a", "")
    h.append(first, b64(byteArrayOf(1)))
    assertFalse(stale.exists())
    h.begin("b", "")
    assertArrayEquals(byteArrayOf(1), h.take(first).file.readBytes())
  }

  // -- the share cache ------------------------------------------------------

  @Test fun aShareMovesTheFileUnderSharedByItsName() {
    val cache = tmp.newFolder("cache")
    val h = FileHandout(cache)
    val id = h.begin("../clip.mp4", "video/mp4")
    h.append(id, b64(byteArrayOf(7, 7)))
    val s = h.take(id)
    val f = h.toShared(s)
    assertEquals(File(cache, "shared/clip.mp4"), f)
    assertArrayEquals(byteArrayOf(7, 7), f.readBytes())
    assertFalse(s.file.exists())
  }

  @Test fun theNextShareRemovesWhatTheLastOneLeftAndNothingOutside() {
    val cache = tmp.newFolder("cache")
    val h = FileHandout(cache)
    fun share(name: String): File {
      val id = h.begin(name, "")
      h.append(id, b64(name.toByteArray()))
      return h.toShared(h.take(id))
    }
    val first = share("one.jpg")
    val leftover = File(cache, "shared/sub").apply { mkdirs() }.resolve("x").apply { writeText("x") }
    val beside = File(cache, "logs/another-im-log-1.txt").apply { parentFile.mkdirs(); writeText("log") }
    val second = share("one.jpg")
    assertTrue(second.exists())
    assertEquals("one.jpg", second.readText())
    assertFalse(leftover.exists())
    val third = share("two.png")
    assertFalse(first.exists())
    assertTrue(third.exists())
    assertEquals(listOf("two.png"), File(cache, "shared").list()!!.toList())
    assertTrue(beside.exists())
  }

  @Test fun theSharedCopyOfALoggedOutAccountsFileGoesAndAnothersStays() {
    val cache = tmp.newFolder("cache")
    val h = FileHandout(cache)
    fun share(acc: String): File {
      val id = h.begin("photo.jpg", "image/jpeg")
      h.ownedBy(id, acc)
      return h.toShared(h.take(id))
    }
    val bobs = share("bob@x")
    // The name the other app sees is the file's own.
    assertEquals("photo.jpg", bobs.name)
    assertTrue(FileHandout.forgetAccount(cache, "ann@x"))
    assertTrue(bobs.exists())
    val anns = share("ann@x")
    assertFalse(bobs.exists())
    FileHandout.forgetAccount(cache, "Ann@X")
    assertFalse(anns.exists())
    // One of no account (the log) is nobody's.
    val log = share("")
    assertEquals(File(cache, "shared/photo.jpg"), log)
    FileHandout.forgetAccount(cache, "ann@x")
    assertTrue(log.exists())
  }

  // -- names, the edges ---------------------------------------------------------

  @Test fun anExtensionTooLongToBeOneIsCutWithTheRest() {
    val n = FileHandout.cleanName("x".repeat(300) + "." + "e".repeat(20))
    assertEquals(200, n.length)
    assertEquals("x".repeat(200), n)
  }

  @Test fun aNameShortenedToEndInSpaceLosesTheSpace() {
    val n = FileHandout.cleanName("a".repeat(195) + "     " + "b".repeat(50) + ".txt")
    assertEquals("a".repeat(195) + ".txt", n)
  }

  @Test fun dedupeCountsOnPastTheFirstFreeNumberOnly() {
    var asked = 0
    val taken = setOf("a.txt", "a (1).txt")
    assertEquals("a (2).txt", FileHandout.dedupe("a.txt") { asked++; it in taken })
    assertEquals(3, asked)
  }

  @Test fun theCleanMimeIsLowerCaseAndKeepsStructuredSuffixes() {
    assertEquals("application/vnd.api+json", FileHandout.cleanMime("Application/VND.API+JSON"))
    assertEquals("image/svg+xml", FileHandout.cleanMime(" image/svg+xml ; charset=utf-8"))
    assertEquals("application/octet-stream", FileHandout.cleanMime("text/"))
    assertEquals("application/octet-stream", FileHandout.cleanMime("/plain"))
    assertEquals("application/octet-stream", FileHandout.cleanMime("text/plain/x"))
  }

  @Test fun aPackageIsKnownByItsSplitAndBundleNamesToo() {
    assertTrue(FileHandout.isPackage("game.apks", "application/zip"))
    assertTrue(FileHandout.isPackage("game.XAPK", ""))
    assertFalse(FileHandout.isPackage("apk.txt", "text/plain"))
  }

  /*
   * A regression test (FileHandout.kt, cleanName's shortening): the cut is by UTF-16
   * unit, so a long name of emoji or other characters outside the BMP can be
   * cut between the two halves of a surrogate pair, leaving a lone high
   * surrogate at the end of the stem. java.io/MediaStore encode it as "?"
   * (or refuse it), so the file lands under a name other than the one
   * reported. Cutting back one more unit when the last kept one is a high
   * surrogate would fix it.
   */
  @Test fun shorteningNeverSplitsACharacter() {
    for (name in listOf("a" + "\uD83D\uDE00".repeat(100), "a" + "\uD83D\uDE00".repeat(100) + ".jpg")) {
      val n = FileHandout.cleanName(name)
      for (i in n.indices) {
        if (Character.isHighSurrogate(n[i])) assertTrue("lone high surrogate at $i of ${n.length}", i + 1 < n.length && Character.isLowSurrogate(n[i + 1]))
      }
    }
  }

  // The log's Open and Send: the whole day, what was moved aside first (2026-12-17: a 2 MiB tail lost the frozen process's lines).
  @Test fun adoptLogHandsOutTheWholeDayAndWhatWasMovedAside() {
    val data = tmp.newFolder("data")
    val cache = File(data, "cache").apply { mkdirs() }
    val logs = File(cache, "logs-dir").apply { mkdirs() }
    val day = File(logs, "anotherim-2026-12-17.log").apply { writeText("new process\n") }
    File(logs, "anotherim-2026-12-17.log.1").writeText("the process that froze\n")
    val h = FileHandout(cache)
    val id = h.adoptLog(day.path, day.name, data)
    val s = h.take(id)
    assertEquals(
      "==> anotherim-2026-12-17.log.1 <==\nthe process that froze\n==> anotherim-2026-12-17.log <==\nnew process\n",
      s.file.readText(),
    )
    assertEquals("anotherim-2026-12-17.log", s.name)
    assertEquals("text/plain", s.mime)
    // The backend's file stays where it is, being written.
    assertTrue(day.isFile)
  }

  // Forge #283: every piece the shell moved aside (.2, .3, ...) and the days before, oldest first; nothing else of the folder.
  @Test fun adoptLogHandsOutEveryPieceAndThePreviousDays() {
    val data = tmp.newFolder("data3")
    val cache = File(data, "cache").apply { mkdirs() }
    val logs = File(cache, "logs-dir").apply { mkdirs() }
    File(logs, "anotherim-2026-12-21.log").writeText("monday\n")
    File(logs, "anotherim-2026-12-22.log.2").writeText("tuesday morning\n")
    File(logs, "anotherim-2026-12-22.log").writeText("tuesday evening")
    File(logs, "anotherim-2026-12-23.log.10").writeText("the push run's glitch\n")
    File(logs, "anotherim-2026-12-23.log.3").writeText("the app at nine\n")
    File(logs, "anotherim-2026-12-23.log.1").writeText("libtacky's own move aside\n")
    val day = File(logs, "anotherim-2026-12-23.log").apply { writeText("opened the log\n") }
    File(logs, "anotherim-2026-12-24.log").writeText("tomorrow, a clock moved back\n")
    File(logs, "tacky.log").writeText("not a day's\n")
    File(logs, "anotherim-log.choice").writeText("debug\n")
    val h = FileHandout(cache)
    val s = h.take(h.adoptLog(day.path, day.name, data))
    assertEquals(
      listOf(
        "==> anotherim-2026-12-21.log <==", "monday",
        "==> anotherim-2026-12-22.log.2 <==", "tuesday morning",
        "==> anotherim-2026-12-22.log <==", "tuesday evening",
        "==> anotherim-2026-12-23.log.3 <==", "the app at nine",
        "==> anotherim-2026-12-23.log.10 <==", "the push run's glitch",
        "==> anotherim-2026-12-23.log.1 <==", "libtacky's own move aside",
        "==> anotherim-2026-12-23.log <==", "opened the log",
      ),
      s.file.readLines(),
    )
  }

  // Bounded: past the cap the oldest files are left out, and the hand-out says so first.
  @Test fun adoptLogLeavesTheOldestOutPastItsCap() {
    val data = tmp.newFolder("data4")
    val cache = File(data, "cache").apply { mkdirs() }
    val logs = File(cache, "logs-dir").apply { mkdirs() }
    File(logs, "anotherim-2026-12-21.log").writeText("x".repeat(100) + "\n")
    File(logs, "anotherim-2026-12-22.log").writeText("y".repeat(100) + "\n")
    val day = File(logs, "anotherim-2026-12-23.log").apply { writeText("today\n") }
    val h = FileHandout(cache)
    val s = h.take(h.adoptLog(day.path, day.name, data, maxLog = 150))
    assertEquals(
      listOf("==> 1 earlier file left out <==", "==> anotherim-2026-12-22.log <==", "y".repeat(100), "==> anotherim-2026-12-23.log <==", "today"),
      s.file.readLines(),
    )
  }

  @Test fun adoptLogTakesNothingButADaysLogUnderTheAppsData() {
    val data = tmp.newFolder("data2")
    val cache = File(data, "cache").apply { mkdirs() }
    val h = FileHandout(cache)
    val other = File(cache, "store.db").apply { writeText("secret") }
    val outside = File(tmp.newFolder("elsewhere"), "anotherim-2026-12-17.log").apply { writeText("x") }
    for (p in listOf(other.path, outside.path, File(cache, "anotherim-2026-12-18.log").path)) {
      try {
        h.adoptLog(p, "x", data)
        fail("took $p")
      } catch (_: IOException) {
      }
    }
  }

  @Test fun whatWasHandedOutADayAgoGoesAndTodaysStays() {
    val now = 10 * FileHandout.HANDED_MS
    fun file(dir: String, name: String, at: Long) = File(File(tmp.root, dir).apply { mkdirs() }, name).apply { writeText("x"); setLastModified(at) }
    val old = file(FileHandout.SHARED_DIR, "old.pdf", now - 2 * FileHandout.HANDED_MS)
    val today = file(FileHandout.SHARED_DIR, "today.pdf", now - 1000)
    val log = file(LogExport.DIR, "another-im-log-1.txt", now - 2 * FileHandout.HANDED_MS)
    val other = file("xfer", "a", now - 2 * FileHandout.HANDED_MS)
    assertEquals(2, FileHandout.pruneOld(tmp.root, now))
    assertEquals(listOf(false, true, false, true), listOf(old, today, log, other).map { it.exists() })
  }
}
