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
  /** `module method args` the shell sent the backend (NativeCalls.request), in order. */
  val requests = CopyOnWriteArrayList<String>()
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

  /** MediaLibrary. */
  @Volatile var mediaLoads = 0

  fun reset() {
    requests.clear()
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
  fun map(path: String, tag: String, acc: String) {
    NativeFake.maps.add("$tag=$acc")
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
