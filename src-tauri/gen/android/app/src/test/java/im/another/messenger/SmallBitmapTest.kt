package im.another.messenger

import android.graphics.Bitmap
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.GraphicsMode
import java.io.ByteArrayOutputStream
import java.util.Base64

/*
 * A remote avatar decoded at about the size it is shown at, and one too
 * large refused (the native audit 2026-12-07, B4-M2).
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class SmallBitmapTest {
  private fun png(w: Int, h: Int): ByteArray {
    val b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
    val out = ByteArrayOutputStream()
    b.compress(Bitmap.CompressFormat.PNG, 100, out)
    b.recycle()
    return out.toByteArray()
  }

  @Test fun theStepKeepsThePictureAtLeastTheSizeAsked() {
    assertEquals(1, SmallBitmap.sample(256, 256, 256))
    assertEquals(1, SmallBitmap.sample(511, 100, 256))
    assertEquals(2, SmallBitmap.sample(512, 100, 256))
    assertEquals(64, SmallBitmap.sample(20000, 20000, 256))
    assertEquals(1, SmallBitmap.sample(100, 100, 0))
  }

  @Test fun onlyAPictureOfAnAvatarsSizeIsDecoded() {
    assertTrue(SmallBitmap.acceptable(1, 1))
    assertTrue(SmallBitmap.acceptable(SmallBitmap.MAX_SIDE, SmallBitmap.MAX_SIDE))
    assertFalse(SmallBitmap.acceptable(SmallBitmap.MAX_SIDE + 1, 10))
    assertFalse(SmallBitmap.acceptable(10, 20000))
    assertFalse(SmallBitmap.acceptable(0, 10))
    assertFalse(SmallBitmap.acceptable(-1, -1))
  }

  @Test fun aLargePictureComesOutAtTheSizeAsked() {
    val b = SmallBitmap.decode(png(2000, 1000), ChatShortcuts.ICON_PX)!!
    assertEquals(ChatShortcuts.ICON_PX, b.width)
    assertEquals(ChatShortcuts.ICON_PX / 2, b.height)
    // A small one as it is.
    val s = SmallBitmap.decode(png(40, 30), ChatShortcuts.ICON_PX)!!
    assertEquals(40, s.width)
  }

  @Test fun aPictureTooLargeOrNoneIsRefused() {
    assertNull(SmallBitmap.decode(png(SmallBitmap.MAX_SIDE + 1, 4), ChatShortcuts.ICON_PX))
    assertNull(SmallBitmap.decode(byteArrayOf(1, 2, 3), ChatShortcuts.ICON_PX))
    // Through the shortcut's data: URL too.
    val url = "data:image/png;base64," + Base64.getEncoder().encodeToString(png(SmallBitmap.MAX_SIDE + 1, 4))
    assertNull(ChatShortcuts.decode(url))
    assertNotNull(ChatShortcuts.decode("data:image/png;base64," + Base64.getEncoder().encodeToString(png(300, 300))))
  }
}
