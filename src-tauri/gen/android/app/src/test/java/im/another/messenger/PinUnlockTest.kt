package im.another.messenger

import android.content.Context
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.File
import javax.crypto.Mac
import javax.crypto.spec.PBEKeySpec
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.SecretKeySpec

/**
 * Kp without the Keystore: an HMAC key per alias that only this object
 * holds. [gone] and [passing] are the Keystore's two kinds of failure;
 * [die] is the process killed in the middle of a try. Used by PinGateTest
 * too; not a test itself.
 */
class SoftPinHardware : PinUnlock.Hardware {
  val keys = HashMap<String, ByteArray>()
  var calls = 0
  var gone = false
  var passing: Exception? = null
  var die = false
  /** Forgets nothing: a process that died before it dropped the old entry. */
  var keepAll = false

  override fun make(context: Context, alias: String) {
    keys[alias] = ByteArray(32).also { java.security.SecureRandom().nextBytes(it) }
  }

  /** Loads of a key ([open]) and operations under one ([calls]). */
  var opens = 0
  /** Each operation moves this clock on by [costNanos] (PinUnlock.nanos in the tests of the measure). */
  var clock = 0L
  var costNanos = 0L
  /** The cost of each operation in turn, where it is not the same for all. */
  var cost: (() -> Long)? = null
  /** Fails the operation with this number (counted from 1 over the object's life), once. */
  var failAt = 0

  override fun open(alias: String): (ByteArray) -> ByteArray {
    opens++
    if (gone || keys[alias] == null) throw PresenceUnlock.KeyGone("no Keystore key for the PIN")
    return { data ->
      calls++
      clock += cost?.invoke() ?: costNanos
      if (die) throw Killed()
      if (failAt == calls) {
        failAt = 0
        throw IllegalStateException("busy")
      }
      passing?.let {
        passing = null
        throw it
      }
      val k = keys[alias]
      if (gone || k == null) throw PresenceUnlock.KeyGone("no Keystore key for the PIN")
      Mac.getInstance("HmacSHA256").apply { init(SecretKeySpec(k, "HmacSHA256")) }.doFinal(data)
    }
  }

  override fun forget(alias: String) {
    if (!keepAll) keys.remove(alias)
  }

  class Killed : Error("killed")
}

/** Time since boot that the test moves. */
class FakeNow(var elapsed: Long = 1_000_000, var boot: Int = 7) : PinUnlock.Now {
  override fun elapsed() = elapsed
  override fun boot(context: Context) = boot
}

/*
 * The app PIN's wrap of K2 (PinUnlock, docs/android-pin.md): what opens
 * it and what does not, the growing waits and what they survive, and the
 * change of PIN with a process that dies in it.
 */
class PinUnlockTest {
  private val ctx = FakeContext()
  private val hw = SoftPinHardware()
  private val now = FakeNow()
  private val k2 = ByteArray(32) { (it * 7 + 3).toByte() }
  private val hwBefore = PinUnlock.hardware
  private val nowBefore = PinUnlock.now
  private val itBefore = PinUnlock.iterations

  @Before fun fakes() {
    PinUnlock.hardware = hw
    PinUnlock.now = now
    PinUnlock.iterations = 50
    // A fake Keystore answers in no time: the fewest rounds, not 65 535 of them a try.
    PinUnlock.targetMs = 0
  }

  @After fun back() {
    PinUnlock.hardware = hwBefore
    PinUnlock.now = nowBefore
    PinUnlock.iterations = itBefore
    PinUnlock.targetMs = 1_000
    PinUnlock.restartedForTest()
    ctx.dir.listFiles()?.forEach { it.delete() }
  }

  private fun open(pin: String): Pair<String, ByteArray?> {
    var got: ByteArray? = null
    val err = PinUnlock.withKey(ctx, pin) { got = it.copyOf(); "" }
    return err to got
  }

  private fun wrong(n: Int) = repeat(n) { assertEquals(PinUnlock.WRONG, open("000000").first) }

  @Test fun theRightPinOpensTheKeyAndAWrongOneDoesNot() {
    assertEquals(PinUnlock.NONE, open("123456").first)
    assertEquals("", PinUnlock.set(ctx, "123456", k2))
    assertTrue(PinUnlock.saved(ctx))
    val (err, got) = open("123456")
    assertEquals("", err)
    assertArrayEquals(k2, got)
    assertEquals(PinUnlock.WRONG to null, open("123457"))
    // the file holds neither the key nor the PIN
    val file = String(File(ctx.dir, PinUnlock.FILE).readBytes(), Charsets.ISO_8859_1)
    assertFalse(file.contains(String(k2, Charsets.ISO_8859_1)))
    assertFalse(file.contains("123456"))
  }

  @Test fun aPinIsSixToTwelveDigits() {
    for (bad in listOf("", "12345", "1234567890123", "12345a", "١٢٣٤٥٦")) {
      assertFalse(bad, PinUnlock.valid(bad))
      assertEquals(PinUnlock.LENGTH, PinUnlock.set(ctx, bad, k2))
    }
    assertTrue(PinUnlock.valid("000000") && PinUnlock.valid("123456789012"))
    assertFalse(PinUnlock.saved(ctx))
  }

  @Test fun theFilesAloneOpenNothingEvenWithTheRightPin() {
    assertEquals("", PinUnlock.set(ctx, "123456", k2))
    // The dump on another phone: the same files, a Keystore that has other keys.
    val elsewhere = SoftPinHardware().also { it.make(ctx, PinUnlock.ALIAS); it.make(ctx, PinUnlock.ALIAS_B) }
    PinUnlock.hardware = elsewhere
    assertEquals(PinUnlock.WRONG to null, open("123456"))
    // ... and one that has none
    PinUnlock.proved(ctx)
    PinUnlock.hardware = SoftPinHardware()
    assertEquals(PinUnlock.GONE to null, open("123456"))
    // ... and with the PIN's own half of the key alone (PBKDF2, no hardware rounds)
    val blob = File(ctx.dir, PinUnlock.FILE).readBytes()
    val salt = blob.copyOfRange(7, 23)
    val s = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(PBEKeySpec("123456".toCharArray(), salt, 50, 256)).encoded
    val c = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding")
    c.init(javax.crypto.Cipher.DECRYPT_MODE, SecretKeySpec(s, "AES"), javax.crypto.spec.GCMParameterSpec(128, blob, 23, 12))
    assertTrue(runCatching { c.doFinal(blob, 35, blob.size - 35) }.isFailure)
  }

  @Test fun everyTryPaysTheHardwareRounds() {
    assertEquals("", PinUnlock.set(ctx, "123456", k2))
    val blob = File(ctx.dir, PinUnlock.FILE).readBytes()
    val rounds = ((blob[1].toInt() and 0xff) shl 8) or (blob[2].toInt() and 0xff)
    assertTrue("rounds $rounds", rounds in 4..65_535)
    hw.calls = 0
    open("654321")
    assertEquals(rounds, hw.calls)
    // fewer rounds claimed in the header: the tag no longer matches, the right PIN included
    blob[2] = (blob[2] - 1).toByte()
    File(ctx.dir, PinUnlock.FILE).writeBytes(blob)
    PinUnlock.proved(ctx)
    assertEquals(PinUnlock.WRONG, open("123456").first)
  }

  @Test fun theRoundsAreChosenByTheFastestOperationOnALoadedKey() {
    val nanosBefore = PinUnlock.nanos
    PinUnlock.nanos = { hw.clock }
    PinUnlock.targetMs = 1_000
    try {
      // 0.1, 1, 10 and 100 ms an operation: about one second of them each time
      for ((cost, rounds) in listOf(100_000L to 10_000, 1_000_000L to 1_000, 10_000_000L to 100, 100_000_000L to 10)) {
        hw.costNanos = cost
        assertEquals("", PinUnlock.set(ctx, "123456", k2))
        val blob = File(ctx.dir, PinUnlock.FILE).readBytes()
        assertEquals("at ${cost / 1000} us", rounds, ((blob[1].toInt() and 0xff) shl 8) or (blob[2].toInt() and 0xff))
        // a try loads the key once and pays exactly the rounds
        hw.opens = 0
        hw.calls = 0
        open("000000")
        assertEquals(1, hw.opens)
        assertEquals(rounds, hw.calls)
        PinUnlock.proved(ctx)
      }
      // the ends: never fewer than 4 rounds, never more than the header's 16 bits
      assertEquals(4, PinUnlock.roundsFor(10_000_000_000))
      assertEquals(65_535, PinUnlock.roundsFor(1))
      // a phone busy in some of the runs (40 ms an operation) and idle in others (1 ms): the fastest run decides
      var op = 0
      // (three operations warm the key, then the runs of eight)
      hw.cost = { if (((op++ + 5) / 8) % 2 == 1) 1_000_000L else 40_000_000L }
      assertEquals("", PinUnlock.set(ctx, "123456", k2))
      val mixed = File(ctx.dir, PinUnlock.FILE).readBytes()
      assertEquals(1_000, ((mixed[1].toInt() and 0xff) shl 8) or (mixed[2].toInt() and 0xff))
      hw.cost = null
    } finally {
      PinUnlock.nanos = nanosBefore
    }
  }

  @Test fun aTryStaysCountedOnceItWasAnsweredAndIsGivenBackOnlyWhenTheKeystoreFailedBeforeAnyAnswer() {
    assertEquals("", PinUnlock.set(ctx, "123456", k2))
    val blob = File(ctx.dir, PinUnlock.FILE).readBytes()
    val rounds = ((blob[1].toInt() and 0xff) shl 8) or (blob[2].toInt() and 0xff)
    // the Keystore fails at the first, a middle and the very last round: no tag was checked, nothing learned, nothing counted
    for (at in listOf(1, rounds / 2, rounds)) {
      hw.calls = 0
      hw.failAt = at
      assertEquals("failing at round $at", UnlockFailure.KEYSTORE, open("000000").first)
      assertEquals(0, PinUnlock.fails(ctx))
    }
    // every round answered: the tag is the answer, and it is counted whatever comes after
    hw.calls = 0
    assertEquals(PinUnlock.WRONG, open("000000").first)
    assertEquals(1, PinUnlock.fails(ctx))
    // ... a key revoked or a Keystore failing right after the answer changes nothing of the count
    hw.gone = true
    assertEquals(PinUnlock.GONE, open("111111").first)
    hw.gone = false
    hw.passing = IllegalStateException("busy")
    assertEquals(UnlockFailure.KEYSTORE, open("111111").first)
    assertEquals(1, PinUnlock.fails(ctx))
    // ... and a kill in the middle of a try is a try
    hw.die = true
    assertTrue(runCatching { open("222222") }.isFailure)
    hw.die = false
    assertEquals(2, PinUnlock.fails(ctx))
    // the count that cannot be written stops the try before the Keystore is asked
    val tries = File(ctx.dir, PinUnlock.TRIES + ".new")
    tries.delete()
    tries.mkdir()
    hw.calls = 0
    assertEquals("its own word: the page says to free space, not to restart the phone", PinUnlock.NO_SPACE, open("123456").first)
    assertEquals(0, hw.calls)
    tries.delete()
    assertArrayEquals(k2, open("123456").second)
  }

  @Test fun fourWrongEntriesAreFreeThenTheWaitsGrowToAnHourAndNothingIsDestroyed() {
    assertEquals("", PinUnlock.set(ctx, "123456", k2))
    wrong(4)
    assertEquals(0, PinUnlock.waitLeft(ctx))
    val waits = listOf(30_000L, 60_000L, 300_000L, 900_000L, 3_600_000L, 3_600_000L, 3_600_000L)
    for ((i, w) in waits.withIndex()) {
      wrong(1)
      assertEquals("after wrong entry ${5 + i}", w, PinUnlock.waitLeft(ctx))
      assertEquals(5 + i, PinUnlock.fails(ctx))
      // too early: nothing is tried, the right PIN included, and nothing is counted
      now.elapsed += w - 1
      hw.calls = 0
      assertEquals(PinUnlock.WAIT to null, open("123456"))
      assertEquals(0, hw.calls)
      assertEquals(5 + i, PinUnlock.fails(ctx))
      now.elapsed += 1
      assertEquals(0, PinUnlock.waitLeft(ctx))
    }
    // after all of it the right PIN still opens, and the count starts again
    assertArrayEquals(k2, open("123456").second)
    assertEquals(0, PinUnlock.fails(ctx))
    wrong(4)
    assertEquals(0, PinUnlock.waitLeft(ctx))
  }

  @Test fun theWaitSurvivesAKillARebootAndAChangedClock() {
    assertEquals("", PinUnlock.set(ctx, "123456", k2))
    wrong(5)
    now.elapsed += 30_000
    wrong(1)
    now.elapsed += 60_000
    wrong(1)
    assertEquals(300_000, PinUnlock.waitLeft(ctx))
    // a kill: nothing of the wait is in memory (the fakes hold no count)
    now.elapsed += 100_000
    assertEquals(200_000, PinUnlock.waitLeft(ctx))
    // a reboot: the time since boot starts at zero, and the whole wait starts again
    now.boot += 1
    now.elapsed = 5_000
    assertEquals(300_000, PinUnlock.waitLeft(ctx))
    now.elapsed += 150_000
    assertEquals(150_000, PinUnlock.waitLeft(ctx))
    // a reboot Android did not count (the time since boot went backwards): the same, the whole wait again
    now.elapsed = 100
    assertEquals(300_000, PinUnlock.waitLeft(ctx))
    // the wall clock is not asked at all: PinUnlock.Now has no such thing
    assertEquals(PinUnlock.WAIT, open("123456").first)
    now.elapsed += 300_000
    assertEquals("", open("123456").first)
  }

  @Test fun aTryIsCountedBeforeItIsMadeSoAKillInTheMiddleIsATry() {
    assertEquals("", PinUnlock.set(ctx, "123456", k2))
    wrong(4)
    hw.die = true
    assertTrue(runCatching { open("111111") }.exceptionOrNull() is SoftPinHardware.Killed)
    hw.die = false
    assertEquals(5, PinUnlock.fails(ctx))
    assertEquals(30_000, PinUnlock.waitLeft(ctx))
  }

  @Test fun aKeystoreThatFailsInPassingIsNotATryAndALostKeyIsSaidAsGone() {
    assertEquals("", PinUnlock.set(ctx, "123456", k2))
    wrong(2)
    hw.passing = IllegalStateException("busy")
    assertEquals(UnlockFailure.KEYSTORE, open("123456").first)
    assertEquals(2, PinUnlock.fails(ctx))
    hw.gone = true
    assertEquals(PinUnlock.GONE, open("123456").first)
    assertEquals(2, PinUnlock.fails(ctx))
    assertTrue("the wrap is kept: the Keystore may answer again", PinUnlock.saved(ctx))
    hw.gone = false
    assertEquals("", open("123456").first)
  }

  @Test fun aCountThatCannotBeReadIsTheLongestWait() {
    assertEquals("", PinUnlock.set(ctx, "123456", k2))
    File(ctx.dir, PinUnlock.TRIES).writeText("rubbish")
    assertEquals(3_600_000, PinUnlock.waitLeft(ctx))
    // ... once: the hour runs out like any other, it is not given anew at every look
    now.elapsed += 1_800_000
    assertEquals(1_800_000, PinUnlock.waitLeft(ctx))
    assertEquals(PinUnlock.WAIT, open("123456").first)
    now.elapsed += 1_800_000
    assertEquals(0, PinUnlock.waitLeft(ctx))
    assertArrayEquals(k2, open("123456").second)
  }

  @Test fun theNewWrapsDirectoryIsSyncedBeforeTheStoreIsGivenTheKey() {
    val seen = ArrayList<String>()
    Durable.seen = { seen.add(it) }
    try {
      var before: List<String> = emptyList()
      assertEquals("", PinUnlock.makeWith(ctx, "123456") { before = seen.toList(); "" })
      val file = before.indexOf("file:" + PinUnlock.FILE + ".new")
      assertTrue("the wrap is written first: $before", file >= 0)
      assertTrue("and its directory after it, before the store has the key: $before", before.drop(file + 1).any { it.startsWith("dir:") })
    } finally {
      Durable.seen = null
    }
  }

  @Test fun aWrapThatCannotBePutInPlaceIsNotSaidAsDone() {
    // the kept name is taken by something a rename cannot replace
    val kept = File(ctx.dir, PinUnlock.FILE)
    kept.mkdir()
    File(kept, "x").writeText("x")
    try {
      assertTrue("answered an error", PinUnlock.set(ctx, "123456", k2).isNotEmpty())
      assertFalse(File(ctx.dir, PinUnlock.FILE + ".new").exists())
      assertTrue("no Keystore entry left for a wrap that is not kept", hw.keys.isEmpty())
    } finally {
      File(kept, "x").delete()
      kept.delete()
    }
  }

  @Test fun aKeptWrapThatCannotBeReadJustNowStopsTheChangeAndKeepsItsKey() {
    assertEquals("", PinUnlock.set(ctx, "123456", k2))
    val kept = File(ctx.dir, PinUnlock.FILE)
    val key = hw.keys[PinUnlock.ALIAS]!!.copyOf()
    // a read that fails just now (not a permission: the test runs as any user)
    val read = PinUnlock.read
    PinUnlock.read = { f -> if (f == kept) throw java.io.IOException("Input/output error") else read(f) }
    try {
      assertTrue("answered an error", PinUnlock.set(ctx, "654321", k2).isNotEmpty())
    } finally {
      PinUnlock.read = read
    }
    assertArrayEquals("the kept wrap's Keystore key is untouched", key, hw.keys[PinUnlock.ALIAS])
    assertArrayEquals(k2, open("123456").second)
  }

  @Test fun changingThePinLeavesOneWrapAndOneHardwareKey() {
    assertEquals("", PinUnlock.set(ctx, "123456", k2))
    assertEquals(setOf(PinUnlock.ALIAS), hw.keys.keys)
    assertEquals("", PinUnlock.set(ctx, "654321", k2))
    assertEquals(setOf(PinUnlock.ALIAS_B), hw.keys.keys)
    assertEquals(PinUnlock.WRONG, open("123456").first)
    assertArrayEquals(k2, open("654321").second)
    assertEquals("", PinUnlock.set(ctx, "111111", k2))
    assertEquals(setOf(PinUnlock.ALIAS), hw.keys.keys)
    assertEquals(listOf(PinUnlock.FILE), ctx.dir.list()!!.toList())
  }

  @Test fun aChangeThatDiesBeforeTheNewWrapIsInPlaceLeavesTheOldPin() {
    assertEquals("", PinUnlock.set(ctx, "123456", k2))
    val old = File(ctx.dir, PinUnlock.FILE).readBytes()
    // the change, run to its end, then put back to the moment before the rename
    hw.keepAll = true
    assertEquals("", PinUnlock.set(ctx, "654321", k2))
    hw.keepAll = false
    val new = File(ctx.dir, PinUnlock.FILE).readBytes()
    File(ctx.dir, PinUnlock.FILE).writeBytes(old)
    File(ctx.dir, PinUnlock.FILE + ".new").writeBytes(new)
    assertEquals(setOf(PinUnlock.ALIAS, PinUnlock.ALIAS_B), hw.keys.keys)
    // the next start: the old PIN opens, the half-made wrap and its key go
    assertArrayEquals(k2, open("123456").second)
    assertEquals(listOf(PinUnlock.FILE), ctx.dir.list()!!.toList())
    assertEquals(setOf(PinUnlock.ALIAS), hw.keys.keys)
  }

  @Test fun aChangeThatDiesAfterTheRenameOpensWithTheNewPin() {
    assertEquals("", PinUnlock.set(ctx, "123456", k2))
    // the old Keystore entry never dropped
    hw.keepAll = true
    assertEquals("", PinUnlock.set(ctx, "654321", k2))
    hw.keepAll = false
    assertEquals(setOf(PinUnlock.ALIAS, PinUnlock.ALIAS_B), hw.keys.keys)
    assertArrayEquals(k2, open("654321").second)
    assertEquals(PinUnlock.WRONG, open("123456").first)
    // the leftover entry goes at the next change
    assertEquals("", PinUnlock.set(ctx, "111111", k2))
    assertEquals(setOf(PinUnlock.ALIAS), hw.keys.keys)
    assertArrayEquals(k2, open("111111").second)
  }

  @Test fun aChangeThatFailsKeepsTheOldWrap() {
    assertEquals("", PinUnlock.set(ctx, "123456", k2))
    hw.passing = IllegalStateException("busy")
    assertEquals(UnlockFailure.KEYSTORE, PinUnlock.set(ctx, "654321", k2))
    assertArrayEquals(k2, open("123456").second)
    assertEquals(listOf(PinUnlock.FILE), ctx.dir.list()!!.toList())
    assertEquals(setOf(PinUnlock.ALIAS), hw.keys.keys)
  }

  @Test fun aNewKeyIsWrappedBeforeTheStoreTakesItAndKeptOnlyIfItDid() {
    // refused before anything was written: nothing is kept
    assertEquals("storage is not unlocked", PinUnlock.makeWith(ctx, "123456") { "storage is not unlocked" })
    assertFalse(PinUnlock.saved(ctx))
    assertTrue(hw.keys.isEmpty())
    // an unclear answer: the store may have it, the wrap stays and is the kept one at the next look
    var given: ByteArray? = null
    assertEquals("no reply in 30 s", PinUnlock.makeWith(ctx, "123456") { given = it.copyOf(); "no reply in 30 s" })
    assertEquals(listOf(PinUnlock.FILE + ".new"), ctx.dir.list()!!.toList())
    assertArrayEquals(given, open("123456").second)
    assertEquals(listOf(PinUnlock.FILE), ctx.dir.list()!!.toList())
    // taken: in place, and the wrap was on the disk before the store was asked
    PinUnlock.forget(ctx)
    var onDisk = false
    assertEquals("", PinUnlock.makeWith(ctx, "222222") { given = it.copyOf(); onDisk = File(ctx.dir, PinUnlock.FILE + ".new").isFile; "" })
    assertTrue(onDisk)
    assertArrayEquals(given, open("222222").second)
    // never over a PIN that is set
    assertEquals("a PIN is already set", PinUnlock.makeWith(ctx, "333333") { "" })
  }

  @Test fun aWrapMadeByTheDumpScriptsOwnArithmeticOpens() {
    // tools/android-device/pin-dump.mjs derives the key this way; the vector was made by it
    // (Kp = 00..1f, salt = 64..73, iv = c8..d3, K2 = 20..3f, PIN 314159, 5 rounds, PBKDF2 x50).
    val blob = "010005000000326465666768696a6b6c6d6e6f70717273c8c9cacbcccdcecfd0d1d2d39846dafacf9224575b44ac809fc5a09be52b9b7104bba5b9a04222a6974ae044be8960b1ec0519e975370a58cb261fb2".chunked(2).map { it.toInt(16).toByte() }.toByteArray()
    File(ctx.dir, PinUnlock.FILE).writeBytes(blob)
    hw.keys[PinUnlock.ALIAS] = ByteArray(32) { it.toByte() }
    assertArrayEquals(ByteArray(32) { (it + 32).toByte() }, open("314159").second)
    assertEquals(PinUnlock.WRONG, open("314150").first)
  }

  @Test fun forgetDropsTheWrapTheCountAndTheKeys() {
    assertEquals("", PinUnlock.set(ctx, "123456", k2))
    wrong(5)
    PinUnlock.forget(ctx)
    assertFalse(PinUnlock.saved(ctx))
    assertTrue(ctx.dir.list()!!.isEmpty())
    assertTrue(hw.keys.isEmpty())
    assertEquals(0, PinUnlock.waitLeft(ctx))
  }
}
