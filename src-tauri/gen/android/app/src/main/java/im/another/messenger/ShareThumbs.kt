package im.another.messenger

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.media.MediaMetadataRetriever
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.Base64

/**
 * A shared file's pictures, made here from the copy in the cache, since the
 * page never holds its bytes (ShareInbox): what ui/src/protocol/thumbs.ts would have drawn from them.
 * An image or a video's frame a little way in, scaled to the tray's size
 * (THUMB_MAX, the long side) and to the XEP-0264 size (WIRE_MAX, at most
 * WIRE_MAX_BYTES, else none), both WebP at the page's quality; a video's
 * length too. Anything else, or a file the decoders refuse, has none and
 * shows as a file chip, as before.
 */
object ShareThumbs {
  /** ui/src/protocol/thumbs.ts THUMB_MAX: the long side of what a row draws. */
  const val THUMB_MAX = 320

  /** thumbs.ts WIRE_MAX and WIRE_MAX_BYTES: the thumbnail that goes with a file. */
  const val WIRE_MAX = 160
  const val WIRE_MAX_BYTES = 65536

  /** thumbs.ts's WebP quality (0.82). */
  const val QUALITY = 82

  /** A frame this far in at most, as the page's poster: the first is often black. */
  const val FRAME_AT_US = 1_000_000L

  fun of(file: File, mime: String): ShareInbox.Extras? = when {
    mime.startsWith("image/") -> image(file)
    mime.startsWith("video/") -> video(file)
    else -> null
  }

  /** The type an image's own bytes say, or null for no image. */
  fun mimeOf(file: File): String? {
    val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(file.path, o)
    return o.outMimeType?.takeIf { o.outWidth > 0 && o.outHeight > 0 }
  }

  /** `w`×`h` scaled to fit `max` on the long side, never up; at least 1×1. */
  fun fit(w: Int, h: Int, max: Int): Pair<Int, Int> {
    if (w <= 0 || h <= 0) return Pair(0, 0)
    val long = maxOf(w, h)
    if (long <= max) return Pair(w, h)
    val k = max.toDouble() / long
    return Pair(maxOf(1, Math.round(w * k).toInt()), maxOf(1, Math.round(h * k).toInt()))
  }

  /** The frame `at` microseconds into a video `durationUs` long: a little way in, the middle of a short one. */
  fun frameAt(durationUs: Long): Long = if (durationUs <= 0) 0 else minOf(FRAME_AT_US, durationUs / 2)

  private fun image(file: File): ShareInbox.Extras? {
    // EXIF orientation applied by the decoder; decoded at the tray's size.
    var moves = false
    val bmp = ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)) { decoder, info, _ ->
      decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
      moves = info.isAnimated
      val (w, h) = fit(info.size.width, info.size.height, THUMB_MAX)
      if (w > 0) decoder.setTargetSize(w, h)
    }
    return try {
      pictures(bmp, 0, moves)
    } finally {
      bmp.recycle()
    }
  }

  private fun video(file: File): ShareInbox.Extras? {
    val r = MediaMetadataRetriever()
    try {
      r.setDataSource(file.path)
      val ms = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
      val frame = r.getScaledFrameAtTime(frameAt(ms * 1000), MediaMetadataRetriever.OPTION_CLOSEST_SYNC, THUMB_MAX, THUMB_MAX)
        ?: return if (ms > 0) ShareInbox.Extras(null, null, ms) else null
      return try {
        pictures(frame, ms)
      } finally {
        frame.recycle()
      }
    } finally {
      r.release()
    }
  }

  /** The tray's picture of `bmp` and the wire's, scaled down from it. */
  private fun pictures(bmp: Bitmap, durationMs: Long, animated: Boolean = false): ShareInbox.Extras {
    val (pw, ph) = fit(bmp.width, bmp.height, THUMB_MAX)
    val preview = scaled(bmp, pw, ph)
    val (ww, wh) = fit(bmp.width, bmp.height, WIRE_MAX)
    val small = scaled(bmp, ww, wh)
    val wire = webp(small)
    return ShareInbox.Extras(
      ShareInbox.Pic(dataUrl(webp(preview)), pw, ph),
      if (wire.size <= WIRE_MAX_BYTES) ShareInbox.Pic(dataUrl(wire), ww, wh) else null,
      durationMs,
      animated,
    )
  }

  private fun scaled(bmp: Bitmap, w: Int, h: Int): Bitmap =
    if (w == bmp.width && h == bmp.height) bmp else Bitmap.createScaledBitmap(bmp, w, h, true)

  private fun webp(bmp: Bitmap): ByteArray {
    val out = ByteArrayOutputStream()
    bmp.compress(Bitmap.CompressFormat.WEBP_LOSSY, QUALITY, out)
    return out.toByteArray()
  }

  fun dataUrl(webp: ByteArray): String = "data:image/webp;base64," + Base64.getEncoder().encodeToString(webp)
}
