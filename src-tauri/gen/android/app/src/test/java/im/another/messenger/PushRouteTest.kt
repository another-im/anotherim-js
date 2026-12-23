package im.another.messenger

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/*
 * Which way pushes come (a distributor, else FCM where the build and the
 * phone have it, else none), and an FCM data message as the body
 * PushCrypto.open reads. Runs in both flavors: the free one never asks for
 * FCM because its Fcm.available is false, which the last test holds.
 */
class PushRouteTest {
  private fun way(installed: List<String>, playServices: Boolean, google: Boolean) =
    PushRoute.choose(PushRegistration.pick(PushRegistration.Distributors(installed, null), playServices, google))

  private fun offered(installed: List<String>, playServices: Boolean) =
    PushRoute.googleOffered(PushRegistration.pick(PushRegistration.Distributors(installed, null), playServices, false), playServices)

  @Test fun aDistributorWinsOverFcmUnlessGooglesWasPicked() {
    // Google's push picked: a distributor installed since does not take over (the native audit, B5-L1).
    assertEquals(PushRoute.Way.FCM, way(listOf("io.heckel.ntfy"), playServices = true, google = true))
    assertEquals(PushRoute.Way.UNIFIEDPUSH, way(listOf("io.heckel.ntfy"), playServices = true, google = false))
    assertEquals(PushRoute.Way.UNIFIEDPUSH, way(listOf("io.heckel.ntfy"), playServices = false, google = false))
    assertFalse(offered(listOf("io.heckel.ntfy"), playServices = true))
  }

  @Test fun fcmOnlyOncePickedWhereThereIsNoDistributorButPlayServices() {
    assertEquals(PushRoute.Way.FCM, way(emptyList(), playServices = true, google = true))
    assertEquals("fcm", PushRoute.Way.FCM.word)
    // Offered, never taken for the reader.
    assertTrue(offered(emptyList(), playServices = true))
    assertEquals(PushRoute.Way.NONE, way(emptyList(), playServices = true, google = false))
  }

  @Test fun aChatAppsDistributorAloneLeavesGooglesPushOfferedAndThePickedOneWins() {
    // Monocles alone (gms build): UnifiedPush with the reader to pick, Google's push offered beside it.
    assertEquals(PushRoute.Way.UNIFIEDPUSH, way(listOf("de.monocles.chat"), playServices = true, google = false))
    assertTrue(offered(listOf("de.monocles.chat"), playServices = true))
    // Google's push picked beats a chat app's distributor nobody picked.
    assertEquals(PushRoute.Way.FCM, way(listOf("de.monocles.chat"), playServices = true, google = true))
    // The reader picked Monocles itself: UnifiedPush through it, Google's push not offered.
    val chosen = PushRegistration.pick(PushRegistration.Distributors(listOf("de.monocles.chat"), null, chosen = "de.monocles.chat"), true, true)
    assertEquals(PushRoute.Way.UNIFIEDPUSH, PushRoute.choose(chosen))
    assertFalse(PushRoute.googleOffered(chosen, playServices = true))
  }

  @Test fun neitherLeavesTheConnectedService() {
    assertEquals(PushRoute.Way.NONE, way(emptyList(), playServices = false, google = true))
    assertFalse(offered(emptyList(), playServices = false))
    assertEquals("", PushRoute.Way.NONE.word)
  }

  @Test fun aMessageIsTheWebPushBodyWithNoTag() {
    val body = JSONObject(String(PushRoute.fcmBody(mapOf("apushEncrypted" to "AQID"))!!))
    assertEquals(2, body.getInt("v"))
    assertEquals("message", body.getString("kind"))
    assertEquals("", body.getString("t"))
    assertEquals("AQID", body.getString("enc"))
  }

  @Test fun theSealedSummaryGoesThroughAsItIsSoItsSilentFlagReachesOpen() {
    // apushd says nothing in the clear about a message sent quietly: the
    // flag is inside the envelope, which the body carries untouched, and
    // nothing of the data message's other fields makes it quiet.
    val enc = "AXmmMe7eG/nJjxIDLN6t0Oeg+silent/sealed=="
    val body = JSONObject(String(PushRoute.fcmBody(mapOf("apushEncrypted" to enc, "silent" to "true"))!!))
    assertEquals(enc, body.getString("enc"))
    assertEquals(setOf("v", "kind", "t", "enc"), body.keys().asSequence().toSet())
  }

  @Test fun aCallIsKindCall() {
    val body = JSONObject(String(PushRoute.fcmBody(mapOf("apushEncrypted" to "AQID", "apushKind" to "voip"))!!))
    assertEquals("call", body.getString("kind"))
  }

  @Test fun aReadPushIsKindReadWithOrWithoutItsEnvelope() {
    // apushd's read push (apushKind read, normal priority): the body says
    // read in the clear, so an envelope that does not open still shows nothing.
    val sealed = PushRoute.fcmBody(mapOf("apushEncrypted" to "AQID", "apushKind" to "read"))!!
    assertEquals("read", JSONObject(String(sealed)).getString("kind"))
    assertEquals("AQID", JSONObject(String(sealed)).getString("enc"))
    assertTrue(PushRoute.isRead(sealed))
    assertTrue(PushRoute.isRead(PushRoute.fcmBody(mapOf("apushKind" to "read"))!!))
    // UnifiedPush: apushd's Web Push body as the connector decrypted it
    assertTrue(PushRoute.isRead("""{"v":2,"kind":"read","t":"acct1","enc":"AQID"}""".toByteArray()))
    assertFalse(PushRoute.isRead(PushRoute.fcmBody(mapOf("apushEncrypted" to "AQID"))!!))
    assertFalse(PushRoute.isRead(PushRoute.fcmBody(mapOf("apushKind" to "voip"))!!))
    assertFalse(PushRoute.isRead(byteArrayOf(1)))
    assertFalse(PushRoute.isRead("[]".toByteArray()))
  }

  @Test fun aCallEndIsKindCallEndWithOrWithoutItsEnvelope() {
    // apushd's callend push (apushKind callend, high priority): the body
    // says so in the clear, so an envelope that does not open shows nothing.
    val sealed = PushRoute.fcmBody(mapOf("apushEncrypted" to "AQID", "apushKind" to "callend"))!!
    assertEquals("callend", JSONObject(String(sealed)).getString("kind"))
    assertTrue(PushRoute.isCallEnd(sealed))
    assertFalse(PushRoute.isRead(sealed))
    assertTrue(PushRoute.isCallEnd("""{"v":2,"kind":"callend","t":"acct1"}""".toByteArray()))
    assertFalse(PushRoute.isCallEnd(PushRoute.fcmBody(mapOf("apushKind" to "voip"))!!))
    assertFalse(PushRoute.isCallEnd(byteArrayOf(1)))
  }

  @Test fun noEnvelopeIsABodyWithoutOneAndAWakeUpIsNothing() {
    val body = JSONObject(String(PushRoute.fcmBody(emptyMap())!!))
    assertFalse(body.has("enc"))
    assertFalse(JSONObject(String(PushRoute.fcmBody(mapOf("apushEncrypted" to ""))!!)).has("enc"))
    assertNull(PushRoute.fcmBody(mapOf("apushKind" to "wake")))
  }

  @Test fun aContentlessPushCarriesItsTagSoTheAccountIsKnown() {
    // The public App Server (push.another.im) for an account on another
    // server: nothing sealed, apushTag alone, which names the account
    // through the page's tag map (push_android.rs), so the notice says
    // "New message" for it and the push wakes the app to fetch.
    val body = JSONObject(String(PushRoute.fcmBody(mapOf("apushTag" to "acct1"))!!))
    assertEquals("message", body.getString("kind"))
    assertEquals("acct1", body.getString("t"))
    assertFalse(body.has("enc"))
  }

  @Test fun fcmIsThereOnlyInTheGmsBuild() {
    // Fcm.available asks Play services in the gms build, which a JVM has
    // not; the free build has no Google code to ask.
    if (BuildConfig.FLAVOR_push == "free") assertFalse(Fcm.available(FakeContext()))
  }

  // Forge #267: the gms build, its push app uninstalled, stayed with no background delivery until the reader acted.
  @Test fun thePushAppGoneFallsBackToGooglesPushOnlyWhereNothingElseIsLeftAndTheReaderNeverChoseOtherwise() {
    val none = PushRegistration.Pick.None
    assertTrue(PushRoute.fallBackToGoogle(none, play = true, picked = false, declined = false, off = false))
    // The free build, or no Play services: nothing to fall back to.
    assertFalse(PushRoute.fallBackToGoogle(none, play = false, picked = false, declined = false, off = false))
    // The reader picked that push app, or turned Google's push off before: asked, as before.
    assertFalse(PushRoute.fallBackToGoogle(none, play = true, picked = true, declined = false, off = false))
    assertFalse(PushRoute.fallBackToGoogle(none, play = true, picked = false, declined = true, off = false))
    // Push off on this device.
    assertFalse(PushRoute.fallBackToGoogle(none, play = true, picked = false, declined = false, off = true))
    // Another push app left (a dedicated one taken, or several to pick from): not Google's to take (forge #268's question).
    assertFalse(PushRoute.fallBackToGoogle(PushRegistration.Pick.Use("io.heckel.ntfy"), play = true, picked = false, declined = false, off = false))
    assertFalse(PushRoute.fallBackToGoogle(PushRegistration.Pick.Ask(null), play = true, picked = false, declined = false, off = false))
  }
}
