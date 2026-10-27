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
  private val screenOn = "android.intent.action.SCREEN_ON"

  @Test fun theScreenGoingOffOverASecureKeyguardClosesTheMessagesAfterTheGraceNotAtOnce() {
    assertTrue(DeviceLock.closesOnScreenOff(secure = true, inCall = false))
    assertNull(DeviceLock.requestFor(screenOff, secure = true, inCall = false))
    assertEquals(DeviceLock.Step.ARM, DeviceLock.decide(screenOff, secure = true, inCall = false, keyguardLocked = false, since = null, now = 5))
    // Off again before the grace is over: still armed (the first time is kept by the caller).
    assertEquals(DeviceLock.Step.ARM, DeviceLock.decide(screenOff, secure = true, inCall = false, keyguardLocked = true, since = 5, now = 9))
  }

  // -- the grace (the user, 2026-10-27: one fingerprint, not two) ----------------------

  private val grace = DeviceLock.GRACE_MS
  private val over = DeviceLock.GRACE_OVER

  @Test fun theGraceIsAMinute() {
    assertEquals(60_000L, grace)
  }

  @Test fun theTimerClosesALockedPhoneOnceTheGraceIsOver() {
    assertEquals(DeviceLock.Step.CLOSE, DeviceLock.decide(over, true, false, keyguardLocked = true, since = 0, now = grace))
    // in a call too: libtacky holds the close until it ends
    assertEquals(DeviceLock.Step.CLOSE, DeviceLock.decide(over, true, true, keyguardLocked = true, since = 0, now = grace + 1))
    // a timer of an earlier arming, before the present one's grace is over: nothing
    assertEquals(DeviceLock.Step.NONE, DeviceLock.decide(over, true, false, keyguardLocked = true, since = 100, now = grace))
    // nothing waiting: nothing
    assertEquals(DeviceLock.Step.NONE, DeviceLock.decide(over, true, false, keyguardLocked = true, since = null, now = grace))
  }

  @Test fun theTimerFindingThePhoneOnAndUnlockedOrNoLongerSecureDropsTheClose() {
    assertEquals(DeviceLock.Step.DISARM, DeviceLock.decide(over, true, false, keyguardLocked = false, since = 0, now = grace, interactive = true))
    assertEquals(DeviceLock.Step.DISARM, DeviceLock.decide(over, false, false, keyguardLocked = true, since = 0, now = grace))
  }

  @Test fun theTimerClosesAScreenStillDarkOverAKeyguardThatLocksLaterAsTheScreenOffAlwaysDid() {
    assertEquals(DeviceLock.Step.CLOSE, DeviceLock.decide(over, true, false, keyguardLocked = false, since = 0, now = grace, interactive = false))
  }

  @Test fun theScreenOnAgainBeforeTheKeyguardLockedDropsTheClose() {
    assertEquals(DeviceLock.Step.DISARM, DeviceLock.decide(screenOn, true, false, keyguardLocked = false, since = 0, now = 10))
    // over a locked keyguard within the grace: the unlock decides
    assertEquals(DeviceLock.Step.NONE, DeviceLock.decide(screenOn, true, false, keyguardLocked = true, since = 0, now = 10))
  }

  @Test fun theScreenOnOverALockedKeyguardPastTheGraceClosesAtOnceWhenTheTimerSlept() {
    assertEquals(DeviceLock.Step.CLOSE, DeviceLock.decide(screenOn, true, false, keyguardLocked = true, since = 0, now = grace))
    assertEquals(DeviceLock.Step.NONE, DeviceLock.decide(screenOn, false, false, keyguardLocked = true, since = 0, now = grace))
  }

  @Test fun theUnlockWithinTheGraceCancelsAndTheScreenOffWithoutASecureLockDropsAWaitingClose() {
    assertEquals(DeviceLock.Step.CANCEL, DeviceLock.decide(userPresent, true, false, keyguardLocked = false, since = 0, now = 10))
    assertEquals(DeviceLock.Step.DISARM, DeviceLock.decide(screenOff, false, false, keyguardLocked = false, since = 0, now = 10))
    assertEquals(DeviceLock.Step.NONE, DeviceLock.decide("other", true, false, keyguardLocked = true, since = 0, now = grace))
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

  // -- calls (the audit of 2026-10-26, finding 4) -------------------------------------

  @Test fun duringACallTheKeyguardIsTheWordAProximityScreenOffNeverLocksIt() {
    // the ear: the screen off and on, the keyguard never locked
    assertNull(DeviceLock.requestFor(screenOff, secure = true, inCall = true, keyguardLocked = false))
    assertNull(DeviceLock.requestFor(screenOn, secure = true, inCall = true, keyguardLocked = false))
    // a power button that locks at once, or the screen back on over a locked keyguard
    assertEquals("{}", DeviceLock.requestFor(screenOff, secure = true, inCall = true, keyguardLocked = true))
    assertEquals("{}", DeviceLock.requestFor(screenOn, secure = true, inCall = true, keyguardLocked = true))
    // no secure lock: nothing to close with; no call: the screen going off did it already
    assertNull(DeviceLock.requestFor(screenOn, secure = false, inCall = true, keyguardLocked = true))
    assertNull(DeviceLock.requestFor(screenOn, secure = true, inCall = false, keyguardLocked = true))
  }

  @Test fun theWindowShowsOverTheKeyguardOnlyForACallWithTheMessagesClosed() {
    assertTrue(DeviceLock.showsOverLock(inCall = true, mainOpen = false))
    assertFalse(DeviceLock.showsOverLock(inCall = true, mainOpen = true))
    assertFalse(DeviceLock.showsOverLock(inCall = false, mainOpen = false))
    assertFalse(DeviceLock.showsOverLock(inCall = false, mainOpen = true))
  }

  @Test fun theMessagesAreOpenUnlessTheStoreSaysCallOrLocked() {
    // The audit of 2026-10-27, finding 1: a plaintext or opened unsplit store is the whole app.
    for (st in listOf("unlocked", "plaintext", "pending-encrypt", "pending-split")) assertEquals(st, true, DeviceLock.isOpen("{\"ok\":\"$st\"}"))
    for (st in listOf("call", "locked")) assertEquals(st, false, DeviceLock.isOpen("{\"ok\":\"$st\"}"))
    // no answer yet: not open, and asked again
    assertNull(DeviceLock.isOpen("{\"error\":\"no backend\"}"))
    assertNull(DeviceLock.isOpen("{\"ok\":null}"))
    assertNull(DeviceLock.isOpen("garbage"))
  }
}
