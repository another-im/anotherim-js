package im.another.messenger

import android.Manifest
import android.app.KeyguardManager
import android.app.NotificationManager
import android.content.ComponentName
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.Uri
import android.os.PowerManager
import android.provider.Settings
import android.view.WindowManager
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.File
import java.security.KeyStoreException
import java.util.Base64

/*
 * What the page asks of the shell through `AndroidShell` (MainActivity's
 * ShellBridge), each answered as the page (ui/src/state) expects: notices, push,
 * calls, screenshots, the two keys, the background path, the log, Save,
 * Share and Open of files, links. The backend behind the requests is
 * NativeFake; the Keystore the fake one.
 */
@RunWith(RobolectricTestRunner::class)
class ShellBridgeTest {
  private val app get() = Robo.app
  private lateinit var s: Shell
  private val bridge get() = s.bridge

  @Before fun setUp() {
    Robo.reset()
    Robo.grantNotifications()
    FakeAndroidKeyStore.install()
    // No secure lock screen: K2 is a plain key and no prompt is shown.
    FakeAndroidKeyStore.canBind = false
    DeviceUnlock.sealer = DeviceUnlock.KeystoreSealer
    PresenceUnlock.sealer = PresenceUnlock.KeystoreSealer
    s = Shell()
  }

  @After fun tearDown() {
    PresenceCheck.askerFor = { PresenceCheck.SystemAsker(it) }
    DeviceUnlock.forget(app)
    PresenceUnlock.forget(app)
    FakeAndroidKeyStore.uninstall()
  }

  private fun answers(name: String) = s.page.calls(name).map { it.substringAfter("$name(").removeSuffix(")") }

  // -- notices ------------------------------------------------------------------

  @Test fun theNoticesThePagePostsAndWithdraws() {
    assertTrue(bridge.notificationsAllowed())
    bridge.notify("ann@x\u001fbob@x", "Bob", "hi", "ann@x", "bob@x", 1, "", false, true, "", "", "", 0.0)
    val n = Robo.notices().values.single()
    assertEquals(ShellNotifications.QUIET_CHANNEL, n.channelId)
    bridge.notifyLocked("ann@x\u001fcid@x", "Cid", "2 new messages", "ann@x", "cid@x", 2, false, false, "", 0.0)
    assertEquals(3, Robo.notices().size) // two chats and their summary
    bridge.withdraw("ann@x\u001fbob@x")
    bridge.withdraw("ann@x\u001fcid@x")
    assertTrue(Robo.notices().isEmpty())
  }

  @Test fun aNoticesStampAndPictureAndTheRecentChatsReachTheirPlaces() {
    // The message's id for Mark as read, the picture for the chat's person.
    bridge.notify("ann@x\u001fbob@x", "Bob", "hi", "ann@x", "bob@x", 1, "", false, false, "", "m1761900000123456", ChatShortcutsTest.PNG, 0.0)
    val n = Robo.notices().values.single()
    assertEquals(listOf(NoticeWords.English.reply(), NoticeWords.English.markRead()), n.actions.map { it.title.toString() })
    assertEquals("m1761900000123456", ChatNotices.fromJson(n.extras.getString("im.another.messenger.notice"))!!.row)
    assertNotNull(ChatShortcuts.picture("ann@x\u001fbob@x"))
    // No message id: no Mark as read.
    bridge.notify("ann@x\u001fcid@x", "Cid", "yo", "ann@x", "cid@x", 1, "", false, false, "", "", "", 0.0)
    val cid = Robo.chat("ann@x\u001fcid@x")!!
    assertEquals(listOf(NoticeWords.English.reply()), cid.actions.map { it.title.toString() })
    bridge.chatShortcuts("""[{"acc":"ann@x","jid":"mira@x","name":"Mira","avatar":""}]""")
    assertTrue(androidx.core.content.pm.ShortcutManagerCompat.getDynamicShortcuts(app).any { it.id == ChatShortcuts.idOf("ann@x\u001fmira@x") })
  }

  @Test fun askingForNoticesIsTheSystemsDialogAnsweredToThePage() {
    Robo.denyNotifications()
    bridge.requestNotifications()
    Shell.idle()
    val asked = shadowOf(s.activity).lastRequestedPermission
    assertEquals(listOf(Manifest.permission.POST_NOTIFICATIONS), asked.requestedPermissions.toList())
    s.activity.onRequestPermissionsResult(asked.requestCode, asked.requestedPermissions, intArrayOf(PackageManager.PERMISSION_GRANTED))
    assertEquals(listOf("true"), answers("__anotherNotificationPermission"))
  }

  @Config(sdk = [32])
  @Test fun beforeAndroid13NoticesNeedNoDialog() {
    bridge.requestNotifications()
    assertEquals(listOf("true"), answers("__anotherNotificationPermission"))
  }

  // -- the network ------------------------------------------------------------------

  @Test fun thePageIsToldWhetherTheShellSaysTheNetworkItself() {
    // The activity registered NetworkWatch's callback: the page's WebView
    // does not say online/offline as a second sender (state/shell.ts).
    assertTrue(NetworkWatch.watching)
    assertTrue(bridge.networkWatched())
    // No callback (too many, the permission missing): the page's word is the one.
    Robo.setStatic(NetworkWatch::class.java, "watching", false)
    assertFalse(bridge.networkWatched())
  }

  // -- the clock --------------------------------------------------------------------

  @Test fun thePageIsToldTheSystemsClock() {
    // Settings' "Use 24-hour format", which every time the page writes follows (views/format.ts).
    Settings.System.putString(app.contentResolver, Settings.System.TIME_12_24, "24")
    assertEquals("h23", bridge.hourCycle())
    Settings.System.putString(app.contentResolver, Settings.System.TIME_12_24, "12")
    assertEquals("h12", bridge.hourCycle())
  }

  // -- push -----------------------------------------------------------------------

  @Test fun pushWithNoDistributorSaysSoAndTheKeysMapAndMutesReachTheirPlaces() {
    val status = JSONObject(bridge.pushStatus())
    assertFalse(status.getBoolean("available"))
    assertEquals("ENVELOPE", status.getString("envelope_key"))
    bridge.pushRegister("VAPID")
    Shell.waitFor("the registration's answer") { answers("__anotherPushEndpoint").isNotEmpty() }
    assertEquals("no UnifiedPush distributor is installed", JSONObject(answers("__anotherPushEndpoint")[0]).getString("error"))
    bridge.pushMap("tag1", "ann@x")
    assertEquals(listOf("tag1=ann@x"), NativeFake.maps)
    // The page's registration kept for a new token (PushTargets); the tag forgotten with it.
    bridge.pushRegistered("""{"acc":"ann@x","service":"push.x","node":"n1","options":{},"muteLists":false,"tag":"tag1","via":"unifiedpush"}""")
    assertEquals(listOf("n1"), PushTargets.all(app).map { it.node })
    // Withdrawn by the page: not declared again from here, the tag still the account's.
    bridge.pushWithdrawn("ann@x")
    assertTrue(PushTargets.all(app).isEmpty())
    assertEquals(listOf("tag1=ann@x"), NativeFake.maps)
    bridge.pushRegistered("""{"acc":"ann@x","service":"push.x","node":"n1","options":{},"muteLists":false,"tag":"tag1","via":"unifiedpush"}""")
    bridge.pushMap("tag1", "")
    assertTrue(PushTargets.all(app).isEmpty())
    // A chat muted outright loses its notice; one muted with mentions on keeps it.
    bridge.notify("ann@x\u001fbob@x", "Bob", "hi", "ann@x", "bob@x", 1, "", false, false, "", "", "", 0.0)
    bridge.notify("ann@x\u001froom@muc.x", "Room", "yo", "ann@x", "room@muc.x", 1, "m", false, false, "", "", "", 0.0)
    bridge.pushMutes("ann@x", """[{"jid":"bob@x","until":"forever"},{"jid":"room@muc.x","until":"forever","mentions":true}]""")
    assertEquals(PushMutes.Decision.DROP, PushMutes.decide(app, "ann@x", "bob@x", false))
    // The account's name for its senderless push notice (AccountNames, issue #282).
    bridge.accountName("ann@x", "Ann")
    assertEquals("Ann", AccountNames.of(app, "ann@x"))
    // (the group summary stays over the one left: Android takes a summary's children down with it)
    assertEquals(setOf<Any>(Pair(ChatNotices.key("ann@x\u001froom@muc.x"), NoticeIds.CHAT_ID)), Robo.notices().keys.filter { it is Pair<*, *> }.toSet())
    bridge.pushUnregister()
    Shell.waitFor("the unregister") { PushServiceImpl.fcmPrefs(app).all.isEmpty() }
  }

  // -- calls, screenshots ---------------------------------------------------------

  @Test fun screenshotProtectionIsTheWindowsSecureFlag() {
    bridge.setSecure(true)
    assertTrue(s.activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0)
    bridge.setSecure(false)
    assertEquals(0, s.activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE)
  }

  @Test fun aSecretIsCopiedAsSensitive() {
    bridge.copySensitive("ABCD-EFGH")
    org.robolectric.shadows.ShadowLooper.idleMainLooper()
    val board = app.getSystemService(android.content.ClipboardManager::class.java)
    assertEquals("ABCD-EFGH", board.primaryClip!!.getItemAt(0).text.toString())
    assertTrue(board.primaryClipDescription!!.extras.getBoolean("android.content.extra.IS_SENSITIVE"))
  }

  @Test fun aRecordingKeepsTheScreenOn() {
    bridge.keepScreenOn(true)
    assertTrue(s.activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON != 0)
    bridge.keepScreenOn(false)
    assertEquals(0, s.activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
  }

  @Test fun fullScreenCallsAreAskedOfTheSystem() {
    assertEquals(Robo.nm.canUseFullScreenIntent(), bridge.callsFullScreenAllowed())
    assertTrue(bridge.requestFullScreenCalls())
    assertEquals(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, shadowOf(app).nextStartedActivity.action)
  }

  // -- the two keys ------------------------------------------------------------------

  /** The backend: `storage info` says how the store is, `status` its state; the rest succeed. */
  private fun backend(info: String = """{"status":"unlocked","split":false,"slots":[]}""", status: String = "\"locked\"") {
    NativeFake.reply = { module, method, _ ->
      when ("$module $method") {
        "storage info" -> """{"ok":$info}"""
        "storage status" -> """{"ok":$status}"""
        else -> """{"ok":null}"""
      }
    }
  }

  private fun unlockAnswers(n: Int): List<String> {
    Shell.waitFor("$n answers") { answers("__anotherDeviceUnlock").size >= n }
    return answers("__anotherDeviceUnlock").map { JSONObject("{\"e\":$it}").getString("e") }
  }

  private fun sent(method: String) = NativeFake.requests.filter { it.startsWith("storage $method ") }.map { JSONObject(it.substringAfter("storage $method ")) }

  // -- "Is it you?" (confirmPresence; review13 APP-17, APP-18) --------------------

  /** `__anotherPresence(id, error)` answers as [id, error] pairs. */
  private fun presenceAnswers(n: Int): List<Pair<String, String>> {
    Shell.waitFor("$n presence answers") { answers("__anotherPresence").size >= n }
    return answers("__anotherPresence").map { val a = org.json.JSONArray("[$it]"); a.getString(0) to a.getString(1) }
  }

  @Test fun eachPresenceAnswerNamesTheQuestionItAnswers() {
    // No secure lock screen: nothing to ask, the answer is under the id asked.
    bridge.confirmPresence("p1", "Send encrypted history?", "To your device Laptop")
    assertEquals(listOf("p1" to PresenceCheck.NO_LOCK), presenceAnswers(1))

    shadowOf(app.getSystemService(KeyguardManager::class.java)).setIsDeviceSecure(true)
    val up = java.util.concurrent.CountDownLatch(1)
    val release = java.util.concurrent.CountDownLatch(1)
    val asked = mutableListOf<String>()
    PresenceCheck.askerFor = {
      PresenceCheck.Asker { title, _ ->
        synchronized(asked) { asked.add(title) }
        up.countDown()
        release.await(10, java.util.concurrent.TimeUnit.SECONDS)
        ""
      }
    }
    bridge.confirmPresence("p2", "first", "")
    assertTrue(up.await(10, java.util.concurrent.TimeUnit.SECONDS))
    // A second question while the prompt is up (a page reloaded under it) is
    // told so under its own id at once, and asks nothing.
    bridge.confirmPresence("p3", "second", "")
    assertEquals("p3" to "busy", presenceAnswers(2)[1])
    release.countDown()
    assertEquals("p2" to "", presenceAnswers(3)[2])
    assertEquals(listOf("first"), synchronized(asked) { asked.toList() })
  }

  @Test fun aPromptThatThrowsIsAnErrorAnswerNotADeadProcessAndTheNextOneAsks() {
    shadowOf(app.getSystemService(KeyguardManager::class.java)).setIsDeviceSecure(true)
    PresenceCheck.askerFor = { PresenceCheck.Asker { _, _ -> throw IllegalStateException("activity gone") } }
    bridge.confirmPresence("p1", "T", "")
    assertEquals("p1" to "error:activity gone", presenceAnswers(1)[0])
    // The slot is free again: the next question is asked, not told `busy`.
    PresenceCheck.askerFor = { PresenceCheck.Asker { _, _ -> PresenceUnlock.CANCELLED } }
    bridge.confirmPresence("p2", "T", "")
    assertEquals("p2" to PresenceUnlock.CANCELLED, presenceAnswers(2)[1])
  }

  @Test fun theDeviceKeyTurnedOnOpensTheStoreAndTurnedOffForgetsBoth() {
    backend()
    assertFalse(bridge.deviceUnlockSaved())
    bridge.deviceUnlock("on")
    assertEquals(listOf(""), unlockAnswers(1))
    assertTrue(bridge.deviceUnlockSaved())
    val k1 = sent("set_device_key").single().getString("key")
    assertTrue(bridge.deviceUnlockStrongBox())
    // `open`: the same key goes to the store.
    bridge.deviceUnlock("open")
    assertEquals("", unlockAnswers(2)[1])
    assertEquals(k1, sent("unlock").single().getString("key"))
    // `open-main` from locked: K1 and K2 together; K2 is the plain key here, no prompt.
    bridge.deviceUnlockPrompt("", "")
    bridge.deviceUnlock("open-main")
    assertEquals(UnlockFailure.GONE, unlockAnswers(3)[2])
    // The screen lock alone (forge #303): the same way in, the same answer.
    bridge.deviceUnlock("open-main-credential")
    assertEquals(UnlockFailure.GONE, unlockAnswers(4)[3])
    bridge.deviceUnlock("off")
    assertEquals("", unlockAnswers(5)[4])
    assertFalse(bridge.deviceUnlockSaved())
    assertEquals(1, sent("clear_device_key").size)
    bridge.deviceUnlock("open")
    assertEquals(DeviceUnlock.NO_KEY, unlockAnswers(6)[5])
    bridge.deviceUnlock("nonsense")
    assertEquals("unknown action nonsense", unlockAnswers(7)[6])
  }

  @Test fun aSplitStoreTakesK2ThroughThePromptsTextsAndOpensTheMainTier() {
    backend(info = """{"status":"unlocked","split":true}""")
    assertFalse(bridge.deviceUnlockHardware())
    bridge.deviceUnlockPrompt("Unlock", "your messages")
    bridge.deviceUnlock("on")
    assertEquals("", unlockAnswers(1)[0])
    val on = sent("set_device_key").single()
    assertTrue(on.has("mainKey"))
    assertTrue(PresenceUnlock.saved(app))
    // `split` and deviceUnlockSplit: the passphrase as the escrow when given.
    bridge.deviceUnlock("split")
    bridge.deviceUnlockSplit("secret")
    assertEquals(listOf("", "", ""), unlockAnswers(3))
    val splits = sent("split")
    assertFalse(splits[0].has("passphrase"))
    assertEquals("secret", splits[1].getString("passphrase"))
    assertEquals(on.getString("mainKey"), splits[1].getString("mainKey"))
    // From `call`, `open-main` sends K2 alone.
    backend(status = "\"call\"")
    bridge.deviceUnlock("open-main")
    assertEquals("", unlockAnswers(4)[3])
    val unlock = sent("unlock").last()
    assertFalse(unlock.has("key"))
    assertEquals(on.getString("mainKey"), unlock.getString("mainKey"))
  }

  @Test fun encryptionByDefaultEncryptsThenSplitsUnlessOverTheLockScreen() {
    backend(info = """{"status":"plaintext"}""")
    bridge.deviceUnlockEncrypt()
    assertEquals("", unlockAnswers(1)[0])
    assertEquals(1, sent("encrypt").size)
    assertEquals(1, sent("split").size)
    // Over the lock screen: one tier only, the split later.
    shadowOf(app.getSystemService(KeyguardManager::class.java)).setKeyguardLocked(true)
    assertTrue(bridge.deviceLocked())
    bridge.deviceUnlockEncrypt()
    assertEquals("", unlockAnswers(2)[1])
    assertEquals(2, sent("encrypt").size)
    assertEquals(1, sent("split").size)
  }

  @Test fun aBackendThatRefusesOrSpeaksNonsenseIsSaidAsIs() {
    NativeFake.reply = { _, _, _ -> """{"error":"no such slot"}""" }
    bridge.deviceUnlock("on")
    assertEquals("no such slot", unlockAnswers(1)[0])
    assertFalse(bridge.deviceUnlockSaved())
    NativeFake.reply = { _, _, _ -> "garbage" }
    bridge.deviceUnlock("open-main")
    assertEquals("the backend's reply was not understood", unlockAnswers(2)[1])
    // A device key the Keystore will not seal: nothing kept.
    backend()
    FakeAndroidKeyStore.failLoads = KeyStoreException("Keystore down")
    bridge.deviceUnlock("on")
    assertEquals("Keystore down", unlockAnswers(3)[2])
    assertFalse(bridge.deviceUnlockSaved())
    assertFalse(bridge.deviceUnlockStrongBox())
  }

  @Test fun aDeviceKeyTheStoreTookButThatCannotBeRenamedIntoPlaceStaysUnderItsNewName() {
    // The store has it, so it is kept and read.
    backend()
    val f = File(app.noBackupFilesDir, "store-key.sealed")
    f.mkdirs()
    File(f, "x").writeText("x")
    bridge.deviceUnlock("on")
    assertEquals("", unlockAnswers(1)[0])
    assertTrue(File(app.noBackupFilesDir, "store-key.sealed.new").isFile)
    assertTrue(bridge.deviceUnlockSaved())
    f.deleteRecursively()
  }

  // -- the background path ---------------------------------------------------------

  @Test fun theBatteryExemptionIsTheSystemsDialogOrItsSettings() {
    assertFalse(JSONObject(bridge.backgroundStatus()).getBoolean("exempt"))
    bridge.requestBatteryExemption()
    val ask = shadowOf(app).nextStartedActivity
    assertEquals(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, ask.action)
    assertEquals("package:" + app.packageName, ask.dataString)
    // A vendor's build without the dialog: the battery settings page.
    shadowOf(app).checkActivities(true)
    shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName("com.android.settings", "Battery"))
    shadowOf(app.packageManager).addIntentFilterForActivity(
      ComponentName("com.android.settings", "Battery"),
      IntentFilter(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).apply { addCategory(Intent.CATEGORY_DEFAULT) },
    )
    bridge.requestBatteryExemption()
    assertEquals(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS, shadowOf(app).nextStartedActivity.action)
    // Neither: nothing opens, nothing throws.
    shadowOf(app.packageManager).removeActivity(ComponentName("com.android.settings", "Battery"))
    bridge.requestBatteryExemption()
    assertNull(shadowOf(app).nextStartedActivity)
    // Exempt already: no dialog.
    shadowOf(app.getSystemService(PowerManager::class.java)).setIgnoringBatteryOptimizations(app.packageName, true)
    bridge.requestBatteryExemption()
    assertNull(shadowOf(app).nextStartedActivity)
    assertTrue(JSONObject(bridge.backgroundStatus()).getBoolean("exempt"))
  }

  @Test fun theConnectedServiceIsTheUsersChoiceKeptAcrossStarts() {
    bridge.setConnectedService(true)
    assertTrue(ConnectedService.wanted(app))
    assertEquals(ConnectedService::class.java.name, shadowOf(app).nextStartedService.component!!.className)
    ConnectedService.running = true
    bridge.setConnectedService(false)
    assertFalse(ConnectedService.wanted(app))
    assertEquals(ConnectedService::class.java.name, shadowOf(app).nextStoppedService.component!!.className)
  }

  @Test fun pushTurnedOffIsKeptByTheShellAndReadBack() {
    try {
      assertFalse(bridge.pushOff())
      bridge.pushSetOff(true)
      assertTrue(bridge.pushOff())
      assertTrue(JSONObject(bridge.pushStatus()).getBoolean("off"))
      // While off a register from the page is refused, and the page told why.
      bridge.pushRegister("VAPID")
      Shell.waitFor("the registration's answer") { answers("__anotherPushEndpoint").isNotEmpty() }
      assertEquals(PushServiceImpl.OFF, JSONObject(answers("__anotherPushEndpoint")[0]).getString("error"))
      bridge.pushSetOff(false)
      assertFalse(bridge.pushOff())
    } finally {
      PushServiceImpl.choicePrefs(app).edit().clear().commit()
    }
  }

  @Test fun theAnswerToStayingConnectedIsKeptAndReadBack() {
    assertEquals("", JSONObject(bridge.backgroundStatus()).getString("stay"))
    bridge.setStayConnected("yes")
    assertEquals("yes", JSONObject(bridge.backgroundStatus()).getString("stay"))
    bridge.setStayConnected("no")
    assertEquals("no", ConnectedService.stay(app))
    // The answer alone starts nothing: the page asks for the service itself.
    assertNull(shadowOf(app).nextStartedService)
    bridge.setStayConnected("")
    assertEquals("", JSONObject(bridge.backgroundStatus()).getString("stay"))
  }

  // -- the log, files, links --------------------------------------------------------

  @Test fun theLogOpensAsATextFileOrIsSharedWhereNothingViewsText() {
    assertEquals("share", bridge.openLog("the log", "Share the log"))
    val chooser = shadowOf(app).nextStartedActivity
    assertEquals(Intent.ACTION_CHOOSER, chooser.action)
    val send = chooser.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)!!
    assertEquals("text/plain", send.type)
    val uri = send.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)!!
    assertEquals(app.packageName + ".logs", uri.authority)
    // Something views text: it is opened there.
    shadowOf(app.packageManager).addResolveInfoForIntent(
      Intent(Intent.ACTION_VIEW).setDataAndType(uri, "text/plain"),
      android.content.pm.ResolveInfo().apply { activityInfo = android.content.pm.ActivityInfo().apply { packageName = "viewer"; name = "V" } },
    )
    assertEquals("view", bridge.openLog("again", "Share"))
    assertEquals(Intent.ACTION_VIEW, shadowOf(app).nextStartedActivity.action)
  }

  private fun stage(name: String, mime: String, bytes: ByteArray): String {
    val id = bridge.fileBegin(name, mime)
    assertFalse(id.startsWith("error:"))
    assertEquals("", bridge.fileAppend(id, Base64.getEncoder().encodeToString(bytes)))
    return id
  }

  @Test fun aFileIsSharedOrOpenedThroughItsContentUri() {
    val id = stage("photo.jpg", "image/jpeg", byteArrayOf(1, 2, 3))
    assertEquals("share", bridge.shareFile(id, "Share with"))
    val chooser = shadowOf(app).nextStartedActivity
    val send = chooser.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)!!
    assertEquals("image/jpeg", send.type)
    assertEquals(app.packageName + ".shared", send.clipData!!.getItemAt(0).uri.authority)
    // Open: viewed by whatever views the type.
    val id2 = stage("photo.jpg", "image/jpeg", byteArrayOf(4))
    assertEquals("view", bridge.openFile(id2, "Open with"))
    val view = shadowOf(app).nextStartedActivity
    assertEquals(Intent.ACTION_VIEW, view.action)
    assertTrue(view.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION != 0)
    // Nothing views it: the share sheet instead.
    shadowOf(app).checkActivities(true)
    val id3 = stage("x.bin", "application/x-thing", byteArrayOf(5))
    shadowOf(app.packageManager).addResolveInfoForIntent(Intent(Intent.ACTION_CHOOSER), android.content.pm.ResolveInfo().apply { activityInfo = android.content.pm.ActivityInfo().apply { packageName = "android"; name = "Chooser" } })
    assertEquals("share", bridge.openFile(id3, "Open with"))
    assertEquals(Intent.ACTION_CHOOSER, shadowOf(app).nextStartedActivity.action)
  }

  @Test fun aPackageIsNeverHandedToTheInstallerOnlyShared() {
    val id = stage("app.apk", "application/vnd.android.package-archive", byteArrayOf(1))
    assertEquals("share", bridge.openFile(id, "Open with"))
    assertEquals(Intent.ACTION_CHOOSER, shadowOf(app).nextStartedActivity.action)
  }

  @Test fun theHandOutsErrorsAreAnswersNotExceptions() {
    assertTrue(bridge.shareFile("nope", "t").startsWith("error:"))
    assertTrue(bridge.saveFile("nope", "t").startsWith("error:"))
    assertTrue(bridge.fileAppend("nope", "AAAA").startsWith("error:"))
    val id = stage("a.txt", "text/plain", byteArrayOf(1))
    assertTrue(bridge.fileAppend(id, "*not base64*").startsWith("error:"))
    bridge.fileAbort(id)
    assertTrue(bridge.shareFile(id, "t").startsWith("error:"))
    // Each is in logcat with its exception and stack (forge #284: a failed Save left nothing there).
    val logged = org.robolectric.shadows.ShadowLog.getLogsForTag("anotherim-shell")
    val take = logged.first { it.msg == "file take failed" }
    assertEquals(android.util.Log.WARN, take.type)
    assertEquals("no such file", take.throwable!!.message)
    assertTrue(logged.any { it.msg == "file adopt failed" || it.msg == "file append failed" })
  }

  @Test fun aRefusedAdoptIsInLogcatWithItsException() {
    assertEquals("error:not a transfer file", bridge.fileAdopt("/etc/hosts", "hosts", "text/plain"))
    val line = org.robolectric.shadows.ShadowLog.getLogsForTag("anotherim-shell").single { it.msg == "file adopt failed" }
    assertTrue(line.throwable is java.io.IOException)
  }

  @Test fun saveGoesToDownloadsUnderAFreeNameAndIsAnnouncedByANoticeThatOpensIt() {
    val downloads = FakeDownloads.install()
    assertEquals("saved:report.pdf", bridge.saveFile(stage("report.pdf", "application/pdf", "one".toByteArray()), "Saved to Downloads"))
    // The same name again: " (1)" before the extension.
    assertEquals("saved:report (1).pdf", bridge.saveFile(stage("report.pdf", "application/pdf", "two".toByteArray()), "Saved to Downloads"))
    assertEquals(mapOf("report.pdf" to "one", "report (1).pdf" to "two"), downloads.saved())
    val row = downloads.rows.values.first().values
    assertEquals("Download/", row.getAsString(android.provider.MediaStore.MediaColumns.RELATIVE_PATH))
    assertEquals("application/pdf", row.getAsString(android.provider.MediaStore.MediaColumns.MIME_TYPE))
    assertEquals(0, row.getAsInteger(android.provider.MediaStore.MediaColumns.IS_PENDING))
    // The notice: opens the file with whatever views its type.
    val n = Robo.notices().values.first { it.channelId == SavedFiles.CHANNEL }
    assertEquals("Saved to Downloads", n.extras.getCharSequence(android.app.Notification.EXTRA_TITLE).toString())
    val tap = shadowOf(n.contentIntent).savedIntent
    assertEquals(Intent.ACTION_VIEW, tap.action)
    assertEquals("application/pdf", tap.type)
    assertEquals(NotificationManager.IMPORTANCE_LOW, Robo.nm.getNotificationChannel(SavedFiles.CHANNEL).importance)
  }

  @Test fun theSavedNoticeKeepsTheSendersFileNameOffTheLockScreen() {
    // The name is the sender's words.
    FakeDownloads.install()
    bridge.saveFile(stage("the plan for tuesday.pdf", "application/pdf", "one".toByteArray()), "Saved to Downloads")
    val n = Robo.notices().values.first { it.channelId == SavedFiles.CHANNEL }
    assertEquals("the plan for tuesday.pdf", n.extras.getCharSequence(android.app.Notification.EXTRA_TEXT).toString())
    assertEquals(android.app.Notification.VISIBILITY_PRIVATE, n.visibility)
    val pub = n.publicVersion!!
    assertEquals("Saved to Downloads", pub.extras.getCharSequence(android.app.Notification.EXTRA_TITLE).toString())
    assertNull(pub.extras.getCharSequence(android.app.Notification.EXTRA_TEXT))
    // the phone locks: posted again without the name, still opening the file
    ShellNotifications.sealAll(app)
    val sealed = Robo.notices().values.first { it.channelId == SavedFiles.CHANNEL }
    assertNull(sealed.extras.getCharSequence(android.app.Notification.EXTRA_TEXT))
    assertEquals("Saved to Downloads", sealed.extras.getCharSequence(android.app.Notification.EXTRA_TITLE).toString())
    assertEquals(Intent.ACTION_VIEW, shadowOf(sealed.contentIntent).savedIntent.action)
  }

  @Test fun aSavedPackageOpensTheDownloadsListAndMediaProvidersOwnNameIsTheOneSaid() {
    val downloads = FakeDownloads.install()
    downloads.renameTo = "app (2).apk"
    assertEquals("saved:app (2).apk", bridge.saveFile(stage("app.apk", "application/vnd.android.package-archive", byteArrayOf(1)), "Saved"))
    val n = Robo.notices().values.first { it.channelId == SavedFiles.CHANNEL }
    assertEquals(android.app.DownloadManager.ACTION_VIEW_DOWNLOADS, shadowOf(n.contentIntent).savedIntent.action)
  }

  @Test fun aSaveDownloadsRefusesLeavesNothingBehindAndNoNotice() {
    val downloads = FakeDownloads.install()
    downloads.refuseWrites = true
    assertTrue(bridge.saveFile(stage("a.txt", "text/plain", byteArrayOf(1)), "Saved").startsWith("error:"))
    assertTrue(downloads.rows.isEmpty())
    downloads.refuseWrites = false
    downloads.refuseInserts = true
    assertEquals("error:Downloads refused the file", bridge.saveFile(stage("a.txt", "text/plain", byteArrayOf(1)), "Saved"))
    // Saved with notices off: no notice, the page's toast says it.
    downloads.refuseInserts = false
    Robo.denyNotifications()
    assertEquals("saved:a.txt", bridge.saveFile(stage("a.txt", "text/plain", byteArrayOf(1)), "Saved"))
    assertTrue(Robo.notices().isEmpty())
  }

  @Test fun backupsInTheAppsOwnFolderMoveToDownloadsAndOneRefusedStays() {
    val dir = app.getExternalFilesDir(android.os.Environment.DIRECTORY_DOWNLOADS)!!
    val old = File(dir, "another-im-2026-11-02.aimbak").apply { writeText("sealed") }
    val doc = File(dir, "another-im-2026-11-03 (1).xml").apply { writeText("<x/>") }
    val other = File(dir, "photo.jpg").apply { writeText("p") }
    val downloads = FakeDownloads.install()
    downloads.refuseWrites = true
    SavedFiles.rescueBackups(app)
    assertTrue(old.isFile && doc.isFile && downloads.rows.isEmpty())
    downloads.refuseWrites = false
    SavedFiles.rescueBackups(app)
    assertEquals(mapOf(old.name to "sealed"), downloads.saved())
    assertFalse(old.exists())
    assertTrue("a plain document is not put in a shared folder unasked", doc.isFile)
    assertTrue(other.isFile)
  }

  // Forge #284: since 0.10.0 the shell's transfer folder is a run folder of
  // its own (files.rs xfer_dir, xfer/run-<pid>-<n>), and Save of any
  // received file -- a picture from the viewer, a package from its card --
  // went out by that path and was refused ("not a transfer file").
  private fun savedByPath(name: String, mime: String) {
    val downloads = FakeDownloads.install()
    val run = File(app.cacheDir, "xfer/run-4242-1").apply { mkdirs() }
    val file = File(run, name).apply { writeBytes(byteArrayOf(7, 8, 9)) }
    val id = bridge.fileAdopt(file.path, name, mime)
    assertFalse(id, id.startsWith("error:"))
    assertEquals("saved:$name", bridge.saveFile(id, "Saved to Downloads"))
    assertEquals(mime, downloads.rows.values.single().values.getAsString(android.provider.MediaStore.MediaColumns.MIME_TYPE))
    assertFalse("moved out of the run folder", file.exists())
  }

  @Config(sdk = [30])
  @Test fun aPictureInTheRunFolderIsSavedToDownloadsOnApi30() = savedByPath("photo.png", "image/png")

  @Config(sdk = [30])
  @Test fun aPackageInTheRunFolderIsSavedToDownloadsOnApi30() = savedByPath("app.apk", "application/vnd.android.package-archive")

  @Config(sdk = [34])
  @Test fun aPictureInTheRunFolderIsSavedToDownloadsOnApi34() = savedByPath("photo.png", "image/png")

  @Config(sdk = [34])
  @Test fun aPackageInTheRunFolderIsSavedToDownloadsOnApi34() = savedByPath("app.apk", "application/vnd.android.package-archive")

  @Test fun linksGoToTheBrowserAndNeverIntoThePage() {
    assertEquals("error:not a link", bridge.openLink("javascript:alert(1)"))
    assertEquals("view", bridge.openLink("https://example.org/"))
    val view = shadowOf(app).nextStartedActivity
    assertEquals(Intent.ACTION_VIEW, view.action)
    assertTrue(view.hasCategory(Intent.CATEGORY_BROWSABLE))
    assertTrue(view.flags and Intent.FLAG_ACTIVITY_NEW_TASK != 0)
    shadowOf(app).checkActivities(true)
    assertEquals("error:no-app", bridge.openLink("mailto:bob@example.org"))
  }

  @Test fun locateFromThePageRunsOnTheUiThread() {
    bridge.locate()
    Shell.idle()
    assertNotNull(shadowOf(s.activity).lastRequestedPermission)
  }
}
