package im.another.messenger

import android.graphics.Bitmap
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Shader
import android.graphics.Typeface

/**
 * The caller's face as the call surface draws it, in the notification's
 * Person and on the lock-screen call screen alike: their picture cut to a
 * disc, or their initial on a steady colour (IncomingCallActivity.tint), as
 * the page's <aim-avatar> does.
 */
object CallFaces {
  /** `name`'s initial, white, on a disc of its colour, `px` square. */
  fun initialDisc(name: String, px: Int): Bitmap {
    val b = Bitmap.createBitmap(px, px, Bitmap.Config.ARGB_8888)
    val c = Canvas(b)
    val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = IncomingCallActivity.tint(name) }
    c.drawCircle(px / 2f, px / 2f, px / 2f, fill)
    val ink = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.WHITE
      textSize = px * 0.42f
      textAlign = Paint.Align.CENTER
      typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
    }
    val y = px / 2f - (ink.descent() + ink.ascent()) / 2f
    c.drawText(IncomingCallActivity.initial(name), px / 2f, y, ink)
    return b
  }

  /** `src` scaled to cover a `px` square and cut to a disc. */
  fun circle(src: Bitmap, px: Int): Bitmap {
    val out = Bitmap.createBitmap(px, px, Bitmap.Config.ARGB_8888)
    val scale = px.toFloat() / minOf(src.width, src.height).coerceAtLeast(1)
    val m = Matrix().apply {
      setScale(scale, scale)
      postTranslate((px - src.width * scale) / 2f, (px - src.height * scale) / 2f)
    }
    val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      shader = BitmapShader(src, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP).apply { setLocalMatrix(m) }
    }
    Canvas(out).drawCircle(px / 2f, px / 2f, px / 2f, paint)
    return out
  }
}
