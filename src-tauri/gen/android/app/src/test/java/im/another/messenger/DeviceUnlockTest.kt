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

  @Before fun useThePlainSealer() {
    DeviceUnlock.sealer = sealer
  }

  @After fun putTheKeystoreBack() {
    DeviceUnlock.sealer = before
    ctx.dir.listFiles()?.forEach { it.delete() }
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

  @Test fun theBackendsRepliesAsNativeCallsGivesThem() {
    assertEquals("", DeviceUnlock.refusal("""{"ok":null}"""))
    assertEquals("", DeviceUnlock.refusal("""{"ok":""}"""))
    assertEquals("incorrect key", DeviceUnlock.refusal("""{"error":"incorrect key"}"""))
    assertEquals("the backend's reply was not understood", DeviceUnlock.refusal("nope"))
  }
}
