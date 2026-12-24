package im.another.messenger

import android.app.Activity
import android.content.ContentProvider
import android.content.ContentValues
import android.content.Intent
import android.content.IntentFilter
import android.content.ComponentName
import android.content.pm.ActivityInfo
import android.content.pm.ProviderInfo
import android.database.Cursor
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.MediaStore
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.Base64
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.GraphicsMode

/** The tray's Edit through the bridge (forge #275): the phone's editor started with one file, its return read back. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class PictureEditorTest {
  private val app get() = Robo.app
  private lateinit var s: Shell

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
    s = Shell()
  }

  private fun picture(color: Int, format: Bitmap.CompressFormat = Bitmap.CompressFormat.PNG): ByteArray =
    ByteArrayOutputStream().also { Bitmap.createBitmap(40, 30, Bitmap.Config.ARGB_8888).apply { eraseColor(color) }.compress(format, 100, it) }.toByteArray()

  private fun handOut(name: String, bytes: ByteArray): String =
    s.bridge.fileBegin(name, "image/png").also { assertEquals("", s.bridge.fileAppend(it, Base64.getEncoder().encodeToString(bytes))) }

  private fun ask(vararg files: JSONObject, at: Int = 0) =
    JSONObject().put("acc", "ann@h").put("jid", "bob@h").put("at", at).put("files", JSONArray(files.toList())).toString()

  /** Edit tapped on a red picture: the session's id and the intent that went out. */
  private fun open(): Pair<String, Intent> {
    var answer = ""
    val body = ask(JSONObject().put("id", handOut("red.png", picture(Color.RED))).put("name", "red.png").put("mime", "image/png"))
    val t = Thread { answer = s.bridge.editPicture(body) }.apply { start() }
    Shell.waitFor("the editor") { !t.isAlive }
    assertTrue(answer, answer.startsWith("edit:"))
    return answer.removePrefix("edit:") to shadowOf(s.activity).nextStartedActivityForResult.intent
  }

  private fun back(sent: Intent, code: Int, data: Intent? = null) = shadowOf(s.activity).receiveResult(sent, code, data)

  private fun result(id: String): JSONObject {
    Shell.waitFor("the page told") { s.page.calls("__anotherEdited").any { id in it } }
    return JSONObject(s.bridge.takeEdited(id))
  }

  @Test fun theEditorGetsThatOneFileToReadAndWriteAndItsWorkComesBack() {
    val (id, sent) = open()
    assertEquals(Intent.ACTION_EDIT, sent.action)
    assertEquals("image/png", sent.type)
    val uri = sent.data!!
    assertEquals("${app.packageName}.shared", uri.authority)
    assertEquals(uri, sent.getParcelableExtra(MediaStore.EXTRA_OUTPUT, Uri::class.java))
    val both = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
    assertEquals(both, sent.flags and both)
    assertEquals(0, sent.flags and (Intent.FLAG_GRANT_PREFIX_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION))
    // The app's own errand: a phone with no lock does not close the messages for it, as for the file picker.
    assertTrue(DeviceLock.launchedOwn)
    val blue = picture(Color.BLUE)
    app.contentResolver.openOutputStream(uri, "wt")!!.use { it.write(blue) }
    back(sent, Activity.RESULT_OK, Intent().setData(uri))
    val r = result(id)
    assertEquals("edited", r.getString("result"))
    val f = r.getJSONObject("file")
    assertEquals("red.png", f.getString("name"))
    assertTrue(File(f.getString("path")).readBytes().contentEquals(blue))
    assertEquals(40, f.getJSONObject("preview").getInt("width"))
    // Nothing left to read at the URI.
    assertTrue(File(app.cacheDir, FileHandout.SHARED_DIR).listFiles().orEmpty().isEmpty())
  }

  class Gallery : ContentProvider() {
    override fun onCreate() = true
    override fun query(uri: Uri, p: Array<out String>?, s: String?, a: Array<out String>?, o: String?): Cursor? = null
    override fun getType(uri: Uri): String = "image/png"
    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun update(uri: Uri, values: ContentValues?, s: String?, a: Array<out String>?) = 0
    override fun delete(uri: Uri, s: String?, a: Array<out String>?) = 0
    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
      if (uri.lastPathSegment == "never") held.await(20, TimeUnit.SECONDS)
      return ParcelFileDescriptor.open(served, ParcelFileDescriptor.MODE_READ_ONLY)
    }
    companion object {
      lateinit var served: File
      var held = CountDownLatch(1)
    }
  }

  @Test fun aUriOfTheEditorsOwnIsCopiedInByWhatItsBytesAre() {
    Robolectric.buildContentProvider(Gallery::class.java).create(ProviderInfo().apply { authority = "com.gallery" })
    val (id, sent) = open()
    Gallery.served = File.createTempFile("saved", ".bin").apply { writeBytes(picture(Color.GREEN, Bitmap.CompressFormat.JPEG)) }
    back(sent, Activity.RESULT_OK, Intent().setData(Uri.parse("content://com.gallery/1")))
    val f = result(id).getJSONObject("file")
    assertEquals("red.jpg", f.getString("name"))
    assertEquals("image/jpeg", f.getString("mime"))
    // Bytes that are none.
    val (bad, again) = open()
    Gallery.served.writeText("<svg/>")
    back(again, Activity.RESULT_OK, Intent().setData(Uri.parse("content://com.gallery/1")))
    assertEquals("failed", result(bad).getString("result"))
  }

  @Test fun aProviderThatNeverAnswersHoldsUpNoLaterEditAndItsLateAnswerCountsForNothing() {
    Robolectric.buildContentProvider(Gallery::class.java).create(ProviderInfo().apply { authority = "com.gallery" })
    Gallery.held = CountDownLatch(1)
    Gallery.served = File.createTempFile("saved", ".bin").apply { writeBytes(picture(Color.GREEN)) }
    val (stuck, sent) = open()
    back(sent, Activity.RESULT_OK, Intent().setData(Uri.parse("content://com.gallery/never")))
    val (id, again) = open()
    back(again, Activity.RESULT_CANCELED)
    try {
      assertEquals("same", result(id).getString("result"))
      assertEquals("", s.bridge.takeEdited(stuck))
    } finally {
      Gallery.held.countDown()
    }
  }

  @Test fun filesOfATrayThatCouldNotBeHandedOverStayNowhere() {
    val id = handOut("a.png", picture(Color.RED))
    val gone = File(app.cacheDir, "incoming/x/0")
    val answer = s.bridge.editPicture(
      ask(JSONObject().put("id", id).put("name", "a.png").put("mime", "image/png"), JSONObject().put("path", gone.path).put("name", "b.png").put("mime", "image/png")),
    )
    assertTrue(answer, answer.startsWith("error:"))
    assertTrue(File(app.cacheDir, FileHandout.STAGING_DIR).listFiles().orEmpty().isEmpty())
  }

  @Test fun aTrayAPageTookGoesWithThatPage() {
    val (id, sent) = open()
    s.bridge.pictureEditsLeft()
    back(sent, Activity.RESULT_CANCELED)
    Shell.waitFor("the tray offered") { s.page.calls("__anotherShare").isNotEmpty() }
    s.bridge.shareTaken(id)
    assertTrue(File(app.cacheDir, "incoming/$id").exists())
    // The phone locked again: the page that took it reloads, and its tray is gone.
    s.bridge.pictureEditsLeft()
    assertFalse(File(app.cacheDir, "incoming/$id").exists())
  }

  @Test fun aUriIntoOurOwnDataOrNoContentUriIsRefused() {
    val own = File(app.cacheDir, "shared/mine.png").apply { parentFile!!.mkdirs(); writeBytes(picture(Color.BLACK)) }
    for (uri in listOf("file://${own.path}", "content://${app.packageName}.shared/shared/mine.png", "https://example.org/a.png")) {
      val (id, sent) = open()
      back(sent, Activity.RESULT_OK, Intent().setData(Uri.parse(uri)))
      assertEquals(uri, "failed", result(id).getString("result"))
    }
  }

  @Test fun backedOutOfThePictureStays() {
    val (id, sent) = open()
    back(sent, Activity.RESULT_CANCELED)
    assertEquals("""{"result":"same"}""", result(id).toString())
  }

  @Test fun aPageReloadedUnderTheEditorIsGivenTheTrayAsAShareToItsChat() {
    val (id, sent) = open()
    s.bridge.pictureEditsLeft()
    assertEquals("", s.bridge.takeShare())
    app.contentResolver.openOutputStream(sent.data!!, "wt")!!.use { it.write(picture(Color.BLUE)) }
    back(sent, Activity.RESULT_OK)
    Shell.waitFor("the tray offered") { s.page.calls("__anotherShare").isNotEmpty() }
    assertTrue(s.page.calls("__anotherEdited").isEmpty())
    val share = JSONObject(s.bridge.takeShare())
    assertEquals(id, share.getString("id"))
    assertEquals("bob@h", share.getString("jid"))
    s.bridge.shareTaken(id)
    assertEquals("", s.bridge.takeShare())
    s.bridge.shareDiscard(id)
    assertFalse(File(app.cacheDir, "incoming/$id").exists())
  }

  @Test fun aFileThatIsNoneOfTheTraysIsNeverHandedOver() {
    val secret = File(app.applicationInfo.dataDir, "store.db").apply { parentFile!!.mkdirs(); writeText("secret") }
    val answer = s.bridge.editPicture(ask(JSONObject().put("path", secret.path).put("name", "a.png").put("mime", "image/png")))
    assertTrue(answer, answer.startsWith("error:"))
    assertTrue(File(app.cacheDir, FileHandout.SHARED_DIR).listFiles().orEmpty().isEmpty())
  }

  @Test fun theButtonIsThereOnlyWhereAnAppEditsTheType() {
    assertFalse(s.bridge.canEditPicture("image/png"))
    val pm = shadowOf(app.packageManager)
    val editor = ComponentName("com.editor", "com.editor.Edit")
    pm.addOrUpdateActivity(ActivityInfo().apply { packageName = editor.packageName; name = editor.className; exported = true })
    pm.addIntentFilterForActivity(editor, IntentFilter(Intent.ACTION_EDIT).apply {
      addCategory(Intent.CATEGORY_DEFAULT)
      addDataScheme("content")
      addDataType("image/png")
    })
    assertTrue(s.bridge.canEditPicture("image/png"))
    assertFalse(s.bridge.canEditPicture("image/webp"))
  }
}
