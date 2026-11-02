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
    DeviceUnlock.restartedForTest()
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

  // -- database encryption off (the user, 2026-11-02) --------------------------

  @Test fun decryptingTheStoreForgetsBothKeysOnceItIsPlaintext() {
    DeviceUnlock.turnOn(ctx, Backend().request)
    PresenceUnlock.turnOnWith(ctx, FakePresencePrompt(), "t", "s") { "" }

    val backend = Backend()
    assertEquals("", DeviceUnlock.decrypt(ctx, backend.request))
    assertEquals(listOf("storage" to "decrypt"), backend.sent.map { it.first to it.second })
    assertFalse(DeviceUnlock.saved(ctx))
    assertFalse(PresenceUnlock.saved(ctx))
    assertNull(sealer.key)
    assertNull(presence.key)
    assertEquals(0, ctx.dir.list()!!.size)
  }

  @Test fun aDecryptTheStoreRefusesKeepsBothKeys() {
    DeviceUnlock.turnOn(ctx, Backend().request)
    PresenceUnlock.turnOnWith(ctx, FakePresencePrompt(), "t", "s") { "" }
    val k1 = DeviceUnlock.key(ctx)

    val refused = Backend { """{"error":"storage migration failed: no space left on device"}""" }
    assertEquals("storage migration failed: no space left on device", DeviceUnlock.decrypt(ctx, refused.request))
    assertTrue(DeviceUnlock.saved(ctx))
    assertTrue(PresenceUnlock.saved(ctx))
    assertArrayEquals(k1, DeviceUnlock.key(ctx))
  }

  @Test fun aDecryptNotAnsweredInTimeStillForgetsTheKeysOfAStoreNowPlaintext() {
    DeviceUnlock.turnOn(ctx, Backend().request)
    PresenceUnlock.turnOnWith(ctx, FakePresencePrompt(), "t", "s") { "" }

    val late = Backend { method ->
      if (method == "decrypt") """{"error":"the backend did not answer storage decrypt"}""" else """{"ok":"plaintext"}"""
    }
    assertEquals("", DeviceUnlock.decrypt(ctx, late.request))
    assertEquals(listOf("decrypt", "status"), late.sent.map { it.second })
    assertFalse(DeviceUnlock.saved(ctx))
    assertFalse(PresenceUnlock.saved(ctx))
  }

  @Test fun aDecryptErrorOnAStoreStillEncryptedKeepsBothKeys() {
    DeviceUnlock.turnOn(ctx, Backend().request)
    PresenceUnlock.turnOnWith(ctx, FakePresencePrompt(), "t", "s") { "" }
    val k1 = DeviceUnlock.key(ctx)

    val late = Backend { method ->
      if (method == "decrypt") """{"error":"the backend did not answer storage decrypt"}""" else """{"ok":"unlocked"}"""
    }
    assertEquals("the backend did not answer storage decrypt", DeviceUnlock.decrypt(ctx, late.request))
    assertTrue(DeviceUnlock.saved(ctx))
    assertTrue(PresenceUnlock.saved(ctx))
    assertArrayEquals(k1, DeviceUnlock.key(ctx))
  }

  // -- encryption on by default (the user, 2026-10-25) -------------------------

  /** A store in `status` with `slots`, as `storage info` says it; every other request answered by `other`. */
  private fun infoStore(status: String, slots: List<String> = emptyList(), other: (String) -> String = { """{"ok":""}""" }) = Backend { method ->
    if (method == "info") JSONObject().put("ok", JSONObject().put("status", status).put("slots", org.json.JSONArray(slots)).put("split", false)).toString()
    else other(method)
  }

  @Test fun encryptingAPlaintextStoreMakesK1ItsOnlySlotThenSplitsWithK2AfterOnePrompt() {
    val backend = infoStore("plaintext")
    val main = Main()
    assertEquals("", DeviceUnlock.encrypt(ctx, backend.request, main))
    assertEquals(listOf("info", "encrypt", "split"), backend.sent.map { it.second })
    // the first and only slot: the key, no passphrase
    val encrypt = backend.sent[1].third
    assertEquals(setOf("key"), keys(encrypt))
    assertEquals(32, b64(encrypt, "key").size)
    assertArrayEquals(b64(encrypt, "key"), DeviceUnlock.key(ctx))
    // the split: K2 alone, after one prompt
    assertEquals(setOf("mainKey"), keys(backend.sent[2].third))
    assertArrayEquals(main.k2, b64(backend.sent[2].third, "mainKey"))
    assertEquals(1, main.asked)
    assertEquals(listOf("store-key.sealed"), ctx.dir.list()!!.toList())

    // a store marked for encryption is plaintext too
    val marked = infoStore("pending-encrypt")
    assertEquals("", DeviceUnlock.encrypt(ctx, marked.request, Main()))
    assertEquals(listOf("info", "encrypt", "split"), marked.sent.map { it.second })
  }

  @Test fun aCancelledOrFailedSplitLeavesTheStoreEncryptedInOneTier() {
    val cancelled = infoStore("plaintext")
    assertEquals("", DeviceUnlock.encrypt(ctx, cancelled.request, Main(cancel = true)))
    assertEquals(listOf("info", "encrypt"), cancelled.sent.map { it.second })
    assertArrayEquals(b64(cancelled.sent[1].third, "key"), DeviceUnlock.key(ctx))

    val failed = infoStore("plaintext") { m -> if (m == "split") """{"error":"storage is still being re-keyed"}""" else """{"ok":""}""" }
    assertEquals("", DeviceUnlock.encrypt(ctx, failed.request, Main()))
    assertEquals(listOf("info", "encrypt", "split"), failed.sent.map { it.second })
    assertArrayEquals(b64(failed.sent[1].third, "key"), DeviceUnlock.key(ctx))

    // the phone locked under the window: no prompt, no split, still encrypted
    val locked = infoStore("plaintext")
    assertEquals("", DeviceUnlock.encrypt(ctx, locked.request, null))
    assertEquals(listOf("info", "encrypt"), locked.sent.map { it.second })
    assertTrue(DeviceUnlock.saved(ctx))
  }

  @Test fun aKeyTheStoreDoesNotTakeIsNotKept() {
    val refused = infoStore("plaintext") { """{"error":"local storage encryption requires persistent storage"}""" }
    val main = Main()
    assertEquals("local storage encryption requires persistent storage", DeviceUnlock.encrypt(ctx, refused.request, main))
    assertFalse(DeviceUnlock.saved(ctx))
    assertEquals(0, main.asked)
    assertEquals(0, ctx.dir.list()!!.size)

    val noInfo = Backend { """{"error":"no such module"}""" }
    assertEquals("no such module", DeviceUnlock.encrypt(ctx, noInfo.request, main))
    assertEquals(listOf("info"), noInfo.sent.map { it.second })
  }

  @Test fun encryptingAgainIsDoneWhereThisPhoneKeepsTheDeviceSlotsKey() {
    val first = infoStore("plaintext")
    DeviceUnlock.encrypt(ctx, first.request, Main())
    val k1 = DeviceUnlock.key(ctx)!!

    for (status in listOf("unlocked", "locked", "call")) {
      val again = infoStore(status, listOf("device"))
      val main = Main()
      assertEquals("", DeviceUnlock.encrypt(ctx, again.request, main))
      assertEquals(listOf("info"), again.sent.map { it.second })
      assertEquals(0, main.asked)
    }
    assertArrayEquals(k1, DeviceUnlock.key(ctx))

    // encrypted, but not with this phone's key: libtacky's words, nothing touched
    val passphrase = infoStore("unlocked", listOf("passphrase"))
    assertEquals("storage is not plaintext", DeviceUnlock.encrypt(ctx, passphrase.request, Main()))
    assertEquals(listOf("info"), passphrase.sent.map { it.second })
    assertArrayEquals(k1, DeviceUnlock.key(ctx))
    DeviceUnlock.forget(ctx)
    val slotButNoKey = infoStore("locked", listOf("device"))
    assertEquals("storage is not plaintext", DeviceUnlock.encrypt(ctx, slotButNoKey.request, Main()))
  }

  @Test fun startingOverForgetsTheOldKeysAndTheirKeystoreEntriesBeforeMakingNewOnes() {
    // what the phone kept for the store that was destroyed (Start over), K1 and K2
    DeviceUnlock.turnOn(ctx, Backend().request)
    val oldK1 = DeviceUnlock.key(ctx)!!
    val oldSealing = sealer.key
    PresenceUnlock.turnOnWith(ctx, FakePresencePrompt(), "t", "s") { "" }
    val oldPresence = presence.key
    assertTrue(PresenceUnlock.saved(ctx))

    val fresh = infoStore("plaintext")
    assertEquals("", DeviceUnlock.encrypt(ctx, fresh.request, Main(cancel = true)))
    val newK1 = b64(fresh.sent[1].third, "key")
    assertFalse(oldK1.contentEquals(newK1))
    assertArrayEquals(newK1, DeviceUnlock.key(ctx))
    // new Keystore entries, the presence key's gone until the split makes one
    assertTrue(sealer.key != null && sealer.key !== oldSealing)
    assertNull(presence.key)
    assertTrue(oldPresence != null)
    assertFalse(PresenceUnlock.saved(ctx))
  }

  @Test fun theEncryptShapeAndTheSlotReading() {
    val k1 = ByteArray(32) { 5 }
    assertEquals(setOf("key"), keys(DeviceUnlock.encryptArgs(k1)))
    assertArrayEquals(k1, b64(DeviceUnlock.encryptArgs(k1), "key"))
    val info = JSONObject().put("slots", org.json.JSONArray(listOf("passphrase", "device")))
    assertTrue(DeviceUnlock.hasSlot(info, "device"))
    assertFalse(DeviceUnlock.hasSlot(info, "pin"))
    assertFalse(DeviceUnlock.hasSlot(JSONObject(), "device"))
    assertFalse(DeviceUnlock.hasSlot("locked", "device"))
    // the plain sealer cannot say StrongBox, and nothing throws
    assertFalse(DeviceUnlock.strongBox())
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

  // -- the key being put in place (the audit of 2026-10-26, finding 2) -----------

  private val late = "storage migration could not finish (rename refused); restart to complete it"

  /** A store that unlocks only with `k1` as its `key`, as libtacky's once its swap finished; `status` for openMain. */
  private fun keyedTo(k1: ByteArray, status: String = "locked"): Backend {
    lateinit var b: Backend
    b = Backend { method ->
      when {
        method == "status" -> JSONObject().put("ok", status).toString()
        method == "unlock" && !b64(b.sent.last().third, "key").contentEquals(k1) -> """{"error":"incorrect key"}"""
        else -> """{"ok":null}"""
      }
    }
    return b
  }

  @Test fun anEncryptThatFailsAfterTheSwapKeepsTheNewKeyAndTheNextStartOpensWithIt() {
    val backend = infoStore("plaintext") { m -> if (m == "encrypt") """{"error":"$late"}""" else """{"ok":""}""" }
    assertEquals(late, DeviceUnlock.encrypt(ctx, backend.request, Main()))
    val k1 = b64(backend.sent[1].third, "key")
    // kept, under its new name, and read as the device's key
    assertTrue(DeviceUnlock.saved(ctx))
    assertEquals(listOf("store-key.sealed.new"), ctx.dir.list()!!.toList())
    assertArrayEquals(k1, DeviceUnlock.key(ctx))

    // asked again in the same process (the store still says plaintext):
    // nothing forgotten, nothing new made over it
    val again = infoStore("plaintext")
    assertEquals(DeviceUnlock.UNSETTLED, DeviceUnlock.encrypt(ctx, again.request, Main()))
    assertEquals(listOf("info"), again.sent.map { it.second })
    assertArrayEquals(k1, DeviceUnlock.key(ctx))

    // the next start: libtacky finished the swap, the store is locked under k1
    DeviceUnlock.restartedForTest()
    val locked = infoStore("locked", listOf("device"))
    assertEquals("", DeviceUnlock.encrypt(ctx, locked.request, Main()))
    assertEquals("", DeviceUnlock.open(ctx, keyedTo(k1).request))
    assertEquals(listOf("store-key.sealed"), ctx.dir.list()!!.toList())
    assertArrayEquals(k1, DeviceUnlock.key(ctx))
  }

  @Test fun aRefusalBeforeAnythingWasWrittenStillDropsTheNewKey() {
    for (err in listOf("storage is not plaintext", "a storage migration is unfinished; restart to complete it", "storage is locked")) {
      val backend = infoStore("plaintext") { m -> if (m == "encrypt") """{"error":"$err"}""" else """{"ok":""}""" }
      assertEquals(err, DeviceUnlock.encrypt(ctx, backend.request, Main()))
      assertEquals(0, ctx.dir.list()!!.size)
    }
    assertTrue(DeviceUnlock.refusedBeforeWriting("storage is not unlocked"))
    assertFalse(DeviceUnlock.refusedBeforeWriting(late))
    assertFalse(DeviceUnlock.refusedBeforeWriting("storage migration left accounts.db unreadable"))
    assertFalse(DeviceUnlock.refusedBeforeWriting("the backend's reply was not understood"))
  }

  @Test fun aRequestThatThrowsAfterTheKeyWentOutKeepsIt() {
    val throwing = DeviceUnlock.Request { _, method, _ -> if (method == "set_device_key") throw IllegalStateException("the backend went away") else """{"ok":""}""" }
    assertEquals("the backend went away", DeviceUnlock.turnOn(ctx, throwing))
    assertEquals(listOf("store-key.sealed.new"), ctx.dir.list()!!.toList())
  }

  @Test fun aProcessThatDiedBeforeTheRenameLeavesAKeyTheNextStartFindsAndSettles() {
    val on = Backend()
    DeviceUnlock.turnOn(ctx, on.request)
    val k1 = on.key(0)
    // as if the process died between the store's answer and the rename
    assertTrue(File(ctx.dir, "store-key.sealed").renameTo(File(ctx.dir, "store-key.sealed.new")))
    assertTrue(DeviceUnlock.saved(ctx))
    assertArrayEquals(k1, Base64.getDecoder().decode(DeviceUnlock.args(ctx)!!.getString("key")))
    assertEquals("", DeviceUnlock.open(ctx, keyedTo(k1).request))
    assertEquals(listOf("store-key.sealed"), ctx.dir.list()!!.toList())
  }

  @Test fun anUnclearKeyChangeIsSettledByWhicheverKeyOpensTheStore() {
    val on = Backend()
    DeviceUnlock.turnOn(ctx, on.request)
    // set_device_key wrote the call keyring, then failed on the main one
    val half = Backend { """{"error":"cannot write data.keys"}""" }
    assertEquals("cannot write data.keys", DeviceUnlock.turnOn(ctx, half.request))
    val new = half.key(0)
    assertEquals(setOf("store-key.sealed", "store-key.sealed.new"), ctx.dir.list()!!.toSet())
    // nothing new over it before a restart
    assertEquals(DeviceUnlock.UNSETTLED, DeviceUnlock.turnOn(ctx, Backend().request))

    // the store took the new key: open tries the kept one, then the new one, and keeps it
    val takesNew = keyedTo(new)
    assertEquals("", DeviceUnlock.open(ctx, takesNew.request))
    assertEquals(2, takesNew.sent.size)
    assertEquals(listOf("store-key.sealed"), ctx.dir.list()!!.toList())
    assertArrayEquals(new, DeviceUnlock.key(ctx))

    // the other way, through open-main: the store kept the old key, and the new one goes
    DeviceUnlock.turnOn(ctx, Backend { """{"error":"cannot write data.keys"}""" }.request)
    assertEquals(setOf("store-key.sealed", "store-key.sealed.new"), ctx.dir.list()!!.toSet())
    val main = Main()
    val takesOld = keyedTo(new)
    assertEquals("", DeviceUnlock.openMain(ctx, takesOld.request, main))
    assertEquals(1, main.asked)
    assertEquals(listOf("status", "unlock"), takesOld.sent.map { it.second })
    assertEquals(listOf("store-key.sealed"), ctx.dir.list()!!.toList())
    assertArrayEquals(new, DeviceUnlock.key(ctx))

    // and a key that opens nothing is the kept key's refusal
    val neither = keyedTo(ByteArray(32))
    assertEquals("incorrect key", DeviceUnlock.open(ctx, neither.request))
  }

  /*
   * The audit of 2026-10-27, finding 2: a K1 the store took but that cannot
   * be renamed into place is unsettled; a second `on` in the same process
   * must not write over it, or lose it to a refusal.
   */
  @Test fun aKeyTheStoreTookButThatCannotBeRenamedIsNeverWrittenOver() {
    val on = Backend()
    assertEquals("", DeviceUnlock.turnOn(ctx, on.request))
    val k1 = on.key(0)
    // the rename into place blocked from now on: a directory where the file goes
    assertTrue(File(ctx.dir, "store-key.sealed").renameTo(File(ctx.dir, "store-key.sealed.new")))
    val f = File(ctx.dir, "store-key.sealed")
    f.mkdirs()
    File(f, "x").writeText("x")
    try {
      // the store opens with it from its new name; the rename fails again
      assertEquals("", DeviceUnlock.open(ctx, keyedTo(k1).request))
      assertArrayEquals(k1, DeviceUnlock.key(ctx))
      // a second `on`, refused before anything was written: k1 is still there
      val refused = Backend { """{"error":"storage is not unlocked"}""" }
      DeviceUnlock.turnOn(ctx, refused.request)
      assertArrayEquals(k1, DeviceUnlock.key(ctx))
    } finally {
      f.deleteRecursively()
    }
  }

  @Test fun aKeyTheStoreTookJustNowButThatCannotBeRenamedIsNeverWrittenOver() {
    val f = File(ctx.dir, "store-key.sealed")
    f.mkdirs()
    File(f, "x").writeText("x")
    try {
      val on = Backend()
      assertEquals("", DeviceUnlock.turnOn(ctx, on.request))
      val k1 = on.key(0)
      assertArrayEquals(k1, DeviceUnlock.key(ctx))
      val refused = Backend { """{"error":"storage is not unlocked"}""" }
      DeviceUnlock.turnOn(ctx, refused.request)
      assertArrayEquals(k1, DeviceUnlock.key(ctx))
    } finally {
      f.deleteRecursively()
    }
  }

  @Test fun theSealedKeyIsOnTheDiskBeforeTheStoreGetsItAndItsRenameIsSyncedAfter() {
    // The audit of 2026-10-27, finding 4.
    val order = ArrayList<String>()
    Durable.seen = { synchronized(order) { order.add(it) } }
    try {
      val on = Backend { m -> synchronized(order) { order.add("give:$m") }; """{"ok":null}""" }
      assertEquals("", DeviceUnlock.turnOn(ctx, on.request))
      assertEquals(listOf("file:store-key.sealed.new", "give:set_device_key", "dir:${ctx.dir.name}"), order)
    } finally {
      Durable.seen = null
    }
  }
}
