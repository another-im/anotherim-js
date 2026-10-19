package im.another.messenger

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.util.Log
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * "Unlock with this device" (docs/push.md, "Unlocked by this device"): the
 * store's `device` slot, libtacky's way to open an encrypted store with 32
 * bytes the host keeps (`storage set_device_key`, `clear_device_key`,
 * `unlock {key}`). The bytes
 * are random, made here, and kept sealed under an AES-GCM key of the
 * Android Keystore (StrongBox where the phone has one, else the TEE) that
 * asks for no user authentication: the app at start and the push job
 * (PushConnect.unlock) open the store without asking, whenever the app can
 * run at all, which is after the first unlock since boot. The user's ruling:
 * the OS-encrypted device is protection enough. The passphrase slot stays,
 * and is the way in when the Keystore key is gone.
 *
 * The sealed key lives in noBackupFilesDir, so auto-backup never carries it
 * (a restored copy could not be opened anyway). The requests go to the
 * backend from here, never through the page, so the raw key does not enter
 * the WebView, and it is zeroed after each use.
 *
 * Split vault (the split-vault design, 2026-10-20): this key is K1, and it
 * stays ungated, because a call answered over the lock screen and the push
 * job must still open the store with nobody there. But once the store is
 * split it opens only the CALL tier: accounts.db (the accounts and their
 * credentials, the installation settings), its keyring accounts.db.keys
 * unchanged. Every account's `<jid>.aps` -- the messages, the roster, the
 * OMEMO identity -- is the MAIN tier, under its own key wrapped in
 * `data.keys`, whose `device` slot is K2 (PresenceUnlock.kt), which the
 * Keystore releases only through the person's fingerprint, face or screen
 * lock. So `open` (K1 alone) lands a split store in status `call`, and only
 * `open-main` (K2 through the prompt) shows the messages; on an unsplit
 * store (an old install, before its split) `open` opens everything as it
 * always did. The user's ruling above ("protection enough") was for one
 * tier; the split takes it back for the messages: no path opens them
 * without the person where the phone has the hardware.
 *
 * The request shapes are pure functions here ([setDeviceKeyArgs],
 * [unlockArgs], [splitArgs]) and the choices made from the store's own
 * answers ([turnOn] by `storage info`'s `split`, [openMain] by `storage
 * status`) take K2 through [MainKey], so DeviceUnlockTest checks every
 * frame without a phone.
 *
 * Plain JVM apart from [KeystoreSealer], so src/test runs the rest
 * (DeviceUnlockTest) with a sealer of its own.
 */
object DeviceUnlock {
  const val TAG = "anotherim-deviceunlock"

  /** The Keystore entry the key is sealed under. */
  const val ALIAS = "anotherim-store-key"

  private const val FILE = "store-key.sealed"
  private const val VERSION: Byte = 1
  private const val KEY_BYTES = 32

  /** Seals and opens the key: the Keystore on a phone, a plain key in src/test. */
  interface Sealer {
    /** `iv | ciphertext+tag`. */
    fun seal(plain: ByteArray): ByteArray
    fun open(sealed: ByteArray): ByteArray
    /** Drop the sealing key itself. */
    fun forget()
  }

  /** `module method args` to the backend, `{"ok":…}` or `{"error":"…"}`: NativeCalls.request on a phone. */
  fun interface Request {
    fun send(module: String, method: String, args: String): String
  }

  /**
   * K2 for the time of one request: [with] releases it (through one
   * prompt, PresenceUnlock on a phone; a fixed key in src/test), hands it
   * to `use`, zeroes it after and answers `use`'s answer, or why there was
   * no key (PresenceUnlock.CANCELLED when the person backed out).
   */
  fun interface MainKey {
    fun with(use: (ByteArray) -> String): String
  }

  @Volatile
  var sealer: Sealer = KeystoreSealer

  private fun file(context: Context) = File(context.noBackupFilesDir, FILE)

  /** Whether this device keeps a sealed key; the store's `device` slot is the other half. */
  fun saved(context: Context): Boolean = file(context).isFile

  /** The key, unsealed, or null: none kept, or the Keystore will not open it. */
  fun key(context: Context): ByteArray? {
    val f = file(context)
    if (!f.isFile) return null
    return try {
      val blob = f.readBytes()
      if (blob.isEmpty() || blob[0] != VERSION) return null
      sealer.open(blob.copyOfRange(1, blob.size)).takeIf { it.size == KEY_BYTES }
    } catch (e: Exception) {
      Log.w(TAG, "the device key would not open: $e")
      null
    }
  }

  /** `storage unlock`'s arguments, `{"key": base64}`, or null when this device cannot open the store. */
  fun args(context: Context): JSONObject? {
    val key = key(context) ?: return null
    try {
      return JSONObject().put("key", Base64.getEncoder().encodeToString(key))
    } finally {
      key.fill(0)
    }
  }

  /**
   * Turn it on: a new random K1, sealed beside the old file, given to the
   * store as its `device` slot, and only then put in place, so the file
   * never holds a key the slot does not take. With [mainKey] (K2, a split
   * store) the same `set_device_key` also sets the main tier's `device`
   * slot (libtacky refuses a split store's `set_device_key` without it).
   * "" when done, else why not.
   */
  fun turnOn(context: Context, request: Request, mainKey: ByteArray? = null): String {
    val key = ByteArray(KEY_BYTES).also { SecureRandom().nextBytes(it) }
    val f = file(context)
    val next = File(f.path + ".new")
    try {
      next.writeBytes(byteArrayOf(VERSION) + sealer.seal(key))
      val err = refusal(request.send("storage", "set_device_key", setDeviceKeyArgs(key, mainKey).toString()))
      if (err.isNotEmpty()) {
        next.delete()
        return err
      }
      if (!next.renameTo(f)) {
        next.delete()
        return "could not keep the device key"
      }
      return ""
    } catch (e: Exception) {
      next.delete()
      return e.message ?: e.toString()
    } finally {
      key.fill(0)
    }
  }

  /**
   * The bridge's `on` (the split-vault design, 2026-10-20): `storage info`
   * first; on a split store K2 is released (or made) through [main]'s one
   * prompt and `set_device_key {key: K1, mainKey: K2}` sets both device
   * slots; on an unsplit one `{key: K1}` alone, no prompt, as before the
   * split. "" when done, else why not.
   */
  fun turnOn(context: Context, request: Request, main: MainKey): String {
    val info = answer(request.send("storage", "info", "{}"))
    if (info is Failed) return info.error
    return if (isSplit(info)) main.with { k2 -> turnOn(context, request, k2) } else turnOn(context, request, null as ByteArray?)
  }

  /**
   * Turn it off: the store's `device` slot removed (one already gone counts;
   * on a split store both tiers' slots), then both sealed keys (K1's and
   * PresenceUnlock's K2) and both Keystore entries. The passphrase slot is
   * untouched. "" when done, else why not.
   */
  fun turnOff(context: Context, request: Request): String {
    val err = refusal(request.send("storage", "clear_device_key", "{}"))
    if (err.isNotEmpty() && !err.contains("no device slot")) return err
    forget(context)
    // K2 with it: libtacky's clear_device_key cleared both tiers' device
    // slots, so the presence key opens nothing any more.
    PresenceUnlock.forget(context)
    return ""
  }

  /**
   * Open the locked store with the kept key (`unlock {key: K1}`): "" when
   * it opened -- on a split store that is status `call`, the call tier
   * only; on an unsplit one `unlocked`, as always -- else why not.
   */
  fun open(context: Context, request: Request): String {
    val key = key(context) ?: return NO_KEY
    try {
      return refusal(request.send("storage", "unlock", unlockArgs(key, null).toString()))
    } finally {
      key.fill(0)
    }
  }

  /**
   * The bridge's `open-main`: the messages, with the person. By `storage
   * status`: `locked` sends `unlock {key: K1, mainKey: K2}`, which opens
   * both tiers at once; `call` (the call tier open, from `open` or a call
   * answered over the lock screen) sends `unlock {mainKey: K2}`, which
   * promotes the store without dropping a call. K2 comes through [main]'s
   * one prompt, and the prompt is not shown when K1 is missing for a
   * locked store. Any other status is not a locked store and is answered
   * in libtacky's words without a prompt ("storage is not locked" for an
   * open one). "" when the main tier is open, else why not; a wrong K2
   * leaves a split store in `call` with libtacky's error text.
   */
  fun openMain(context: Context, request: Request, main: MainKey): String {
    val status = answer(request.send("storage", "status", "{}"))
    if (status is Failed) return status.error
    return when (status) {
      "locked" -> {
        val k1 = key(context) ?: return NO_KEY
        try {
          main.with { k2 -> refusal(request.send("storage", "unlock", unlockArgs(k1, k2).toString())) }
        } finally {
          k1.fill(0)
        }
      }
      "call" -> main.with { k2 -> refusal(request.send("storage", "unlock", unlockArgs(null, k2).toString())) }
      "unlocked" -> "storage is not locked"
      else -> "storage is $status"
    }
  }

  /**
   * The bridge's `split` and `deviceUnlockSplit`: K2 released (or made)
   * through [main]'s one prompt, then `storage split {passphrase?,
   * mainKey: K2}`, which re-encrypts every account's store under the new
   * main key (libtacky's staged migration; crash-safe). The passphrase,
   * when the page has it, also becomes the main tier's escrow slot. "" when
   * done, else why not.
   */
  fun split(request: Request, main: MainKey, passphrase: String?): String =
    main.with { k2 -> refusal(request.send("storage", "split", splitArgs(passphrase, k2).toString())) }

  // -- the request shapes (design §5) ------------------------------------------

  private fun b64(b: ByteArray) = Base64.getEncoder().encodeToString(b)

  /** `storage set_device_key`: `{key: K1}`, plus `mainKey: K2` on a split store. */
  fun setDeviceKeyArgs(k1: ByteArray, k2: ByteArray?): JSONObject =
    JSONObject().put("key", b64(k1)).apply { if (k2 != null) put("mainKey", b64(k2)) }

  /** `storage unlock`: `key` (K1, the call tier) and `mainKey` (K2, the main tier), each when given. */
  fun unlockArgs(k1: ByteArray?, k2: ByteArray?): JSONObject =
    JSONObject().apply {
      if (k1 != null) put("key", b64(k1))
      if (k2 != null) put("mainKey", b64(k2))
    }

  /** `storage split`: `{mainKey: K2}`, with `passphrase` when there is one (empty is none). */
  fun splitArgs(passphrase: String?, k2: ByteArray): JSONObject =
    JSONObject().apply {
      if (!passphrase.isNullOrEmpty()) put("passphrase", passphrase)
      put("mainKey", b64(k2))
    }

  /** What `open` and `open-main` answer when this phone keeps no K1. */
  const val NO_KEY = "this device keeps no key that opens the store"

  /** The sealed key and its Keystore entry gone. */
  fun forget(context: Context) {
    file(context).delete()
    try {
      sealer.forget()
    } catch (e: Exception) {
      Log.w(TAG, "the Keystore entry stays: $e")
    }
  }

  /** A reply that was an error, as [answer] gives it. */
  class Failed(val error: String)

  /** NativeCalls.request's reply: the `ok` value (JSONObject.NULL for null), or [Failed] with the error text. */
  fun answer(reply: String): Any = try {
    val o = JSONObject(reply)
    if (o.has("error")) Failed(o.optString("error").ifEmpty { "the backend refused" }) else o.opt("ok") ?: JSONObject.NULL
  } catch (e: Exception) {
    Failed("the backend's reply was not understood")
  }

  /** `storage info`'s `split`, as the wire may give a bool: true, 1 or "1"/"true". Missing (an older libtacky) is unsplit. */
  fun isSplit(info: Any?): Boolean =
    when (val v = (info as? JSONObject)?.opt("split")) {
      is Boolean -> v
      is Number -> v.toInt() != 0
      is String -> v == "1" || v == "true"
      else -> false
    }

  /** NativeCalls.request's reply: "" for `{"ok":…}`, the error text otherwise. */
  fun refusal(reply: String): String = try {
    val o = JSONObject(reply)
    if (o.has("error")) o.optString("error").ifEmpty { "the backend refused" } else ""
  } catch (e: Exception) {
    "the backend's reply was not understood"
  }

  /**
   * The Keystore's AES-256-GCM key: StrongBox where the phone has one, the
   * TEE otherwise; no user authentication and no unlocked-device
   * requirement, so a push job behind the lock screen may use it. The IV is
   * the Keystore's own (randomized encryption), 12 bytes.
   */
  object KeystoreSealer : Sealer {
    private const val STORE = "AndroidKeyStore"
    private const val TRANSFORM = "AES/GCM/NoPadding"
    private const val IV_BYTES = 12
    private val AAD = "another.im store device key v1".toByteArray()

    private fun keyStore() = KeyStore.getInstance(STORE).apply { load(null) }

    private fun secretKey(): SecretKey {
      (keyStore().getKey(ALIAS, null) as? SecretKey)?.let { return it }
      // A phone without StrongBox says so by refusing the first.
      return try {
        generate(true)
      } catch (e: StrongBoxUnavailableException) {
        Log.i(TAG, "no StrongBox for the key, the TEE keeps it")
        generate(false)
      }
    }

    private fun generate(inStrongBox: Boolean): SecretKey {
      val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .setUserAuthenticationRequired(false)
        .setIsStrongBoxBacked(inStrongBox)
        .build()
      val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE)
      gen.init(spec)
      return gen.generateKey()
    }

    override fun seal(plain: ByteArray): ByteArray {
      val c = Cipher.getInstance(TRANSFORM)
      c.init(Cipher.ENCRYPT_MODE, secretKey())
      c.updateAAD(AAD)
      return c.iv + c.doFinal(plain)
    }

    override fun open(sealed: ByteArray): ByteArray {
      val key = keyStore().getKey(ALIAS, null) as? SecretKey ?: error("no Keystore key")
      val c = Cipher.getInstance(TRANSFORM)
      c.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, sealed, 0, IV_BYTES))
      c.updateAAD(AAD)
      return c.doFinal(sealed, IV_BYTES, sealed.size - IV_BYTES)
    }

    override fun forget() {
      keyStore().deleteEntry(ALIAS)
    }
  }
}
