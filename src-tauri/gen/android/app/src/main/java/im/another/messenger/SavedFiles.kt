package im.another.messenger

import android.app.Notification
import android.app.NotificationManager
import android.app.DownloadManager
import android.app.PendingIntent
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Environment
import android.provider.MediaStore
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import java.io.File
import java.io.IOException

/**
 * Save as a mail app saves an attachment: into the public Downloads folder through MediaStore.Downloads,
 * which needs no permission from API 29 on (the app's minSdk is 30), under
 * the sender's name with " (1)" before the extension when Downloads already
 * has one, typed by its MIME, and announced by a notice that opens it.
 *
 * The file written is the plaintext: Save is the reader's own act, and
 * shared storage is where they asked it to go.
 */
object SavedFiles {
  const val CHANNEL = "files"

  /** Copy `src` into Downloads as `name` (`mime`); the content URI and the name Downloads gave it. */
  fun toDownloads(context: Context, src: File, name: String, mime: String): Pair<Uri, String> {
    val resolver = context.contentResolver
    val collection = MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
    val dir = Environment.DIRECTORY_DOWNLOADS + "/"
    val unique = FileHandout.dedupe(name) { taken(context, collection, dir, it) }
    val values = ContentValues().apply {
      put(MediaStore.MediaColumns.DISPLAY_NAME, unique)
      put(MediaStore.MediaColumns.MIME_TYPE, mime)
      put(MediaStore.MediaColumns.RELATIVE_PATH, dir)
      put(MediaStore.MediaColumns.IS_PENDING, 1)
    }
    val uri = resolver.insert(collection, values) ?: throw IOException("Downloads refused the file")
    try {
      resolver.openOutputStream(uri)?.use { out -> src.inputStream().use { it.copyTo(out) } }
        ?: throw IOException("cannot write to Downloads")
      resolver.update(uri, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
    } catch (e: Exception) {
      resolver.delete(uri, null, null)
      throw e
    }
    // MediaProvider may still have renamed it (a file of another app's by
    // that name, which this app cannot see): the name it kept.
    val kept = resolver.query(uri, arrayOf(MediaStore.MediaColumns.DISPLAY_NAME), null, null, null)?.use { c ->
      if (c.moveToFirst()) c.getString(0) else null
    } ?: unique
    return uri to kept
  }

  private val BACKUP = Regex("another-im-.*\\.aimbak")

  /**
   * Backups made up to 0.10.3 went into the app's own folder (Android/data/…/files/Download), which
   * no file manager opens and an uninstall deletes: each goes to Downloads, and from there only
   * once it is whole in Downloads. One that does not fit stays for the next start, and so does a
   * plain document (.xml): it may hold passwords, which nothing puts in a shared folder unasked.
   */
  fun rescueBackups(context: Context) {
    val old = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)?.listFiles() ?: return
    for (f in old) {
      if (!f.isFile || !BACKUP.matches(f.name)) continue
      try {
        toDownloads(context, f, f.name, "application/octet-stream")
        f.delete()
      } catch (e: Exception) {
        android.util.Log.w("anotherim", "an old backup stays where it was: ${e.javaClass.simpleName}")
      }
    }
  }

  /** Whether Downloads has a file of this name that the app can see (its own; others' are MediaProvider's to avoid). */
  private fun taken(context: Context, collection: Uri, dir: String, name: String): Boolean =
    context.contentResolver.query(
      collection,
      arrayOf(MediaStore.MediaColumns._ID),
      "${MediaStore.MediaColumns.DISPLAY_NAME} = ? AND ${MediaStore.MediaColumns.RELATIVE_PATH} = ?",
      arrayOf(name, dir),
      null,
    )?.use { it.count > 0 } ?: false

  /**
   * "Saved to Downloads", the file's name under it, a tap opening it with
   * whatever views its type -- but a package a sender named opens the
   * Downloads list instead, never the installer, as Open never hands one to
   * it (MainActivity.startHandOver). Only where notices are allowed; the
   * page says the same in a toast either way.
   */
  fun announce(context: Context, uri: Uri, name: String, mime: String, title: String) {
    if (!ShellNotifications.allowed(context)) return
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    NoticeWords.channel(nm, CHANNEL, context.getString(R.string.channel_saved), NotificationManager.IMPORTANCE_LOW) {
      description = context.getString(R.string.channel_saved_description)
    }
    val view = if (FileHandout.isPackage(name, mime)) {
      Intent(DownloadManager.ACTION_VIEW_DOWNLOADS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    } else {
      Intent(Intent.ACTION_VIEW)
        .setDataAndType(uri, mime)
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    // Tagged by the file's URI under one id (NoticeIds): no file's name reaches an untagged id.
    val tag = uri.toString()
    val tap = PendingIntent.getActivity(
      context, NoticeIds.SAVED_ID, view,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    // The name is the sender's: off
    // the lock screen, which shows the title alone, and taken off this
    // notice too when the messages lock with the phone ([sealAll]).
    val public = NotificationCompat.Builder(context, CHANNEL)
      .setSmallIcon(R.drawable.ic_stat_notify)
      .setContentTitle(title)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .build()
    val n = NotificationCompat.Builder(context, CHANNEL)
      .setSmallIcon(R.drawable.ic_stat_notify)
      .setContentTitle(title)
      // Behind the lock no name either: the messages may be open there (DeviceLock).
      .setContentText(if (ShellNotifications.sealedNow(context)) null else name)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setPublicVersion(public)
      .setAutoCancel(true)
      .setContentIntent(tap)
      .build()
    try {
      NotificationManagerCompat.from(context).notify(tag, NoticeIds.SAVED_ID, n)
    } catch (_: SecurityException) {
      // The permission went between the check and the notice.
    }
  }

  /**
   * The messages lock with the phone (ShellNotifications.sealAll): every
   * "Saved to Downloads" notice showing is posted again without the file's
   * name, quietly, its tap kept.
   */
  fun sealAll(context: Context) {
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    val shown = try {
      nm.activeNotifications.filter { it.notification.channelId == CHANNEL }
    } catch (_: RuntimeException) {
      return
    }
    for (sbn in shown) {
      try {
        val sealed = Notification.Builder.recoverBuilder(context, sbn.notification)
          .setContentText(null)
          .setOnlyAlertOnce(true)
          .build()
        nm.notify(sbn.tag, sbn.id, sealed)
      } catch (_: RuntimeException) {
        nm.cancel(sbn.tag, sbn.id)
      }
    }
  }
}
