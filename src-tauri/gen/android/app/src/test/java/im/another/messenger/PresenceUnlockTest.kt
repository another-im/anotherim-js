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
 * AES-GCM under keys of the JVM's, one per Keystore alias, made at the
 * first seal: what PresenceUnlock.KeystoreSealer does, minus the Keystore.
 * [bound] stands for a phone with a secure lock screen, false for one
 * without; a key made while it was false stays plain ([plain]), as a
 * Keystore key keeps its binding. A missing key and [invalidated] throw
 * PresenceUnlock.KeyGone as the Keystore's do; [passing] is thrown once by
 * the next decrypter, a Keystore that fails for a moment (a locked device).
 * Used by DeviceUnlockTest too; not a test itself.
 */
class PlainPresenceSealer(var bound: Boolean = true) : PresenceUnlock.Sealer {
  val keys = HashMap<String, SecretKey>()
  /** The aliases whose key was made with no secure lock screen. */
  val plain = HashSet<String>()
  /** The key under PresenceUnlock.ALIAS. */
  var key: SecretKey?
    get() = keys[PresenceUnlock.ALIAS]
    set(v) {
      if (v == null) keys.remove(PresenceUnlock.ALIAS) else keys[PresenceUnlock.ALIAS] = v
    }
  var invalidated = false
  var passing: Exception? = null
  var asked = 0

  override fun authBound(context: Context, alias: String): Boolean {
    asked++
    return if (keys.containsKey(alias)) alias !in plain else bound
  }

  override fun canBind(context: Context): Boolean = bound

  override fun encrypter(context: Context, alias: String): Cipher {
    val k = keys[alias] ?: KeyGenerator.getInstance("AES").apply { init(256) }.generateKey().also {
      keys[alias] = it
      if (bound) plain.remove(alias) else plain.add(alias)
    }
    return Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, k) }
  }

  override fun decrypter(iv: ByteArray, alias: String): Cipher {
    passing?.let {
      passing = null
      throw it
    }
    if (invalidated) throw PresenceUnlock.KeyGone("the presence key's Keystore entry was invalidated")
    val k = keys[alias] ?: throw PresenceUnlock.KeyGone("no Keystore key for the presence key")
    return Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, k, GCMParameterSpec(128, iv)) }
  }

  override fun forget(alias: String) {
    keys.remove(alias)
    plain.remove(alias)
    invalidated = false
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
    sealed().writeBytes(byteArrayOf(3) + blob.copyOfRange(1, blob.size))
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

    // A lock screen set since: the plain key is no hardware key yet ...
    sealer.bound = true
    assertFalse(PresenceUnlock.hardware(ctx))
    // ... until the person next releases K2: sealed again under a bound
    // key, through one prompt, the same K2 (the store keeps its key).
    assertEquals("", PresenceUnlock.withKey(ctx, prompt, "t", "s") { k -> assertArrayEquals(given, k); "" })
    assertEquals(1, prompt.asked)
    assertTrue(PresenceUnlock.hardware(ctx))
    assertEquals(PresenceUnlock.VERSION_B, sealed().readBytes()[0])
    assertEquals(setOf(PresenceUnlock.ALIAS_B), sealer.keys.keys)
    assertArrayEquals(given, opened().first)
    assertEquals(2, prompt.asked)
    // Rebound once only.
    assertEquals("", PresenceUnlock.withKey(ctx, prompt, "t", "s") { "" })
    assertEquals(3, prompt.asked)
    assertEquals(setOf(PresenceUnlock.ALIAS_B), sealer.keys.keys)
  }

  @Test fun aRebindThePersonBacksOutOfLeavesThePlainKeyAndAsksAgainNextTime() {
    sealer.bound = false
    var given: ByteArray? = null
    PresenceUnlock.turnOnWith(ctx, prompt, "t", "s") { k -> given = k.copyOf(); "" }
    val kept = sealed().readBytes()
    sealer.bound = true
    prompt.yes = false
    // The store's use goes through (no prompt for a plain key); the rebind's prompt is cancelled.
    assertEquals("", PresenceUnlock.withKey(ctx, prompt, "t", "s") { "" })
    assertEquals(1, prompt.asked)
    assertArrayEquals(kept, sealed().readBytes())
    assertEquals(setOf(PresenceUnlock.ALIAS), sealer.keys.keys)
    assertFalse(PresenceUnlock.hardware(ctx))
    // A store that refuses the key is no time to rebind: nothing asked.
    prompt.yes = true
    assertEquals("refused", PresenceUnlock.withKey(ctx, prompt, "t", "s") { "refused" })
    assertEquals(1, prompt.asked)
    // Next time it takes, through turnOnWith as well.
    assertEquals("", PresenceUnlock.turnOnWith(ctx, prompt, "t", "s") { k -> assertArrayEquals(given, k); "" })
    assertEquals(2, prompt.asked)
    assertTrue(PresenceUnlock.hardware(ctx))
    // And a rebind from B goes back to A.
    sealer.plain.add(PresenceUnlock.ALIAS_B)
    assertEquals("", PresenceUnlock.withKey(ctx, prompt, "t", "s") { "" })
    assertEquals(PresenceUnlock.VERSION, sealed().readBytes()[0])
    assertEquals(setOf(PresenceUnlock.ALIAS), sealer.keys.keys)
    assertArrayEquals(given, opened().first)
  }

  @Test fun aRebindCutShortAfterTheNewFileWasWrittenStillOpens() {
    sealer.bound = false
    var given: ByteArray? = null
    PresenceUnlock.turnOnWith(ctx, prompt, "t", "s") { k -> given = k.copyOf(); "" }
    sealer.bound = true
    PresenceUnlock.withKey(ctx, prompt, "t", "s") { "" }
    // As if the process died before the rename: the new file under its pending name, the old one beside it.
    val bound = sealed().readBytes()
    File(ctx.dir, PresenceUnlock.FILE + ".new").writeBytes(bound)
    sealed().writeBytes(byteArrayOf(1) + bound.copyOfRange(1, bound.size))
    assertArrayEquals(given, opened().first)
    assertEquals(PresenceUnlock.VERSION_B, sealed().readBytes()[0])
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
    // No key kept: gone, in the page's word (UnlockFailure).
    assertEquals(UnlockFailure.GONE, PresenceUnlock.withKey(ctx, prompt, "t", "s") { "" })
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

  /*
   * `on` over a kept key that failed to open for
   * a passing reason must not drop the sealing key before the person has
   * answered; only a key that is gone for good is replaced.
   */
  @Test fun aPassingFailureOnAKeptKeyIsAnsweredAndTheKeptKeyStays() {
    var first: ByteArray? = null
    PresenceUnlock.turnOnWith(ctx, prompt, "t", "s") { k -> first = k.copyOf(); "" }
    val kept = sealed().readBytes()
    val sealing = sealer.key
    val asked = prompt.asked

    sealer.passing = IllegalStateException("Key user not authenticated")
    var used = false
    assertEquals(UnlockFailure.KEYSTORE, PresenceUnlock.turnOnWith(ctx, prompt, "t", "s") { used = true; "" })
    assertFalse(used)
    // no prompt for a new key, the file and the Keystore's key untouched
    assertEquals(asked, prompt.asked)
    assertArrayEquals(kept, sealed().readBytes())
    assertTrue(sealing === sealer.key)
    assertEquals(listOf(PresenceUnlock.FILE), ctx.dir.list()!!.toList())
    // and the kept key opens once the Keystore does again
    assertArrayEquals(first, opened().first)

    // a prompt that failed (`error:`) leaves it too
    val failing = PresenceUnlock.Prompt { _, _, _ -> PresenceUnlock.Answer(null, "error:too many attempts") }
    assertEquals("error:too many attempts", PresenceUnlock.turnOnWith(ctx, failing, "t", "s") { used = true; "" })
    assertFalse(used)
    assertTrue(sealing === sealer.key)
    assertArrayEquals(first, opened().first)
  }

  @Test fun anInvalidatedKeyIsReplaced() {
    var first: ByteArray? = null
    PresenceUnlock.turnOnWith(ctx, prompt, "t", "s") { k -> first = k.copyOf(); "" }
    // the screen lock removed: KeyPermanentlyInvalidatedException on a phone
    sealer.invalidated = true
    assertEquals("the presence key's Keystore entry was invalidated", opened().second)
    var second: ByteArray? = null
    assertEquals("", PresenceUnlock.turnOnWith(ctx, prompt, "t", "s") { k -> second = k.copyOf(); "" })
    assertFalse(first!!.contentEquals(second!!))
    assertFalse(sealer.invalidated)
    assertArrayEquals(second, opened().first)
  }

  @Test fun aCorruptFileIsReplacedButACancelOverItMakesNothing() {
    PresenceUnlock.turnOnWith(ctx, prompt, "t", "s") { "" }
    sealed().writeBytes(byteArrayOf(2, 0, 0))
    // gone, but the new key needs the person too: a cancel makes nothing
    prompt.yes = false
    assertEquals(PresenceUnlock.CANCELLED, PresenceUnlock.turnOnWith(ctx, prompt, "t", "s") { "" })
    assertArrayEquals(byteArrayOf(2, 0, 0), sealed().readBytes())
    prompt.yes = true
    var made: ByteArray? = null
    assertEquals("", PresenceUnlock.turnOnWith(ctx, prompt, "t", "s") { k -> made = k.copyOf(); "" })
    assertArrayEquals(made, opened().first)
  }

  @Test fun theHardwareAnswerIsKeptOnceAKeyExistsAndDroppedWithIt() {
    // no key yet: asked afresh each time (a screen lock may come or go)
    PresenceUnlock.hardware(ctx)
    PresenceUnlock.hardware(ctx)
    assertEquals(2, sealer.asked)

    PresenceUnlock.turnOnWith(ctx, prompt, "t", "s") { "" }
    val after = sealer.asked
    assertTrue(PresenceUnlock.hardware(ctx))
    assertTrue(PresenceUnlock.hardware(ctx))
    assertTrue(PresenceUnlock.hardware(ctx))
    assertEquals(after + 1, sealer.asked)

    // forgotten: asked again, and the new word counts
    PresenceUnlock.forget(ctx)
    sealer.bound = false
    assertFalse(PresenceUnlock.hardware(ctx))
    assertEquals(after + 2, sealer.asked)
  }

  @Test fun forgettingRemovesTheFileAndTheSealingKey() {
    PresenceUnlock.turnOnWith(ctx, prompt, "t", "s") { "" }
    PresenceUnlock.forget(ctx)
    assertFalse(PresenceUnlock.saved(ctx))
    assertNull(sealer.key)
  }

  /*
   * A split (or set_device_key) that
   * answers an error after the store took the new K2 must not cost the
   * key; one the store refused before writing anything is still dropped.
   */
  @Test fun aNewKeyTheStoreMayHaveTakenIsKeptAndBecomesTheKeptOne() {
    var given: ByteArray? = null
    val late = "storage migration could not finish (rename refused); restart to complete it"
    assertEquals(late, PresenceUnlock.turnOnWith(ctx, prompt, "t", "s") { k -> given = k.copyOf(); late })
    assertTrue(PresenceUnlock.saved(ctx))
    assertEquals(listOf(PresenceUnlock.FILE + ".new"), ctx.dir.list()!!.toList())

    // the next look puts it in place and opens it
    val (key, err) = opened()
    assertEquals("", err)
    assertArrayEquals(given, key)
    assertEquals(listOf(PresenceUnlock.FILE), ctx.dir.list()!!.toList())

    // on again: the same key, not a new one
    var again: ByteArray? = null
    assertEquals("", PresenceUnlock.turnOnWith(ctx, prompt, "t", "s") { k -> again = k.copyOf(); "" })
    assertArrayEquals(given, again)
  }

  @Test fun aKeyLeftByADeadProcessIsTakenOverAKeptOneTheKeystoreNoLongerOpens() {
    var first: ByteArray? = null
    PresenceUnlock.turnOnWith(ctx, prompt, "t", "s") { k -> first = k.copyOf(); "" }
    sealer.key = null
    var second: ByteArray? = null
    // the store took the new key; the process "died" before the rename
    PresenceUnlock.turnOnWith(ctx, prompt, "t", "s") { k ->
      second = k.copyOf()
      throw IllegalStateException("killed")
    }
    assertEquals(setOf(PresenceUnlock.FILE, PresenceUnlock.FILE + ".new"), ctx.dir.list()!!.toSet())
    assertArrayEquals(second, opened().first)
    assertFalse(first!!.contentEquals(second!!))
    assertEquals(listOf(PresenceUnlock.FILE), ctx.dir.list()!!.toList())
  }

  /*
   * A K2 the store took but that cannot
   * be renamed into place is still the key: opened from its new name, and
   * never made over.
   */
  @Test fun aKeyThatCannotBeRenamedIntoPlaceStillOpensAndIsNeverMadeOver() {
    // A directory where the file goes: every rename fails.
    val f = sealed()
    f.mkdirs()
    File(f, "x").writeText("x")
    try {
      var given: ByteArray? = null
      assertEquals("", PresenceUnlock.turnOnWith(ctx, prompt, "t", "s") { k -> given = k.copyOf(); "" })
      assertTrue(File(ctx.dir, PresenceUnlock.FILE + ".new").isFile)
      // open-main: the key, from its new name
      var got: ByteArray? = null
      assertEquals("", PresenceUnlock.withKey(ctx, prompt, "t", "s") { k -> got = k.copyOf(); "" })
      assertArrayEquals(given, got)
      // on / split: the same key, no new one made over it
      var again: ByteArray? = null
      assertEquals("", PresenceUnlock.turnOnWith(ctx, prompt, "t", "s") { k -> again = k.copyOf(); "" })
      assertArrayEquals(given, again)
      assertArrayEquals(given, opened().first)
    } finally {
      f.deleteRecursively()
    }
  }

  @Test fun theSealedKeyIsOnTheDiskBeforeTheStoreGetsItAndItsRenameIsSyncedAfter() {
    val order = ArrayList<String>()
    Durable.seen = { order.add(it) }
    try {
      assertEquals("", PresenceUnlock.turnOnWith(ctx, prompt, "t", "s") { order.add("give"); "" })
      assertEquals(listOf("file:${PresenceUnlock.FILE}.new", "give", "dir:${ctx.dir.name}"), order)
    } finally {
      Durable.seen = null
    }
  }
}
