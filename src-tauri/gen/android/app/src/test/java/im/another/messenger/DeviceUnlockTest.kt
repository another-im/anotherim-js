package im.another.messenger

import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.File
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/*
 * "Unlock with this device" (DeviceUnlock): the store's `device` slot
 * turned on, off and used, with a plain AES-GCM key standing in for the
 * Keystore's and a list of requests standing in for the backend.
 */
class DeviceUnlockTest {
  /** AES-GCM under a key of the JVM's, made at the first seal: what KeystoreSealer does, minus the Keystore. */
  private class PlainSealer : DeviceUnlock.Sealer {
    var key: SecretKey? = null

    override fun seal(plain: ByteArray): ByteArray {
      val k = key ?: newKey().also { key = it }
      val c = Cipher.getInstance("AES/GCM/NoPadding")
      c.init(Cipher.ENCRYPT_MODE, k)
      return c.iv + c.doFinal(plain)
    }

    override fun open(sealed: ByteArray): ByteArray {
      val c = Cipher.getInstance("AES/GCM/NoPadding")
      c.init(Cipher.DECRYPT_MODE, key ?: error("no key"), GCMParameterSpec(128, sealed, 0, 12))
      return c.doFinal(sealed, 12, sealed.size - 12)
    }

    override fun forget() {
      key = null
    }
  }

  private companion object {
    fun newKey(): SecretKey = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
  }

  /** The backend: every request kept, each answered by `answer`. */
  private class Backend(var answer: (String) -> String = { """{"ok":null}""" }) {
    val sent = ArrayList<Triple<String, String, JSONObject>>()
    val request = DeviceUnlock.Request { module, method, args ->
      sent.add(Triple(module, method, JSONObject(args)))
      answer(method)
    }

    fun key(i: Int): ByteArray = Base64.getDecoder().decode(sent[i].third.getString("key"))
  }

  private val ctx = FakeContext()
  private val sealer = PlainSealer()
  private val before = DeviceUnlock.sealer
  private val presence = PlainPresenceSealer()
  private val presenceBefore = PresenceUnlock.sealer

  @Before fun useThePlainSealer() {
    DeviceUnlock.sealer = sealer
    PresenceUnlock.sealer = presence
  }

  @After fun putTheKeystoreBack() {
    DeviceUnlock.sealer = before
    PresenceUnlock.sealer = presenceBefore
    ctx.dir.listFiles()?.forEach { it.delete() }
  }

  /** K2 as the bridge's prompt would release it: a fixed key, counted, zeroed after use; or the person backing out. */
  private class Main(val k2: ByteArray = ByteArray(32) { (it + 1).toByte() }, var cancel: Boolean = false) : DeviceUnlock.MainKey {
    var asked = 0

    override fun with(use: (ByteArray) -> String): String {
      asked++
      if (cancel) return PresenceUnlock.CANCELLED
      val k = k2.copyOf()
      try {
        return use(k)
      } finally {
        k.fill(0)
      }
    }
  }

  private fun b64(o: JSONObject, name: String): ByteArray = Base64.getDecoder().decode(o.getString(name))

  private fun keys(o: JSONObject) = o.keys().asSequence().toSet()

  /** A backend that answers `storage info` and `storage status` as a store in that state would. */
  private fun store(status: String = "unlocked", split: Any? = true) = Backend { method ->
    when (method) {
      "info" -> JSONObject().put("ok", JSONObject().put("status", status).apply { if (split != null) put("split", split) }).toString()
      "status" -> JSONObject().put("ok", status).toString()
      else -> """{"ok":""}"""
    }
  }

  @Test fun turningOnGivesTheStoreARandomKeyAndKeepsItSealed() {
    val backend = Backend()
    assertFalse(DeviceUnlock.saved(ctx))
    assertEquals("", DeviceUnlock.turnOn(ctx, backend.request))
    assertEquals("storage" to "set_device_key", backend.sent[0].first to backend.sent[0].second)
    val given = backend.key(0)
    assertEquals(32, given.size)
    assertTrue(DeviceUnlock.saved(ctx))
    // what is kept is the same key, and not as itself
    assertArrayEquals(given, DeviceUnlock.key(ctx))
    val file = File(ctx.dir, "store-key.sealed").readBytes()
    assertFalse(String(file, Charsets.ISO_8859_1).contains(String(given, Charsets.ISO_8859_1)))
    assertEquals(listOf("store-key.sealed"), ctx.dir.list()!!.toList())

    // again: a new key, which replaces the first
    DeviceUnlock.turnOn(ctx, backend.request)
    assertFalse(given.contentEquals(backend.key(1)))
    assertArrayEquals(backend.key(1), DeviceUnlock.key(ctx))
  }

  @Test fun aKeyTheStoreRefusesIsNotKept() {
    val backend = Backend { """{"error":"storage is not unlocked"}""" }
    assertEquals("storage is not unlocked", DeviceUnlock.turnOn(ctx, backend.request))
    assertFalse(DeviceUnlock.saved(ctx))
    assertEquals(0, ctx.dir.list()!!.size)

    // a key already kept stays when a new one is refused
    val ok = Backend()
    DeviceUnlock.turnOn(ctx, ok.request)
    DeviceUnlock.turnOn(ctx, backend.request)
    assertArrayEquals(ok.key(0), DeviceUnlock.key(ctx))
  }

  @Test fun openingSendsTheKeptKeyAsUnlocksKey() {
    val on = Backend()
    DeviceUnlock.turnOn(ctx, on.request)
    val backend = Backend()
    assertEquals("", DeviceUnlock.open(ctx, backend.request))
    assertEquals("storage" to "unlock", backend.sent[0].first to backend.sent[0].second)
    assertEquals(setOf("key"), backend.sent[0].third.keys().asSequence().toSet())
    assertArrayEquals(on.key(0), backend.key(0))
    // the push job's arguments are the same
    assertArrayEquals(on.key(0), Base64.getDecoder().decode(DeviceUnlock.args(ctx)!!.getString("key")))

    val refused = Backend { """{"error":"incorrect key"}""" }
    assertEquals("incorrect key", DeviceUnlock.open(ctx, refused.request))
  }

  @Test fun nothingKeptOrNothingThatOpensMeansNoKey() {
    val backend = Backend()
    assertNull(DeviceUnlock.key(ctx))
    assertNull(DeviceUnlock.args(ctx))
    assertTrue(DeviceUnlock.open(ctx, backend.request).isNotEmpty())
    assertTrue(backend.sent.isEmpty())

    // the Keystore's key gone (a wipe, a restore onto another phone): the file opens nothing
    DeviceUnlock.turnOn(ctx, backend.request)
    sealer.key = newKey()
    assertNull(DeviceUnlock.key(ctx))
    assertNull(DeviceUnlock.args(ctx))
    // a file of another version is not read
    File(ctx.dir, "store-key.sealed").writeBytes(byteArrayOf(9, 1, 2, 3))
    assertNull(DeviceUnlock.key(ctx))
  }

  @Test fun turningOffClearsTheSlotThenForgetsTheKey() {
    DeviceUnlock.turnOn(ctx, Backend().request)
    val refused = Backend { """{"error":"storage is not unlocked"}""" }
    assertEquals("storage is not unlocked", DeviceUnlock.turnOff(ctx, refused.request))
    assertTrue(DeviceUnlock.saved(ctx))

    val backend = Backend()
    assertEquals("", DeviceUnlock.turnOff(ctx, backend.request))
    assertEquals("storage" to "clear_device_key", backend.sent[0].first to backend.sent[0].second)
    assertFalse(DeviceUnlock.saved(ctx))
    assertNull(sealer.key)

    // a slot already gone (the store decrypted since) counts as off
    assertEquals("", DeviceUnlock.turnOn(ctx, Backend().request))
    val gone = Backend { """{"error":"storage has no device slot"}""" }
    assertEquals("", DeviceUnlock.turnOff(ctx, gone.request))
    assertFalse(DeviceUnlock.saved(ctx))
  }

  // -- the split vault (the split-vault design, 2026-10-20) -------------------

  @Test fun turningOnASplitStoreGivesItBothDeviceKeysAfterOnePrompt() {
    val backend = store(split = true)
    val main = Main()
    assertEquals("", DeviceUnlock.turnOn(ctx, backend.request, main))
    assertEquals(listOf("info", "set_device_key"), backend.sent.map { it.second })
    val args = backend.sent[1].third
    assertEquals(setOf("key", "mainKey"), keys(args))
    assertArrayEquals(main.k2, b64(args, "mainKey"))
    assertArrayEquals(b64(args, "key"), DeviceUnlock.key(ctx))
    assertEquals(1, main.asked)

    // the wire's other spellings of true
    for (yes in listOf<Any>(1, "1", "true")) {
      val b = store(split = yes)
      DeviceUnlock.turnOn(ctx, b.request, main)
      assertTrue(b.sent[1].third.has("mainKey"))
    }
  }

  @Test fun turningOnAnUnsplitStoreSendsTheDeviceKeyAloneWithNoPrompt() {
    for (split in listOf<Any?>(false, 0, null)) {
      val backend = store(split = split)
      val main = Main()
      assertEquals("", DeviceUnlock.turnOn(ctx, backend.request, main))
      assertEquals(listOf("info", "set_device_key"), backend.sent.map { it.second })
      assertEquals(setOf("key"), keys(backend.sent[1].third))
      assertEquals(0, main.asked)
    }
  }

  @Test fun turningOnASplitStoreTheBackendRefusesOrThePersonCancelsKeepsNothing() {
    val cancelled = store(split = true)
    assertEquals(PresenceUnlock.CANCELLED, DeviceUnlock.turnOn(ctx, cancelled.request, Main(cancel = true)))
    assertEquals(listOf("info"), cancelled.sent.map { it.second })
    assertFalse(DeviceUnlock.saved(ctx))

    val refused = Backend { """{"error":"storage is locked"}""" }
    assertEquals("storage is locked", DeviceUnlock.turnOn(ctx, refused.request, Main()))
    assertFalse(DeviceUnlock.saved(ctx))
  }

  @Test fun openSendsTheCallTierKeyAlone() {
    DeviceUnlock.turnOn(ctx, Backend().request)
    val backend = store(status = "locked")
    assertEquals("", DeviceUnlock.open(ctx, backend.request))
    assertEquals(listOf("unlock"), backend.sent.map { it.second })
    assertEquals(setOf("key"), keys(backend.sent[0].third))
  }

  @Test fun openMainFromLockedSendsBothKeysAndFromCallTheMainKeyAlone() {
    DeviceUnlock.turnOn(ctx, Backend().request)
    val k1 = DeviceUnlock.key(ctx)!!

    val locked = store(status = "locked")
    val main = Main()
    assertEquals("", DeviceUnlock.openMain(ctx, locked.request, main))
    assertEquals(listOf("status", "unlock"), locked.sent.map { it.second })
    assertEquals(setOf("key", "mainKey"), keys(locked.sent[1].third))
    assertArrayEquals(k1, b64(locked.sent[1].third, "key"))
    assertArrayEquals(main.k2, b64(locked.sent[1].third, "mainKey"))
    assertEquals(1, main.asked)

    val call = store(status = "call")
    assertEquals("", DeviceUnlock.openMain(ctx, call.request, main))
    assertEquals(listOf("status", "unlock"), call.sent.map { it.second })
    assertEquals(setOf("mainKey"), keys(call.sent[1].third))
    assertArrayEquals(main.k2, b64(call.sent[1].third, "mainKey"))
    assertEquals(2, main.asked)
  }

  @Test fun openMainOnAStoreThatIsNotLockedOrWithoutTheCallKeyAsksNobody() {
    val main = Main()
    val open = store(status = "unlocked")
    assertEquals("storage is not locked", DeviceUnlock.openMain(ctx, open.request, main))
    assertEquals(listOf("status"), open.sent.map { it.second })
    val plain = store(status = "plaintext")
    assertEquals("storage is plaintext", DeviceUnlock.openMain(ctx, plain.request, main))
    // locked, and no K1 kept: no prompt for a key that cannot help alone
    val locked = store(status = "locked")
    assertEquals(DeviceUnlock.NO_KEY, DeviceUnlock.openMain(ctx, locked.request, main))
    assertEquals(0, main.asked)
  }

  @Test fun openMainPassesTheCancelAndTheStoresWordsThrough() {
    DeviceUnlock.turnOn(ctx, Backend().request)
    val call = store(status = "call")
    assertEquals(PresenceUnlock.CANCELLED, DeviceUnlock.openMain(ctx, call.request, Main(cancel = true)))
    assertEquals(listOf("status"), call.sent.map { it.second })

    val wrong = Backend { m -> if (m == "status") """{"ok":"call"}""" else """{"error":"incorrect key"}""" }
    assertEquals("incorrect key", DeviceUnlock.openMain(ctx, wrong.request, Main()))
  }

  @Test fun splitSendsTheMainKeyAndThePassphraseWhenThereIsOne() {
    val k2 = ByteArray(32) { 9 }
    val bare = DeviceUnlock.splitArgs(null, k2)
    assertEquals(setOf("mainKey"), keys(bare))
    assertArrayEquals(k2, b64(bare, "mainKey"))
    assertEquals(setOf("mainKey"), keys(DeviceUnlock.splitArgs("", k2)))
    val withPhrase = DeviceUnlock.splitArgs("correct horse", k2)
    assertEquals(setOf("passphrase", "mainKey"), keys(withPhrase))
    assertEquals("correct horse", withPhrase.getString("passphrase"))

    val backend = store()
    val main = Main()
    assertEquals("", DeviceUnlock.split(backend.request, main, "correct horse"))
    assertEquals("storage" to "split", backend.sent[0].first to backend.sent[0].second)
    assertEquals(setOf("passphrase", "mainKey"), keys(backend.sent[0].third))
    assertArrayEquals(main.k2, b64(backend.sent[0].third, "mainKey"))
    val refused = Backend { """{"error":"storage is already split"}""" }
    assertEquals("storage is already split", DeviceUnlock.split(refused.request, main, null))
    assertEquals(setOf("mainKey"), keys(refused.sent[0].third))
  }

  @Test fun theOtherRequestShapes() {
    val k1 = ByteArray(32) { 1 }
    val k2 = ByteArray(32) { 2 }
    assertEquals(setOf("key"), keys(DeviceUnlock.setDeviceKeyArgs(k1, null)))
    assertEquals(setOf("key", "mainKey"), keys(DeviceUnlock.setDeviceKeyArgs(k1, k2)))
    assertEquals(setOf("key"), keys(DeviceUnlock.unlockArgs(k1, null)))
    assertEquals(setOf("mainKey"), keys(DeviceUnlock.unlockArgs(null, k2)))
    assertEquals(setOf("key", "mainKey"), keys(DeviceUnlock.unlockArgs(k1, k2)))
    assertArrayEquals(k2, b64(DeviceUnlock.unlockArgs(k1, k2), "mainKey"))
  }

  @Test fun turningOffForgetsBothKeys() {
    DeviceUnlock.turnOn(ctx, Backend().request)
    PresenceUnlock.turnOnWith(ctx, FakePresencePrompt(), "t", "s") { "" }
    assertTrue(PresenceUnlock.saved(ctx))

    val backend = Backend()
    assertEquals("", DeviceUnlock.turnOff(ctx, backend.request))
    assertEquals(listOf("clear_device_key"), backend.sent.map { it.second })
    assertFalse(DeviceUnlock.saved(ctx))
    assertFalse(PresenceUnlock.saved(ctx))
    assertNull(sealer.key)
    assertNull(presence.key)
    assertEquals(0, ctx.dir.list()!!.size)
  }

  @Test fun theBackendsRepliesAsNativeCallsGivesThem() {
    assertEquals("locked", DeviceUnlock.answer("""{"ok":"locked"}"""))
    assertEquals("incorrect key", (DeviceUnlock.answer("""{"error":"incorrect key"}""") as DeviceUnlock.Failed).error)
    assertTrue(DeviceUnlock.isSplit(JSONObject().put("split", true)))
    assertFalse(DeviceUnlock.isSplit(JSONObject()))
    assertFalse(DeviceUnlock.isSplit("locked"))
    assertEquals("", DeviceUnlock.refusal("""{"ok":null}"""))
    assertEquals("", DeviceUnlock.refusal("""{"ok":""}"""))
    assertEquals("incorrect key", DeviceUnlock.refusal("""{"error":"incorrect key"}"""))
    assertEquals("the backend's reply was not understood", DeviceUnlock.refusal("nope"))
  }
}
