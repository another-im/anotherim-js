package im.another.messenger

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/*
 * Which way pushes come, in the word the page reads, and an FCM data
 * message as the body PushCrypto.open reads.
 */
class PushRouteTest {
  @Test fun thePickIsAWayByName() {
    assertEquals("unifiedpush", PushRoute.choose(PushRegistration.Pick.Use("io.heckel.ntfy")).word)
    assertEquals("unifiedpush", PushRoute.choose(PushRegistration.Pick.Ask).word)
    assertEquals("fcm", PushRoute.choose(PushRegistration.Pick.Google).word)
    assertEquals("", PushRoute.choose(PushRegistration.Pick.None).word)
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
    // One with an envelope is no push to show either: opened as a wake, for what its summary says.
    val wake = mapOf("apushKind" to "wake", "apushEncrypted" to "BOX")
    assertNull(PushRoute.fcmBody(wake))
    assertNull(PushRoute.wakeBody(mapOf("apushKind" to "wake")))
    assertNull(PushRoute.wakeBody(mapOf("apushKind" to "", "apushEncrypted" to "BOX")))
    val opened = PushRoute.wakeBody(wake)!!
    val o = JSONObject(String(opened))
    assertEquals(listOf(2, "wake", "", "BOX"), listOf("v", "kind", "t", "enc").map { o.get(it) })
    assertTrue(PushRoute.isWake(opened))
    assertTrue(PushRoute.isWake("""{"v":2,"kind":"sealed","t":"TAG","enc":"BOX"}""".toByteArray()))
    assertFalse(PushRoute.isWake("""{"v":2,"kind":"message"}""".toByteArray()))
    assertFalse(PushRoute.isWake(byteArrayOf(1)))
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
}
