package im.another.messenger

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class BackgroundTest {
  @Test fun statusIsTheTwoFlagsAsJsonThePageReads() {
    assertEquals("{\"exempt\":true,\"service\":false}", Background.statusJson(exempt = true, service = false))
    assertEquals("{\"exempt\":false,\"service\":true}", Background.statusJson(exempt = false, service = true))
  }

  @Test fun theServiceTypeIsSpecialUse() {
    // ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE, as the platform defines it.
    assertEquals(1 shl 30, Background.SERVICE_TYPE_SPECIAL_USE)
    assertEquals(0x40000000, Background.SERVICE_TYPE_SPECIAL_USE)
    // The notice's id is nowhere near a chat key's hashCode by accident, and is not 0 (which Android refuses).
    assertTrue(Background.NOTICE_ID != 0)
  }
}
