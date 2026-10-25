package im.another.messenger

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** When the phone locking closes the messages' tier, and what libtacky is asked (DeviceLock.kt). */
class DeviceLockTest {
  private val screenOff = "android.intent.action.SCREEN_OFF"
  private val userPresent = "android.intent.action.USER_PRESENT"

  @Test fun theScreenGoingOffOverASecureKeyguardClosesTheMessages() {
    assertTrue(DeviceLock.closesOnScreenOff(secure = true, inCall = false))
    assertEquals("{}", DeviceLock.requestFor(screenOff, secure = true, inCall = false))
  }

  @Test fun aPhoneWithNoSecureLockHasNothingToCloseWith() {
    assertFalse(DeviceLock.closesOnScreenOff(secure = false, inCall = false))
    assertNull(DeviceLock.requestFor(screenOff, secure = false, inCall = false))
  }

  @Test fun aCallKeepsThemOpenThroughTheProximitySensorsScreenOff() {
    assertFalse(DeviceLock.closesOnScreenOff(secure = true, inCall = true))
    assertNull(DeviceLock.requestFor(screenOff, secure = true, inCall = true))
  }

  @Test fun unlockingThePhoneCallsAHeldCloseOffWhateverElse() {
    for (secure in listOf(true, false)) for (inCall in listOf(true, false)) {
      assertEquals("""{"cancel":true}""", DeviceLock.requestFor(userPresent, secure, inCall))
    }
  }

  @Test fun anyOtherBroadcastAsksNothing() {
    assertNull(DeviceLock.requestFor("android.intent.action.SCREEN_ON", secure = true, inCall = false))
    assertNull(DeviceLock.requestFor(null, secure = true, inCall = false))
  }
}
