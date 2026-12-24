package im.another.messenger

import android.content.Context
import android.os.SystemClock
import android.provider.Settings
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Log
import java.io.File
import java.nio.ByteBuffer
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.Mac
import javax.crypto.SecretKey
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec

/**
 * The app PIN's wrap of the presence key K2 (docs/android-pin.md): a
 * second, independent way to the messages beside PresenceUnlock's
 * biometric wrap, which needs no system prompt.
 *
 * The file `pin-key.sealed` (noBackupFilesDir): version (1 or 2, which
 * Keystore entry) | rounds (u16) | iterations (u32) | salt (16) | iv (12) |
 * AES-256-GCM(KEK, K2). The key that opens it needs BOTH the PIN and this
 * phone's hardware:
 *
 *     s   = PBKDF2-HMAC-SHA256(PIN, salt, iterations)
 *     h   = s; rounds times: h = HMAC(Kp, h)   -- Kp never leaves the Keystore
 *     KEK = HMAC-SHA256(key = s, LABEL | h)
 *
 * A wrong PIN is a GCM tag that does not match; no hash of the PIN is
 * kept. The files alone give nothing to guess against, because Kp (256
 * bits, StrongBox where the phone has one, else the TEE) is not in them.
 * On the phone every guess pays [rounds] Keystore operations. The count
 * is chosen at creation from the fastest of several short runs of
 * operations on an already loaded key ([measure]): what even an attacker
 * running as the app must pay per round, not what a busy phone happened to take. Root
 * cannot remove that cost; it may run guesses side by side where the
 * secure hardware serves several operations at once (docs/android-pin.md).
 * Kp asks for no fingerprint and is not bound to the screen lock, so
 * removing the lock or a stuck biometric service does not cost the PIN.
 *
 * Wrong entries ([Tries], `pin-tries`): counted and synced BEFORE the PIN
 * is tried, so a kill mid-check is a counted try; waits grow ([delayAfter])
 * and never destroy anything. The wait runs on the time since boot, never
 * the wall clock; after a reboot the whole wait starts again.
 *
 * Changing the PIN writes the new wrap beside the old one under the other
 * Keystore entry, opens it once as proof, renames it into place and only
 * then drops the old entry: a process that dies anywhere leaves a wrap
 * that opens.
 *
 * Plain JVM apart from [KeystoreHardware] and [SystemClockNow]; src/test
 * swaps both. Every key derived here and K2 are zeroed after use. The PIN
 * itself is not: it arrives as a String from the page's bridge, which the
 * JVM keeps until it collects it; only the char copy made here is wiped.
 */
object PinUnlock {
  const val TAG = "anotherim-pinunlock"

  const val ALIAS = "anotherim-store-pin-key"
  const val ALIAS_B = "anotherim-store-pin-key-b"
  const val FILE = "pin-key.sealed"
  const val TRIES = "pin-tries"
  const val VERSION: Byte = 1
  const val VERSION_B: Byte = 2

  const val MIN = 6
  const val MAX = 12
  const val ITERATIONS = 200_000
  const val KEY_BYTES = 32
  private const val SALT_BYTES = 16
  private const val IV_BYTES = 12
  private const val HEADER = 1 + 2 + 4 + SALT_BYTES
  private const val MIN_ROUNDS = 4
  /** The header keeps the count in 16 bits. */
  private const val MAX_ROUNDS = 65_535

  /** The words the page reads. */
  const val WRONG = "pin:wrong"
  const val WAIT = "pin:wait"
  const val GONE = "pin:gone"
  const val NONE = "pin:none"
  const val LENGTH = "pin:length"

  /** The try could not be counted (no room on the phone to write the count), so it was not made. */
  const val NO_SPACE = "pin:count"

  private val AAD = "another.im store pin wrap v1".toByteArray()
  private val KEK_LABEL = "another.im store pin kek v1".toByteArray()

  /** Kp: an HMAC-SHA256 key that cannot be read out. The Keystore on a phone. */
  interface Hardware {
    /** A new key under `alias`, any old one dropped first. */
    fun make(context: Context, alias: String)

    /**
     * The key `alias`, loaded once, as a function that HMACs under it: the
     * cheapest way anyone on this phone can use it, so what is timed and
     * what a try pays are the same thing. [PresenceUnlock.KeyGone], at the
     * load or at a use, when the key is gone for good.
     */
    fun open(alias: String): (ByteArray) -> ByteArray

    fun forget(alias: String)
  }

  /** Time that no setting changes: milliseconds since boot, and which boot. */
  interface Now {
    fun elapsed(): Long
    fun boot(context: Context): Int
  }

  @Volatile var hardware: Hardware = KeystoreHardware
  @Volatile var now: Now = SystemClockNow

  /** How long the Keystore rounds of one try should take on this phone. */
  @Volatile var targetMs = 1_000L

  /** The clock [measure] reads, in nanoseconds (src/test's own). */
  @Volatile var nanos: () -> Long = System::nanoTime

  /** The count and the wait: short reads and writes, never held across a try (the page asks [waitLeft] while one runs). */
  private val triesLock = Any()

  /** PBKDF2's iterations for a new wrap (src/test lowers it; a kept wrap reads its own). */
  @Volatile var iterations = ITERATIONS

  private val lock = Any()

  /** Reads a kept wrap (src/test's own, for a read that fails in passing). */
  @Volatile internal var read: (File) -> ByteArray = { it.readBytes() }

  /**
   * This process kept a new wrap after an answer that may have come after
   * the store took its key ([makeWith]): nothing forgets it before a
   * restart, when libtacky has finished or dropped its swap and the
   * store's own word says which.
   */
  @Volatile
  var unsettled = false
    private set

  /** A new process, as far as [unsettled] goes (src/test's restart). */
  internal fun restartedForTest() {
    unsettled = false
  }

  private fun file(context: Context) = File(context.noBackupFilesDir, FILE)
  private fun pending(context: Context) = File(context.noBackupFilesDir, "$FILE.new")
  private fun triesFile(context: Context) = File(context.noBackupFilesDir, TRIES)

  /** Whether this phone keeps a PIN wrap. */
  fun saved(context: Context): Boolean = file(context).isFile || pending(context).isFile

  fun valid(pin: String): Boolean = pin.length in MIN..MAX && pin.all { it in '0'..'9' }

  // -- wrong entries ------------------------------------------------------------

  /** `fails` wrong entries so far, `left` ms still to wait as of `stamp` (ms since boot `boot`). */
  data class Tries(val fails: Int, val left: Long, val stamp: Long, val boot: Int)

  /** The wait after the `fails`th wrong entry in a row. */
  fun delayAfter(fails: Int): Long = when {
    fails < 5 -> 0L
    fails == 5 -> 30_000L
    fails == 6 -> 60_000L
    fails == 7 -> 5 * 60_000L
    fails == 8 -> 15 * 60_000L
    else -> 60 * 60_000L
  }

  private fun readTries(context: Context): Tries {
    val f = triesFile(context)
    if (!f.isFile) return Tries(0, 0, 0, 0)
    return try {
      val p = f.readText().trim().split(' ')
      Tries(p[0].toInt().coerceAtLeast(0), p[1].toLong().coerceAtLeast(0), p[2].toLong(), p[3].toInt())
    } catch (e: Exception) {
      // A file that cannot be read is not a way round the wait: the
      // longest one, from now, written once so that it runs out like any
      // other (given anew at every read it would never end).
      Log.w(TAG, "the PIN's count could not be read: $e")
      Tries(9, delayAfter(9), now.elapsed(), now.boot(context)).also { runCatching { writeTries(context, it) } }
    }
  }

  private fun writeTries(context: Context, t: Tries) {
    val f = triesFile(context)
    val next = File(f.path + ".new")
    Durable.write(next, "${t.fails} ${t.left} ${t.stamp} ${t.boot}\n".toByteArray())
    if (!next.renameTo(f)) throw java.io.IOException("the PIN's count could not be put in place")
    Durable.syncDir(f.parentFile)
  }

  /**
   * The count as of now: the time passed in this boot taken off the wait.
   * Another boot, or a clock since boot that went backwards, takes nothing
   * off: the wait left starts again from here.
   */
  private fun current(context: Context): Tries {
    val t = readTries(context)
    if (t.left <= 0) return t
    val e = now.elapsed()
    val b = now.boot(context)
    val passed = if (b == t.boot && e >= t.stamp) e - t.stamp else 0L
    val moved = t.copy(left = (t.left - passed).coerceAtLeast(0), stamp = e, boot = b)
    if (b != t.boot || e < t.stamp) runCatching { writeTries(context, moved) }
    return moved
  }

  /** Milliseconds until a PIN may be tried; 0 is now. */
  fun waitLeft(context: Context): Long = synchronized(triesLock) { current(context).left }

  /** Wrong entries in a row so far. */
  fun fails(context: Context): Int = synchronized(triesLock) { readTries(context).fails }

  /** The person proved themselves (a right PIN, a fingerprint): the count starts again. */
  fun proved(context: Context) = synchronized(triesLock) {
    val f = triesFile(context)
    if (f.exists() && !f.delete()) runCatching { writeTries(context, Tries(0, 0, 0, 0)) }
    Unit
  }

  // -- the wrap -----------------------------------------------------------------

  private class Header(val version: Byte, val rounds: Int, val iterations: Int, val salt: ByteArray) {
    val alias: String get() = if (version == VERSION_B) ALIAS_B else ALIAS
    fun bytes(): ByteArray = ByteBuffer.allocate(HEADER).put(version).putShort(rounds.toShort()).putInt(iterations).put(salt).array()
  }

  private fun header(blob: ByteArray): Header? {
    if (blob.size != HEADER + IV_BYTES + KEY_BYTES + 16) return null
    val b = ByteBuffer.wrap(blob)
    val version = b.get()
    if (version != VERSION && version != VERSION_B) return null
    val rounds = b.short.toInt() and 0xffff
    val iterations = b.int
    if (rounds < 1 || iterations < 1) return null
    return Header(version, rounds, iterations, ByteArray(SALT_BYTES).also { b.get(it) })
  }

  private fun hmac(key: ByteArray, vararg data: ByteArray): ByteArray {
    val m = Mac.getInstance("HmacSHA256")
    m.init(SecretKeySpec(key, "HmacSHA256"))
    data.forEach { m.update(it) }
    return m.doFinal()
  }

  /** KEK for `pin` under `h`'s salt, rounds and Keystore entry. Throws what [Hardware.mac] throws. */
  private fun kek(pin: String, h: Header): ByteArray {
    val chars = pin.toCharArray()
    val spec = PBEKeySpec(chars, h.salt, h.iterations, 256)
    var s = ByteArray(0)
    var x = ByteArray(0)
    try {
      s = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).encoded
      x = s.copyOf()
      // The key is loaded once for the try, as an attacker would.
      val mac = hardware.open(h.alias)
      repeat(h.rounds) {
        val next = mac(x)
        x.fill(0)
        x = next
      }
      if (x.size != 32) throw IllegalStateException("the PIN key's answer is not 32 bytes")
      return hmac(s, KEK_LABEL, x)
    } finally {
      spec.clearPassword()
      chars.fill('0')
      s.fill(0)
      x.fill(0)
    }
  }

  private fun gcm(mode: Int, kek: ByteArray, iv: ByteArray, h: Header): Cipher =
    Cipher.getInstance("AES/GCM/NoPadding").apply {
      init(mode, SecretKeySpec(kek, "AES"), GCMParameterSpec(128, iv))
      updateAAD(AAD)
      updateAAD(h.bytes())
    }

  /** K2 from `blob` with `pin`: AEADBadTagException for a wrong PIN, the Keystore's own failures as they are. */
  private fun unwrap(blob: ByteArray, h: Header, pin: String): ByteArray {
    val k = kek(pin, h)
    try {
      return gcm(Cipher.DECRYPT_MODE, k, blob.copyOfRange(HEADER, HEADER + IV_BYTES), h).doFinal(blob, HEADER + IV_BYTES, blob.size - HEADER - IV_BYTES)
    } finally {
      k.fill(0)
    }
  }

  /**
   * How many Keystore rounds take about [targetMs] on this phone under
   * the new key `alias`: the key loaded once and warmed, then [BATCHES]
   * runs of [BATCH] operations one after another, and the FASTEST run's
   * mean decides. A run, not the single fastest operation: one lucky
   * sample (on the emulator a fifth of the usual time) would set a count
   * that makes every unlock of the owner's take seconds, for a speed no
   * attacker keeps up over a whole guess either. The fastest run, not the
   * mean of all: a guess is made when the phone is idle, not while it is
   * busy making keys.
   */
  private fun measure(alias: String): Int {
    val mac = hardware.open(alias)
    val probe = ByteArray(32)
    repeat(3) { mac(probe) }
    var best = Long.MAX_VALUE
    repeat(BATCHES) {
      val t0 = nanos()
      repeat(BATCH) { mac(probe) }
      best = minOf(best, (nanos() - t0) / BATCH)
    }
    return roundsFor(best)
  }

  private const val BATCHES = 6
  private const val BATCH = 8


  /** The rounds for an operation that takes `perNanos` at its fastest: [targetMs] worth, within what the header holds. */
  fun roundsFor(perNanos: Long): Int =
    (targetMs * 1_000_000 / perNanos.coerceAtLeast(1_000)).coerceIn(MIN_ROUNDS.toLong(), MAX_ROUNDS.toLong()).toInt()

  /** The Keystore entry of the kept wrap, or null when there is none that reads. */
  private fun keptAlias(context: Context): String? =
    runCatching { file(context).takeIf { it.isFile }?.let { read(it) }?.let { header(it) }?.alias }.getOrNull()

  /**
   * A wrap left under its new name by a process that died: the only one
   * (a creation whose store may have taken K2) becomes the kept one;
   * beside a kept one (a change of PIN not finished) it goes, with its
   * Keystore entry, since the kept wrap still opens the same K2.
   */
  private fun settle(context: Context) {
    val next = pending(context)
    if (!next.isFile) return
    val f = file(context)
    if (!f.isFile) {
      if (next.renameTo(f)) Durable.syncDir(f.parentFile)
      return
    }
    val stale = runCatching { header(next.readBytes())?.alias }.getOrNull()
    next.delete()
    val kept = keptAlias(context)
    if (stale != null && stale != kept) runCatching { hardware.forget(stale) }
  }

  /**
   * K2 wrapped under `pin` into the file's new name, under the Keystore
   * entry the kept wrap does not use, and opened once as proof. The
   * caller puts it in place ([promote]) or drops it ([dropPending]).
   */
  private fun stage(context: Context, pin: String, k2: ByteArray) {
    // A kept wrap that cannot be read just now names no entry: nothing is
    // made beside it, or the entry made (and dropped on a failure) could be its own.
    val kept = file(context)
    if (kept.isFile) {
      try {
        read(kept)
      } catch (e: Exception) {
        throw java.io.IOException("the kept PIN wrap cannot be read: $e")
      }
    }
    val alias = if (keptAlias(context) == ALIAS) ALIAS_B else ALIAS
    val next = pending(context)
    next.delete()
    try {
      stageUnder(alias, next, context, pin, k2)
    } catch (e: Exception) {
      // Never the kept wrap's entry: this one sealed nothing that is kept.
      next.delete()
      runCatching { hardware.forget(alias) }
      throw e
    }
  }

  private fun stageUnder(alias: String, next: File, context: Context, pin: String, k2: ByteArray) {
    hardware.make(context, alias)
    val h = Header(if (alias == ALIAS_B) VERSION_B else VERSION, measure(alias), iterations, ByteArray(SALT_BYTES).also { SecureRandom().nextBytes(it) })
    val iv = ByteArray(IV_BYTES).also { SecureRandom().nextBytes(it) }
    val k = kek(pin, h)
    val blob = try {
      h.bytes() + iv + gcm(Cipher.ENCRYPT_MODE, k, iv, h).doFinal(k2)
    } finally {
      k.fill(0)
    }
    Durable.write(next, blob)
    // The file's name too, before anything is given the key (Durable's rule for a key file).
    Durable.syncDir(next.parentFile)
    // Proof, from the disk: what was written opens with this PIN to this key.
    val read = next.readBytes()
    val back = unwrap(read, header(read) ?: throw IllegalStateException("the PIN's new wrap does not read"), pin)
    try {
      if (!back.contentEquals(k2)) throw IllegalStateException("the PIN's new wrap does not open to the key")
    } finally {
      back.fill(0)
    }
  }

  private fun dropPending(context: Context) {
    val next = pending(context)
    val alias = runCatching { header(next.readBytes())?.alias }.getOrNull()
    next.delete()
    if (alias != null && alias != keptAlias(context)) runCatching { hardware.forget(alias) }
  }

  /** The staged wrap becomes the kept one, the old one's Keystore entry going last; false when it stays under its new name. */
  private fun promote(context: Context): Boolean {
    val f = file(context)
    val old = keptAlias(context)
    val next = pending(context)
    val new = header(next.readBytes())?.alias
    if (!next.renameTo(f)) {
      Log.w(TAG, "the PIN's wrap stays under its new name")
      return false
    }
    Durable.syncDir(f.parentFile)
    if (old != null && old != new) runCatching { hardware.forget(old) }
    return true
  }

  /**
   * `pin` becomes the PIN that opens `k2`, a key the store already has
   * (an install that gains a PIN, a changed PIN). "" when done; on any
   * failure the kept wrap, if there was one, is as it was.
   */
  fun set(context: Context, pin: String, k2: ByteArray): String = synchronized(lock) {
    if (!valid(pin)) return LENGTH
    if (k2.size != KEY_BYTES) return "the key is not $KEY_BYTES bytes"
    try {
      settle(context)
      stage(context, pin, k2)
      // Not in place is not done: the old PIN, if there was one, is still the PIN.
      if (!promote(context)) throw java.io.IOException("the PIN's new wrap could not be put in place")
      runCatching { proved(context) }
      ""
    } catch (e: Exception) {
      Log.w(TAG, "the PIN could not be set: $e")
      runCatching { dropPending(context) }
      UnlockFailure.fromKeystore(e)
    }
  }

  /**
   * A new K2 for a store that has none yet (a first start, an unsplit
   * store): made here, wrapped under `pin` and proven before [use] gives
   * it to the store, put in place once [use] answered "". A refusal the
   * store made before writing anything drops the wrap; any other error
   * keeps it, since the store may have the key ([settle] adopts it).
   */
  fun makeWith(context: Context, pin: String, use: (ByteArray) -> String): String {
    if (!valid(pin)) return LENGTH
    val k2 = ByteArray(KEY_BYTES).also { SecureRandom().nextBytes(it) }
    try {
      val staged = synchronized(lock) {
        try {
          settle(context)
          if (file(context).isFile) {
            "a PIN is already set"
          } else {
            stage(context, pin, k2)
            ""
          }
        } catch (e: Exception) {
          Log.w(TAG, "the PIN could not be created: $e")
          runCatching { dropPending(context) }
          UnlockFailure.fromKeystore(e)
        }
      }
      if (staged.isNotEmpty()) return staged
      // Not under the lock: the store's migration and a prompt take their time.
      val err = try {
        use(k2)
      } catch (e: Exception) {
        e.message ?: e.toString()
      }
      synchronized(lock) {
        when {
          err.isEmpty() -> {
            promote(context)
            runCatching { proved(context) }
          }
          DeviceUnlock.refusedBeforeWriting(err) || err == PresenceUnlock.CANCELLED -> runCatching { dropPending(context) }
          else -> {
            unsettled = true
            Log.w(TAG, "the store may already have the new key ($err); the PIN's wrap is kept until a restart settles it")
          }
        }
      }
      return err
    } finally {
      k2.fill(0)
    }
  }

  /**
   * K2 for [use], opened with `pin`: [use]'s answer, or [NONE] (no PIN
   * wrap), [WAIT] (too early after wrong entries; nothing was tried),
   * [WRONG], [GONE] (the Keystore lost Kp for good, or the file is no
   * wrap), or an UnlockFailure word for a Keystore that failed in passing
   * (not counted as a try). K2 is zeroed once [use] returns.
   */
  fun withKey(context: Context, pin: String, use: (ByteArray) -> String): String {
    val k2: ByteArray = synchronized(lock) {
      settle(context)
      val f = file(context)
      if (!f.isFile) return NONE
      if (!valid(pin)) return WRONG
      val blob = try {
        f.readBytes()
      } catch (e: Exception) {
        return UnlockFailure.KEYSTORE
      }
      val h = header(blob) ?: return GONE
      // Counted first: a process killed during the check has used its try.
      val before = synchronized(triesLock) {
        val was = current(context)
        if (was.left > 0) return WAIT
        val fails = was.fails + 1
        try {
          writeTries(context, Tries(fails, delayAfter(fails), now.elapsed(), now.boot(context)))
        } catch (e: Exception) {
          Log.w(TAG, "the PIN's try could not be counted, so it is not made: $e")
          return NO_SPACE
        }
        was
      }
      try {
        unwrap(blob, h, pin).also { proved(context) }
      } catch (e: AEADBadTagException) {
        return WRONG
      } catch (e: Exception) {
        // The Keystore failed before the wrap was tried at all: no guess
        // was answered (the answer is the tag, checked last, in this
        // process), so the count goes back to what it was.
        synchronized(triesLock) { runCatching { writeTries(context, before) } }
        Log.w(TAG, "the PIN could not be tried: $e")
        return when (val w = UnlockFailure.fromKeystore(e)) {
          UnlockFailure.GONE -> GONE
          UnlockFailure.DAMAGED -> UnlockFailure.KEYSTORE
          else -> w
        }
      }
    }
    try {
      return use(k2)
    } finally {
      k2.fill(0)
    }
  }

  /** The PIN wrap, its count and both Keystore entries gone. */
  fun forget(context: Context) = synchronized(lock) {
    file(context).delete()
    pending(context).delete()
    triesFile(context).delete()
    for (a in listOf(ALIAS, ALIAS_B)) {
      try {
        hardware.forget(a)
      } catch (e: Exception) {
        Log.w(TAG, "the Keystore entry $a stays: $e")
      }
    }
  }

  /** elapsedRealtime (it counts sleep) and Settings.Global.BOOT_COUNT. */
  object SystemClockNow : Now {
    override fun elapsed(): Long = SystemClock.elapsedRealtime()
    override fun boot(context: Context): Int = try {
      Settings.Global.getInt(context.contentResolver, Settings.Global.BOOT_COUNT)
    } catch (e: Exception) {
      0
    }
  }

  /**
   * Kp in the Android Keystore: HMAC-SHA256, 256 bits, StrongBox where
   * the phone has one and the TEE otherwise, no user authentication and
   * no unlocked-device requirement (on Android 12 to 14 that would delete
   * the key with the screen lock).
   */
  object KeystoreHardware : Hardware {
    private const val STORE = "AndroidKeyStore"

    private fun keyStore() = KeyStore.getInstance(STORE).apply { load(null) }

    private fun generate(alias: String, inStrongBox: Boolean) {
      val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
        .setKeySize(256)
        .setDigests(KeyProperties.DIGEST_SHA256)
        .setUserAuthenticationRequired(false)
        .setIsStrongBoxBacked(inStrongBox)
        .build()
      val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_HMAC_SHA256, STORE)
      gen.init(spec)
      gen.generateKey()
    }

    override fun make(context: Context, alias: String) {
      runCatching { keyStore().deleteEntry(alias) }
      try {
        generate(alias, true)
      } catch (e: Exception) {
        Log.i(TAG, "no StrongBox for the PIN key ($e), the TEE keeps it")
        generate(alias, false)
      }
    }

    override fun open(alias: String): (ByteArray) -> ByteArray {
      val key = keyStore().getKey(alias, null) as? SecretKey ?: throw PresenceUnlock.KeyGone("no Keystore key for the PIN")
      val m = Mac.getInstance("HmacSHA256")
      try {
        m.init(key)
      } catch (e: KeyPermanentlyInvalidatedException) {
        throw PresenceUnlock.KeyGone("the PIN's Keystore entry was invalidated")
      }
      // One Mac for the try: after doFinal it is ready for the next message under the same key.
      return { data -> m.doFinal(data) }
    }

    override fun forget(alias: String) {
      keyStore().deleteEntry(alias)
    }
  }
}
