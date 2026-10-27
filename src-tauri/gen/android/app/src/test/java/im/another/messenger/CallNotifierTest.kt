package im.another.messenger

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/*
 * The parts of CallNotifier that are numbers and names: the notification
 * ids a ringing call takes (and the PendingIntent request codes next to
 * them), the ongoing call's, and the intent words MainActivity and
 * CallActionReceiver answer to.
 */
class CallNotifierTest {
  private val keys = listOf(
    CallCoordinator.ringKey("ann@example.org", "pavel@example.org"),
    CallCoordinator.ringKey("ann@example.org", "mira@example.org"),
    CallCoordinator.ringKey("", ""),
    CallCoordinator.ringKey("ann@another.im", "x".repeat(1000)),
  ) + (0 until 2000).map { CallCoordinator.ringKey("a$it@example.org", "b$it@example.org") }

  @Test fun aRingingIdIsPositiveAndRoomIsLeftForItsThreeRequestCodes() {
    for (k in keys) {
      val id = CallNotifier.id(k)
      assertTrue(k, id >= 0)
      // answer, decline and the full-screen screen are id+1..id+3: no overflow into negatives.
      assertTrue(k, id + 3 > id)
    }
  }

  @Test fun theIdIsTheKeysAndOnlyTheKeys() {
    val k = CallCoordinator.ringKey("ann@example.org", "pavel@example.org")
    assertEquals(CallNotifier.id(k), CallNotifier.id(String(k.toCharArray())))
    assertNotEquals(CallNotifier.id(k), CallNotifier.id(CallCoordinator.ringKey("ann@example.org", "mira@example.org")))
    // The push's ringing and the backend's for the same caller replace each other: one key, one id.
    assertEquals(CallNotifier.id(CallCoordinator.ringKey("a@x", "b@x")), CallNotifier.id("ring:a@x\u001fb@x"))
  }

  @Test fun theOngoingIdIsApartFromTheRingingOnesHere() {
    assertTrue(keys.none { CallNotifier.id(it) == CallNotifier.ONGOING_ID })
    assertNotEquals(0, CallNotifier.ONGOING_ID)
    assertNotEquals(Background.NOTICE_ID, CallNotifier.ONGOING_ID)
  }

  @Test fun theChannelsAndActionsAreDistinct() {
    val channels = listOf(CallNotifier.CHANNEL_RINGING, CallNotifier.CHANNEL_ONGOING, CallNotifier.CHANNEL_MISSED, ShellNotifications.CHANNEL, Background.CHANNEL, SavedFiles.CHANNEL)
    assertEquals(channels.size, channels.toSet().size)
    val actions = listOf(
      CallNotifier.ACTION_ANSWER, CallNotifier.ACTION_OPEN_CALL, ShellNotifications.ACTION_OPEN,
      CallActionReceiver.ACTION_DECLINE, CallActionReceiver.ACTION_HANGUP, CallActionReceiver.ACTION_MUTE, CallService.ACTION_SHOW,
    )
    assertEquals(actions.size, actions.toSet().size)
    assertTrue(actions.all { it.startsWith("im.another.messenger.") })
  }
}
