package im.another.messenger

import android.Manifest
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.content.Context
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

  /** The notices posted and showing, by id. */
  fun notices(): Map<Int, Notification> = nm.activeNotifications.associate { it.id to it.notification }

  fun grantNotifications() = shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)

  fun denyNotifications() = shadowOf(app).denyPermissions(Manifest.permission.POST_NOTIFICATIONS)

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
    NativeFake.reset()
    setStatic(CallsShell::class.java, "instance", null)
    setStatic(MainActivity::class.java, "current", null)
    MainActivity.inFront = false
    (getStatic(ShellNotifications::class.java, "posted") as HashMap<*, *>).clear()
    (getStatic(PushNotices::class.java, "alertedAt") as HashMap<*, *>).clear()
    setStatic(PushServiceImpl::class.java, "cache", null)
    setStatic(PushServiceImpl::class.java, "registeredHere", null)
    CallService.running = false
    ConnectedService.running = false
    setStatic(DeviceLock::class.java, "watching", false)
    setStatic(NetworkWatch::class.java, "watching", false)
    setStatic(NetworkWatch::class.java, "retrying", false)
    setStatic(MediaLibrary::class.java, "loaded", false)
    // FileProvider keeps each authority's roots for the process: a test's
    // cache directory is not the last one's.
    (getStatic(androidx.core.content.FileProvider::class.java, "sCache") as MutableMap<*, *>).clear()
    // The renderer deaths MainActivity has recovered from, across its recreations.
    val renderers = getStatic(MainActivity::class.java, "renderers")!!
    val deaths = renderers.javaClass.getDeclaredField("deaths").apply { isAccessible = true }
    (deaths.get(renderers) as MutableCollection<*>).clear()
  }
}
