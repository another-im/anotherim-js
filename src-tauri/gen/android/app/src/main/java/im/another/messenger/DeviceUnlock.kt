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
   * Turn it on: a new random key, sealed beside the old file, given to the
   * store as its `device` slot, and only then put in place, so the file
   * never holds a key the slot does not take. "" when done, else why not.
   */
  fun turnOn(context: Context, request: Request): String {
    val key = ByteArray(KEY_BYTES).also { SecureRandom().nextBytes(it) }
    val f = file(context)
    val next = File(f.path + ".new")
    try {
      next.writeBytes(byteArrayOf(VERSION) + sealer.seal(key))
      val err = refusal(request.send("storage", "set_device_key", keyArgs(key)))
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
   * Turn it off: the store's `device` slot removed (one already gone counts),
   * then the sealed key and the Keystore entry. The passphrase slot is
   * untouched. "" when done, else why not.
   */
  fun turnOff(context: Context, request: Request): String {
    val err = refusal(request.send("storage", "clear_device_key", "{}"))
    if (err.isNotEmpty() && !err.contains("no device slot")) return err
    forget(context)
    return ""
  }

  /** Open the locked store with the kept key: "" when it opened, else why not. */
  fun open(context: Context, request: Request): String {
    val key = key(context) ?: return "this device keeps no key that opens the store"
    try {
      return refusal(request.send("storage", "unlock", keyArgs(key)))
    } finally {
      key.fill(0)
    }
  }

  /** The sealed key and its Keystore entry gone. */
  fun forget(context: Context) {
    file(context).delete()
    try {
      sealer.forget()
    } catch (e: Exception) {
      Log.w(TAG, "the Keystore entry stays: $e")
    }
  }

  private fun keyArgs(key: ByteArray) = JSONObject().put("key", Base64.getEncoder().encodeToString(key)).toString()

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
