package im.another.messenger

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/*
 * The colours the page sends for the bands under the system bars
 * (ShellBridge.setSystemBars, state/theme.ts), read by MainActivity.parseColor:
 * CSS hex only, always opaque, anything else refused so the bars keep their
 * colour.
 */
class SystemBarsColorTest {
  private fun argb(v: Long): Int = v.toInt()

  @Test fun sixDigitsAreTheColourMadeOpaque() {
    assertEquals(argb(0xFF17212B), MainActivity.parseColor("#17212B"))
    assertEquals(argb(0xFF0E1621), MainActivity.parseColor("#0e1621"))
    assertEquals(argb(0xFF000000), MainActivity.parseColor("#000000"))
    assertEquals(argb(0xFFFFFFFF), MainActivity.parseColor("#ffffff"))
  }

  @Test fun threeDigitsAreEachDoubled() {
    assertEquals(argb(0xFFFFFFFF), MainActivity.parseColor("#fff"))
    assertEquals(argb(0xFFAABBCC), MainActivity.parseColor("#abc"))
    assertEquals(argb(0xFF001122), MainActivity.parseColor("#012"))
  }

  @Test fun eightDigitsDropTheAlphaTheBandsAreAlwaysOpaque() {
    assertEquals(argb(0xFF112233), MainActivity.parseColor("#11223344"))
    assertEquals(argb(0xFF112233), MainActivity.parseColor("#11223300"))
  }

  @Test fun surroundingSpaceAndAMissingHashAreForgiven() {
    assertEquals(argb(0xFF17212B), MainActivity.parseColor("  #17212b\n"))
    assertEquals(argb(0xFF17212B), MainActivity.parseColor("17212b"))
  }

  @Test fun anythingButHexOfThoseLengthsIsRefused() {
    for (css in listOf("", "#", "#f", "#ff", "#ffff", "#12345", "#1234567", "#123456789", "red", "transparent",
      "rgb(0,0,0)", "#ggg", "#12345g", "##123456", "# 123456", "#12 456")) {
      assertNull(css, MainActivity.parseColor(css))
    }
  }

  /*
   * Was a bug until 2026-10-05 (MainActivity.kt): `hex.toLongOrNull(16)` takes a leading sign,
   * so "#-12345" is read as -0x12345 (0xFFFEDCBB, near white) and "#+12345"
   * as 0x012345: neither is a CSS colour, both are applied to the bars and
   * pick the status bar's icon colour from the result. Checking the digits
   * (all in 0-9a-fA-F) before toLongOrNull would refuse them.
   */
  @Test fun aSignIsNotAHexDigit() {
    for (css in listOf("#-12345", "#+12345", "#-1234500")) {
      assertNull(css, MainActivity.parseColor(css))
    }
  }
}
