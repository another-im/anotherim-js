package im.another.messenger

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.security.keystore.UserNotAuthenticatedException
import java.io.InputStream
import java.io.OutputStream
import java.security.AlgorithmParameters
import java.security.Key
import java.security.KeyStoreSpi
import java.security.Provider
import java.security.SecureRandom
import java.security.Security
import java.security.cert.Certificate
import java.security.spec.AlgorithmParameterSpec
import java.security.spec.KeySpec
import java.util.Collections
import java.util.Date
import java.util.Enumeration
import javax.crypto.Cipher
import javax.crypto.CipherSpi
import javax.crypto.KeyGeneratorSpi
import javax.crypto.SecretKey
import javax.crypto.SecretKeyFactorySpi
import javax.crypto.spec.SecretKeySpec

/*
 * The "AndroidKeyStore" provider, faked for the Robolectric tests, which
 * have none: AES keys made from a KeyGenParameterSpec and kept by alias,
 * their KeyInfo (bound to the person, StrongBox or TEE), and AES-GCM over
 * them, with the Keystore's own failures on demand -- no StrongBox, a key
 * invalidated, a Keystore that will not answer. [install] it before a test
 * (it is registered afresh in each sandbox) and [uninstall] after. Not a
 * test itself.
 */
object FakeAndroidKeyStore {
  const val NAME = "AndroidKeyStore"

  /** A key the store made: its bytes and how it was asked for. */
  class Entry(val alias: String, val bytes: ByteArray, val strongBox: Boolean, val bound: Boolean, val unlockedOnly: Boolean = false) :
    SecretKey {
    @Volatile var invalidated = false
    override fun getAlgorithm() = "AES"
    // As a Keystore key: no bytes to be had, so only this provider's cipher takes it.
    override fun getFormat(): String? = null
    override fun getEncoded(): ByteArray? = null
  }

  val entries = HashMap<String, Entry>()

  /** The spec each alias's key was last made with, for the tests that check what the Keystore is asked to enforce. */
  val specs = HashMap<String, KeyGenParameterSpec>()

  /** Whether the phone has StrongBox: false makes a StrongBox key throw StrongBoxUnavailableException. */
  @Volatile var hasStrongBox = true

  /** Whether a key bound to the person can be made at all (no secure lock screen: false). */
  @Volatile var canBind = true

  /** Thrown by the next KeyStore load, once: a Keystore that does not answer. */
  @Volatile var failNextLoad: Exception? = null

  /** Thrown by every KeyStore load while set. */
  @Volatile var failLoads: Exception? = null

  /** Thrown by deleteEntry while set. */
  @Volatile var failDelete: Exception? = null

  /** Thrown by the next key generation, once. */
  @Volatile var failNextGenerate: Exception? = null

  /**
   * The phone is locked: a key made with setUnlockedDeviceRequired(true)
   * refuses every operation, as the Keystore does (UserNotAuthenticatedException).
   */
  @Volatile var deviceLocked = false

  fun install() {
    uninstall()
    entries.clear()
    specs.clear()
    hasStrongBox = true
    canBind = true
    failNextLoad = null
    failLoads = null
    failDelete = null
    failNextGenerate = null
    deviceLocked = false
    Security.insertProviderAt(TheProvider(), 1)
  }

  fun uninstall() {
    Security.removeProvider(NAME)
  }

  @Suppress("DEPRECATION")
  class TheProvider : Provider(NAME, 1.0, "the tests' AndroidKeyStore") {
    init {
      put("KeyStore.AndroidKeyStore", Store::class.java.name)
      put("KeyGenerator.AES", Generator::class.java.name)
      put("SecretKeyFactory.AES", Factory::class.java.name)
      put("Cipher.AES/GCM/NoPadding", Gcm::class.java.name)
      put("KeyGenerator.HmacSHA256", Generator::class.java.name)
      put("Mac.HmacSHA256", Hmac::class.java.name)
    }
  }

  class Store : KeyStoreSpi() {
    override fun engineGetKey(alias: String, password: CharArray?): Key? = entries[alias]
    // As the Keystore: an entry needs no password.
    override fun engineGetEntry(alias: String, protParam: java.security.KeyStore.ProtectionParameter?): java.security.KeyStore.Entry? =
      entries[alias]?.let { java.security.KeyStore.SecretKeyEntry(it) }
    override fun engineGetCertificateChain(alias: String?): Array<Certificate>? = null
    override fun engineGetCertificate(alias: String?): Certificate? = null
    override fun engineGetCreationDate(alias: String?): Date? = null
    override fun engineSetKeyEntry(alias: String?, key: Key?, password: CharArray?, chain: Array<out Certificate>?) = throw UnsupportedOperationException()
    override fun engineSetKeyEntry(alias: String?, key: ByteArray?, chain: Array<out Certificate>?) = throw UnsupportedOperationException()
    override fun engineSetCertificateEntry(alias: String?, cert: Certificate?) = throw UnsupportedOperationException()
    override fun engineDeleteEntry(alias: String) {
      failDelete?.let { throw it }
      entries.remove(alias)
    }
    override fun engineAliases(): Enumeration<String> = Collections.enumeration(entries.keys.toList())
    override fun engineContainsAlias(alias: String) = entries.containsKey(alias)
    override fun engineSize() = entries.size
    override fun engineIsKeyEntry(alias: String) = entries.containsKey(alias)
    override fun engineIsCertificateEntry(alias: String?) = false
    override fun engineGetCertificateAlias(cert: Certificate?): String? = null
    override fun engineStore(stream: OutputStream?, password: CharArray?) {}
    override fun engineLoad(stream: InputStream?, password: CharArray?) {
      failLoads?.let { throw it }
      failNextLoad?.let {
        failNextLoad = null
        throw it
      }
    }
  }

  class Generator : KeyGeneratorSpi() {
    private var spec: KeyGenParameterSpec? = null

    override fun engineInit(random: SecureRandom?) = throw UnsupportedOperationException("a spec is needed")
    override fun engineInit(params: AlgorithmParameterSpec?, random: SecureRandom?) {
      spec = params as KeyGenParameterSpec
    }
    override fun engineInit(keysize: Int, random: SecureRandom?) = throw UnsupportedOperationException("a spec is needed")

    override fun engineGenerateKey(): SecretKey {
      failNextGenerate?.let {
        failNextGenerate = null
        throw it
      }
      val s = spec ?: throw IllegalStateException("not initialised")
      if (s.isStrongBoxBacked && !hasStrongBox) throw StrongBoxUnavailableException("no StrongBox here")
      if (s.isUserAuthenticationRequired && !canBind) throw IllegalStateException("no secure lock screen")
      // No size asked for: the Keystore's AES default, 256 bits.
      val bytes = ByteArray((if (s.keySize > 0) s.keySize else 256) / 8).also { SecureRandom().nextBytes(it) }
      val e = Entry(s.keystoreAlias, bytes, s.isStrongBoxBacked, s.isUserAuthenticationRequired, s.isUnlockedDeviceRequired)
      entries[s.keystoreAlias] = e
      specs[s.keystoreAlias] = s
      return e
    }
  }

  class Factory : SecretKeyFactorySpi() {
    override fun engineGenerateSecret(keySpec: KeySpec?): SecretKey = throw UnsupportedOperationException()
    override fun engineTranslateKey(key: SecretKey?): SecretKey = throw UnsupportedOperationException()

    override fun engineGetKeySpec(key: SecretKey, keySpec: Class<*>): KeySpec {
      val e = key as Entry
      return keyInfo(e.alias, e.bound, if (e.strongBox) KeyProperties.SECURITY_LEVEL_STRONGBOX else KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT)
    }
  }

  /**
   * KeyInfo through its hidden constructor: the first boolean after the
   * String[]s is isUserAuthenticationRequired, the second-to-last int the
   * security level; everything else a default.
   */
  fun keyInfo(alias: String, bound: Boolean, level: Int): KeyInfo {
    val ctor = KeyInfo::class.java.declaredConstructors.maxBy { it.parameterCount }
    val types = ctor.parameterTypes
    val args = arrayOfNulls<Any>(types.size)
    for (i in types.indices) {
      args[i] = when (types[i]) {
        Boolean::class.javaPrimitiveType -> false
        Int::class.javaPrimitiveType -> 0
        String::class.java -> alias
        Array<String>::class.java -> arrayOf<String>()
        else -> null
      }
    }
    val lastArray = types.indexOfLast { it == Array<String>::class.java }
    args[lastArray + 1] = bound
    args[types.size - 2] = level
    ctor.isAccessible = true
    return ctor.newInstance(*args) as KeyInfo
  }

  /**
   * HMAC-SHA256 by the JDK's own, over an [Entry]'s bytes (the PIN's key,
   * PinUnlock.KeystoreHardware). Any other key is refused, so a Mac made
   * for a key of the JVM's goes to the JDK's provider as before.
   */
  class Hmac : javax.crypto.MacSpi() {
    private val inner = javax.crypto.Mac.getInstance("HmacSHA256", "SunJCE")
    override fun engineGetMacLength() = 32
    override fun engineInit(key: Key, params: AlgorithmParameterSpec?) {
      val e = key as? Entry ?: throw java.security.InvalidKeyException("not a Keystore key")
      if (e.invalidated) throw KeyPermanentlyInvalidatedException("invalidated")
      if (e.unlockedOnly && deviceLocked) throw UserNotAuthenticatedException("the device is locked")
      macs++
      inner.init(SecretKeySpec(e.bytes, "HmacSHA256"))
    }
    override fun engineUpdate(input: Byte) = inner.update(input)
    override fun engineUpdate(input: ByteArray, offset: Int, len: Int) = inner.update(input, offset, len)
    override fun engineDoFinal(): ByteArray {
      finals++
      return inner.doFinal()
    }
    override fun engineReset() = inner.reset()
  }

  /** How many times an HMAC key was taken into use ([macs]) and how many HMACs were made ([finals]). */
  @Volatile var macs = 0
  @Volatile var finals = 0

  /** AES-GCM by the JDK's own, over an [Entry]'s bytes; an invalidated entry refuses as the Keystore does. */
  class Gcm : CipherSpi() {
    private val inner: Cipher = Cipher.getInstance("AES/GCM/NoPadding", "SunJCE")

    private fun raw(key: Key): Key {
      val e = key as? Entry ?: return key
      if (e.invalidated) throw KeyPermanentlyInvalidatedException("invalidated")
      if (e.unlockedOnly && deviceLocked) throw UserNotAuthenticatedException("the device is locked")
      return SecretKeySpec(e.bytes, "AES")
    }

    override fun engineSetMode(mode: String?) {}
    override fun engineSetPadding(padding: String?) {}
    override fun engineGetBlockSize() = 16
    override fun engineGetOutputSize(inputLen: Int) = inner.getOutputSize(inputLen)
    override fun engineGetIV(): ByteArray? = inner.iv
    override fun engineGetParameters(): AlgorithmParameters? = inner.parameters
    override fun engineInit(opmode: Int, key: Key, random: SecureRandom?) = inner.init(opmode, raw(key), random)
    override fun engineInit(opmode: Int, key: Key, params: AlgorithmParameterSpec?, random: SecureRandom?) = inner.init(opmode, raw(key), params, random)
    override fun engineInit(opmode: Int, key: Key, params: AlgorithmParameters?, random: SecureRandom?) = inner.init(opmode, raw(key), params, random)
    override fun engineUpdate(input: ByteArray, inputOffset: Int, inputLen: Int): ByteArray? = inner.update(input, inputOffset, inputLen)
    override fun engineUpdate(input: ByteArray, inputOffset: Int, inputLen: Int, output: ByteArray, outputOffset: Int) =
      inner.update(input, inputOffset, inputLen, output, outputOffset)
    override fun engineUpdateAAD(src: ByteArray, offset: Int, len: Int) = inner.updateAAD(src, offset, len)
    override fun engineDoFinal(input: ByteArray?, inputOffset: Int, inputLen: Int): ByteArray =
      inner.doFinal(input ?: ByteArray(0), inputOffset, inputLen)
    override fun engineDoFinal(input: ByteArray?, inputOffset: Int, inputLen: Int, output: ByteArray, outputOffset: Int) =
      inner.doFinal(input ?: ByteArray(0), inputOffset, inputLen, output, outputOffset)
  }
}
