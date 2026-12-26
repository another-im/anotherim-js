package im.another.messenger

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG
import android.hardware.biometrics.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import android.hardware.biometrics.BiometricPrompt
import android.os.CancellationSignal
import android.os.Looper
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Log
import java.io.File
import java.security.KeyStore
import java.security.SecureRandom
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec

/**
 * The presence key, K2 of the split vault (docs/push.md,
 * "Unlocked by this device"): the 32 bytes that open the main tier of a
 * split store -- every account's `<jid>.aps`, under its own key in the
 * keyring `data.keys` -- and that this phone releases only with the person
 * there. DeviceUnlock's K1 stays what it was, a key the Keystore hands out
 * without anyone, because a call answered over the lock screen and the
 * push job must open the store with nobody present; once the store is
 * split, K1 opens only the call tier (accounts.db: the accounts and their
 * credentials, the installation settings), which is all a call needs. The
 * messages need this key, and this key needs the person.
 *
 * It is K1's shape: 32 random bytes made here, sealed (AES-256-GCM) under a
 * key of the Android Keystore, StrongBox where the phone has it and the TEE
 * otherwise, the blob kept in noBackupFilesDir (out of auto-backup; a
 * restored copy could not be opened anyway) as `presence-key.sealed`:
 * version byte 1 | iv (12) | ciphertext+tag. What differs is the sealing
 * key: `setUserAuthenticationRequired(true)` with
 * `setUserAuthenticationParameters(0, AUTH_BIOMETRIC_STRONG or
 * AUTH_DEVICE_CREDENTIAL)` -- every use, sealing included, needs a fresh
 * proof by a strong fingerprint or face or the phone's PIN, pattern or
 * password, given through BiometricPrompt with the cipher as its
 * CryptoObject, so it is the Keystore, not the app, that refuses the key to
 * code that did not ask the person -- and `setUnlockedDeviceRequired(true)`,
 * so it never works behind the lock screen. One prompt releases it: the
 * cipher is made first, the prompt authorises exactly that operation, and
 * it is finished in onAuthenticationSucceeded's wake.
 *
 * `setInvalidatedByBiometricEnrollment(false)`, on purpose: the default
 * would destroy the key the day the person adds a fingerprint, and with it
 * the only key this phone has to their messages. A new fingerprint is
 * already gated by the phone's credential.
 *
 * What is NOT avoidable: Android destroys an authentication-bound key for
 * good when the phone's screen lock is removed (the Keystore answers
 * KeyPermanentlyInvalidatedException, [KeyGone] here), and a Keystore
 * wipe or a restore onto another phone loses it too. A store encrypted by
 * default has no passphrase and no recovery key, so K2 is the only way
 * into the messages, and losing it loses every account's messages,
 * roster and OMEMO identity on this phone; the gate can then only offer
 * Start over. The page warns of it where encryption is explained and in
 * Settings' security section. Only an older store that
 * still has a passphrase slot can be opened with that passphrase instead.
 *
 * A phone with no secure lock screen cannot make an authentication-bound
 * key (the Keystore throws at generation). There K2 is sealed under a key
 * that asks for no one, like K1, [hardware] says false and the page says,
 * honestly, that the lock there is not hardware-enforced; no prompt is
 * shown, since there is no lock for it to ask about. libtacky does not know
 * the difference: it only sees 32 bytes. Only there: on a phone with a
 * secure lock screen a bound key that cannot be made (StrongBox and then
 * the TEE refusing) is an error, never a plain key, and a K2 sealed plain
 * before a lock screen was set is sealed again under a bound key the next
 * time the person releases it ([rebind]).
 *
 * Two Keystore entries take turns, [ALIAS] (the file's version byte 1)
 * and [ALIAS_B] (2): [rebind] seals the kept K2 under the other one and
 * drops the old entry only once the new file is in place, so a process
 * that dies half way leaves a key that opens.
 *
 * Plain JVM apart from [KeystoreSealer] and [SystemPrompt], so src/test
 * (PresenceUnlockTest, DeviceUnlockTest) runs the rest with a sealer and a
 * prompt of its own. The key never enters the page: Kotlin sends the
 * requests (DeviceUnlock), and the bytes are zeroed after each use.
 */
object PresenceUnlock {
  const val TAG = "anotherim-presenceunlock"

  /** The Keystore entry K2 is sealed under (the file's [VERSION]). */
  const val ALIAS = "anotherim-store-presence-key"

  /** The other entry, the file's [VERSION_B]: where [rebind] seals the kept K2 next. */
  const val ALIAS_B = "anotherim-store-presence-key-b"

  const val FILE = "presence-key.sealed"
  const val VERSION: Byte = 1
  const val VERSION_B: Byte = 2
  const val KEY_BYTES = 32
  private const val IV_BYTES = 12

  /** What a prompt the person backed out of answers; the page shows its gate again on it. */
  const val CANCELLED = "cancelled"

  /** What [open] answers when this phone keeps no presence key. */
  const val NO_KEY = "this device keeps no key that opens your messages"

  /** Bound into every seal, so a blob of K1's cannot be passed off as K2's. */
  private val AAD = "another.im store presence key v1".toByteArray()

  /**
   * The sealing key behind the blob: the Keystore on a phone, a plain key
   * in src/test. The ciphers it hands out are not used until [Prompt] has
   * authorised them (for an authentication-bound key the Keystore refuses
   * them before that); the AAD and doFinal are done here, after it.
   */
  interface Sealer {
    /**
     * Whether the sealing key `alias` needs the person: the key's own word where
     * it exists, else whether one that does could be made now (a secure
     * lock screen). False means K2 is a plain stored key on this phone.
     */
    fun authBound(context: Context, alias: String = ALIAS): Boolean

    /** Whether a key bound to the person can be made now: the phone has a secure lock screen. */
    fun canBind(context: Context): Boolean

    /**
     * An AES-GCM cipher in ENCRYPT_MODE under the sealing key `alias`, made
     * if missing -- bound to the person where [canBind], else plain; a
     * bound one that cannot be made is an error -- its IV its own.
     */
    fun encrypter(context: Context, alias: String = ALIAS): Cipher

    /**
     * An AES-GCM cipher in DECRYPT_MODE for a blob sealed with `iv`.
     * Throws [KeyGone] when the sealing key will never open anything again
     * (no Keystore entry, or the entry permanently invalidated because the
     * screen lock was removed); anything else it throws is taken as a
     * passing failure that leaves the kept key alone (see [turnOnWith]).
     */
    fun decrypter(iv: ByteArray, alias: String = ALIAS): Cipher

    /** Drop the sealing key `alias` itself. */
    fun forget(alias: String = ALIAS)
  }

  /**
   * What a [Sealer] throws when its key is gone for good: the Keystore has
   * no entry under [ALIAS], or the entry was permanently invalidated (the
   * screen lock was removed). The one failure, with a missing or corrupt
   * sealed file, after which [turnOnWith] may make a new K2.
   */
  class KeyGone(why: String) : Exception(why)

  /**
   * What [unseal] found: the kept K2 ([Key]);
   * a kept key that is [Gone] and opens nothing ever again (no sealed file,
   * a file of another version or the wrong length, a missing or
   * invalidated Keystore entry), the only case in which [turnOnWith] makes
   * a new one; or a [Failed] attempt (the person backed out, the prompt
   * said `error:`, the Keystore refused for a passing reason such as a
   * locked device), which leaves the kept key exactly as it is.
   */
  private sealed class Unsealed {
    /** K2, from a file sealed under `alias`. */
    class Key(val bytes: ByteArray, val alias: String) : Unsealed()
    class Gone(val why: String) : Unsealed()
    class Failed(val why: String) : Unsealed()
  }

  /** The prompt's answer: the cipher it authorised, or null and why not ([CANCELLED], `error:<why>`). */
  data class Answer(val cipher: Cipher?, val error: String)

  /**
   * Asks the person and blocks until they answered: BiometricPrompt with
   * the cipher as CryptoObject on a phone ([SystemPrompt]), a stand-in in
   * src/test. Never called on the main thread.
   */
  fun interface Prompt {
    fun ask(cipher: Cipher, title: String, subtitle: String): Answer
  }

  /** Swapping it (src/test) also drops [hardware]'s remembered answer. */
  @Volatile
  var sealer: Sealer = KeystoreSealer
    set(value) {
      field = value
      hardwareKnown = null
    }

  /** [hardware]'s answer once a sealed key exists, for the life of the process; null until then. */
  @Volatile
  private var hardwareKnown: Boolean? = null

  private fun file(context: Context) = File(context.noBackupFilesDir, FILE)

  private fun pending(context: Context) = File(context.noBackupFilesDir, "$FILE.new")

  /**
   * A new K2 left under its new name
   * becomes the kept one. [make] seals it under a Keystore key made right
   * after the old one was dropped, so whatever the kept file holds can
   * never be opened again, and the new one may be what the store has: the
   * store's `split`/`set_device_key` answered an error after it took the
   * key (libtacky's staged swap, finished at the next start), or the
   * process died before the rename. Nothing is lost by keeping it; a key
   * the store refused before writing anything was deleted by [make].
   */
  private fun settle(context: Context) {
    val next = pending(context)
    if (!next.isFile) return
    if (next.renameTo(file(context))) {
      Durable.syncDir(context.noBackupFilesDir)
      Log.i(TAG, "the presence key left by an unfinished change is the kept one now")
      hardwareKnown = null
    } else {
      Log.w(TAG, "could not put the pending presence key in place")
    }
  }

  /**
   * Whether this phone keeps a sealed presence key (or one [settle] will
   * put in place; only [unseal] moves it, on the requests' own thread).
   */
  fun saved(context: Context): Boolean = file(context).isFile || pending(context).isFile

  /**
   * Whether K2 here is released by the phone's hardware only to the person
   * (`deviceUnlockHardware`, the page's honest note when false). False is
   * also the promise that no prompt is ever shown for K2 on this phone:
   * [authorised] asks the person only when the sealing key needs them, and
   * this is the sealing key's own word. The page says the messages need
   * the fingerprint again after the app was closed only when this is true;
   * where it is false DeviceLock closes them whenever the app leaves the
   * foreground.
   *
   * Cheap enough to ask often: the Keystore lookup behind it (a binder
   * round trip and a KeyInfo) is done once and the answer kept for the
   * process as soon as a sealed key exists, because a made key's binding
   * never changes for its life; [forget] and every new key ([make]) drop
   * the kept answer, and so does an [unseal] that finds the key gone.
   * Without a sealed key the answer is whether a bound key could be made
   * now (a secure lock screen), which the person may change at any time, so
   * it is asked afresh (the file check first is a stat).
   */
  fun hardware(context: Context): Boolean {
    hardwareKnown?.let { return it }
    return try {
      sealer.authBound(context, keptAlias(context)).also { if (saved(context)) hardwareKnown = it }
    } catch (e: Exception) {
      Log.w(TAG, "could not tell whether the presence key is hardware-bound: $e")
      false
    }
  }

  /**
   * K2, released through one prompt: [done] gets the 32 bytes and "", or
   * null and why not ([NO_KEY], [CANCELLED], or an [UnlockFailure] word). The bytes are zeroed once [done] returns, so [done]
   * uses them there and keeps no reference.
   */
  fun open(context: Context, prompt: Prompt, title: String, subtitle: String, done: (ByteArray?, String) -> Unit) {
    when (val opened = unseal(context, prompt, title, subtitle)) {
      is Unsealed.Key -> try {
        done(opened.bytes, "")
      } finally {
        opened.bytes.fill(0)
      }
      is Unsealed.Gone -> done(null, opened.why)
      is Unsealed.Failed -> done(null, opened.why)
    }
  }

  /** K2 for [use] (open's shape for a caller that answers with an error text): [use]'s answer, or why there was no key. */
  fun withKey(context: Context, prompt: Prompt, title: String, subtitle: String, use: (ByteArray) -> String): String =
    when (val opened = unseal(context, prompt, title, subtitle)) {
      is Unsealed.Key -> try {
        use(opened.bytes).also { if (it.isEmpty()) rebind(context, prompt, title, subtitle, opened) }
      } finally {
        opened.bytes.fill(0)
      }
      // The page's word for a key lost for good (UnlockFailure); the detail is logged.
      is Unsealed.Gone -> UnlockFailure.GONE.also { Log.w(TAG, "the presence key is gone: ${opened.why}") }
      is Unsealed.Failed -> opened.why
    }

  /**
   * K2 for a request that gives it to the store (`set_device_key
   * {mainKey}`, `split {mainKey}`), made if this phone keeps none that
   * opens: the kept one, released through the prompt, when there is one;
   * else a new random key, sealed through the prompt beside the old file
   * and put in place only once [use] answered "", so the file never holds
   * a key the store did not take. One prompt either way. [use]'s answer,
   * or why there was no key; a prompt the person backed out of is
   * [CANCELLED] and makes nothing new.
   *
   * A new key is made only when the kept one is truly gone ([Unsealed.Gone]:
   * no sealed file, a file of another version or length, a Keystore entry
   * missing or permanently invalidated). Every other failure -- the person
   * backed out, the prompt said `error:`, the Keystore refused for a passing
   * reason (the device locked, a busy or briefly failing Keystore) -- is
   * answered as it is and the kept key, its file and its Keystore entry are
   * left alone. The opposite rule (anything but a cancel or `error:`
   * makes a new key) is wrong: [make] drops the old
   * Keystore entry before the person has answered, so a passing exception
   * on `on`, followed by a cancel or a store that refused the new key,
   * would leave the store's main `device` slot holding a K2 that nothing on this
   * phone could open any more. A tag that does not match (a file sealed
   * under another key) is a failure too, on purpose: `off` then `on` is the
   * way out of it, and nothing kept is destroyed by a guess.
   */
  fun turnOnWith(context: Context, prompt: Prompt, title: String, subtitle: String, use: (ByteArray) -> String): String {
    when (val kept = unseal(context, prompt, title, subtitle)) {
      is Unsealed.Key -> try {
        return use(kept.bytes).also { if (it.isEmpty()) rebind(context, prompt, title, subtitle, kept) }
      } finally {
        kept.bytes.fill(0)
      }
      // The person said no, the prompt failed, or the Keystore will not
      // now: nothing new behind their back, the kept key stays.
      is Unsealed.Failed -> return kept.why
      is Unsealed.Gone -> if (saved(context)) Log.w(TAG, "the kept presence key is gone (${kept.why}); making a new one")
    }
    return make(context, prompt, title, subtitle, use)
  }

  /**
   * The biometric wrap of a K2 the store already has (docs/android-pin.md:
   * the PIN made or opened it): sealed through one prompt under a new
   * Keystore key that only a strong fingerprint or face releases, never a
   * plain one. Any wrap kept before goes first: the PIN wrap is the other
   * way in, so nothing is lost if this stops half way. "" when done, else
   * why not ([CANCELLED], an UnlockFailure word).
   */
  fun adopt(context: Context, prompt: Prompt, title: String, subtitle: String, k2: ByteArray): String {
    if (k2.size != KEY_BYTES) return "the key is not $KEY_BYTES bytes"
    val f = file(context)
    try {
      if (!sealer.canBind(context)) return UnlockFailure.NO_CREDENTIAL
      forget(context)
      val enc = sealer.encrypter(context, ALIAS)
      if (!sealer.authBound(context, ALIAS)) {
        forgetEntries()
        return UnlockFailure.NO_CREDENTIAL
      }
      val (c, err) = authorised(context, enc, prompt, title, subtitle, ALIAS)
      if (c == null) {
        forgetEntries()
        return err
      }
      c.updateAAD(AAD)
      val iv = c.iv
      if (iv == null || iv.size != IV_BYTES) {
        forgetEntries()
        return "the presence key's seal has no iv"
      }
      Durable.write(f, byteArrayOf(VERSION) + iv + c.doFinal(k2))
      Durable.syncDir(f.parentFile)
      hardwareKnown = null
      return ""
    } catch (e: Exception) {
      Log.w(TAG, "the biometric wrap could not be made: $e")
      f.delete()
      forgetEntries()
      hardwareKnown = null
      return UnlockFailure.fromKeystore(e)
    }
  }

  /** The sealed key and its Keystore entry gone. */
  fun forget(context: Context) {
    file(context).delete()
    pending(context).delete()
    forgetEntries()
    hardwareKnown = null
  }

  /** Both Keystore entries dropped, each as far as it will go. */
  private fun forgetEntries() {
    for (alias in listOf(ALIAS, ALIAS_B)) {
      try {
        sealer.forget(alias)
      } catch (e: Exception) {
        Log.w(TAG, "the Keystore entry $alias stays: $e")
      }
    }
  }

  /** The entry the kept file (the pending one first, as [unseal] reads) is sealed under; [ALIAS] when there is none. */
  private fun keptAlias(context: Context): String {
    for (f in listOf(pending(context), file(context))) {
      val v = try {
        if (f.isFile) f.inputStream().use { it.read() } else -1
      } catch (_: Exception) {
        -1
      }
      if (v == VERSION_B.toInt()) return ALIAS_B
      if (v == VERSION.toInt()) return ALIAS
    }
    return ALIAS
  }

  /**
   * A K2 sealed under a plain key ([Sealer.authBound] false: made before
   * the phone had a secure lock screen) on a phone that has one now: the
   * same K2 sealed under a new key bound to the person in the other
   * entry, through one prompt, the file swapped and the old entry dropped
   * once the new one is in place. The store keeps its key; nothing changes
   * for it. A prompt the person backs out of, or a Keystore that will not,
   * leaves everything as it was, and the next release asks again.
   */
  private fun rebind(context: Context, prompt: Prompt, title: String, subtitle: String, kept: Unsealed.Key) {
    try {
      if (sealer.authBound(context, kept.alias) || !sealer.canBind(context)) return
    } catch (e: Exception) {
      Log.w(TAG, "could not tell whether the presence key is bound: $e")
      return
    }
    val other = if (kept.alias == ALIAS_B) ALIAS else ALIAS_B
    val version = if (other == ALIAS_B) VERSION_B else VERSION
    val next = pending(context)
    try {
      try {
        sealer.forget(other)
      } catch (_: Exception) {
      }
      val enc = sealer.encrypter(context, other)
      if (!sealer.authBound(context, other)) {
        sealer.forget(other)
        return
      }
      val (c, err) = authorised(context, enc, prompt, title, subtitle, other)
      if (c == null) {
        Log.i(TAG, "the presence key stays sealed plain for now ($err)")
        sealer.forget(other)
        return
      }
      c.updateAAD(AAD)
      val iv = c.iv
      if (iv == null || iv.size != IV_BYTES) {
        sealer.forget(other)
        return
      }
      Durable.write(next, byteArrayOf(version) + iv + c.doFinal(kept.bytes))
      // Read before the kept file from here on ([unseal]); in place now, or at the next look ([settle]).
      if (next.renameTo(file(context))) Durable.syncDir(context.noBackupFilesDir)
      try {
        sealer.forget(kept.alias)
      } catch (e: Exception) {
        Log.w(TAG, "the plain Keystore entry stays: $e")
      }
      hardwareKnown = null
      Log.i(TAG, "the presence key is bound to the person now")
    } catch (e: Exception) {
      Log.w(TAG, "the presence key could not be bound to the person: $e")
      if (!next.isFile) runCatching { sealer.forget(other) }
    }
  }

  /**
   * A new K2: the old sealing key dropped (it opens nothing kept, or there
   * is none, and a new one is made with what the phone can do now: bound to
   * the person once a lock screen exists), sealed through the prompt into
   * `presence-key.sealed.new`, given to [use], renamed into place on "".
   * Only ever reached when the kept key is gone ([turnOnWith]): the old
   * Keystore entry is dropped right before the new key is generated, and
   * that is safe only because nothing it sealed can be opened any more.
   */
  private fun make(context: Context, prompt: Prompt, title: String, subtitle: String, use: (ByteArray) -> String): String {
    val key = ByteArray(KEY_BYTES).also { SecureRandom().nextBytes(it) }
    val f = file(context)
    val next = pending(context)
    var given = false
    try {
      forgetEntries()
      hardwareKnown = null
      val cipher = authorised(context, sealer.encrypter(context, ALIAS), prompt, title, subtitle, ALIAS)
      if (cipher.first == null) return cipher.second
      val c = cipher.first!!
      c.updateAAD(AAD)
      val iv = c.iv
      if (iv == null || iv.size != IV_BYTES) return "the presence key's seal has no iv"
      Durable.write(next, byteArrayOf(VERSION) + iv + c.doFinal(key))
      given = true
      val err = use(key)
      if (err.isNotEmpty()) {
        keepOrDrop(next, err)
        return err
      }
      // The store has it: a failed rename leaves it under the new name,
      // which [settle] puts in place at the next look.
      if (next.renameTo(f)) Durable.syncDir(f.parentFile) else Log.w(TAG, "the presence key stays under its new name")
      hardwareKnown = null
      return ""
    } catch (e: Exception) {
      val err = e.message ?: e.toString()
      if (given) keepOrDrop(next, err) else next.delete()
      return err
    } finally {
      key.fill(0)
    }
  }

  /**
   * After [use] answered an error: the new key's file goes when the store
   * refused it before writing anything (DeviceUnlock.refusedBeforeWriting),
   * else it stays and [settle] makes it the kept one, since the store may
   * have it and the old one opens nothing any more.
   */
  private fun keepOrDrop(next: File, err: String) {
    if (DeviceUnlock.refusedBeforeWriting(err) || err == CANCELLED) {
      next.delete()
    } else {
      Log.w(TAG, "the store may already have the new presence key ($err); it is kept")
    }
  }

  /**
   * The kept K2, or why not, sorted into gone for good and failed this
   * time ([Unsealed]). The caller zeroes the bytes.
   */
  private fun unseal(context: Context, prompt: Prompt, title: String, subtitle: String): Unsealed {
    settle(context)
    // A new key [settle] could not put in place is the one sealed under
    // the current Keystore key: read
    // from its new name, or [turnOnWith] would take it as gone and [make]
    // would drop the Keystore key that seals it. The kept file only when
    // that one is no key at all (its file of another version or length).
    val next = pending(context)
    val f = file(context)
    if (next.isFile) {
      val got = unsealFile(context, next, prompt, title, subtitle)
      if (got !is Unsealed.Gone || !f.isFile) return got
    }
    if (!f.isFile) return Unsealed.Gone(NO_KEY)
    return unsealFile(context, f, prompt, title, subtitle)
  }

  private fun unsealFile(context: Context, f: File, prompt: Prompt, title: String, subtitle: String): Unsealed {
    return try {
      val blob = f.readBytes()
      val alias = when (blob.firstOrNull()) {
        VERSION -> ALIAS
        VERSION_B -> ALIAS_B
        else -> return gone("the presence key's file is of another version")
      }
      if (blob.size < 1 + IV_BYTES + 16) return gone("the presence key's file is too short")
      val iv = blob.copyOfRange(1, 1 + IV_BYTES)
      val (c, err) = authorised(context, sealer.decrypter(iv, alias), prompt, title, subtitle, alias)
      if (c == null) return Unsealed.Failed(err)
      c.updateAAD(AAD)
      val key = c.doFinal(blob, 1 + IV_BYTES, blob.size - 1 - IV_BYTES)
      if (key.size != KEY_BYTES) {
        key.fill(0)
        return gone("the presence key is not $KEY_BYTES bytes")
      }
      Unsealed.Key(key, alias)
    } catch (e: KeyGone) {
      Log.w(TAG, "the presence key's Keystore entry is gone: ${e.message}")
      gone(e.message ?: "the presence key's Keystore entry is gone")
    } catch (e: Exception) {
      // In the page's words (UnlockFailure): a Keystore that does not answer
      // is not a damaged store; only a tag that does not match is.
      Log.w(TAG, "the presence key would not open: $e")
      Unsealed.Failed(UnlockFailure.fromKeystore(e))
    }
  }

  private fun gone(why: String): Unsealed {
    hardwareKnown = null
    return Unsealed.Gone(why)
  }

  /**
   * The cipher, authorised: through the prompt when the sealing key needs
   * the person, as it is when there is no lock to ask about.
   */
  private fun authorised(context: Context, cipher: Cipher, prompt: Prompt, title: String, subtitle: String, alias: String): Pair<Cipher?, String> {
    if (!sealer.authBound(context, alias)) return cipher to ""
    val answer = prompt.ask(cipher, title, subtitle)
    return answer.cipher to (if (answer.cipher == null) answer.error.ifEmpty { CANCELLED } else "")
  }

  /**
   * The framework's BiometricPrompt (minSdk 30 has BIOMETRIC_STRONG |
   * DEVICE_CREDENTIAL together; no androidx.biometric), shown on the main
   * thread with the cipher as its CryptoObject, while the caller's thread
   * (MainActivity's deviceWork) waits for the answer. A person who backs
   * out answers [CANCELLED]; anything else the prompt reports is an
   * [UnlockFailure] word (UnlockFailure.fromPrompt); a finger that does not
   * match is not an answer, the prompt stays and says so itself.
   *
   * [credentialOnly]: the phone's PIN, pattern or password alone
   * (DEVICE_CREDENTIAL), the way in when the fingerprint service is stuck
   * or locked out; K2's Keystore key takes either (AUTH_BIOMETRIC_STRONG or
   * AUTH_DEVICE_CREDENTIAL), and Android 11 takes a CryptoObject with it.
   *
   * A prompt that never shows (the phone's biometric service stuck until a
   * reboot, forge #303) is not waited for: once our own window has had the
   * focus for [appearMs] with no answer and no finger reported, nothing is
   * over it, and the prompt is taken down and answers
   * [UnlockFailure.NO_PROMPT]. While it is up (or the person is elsewhere)
   * our window has no focus, and the person has [answerMs].
   */
  class SystemPrompt(
    private val activity: Activity,
    private val credentialOnly: Boolean = false,
    private val launch: Launcher = Launcher.SYSTEM,
    /** Not empty: a strong fingerprint or face only, this the button that leaves for the app's PIN. */
    private val negative: String = "",
  ) : Prompt {
    /** Puts the prompt up; the system's BiometricPrompt on a phone, a stand-in in src/test. */
    fun interface Launcher {
      fun launch(activity: Activity, title: String, subtitle: String, authenticators: Int, cipher: Cipher, cancel: CancellationSignal, callback: BiometricPrompt.AuthenticationCallback)

      companion object {
        /** The negative button's words for a biometrics-only prompt, from the page. */
        @Volatile var negativeText = ""

        val SYSTEM = Launcher { activity, title, subtitle, authenticators, cipher, cancel, callback ->
          BiometricPrompt.Builder(activity)
            .setTitle(title.ifEmpty { "another.im" })
            .apply { if (subtitle.isNotEmpty()) setSubtitle(subtitle) }
            .setAllowedAuthenticators(authenticators)
            .apply {
              // Without the screen lock the prompt needs a way out: the app's PIN.
              if (authenticators and DEVICE_CREDENTIAL == 0) {
                setNegativeButton(negativeText.ifEmpty { "PIN" }, activity.mainExecutor) { _, _ ->
                  callback.onAuthenticationError(BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED, "")
                }
              }
            }
            .build()
            .authenticate(BiometricPrompt.CryptoObject(cipher), cancel, activity.mainExecutor, callback)
        }
      }
    }

    /** The system took the prompt: the time to show counts from here (a cold start's main thread may get to it late). */
    @Volatile private var launched = false

    /** The prompt reported a finger: it is up, whatever the focus says. */
    @Volatile private var touched = false

    /** Our window lost the focus once the prompt was asked for: something was over it, the prompt or what the person went to. */
    @Volatile private var covered = false

    /** Why the prompt is to be taken down, once it is; "" when it was answered. */
    private fun outcome(answered: CountDownLatch): String {
      val since = System.nanoTime()
      var bare = since
      while (!answered.await(LOOK_MS, TimeUnit.MILLISECONDS)) {
        val now = System.nanoTime()
        if (now - since >= answerMs * 1_000_000) return CANCELLED
        if (launched && !activity.hasWindowFocus()) covered = true
        if (!launched || touched || !activity.hasWindowFocus()) bare = now
        else if (now - bare >= appearMs * 1_000_000) return UnlockFailure.NO_PROMPT
      }
      return ""
    }

    /** Which authenticators this prompt allows. */
    val authenticators: Int
      get() = when {
        negative.isNotEmpty() -> BIOMETRIC_STRONG
        credentialOnly -> DEVICE_CREDENTIAL
        else -> BIOMETRIC_STRONG or DEVICE_CREDENTIAL
      }

    override fun ask(cipher: Cipher, title: String, subtitle: String): Answer {
      if (Looper.myLooper() == Looper.getMainLooper()) return Answer(null, "error:the prompt was asked for on the main thread")
      val answer = AtomicReference<Answer?>(null)
      val latch = CountDownLatch(1)
      val cancel = CancellationSignal()
      fun answered(a: Answer) {
        if (answer.compareAndSet(null, a)) latch.countDown()
      }
      activity.runOnUiThread {
        try {
          if (negative.isNotEmpty()) Launcher.negativeText = negative
          launch.launch(
            activity, title, subtitle, authenticators, cipher, cancel,
            object : BiometricPrompt.AuthenticationCallback() {
              override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                answered(Answer(result.cryptoObject?.cipher ?: cipher, ""))
              }

              override fun onAuthenticationError(code: Int, message: CharSequence) {
                // The system's own cancel of a prompt that was never over our window is the
                // service failing, not a prompt taken from the person (Home, the screen off).
                val unseen = code == BiometricPrompt.BIOMETRIC_ERROR_CANCELED && !covered && !touched && activity.hasWindowFocus()
                val word = if (unseen) UnlockFailure.STUCK else UnlockFailure.fromPrompt(code)
                if (word != CANCELLED) Log.w(TAG, "the prompt failed: $code $message")
                answered(Answer(null, word))
              }

              // A finger that did not match, or the sensor's hint: the prompt is up.
              override fun onAuthenticationFailed() {
                touched = true
              }

              override fun onAuthenticationHelp(helpCode: Int, helpString: CharSequence) {
                touched = true
              }
            },
          )
          launched = true
        } catch (e: RuntimeException) {
          Log.w(TAG, "the prompt could not be put up: $e")
          answered(Answer(null, UnlockFailure.STUCK))
        }
      }
      // The PIN typed under the prompt takes it down ([dismiss]).
      val mine = { answered(Answer(null, CANCELLED)) }
      out = mine
      // ... and one typed before this prompt was even asked for ([dismissNext]).
      if (skipNext) {
        skipNext = false
        mine()
      }
      val why = try {
        outcome(latch)
      } finally {
        if (out === mine) out = null
      }
      if (answer.get()?.error == CANCELLED) activity.runOnUiThread { cancel.cancel() }
      if (why.isNotEmpty()) {
        Log.w(TAG, "the prompt is taken down: $why")
        activity.runOnUiThread { cancel.cancel() }
        answered(Answer(null, why))
      }
      return answer.get() ?: Answer(null, CANCELLED)
    }

    companion object {
      /** The prompt that is out, as the way to answer it [CANCELLED]; null when none is. */
      @Volatile private var out: (() -> Unit)? = null

      /**
       * The prompt that is out, if one is, answers [CANCELLED] and is taken
       * down: the person typed the app's PIN under it (or it hangs, forge
       * #303), and the PIN must not wait for it.
       */
      fun dismiss() {
        out?.invoke()
      }

      /**
       * [dismiss], and where no prompt is out yet, the next one asked for
       * answers [CANCELLED] at once: the PIN was typed in the moment
       * before a queued fingerprint prompt showed. The caller says so only
       * while such a prompt is queued, and takes the word back
       * ([keepNext]) once it has answered.
       */
      fun dismissNext() {
        skipNext = true
        out?.invoke()
      }

      /** The queued prompt has answered: a later one is its own. */
      fun keepNext() {
        skipNext = false
      }

      @Volatile private var skipNext = false

      /** How long our window may keep the focus under a prompt before it is taken as never shown. */
      @Volatile var appearMs = 5_000L

      /** How long a shown prompt waits for the person. */
      @Volatile var answerMs = 5 * 60_000L

      /** How often the focus is looked at while a prompt is out. */
      private const val LOOK_MS = 50L
    }
  }

  /**
   * The Keystore's AES-256-GCM key bound to the person (see the header):
   * StrongBox where the phone has one, the TEE otherwise; where no secure
   * lock screen exists, an unbound key and [authBound] false.
   */
  object KeystoreSealer : Sealer {
    private const val STORE = "AndroidKeyStore"
    private const val TRANSFORM = "AES/GCM/NoPadding"

    private fun keyStore() = KeyStore.getInstance(STORE).apply { load(null) }

    private fun existing(alias: String): SecretKey? = keyStore().getKey(alias, null) as? SecretKey

    override fun authBound(context: Context, alias: String): Boolean {
      val key = existing(alias)
      if (key != null) {
        val info = SecretKeyFactory.getInstance(key.algorithm, STORE).getKeySpec(key, KeyInfo::class.java) as KeyInfo
        return info.isUserAuthenticationRequired
      }
      return canBind(context)
    }

    override fun canBind(context: Context): Boolean = context.getSystemService(KeyguardManager::class.java)?.isDeviceSecure == true

    private fun secretKey(context: Context, alias: String): SecretKey {
      existing(alias)?.let { return it }
      val strict = PinUnlock.saved(context)
      return made(canBind(context)) { strongBox, bound -> generate(alias, strongBox, bound, strict) }
    }

    /**
     * [strict] (a PIN is set, docs/android-pin.md): a strong fingerprint or
     * face only, and a new enrolment invalidates the key; the PIN is the
     * other way in and makes it again.
     */
    private fun generate(alias: String, inStrongBox: Boolean, bound: Boolean, strict: Boolean = false): SecretKey {
      val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .setIsStrongBoxBacked(inStrongBox)
        .apply {
          if (bound) {
            setUserAuthenticationRequired(true)
            if (strict) {
              setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
              setInvalidatedByBiometricEnrollment(true)
            } else {
              setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL)
              setUnlockedDeviceRequired(true)
              // Not invalidated by a new fingerprint: see the header.
              setInvalidatedByBiometricEnrollment(false)
            }
          } else {
            setUserAuthenticationRequired(false)
          }
        }
        .build()
      val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE)
      gen.init(spec)
      return gen.generateKey()
    }

    override fun encrypter(context: Context, alias: String): Cipher {
      val c = Cipher.getInstance(TRANSFORM)
      c.init(Cipher.ENCRYPT_MODE, secretKey(context, alias))
      return c
    }

    /**
     * [KeyGone] for the two ways the key is lost for good: no entry, or one
     * the Keystore invalidated for ever (the screen lock was removed).
     * Anything else -- a locked device (`setUnlockedDeviceRequired`), a
     * Keystore that fails for a moment -- is thrown as it is, a passing
     * failure that must not cost the person their key.
     */
    override fun decrypter(iv: ByteArray, alias: String): Cipher {
      val key = existing(alias) ?: throw KeyGone("no Keystore key for the presence key")
      val c = Cipher.getInstance(TRANSFORM)
      try {
        c.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
      } catch (e: KeyPermanentlyInvalidatedException) {
        // The screen lock was removed: the key is gone for good.
        throw KeyGone("the presence key's Keystore entry was invalidated")
      }
      return c
    }

    override fun forget(alias: String) {
      keyStore().deleteEntry(alias)
    }
  }

  /**
   * A sealing key made by `generate(inStrongBox, bound)`: with a secure
   * lock screen ([secure]) bound to the person, in StrongBox and, on any
   * failure there (none on the phone, or one busy or picky), in the TEE; if
   * the TEE will not either, the error, never a plain key on a phone that
   * has a lock to bind it to. Plain only without a secure lock screen.
   */
  fun <K> made(secure: Boolean, generate: (inStrongBox: Boolean, bound: Boolean) -> K): K {
    if (!secure) {
      Log.w(TAG, "no secure lock screen: the presence key is sealed under a plain key")
      return generate(false, false)
    }
    return try {
      generate(true, true)
    } catch (e: Exception) {
      // A phone without StrongBox says so by refusing the first; a busy one too.
      Log.i(TAG, "no StrongBox for the presence key ($e), the TEE keeps it")
      generate(false, true)
    }
  }
}
