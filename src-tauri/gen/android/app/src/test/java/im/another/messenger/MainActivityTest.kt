package im.another.messenger

import android.Manifest
import android.app.KeyguardManager
import android.content.ClipData
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorFilter
import android.graphics.PixelFormat
import android.location.Location
import android.location.LocationManager
import android.net.Uri
import android.os.Looper
import android.provider.OpenableColumns
import android.view.View
import android.webkit.MimeTypeMap
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebViewClient
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.fakes.RoboCursor
import java.io.ByteArrayInputStream

/*
 * MainActivity on the framework: what it does as it starts, comes and goes,
 * what the intents it is opened with become for the page (a notice's tap,
 * an xmpp: link, the OAuth redirect, Answer, the ongoing call, a share from
 * another app), the location fix, the back gesture, a renderer that dies, and
 * the bars it paints round the page.
 */
@RunWith(RobolectricTestRunner::class)
class MainActivityTest {
  private val app get() = Robo.app

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
  }

  // -- starting ---------------------------------------------------------------

  @Test fun theActivityBringsUpTheNativeSideBeforeTheBackendAndIsThePagesWayIn() {
    val s = Shell()
    assertEquals(1, NativeFake.attached)
    assertEquals(1, NativeFake.mediaLoads)
    assertSame(s.activity, MainActivity.page)
    assertTrue(NetworkWatch.watching)
    assertTrue(Robo.getStatic(DeviceLock::class.java, "watching") as Boolean)
    // Resumed: in front, the backend told so from Kotlin, the page the background status.
    assertTrue(MainActivity.inFront)
    assertTrue(CallsShell.get(app).coordinator.inFront)
    s.controller.pause()
    assertFalse(MainActivity.inFront)
    assertFalse(CallsShell.get(app).coordinator.inFront)
    s.controller.resume()
    Shell.waitFor("the foreground frames") { NativeFake.requests.count { it.startsWith("conn set_active") } >= 3 }
    assertTrue(NativeFake.requests.contains("""conn set_active {"active":0}"""))
    assertTrue(NativeFake.requests.contains("conn network_changed {}"))
    assertEquals(1, s.page.calls("__anotherBackgroundChanged").size)
    val status = JSONObject(s.page.calls("__anotherBackgroundChanged")[0].substringAfter("__anotherBackgroundChanged(").removeSuffix(")"))
    assertFalse(status.getBoolean("service"))
    s.controller.pause().stop().destroy()
    assertNull(MainActivity.page)
  }

  @Test fun withoutTheNetworkCallbackThePageHearsTheResumeAndThePause() {
    val s = Shell()
    Robo.setStatic(NetworkWatch::class.java, "watching", false)
    s.controller.pause()
    assertEquals(1, s.page.calls("__anotherPaused").size)
    s.controller.resume()
    assertEquals(1, s.page.calls("__anotherResumed").size)
  }

  @GraphicsMode(GraphicsMode.Mode.NATIVE)
  @Test fun theContentIsPaddedOffTheBarsAndTheKeyboardAndTheBandsArePainted() {
    val s = Shell()
    val content = s.activity.findViewById<View>(android.R.id.content)
    val insets = WindowInsetsCompat.Builder()
      .setInsets(WindowInsetsCompat.Type.statusBars(), Insets.of(0, 40, 0, 0))
      .setInsets(WindowInsetsCompat.Type.ime(), Insets.of(0, 0, 0, 300))
      .build()
    ViewCompat.dispatchApplyWindowInsets(content, insets)
    assertEquals(40, content.paddingTop)
    assertEquals(300, content.paddingBottom)
    // The page's colours: the top band the header's, the bottom one the pane's.
    s.bridge.setSystemBars("#ffffff", "#000")
    val bars = content.background
    bars.setBounds(0, 0, 10, 1000)
    val bmp = Bitmap.createBitmap(10, 1000, Bitmap.Config.ARGB_8888)
    bars.draw(Canvas(bmp))
    assertEquals(Color.WHITE, bmp.getPixel(5, 10))
    assertEquals(Color.BLACK, bmp.getPixel(5, 900))
    @Suppress("DEPRECATION")
    assertEquals(PixelFormat.OPAQUE, bars.opacity)
    bars.alpha = 10
    bars.colorFilter = null as ColorFilter?
    // Light bars get dark icons.
    val controller = androidx.core.view.WindowCompat.getInsetsController(s.activity.window, s.activity.window.decorView)
    assertTrue(controller.isAppearanceLightStatusBars)
    assertFalse(controller.isAppearanceLightNavigationBars)
    // What is not a colour is refused, both or neither.
    s.bridge.setSystemBars("red", "#000")
    s.bridge.setSystemBars("#000", "nope")
    assertTrue(controller.isAppearanceLightStatusBars)
  }

  @Test fun aCssColourIsReadAsArgbAndAnythingElseRefused() {
    assertEquals(0xFFAABBCC.toInt(), MainActivity.parseColor("#abc"))
    assertEquals(0xFFAABBCC.toInt(), MainActivity.parseColor(" #AABBCC "))
    assertEquals(0xFF112233.toInt(), MainActivity.parseColor("#11223344"))
    assertNull(MainActivity.parseColor("#12345"))
    assertNull(MainActivity.parseColor("#-12345"))
    assertNull(MainActivity.parseColor("#gggggg"))
    assertNull(MainActivity.parseColor(""))
  }

  // -- back ---------------------------------------------------------------------

  @Test fun backAsksThePageFirst() {
    val s = Shell()
    s.page.answer = "1"
    s.activity.onBackPressedDispatcher.onBackPressed()
    assertEquals(1, s.page.scripts.count { it.contains("__anotherBack") })
    assertFalse(s.activity.isFinishing)
    s.page.answer = "0"
    s.activity.onBackPressedDispatcher.onBackPressed()
    assertEquals(2, s.page.scripts.count { it.contains("__anotherBack") })
    assertFalse(s.activity.isFinishing)
  }

  @Test fun atTheChatListsRootTheSystemsBackApplies() {
    // The page says it has
    // nothing to close, the callback goes off, and the dispatcher has no
    // callback left of ours -- the system's predictive back-to-home.
    val s = Shell()
    assertTrue(s.activity.onBackPressedDispatcher.hasEnabledCallbacks())
    s.bridge.setBackHandled(false)
    Shell.idle()
    assertFalse(s.activity.onBackPressedDispatcher.hasEnabledCallbacks())
    s.bridge.setBackHandled(true)
    Shell.idle()
    assertTrue(s.activity.onBackPressedDispatcher.hasEnabledCallbacks())
    s.activity.onBackPressedDispatcher.onBackPressed()
    assertEquals(1, s.page.scripts.count { it.contains("__anotherBack") })
    // Turned off, then a new page (a renderer recreated): asked again until it says.
    s.bridge.setBackHandled(false)
    Shell.idle()
    s.activity.onWebViewCreate(s.page)
    assertTrue(s.activity.onBackPressedDispatcher.hasEnabledCallbacks())
  }

  @Config(sdk = [30])
  @Test fun onAndroid11ThePageIsAlwaysAskedForTheSystemWouldFinishTheApp() {
    val s = Shell()
    s.bridge.setBackHandled(false)
    Shell.idle()
    assertTrue(s.activity.onBackPressedDispatcher.hasEnabledCallbacks())
    assertTrue(Back.enabled(false, 30))
    assertFalse(Back.enabled(false, 31))
    assertTrue(Back.enabled(true, 36))
  }

  @Test fun theAppIsAPhoneLauncherEntryAndNoTvOneWithNoTemplateLayoutLeft() {
    // The template's TV launcher category and its "Hello World" layout
    // are gone.
    val pm = app.packageManager
    val tv = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LEANBACK_LAUNCHER).setPackage(app.packageName)
    assertTrue(pm.queryIntentActivities(tv, 0).isEmpty())
    val phone = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER).setPackage(app.packageName)
    assertEquals(MainActivity::class.java.name, pm.queryIntentActivities(phone, 0).single().activityInfo.name)
    assertEquals(0, app.resources.getIdentifier("activity_main", "layout", app.packageName))
  }

  @Test fun backWithNoPageYetLeavesTheAppRunning() {
    val c = Robolectric.buildActivity(MainActivity::class.java).setup()
    c.get().onBackPressedDispatcher.onBackPressed()
    assertFalse(c.get().isFinishing)
  }

  // -- intents --------------------------------------------------------------------

  private fun openChat(acc: String, jid: String) = ShellNotifications.openIntent(app, acc, jid)

  @Test fun aNoticesTapOpensItsChatNowOrWhenThePageAsks() {
    // Before the page is up: kept.
    val s = Shell(openChat("ann@x", "bob@x"))
    assertEquals("""{"acc":"ann@x","jid":"bob@x"}""", s.bridge.takeActivation())
    assertEquals("", s.bridge.takeActivation())
    // With the page up: told at once.
    s.intent(openChat("ann@x", "room@muc.x"))
    assertEquals(listOf("""window.__anotherActivate && window.__anotherActivate("ann@x","room@muc.x")"""), s.page.calls("__anotherActivate"))
  }

  @Test fun theShellsOwnActionsWithoutItsTokenAreIgnored() {
    val s = Shell()
    s.intent(Intent(app, MainActivity::class.java).setAction(ShellNotifications.ACTION_OPEN).putExtra("acc", "a").putExtra("jid", "b"))
    s.intent(Intent(CallNotifier.ACTION_OPEN_CALL).putExtra(CallNotifier.EXTRA_SID, "s1").putExtra(ShellIntents.EXTRA_TOKEN, "forged"))
    assertTrue(s.page.calls("__anotherActivate").isEmpty())
    assertTrue(s.page.calls("__anotherCallOpen").isEmpty())
    assertEquals("", s.bridge.takeActivation())
    // No action, or one it does not know: nothing.
    s.intent(Intent())
    s.intent(Intent("im.another.messenger.SOMETHING"))
  }

  @Test fun anIntentReplayedFromRecentsIsNotTakenAgain() {
    val replay = openChat("ann@x", "bob@x").addFlags(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY)
    val s = Shell(replay)
    assertEquals("", s.bridge.takeActivation())
  }

  @Test fun anXmppLinkWaitsForThePage() {
    val s = Shell(Intent(Intent.ACTION_VIEW, Uri.parse("xmpp:room@muc.x?join")))
    assertEquals("xmpp:room@muc.x?join", s.bridge.takeDeepLink())
    assertEquals("", s.bridge.takeDeepLink())
    s.intent(Intent(Intent.ACTION_VIEW, Uri.parse("XMPP:bob@x")))
    assertEquals(1, s.page.calls("__anotherDeepLink").size)
    assertEquals("XMPP:bob@x", s.bridge.takeDeepLink())
    // Not xmpp:, too long, or no data at all: nothing.
    s.intent(Intent(Intent.ACTION_VIEW, Uri.parse("https://evil.example/")))
    s.intent(Intent(Intent.ACTION_VIEW, Uri.parse("xmpp:" + "a".repeat(9000))))
    s.intent(Intent(Intent.ACTION_VIEW))
    assertEquals(1, s.page.calls("__anotherDeepLink").size)
    assertEquals("", s.bridge.takeDeepLink())
  }

  @Test fun aTelegramLinkWaitsForThePageToo() {
    val s = Shell(Intent(Intent.ACTION_VIEW, Uri.parse("tg://resolve?domain=durov")))
    assertEquals("tg://resolve?domain=durov", s.bridge.takeDeepLink())
    s.intent(Intent(Intent.ACTION_VIEW, Uri.parse("https://t.me/durov/5")))
    assertEquals("https://t.me/durov/5", s.bridge.takeDeepLink())
  }

  /** Issue #318: in no chooser until the page says so, and out of it again. */
  @Test @Config(sdk = [34]) fun telegramLinksAreOfferedOnlyWhileThePageSaysSo() {
    val s = Shell()
    val pm = s.activity.packageManager
    fun taken(uri: String) = pm.queryIntentActivities(Intent(Intent.ACTION_VIEW, Uri.parse(uri)).addCategory(Intent.CATEGORY_BROWSABLE), 0)
      .any { it.activityInfo.packageName == s.activity.packageName }
    assertFalse(taken("tg://resolve?domain=durov"))
    assertFalse(taken("https://t.me/durov"))
    assertEquals("ok", s.bridge.telegramLinks(true))
    assertTrue(taken("tg://resolve?domain=durov"))
    assertTrue(taken("https://t.me/durov"))
    assertFalse(taken("https://example.com/"))
    assertEquals("ok", s.bridge.telegramLinks(false))
    assertFalse(taken("tg://resolve?domain=durov"))
    assertFalse(taken("https://t.me/durov"))
  }

  @Test @Config(sdk = [30]) fun telegramsPagesAreLeftAloneBeforeAndroid12() {
    val s = Shell()
    assertEquals("ok", s.bridge.telegramLinks(true))
    val pm = s.activity.packageManager
    fun state(name: String) = pm.getComponentEnabledSetting(android.content.ComponentName(s.activity.packageName, "im.another.messenger.$name"))
    assertEquals(PackageManager.COMPONENT_ENABLED_STATE_ENABLED, state("TelegramLinks"))
    assertEquals(PackageManager.COMPONENT_ENABLED_STATE_DEFAULT, state("TelegramWebLinks"))
  }

  @Test fun theOAuthRedirectComesBackToThePage() {
    val s = Shell()
    val back = MainActivity.OAUTH_REDIRECT + "?state=s&code=c"
    s.intent(Intent(Intent.ACTION_VIEW, Uri.parse(back)))
    assertEquals(1, s.page.calls("__anotherOAuthRedirect").size)
    assertEquals(back, s.bridge.takeOAuthRedirect())
    assertEquals("", s.bridge.takeOAuthRedirect())
    // One too long is no redirect, nor an xmpp: link.
    s.intent(Intent(Intent.ACTION_VIEW, Uri.parse(MainActivity.OAUTH_REDIRECT + "?" + "x".repeat(9000))))
    assertEquals("", s.bridge.takeOAuthRedirect())
    assertEquals("", s.bridge.takeDeepLink())
  }

  // -- shares from other apps ----------------------------------------------------

  private fun takeShare(s: Shell): JSONObject {
    var got = ""
    Shell.waitFor("the share") { got = s.bridge.takeShare(); got.isNotEmpty() }
    return JSONObject(got)
  }

  @Test fun sharedWordsWaitForThePage() {
    val s = Shell()
    s.intent(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, "look").putExtra(Intent.EXTRA_SUBJECT, "this"))
    val share = takeShare(s)
    assertEquals("look", share.getString("text"))
    assertEquals("this", share.getString("subject"))
    assertEquals(0, share.getJSONArray("files").length())
    assertEquals(1, s.page.calls("__anotherShare").size)
    // Asked again (a page reloaded under it, as the phone's lock reloads it): the same share, until settled.
    assertEquals(share.getString("id"), JSONObject(s.bridge.takeShare()).getString("id"))
    s.bridge.shareTaken(share.getString("id"))
    assertEquals("", s.bridge.takeShare())
    // Nothing at all to share: no share.
    s.intent(Intent(Intent.ACTION_SEND))
    Shell.idle()
    assertEquals("", s.bridge.takeShare())
  }

  @Test fun aSharedFileIsCopiedInWithItsNameAndTypeAndHandedOverByPath() {
    val s = Shell()
    val uri = Uri.parse("content://com.other.app/files/42")
    val resolver = shadowOf(app.contentResolver)
    resolver.registerInputStream(uri, ByteArrayInputStream("hello".toByteArray()))
    val names = RoboCursor().apply {
      setColumnNames(listOf(OpenableColumns.DISPLAY_NAME))
      setResults(arrayOf(arrayOf<Any?>("Привет.txt")))
    }
    resolver.setCursor(uri, names)
    s.intent(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_STREAM, uri))
    val share = takeShare(s)
    val file = share.getJSONArray("files").getJSONObject(0)
    assertEquals("Привет.txt", file.getString("name"))
    assertEquals("text/plain", file.getString("mime"))
    assertEquals(5, file.getLong("size"))
    // Where Tauri's app_cache_dir puts it, for files.rs file_adopt to find; no picture of a text file.
    val copy = java.io.File(file.getString("path"))
    assertEquals("hello", copy.readText())
    assertEquals(java.io.File(app.cacheDir, ShareInbox.INCOMING_DIR), copy.parentFile!!.parentFile)
    assertFalse(file.has("preview") || file.has("thumb"))
    s.bridge.shareDiscard(share.getString("id"))
    assertFalse(copy.exists())
    assertEquals("", s.bridge.takeShare())
  }

  @Test fun manyFilesOrOnlyAClipAreTakenTheirTypesGuessedFromTheName() {
    val s = Shell()
    shadowOf(MimeTypeMap.getSingleton()).addExtensionMimeTypeMapping("png", "image/png")
    val a = Uri.parse("content://com.other.app/a.png")
    val b = Uri.parse("content://com.other.app/b")
    shadowOf(app.contentResolver).registerInputStream(a, ByteArrayInputStream(byteArrayOf(1, 2)))
    shadowOf(app.contentResolver).registerInputStream(b, ByteArrayInputStream(byteArrayOf(3)))
    s.intent(Intent(Intent.ACTION_SEND_MULTIPLE).setType("*/*").putParcelableArrayListExtra(Intent.EXTRA_STREAM, arrayListOf(a, b)))
    val many = takeShare(s)
    val files = many.getJSONArray("files")
    s.bridge.shareTaken(many.getString("id"))
    assertEquals(2, files.length())
    assertEquals("a.png", files.getJSONObject(0).getString("name"))
    assertEquals("image/png", files.getJSONObject(0).getString("mime"))
    assertEquals("b", files.getJSONObject(1).getString("name"))
    // A sender that puts its file in the ClipData only; the intent's one type stands in.
    val c = Uri.parse("content://com.other.app/c")
    shadowOf(app.contentResolver).registerInputStream(c, ByteArrayInputStream(byteArrayOf(4)))
    val clip = Intent(Intent.ACTION_SEND).setType("image/jpeg")
    clip.clipData = ClipData.newRawUri("c", c)
    s.intent(clip)
    val f = takeShare(s).getJSONArray("files").getJSONObject(0)
    assertEquals("image/jpeg", f.getString("mime"))
  }

  @Test fun aNewerShareReplacesOneThePageNeverTook() {
    val s = Shell()
    val a = Uri.parse("content://com.other.app/one")
    shadowOf(app.contentResolver).registerInputStream(a, ByteArrayInputStream(byteArrayOf(1)))
    s.intent(Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_STREAM, a))
    Shell.waitFor("the first share") { s.page.calls("__anotherShare").size == 1 }
    s.intent(Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_TEXT, "second"))
    Shell.waitFor("the second share") { s.page.calls("__anotherShare").size == 2 }
    val second = JSONObject(s.bridge.takeShare())
    assertEquals("second", second.getString("text"))
    s.bridge.shareDiscard(second.getString("id"))
    assertEquals("", s.bridge.takeShare())
  }

  @Test fun aStreamThatCannotBeReadIsSkippedNotFatal() {
    val s = Shell()
    // No stream behind this URI: the provider will not open it, its name and type cannot be had.
    s.intent(Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_TEXT, "t").putExtra(Intent.EXTRA_STREAM, Uri.parse("content://gone.app/x")))
    val share = takeShare(s)
    assertEquals(1, share.getInt("skipped"))
    assertEquals(0, share.getJSONArray("files").length())
  }

  // -- calls ------------------------------------------------------------------------

  private val key = CallCoordinator.ringKey("ann@x", "bob@x")

  private fun ring(video: Boolean = false) =
    CallsShell.get(app).coordinator.backendEvent("Incoming", "ann@x", "s1", "bob@x", video)

  private fun answerIntent(video: Boolean = false) = CallNotifier.answerIntent(app, CallCoordinator.Ringing(key, "ann@x", "bob@x", video, "s1"))

  @Test fun answerAsksForTheMicrophoneThenAnswersEvenIfRefused() {
    NativeFake.reply = { m, method, _ -> if (m == "storage" && method == "status") "{\"ok\":\"call\"}" else "{\"ok\":null}" }
    val s = Shell()
    ring(video = true)
    s.intent(answerIntent(video = true))
    val asked = shadowOf(s.activity).lastRequestedPermission
    assertEquals(setOf(Manifest.permission.RECORD_AUDIO, Manifest.permission.CAMERA), asked.requestedPermissions.toSet())
    assertTrue(NativeFake.requests.none { it.startsWith("calls accept") })
    s.activity.onRequestPermissionsResult(asked.requestCode, asked.requestedPermissions, IntArray(asked.requestedPermissions.size) { PackageManager.PERMISSION_DENIED })
    Shell.waitFor("the accept") { NativeFake.requests.any { it.startsWith("calls accept") } }
    // Shown over the lock screen while the call is up (the tier closed), back to normal once none is left.
    Shell.waitFor("over the lock screen") {
      shadowOf(Looper.getMainLooper()).idle()
      shadowOf(s.activity).showWhenLocked
    }
    assertTrue(shadowOf(s.activity).turnScreenOn)
    CallsShell.get(app).coordinator.backendEvent("Ended", "ann@x", "s1", "", false)
    assertFalse(shadowOf(s.activity).showWhenLocked)
    assertFalse(shadowOf(s.activity).turnScreenOn)
  }

  @Test fun answerWithTheMicrophoneGrantedAnswersAtOnceAndOverTheLockScreenSaysSo() {
    shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
    shadowOf(app.getSystemService(KeyguardManager::class.java)).setKeyguardLocked(true)
    val s = Shell()
    ring()
    s.intent(answerIntent())
    Shell.waitFor("the accept") { NativeFake.requests.any { it.startsWith("calls accept") } }
    assertEquals(1, s.page.calls("__anotherOverLockScreen").size)
    // The coordinator opens the call on the page.
    // With the account (two of ours may share a sid), and as just answered: the page ends its other calls.
    assertEquals(listOf("""window.__anotherCallOpen && window.__anotherCallOpen("s1","ann@x",true)"""), s.page.calls("__anotherCallOpen"))
    assertEquals("s1", s.bridge.takeCallOpen())
    assertEquals("", s.bridge.takeCallOpen())
  }

  @Test fun answeredWithTheMessagesOpenTheWindowStaysBehindTheKeyguard() {
    // The page is the whole app; over a
    // locked phone only while the messages' tier is closed.
    shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
    var status = "unlocked"
    NativeFake.reply = { m, method, _ -> if (m == "storage" && method == "status") "{\"ok\":\"$status\"}" else "{\"ok\":null}" }
    val s = Shell()
    ring()
    s.intent(answerIntent())
    Shell.waitFor("the accept") { NativeFake.requests.any { it.startsWith("calls accept") } }
    Shell.waitFor("the status asked") { NativeFake.requests.contains("storage status {}") }
    Shell.waitFor("off the lock screen") {
      shadowOf(Looper.getMainLooper()).idle()
      !shadowOf(s.activity).showWhenLocked
    }
    assertFalse(shadowOf(s.activity).turnScreenOn)
    // the tier closed since (the call answered, then the phone locked and
    // the tier closed): the screen going off asks again, and it may show
    status = "call"
    NativeFake.requests.clear()
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_OFF))
    Shell.waitFor("over the lock screen") {
      shadowOf(Looper.getMainLooper()).idle()
      shadowOf(s.activity).showWhenLocked
    }
  }

  @Test fun answeredOnAPlaintextStoreTheWindowStaysBehindTheKeyguard() {
    // A plaintext (or unsplit, opened)
    // store is the whole app; only `call` and `locked` are closed.
    shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
    NativeFake.reply = { m, method, _ -> if (m == "storage" && method == "status") "{\"ok\":\"plaintext\"}" else "{\"ok\":null}" }
    val s = Shell()
    ring()
    s.intent(answerIntent())
    Shell.waitFor("the status asked") { NativeFake.requests.contains("storage status {}") }
    Shell.waitFor("off the lock screen") {
      shadowOf(Looper.getMainLooper()).idle()
      !shadowOf(s.activity).showWhenLocked
    }
  }

  @Test fun answeredBeforeTheStoreOpenedTheWindowLeavesTheKeyguardOnceTheGateOpensIt() {
    // No backend yet at the Answer (an error), then the gate opens the
    // unsplit store with K1: asked again while the call is up over the lock.
    shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
    var status = "{\"error\":\"backend is not running\"}"
    NativeFake.reply = { m, method, _ -> if (m == "storage" && method == "status") status else "{\"ok\":null}" }
    val s = Shell()
    ring()
    s.intent(answerIntent())
    Shell.waitFor("over the lock screen") {
      shadowOf(Looper.getMainLooper()).idle()
      shadowOf(s.activity).showWhenLocked
    }
    status = "{\"ok\":\"unlocked\"}"
    Shell.waitFor("off the lock screen") {
      shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofSeconds(3))
      !shadowOf(s.activity).showWhenLocked
    }
    // left alone once off it: no more asking
    NativeFake.requests.clear()
    shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofSeconds(10))
    Thread.sleep(50)
    assertTrue(NativeFake.requests.none { it == "storage status {}" })
  }

  @Test fun answerPutsNothingOverTheKeyguardBeforeTheStoreSaysItsTierIsClosed() {
    // N-1: not at once -- the page is the whole app, and the tier may be open.
    shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
    val asked = java.util.concurrent.CountDownLatch(1)
    val answer = java.util.concurrent.CountDownLatch(1)
    NativeFake.reply = { m, method, _ ->
      if (m == "storage" && method == "status") {
        asked.countDown()
        answer.await(10, java.util.concurrent.TimeUnit.SECONDS)
        "{\"ok\":\"unlocked\"}"
      } else "{\"ok\":null}"
    }
    val s = Shell()
    ring()
    s.intent(answerIntent())
    assertTrue(asked.await(10, java.util.concurrent.TimeUnit.SECONDS))
    shadowOf(Looper.getMainLooper()).idle()
    assertFalse(shadowOf(s.activity).showWhenLocked)
    assertFalse(shadowOf(s.activity).turnScreenOn)
    answer.countDown()
    DeviceLock.drain()
    shadowOf(Looper.getMainLooper()).idle()
    assertFalse(shadowOf(s.activity).showWhenLocked)
  }

  @Test fun noAnswerFromTheStoreKeepsTheWindowBehindTheKeyguardAndAsksAgain() {
    // N-1: a backend up but silent (busy past the wait, an error) is not a closed tier.
    shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
    var status = "{\"error\":\"the backend did not answer storage status\"}"
    NativeFake.reply = { m, method, _ -> if (m == "storage" && method == "status") status else "{\"ok\":null}" }
    val s = Shell()
    ring()
    s.intent(answerIntent())
    Shell.waitFor("asked again") {
      shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofSeconds(3))
      NativeFake.requests.count { it == "storage status {}" } >= 2
    }
    assertFalse(shadowOf(s.activity).showWhenLocked)
    // the store answers at last: closed, over the keyguard for the call
    status = "{\"ok\":\"call\"}"
    Shell.waitFor("over the lock screen") {
      shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofSeconds(3))
      shadowOf(s.activity).showWhenLocked
    }
    // over the keyguard, the window there: no answer takes it off again
    status = "{\"ok\":null}"
    app.sendBroadcast(Intent(Intent.ACTION_SCREEN_OFF))
    Shell.waitFor("off the lock screen") {
      shadowOf(Looper.getMainLooper()).idle()
      !shadowOf(s.activity).showWhenLocked
    }
  }

  @Test fun overTheKeyguardTheStoresOwnWordIsWaitedForNotPolled() {
    // One re-ask for a cold
    // start's race, then nothing until the store says something
    // (`storage <Unlocked>`, forwarded by native_calls.rs).
    shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
    var status = "call"
    NativeFake.reply = { m, method, _ -> if (m == "storage" && method == "status") "{\"ok\":\"$status\"}" else "{\"ok\":null}" }
    val s = Shell()
    ring()
    s.intent(answerIntent())
    Shell.waitFor("the status asked, and once more") {
      shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofSeconds(3))
      NativeFake.requests.count { it == "storage status {}" } >= 2
    }
    assertTrue(shadowOf(s.activity).showWhenLocked)
    Thread.sleep(50)
    NativeFake.requests.clear()
    shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofSeconds(10))
    Thread.sleep(50)
    assertTrue(NativeFake.requests.none { it == "storage status {}" })
    // The gate opened the messages: the store says so, the window leaves the keyguard.
    status = "unlocked"
    NativeCalls.onCallEvent("storage.Unlocked", """{"tier":"main"}""")
    Shell.waitFor("off the lock screen") {
      shadowOf(Looper.getMainLooper()).idle()
      !shadowOf(s.activity).showWhenLocked
    }
    // Not over the keyguard: the store's word asks nothing.
    NativeFake.requests.clear()
    NativeCalls.onCallEvent("storage.Locked", """{"reason":"main"}""")
    shadowOf(Looper.getMainLooper()).idle()
    Thread.sleep(50)
    assertTrue(NativeFake.requests.none { it == "storage status {}" })
  }

  @Test fun overTheKeyguardTheStatusIsAskedAgainOnlyWhileACallIsUp() {
    shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
    NativeFake.reply = { m, method, _ -> if (m == "storage" && method == "status") "{\"ok\":\"call\"}" else "{\"ok\":null}" }
    val s = Shell()
    ring()
    s.intent(answerIntent())
    Shell.waitFor("the status asked") { NativeFake.requests.contains("storage status {}") }
    Shell.waitFor("asked again") {
      shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofSeconds(3))
      NativeFake.requests.count { it == "storage status {}" } >= 2
    }
    assertTrue(shadowOf(s.activity).showWhenLocked)
    CallsShell.get(app).coordinator.backendEvent("Ended", "ann@x", "s1", "", false)
    assertFalse(shadowOf(s.activity).showWhenLocked)
    Thread.sleep(50)
    NativeFake.requests.clear()
    shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofSeconds(10))
    Thread.sleep(50)
    assertTrue(NativeFake.requests.none { it == "storage status {}" })
  }

  @Test fun answerAfterTheSystemAnsweredShowsTheCallOverTheLockScreenWithoutASecondAccept() {
    // r14: a headset's, a car's or a watch's Answer (Telecom's onAnswer) hands
    // the call to MainActivity as the notification's Answer does.
    shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
    shadowOf(app.getSystemService(KeyguardManager::class.java)).setKeyguardLocked(true)
    NativeFake.reply = { m, method, _ -> if (m == "storage" && method == "status") "{\"ok\":\"call\"}" else "{\"ok\":null}" }
    val s = Shell()
    ring()
    CallsShell.get(app).coordinator.systemAnswer(key)
    Shell.waitFor("the accept") { NativeFake.requests.any { it.startsWith("calls accept") } }
    s.page.calls("__anotherCallOpen")
    s.bridge.takeCallOpen()
    s.intent(answerIntent())
    Shell.waitFor("over the lock screen") {
      shadowOf(Looper.getMainLooper()).idle()
      shadowOf(s.activity).showWhenLocked
    }
    assertTrue(shadowOf(s.activity).turnScreenOn)
    assertEquals(1, s.page.calls("__anotherOverLockScreen").size)
    assertEquals("s1", s.bridge.takeCallOpen())
    Thread.sleep(50)
    assertEquals(1, NativeFake.requests.count { it.startsWith("calls accept") })
  }

  @Test fun answerForACallNoLongerRingingOrWithoutAKeyDoesNothing() {
    val s = Shell()
    s.intent(answerIntent())
    s.intent(ShellIntents.stamp(app, Intent(CallNotifier.ACTION_ANSWER)))
    assertNull(shadowOf(s.activity).lastRequestedPermission)
    assertFalse(shadowOf(s.activity).showWhenLocked)
  }

  @Test fun theOngoingCallsNotificationOpensTheCall() {
    val s = Shell()
    s.intent(ShellIntents.stamp(app, Intent(CallNotifier.ACTION_OPEN_CALL).putExtra(CallNotifier.EXTRA_SID, "s7")))
    assertEquals(1, s.page.calls("__anotherCallOpen").size)
    assertEquals("s7", s.bridge.takeCallOpen())
    // The account rides along, and a tap on the ongoing notice only shows the call.
    s.intent(ShellIntents.stamp(app, Intent(CallNotifier.ACTION_OPEN_CALL).putExtra(CallNotifier.EXTRA_SID, "s7").putExtra(CallNotifier.EXTRA_ACC, "bob@x")))
    assertEquals("""{"acc":"bob@x","sid":"s7","answered":false}""", s.bridge.takeCallOpenFull())
    assertEquals("", s.bridge.takeCallOpenFull())
    s.intent(ShellIntents.stamp(app, Intent(CallNotifier.ACTION_OPEN_CALL)))
    assertEquals("", s.bridge.takeCallOpen())
  }

  @Test fun thePagesCallPermissionsAreAnsweredAsTheDialogSays() {
    val s = Shell()
    s.bridge.requestCallPermissions(true)
    val asked = shadowOf(s.activity).lastRequestedPermission
    assertEquals(setOf(Manifest.permission.RECORD_AUDIO, Manifest.permission.CAMERA), asked.requestedPermissions.toSet())
    s.activity.onRequestPermissionsResult(asked.requestCode, asked.requestedPermissions, IntArray(asked.requestedPermissions.size) { PackageManager.PERMISSION_GRANTED })
    assertEquals(listOf("window.__anotherCallPermission && window.__anotherCallPermission(true)"), s.page.calls("__anotherCallPermission"))
    // Granted already: answered at once, no dialog.
    shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
    s.bridge.requestCallPermissions(false)
    assertEquals("window.__anotherCallPermission && window.__anotherCallPermission(true)", s.page.calls("__anotherCallPermission").last())
    assertSame(asked, shadowOf(s.activity).lastRequestedPermission)
  }

  @Test fun aSecondAskWhileTheDialogIsUpIsNeverTakenForAGrant() {
    val s = Shell()
    s.bridge.requestCallPermissions(false)
    // The platform cancels a request made while one is in flight, with empty
    // results: the first ask is answered refused, and so is the second.
    s.bridge.requestCallPermissions(true)
    assertEquals(
      listOf(
        "window.__anotherCallPermission && window.__anotherCallPermission(false)",
        "window.__anotherCallPermission && window.__anotherCallPermission(false)",
      ),
      s.page.calls("__anotherCallPermission"),
    )
  }

  @Test fun theAudioRouteGoesToThePage() {
    val s = Shell()
    // No speaker among the devices: the route stays the earpiece, and the page hears it.
    assertEquals("earpiece", s.bridge.callSpeaker(true))
    assertEquals("earpiece", s.bridge.callAudioRoute())
    assertEquals(listOf("""window.__anotherCallAudioRoute && window.__anotherCallAudioRoute("earpiece",["earpiece"])"""), s.page.calls("__anotherCallAudioRoute"))
    // The page answered a call itself: the ringing is over.
    ring()
    s.bridge.callAccepted("s1")
    assertNull(CallsShell.get(app).coordinator.ringing(key))
  }

  // -- location ---------------------------------------------------------------------

  private val lm get() = app.getSystemService(LocationManager::class.java)

  private fun fix(lat: Double, lon: Double, accuracy: Float?) = Location(LocationManager.FUSED_PROVIDER).apply {
    latitude = lat
    longitude = lon
    if (accuracy != null) this.accuracy = accuracy
    time = System.currentTimeMillis()
    elapsedRealtimeNanos = android.os.SystemClock.elapsedRealtimeNanos()
  }

  @Test fun locateAsksForThePermissionAndRefusedSaysDenied() {
    val s = Shell()
    s.bridge.locate()
    Shell.idle()
    val asked = shadowOf(s.activity).lastRequestedPermission
    assertEquals(setOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION), asked.requestedPermissions.toSet())
    s.activity.onRequestPermissionsResult(asked.requestCode, asked.requestedPermissions, intArrayOf(PackageManager.PERMISSION_DENIED, PackageManager.PERMISSION_DENIED))
    assertEquals(listOf("""window.__anotherLocation && window.__anotherLocation({"error":"denied"})"""), s.page.calls("__anotherLocation"))
  }

  @Test fun locateWithApproximateGrantedTakesAFixFromTheFirstEnabledProvider() {
    val s = Shell()
    shadowOf(lm).setLocationEnabled(true)
    shadowOf(lm).setProviderEnabled(LocationManager.FUSED_PROVIDER, false)
    shadowOf(lm).setProviderEnabled(LocationManager.GPS_PROVIDER, true)
    s.activity.locate()
    val asked = shadowOf(s.activity).lastRequestedPermission
    shadowOf(app).grantPermissions(Manifest.permission.ACCESS_COARSE_LOCATION)
    s.activity.onRequestPermissionsResult(asked.requestCode, asked.requestedPermissions, intArrayOf(PackageManager.PERMISSION_DENIED, PackageManager.PERMISSION_GRANTED))
    shadowOf(lm).simulateLocation(LocationManager.GPS_PROVIDER, fix(59.43, 24.75, 12f))
    Shell.idle()
    val answer = JSONObject(s.page.calls("__anotherLocation").last().substringAfter("__anotherLocation(").removeSuffix(")"))
    assertEquals(59.43, answer.getDouble("lat"), 1e-9)
    assertEquals(24.75, answer.getDouble("lon"), 1e-9)
    assertEquals(12.0, answer.getDouble("accuracy"), 1e-6)
  }

  @Test fun aSecondLocateWhileTheDialogIsUpIsAnsweredRefused() {
    val s = Shell()
    // The first replaced, the second cancelled by the platform.
    s.activity.locate()
    s.activity.locate()
    assertEquals(2, s.page.calls("__anotherLocation").count { it.contains("denied") })
  }

  @Test fun locateWithEveryProviderOffSaysOff() {
    shadowOf(app).grantPermissions(Manifest.permission.ACCESS_FINE_LOCATION)
    val s = Shell()
    for (p in listOf(LocationManager.FUSED_PROVIDER, LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)) shadowOf(lm).setProviderEnabled(p, false)
    s.activity.locate()
    assertEquals(listOf("""window.__anotherLocation && window.__anotherLocation({"error":"off"})"""), s.page.calls("__anotherLocation"))
  }

  @Test fun aFixWithoutAccuracySaysNoneOfIt() {
    shadowOf(app).grantPermissions(Manifest.permission.ACCESS_FINE_LOCATION)
    val s = Shell()
    shadowOf(lm).setLocationEnabled(true)
    shadowOf(lm).setProviderEnabled(LocationManager.FUSED_PROVIDER, true)
    s.activity.locate()
    shadowOf(lm).simulateLocation(LocationManager.FUSED_PROVIDER, fix(1.0, 2.0, null))
    Shell.idle()
    val answer = JSONObject(s.page.calls("__anotherLocation").last().substringAfter("__anotherLocation(").removeSuffix(")"))
    assertEquals(0.0, answer.getDouble("accuracy"), 0.0)
  }

  // -- the renderer ------------------------------------------------------------------

  private class WryClient : WebViewClient()

  private fun gone(crashed: Boolean) = object : RenderProcessGoneDetail() {
    override fun didCrash() = crashed
    override fun rendererPriorityAtExit() = 0
  }

  @Test fun aDeadRendererRecreatesTheWindowAndOneThatKeepsDyingShowsTheShellsOwnScreen() {
    val s = Shell(client = WryClient())
    val first = s.activity
    val guard = s.page.webViewClient
    assertTrue(guard is RendererGuard)
    for (i in 1..RendererGuard.Policy.MAX) {
      assertTrue(guard.onRenderProcessGone(s.page, gone(crashed = i % 2 == 0)))
      Shell.idle()
      assertFalse(first.isFinishing)
    }
    // The dead page is out of the window.
    assertNull(s.page.parent)
    assertTrue(guard.onRenderProcessGone(s.page, gone(crashed = true)))
    Shell.idle()
    // Not finished: the window's end would end the Tauri app and the process,
    // the backend and any call with it, and close the messages (the task's end).
    assertFalse(first.isFinishing)
    val stuck = cover(first)!!
    assertTrue(texts(stuck).contains(first.getString(R.string.window_stuck)))
    // Retry counts afresh and builds the window again.
    buttons(stuck).single().performClick()
    Shell.idle()
    assertNull(cover(first))
    assertTrue(guard.onRenderProcessGone(s.page, gone(crashed = true)))
    Shell.idle()
    assertNull("recovered again after Retry", cover(first))
  }

  @Test fun aNoticeTappedBeforeThePageWasUpOutlivesAWindowRebuiltForADeadRenderer() {
    // The tap brings the window up; its renderer dies before the page asks.
    val c = Robolectric.buildActivity(MainActivity::class.java, openChat("ann@x", "bob@x")).setup()
    val saved = android.os.Bundle()
    c.saveInstanceState(saved).pause().stop().destroy()
    // The window rebuilt (recreate: its saved state, the intent not taken again).
    val again = Robolectric.buildActivity(MainActivity::class.java, openChat("ann@x", "bob@x")).setup(saved)
    val page = PageView(again.get())
    again.get().setContentView(page)
    again.get().onWebViewCreate(page)
    Shell.idle()
    val bridge = shadowOf(page).getJavascriptInterface("AndroidShell") as MainActivity.ShellBridge
    assertEquals("""{"acc":"ann@x","jid":"bob@x"}""", bridge.takeActivation())
    assertEquals("", bridge.takeActivation())
  }

  // -- the page's start (BootWatch) ---------------------------------------------------

  private fun cover(a: MainActivity): android.view.ViewGroup? =
    a.findViewById<android.view.ViewGroup>(android.R.id.content).findViewWithTag(BootCover.TAG)

  private fun all(v: View): List<View> =
    if (v is android.view.ViewGroup) listOf(v) + (0 until v.childCount).flatMap { all(v.getChildAt(it)) } else listOf(v)

  private fun texts(v: View) = all(v).filter { it is android.widget.TextView && it !is android.widget.Button }.map { (it as android.widget.TextView).text.toString() }

  private fun buttons(v: View) = all(v).filterIsInstance<android.widget.Button>()

  private fun later(seconds: Long) = shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofSeconds(seconds))

  private fun bootLines() = NativeFake.logs.filter { it.contains("boot watch") }

  /** The main looper on, a second at a time, until [done] or [max] seconds. */
  private fun until(max: Long, done: () -> Boolean) {
    var n = 0L
    while (!done() && n++ < max) later(1)
  }

  /** From a resume to the shell's act on a page out of reach: the first look, then looks for the whole grace. */
  private val actWithin = (BootWatch.FIRST_ASK_MS + BootWatch.GRACE_MS + BootWatch.AGAIN_MS + 2 * BootWatch.ANSWER_MS) / 1000

  @Test fun aPageThatNeverComesUpBehindATappedNoticeIsReloadedNotLeftBlack() {
    // 2026-12-17: the notice's tap brought the window to the front and the page never came up.
    val s = Shell(openChat("ann@x", "bob@x"))
    s.page.silent = true
    // Something alive over the window meanwhile, not its bare colour.
    assertNotNull(cover(s.activity))
    later(BootWatch.FIRST_ASK_MS / 1000)
    assertTrue(s.page.scripts.contains(BootWatch.ASK))
    // Not at the first silence: a cold start's page may be busy.
    later(BootWatch.ANSWER_MS / 1000)
    assertTrue(s.page.loads.isEmpty())
    until(actWithin) { s.page.loads.isNotEmpty() }
    assertEquals(listOf(MainActivity.APP_URL), s.page.loads)
    ShellLog.drain()
    assertEquals(1, bootLines().size)
    assertTrue(bootLines().single().contains("no answer"))
    // The chat still waits for the page that comes up.
    assertEquals("""{"acc":"ann@x","jid":"bob@x"}""", s.bridge.takeActivation())
  }

  @Test fun aStartingPageIsLeftToItsStartAndAReadyOneAlone() {
    val s = Shell()
    s.page.boot = "\"boot:transport\""
    later(BootWatch.FIRST_ASK_MS / 1000)
    assertTrue(s.page.loads.isEmpty())
    // Drawn: the cover goes.
    s.bridge.bootPhase("shell")
    Shell.idle()
    assertNull(cover(s.activity))
    s.page.boot = "\"ready\""
    later(BootWatch.AGAIN_MS / 1000)
    later(120)
    assertTrue(s.page.loads.isEmpty())
    assertTrue(bootLines().isEmpty())
  }

  @Test fun thePagesSplashPaintedTakesTheCoverOneSpinnerAtATime() {
    // forge #263: index.html's spinner and the cover's, both on screen.
    val s = Shell()
    assertNotNull(cover(s.activity))
    s.bridge.bootPhase("script")
    Shell.idle()
    assertNotNull(cover(s.activity))
    s.bridge.bootPhase("splash")
    Shell.idle()
    assertNull(cover(s.activity))
  }

  @Test fun aPageWithoutTheAppIsLoadedAgainAndAfterThreeTriesTheShellSaysSo() {
    val s = Shell()
    s.page.boot = "null"
    repeat(BootWatch.Policy.MAX) {
      until(actWithin) { s.page.loads.size > it }
      assertEquals("try ${it + 1}", it + 1, s.page.loads.size)
    }
    until(actWithin) { cover(s.activity)?.let { c -> texts(c).isNotEmpty() } == true }
    assertEquals(BootWatch.Policy.MAX, s.page.loads.size)
    val stuck = cover(s.activity)!!
    assertTrue(texts(stuck).contains(s.activity.getString(R.string.window_stuck)))
    assertFalse(s.activity.isFinishing)
    // No more looks once given up.
    val asked = s.page.scripts.count { it == BootWatch.ASK }
    later(120)
    assertEquals(asked, s.page.scripts.count { it == BootWatch.ASK })
  }

  @Test fun noLookWhileTheWindowIsAway() {
    val s = Shell()
    s.page.silent = true
    s.controller.pause()
    later(60)
    assertTrue(s.page.loads.isEmpty())
    assertFalse(s.page.scripts.contains(BootWatch.ASK))
  }
}
