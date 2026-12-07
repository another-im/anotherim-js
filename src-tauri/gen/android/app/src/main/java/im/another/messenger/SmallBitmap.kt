package im.another.messenger

import android.graphics.Bitmap
import android.graphics.BitmapFactory

/**
 * A picture someone else made (a contact's, a room's or a gateway peer's
 * avatar) decoded at about the size it is shown at, never whole: a small
 * PNG may say 20000×20000 pixels, 1.6 GB decoded, which kills the process
 * and the backend in it (the native audit 2026-12-07, B4-M2). Its size is
 * read first; one over [MAX_SIDE] on a side is refused, any other is
 * decoded with the largest power-of-two step that keeps it at least
 * `side` pixels long, then scaled down to `side`.
 */
object SmallBitmap {
  /** No avatar is this large on a side. */
  const val MAX_SIDE = 8192

  /** BitmapFactory's inSampleSize for a `w`×`h` picture wanted at least `side` long: 1, 2, 4, ... */
  fun sample(w: Int, h: Int, side: Int): Int {
    val long = maxOf(w, h)
    var s = 1
    while (side > 0 && long / (s * 2) >= side) s *= 2
    return s
  }

  /** Whether a picture `w`×`h` is one to decode at all. */
  fun acceptable(w: Int, h: Int): Boolean = w in 1..MAX_SIDE && h in 1..MAX_SIDE

  /** `bytes` decoded at most `side` on its long side; null when it is no picture or too large. */
  fun decode(bytes: ByteArray, side: Int): Bitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    if (!acceptable(bounds.outWidth, bounds.outHeight)) return null
    val opts = BitmapFactory.Options().apply { inSampleSize = sample(bounds.outWidth, bounds.outHeight, side) }
    val b = try {
      BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
    } catch (_: OutOfMemoryError) {
      null
    } ?: return null
    val long = maxOf(b.width, b.height)
    if (long <= side) return b
    val k = side.toFloat() / long
    val out = Bitmap.createScaledBitmap(b, maxOf(1, (b.width * k).toInt()), maxOf(1, (b.height * k).toInt()), true)
    if (out !== b) b.recycle()
    return out
  }
}
