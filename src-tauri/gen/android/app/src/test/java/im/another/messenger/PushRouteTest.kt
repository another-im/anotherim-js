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
  @Test fun aDistributorWinsOverFcm() {
    assertEquals(PushRoute.Way.UNIFIEDPUSH, PushRoute.choose(listOf("io.heckel.ntfy"), playServices = true, google = true))
    assertEquals(PushRoute.Way.UNIFIEDPUSH, PushRoute.choose(listOf("io.heckel.ntfy"), playServices = false, google = false))
    assertFalse(PushRoute.googleOffered(listOf("io.heckel.ntfy"), playServices = true))
  }

  @Test fun fcmOnlyOncePickedWhereThereIsNoDistributorButPlayServices() {
    assertEquals(PushRoute.Way.FCM, PushRoute.choose(emptyList(), playServices = true, google = true))
    assertEquals("fcm", PushRoute.Way.FCM.word)
    // Offered, never taken for the reader (the egress audit of 2026-11-12, L4).
    assertTrue(PushRoute.googleOffered(emptyList(), playServices = true))
    assertEquals(PushRoute.Way.NONE, PushRoute.choose(emptyList(), playServices = true, google = false))
  }

  @Test fun neitherLeavesTheConnectedService() {
    assertEquals(PushRoute.Way.NONE, PushRoute.choose(emptyList(), playServices = false, google = true))
    assertFalse(PushRoute.googleOffered(emptyList(), playServices = false))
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
}
