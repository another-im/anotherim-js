package im.another.messenger

import android.content.Context
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.File
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * AES-GCM under a key of the JVM's, made at the first seal: what
 * PresenceUnlock.KeystoreSealer does, minus the Keystore. [bound] stands
 * for a key bound to the person (a phone with a secure lock screen); false
 * is the phone without one. Used by DeviceUnlockTest too; not a test itself.
 */
class PlainPresenceSealer(var bound: Boolean = true) : PresenceUnlock.Sealer {
  var key: SecretKey? = null

  override fun authBound(context: Context): Boolean = bound

  override fun encrypter(context: Context): Cipher {
    val k = key ?: KeyGenerator.getInstance("AES").apply { init(256) }.generateKey().also { key = it }
    return Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, k) }
  }

  override fun decrypter(iv: ByteArray): Cipher =
    Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, key ?: error("no key"), GCMParameterSpec(128, iv)) }

  override fun forget() {
    key = null
  }
}

/** The person: says yes (the cipher back) or backs out, and counts the prompts. */
class FakePresencePrompt(var yes: Boolean = true) : PresenceUnlock.Prompt {
  var asked = 0
  var texts: Pair<String, String>? = null

  override fun ask(cipher: Cipher, title: String, subtitle: String): PresenceUnlock.Answer {
    asked++
    texts = title to subtitle
    return if (yes) PresenceUnlock.Answer(cipher, "") else PresenceUnlock.Answer(null, PresenceUnlock.CANCELLED)
  }
}

/*
 * The presence key, K2 of the split vault (PresenceUnlock): made, sealed and
 * opened through one prompt each, with a plain AES-GCM key standing in for
 * the Keystore's and a stand-in for BiometricPrompt.
 */
class PresenceUnlockTest {
  private val ctx = FakeContext()
  private val sealer = PlainPresenceSealer()
  private val prompt = FakePresencePrompt()
  private val before = PresenceUnlock.sealer

  @Before fun useThePlainSealer() {
    PresenceUnlock.sealer = sealer
  }

  @After fun putTheKeystoreBack() {
    PresenceUnlock.sealer = before
    ctx.dir.listFiles()?.forEach { it.delete() }
  }

  private fun sealed() = File(ctx.dir, PresenceUnlock.FILE)

  /** K2 as `open` gives it, copied out before it is zeroed. */
  private fun opened(): Pair<ByteArray?, String> {
    var out: Pair<ByteArray?, String> = null to ""
    PresenceUnlock.open(ctx, prompt, "t", "s") { key, err -> out = key?.copyOf() to err }
    return out
  }

  @Test fun aNewKeyIsSealedThroughOnePromptAndOpensThroughAnother() {
    assertFalse(PresenceUnlock.saved(ctx))
    var given: ByteArray? = null
    assertEquals("", PresenceUnlock.turnOnWith(ctx, prompt, "Unlock another.im", "Your messages") { k -> given = k.copyOf(); "" })
    assertEquals(1, prompt.asked)
    assertEquals("Unlock another.im" to "Your messages", prompt.texts)
    assertEquals(32, given!!.size)
    assertTrue(PresenceUnlock.saved(ctx))
    assertEquals(listOf(PresenceUnlock.FILE), ctx.dir.list()!!.toList())

    val (key, err) = opened()
    assertEquals("", err)
    assertArrayEquals(given, key)
    assertEquals(2, prompt.asked)

    // on again: the kept key, released through one prompt, not a new one
    var again: ByteArray? = null
    assertEquals("", PresenceUnlock.turnOnWith(ctx, prompt, "t", "s") { k -> again = k.copyOf(); "" })
    assertArrayEquals(given, again)
    assertEquals(3, prompt.asked)
  }

  @Test fun theFileIsVersionOneThenIvThenCiphertext() {
    var given: ByteArray? = null
    PresenceUnlock.turnOnWith(ctx, prompt, "t", "s") { k -> given = k.copyOf(); "" }
    val blob = sealed().readBytes()
    assertEquals(1.toByte(), blob[0])
    // 1 | iv (12) | 32 bytes + GCM tag (16)
    assertEquals(1 + 12 + 32 + 16, blob.size)
    assertFalse(String(blob, Charsets.ISO_8859_1).contains(String(given!!, Charsets.ISO_8859_1)))

    // a file of another version is not read
    sealed().writeBytes(byteArrayOf(2) + blob.copyOfRange(1, blob.size))
    val (key, err) = opened()
    assertNull(key)
    assertTrue(err.isNotEmpty())
  }

  @Test fun aKeyOfTheWrongLengthIsRefused() {
    // what PresenceUnlock seals, but 31 bytes: the same AAD, a real seal
    val c = sealer.encrypter(ctx)
    c.updateAAD("another.im store presence key v1".toByteArray())
    sealed().writeBytes(byteArrayOf(1) + c.iv + c.doFinal(ByteArray(31) { 7 }))
    val (key, err) = opened()
    assertNull(key)
    assertEquals("the presence key is not 32 bytes", err)

    // a file cut short is refused before any prompt
    val asked = prompt.asked
    sealed().writeBytes(byteArrayOf(1, 2, 3))
    assertNull(opened().first)
    assertEquals(asked, prompt.asked)
  }

  @Test fun aPhoneWithNoSecureLockScreenHasNoHardwareKeyAndNoPrompt() {
    sealer.bound = false
    assertFalse(PresenceUnlock.hardware(ctx))
    var given: ByteArray? = null
    assertEquals("", PresenceUnlock.turnOnWith(ctx, prompt, "t", "s") { k -> given = k.copyOf(); "" })
    assertArrayEquals(given, opened().first)
    assertEquals(0, prompt.asked)

    sealer.bound = true
    assertTrue(PresenceUnlock.hardware(ctx))
  }

  @Test fun theKeyIsZeroedOnceUsed() {
    var held: ByteArray? = null
    PresenceUnlock.turnOnWith(ctx, prompt, "t", "s") { k -> held = k; "" }
    assertTrue(held!!.all { it == 0.toByte() })

    var opened: ByteArray? = null
    var copy: ByteArray? = null
    PresenceUnlock.open(ctx, prompt, "t", "s") { k, _ -> opened = k; copy = k?.copyOf() }
    assertNotNull(copy)
    assertFalse(copy!!.all { it == 0.toByte() })
    assertTrue(opened!!.all { it == 0.toByte() })

    var used: ByteArray? = null
    assertEquals("", PresenceUnlock.withKey(ctx, prompt, "t", "s") { k -> used = k; "" })
    assertTrue(used!!.all { it == 0.toByte() })
  }

  @Test fun aCancelledPromptMakesNothingAndOpensNothing() {
    prompt.yes = false
    var used = false
    assertEquals(PresenceUnlock.CANCELLED, PresenceUnlock.turnOnWith(ctx, prompt, "t", "s") { used = true; "" })
    assertFalse(used)
    assertFalse(PresenceUnlock.saved(ctx))
    assertEquals(0, ctx.dir.list()!!.size)

    prompt.yes = true
    PresenceUnlock.turnOnWith(ctx, prompt, "t", "s") { "" }
    val kept = sealed().readBytes()
    prompt.yes = false
    // the kept key is not replaced behind a cancelled prompt
    assertEquals(PresenceUnlock.CANCELLED, PresenceUnlock.turnOnWith(ctx, prompt, "t", "s") { used = true; "" })
    assertFalse(used)
    assertArrayEquals(kept, sealed().readBytes())
    assertEquals(PresenceUnlock.CANCELLED, PresenceUnlock.withKey(ctx, prompt, "t", "s") { used = true; "" })
    assertFalse(used)
  }

  @Test fun aKeyTheStoreRefusesIsNotKeptAndNoKeptKeyIsAnError() {
    assertEquals(PresenceUnlock.NO_KEY, PresenceUnlock.withKey(ctx, prompt, "t", "s") { "" })
    assertEquals(0, prompt.asked)

    assertEquals("storage is not split", PresenceUnlock.turnOnWith(ctx, prompt, "t", "s") { "storage is not split" })
    assertFalse(PresenceUnlock.saved(ctx))
    assertEquals(0, ctx.dir.list()!!.size)
  }

  @Test fun aKeptKeyTheKeystoreLostIsReplaced() {
    var first: ByteArray? = null
    PresenceUnlock.turnOnWith(ctx, prompt, "t", "s") { k -> first = k.copyOf(); "" }
    // the Keystore's key gone (a wipe, the screen lock removed): the file opens nothing
    sealer.key = null
    var second: ByteArray? = null
    assertEquals("", PresenceUnlock.turnOnWith(ctx, prompt, "t", "s") { k -> second = k.copyOf(); "" })
    assertFalse(first!!.contentEquals(second!!))
    assertArrayEquals(second, opened().first)
  }

  @Test fun forgettingRemovesTheFileAndTheSealingKey() {
    PresenceUnlock.turnOnWith(ctx, prompt, "t", "s") { "" }
    PresenceUnlock.forget(ctx)
    assertFalse(PresenceUnlock.saved(ctx))
    assertNull(sealer.key)
  }
}
