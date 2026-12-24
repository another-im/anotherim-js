package im.another.messenger

import java.io.ByteArrayInputStream
import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class ShareInboxTest {
  @get:Rule val tmp = TemporaryFolder()

  private val pkg = "im.another.messenger"

  private fun src(name: String, mime: String, bytes: ByteArray) = ShareInbox.Source(name, mime) { ByteArrayInputStream(bytes) }

  private fun req(uris: Int, text: String = "") = ShareInbox.Request(text, "", List(uris) { "content://x/$it" }, 0)

  // -- the intent -------------------------------------------------------------

  @Test fun onlyTheTwoShareActionsAreAShare() {
    assertNull(ShareInbox.request("android.intent.action.VIEW", "hi", null, emptyList(), pkg))
    assertNull(ShareInbox.request(null, "hi", null, emptyList(), pkg))
    assertEquals("hi", ShareInbox.request(ShareInbox.ACTION_SEND, " hi \n", null, emptyList(), pkg)!!.text)
    assertEquals(1, ShareInbox.request(ShareInbox.ACTION_SEND_MULTIPLE, null, null, listOf("content://media/1"), pkg)!!.uris.size)
  }

  @Test fun aShareWithNothingInItIsNone() {
    assertNull(ShareInbox.request(ShareInbox.ACTION_SEND, "  ", "", emptyList(), pkg))
    assertNull(ShareInbox.request(ShareInbox.ACTION_SEND, null, null, listOf("file:///data/data/im.another.messenger/x"), pkg))
  }

  @Test fun textAndSubjectAreKept() {
    val r = ShareInbox.request(ShareInbox.ACTION_SEND, "https://example.org/a", "A page", emptyList(), pkg)!!
    assertEquals("https://example.org/a", r.text)
    assertEquals("A page", r.subject)
    assertTrue(r.uris.isEmpty())
  }

  @Test fun onlyAnotherAppsContentUrisAreTaken() {
    assertTrue(ShareInbox.accepts("content://com.android.providers.media.documents/document/image%3A12", pkg))
    assertTrue(ShareInbox.accepts("CONTENT://media/external/images/media/5", pkg))
    // A cross-profile URI carries the user id before the authority.
    assertTrue(ShareInbox.accepts("content://10@media/external/images/media/5", pkg))
    assertFalse(ShareInbox.accepts("file:///data/data/im.another.messenger/databases/store", pkg))
    assertFalse(ShareInbox.accepts("file:///sdcard/a.jpg", pkg))
    assertFalse(ShareInbox.accepts("https://example.org/a.jpg", pkg))
    assertFalse(ShareInbox.accepts("content://im.another.messenger.logs/logs/log.txt", pkg))
    assertFalse(ShareInbox.accepts("content://im.another.messenger.shared/shared/a.jpg", pkg))
    assertFalse(ShareInbox.accepts("content://0@im.another.messenger.shared/shared/a.jpg", pkg))
    assertFalse(ShareInbox.accepts("content://im.another.messenger/x", pkg))
    assertFalse(ShareInbox.accepts("content:///x", pkg))
  }

  // The log's Send with this app picked in the share sheet (2026-12-17: nothing happened, four times).
  @Test fun theUriWeJustHandedOutComesBackInOnceAndNoOther() {
    var t = 1_000L
    val out = HandedOut(keepMs = 60_000, now = { t })
    val log = "content://im.another.messenger.shared/shared/1797489911-anotherim-2026-12-17.log.txt"
    out.add(log)
    // Another of ours, never handed out: refused as ever.
    assertNull(ShareInbox.request(ShareInbox.ACTION_SEND, null, null, listOf("content://im.another.messenger.shared/shared/other.txt"), pkg, handedOut = out))
    val r = ShareInbox.request(ShareInbox.ACTION_SEND, null, null, listOf(log), pkg, handedOut = out)!!
    assertEquals(listOf(log), r.uris)
    // Once: the same URI again is ours to refuse.
    assertNull(ShareInbox.request(ShareInbox.ACTION_SEND, null, null, listOf(log), pkg, handedOut = out))
    // Not past its time either.
    out.add(log)
    t += 60_001
    assertNull(ShareInbox.request(ShareInbox.ACTION_SEND, null, null, listOf(log), pkg, handedOut = out))
  }

  @Test fun handedOutKeepsTheLastFew() {
    val out = HandedOut(max = 2)
    out.add("content://a/1")
    out.add("content://a/2")
    out.add("content://a/3")
    assertFalse(out.take("content://a/1"))
    assertTrue(out.take("content://a/2"))
    assertTrue(out.take("content://a/3"))
  }

  @Test fun ourOwnProvidersAreRefusedHoweverTheAuthorityIsWritten() {
    // The resolver decodes the authority.
    assertFalse(ShareInbox.accepts("content://im%2Eanother%2Emessenger.shared/shared/x", pkg))
    assertFalse(ShareInbox.accepts("content://IM%2eANOTHER%2emessenger%2elogs/logs/log.txt", pkg))
    assertFalse(ShareInbox.accepts("content://0%40im.another.messenger.shared/shared/x", pkg))
    assertFalse(ShareInbox.accepts("content://im.another.messenger.shared?q/shared/x", pkg))
    assertFalse(ShareInbox.accepts("content://im.another.messenger#x/shared/x", pkg))
    // an encoding that does not decode: refused
    assertFalse(ShareInbox.accepts("content://im%2/x", pkg))
    assertFalse(ShareInbox.accepts("content://%zz/x", pkg))
    // another app's, encoded or not: taken
    assertTrue(ShareInbox.accepts("content://com.example%2Efiles/x", pkg))
    // the package manager's word: a provider of ours under any name is refused
    val ours = { a: String -> a == "renamed.provider" }
    assertFalse(ShareInbox.accepts("content://renamed.provider/x", pkg, ours))
    assertFalse(ShareInbox.accepts("content://renamed%2Eprovider/x", pkg, ours))
    assertTrue(ShareInbox.accepts("content://media/x", pkg, ours))
    assertEquals(0, ShareInbox.request(ShareInbox.ACTION_SEND, "t", null, listOf("content://renamed.provider/x"), pkg, ownProvider = ours)!!.uris.size)
  }

  @Test fun refusedAndRepeatedUrisAreCountedOnceAndTheCountIsCapped() {
    val r = ShareInbox.request(
      ShareInbox.ACTION_SEND_MULTIPLE,
      null,
      null,
      listOf("content://media/1", "content://media/1", "file:///etc/passwd", "content://media/2", "content://media/3"),
      pkg,
      maxFiles = 2,
    )!!
    assertEquals(listOf("content://media/1", "content://media/2"), r.uris)
    // The file:// one and the third over the cap.
    assertEquals(2, r.refused)
  }

  @Test fun longTextIsCappedNeverInsideASurrogatePair() {
    val emoji = "😀"
    val long = "a".repeat(ShareInbox.MAX_TEXT - 1) + emoji + "tail"
    val r = ShareInbox.request(ShareInbox.ACTION_SEND, long, null, emptyList(), pkg)!!
    assertEquals(ShareInbox.MAX_TEXT - 1, r.text.length)
  }

  // -- the copies -------------------------------------------------------------

  @Test fun filesAreCopiedInWithTheirNamesAndTypes() {
    val inbox = ShareInbox(tmp.root)
    val photo = ByteArray(10) { it.toByte() }
    val share = inbox.take(
      req(2, "look"),
      listOf(src("Фото пляжа 🌊.jpg", "image/jpeg", photo), src("notes", "text/plain; charset=utf-8", "hi".toByteArray())),
    )!!
    assertEquals(2, share.files.size)
    assertEquals("Фото пляжа 🌊.jpg", share.files[0].name)
    assertEquals("image/jpeg", share.files[0].mime)
    assertEquals(10L, share.files[0].size)
    assertEquals("text/plain", share.files[1].mime)
    assertArrayEquals(photo, File(share.files[0].path).readBytes())
    assertTrue(File(share.files[0].path).path.startsWith(File(tmp.root, ShareInbox.INCOMING_DIR).path))
    val json = JSONObject(share.toJson().toString())
    assertEquals("look", json.getString("text"))
    assertEquals("Фото пляжа 🌊.jpg", json.getJSONArray("files").getJSONObject(0).getString("name"))
    assertEquals(share.files[1].path, json.getJSONArray("files").getJSONObject(1).getString("path"))
    assertEquals(0, json.getInt("skipped"))
  }

  @Test fun aStreamThatCannotBeReadIsSkippedAndTheRestKept() {
    val inbox = ShareInbox(tmp.root)
    val share = inbox.take(
      req(3),
      listOf(
        ShareInbox.Source("gone.jpg", "image/jpeg") { null },
        ShareInbox.Source("denied.jpg", "image/jpeg") { throw SecurityException("no grant") },
        src("ok.png", "image/png", byteArrayOf(1)),
      ),
    )!!
    assertEquals(listOf("ok.png"), share.files.map { it.name })
    assertEquals(2, share.skipped)
  }

  @Test fun theSharesCapsSkipWhatDoesNotFit() {
    val inbox = ShareInbox(tmp.root, maxFiles = 2, maxBytes = 10)
    val share = inbox.take(
      req(4),
      listOf(src("a", "", ByteArray(6)), src("b", "", ByteArray(6)), src("c", "", ByteArray(4)), src("d", "", ByteArray(1))),
    )!!
    // b overflows the bytes, d the count.
    assertEquals(listOf("a", "c"), share.files.map { it.name })
    assertEquals(2, share.skipped)
    assertEquals("application/octet-stream", share.files[0].mime)
    assertEquals(2, File(tmp.root, "${ShareInbox.INCOMING_DIR}/${share.id}").listFiles()!!.size)
  }

  @Test fun nothingLeftIsNoShareAndLeavesNoDirectory() {
    val inbox = ShareInbox(tmp.root)
    assertNull(inbox.take(req(1), listOf(ShareInbox.Source("x", "") { null })))
    assertEquals(0, File(tmp.root, ShareInbox.INCOMING_DIR).listFiles()!!.size)
  }

  @Test fun theFilesStayWhereTheyAreTillTheShareIsDiscarded() {
    val inbox = ShareInbox(tmp.root)
    val share = inbox.take(req(1), listOf(src("v.mp4", "video/mp4", ByteArray(100))))!!
    val file = File(share.files[0].path)
    // The page never reads them: the backend takes them by path.
    assertTrue(file.exists())
    assertEquals(File(tmp.root, "${ShareInbox.INCOMING_DIR}/${share.id}"), file.parentFile)
    inbox.discard(share.id)
    assertFalse(file.parentFile!!.exists())
    // Twice, or an unknown id: nothing happens.
    inbox.discard(share.id)
    inbox.discard("nope")
  }

  @Test fun eachFilesPicturesAndLengthGoToThePage() {
    val inbox = ShareInbox(tmp.root)
    val seen = ArrayList<Pair<String, String>>()
    val share = inbox.take(
      req(3),
      listOf(src("clip.mp4", "video/mp4", ByteArray(4)), src("a.pdf", "application/pdf", ByteArray(2)), src("p.jpg", "image/jpeg", ByteArray(3))),
      describe = { f, mime ->
        seen.add(f.name to mime)
        when (mime) {
          "video/mp4" -> ShareInbox.Extras(ShareInbox.Pic("data:image/webp;base64,UA==", 320, 180), ShareInbox.Pic("data:image/webp;base64,VA==", 160, 90), 61000)
          "image/jpeg" -> throw IllegalStateException("cannot decode")
          else -> null
        }
      },
    )!!
    assertEquals(listOf("0" to "video/mp4", "1" to "application/pdf", "2" to "image/jpeg"), seen)
    val files = share.toJson().getJSONArray("files")
    val v = files.getJSONObject(0)
    assertEquals("data:image/webp;base64,UA==", v.getJSONObject("preview").getString("src"))
    assertEquals(320, v.getJSONObject("preview").getInt("width"))
    assertEquals(90, v.getJSONObject("thumb").getInt("height"))
    assertEquals(61000L, v.getLong("duration"))
    // None made, or the decoder threw: the file still goes, without pictures.
    for (i in 1..2) {
      val o = files.getJSONObject(i)
      assertFalse(o.has("preview") || o.has("thumb") || o.has("duration"))
    }
    assertEquals(3, share.files.size)
  }

  @Test fun aNewShareRemovesWhatADeadProcessLeftButNotALiveShare() {
    val stale = File(tmp.root, "${ShareInbox.INCOMING_DIR}/old").apply { mkdirs() }
    File(stale, "0").writeText("left")
    val inbox = ShareInbox(tmp.root)
    val first = inbox.take(req(1), listOf(src("a", "", byteArrayOf(1))))!!
    assertFalse(stale.exists())
    inbox.take(req(1), listOf(src("b", "", byteArrayOf(2))))!!
    assertTrue(File(first.files[0].path).exists())
  }

  @Test fun aShareSentToAChatsOwnTargetNamesItForThePage() {
    val inbox = ShareInbox(tmp.root)
    val to = inbox.take(req(0, "hi"), emptyList(), "ann@x", "room@muc.x?join")!!
    val json = to.toJson()
    assertEquals("ann@x", json.getString("acc"))
    assertEquals("room@muc.x?join", json.getString("jid"))
    // Without one, the page asks: neither key there.
    val asked = inbox.take(req(0, "hi"), emptyList())!!.toJson()
    assertFalse(asked.has("acc") || asked.has("jid"))
  }
  // -- waiting for the page ------------------------------------------------------

  @Test fun aShareIsHandedOutUntilThePageSettlesIt() {
    val inbox = ShareInbox(tmp.root)
    assertNull(inbox.waiting())
    val a = inbox.take(req(1), listOf(src("a.jpg", "image/jpeg", byteArrayOf(1))))!!
    inbox.offer(a)
    // A page that took it and reloaded before it asked which chat gets it again.
    assertEquals(a.id, inbox.waiting()!!.id)
    assertEquals(a.id, inbox.waiting()!!.id)
    // Put into a chat: no longer handed out, its copy kept for the send.
    inbox.taken("someone else's")
    assertEquals(a.id, inbox.waiting()!!.id)
    inbox.taken(a.id)
    assertNull(inbox.waiting())
    assertTrue(File(a.files[0].path).exists())
    inbox.discard(a.id)
    assertFalse(File(a.files[0].path).exists())
  }

  @Test fun aDroppedShareIsNoLongerHandedOutAndANewerOneReplacesAnUnsettledOne() {
    val inbox = ShareInbox(tmp.root)
    val a = inbox.take(req(1), listOf(src("a", "", byteArrayOf(1))))!!
    inbox.offer(a)
    val b = inbox.take(req(0, "words"), emptyList())!!
    inbox.offer(b)
    // The one the page never settled goes with its copies.
    assertEquals(b.id, inbox.waiting()!!.id)
    assertFalse(File(a.files[0].path).exists())
    inbox.discard(b.id)
    assertNull(inbox.waiting())
    // One the page put into a chat is not the waiting one: a newer share leaves its copies alone.
    val c = inbox.take(req(1), listOf(src("c", "", byteArrayOf(3))))!!
    inbox.offer(c)
    inbox.taken(c.id)
    inbox.offer(inbox.take(req(0, "more"), emptyList())!!)
    assertTrue(File(c.files[0].path).exists())
  }

  @Test fun theProcessKeepsOneInboxForEveryWindow() {
    val one = ShareInbox.of(tmp.root)
    assertTrue(one === ShareInbox.of(tmp.root))
    val other = tmp.newFolder("other")
    assertFalse(one === ShareInbox.of(other))
  }

  @Test fun thePageIsAnsweredWhileAShareIsStillBeingCopiedIn() {
    val inbox = ShareInbox(tmp.root)
    val started = java.util.concurrent.CountDownLatch(1)
    val go = java.util.concurrent.CountDownLatch(1)
    val slow = ShareInbox.Source("a.bin", "application/octet-stream") {
      started.countDown()
      go.await()
      ByteArrayInputStream(byteArrayOf(1, 2, 3))
    }
    val pool = java.util.concurrent.Executors.newCachedThreadPool()
    try {
      val copying = pool.submit(java.util.concurrent.Callable { inbox.take(req(1), listOf(slow)) })
      started.await()
      // The page's asks, on its one thread.
      assertNull(pool.submit(java.util.concurrent.Callable { inbox.waiting() }).get(2, java.util.concurrent.TimeUnit.SECONDS))
      // A folder of the picture editor's made meanwhile, and what is there kept.
      val (id, dir) = inbox.folder()
      go.countDown()
      val share = copying.get(5, java.util.concurrent.TimeUnit.SECONDS)!!
      assertArrayEquals(byteArrayOf(1, 2, 3), File(share.files.single().path).readBytes())
      inbox.take(req(0, "words"), emptyList())
      assertTrue(File(share.files.single().path).exists())
      assertTrue(dir.isDirectory && inbox.keeps(id))
      inbox.discard(share.id)
      assertFalse(File(share.files.single().path).exists())
    } finally {
      go.countDown()
      pool.shutdownNow()
    }
  }
}
