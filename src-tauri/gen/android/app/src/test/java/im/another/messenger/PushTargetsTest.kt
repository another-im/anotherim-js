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

  // M12: a public target (push.another.im) is registered again for a new node, with its module and tag.
  @Test fun aPublicTargetIsRegisteredAgainForANewNode() {
    val old = PushTargets.encodeNode("https://up.example/old", "BP", "AU", "PT")
    PushTargets.remember(ctx, """{"acc":"ann@far.example","service":"push.another.im","node":"$old","options":{"pushModule":"anotherimWeb"},"muteLists":false,"tag":"PT","via":"public"}""")
    PushTargets.remember(ctx, """{"acc":"bob@far.example","service":"push.another.im","node":"fcm-token-1","options":{"pushModule":"anotherimFcm"},"muteLists":false,"tag":"PB","via":"public"}""")
    val c = PushTargets.changes(PushTargets.all(ctx), up("https://up.example/new")).single()
    assertEquals("set_public_target", c.method)
    val args = c.setTarget
    assertEquals("ann@far.example", args.getString("acc"))
    assertEquals("push.another.im", args.getString("serviceJid"))
    assertEquals(PushTargets.encodeNode("https://up.example/new", "BP", "AU", "PT"), args.getString("node"))
    assertEquals("anotherimWeb", args.getString("module"))
    assertEquals("PT", args.getString("tag"))
    assertEquals(old, c.removeTarget.getString("node"))
    // The FCM one for a new token.
    val f = PushTargets.changes(PushTargets.all(ctx), JSONObject().put("via", "fcm").put("token", "fcm-token-2")).single()
    assertEquals("bob@far.example", f.acc)
    assertEquals("set_public_target", f.method)
    val sent = ArrayList<String>()
    PushTargets.apply(ctx, listOf(c)) { m, method, _ -> sent.add("$m $method"); """{"ok":""}""" }
    assertEquals(listOf("push set_public_target", "push remove_target"), sent)
  }
}
