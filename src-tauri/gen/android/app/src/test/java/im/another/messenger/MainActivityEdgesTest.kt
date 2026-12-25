package im.another.messenger

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInfo
import android.content.pm.ProviderInfo
import android.content.pm.ResolveInfo
import android.database.Cursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowLog
import org.unifiedpush.android.connector.UnifiedPush
import java.io.File
import java.util.Base64

/*
 * MainActivity where the files and providers under it fail: a share that
 * cannot be copied in, a sender's provider that will not say a name or a
 * type, a log, a staging or a shared directory that cannot be made, a
 * hand-out past its cap, a chooser nothing answers; and a registration the
 * page asks for again, answered with what is known.
 */
@RunWith(RobolectricTestRunner::class)
class MainActivityEdgesTest {
  private val app get() = Robo.app
  private lateinit var s: Shell

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
    s = Shell()
  }

  /** A sender whose provider answers no query and no type, but opens its file. */
  class Grudging : ContentProvider() {
    override fun onCreate() = true
    override fun query(uri: Uri, p: Array<out String>?, s: String?, a: Array<out String>?, o: String?): Cursor = throw SecurityException("no")
    override fun getType(uri: Uri): String = throw SecurityException("no")
    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun update(uri: Uri, values: ContentValues?, s: String?, a: Array<out String>?) = 0
    override fun delete(uri: Uri, s: String?, a: Array<out String>?) = 0
    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
      val f = File.createTempFile("grudging", ".bin").apply { writeText("data") }
      return ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY)
    }
  }

  @Test fun aSendersProviderThatWillNotSayANameOrTypeStillShares() {
    Robolectric.buildContentProvider(Grudging::class.java).create(ProviderInfo().apply { authority = "com.grudging" })
    s.intent(Intent(Intent.ACTION_SEND).setType("application/x-thing").putExtra(Intent.EXTRA_STREAM, Uri.parse("content://com.grudging/files/thing.bin")))
    var got = ""
    Shell.waitFor("the share") { got = s.bridge.takeShare(); got.isNotEmpty() }
    val f = JSONObject(got).getJSONArray("files").getJSONObject(0)
    assertEquals("thing.bin", f.getString("name"))
    assertEquals("application/x-thing", f.getString("mime"))
    assertEquals(4, f.getLong("size"))
  }

  /** Android 12: the list is not checked, and a Bundle in it was a ClassCastException on the main thread (the native audit, B4-L1). */
  @Config(sdk = [32])
  @Test fun aMultipleShareWithSomethingElseThanUrisInItKeepsItsUrisAndCrashesNothing() {
    val a = Uri.parse("content://com.other.app/a")
    shadowOf(app.contentResolver).registerInputStream(a, java.io.ByteArrayInputStream(byteArrayOf(1)))
    val odd = arrayListOf<android.os.Parcelable>(android.os.Bundle().apply { putString("x", "y") }, a)
    s.intent(Intent(Intent.ACTION_SEND_MULTIPLE).setType("*/*").putParcelableArrayListExtra(Intent.EXTRA_STREAM, odd))
    var got = ""
    Shell.waitFor("the share") { got = s.bridge.takeShare(); got.isNotEmpty() }
    val files = JSONObject(got).getJSONArray("files")
    assertEquals(1, files.length())
    assertEquals("a", files.getJSONObject(0).getString("name"))
  }

  @Test fun aShareThatCannotBeCopiedInIsDroppedAndTheNextOneStillComes() {
    val incoming = File(app.cacheDir, ShareInbox.INCOMING_DIR)
    incoming.deleteRecursively()
    incoming.writeText("in the way")
    s.intent(Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_TEXT, "lost"))
    Shell.waitFor("the copy refused") { ShadowLog.getLogs().any { it.msg.startsWith("a share could not be copied in") } }
    incoming.delete()
    s.intent(Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_TEXT, "kept"))
    Shell.waitFor("the second share") { s.page.calls("__anotherShare").isNotEmpty() }
    assertEquals(1, s.page.calls("__anotherShare").size)
    assertEquals("kept", JSONObject(s.bridge.takeShare()).getString("text"))
  }

  @Test fun theLogWhereNoFileCanBeWrittenIsAnError() {
    File(app.cacheDir, "logs").apply { deleteRecursively(); writeText("in the way") }
    assertTrue(s.bridge.openLog("the log", "Share").startsWith("error:"))
  }

  @Test fun aHandOutWithNowhereToStageOrShareIsAnError() {
    val staging = File(app.cacheDir, FileHandout.STAGING_DIR).apply { deleteRecursively(); writeText("x") }
    assertTrue(s.bridge.fileBegin("a.txt", "text/plain").startsWith("error:"))
    staging.delete()
    val id = s.bridge.fileBegin("a.txt", "text/plain")
    assertEquals("", s.bridge.fileAppend(id, Base64.getEncoder().encodeToString(byteArrayOf(1))))
    File(app.cacheDir, FileHandout.SHARED_DIR).apply { deleteRecursively(); writeText("x") }
    assertTrue(s.bridge.shareFile(id, "Share").startsWith("error:"))
    // The staged file went with it.
    assertTrue(File(app.cacheDir, FileHandout.STAGING_DIR).listFiles()!!.isEmpty())
  }

  @Test fun aHandOutPastItsCapIsTooLargeAndDropped() {
    val field = MainActivity::class.java.getDeclaredField("handout\$delegate").apply { isAccessible = true }
    field.set(s.activity, lazyOf(FileHandout(app.cacheDir, maxBytes = 4)))
    val id = s.bridge.fileBegin("big.bin", "application/octet-stream")
    assertEquals("error:too-large", s.bridge.fileAppend(id, Base64.getEncoder().encodeToString(ByteArray(5))))
    assertTrue(s.bridge.saveFile(id, "Saved").startsWith("error:"))
  }

  @Test fun aChooserNothingAnswersIsAnErrorNotAThrow() {
    shadowOf(app).checkActivities(true)
    val id = s.bridge.fileBegin("a.bin", "application/x-nothing")
    s.bridge.fileAppend(id, Base64.getEncoder().encodeToString(byteArrayOf(1)))
    assertTrue(s.bridge.openFile(id, "Open with").startsWith("error:"))
  }

  @Test fun aRegistrationAskedForAgainIsAnsweredWithTheEndpointKept() {
    val pkg = "org.example.distributor"
    val pm = shadowOf(app.packageManager)
    pm.installPackage(PackageInfo().apply { packageName = pkg; applicationInfo = ApplicationInfo().apply { packageName = pkg } })
    pm.addResolveInfoForIntent(
      Intent("org.unifiedpush.android.distributor.REGISTER"),
      ResolveInfo().apply { activityInfo = ActivityInfo().apply { packageName = pkg; name = "D"; exported = true } },
    )
    UnifiedPush.saveDistributor(app, pkg)
    PushServiceImpl.prefs(app).edit().putString("endpoint", "https://push.example/e").commit()
    Robo.setStatic(PushServiceImpl::class.java, "registeredHere", "VAPID")
    PushServiceImpl.forgetDistributors()
    s.bridge.pushRegister("VAPID")
    Shell.waitFor("the endpoint kept") { s.page.calls("__anotherPushEndpoint").isNotEmpty() }
    val told = JSONObject(s.page.calls("__anotherPushEndpoint").single().substringAfter("(").removeSuffix(")"))
    assertEquals("https://push.example/e", told.getString("endpoint"))
    assertFalse(told.has("error"))
  }

  /** Another app's own class in an extra, which this one cannot read. */
  class Theirs() : android.os.Parcelable {
    override fun describeContents() = 0
    override fun writeToParcel(dest: android.os.Parcel, flags: Int) = Unit
    companion object {
      @JvmField val CREATOR = object : android.os.Parcelable.Creator<Theirs> {
        override fun createFromParcel(source: android.os.Parcel) = Theirs()
        override fun newArray(size: Int) = arrayOfNulls<Theirs>(size)
      }
    }
  }

  @Config(sdk = [30])
  @Test fun anIntentWhoseExtrasCannotBeReadOpensTheAppAllTheSame() {
    val given = Intent(Robo.app, MainActivity::class.java).setAction(Intent.ACTION_MAIN).putExtra("theirs", Theirs()).putExtra("__wryActivityId", 7)
    val p = android.os.Parcel.obtain()
    given.writeToParcel(p, 0)
    p.setDataPosition(0)
    val intent = Intent.CREATOR.createFromParcel(p)
    intent.setExtrasClassLoader(object : ClassLoader(null) {})
    val read = runCatching { Intent(intent).extras?.isEmpty }
    assertTrue("the extras must not be readable, or this shows nothing: $read", read.isFailure)
    val s = Shell(intent)
    assertFalse(s.activity.isFinishing)
    assertNull(s.activity.intent.extras)
  }
}
