package im.another.messenger

import im.another.messenger.NetworkState.Say
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NetworkStateTest {
  private val wifi = 100L
  private val cell = 101L

  /** A network that has come up with INTERNET (and VALIDATED when [valid]) and been said online. */
  private fun up(net: Long = wifi, valid: Boolean = true): NetworkState {
    val s = NetworkState()
    assertEquals(Say.NOTHING, s.available(net))
    assertEquals(Say.ONLINE, s.capabilities(net, hasInternet = true, isValidated = valid))
    assertEquals(Say.NOTHING, s.blocked(net, false))
    return s
  }

  @Test fun aNewNetworkWaitsForItsCapabilitiesThenIsOnline() {
    val s = NetworkState()
    assertEquals(Say.NOTHING, s.available(wifi))
    assertFalse(s.online)
    assertEquals(Say.ONLINE, s.capabilities(wifi, hasInternet = true, isValidated = true))
    assertTrue(s.online)
  }

  @Test fun blockedForThisAppIsOfflineWhileTheDefaultNetworkStaysUp() {
    // The user's log: the activity stopped, Android cut the app's network,
    // no onLost came, and the session redialled every 5 s.
    val s = up()
    assertEquals(Say.OFFLINE, s.blocked(wifi, true))
    assertFalse(s.online)
    // The capabilities keep changing (signal, bandwidth) while blocked: still offline, nothing said.
    assertEquals(Say.NOTHING, s.capabilities(wifi, hasInternet = true, isValidated = true))
    assertEquals(Say.NOTHING, s.blocked(wifi, true))
    // Let through again (back in front, the service, a maintenance window): online and dial now.
    assertEquals(Say.ONLINE, s.blocked(wifi, false))
    assertTrue(s.online)
  }

  @Test fun theNetworkLostIsOfflineAndAnotherComingIsOnline() {
    val s = up()
    assertEquals(Say.OFFLINE, s.lost(wifi))
    assertEquals(Say.NOTHING, s.available(cell))
    assertEquals(Say.ONLINE, s.capabilities(cell, hasInternet = true, isValidated = true))
  }

  @Test fun aSwitchOfTheDefaultNetworkIsAPokeNotAnOutage() {
    // The default moves to cellular before wifi is reported lost.
    val s = up(wifi)
    assertEquals(Say.NOTHING, s.available(cell))
    assertEquals(Say.CHANGED, s.capabilities(cell, hasInternet = true, isValidated = true))
    // The old network's loss after the switch is not news.
    assertEquals(Say.NOTHING, s.lost(wifi))
    assertTrue(s.online)
  }

  @Test fun anUnvalidatedNetworkIsStillOneToTryAndItsValidationIsAPoke() {
    val s = up(valid = false)
    assertTrue(s.online)
    assertEquals(Say.CHANGED, s.capabilities(wifi, hasInternet = true, isValidated = true))
    // Further capability changes with nothing new: nothing.
    assertEquals(Say.NOTHING, s.capabilities(wifi, hasInternet = true, isValidated = true))
    // Validation lost and regained: a poke again.
    assertEquals(Say.NOTHING, s.capabilities(wifi, hasInternet = true, isValidated = false))
    assertEquals(Say.CHANGED, s.capabilities(wifi, hasInternet = true, isValidated = true))
  }

  @Test fun aNetworkWithoutInternetIsOffline() {
    val s = up()
    assertEquals(Say.OFFLINE, s.capabilities(wifi, hasInternet = false, isValidated = false))
    assertEquals(Say.ONLINE, s.capabilities(wifi, hasInternet = true, isValidated = false))
  }

  @Test fun theFirstWordIsAlwaysSaidSoTheBackendHearsTheTruthAtStart() {
    // The process started blocked or without a network: offline at once.
    val s = NetworkState()
    assertEquals(Say.NOTHING, s.available(wifi))
    assertEquals(Say.NOTHING, s.blocked(wifi, true))
    assertEquals(Say.OFFLINE, s.capabilities(wifi, hasInternet = true, isValidated = true))
    // A network that went before its capabilities came: offline, said once.
    val gone = NetworkState()
    assertEquals(Say.NOTHING, gone.lost(wifi))
    assertEquals(Say.NOTHING, gone.available(cell))
    assertEquals(Say.OFFLINE, gone.lost(cell))
    assertEquals(Say.NOTHING, gone.lost(cell))
  }

  @Test fun eachWordIsItsFramesInOrderWithoutAnAccount() {
    assertEquals(emptyList<Triple<String, String, String>>(), NetworkState.frames(Say.NOTHING))
    assertEquals(listOf(Triple("conn", "set_online", "{\"online\":0}")), NetworkState.frames(Say.OFFLINE))
    assertEquals(
      listOf(Triple("conn", "set_online", "{\"online\":1}"), Triple("conn", "network_changed", "{}")),
      NetworkState.frames(Say.ONLINE),
    )
    assertEquals(listOf(Triple("conn", "network_changed", "{}")), NetworkState.frames(Say.CHANGED))
  }

  @Test fun onlyABackendNotThereYetIsWorthSendingAgain() {
    // app.rs's shell_request, before the Tauri app's setup made the backend, and past its timeout.
    assertTrue(NetworkState.notThereYet("{\"error\":\"the app is not up\"}"))
    assertTrue(NetworkState.notThereYet("{\"error\":\"backend is not running\"}"))
    assertTrue(NetworkState.notThereYet("{\"error\":\"the backend did not answer conn set_online\"}"))
    assertFalse(NetworkState.notThereYet("{\"ok\":1}"))
    assertFalse(NetworkState.notThereYet("{\"error\":\"conn set_online: -online is required\"}"))
  }

  // -- edges -------------------------------------------------------------------

  @Test fun theSameNetworkAnnouncedAgainIsNotANewOne() {
    val s = up()
    assertEquals(Say.NOTHING, s.available(wifi))
    assertTrue(s.online)
    // Its capabilities are kept: nothing to say when they come again unchanged.
    assertEquals(Say.NOTHING, s.capabilities(wifi, hasInternet = true, isValidated = true))
  }

  @Test fun capabilitiesForANetworkNeverAnnouncedStillCount() {
    val s = NetworkState()
    assertEquals(Say.ONLINE, s.capabilities(cell, hasInternet = true, isValidated = false))
    assertTrue(s.online)
  }

  @Test fun aSwitchToANetworkBlockedForThisAppIsOffline() {
    val s = up(wifi)
    // The blocked status of the new default comes before its capabilities.
    assertEquals(Say.NOTHING, s.blocked(cell, true))
    assertEquals(Say.OFFLINE, s.capabilities(cell, hasInternet = true, isValidated = true))
    assertFalse(s.online)
    assertEquals(Say.ONLINE, s.blocked(cell, false))
  }

  @Test fun losingANetworkAlreadyBlockedIsNotSaidTwice() {
    val s = up()
    assertEquals(Say.OFFLINE, s.blocked(wifi, true))
    assertEquals(Say.NOTHING, s.lost(wifi))
    // The next network starts unblocked: online.
    assertEquals(Say.NOTHING, s.available(cell))
    assertEquals(Say.ONLINE, s.capabilities(cell, hasInternet = true, isValidated = true))
  }

  @Test fun aSwitchToAnUnvalidatedNetworkThenItsValidationAreTwoPokes() {
    val s = up(wifi)
    assertEquals(Say.NOTHING, s.available(cell))
    assertEquals(Say.CHANGED, s.capabilities(cell, hasInternet = true, isValidated = false))
    assertEquals(Say.CHANGED, s.capabilities(cell, hasInternet = true, isValidated = true))
    assertEquals(Say.NOTHING, s.capabilities(cell, hasInternet = true, isValidated = true))
  }

  @Test fun aBlockWhileTheCapabilitiesAreUnknownWaitsForThem() {
    val s = NetworkState()
    assertEquals(Say.NOTHING, s.available(wifi))
    assertEquals(Say.NOTHING, s.blocked(wifi, false))
    assertFalse(s.online)
    assertEquals(Say.ONLINE, s.capabilities(wifi, hasInternet = true, isValidated = true))
  }

  @Test fun onlyAnErrorReplyCanSayTheBackendIsNotThere() {
    assertFalse(NetworkState.notThereYet("{\"ok\":\"the app is not up\"}"))
    assertFalse(NetworkState.notThereYet(""))
  }

  @Test fun meteredIsANetworkTheSystemDoesNotCallUnmetered() {
    // Mobile data, or a Wi-Fi marked metered: held.
    assertTrue(NetworkState.metered(hasNetwork = true, notMetered = false, temporarilyNotMetered = false))
    // Wi-Fi, and a plan's unmetered spell: not.
    assertFalse(NetworkState.metered(hasNetwork = true, notMetered = true, temporarilyNotMetered = false))
    assertFalse(NetworkState.metered(hasNetwork = true, notMetered = false, temporarilyNotMetered = true))
    // No network at all is not metered: nothing would download, and nothing is held once one comes.
    assertFalse(NetworkState.metered(hasNetwork = false, notMetered = false, temporarilyNotMetered = false))
  }
}
