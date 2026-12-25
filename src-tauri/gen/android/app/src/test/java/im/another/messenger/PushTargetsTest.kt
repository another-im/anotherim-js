package im.another.messenger

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/*
 * The registrations the page declared, kept by the shell (PushTargets): what a new FCM token or
 * UnifiedPush endpoint makes of them, and how they are declared again.
 */
class PushTargetsTest {
  private val ctx = FakeContext()

  private val options = """{"pushModule":"webpush","apushCalls":"also","apushEncryptionPublicKey":"K=","apushRead":"1"}"""

  private fun registered(acc: String, node: String, via: String = "unifiedpush", tag: String = "TAG") =
    """{"acc":"$acc","service":"push.x","node":"$node","options":$options,"muteLists":true,"tag":"$tag","via":"$via"}"""

  private fun up(endpoint: String) =
    JSONObject().put("via", "unifiedpush").put("endpoint", endpoint).put("p256dh", "BP").put("auth", "AU")

  @Test fun theNodeIsEncodedAsThePageEncodesIt() {
    // ui/test/android-push.test.ts pins the page's encodeNode to the same text.
    assertEquals("eyJlIjoiaHR0cHM6Ly91cC5leGFtcGxlL25ldyIsImsiOiJCUCIsImEiOiJBVSIsInQiOiJUQUcifQ", PushTargets.encodeNode("https://up.example/new", "BP", "AU", "TAG"))
  }

  @Test fun aNewEndpointDeclaresEveryRegistrationMadeWithTheOldOneAndOnlyThose() {
    val old = PushTargets.encodeNode("https://up.example/old", "BP", "AU", "TAG")
    PushTargets.remember(ctx, registered("Ann@X", old))
    PushTargets.remember(ctx, registered("bob@x", "fcm-token-1", via = "fcm"))
    // Not a registration: ignored.
    PushTargets.remember(ctx, """{"acc":"c@x"}""")
    PushTargets.remember(ctx, "nonsense")
    assertEquals(2, PushTargets.all(ctx).size)
    // The same endpoint: nothing.
    assertTrue(PushTargets.changes(PushTargets.all(ctx), up("https://up.example/old")).isEmpty())
    val c = PushTargets.changes(PushTargets.all(ctx), up("https://up.example/new")).single()
    assertEquals("Ann@X", c.acc)
    val args = c.setTarget
    assertEquals("push.x", args.getString("serviceJid"))
    assertEquals(PushTargets.encodeNode("https://up.example/new", "BP", "AU", "TAG"), args.getString("node"))
    assertEquals(JSONObject(options).toString(), args.getJSONObject("options").toString())
    assertTrue(args.getBoolean("muteLists"))
    assertEquals(old, c.removeTarget.getString("node"))
    // A new FCM token: the FCM registration only.
    val f = PushTargets.changes(PushTargets.all(ctx), JSONObject().put("via", "fcm").put("token", "fcm-token-2")).single()
    assertEquals("bob@x", f.acc)
    assertEquals("fcm-token-2", f.setTarget.getString("node"))
    // No token or endpoint yet, or no way at all: nothing.
    assertTrue(PushTargets.changes(PushTargets.all(ctx), JSONObject().put("via", "fcm")).isEmpty())
    assertTrue(PushTargets.changes(PushTargets.all(ctx), JSONObject().put("via", "")).isEmpty())
  }

  @Test fun appliedTheNewNodeGoesFirstTheOldIsWithdrawnAndARefusalStaysToDo() {
    PushTargets.remember(ctx, registered("ann@x", "fcm-token-1", via = "fcm"))
    PushTargets.remember(ctx, registered("bob@x", "fcm-token-1", via = "fcm", tag = "T2"))
    val sent = ArrayList<String>()
    val changes = PushTargets.changes(PushTargets.all(ctx), JSONObject().put("via", "fcm").put("token", "fcm-token-2"))
    val ok = PushTargets.apply(ctx, changes) { m, method, args ->
      sent.add("$m $method ${JSONObject(args).getString("acc")} ${JSONObject(args).getString("node")}")
      if (method == "set_target" && args.contains("bob@x")) """{"error":"not connected"}""" else """{"ok":""}"""
    }
    assertFalse(ok)
    assertEquals(
      listOf("push set_target ann@x fcm-token-2", "push remove_target ann@x fcm-token-1", "push set_target bob@x fcm-token-2").sorted(),
      sent.sorted(),
    )
    // ann's stands now; bob's is still to declare.
    assertEquals(listOf("bob@x"), PushTargets.changes(PushTargets.all(ctx), JSONObject().put("via", "fcm").put("token", "fcm-token-2")).map { it.acc })
  }

  // Forge #264: a public target was skipped (`via` neither fcm nor unifiedpush), so a new token waited for the page.
  @Test fun aNewTokenReachesAPublicTargetThroughTheRegisterCommandAndOwnServerTargetsAreLeftAsTheyAre() {
    val pub = """{"acc":"ann@far","service":"push.another.im","node":"fcm-token-1","options":{"pushModule":"android"},"muteLists":false,"tag":"T1","via":"public"}"""
    PushTargets.remember(ctx, pub)
    PushTargets.remember(ctx, registered("bob@x", "fcm-token-1", via = "fcm", tag = "T2"))
    val all = PushTargets.changes(PushTargets.all(ctx), JSONObject().put("via", "fcm").put("token", "fcm-token-2"))
    val c = all.single { it.acc == "ann@far" }
    assertEquals("set_public_target", c.method)
    assertEquals(
      JSONObject().put("acc", "ann@far").put("serviceJid", "push.another.im").put("node", "fcm-token-2").put("module", "android").put("tag", "T1").put("muteLists", false).put("sealedMentions", true).toString(),
      c.setTarget.toString(),
    )
    assertEquals("fcm-token-1", c.removeTarget.getString("node"))
    // The own server's registration as before: set_target with its options.
    assertEquals("set_target", all.single { it.acc == "bob@x" }.method)
    // A public target made over UnifiedPush follows the endpoint, not the token; its way read from the node when the page did not say.
    val up = PushTargets.encodeNode("https://up.example/old", "BP", "AU", "T3")
    PushTargets.remember(ctx, """{"acc":"cid@far","service":"push.another.im","node":"$up","options":{"pushModule":"webpush"},"tag":"T3","via":"public"}""")
    PushTargets.remember(ctx, """{"acc":"dan@far","service":"push.another.im","node":"$up","options":{"pushModule":"webpush"},"tag":"T3","via":"public","way":"unifiedpush"}""")
    val moved = PushTargets.changes(PushTargets.all(ctx), up("https://up.example/new").put("token", "fcm-token-2"))
    assertEquals(setOf("cid@far", "dan@far"), moved.map { it.acc }.toSet())
    assertTrue(moved.all { it.public && it.setTarget.getString("node") == PushTargets.encodeNode("https://up.example/new", "BP", "AU", "T3") })
    // No module kept: nothing to register with.
    PushTargets.clear(ctx)
    PushTargets.remember(ctx, """{"acc":"eve@far","service":"push.another.im","node":"fcm-token-1","options":{},"tag":"T4","via":"public"}""")
    assertTrue(PushTargets.changes(PushTargets.all(ctx), JSONObject().put("via", "fcm").put("token", "fcm-token-2")).isEmpty())
  }

  @Test fun aPublicTargetsNewNodeKeepsItsApushFieldsAndTheChoiceOfTheMuteLists() {
    // What the page declared beside the module (PR #294): libtacky sends them only to an account server with a
    // mod_apush, and takes these three fields alone.
    PushTargets.remember(
      ctx,
      """{"acc":"ann@far","service":"push.another.im","node":"fcm-token-1","options":{"pushModule":"android","apushCalls":"also","apushEncryptionPublicKey":"KEY=","apushRead":"1","other":"x"},"muteLists":true,"tag":"T1","via":"public","way":"fcm"}""",
    )
    val args = PushTargets.changes(PushTargets.all(ctx), JSONObject().put("via", "fcm").put("token", "fcm-token-2")).single().setTarget
    assertEquals(JSONObject().put("apushCalls", "also").put("apushEncryptionPublicKey", "KEY=").put("apushRead", "1").toString(), args.getJSONObject("options").toString())
    assertTrue(args.getBoolean("muteLists"))
    assertEquals("android", args.getString("module"))
  }

  @Test fun aNewNodeAsksForSealedWakes() {
    for (via in listOf("fcm", "public")) {
      val t = PushTargets.parse(
        JSONObject().put("acc", "ann@x").put("service", "push.x").put("node", "old").put("options", JSONObject().put("pushModule", "fcm"))
          .put("muteLists", true).put("tag", "TAG").put("via", via).put("way", "fcm").toString()
      )!!
      val args = PushTargets.changes(listOf(t), JSONObject().put("via", "fcm").put("token", "new")).single().setTarget
      assertEquals(via, true, args.opt("sealedMentions"))
      // An argument of its own, never one of the server's options.
      assertFalse(args.optJSONObject("options")?.has("sealedMentions") ?: false)
    }
  }

  @Test fun aRefusedPublicRegistrationWaitsOneMinuteDoublingToAnHourAndOneThatStoodWaitsNoMore() {
    PushTargets.remember(ctx, """{"acc":"ann@far","service":"push.another.im","node":"fcm-token-1","options":{"pushModule":"android"},"tag":"T1","via":"public","way":"fcm"}""")
    val changes = PushTargets.changes(PushTargets.all(ctx), JSONObject().put("via", "fcm").put("token", "fcm-token-2"))
    val sent = ArrayList<String>()
    var answer = """{"error":"rate limited (resource-constraint)"}"""
    val request = { _: String, method: String, _: String -> sent.add(method); if (method == "set_public_target") answer else """{"ok":""}""" }
    val t0 = 1_000_000L
    assertFalse(PushTargets.apply(ctx, changes, t0, request))
    assertEquals(listOf("set_public_target"), sent)
    // Not again within the minute; nothing sent.
    assertFalse(PushTargets.due(ctx, "Ann@Far", t0 + 59_000))
    assertFalse(PushTargets.apply(ctx, changes, t0 + 59_000, request))
    assertEquals(1, sent.size)
    // Refused again: two minutes, and so on to an hour.
    assertFalse(PushTargets.apply(ctx, changes, t0 + 60_000, request))
    assertFalse(PushTargets.due(ctx, "ann@far", t0 + 60_000 + 119_000))
    assertTrue(PushTargets.due(ctx, "ann@far", t0 + 60_000 + 120_000))
    assertEquals(3_600_000L, PushTargets.nextDelay(2_400_000L))
    assertEquals(3_600_000L, PushTargets.nextDelay(3_600_000L))
    // Asked every 30 s through an hour of refusals: within apushd's 10 commands an hour.
    PushTargets.stood(ctx, "ann@far")
    sent.clear()
    for (k in 0 until 120) PushTargets.apply(ctx, changes, t0 + k * 30_000L, request)
    assertTrue(sent.size in 2..10)
    // Stood: the old node withdrawn, the new one kept, no wait any more.
    answer = """{"ok":""}"""
    sent.clear()
    assertTrue(PushTargets.apply(ctx, changes, t0 + 10 * 3_600_000L, request))
    assertEquals(listOf("set_public_target", "remove_target"), sent)
    assertTrue(PushTargets.due(ctx, "ann@far", t0 + 10 * 3_600_000L))
    assertEquals("fcm-token-2", PushTargets.all(ctx).single().node)
  }

  @Test fun forgottenByAccountByTagOrAllAndTheWishKeptApart() {
    PushTargets.remember(ctx, registered("ann@x", "n1", tag = "T1"))
    PushTargets.remember(ctx, registered("bob@x", "n2", tag = "T2"))
    PushTargets.want(ctx, true)
    assertTrue(PushTargets.wanted(ctx))
    PushTargets.forgetTag(ctx, "T1")
    assertEquals(listOf("bob@x"), PushTargets.all(ctx).map { it.acc })
    PushTargets.forget(ctx, "Bob@X")
    assertTrue(PushTargets.all(ctx).isEmpty())
    assertTrue(PushTargets.wanted(ctx))
    PushTargets.clear(ctx)
    assertFalse(PushTargets.wanted(ctx))
  }
}
