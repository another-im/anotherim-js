package im.another.messenger

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** When the messages' tier closes again, and opens again at the unlock, and what libtacky is asked (DeviceLock.kt). */
class DeviceLockTest {
  @Test fun behindASecureLockScreenGoingAwayClosesNothing() {
    // The task lives: open through the background, the screen off and the lock.
    assertEquals(DeviceLock.Step.NONE, DeviceLock.decide(DeviceLock.Event.BACKGROUND, secure = true))
    assertEquals(DeviceLock.Step.NONE, DeviceLock.decide(DeviceLock.Event.FRONT, secure = true))
  }

  @Test fun theTaskGoneTheEnrolmentChangedOrLockNowCloseOnEveryPhone() {
    for (secure in listOf(true, false)) {
      for (e in listOf(DeviceLock.Event.TASK_REMOVED, DeviceLock.Event.ENROLMENT_CHANGED, DeviceLock.Event.LOCK_NOW)) {
        assertEquals("$e $secure", DeviceLock.Step.CLOSE, DeviceLock.decide(e, secure))
        assertEquals("$e $secure", DeviceLock.Step.CLOSE, DeviceLock.decide(e, secure, closedAway = true, ownErrand = true))
      }
    }
  }

  @Test fun withoutASecureLockScreenGoingAwayClosesAndComingBackCallsAHeldCloseOff() {
    assertEquals(DeviceLock.Step.CLOSE, DeviceLock.decide(DeviceLock.Event.BACKGROUND, secure = false))
    assertEquals(DeviceLock.Step.CANCEL, DeviceLock.decide(DeviceLock.Event.FRONT, secure = false, closedAway = true))
    assertEquals(DeviceLock.Step.NONE, DeviceLock.decide(DeviceLock.Event.FRONT, secure = false, closedAway = false))
  }

  @Test fun aCloseTheSameTaskComesBackFromKeepsTheChatOnScreen() {
    // The page keeps the open chat for every kind but "".
    assertEquals("away", DeviceLock.kindOf(DeviceLock.Event.BACKGROUND))
    assertEquals("enrolment", DeviceLock.kindOf(DeviceLock.Event.ENROLMENT_CHANGED))
    assertEquals("", DeviceLock.kindOf(DeviceLock.Event.TASK_REMOVED))
    assertEquals("", DeviceLock.kindOf(DeviceLock.Event.LOCK_NOW))
  }

  @Test fun thePromptWaitsForTheScreenOnWithNoKeyguard() {
    assertTrue(DeviceLock.present(keyguardLocked = false, interactive = true))
    // the screen off within the lock delay, the keyguard up, or both
    assertFalse(DeviceLock.present(keyguardLocked = false, interactive = false))
    assertFalse(DeviceLock.present(keyguardLocked = true, interactive = true))
    assertFalse(DeviceLock.present(keyguardLocked = true, interactive = false))
  }

  @Test fun anActivityTheAppStartedItselfIsNotThePersonLeaving() {
    assertEquals(DeviceLock.Step.NONE, DeviceLock.decide(DeviceLock.Event.BACKGROUND, secure = false, ownErrand = true))
  }

  @Test fun aFreshWindowInAProcessThatHadOneMeansTheTaskWasGone() {
    assertTrue(DeviceLock.freshTask(hadBefore = true, restored = false))
    // the first window of the process, or one recreated with its state
    assertFalse(DeviceLock.freshTask(hadBefore = false, restored = false))
    assertFalse(DeviceLock.freshTask(hadBefore = true, restored = true))
    assertFalse(DeviceLock.freshTask(hadBefore = false, restored = true))
  }

  @Test fun thePhoneLockingClosesBehindASecureLockWithOrWithoutACopy() {
    // The copy decides only whether the unlock needs the fingerprint.
    assertEquals(DeviceLock.Step.CLOSE, DeviceLock.decide(DeviceLock.Event.LOCKED, secure = true))
    // no secure lock: setUnlockedDeviceRequired means nothing, the foreground rule applies
    assertEquals(DeviceLock.Step.NONE, DeviceLock.decide(DeviceLock.Event.LOCKED, secure = false))
  }

  @Test fun aCloseLibtackyHoldsBackIsToldFromItsReply() {
    assertTrue(DeviceLock.heldBack("""{"ok":{"closed":0,"pending":"call"}}"""))
    assertTrue(DeviceLock.heldBack("""{"ok":{"closed":false,"pending":"transfer"}}"""))
    assertTrue(DeviceLock.heldBack("""{"ok":{"closed":"0","pending":"call"}}"""))
    assertFalse(DeviceLock.heldBack("""{"ok":{"closed":1,"pending":""}}"""))
    assertFalse(DeviceLock.heldBack("""{"ok":{"closed":true}}"""))
    assertFalse(DeviceLock.heldBack("""{"error":"storage is not split"}"""))
    assertFalse(DeviceLock.heldBack("""{"ok":null}"""))
    assertFalse(DeviceLock.heldBack("garbage"))
  }

  @Test fun aHeldCloseKeepsThePageOutOnlyWhileTheStoreIsStillUnlocked() {
    DeviceLock.closeHeld = true
    assertTrue(DeviceLock.closePending("unlocked"))
    assertTrue(DeviceLock.closePending("unlocked"))
    // the close was carried out: forgotten
    assertFalse(DeviceLock.closePending("call"))
    assertFalse(DeviceLock.closeHeld)
    assertFalse(DeviceLock.closePending("unlocked"))
  }

  @Test fun theUnlockReopensOnlyWhatTheLockClosedWithACopyAndNoKeyguardLocked() {
    assertTrue(DeviceLock.reopens(closedForLock = true, held = true, secure = true, keyguardLocked = false))
    // a call answered over the lock screen: the keyguard is still locked under it
    assertFalse(DeviceLock.reopens(closedForLock = true, held = true, secure = true, keyguardLocked = true))
    // closed for good (Lock now, the task gone, the enrolment) or no copy
    assertFalse(DeviceLock.reopens(closedForLock = false, held = true, secure = true, keyguardLocked = false))
    assertFalse(DeviceLock.reopens(closedForLock = true, held = false, secure = true, keyguardLocked = false))
    assertFalse(DeviceLock.reopens(closedForLock = true, held = true, secure = false, keyguardLocked = false))
  }

  @Test fun theRequestsAreClosingAndCallingOff() {
    assertEquals("{}", DeviceLock.CLOSE)
    assertEquals("""{"cancel":true}""", DeviceLock.CANCEL)
  }

  @Test fun theWindowShowsOverTheKeyguardOnlyForACallWithTheMessagesKnownClosed() {
    assertTrue(DeviceLock.showsOverLock(inCall = true, tier = DeviceLock.Tier.CLOSED))
    // no backend yet (an Answer from a cold start): nothing opened the store
    assertTrue(DeviceLock.showsOverLock(inCall = true, tier = DeviceLock.Tier.NO_BACKEND))
    assertFalse(DeviceLock.showsOverLock(inCall = true, tier = DeviceLock.Tier.OPEN))
    // N-1: no answer is not "closed"
    assertFalse(DeviceLock.showsOverLock(inCall = true, tier = DeviceLock.Tier.UNKNOWN))
    for (t in DeviceLock.Tier.values()) assertFalse(t.name, DeviceLock.showsOverLock(inCall = false, tier = t))
  }

  @Test fun theMessagesAreOpenUnlessTheStoreSaysCallOrLocked() {
    // A plaintext or opened unsplit store is the whole app.
    for (st in listOf("unlocked", "plaintext", "pending-encrypt", "pending-split")) assertEquals(st, DeviceLock.Tier.OPEN, DeviceLock.tier("{\"ok\":\"$st\"}"))
    for (st in listOf("call", "locked")) assertEquals(st, DeviceLock.Tier.CLOSED, DeviceLock.tier("{\"ok\":\"$st\"}"))
    // no backend at all: app.rs backend_send's own words
    assertEquals(DeviceLock.Tier.NO_BACKEND, DeviceLock.tier("{\"error\":\"backend is not running\"}"))
    // no answer (a busy or failing backend): unknown, never closed
    assertEquals(DeviceLock.Tier.UNKNOWN, DeviceLock.tier("{\"error\":\"the backend did not answer storage status\"}"))
    assertEquals(DeviceLock.Tier.UNKNOWN, DeviceLock.tier("{\"ok\":null}"))
    assertEquals(DeviceLock.Tier.UNKNOWN, DeviceLock.tier("{\"ok\":7}"))
    assertEquals(DeviceLock.Tier.UNKNOWN, DeviceLock.tier("garbage"))
  }
}
