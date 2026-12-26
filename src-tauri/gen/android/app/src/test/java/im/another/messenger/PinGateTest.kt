package im.another.messenger

import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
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
 * The PIN's actions end to end (PinGate, docs/android-pin.md) against a
 * store that keeps what it is given: the owner's three scenarios -- (1) a
 * PIN and the fingerprint, the PIN as the way in when the fingerprint
 * fails; (2) a PIN alone, with its waits; (3) no PIN, the store plaintext
 * -- and the states around them: an install from before, a new
 * enrolment, a lost Keystore key, a changed and a forgotten PIN.
 */
class PinGateTest {
  /** K1's sealer without the Keystore. */
  private class PlainSealer : DeviceUnlock.Sealer {
    var key: SecretKey? = null
    override fun seal(plain: ByteArray): ByteArray {
      val k = key ?: KeyGenerator.getInstance("AES").apply { init(256) }.generateKey().also { key = it }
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

  /** A store as libtacky keeps one: its status, whether it is split, and the two keys it was given. */
  private class Store(var status: String = "plaintext", var split: Boolean = false) {
    var k1: ByteArray? = null
    var k2: ByteArray? = null
    val sent = ArrayList<String>()
    var failSplit: String? = null
    /** The next split takes the key and stops part-way ([pendingK2]); [finishSplit] is the restart that completes it. */
    var halfSplit = false
    var pendingK2: ByteArray? = null
    fun finishSplit() {
      k2 = pendingK2
      pendingK2 = null
      split = true
    }

    private fun b(o: JSONObject, n: String): ByteArray? = if (o.has(n)) Base64.getDecoder().decode(o.getString(n)) else null
    private fun ok(v: Any? = JSONObject.NULL) = JSONObject().put("ok", v).toString()
    private fun err(e: String) = JSONObject().put("error", e).toString()

    val request = DeviceUnlock.Request { _, method, args ->
      sent.add(method)
      val o = JSONObject(args)
      when (method) {
        "info" -> ok(JSONObject().put("status", status).put("split", split).put("slots", org.json.JSONArray(if (k1 != null) listOf("device") else emptyList<String>())))
        "status" -> ok(status)
        "encrypt" -> if (status != "plaintext") err("storage is not plaintext") else { k1 = b(o, "key"); status = "unlocked"; ok() }
        "split" -> when {
          pendingK2 != null -> err("a storage migration is unfinished; restart to complete it")
          halfSplit -> { pendingK2 = b(o, "mainKey"); halfSplit = false; err("storage migration could not finish (rename failed); restart to complete it") }
          failSplit != null -> err(failSplit!!)
          status != "unlocked" -> err("storage is not unlocked")
          split -> err("storage is already split")
          else -> { k2 = b(o, "mainKey"); split = true; ok() }
        }
        "unlock" -> {
          val key = b(o, "key")
          val main = b(o, "mainKey")
          when {
            status == "locked" && !(key?.contentEquals(k1) ?: false) -> err("incorrect key")
            main != null && !main.contentEquals(k2) -> { if (status == "locked") status = "call"; err("incorrect key") }
            main != null -> { status = "unlocked"; ok() }
            else -> { status = if (split) "call" else "unlocked"; ok() }
          }
        }
        "set_device_key" -> if (status != "unlocked") err("storage is not unlocked") else { k1 = b(o, "key"); k2 = b(o, "mainKey") ?: k2; ok() }
        "decrypt" -> { status = "plaintext"; split = false; k1 = null; k2 = null; ok() }
        else -> ok()
      }
    }

    /** The app killed and started again: K1 opens the call tier, the messages are closed. */
    fun restart() {
      if (status != "plaintext") status = "locked"
      assertEquals("", DeviceUnlock.open(ctxOf!!, request))
    }

    var ctxOf: FakeContext? = null
  }

  private val ctx = FakeContext()
  private val hw = SoftPinHardware()
  private val now = FakeNow()
  private val presence = PlainPresenceSealer()
  private val prompt = FakePresencePrompt()
  private val store = Store().also { it.ctxOf = ctx }
  private val saved = listOf(PinUnlock.hardware, PinUnlock.now, PinUnlock.iterations, DeviceUnlock.sealer, PresenceUnlock.sealer)

  @Before fun fakes() {
    PinUnlock.hardware = hw
    PinUnlock.now = now
    PinUnlock.iterations = 50
    // A fake Keystore answers in no time: the fewest rounds, not 65 535 of them a try.
    PinUnlock.targetMs = 0
    DeviceUnlock.sealer = PlainSealer()
    PresenceUnlock.sealer = presence
  }

  @After fun back() {
    DeviceUnlock.restartedForTest()
    PinUnlock.restartedForTest()
    PinUnlock.hardware = saved[0] as PinUnlock.Hardware
    PinUnlock.now = saved[1] as PinUnlock.Now
    PinUnlock.iterations = saved[2] as Int
    PinUnlock.targetMs = 1_000
    DeviceUnlock.sealer = saved[3] as DeviceUnlock.Sealer
    PresenceUnlock.sealer = saved[4] as PresenceUnlock.Sealer
    ctx.dir.listFiles()?.forEach { it.delete() }
  }

  /** The fingerprint's way to the kept K2, as MainActivity.presence(make = false) gives it. */
  private val finger = DeviceUnlock.MainKey { use -> PresenceUnlock.withKey(ctx, prompt, "", "", use) }
  private val adopt = PinGate.Biometrics { k2 -> PresenceUnlock.adopt(ctx, prompt, "", "", k2) }
  private fun state() = JSONObject(PinGate.state(ctx, true))
  private fun files() = ctx.dir.list()!!.toSet()

  // -- scenario 1: a PIN and the fingerprint -----------------------------------

  @Test fun aPinAndTheFingerprintEachOpenTheMessagesAndThePinDoesWhenTheFingerprintFails() {
    assertEquals("", PinGate.create(ctx, store.request, "123456", finger, adopt))
    assertEquals(listOf("info", "info", "encrypt", "split"), store.sent)
    assertEquals("unlocked", store.status)
    assertTrue(store.split)
    assertNotNull(store.k2)
    assertEquals(setOf("store-key.sealed", PinUnlock.FILE, PresenceUnlock.FILE), files())
    assertTrue(state().getBoolean("set") && state().getBoolean("biometrics"))

    // the fingerprint works
    store.restart()
    assertEquals("call", store.status)
    assertEquals("", PinGate.openBio(ctx, store.request, finger, false))
    assertEquals("unlocked", store.status)

    // the fingerprint service is stuck: the PIN opens the same messages
    store.restart()
    val stuck = DeviceUnlock.MainKey { use -> PresenceUnlock.withKey(ctx, { _, _, _ -> PresenceUnlock.Answer(null, UnlockFailure.STUCK) }, "", "", use) }
    assertEquals(UnlockFailure.STUCK, PinGate.openBio(ctx, store.request, stuck, false))
    assertEquals("call", store.status)
    assertTrue("a failed prompt costs neither wrap", state().getBoolean("set") && state().getBoolean("biometrics"))
    var kept: ByteArray? = null
    assertEquals("", PinGate.open(ctx, store.request, "123456", false) { kept = it.copyOf() })
    assertEquals("unlocked", store.status)
    assertArrayEquals("the copy for the silent reopen is the store's key", store.k2, kept)
  }

  @Test fun aRightFingerEndsTheCountOfWrongPins() {
    assertEquals("", PinGate.create(ctx, store.request, "123456", finger, adopt))
    store.restart()
    repeat(5) { assertEquals(PinUnlock.WRONG, PinGate.open(ctx, store.request, "000000", false)) }
    assertEquals(30_000, state().getLong("wait"))
    assertEquals(PinUnlock.WAIT, PinGate.open(ctx, store.request, "123456", false))
    // the wait is the PIN's: the fingerprint opens meanwhile
    assertEquals("", PinGate.openBio(ctx, store.request, finger, false))
    assertEquals(0, state().getLong("wait"))
    assertEquals(0, state().getInt("fails"))
  }

  @Test fun aNewEnrolmentCostsTheFingerprintWrapAndThePinOpens() {
    assertEquals("", PinGate.create(ctx, store.request, "123456", finger, adopt))
    store.restart()
    presence.invalidated = true
    assertEquals(PinGate.BIO_GONE, PinGate.openBio(ctx, store.request, finger, false))
    assertFalse(state().getBoolean("biometrics"))
    assertEquals(setOf("store-key.sealed", PinUnlock.FILE), files())
    presence.invalidated = false
    assertEquals("", PinGate.open(ctx, store.request, "123456", false))
    // ... and the PIN turns the fingerprint on again
    assertEquals("", PinGate.biometricsOn(ctx, "123456", adopt))
    store.restart()
    assertEquals("", PinGate.openBio(ctx, store.request, finger, false))
  }

  @Test fun theFingerprintIsDeclinedAtItsPromptAndThePinIsSetAllTheSame() {
    prompt.yes = false
    assertEquals("", PinGate.create(ctx, store.request, "123456", finger, adopt))
    assertTrue(state().getBoolean("set"))
    assertFalse(state().getBoolean("biometrics"))
    store.restart()
    assertEquals("", PinGate.open(ctx, store.request, "123456", false))
  }

  // -- scenario 2: a PIN alone ---------------------------------------------------

  @Test fun aPinAloneOpensTheMessagesAndWrongEntriesWait() {
    assertEquals("", PinGate.create(ctx, store.request, "123456", finger, null))
    assertEquals(setOf("store-key.sealed", PinUnlock.FILE), files())
    assertEquals(0, prompt.asked)
    store.restart()
    assertEquals(PinGate.BIO_GONE, PinGate.openBio(ctx, store.request, finger, false))
    repeat(4) { assertEquals(PinUnlock.WRONG, PinGate.open(ctx, store.request, "111111", false)) }
    assertEquals(0, state().getLong("wait"))
    assertEquals(PinUnlock.WRONG, PinGate.open(ctx, store.request, "111111", false))
    assertEquals(30_000, state().getLong("wait"))
    assertEquals(5, state().getInt("fails"))
    val asked = store.sent.size
    assertEquals(PinUnlock.WAIT, PinGate.open(ctx, store.request, "123456", false))
    assertEquals("call", store.status)
    // the app killed, the phone restarted, the date changed: the wait is all there
    now.boot++
    now.elapsed = 1
    store.restart()
    assertEquals(30_000, state().getLong("wait"))
    assertEquals(PinUnlock.WAIT, PinGate.open(ctx, store.request, "123456", false))
    now.elapsed += 30_000
    assertEquals("", PinGate.open(ctx, store.request, "123456", false))
    assertEquals("unlocked", store.status)
    assertTrue(store.sent.size > asked)
  }

  @Test fun thePinsKeyIsLostWithNoFingerprintAndNothingOpens() {
    assertEquals("", PinGate.create(ctx, store.request, "123456", finger, null))
    store.restart()
    hw.gone = true
    assertEquals(PinUnlock.GONE, PinGate.open(ctx, store.request, "123456", false))
    assertEquals("call", store.status)
    assertEquals(0, state().getInt("fails"))
  }

  // -- scenario 3: no PIN, the store left plaintext ------------------------------

  @Test fun withNoPinNothingIsMadeAndTurningEncryptionOffForgetsThePin() {
    // The page's choice ("Don't encrypt the database") asks the shell for nothing.
    assertTrue(files().isEmpty())
    assertFalse(state().getBoolean("set"))
    assertEquals("plaintext", store.status)
    // A PIN, then encryption turned off in Settings: every key goes.
    assertEquals("", PinGate.create(ctx, store.request, "123456", finger, adopt))
    assertEquals("", DeviceUnlock.decrypt(ctx, store.request))
    assertEquals("plaintext", store.status)
    assertTrue(files().isEmpty())
    assertTrue(hw.keys.isEmpty())
    assertFalse(state().getBoolean("set"))
  }

  // -- the states around them ----------------------------------------------------

  @Test fun aSplitThatFailsLeavesNoPinAndTheNextCreateFinishesIt() {
    store.failSplit = "storage is not unlocked"
    assertEquals("storage is not unlocked", PinGate.create(ctx, store.request, "123456", finger, null))
    assertFalse(state().getBoolean("set"))
    assertEquals("unlocked", store.status)
    assertFalse(store.split)
    store.failSplit = null
    assertEquals("", PinGate.create(ctx, store.request, "123456", finger, null))
    assertTrue(store.split)
    store.restart()
    assertEquals("", PinGate.open(ctx, store.request, "123456", false))
  }

  @Test fun aSplitThatStoppedPartWayKeepsItsWrapAgainstASecondCreate() {
    // libtacky took the key, its swap of the files stopped part-way and is finished at the next start
    store.halfSplit = true
    val first = PinGate.create(ctx, store.request, "123456", finger, null)
    assertTrue(first, first.contains("restart to complete it"))
    assertFalse(store.split)
    assertTrue("the wrap is kept: the store may have its key", PinUnlock.saved(ctx))
    // the page shows the error over a fresh keypad, and the person types the PIN again
    assertEquals(DeviceUnlock.UNSETTLED, PinGate.create(ctx, store.request, "123456", finger, null))
    assertTrue(PinUnlock.saved(ctx))
    // the restart finishes the swap: the store is split under the first key, which the PIN opens
    store.finishSplit()
    PinUnlock.restartedForTest()
    store.restart()
    assertEquals("call", store.status)
    assertEquals("", PinGate.open(ctx, store.request, "123456", false))
  }

  /** An install from before the PIN: encrypted, split, K2 under the fingerprint or screen lock. */
  private fun installFromBefore(bound: Boolean) {
    presence.bound = bound
    assertEquals("", DeviceUnlock.encrypt(ctx, store.request, DeviceUnlock.MainKey { use -> PresenceUnlock.turnOnWith(ctx, prompt, "", "", use) }))
    assertTrue(store.split)
    assertEquals(setOf("store-key.sealed", PresenceUnlock.FILE), files())
  }

  @Test fun anInstallFromBeforeGainsAPinForTheSameKeyAndItsOldWrapThatTheScreenLockOpensGoes() {
    installFromBefore(bound = true)
    val k2 = store.k2!!.copyOf()
    val asked = prompt.asked
    assertEquals("", PinGate.create(ctx, store.request, "123456", finger, null))
    assertEquals("asked once, to release the key", asked + 1, prompt.asked)
    assertArrayEquals(k2, store.k2)
    // the PIN is the only way in now: the screen lock's PIN opens nothing any more
    assertEquals(setOf("store-key.sealed", PinUnlock.FILE), files())
    assertTrue(presence.keys.isEmpty())
    store.restart()
    assertEquals(PinGate.BIO_GONE, PinGate.openBio(ctx, store.request, finger, false))
    assertEquals("", PinGate.open(ctx, store.request, "123456", false))
    assertEquals("a PIN is already set", PinGate.create(ctx, store.request, "654321", finger, null))
  }

  @Test fun anInstallFromBeforeThatWantsTheFingerprintToo() {
    installFromBefore(bound = true)
    val k2 = store.k2!!.copyOf()
    val asked = prompt.asked
    assertEquals("", PinGate.create(ctx, store.request, "123456", finger, adopt))
    assertEquals("asked twice: the old key released, the new wrap sealed", asked + 2, prompt.asked)
    assertEquals(setOf("store-key.sealed", PinUnlock.FILE, PresenceUnlock.FILE), files())
    store.restart()
    assertEquals("", PinGate.openBio(ctx, store.request, finger, false))
    assertArrayEquals(k2, store.k2)
    store.restart()
    assertEquals("", PinGate.open(ctx, store.request, "123456", false))
  }

  @Test fun anInstallFromBeforeThatCancelsThePromptKeepsWhatItHad() {
    installFromBefore(bound = true)
    prompt.yes = false
    assertEquals(PresenceUnlock.CANCELLED, PinGate.create(ctx, store.request, "123456", finger, null))
    assertFalse(state().getBoolean("set"))
    assertEquals(setOf("store-key.sealed", PresenceUnlock.FILE), files())
  }

  @Test fun killedAfterThePinIsInPlaceTheOldWrapGoesAtTheNextUnlock() {
    installFromBefore(bound = true)
    val old = File(ctx.dir, PresenceUnlock.FILE).readBytes()
    val key = presence.keys.toMap()
    val k2 = store.k2!!.copyOf()
    // the PIN's wrap put in place, and the process dead before the old one was dropped
    val dies = DeviceUnlock.MainKey { use -> use(k2); throw IllegalStateException("killed") }
    runCatching { PinGate.create(ctx, store.request, "123456", dies, null) }
    File(ctx.dir, PresenceUnlock.FILE).writeBytes(old)
    presence.keys.putAll(key)
    File(ctx.dir, PinGate.OLD_WRAP).writeBytes(byteArrayOf(1))
    assertTrue(state().getBoolean("set") && state().getBoolean("biometrics"))
    store.restart()
    // the wrap the screen lock opens too is no way in
    assertEquals(PinGate.BIO_GONE, PinGate.openBio(ctx, store.request, finger, false))
    assertEquals(setOf("store-key.sealed", PinUnlock.FILE), files())
    assertEquals("", PinGate.open(ctx, store.request, "123456", false))
    // the fingerprint turned on after it stays
    assertEquals("", PinGate.biometricsOn(ctx, "123456", adopt))
    store.restart()
    assertEquals("", PinGate.openBio(ctx, store.request, finger, false))
  }

  @Test fun killedBeforeThePinIsInPlaceTheOldWrapStaysAndAPinIsMadeAgain() {
    installFromBefore(bound = true)
    File(ctx.dir, PinGate.OLD_WRAP).writeBytes(byteArrayOf(1))
    store.restart()
    assertEquals("", PinGate.openBio(ctx, store.request, finger, false))
    assertEquals(setOf("store-key.sealed", PresenceUnlock.FILE), files())
    assertEquals("", PinGate.create(ctx, store.request, "123456", finger, null))
    assertEquals(setOf("store-key.sealed", PinUnlock.FILE), files())
  }

  @Test fun aPinThatCannotBeMadeCostsNothing() {
    installFromBefore(bound = true)
    val had = files()
    // the prompt fails, by the finger and by the screen lock
    for (why in listOf(UnlockFailure.STUCK, UnlockFailure.LOCKOUT, UnlockFailure.KEYSTORE)) {
      assertEquals(why, PinGate.create(ctx, store.request, "123456", { why }, adopt))
      assertEquals(had, files())
    }
    // the PIN's own Keystore key is lost as it is made: the kept wrap is not taken for the lost one
    hw.gone = true
    assertTrue(PinGate.create(ctx, store.request, "123456", finger, null).isNotEmpty())
    assertEquals(had, files())
    hw.gone = false
    store.restart()
    assertEquals("", PinGate.openBio(ctx, store.request, finger, false))
  }

  @Test fun theMessagesOpenAndTheirKeyLostThePinGetsANewOne() {
    installFromBefore(bound = true)
    val k2 = store.k2!!.copyOf()
    // the screen lock was removed under the open messages: the Keystore drops the bound key
    presence.invalidated = true
    assertEquals("", PinGate.create(ctx, store.request, "123456", finger, null))
    assertFalse(k2.contentEquals(store.k2))
    assertEquals(setOf("store-key.sealed", PinUnlock.FILE), files())
    store.restart()
    assertEquals("", PinGate.open(ctx, store.request, "123456", false))
    assertEquals("unlocked", store.status)
  }

  // -- the gate in Settings: "is it you?" ------------------------------------------

  @Test fun theCheckOpensTheWrapCountsAndWaitsAsTheUnlockAndAsksTheStoreNothing() {
    assertEquals("", PinGate.create(ctx, store.request, "123456", finger, adopt))
    val sent = store.sent.size
    assertEquals("", PinGate.check(ctx, "123456"))
    assertEquals("", PinGate.checkBio(ctx, finger))
    repeat(5) { assertEquals(PinUnlock.WRONG, PinGate.check(ctx, "000000")) }
    assertEquals(30_000, state().getLong("wait"))
    // one count for both: the right PIN waits, here and at the unlock
    assertEquals(PinUnlock.WAIT, PinGate.check(ctx, "123456"))
    store.restart()
    assertEquals(PinUnlock.WAIT, PinGate.open(ctx, store.request, "123456", false))
    // a finger ends it, as at the unlock
    val asked = prompt.asked
    assertEquals("", PinGate.checkBio(ctx, finger))
    assertEquals(asked + 1, prompt.asked)
    assertEquals(0, state().getInt("fails"))
    assertEquals("", PinGate.check(ctx, "123456"))
    assertEquals("the store was asked only by its restart and the refused unlock", 0, store.sent.drop(sent).count { it == "set_device_key" || it == "split" })
    assertEquals("call", store.status)
  }

  @Test fun theCheckSaysNoToAnotherEnrolmentAndWithNoPin() {
    assertEquals(PinUnlock.NONE, PinGate.check(ctx, "123456"))
    installFromBefore(bound = true)
    // no PIN: nothing the fingerprint alone answers for
    assertEquals(PinUnlock.NONE, PinGate.checkBio(ctx, finger))
    assertEquals("", PinGate.create(ctx, store.request, "123456", finger, adopt))
    presence.invalidated = true
    assertEquals(PinGate.BIO_GONE, PinGate.checkBio(ctx, finger))
    assertFalse(state().getBoolean("biometrics"))
    assertEquals("", PinGate.check(ctx, "123456"))
  }

  @Test fun aKeyKeptWithNoProtectionLosesThatWrapOnceThePinIsSet() {
    installFromBefore(bound = false)
    assertEquals("", PinGate.create(ctx, store.request, "123456", finger, null))
    assertEquals(setOf("store-key.sealed", PinUnlock.FILE), files())
    assertTrue(presence.keys.isEmpty())
    store.restart()
    assertEquals("", PinGate.open(ctx, store.request, "123456", false))
  }

  @Test fun thePinIsChangedByTheOldOneOrByTheFingerprintWhenForgotten() {
    assertEquals("", PinGate.create(ctx, store.request, "123456", finger, adopt))
    assertEquals(PinUnlock.WRONG, PinGate.change(ctx, "999999", "654321", finger))
    assertEquals(PinUnlock.LENGTH, PinGate.change(ctx, "123456", "12", finger))
    assertEquals("", PinGate.change(ctx, "123456", "654321", finger))
    store.restart()
    assertEquals(PinUnlock.WRONG, PinGate.open(ctx, store.request, "123456", false))
    assertEquals("", PinGate.open(ctx, store.request, "654321", false))
    // forgotten: the fingerprint releases the key for a new PIN
    assertEquals("", PinGate.change(ctx, "", "777777", finger))
    store.restart()
    assertEquals("", PinGate.open(ctx, store.request, "777777", false))
    // ... and a lost Keystore key of the PIN's is mended the same way
    hw.keys.clear()
    store.restart()
    assertEquals(PinUnlock.GONE, PinGate.open(ctx, store.request, "777777", false))
    assertEquals("", PinGate.openBio(ctx, store.request, finger, false))
    assertEquals("", PinGate.change(ctx, "", "888888", finger))
    store.restart()
    assertEquals("", PinGate.open(ctx, store.request, "888888", false))
  }

  @Test fun withoutTheFingerprintAForgottenPinCannotBeChanged() {
    assertEquals("", PinGate.create(ctx, store.request, "123456", finger, null))
    assertEquals(PinUnlock.WRONG, PinGate.change(ctx, "", "654321", finger))
    assertEquals("", PinGate.open(ctx, store.also { it.restart() }.request, "123456", false))
  }

  @Test fun theFingerprintIsTurnedOffAndOnByThePin() {
    assertEquals("", PinGate.create(ctx, store.request, "123456", finger, adopt))
    assertEquals("", PinGate.biometricsOff(ctx, "123456"))
    assertFalse(state().getBoolean("biometrics"))
    assertTrue(presence.keys.isEmpty())
    assertEquals(PinUnlock.WRONG, PinGate.biometricsOn(ctx, "000000", adopt))
    assertFalse(state().getBoolean("biometrics"))
    assertEquals("", PinGate.biometricsOn(ctx, "123456", adopt))
    assertTrue(state().getBoolean("biometrics"))
    // never without a PIN: the fingerprint wrap would be the only way in
    PinUnlock.forget(ctx)
    assertEquals(PinUnlock.NONE, PinGate.biometricsOff(ctx, "123456"))
    assertTrue(File(ctx.dir, PresenceUnlock.FILE).isFile)
  }

  @Test fun theFingerprintIsNotTurnedOffByOneWhoDoesNotKnowThePin() {
    // months of opening by the finger: the PIN is forgotten
    assertEquals("", PinGate.create(ctx, store.request, "123456", finger, adopt))
    assertEquals(PinUnlock.WRONG, PinGate.biometricsOff(ctx, "000000"))
    assertEquals(PinUnlock.WRONG, PinGate.biometricsOff(ctx, ""))
    assertTrue("the only way in that still works stays", state().getBoolean("biometrics"))
    assertEquals(1, state().getInt("fails"))
    store.restart()
    assertEquals("", PinGate.openBio(ctx, store.request, finger, false))
    // ... nor when the Keystore lost the PIN's key
    hw.keys.clear()
    assertEquals(PinUnlock.GONE, PinGate.biometricsOff(ctx, "123456"))
    assertTrue(state().getBoolean("biometrics"))
    // the way out: a new PIN by the fingerprint, then off with it
    assertEquals("", PinGate.change(ctx, "", "654321", finger))
    assertEquals("", PinGate.biometricsOff(ctx, "654321"))
    assertFalse(state().getBoolean("biometrics"))
    store.restart()
    assertEquals("", PinGate.open(ctx, store.request, "654321", false))
  }

  @Test fun noNewKeyIsMadeBehindAPin() {
    assertTrue(PinGate.mayMakeKey(ctx, true))
    assertFalse(PinGate.mayMakeKey(ctx, false))
    assertEquals("", PinGate.create(ctx, store.request, "123456", finger, null))
    // "Unlock with this device" turned on again: with no fingerprint wrap it would make a new K2
    assertFalse(PinGate.mayMakeKey(ctx, true))
    val k2 = store.k2!!.copyOf()
    assertEquals(UnlockFailure.GONE, DeviceUnlock.turnOn(ctx, store.request, DeviceUnlock.MainKey { use -> PresenceUnlock.withKey(ctx, prompt, "", "", use) }))
    assertArrayEquals(k2, store.k2)
    store.restart()
    assertEquals("", PinGate.open(ctx, store.request, "123456", false))
  }

  @Test fun aFingerprintWrapIsNeverMadeUnderAPlainKey() {
    assertEquals("", PinGate.create(ctx, store.request, "123456", finger, null))
    presence.bound = false
    assertEquals(UnlockFailure.NO_CREDENTIAL, PinGate.biometricsOn(ctx, "123456", adopt))
    assertFalse(state().getBoolean("biometrics"))
    assertTrue(presence.keys.isEmpty())
  }
}
