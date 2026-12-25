package im.another.messenger

import android.content.Context
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CopyOnWriteArrayList

/*
 * The Rust side of the shell, faked for the Robolectric tests: the classes
 * whose natives go into libanotherim_tacky are instrumented
 * (robolectric.properties) and these shadows answer for their natives, from
 * what a test put into [NativeFake]. Not tests themselves.
 */

/** What the fakes answer, and what was asked of them; [reset] before each test. */
object NativeFake {
  /** `module method args` the shell sent the backend (NativeCalls.request), in order; not `log write`, which goes to [logs]. */
  val requests = CopyOnWriteArrayList<String>()
  /** The `log write` arguments the shell sent (ShellLog), in order. */
  val logs = CopyOnWriteArrayList<String>()
  /** Why `log write` is refused ("" when it is taken): no backend in the process yet. */
  @Volatile var logError = ""
  /** The reply to a request; the default is `{"ok":null}`. */
  @Volatile var reply: (String, String, String) -> String = { _, _, _ -> "{\"ok\":null}" }
  @Volatile var attached = 0

  /** HeadlessBackend. */
  @Volatile var startError = ""
  /** Thrown by start, when set: a backend that dies on the way up. */
  @Volatile var startThrows: Throwable? = null
  @Volatile var sendOk = true
  @Volatile var adopted = false
  @Volatile var appUp = false
  /** The app's backend comes up while this one is being started (appUp true from then on). */
  @Volatile var appUpAfterStart = false
  @Volatile var stopped = 0
  val sent = CopyOnWriteArrayList<String>()
  val frames = ConcurrentLinkedQueue<String>()
  /** Called with each frame sent, to queue what the backend answers. */
  @Volatile var onSend: (String) -> Unit = {}
  /** Called by every poll before it reads the queue (a test's clock, say). */
  @Volatile var onPoll: () -> Unit = {}

  /** PushCrypto. */
  @Volatile var envelopeKey = "ENVELOPE"
  @Volatile var opened = "{}"
  /** Whether each PushCrypto.open was told the push came over FCM. */
  val openedFcm = CopyOnWriteArrayList<Boolean>()
  val maps = CopyOnWriteArrayList<String>()
  /** The accounts whose tags were forgotten ("" all), and whether that left none. */
  val forgot = CopyOnWriteArrayList<String>()
  @Volatile var lastGone = false

  /** How often the shade's notices were asked for. */
  @Volatile var shadeReads = 0

  /** MediaLibrary. */
  @Volatile var mediaLoads = 0

  fun reset() {
    requests.clear()
    logs.clear()
    logError = ""
    reply = { _, _, _ -> "{\"ok\":null}" }
    attached = 0
    startError = ""
    startThrows = null
    sendOk = true
    adopted = false
    appUp = false
    appUpAfterStart = false
    stopped = 0
    sent.clear()
    frames.clear()
    onSend = {}
    onPoll = {}
    envelopeKey = "ENVELOPE"
    opened = "{}"
    openedFcm.clear()
    maps.clear()
    forgot.clear()
    lastGone = false
    mediaLoads = 0
  }
}

@Implements(NativeCalls::class)
class ShadowNativeCalls {
  @Implementation
  fun attach() {
    NativeFake.attached++
  }

  @Implementation
  fun request(module: String, method: String, args: String): String {
    // The shell's own lines (ShellLog) come from a thread of their own, in
    // between the requests a test counts: kept apart.
    if (module == "log" && method == "write") {
      if (NativeFake.logError.isNotEmpty()) return "{\"error\":\"${NativeFake.logError}\"}"
      NativeFake.logs.add(args)
      return "{\"ok\":null}"
    }
    NativeFake.requests.add("$module $method $args")
    return NativeFake.reply(module, method, args)
  }
}

@Implements(HeadlessBackend::class)
class ShadowHeadlessBackend {
  @Implementation
  fun start(dataDir: String, cacheDir: String): String {
    NativeFake.startThrows?.let { throw it }
    if (NativeFake.appUpAfterStart) NativeFake.appUp = true
    return NativeFake.startError
  }

  @Implementation
  fun send(frame: String): Boolean {
    NativeFake.sent.add(frame)
    if (NativeFake.sendOk) NativeFake.onSend(frame)
    return NativeFake.sendOk
  }

  @Implementation
  fun poll(timeoutMs: Long): String? {
    NativeFake.onPoll()
    return NativeFake.frames.poll()
  }

  @Implementation
  fun adopted(): Boolean = NativeFake.adopted

  @Implementation
  fun appUp(): Boolean = NativeFake.appUp

  @Implementation
  fun stop() {
    NativeFake.stopped++
  }
}

@Implements(PushCrypto::class)
class ShadowPushCrypto {
  @Implementation
  fun envelopeKey(path: String): String = NativeFake.envelopeKey

  @Implementation
  fun map(path: String, tag: String, acc: String): Boolean {
    NativeFake.maps.add("$tag=$acc")
    return acc.isEmpty() && NativeFake.lastGone
  }

  @Implementation
  fun forget(path: String, acc: String): Boolean {
    NativeFake.forgot.add(acc)
    return NativeFake.lastGone
  }

  @Implementation
  fun open(path: String, content: ByteArray, fcm: Boolean): String {
    NativeFake.openedFcm.add(fcm)
    return NativeFake.opened
  }
}

@Implements(MediaLibrary::class)
class ShadowMediaLibrary {
  @Implementation
  fun load(context: Context) {
    NativeFake.mediaLoads++
  }
}

/**
 * The system's NotificationManager as it treats a group: an app's cancel of
 * a group summary takes the group's children down with it
 * (NotificationManagerService.CancelNotificationRunnable, then
 * cancelGroupChildrenLocked, for REASON_APP_CANCEL too), which Robolectric's
 * own shadow does not do. Without it a test of a summary taken down saw
 * the chat's notice under it stay, where a phone loses it (the owner's
 * silent notice, 2026-12-22).
 */
@Implements(android.app.NotificationManager::class)
class ShadowGroupNotificationManager : org.robolectric.shadows.ShadowNotificationManager() {
  /** Each is a call to the system's process on a phone (NativeFake.shadeReads). */
  @Implementation
  override fun getActiveNotifications(): Array<android.service.notification.StatusBarNotification> {
    NativeFake.shadeReads++
    return super.getActiveNotifications()
  }

  @Implementation
  override fun cancel(tag: String?, id: Int) {
    val gone = activeNotifications.firstOrNull { it.tag == tag && it.id == id }?.notification
    super.cancel(tag, id)
    if (gone == null || gone.group == null || gone.flags and android.app.Notification.FLAG_GROUP_SUMMARY == 0) return
    for (child in activeNotifications) {
      val n = child.notification
      if (n.group == gone.group && n.flags and android.app.Notification.FLAG_GROUP_SUMMARY == 0) super.cancel(child.tag, child.id)
    }
  }
}
