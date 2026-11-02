package im.another.messenger

import android.content.ContentProvider
import android.content.ContentUris
import android.content.ContentValues
import android.content.pm.ProviderInfo
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.MediaStore
import org.robolectric.Robolectric
import java.io.File
import java.io.FileNotFoundException
import java.nio.file.Files

/*
 * MediaStore's Downloads for the Robolectric tests: rows kept with their
 * values and a file each, the queries SavedFiles makes (a name taken in a
 * folder, an item's display name), and on demand a provider that renames
 * what it is given or will not open it for writing. [install] puts it
 * behind the "media" authority. Not a test itself.
 */
class FakeDownloads : ContentProvider() {
  class Row(val values: ContentValues, val file: File)

  val rows = LinkedHashMap<Long, Row>()
  private var next = 1L
  private val dir: File by lazy { Files.createTempDirectory("downloads").toFile() }

  /** The name MediaProvider keeps instead of the one asked for, if any. */
  var renameTo: String? = null

  /** Whether opening an item for writing fails. */
  var refuseWrites = false

  /** Whether insert refuses (null). */
  var refuseInserts = false

  override fun onCreate() = true

  override fun getType(uri: Uri): String? = null

  override fun insert(uri: Uri, values: ContentValues?): Uri? {
    if (refuseInserts) return null
    val v = ContentValues(values)
    renameTo?.let { v.put(MediaStore.MediaColumns.DISPLAY_NAME, it) }
    val id = next++
    rows[id] = Row(v, File(dir, "$id"))
    return ContentUris.withAppendedId(uri, id)
  }

  override fun query(uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?, sortOrder: String?): Cursor {
    val c = MatrixCursor(projection ?: arrayOf(MediaStore.MediaColumns.DISPLAY_NAME))
    val id = uri.lastPathSegment?.toLongOrNull()
    if (id != null) {
      rows[id]?.let { r -> c.addRow(projection!!.map { r.values.get(it) }.toTypedArray()) }
      return c
    }
    // `DISPLAY_NAME = ? AND RELATIVE_PATH = ?`: a name taken in a folder.
    for ((rid, r) in rows) {
      if (r.values.getAsString(MediaStore.MediaColumns.DISPLAY_NAME) == selectionArgs?.get(0) &&
        r.values.getAsString(MediaStore.MediaColumns.RELATIVE_PATH) == selectionArgs?.get(1)
      ) c.addRow(arrayOf<Any>(rid))
    }
    return c
  }

  override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int {
    val r = rows[ContentUris.parseId(uri)] ?: return 0
    r.values.putAll(values)
    return 1
  }

  override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int =
    if (rows.remove(ContentUris.parseId(uri)) != null) 1 else 0

  override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
    val r = rows[ContentUris.parseId(uri)] ?: throw FileNotFoundException("$uri")
    if (refuseWrites && mode.contains('w')) throw FileNotFoundException("no writing to $uri")
    return ParcelFileDescriptor.open(r.file, ParcelFileDescriptor.parseMode(mode).let { it or ParcelFileDescriptor.MODE_CREATE })
  }

  /** The rows' names and what was written, by name. */
  fun saved(): Map<String, String> = rows.values.associate {
    it.values.getAsString(MediaStore.MediaColumns.DISPLAY_NAME) to (if (it.file.exists()) it.file.readText() else "")
  }

  companion object {
    fun install(): FakeDownloads =
      Robolectric.buildContentProvider(FakeDownloads::class.java).create(ProviderInfo().apply { authority = MediaStore.AUTHORITY }).get()
  }
}
