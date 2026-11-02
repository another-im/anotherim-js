package im.another.messenger

import android.graphics.Bitmap
import android.graphics.Color
import java.io.File
import java.util.Base64
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
// Real decoding and encoding: the legacy shadows decode nothing through ImageDecoder.
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ShareThumbsTest {
  @get:Rule val tmp = TemporaryFolder()

  @Test fun fitScalesTheLongSideDownNeverUp() {
    assertEquals(320 to 180, ShareThumbs.fit(1920, 1080, 320))
    assertEquals(180 to 320, ShareThumbs.fit(1080, 1920, 320))
    assertEquals(100 to 50, ShareThumbs.fit(100, 50, 320))
    assertEquals(160 to 1, ShareThumbs.fit(10000, 10, 160))
    assertEquals(0 to 0, ShareThumbs.fit(0, 10, 160))
  }

  @Test fun theFrameIsALittleWayInOrTheMiddleOfAShortVideo() {
    assertEquals(ShareThumbs.FRAME_AT_US, ShareThumbs.frameAt(60_000_000))
    assertEquals(400_000L, ShareThumbs.frameAt(800_000))
    assertEquals(0L, ShareThumbs.frameAt(0))
  }

  @Test fun aFileThatIsNeitherPictureNorVideoHasNone() {
    val f = tmp.newFile("a.pdf").apply { writeBytes(byteArrayOf(1, 2, 3)) }
    assertNull(ShareThumbs.of(f, "application/pdf"))
  }

  @Test fun anImageGetsTheTraysPictureAndTheWiresAsWebp() {
    val bmp = Bitmap.createBitmap(1600, 900, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.BLUE) }
    val f = File(tmp.root, "p.png")
    f.outputStream().use { bmp.compress(Bitmap.CompressFormat.PNG, 100, it) }
    val x = ShareThumbs.of(f, "image/png")
    assertNotNull(x)
    val preview = x!!.preview!!
    assertEquals(320, preview.width)
    assertEquals(180, preview.height)
    assertTrue(preview.dataUrl.startsWith("data:image/webp;base64,"))
    val thumb = x.thumb!!
    assertEquals(160, thumb.width)
    assertEquals(90, thumb.height)
    assertTrue(Base64.getDecoder().decode(thumb.dataUrl.substringAfter(',')).size <= ShareThumbs.WIRE_MAX_BYTES)
    assertEquals(0L, x.durationMs)
  }

  @Test fun bytesThatAreNoPictureThrowForShareInboxToSkip() {
    val f = tmp.newFile("bad.jpg").apply { writeBytes(byteArrayOf(0, 1, 2, 3)) }
    val r = runCatching { ShareThumbs.of(f, "image/jpeg") }
    assertTrue(r.isFailure || r.getOrNull()?.preview == null)
  }
}
