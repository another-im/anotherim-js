package im.another.messenger

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BackgroundTest {
  @Test fun statusIsTheTwoFlagsAsJsonThePageReads() {
    assertEquals("{\"exempt\":true,\"service\":false}", Background.statusJson(exempt = true, service = false))
    assertEquals("{\"exempt\":false,\"service\":true}", Background.statusJson(exempt = false, service = true))
  }

  @Test fun theServiceIsStartedOnResumeOnlyWhenWantedAndNotUp() {
    assertTrue(Background.startOnResume(wanted = true, running = false))
    assertFalse(Background.startOnResume(wanted = true, running = true))
    assertFalse(Background.startOnResume(wanted = false, running = false))
    assertFalse(Background.startOnResume(wanted = false, running = true))
  }

  @Test fun theExemptionDialogIsOpenedOnlyWhileNotExempt() {
    assertTrue(Background.askExemption(exempt = false, sdk = 30))
    assertFalse(Background.askExemption(exempt = true, sdk = 30))
    assertFalse(Background.askExemption(exempt = false, sdk = 22))
  }

  @Test fun aRestartWithoutAnIntentStopsRatherThanClaimAConnection() {
    assertTrue(Background.keepAfterRestart(hasIntent = true))
    assertFalse(Background.keepAfterRestart(hasIntent = false))
  }

  @Test fun theServiceTypeIsSpecialUseAndTheManifestNamesWhy() {
    // ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE, as the platform defines it.
    assertEquals(1 shl 30, Background.SERVICE_TYPE_SPECIAL_USE)
    assertEquals(0x40000000, Background.SERVICE_TYPE_SPECIAL_USE)
    assertTrue(Background.SPECIAL_USE_SUBTYPE.contains("XMPP"))
    // The notice's id is nowhere near a chat key's hashCode by accident, and is not 0 (which Android refuses).
    assertTrue(Background.NOTICE_ID != 0)
  }
}
