package im.another.messenger

import android.Manifest
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ActivityInfo
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInfo
import android.content.pm.ResolveInfo
import androidx.test.core.app.ApplicationProvider
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowNotificationManager

/*
 * What the Robolectric tests share: the app, its notification manager, and
 * the shell's process-wide state put back between tests (one sandbox runs
 * many tests, and the shell keeps singletons for the life of a process).
 * Not a test itself.
 */
object Robo {
  val app: Application get() = ApplicationProvider.getApplicationContext()

  val nm: NotificationManager get() = app.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

  val shadowNm: ShadowNotificationManager get() = shadowOf(nm)

  /** The notices posted and showing: by id, a tagged one by (tag, id) (NoticeIds). */
  fun notices(): Map<Any, Notification> = nm.activeNotifications.associate { (if (it.tag == null) it.id else Pair(it.tag, it.id)) to it.notification }

  /** The chat notice of `key` showing (tagged by its key under NoticeIds.CHAT_ID). */
  fun chat(key: String): Notification? = notices()[Pair(ChatNotices.key(key), NoticeIds.CHAT_ID)]

  fun grantNotifications() = shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)

  fun denyNotifications() = shadowOf(app).denyPermissions(Manifest.permission.POST_NOTIFICATIONS)

  /** A push app (a UnifiedPush distributor) installed on the phone, or a chat app with one in it. */
  fun installDistributor(pkg: String, label: String? = null) {
    val pm = shadowOf(app.packageManager)
    pm.installPackage(PackageInfo().apply {
      packageName = pkg
      applicationInfo = ApplicationInfo().apply {
        packageName = pkg
        if (label != null) nonLocalizedLabel = label
      }
    })
    val c = ComponentName(pkg, "$pkg.Distributor")
    pm.addReceiverIfNotPresent(c)
    pm.addIntentFilterForReceiver(c, IntentFilter(REGISTER))
    pm.addResolveInfoForIntent(
      Intent(REGISTER),
      ResolveInfo().apply { activityInfo = ActivityInfo().apply { packageName = pkg; name = c.className; exported = true } },
    )
  }

  fun uninstallDistributor(pkg: String) {
    val pm = shadowOf(app.packageManager)
    pm.removeResolveInfosForIntent(Intent(REGISTER), pkg)
    pm.removeReceiver(ComponentName(pkg, "$pkg.Distributor"))
    pm.removePackage(pkg)
  }

  private const val REGISTER = "org.unifiedpush.android.distributor.REGISTER"

  /** A private static field of `cls` (a Kotlin object's or companion's property) set to `value`. */
  fun setStatic(cls: Class<*>, name: String, value: Any?) {
    val f = cls.getDeclaredField(name)
    f.isAccessible = true
    f.set(null, value)
  }

  fun getStatic(cls: Class<*>, name: String): Any? {
    val f = cls.getDeclaredField(name)
    f.isAccessible = true
    return f.get(null)
  }

  /** Every singleton of the shell as a new process has it. */
  fun reset() {
    // A lock or close a test before left on DeviceLock's worker runs now, not into this test.
    DeviceLock.drain()
    // Likewise a <Notify> left on LiveNotices' worker.
    LiveNotices.reset()
    NativeFake.reset()
    setStatic(CallsShell::class.java, "instance", null)
    setStatic(MainActivity::class.java, "current", null)
    MainActivity.forgetProcessState()
    MainActivity.inFront = false
    (getStatic(ShellNotifications::class.java, "posted") as HashMap<*, *>).clear()
    ShellNotifications.forgetChatTold()
    setStatic(ShellNotifications::class.java, "sealing", false)
    setStatic(ShellNotifications::class.java, "summaryAt", 0L)
    ShellLog.clock = { System.currentTimeMillis() }
    (getStatic(PushNotices::class.java, "alertedAt") as HashMap<*, *>).clear()
    PushNotices.forgetTold()
    ReadStart.gone()
    ReadStart.clock = { android.os.SystemClock.elapsedRealtime() }
    NoticeMarks.forget(app)
    NoticeTold.forget(app)
    RoomsHeld.forget(app)
    UnrungCalls.forget(app)
    MissedCalls.forget(app)
    ShellNotifications.clock = { System.currentTimeMillis() }
    NoticeWords.current = NoticeWords.English
    SealedNotices.forget()
    SealedNotices.forgetTold()
    ChatShortcuts.forget()
    ChatFaces.restartedForTest()
    ChatFaces.forget(app, "")
    ChatFaces.sealer = ChatFaces.KeystoreSealer
    NoticeActions.take(app)
    PushWake.holdMs = PushWake.HOLD_MS
    PushWake.nudgedAt = 0L
    PushConnectWorker.forget()
    ConnectedService.foreground = ConnectedService.FOREGROUND
    PushMigration.forget()
    setStatic(PushServiceImpl::class.java, "cache", null)
    setStatic(PushServiceImpl::class.java, "registeredHere", null)
    CallService.running = false
    CallService.wanted = false
    GroupCallService.running = false
    GroupCallService.wanted = false
    setStatic(GroupCallService::class.java, "types", 0)
    // The lock-screen activity's picture comes from the backend on a thread
    // of its own; a test that wants one puts its loader in.
    IncomingCallActivity.loadAvatar = { _, _ -> null }
    ConnectedService.running = false
    // The service's headless session runs only where a test asks for it.
    ConnectedService.holding = false
    ConnectedService.runner = { }
    KeepaliveReceiver.clock = { android.os.SystemClock.elapsedRealtime() }
    setStatic(DeviceLock::class.java, "watching", false)
    setStatic(DeviceLock::class.java, "closedAway", false)
    setStatic(DeviceLock::class.java, "hadActivity", false)
    DeviceLock.launchedOwn = false
    (getStatic(DeviceLock::class.java, "shown") as MutableCollection<*>).clear()
    DeviceLock.closeHeld = false
    LockHour.end()
    LockHour.lengthMs = LockHour.HOUR_MS
    LockHour.clock = { android.os.SystemClock.elapsedRealtime() }
    setStatic(DeviceLock::class.java, "late", false)
    setStatic(DeviceLock::class.java, "lastHere", 0L)
    setStatic(DeviceLock::class.java, "heldSince", null)
    setStatic(DeviceLock::class.java, "ticking", null)
    // No page answers `deviceLockFlushed` here: a close waits a moment only.
    DeviceLock.flushWaitMs = 20L
    setStatic(DeviceLock::class.java, "flushSeq", 0)
    EnrolmentProbe.keys = EnrolmentProbe.KeystoreKeys
    Relock.drop()
    Relock.keys = Relock.KeystoreKeys
    Relock.retryMs = 0L
    Relock.clock = { android.os.SystemClock.elapsedRealtime() }
    EnrolmentProbe.KeystoreKeys.hasBiometric = EnrolmentProbe.KeystoreKeys.SYSTEM_BIOMETRIC
    EnrolmentProbe.KeystoreKeys.sensorBusy = { false }
    setStatic(NetworkWatch::class.java, "watching", false)
    setStatic(NetworkWatch::class.java, "retrying", false)
    setStatic(MediaLibrary::class.java, "loaded", false)
    // NetworkWatch's word on the network, as a new process starts with it.
    val state = getStatic(NetworkWatch::class.java, "state")!!
    val fresh = NetworkState()
    for (f in NetworkState::class.java.declaredFields) {
      if (java.lang.reflect.Modifier.isStatic(f.modifiers)) continue
      f.isAccessible = true
      f.set(state, f.get(fresh))
    }
    // FileProvider keeps each authority's roots for the process: a test's
    // cache directory is not the last one's.
    (getStatic(androidx.core.content.FileProvider::class.java, "sCache") as MutableMap<*, *>).clear()
    // The renderer deaths MainActivity has recovered from, across its recreations.
    val renderers = getStatic(MainActivity::class.java, "renderers")!!
    val deaths = renderers.javaClass.getDeclaredField("deaths").apply { isAccessible = true }
    (deaths.get(renderers) as MutableCollection<*>).clear()
  }
}
