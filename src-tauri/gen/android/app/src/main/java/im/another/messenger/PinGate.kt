package im.another.messenger

import android.content.Context
import android.util.Log
import org.json.JSONObject
import java.io.File

/**
 * What the page's PIN actions do (docs/android-pin.md; the bridge's
 * `pin(action, a, b)` in MainActivity): which wrap of K2 is made, opened
 * or dropped, and in which order, by the store's own word (`storage
 * info`, `storage status`). The wraps themselves are PinUnlock's (the
 * PIN) and PresenceUnlock's (the fingerprint or face); the requests are
 * DeviceUnlock's. Plain JVM: PinGateTest runs every path with a store, a
 * Keystore and a prompt of its own.
 */
object PinGate {
  const val TAG = "anotherim-pingate"

  /** The fingerprint wrap was invalidated (a new enrolment, the screen lock removed) and is dropped; the PIN opens. */
  const val BIO_GONE = "pin:bio-gone"

  /**
   * Seals a K2 in hand under the fingerprint or face, through one prompt
   * (PresenceUnlock.adopt on a phone): "" when done, else why not.
   */
  fun interface Biometrics {
    fun adopt(k2: ByteArray): String
  }

  /**
   * `create`: `pin` becomes the way to the messages.
   *
   * - a plaintext store (a first start, or one started over): encrypted
   *   with a new K1, then split with a new K2 that the PIN wraps before
   *   the store takes it (DeviceUnlock.encrypt, PinUnlock.makeWith);
   * - an encrypted store not yet split: the split, the same way;
   * - a split store with the messages open and no PIN (an install from
   *   before): the kept K2, released once through [presence], gains the
   *   PIN wrap, and the wrap from before (which the screen lock also
   *   opens, or nobody at all where there is none) goes. Where the phone
   *   keeps no K2 that opens any more (the screen lock was removed under
   *   the open messages, a passphrase opened them), the store is given new
   *   device keys, the K2 of them wrapped by the PIN
   *   (`set_device_key {key, mainKey}`), so the messages open again.
   *
   * [biometrics], when the person said yes, seals the same K2 under the
   * fingerprint as well; its failure is logged and leaves the PIN set.
   * [opened] hears the K2 that just opened or made the messages' tier
   * (Relock's copy). "" when the PIN is set, else why not.
   */
  fun create(
    context: Context,
    request: DeviceUnlock.Request,
    pin: String,
    presence: DeviceUnlock.MainKey,
    biometrics: Biometrics?,
    opened: (ByteArray) -> Unit = {},
  ): String {
    if (!PinUnlock.valid(pin)) return PinUnlock.LENGTH
    val info = DeviceUnlock.answer(request.send("storage", "info", "{}"))
    if (info is DeviceUnlock.Failed) return info.error
    val status = (info as? JSONObject)?.optString("status").orEmpty()
    // A new K2, wrapped by the PIN before the store has it.
    val made = DeviceUnlock.MainKey { use ->
      PinUnlock.makeWith(context, pin) { k2 ->
        use(k2).also { err ->
          if (err.isEmpty()) {
            opened(k2)
            also(biometrics, k2)
          }
        }
      }
    }
    return when {
      status == "plaintext" || status == "pending-encrypt" -> DeviceUnlock.encrypt(context, request, made, strict = true)
      status != "unlocked" -> "storage is $status"
      // A split of this process stopped after the store may have taken
      // its key (libtacky finishes the swap at the next start): the wrap
      // kept for it is not forgotten for a second try. As K1's
      // DeviceUnlock.UNSETTLED.
      !DeviceUnlock.isSplit(info) && PinUnlock.unsettled -> DeviceUnlock.UNSETTLED
      !DeviceUnlock.isSplit(info) -> {
        // No K2 in the store yet: a wrap left here opens nothing.
        PinUnlock.forget(context)
        PresenceUnlock.forget(context)
        DeviceUnlock.split(request, made, null)
      }
      PinUnlock.saved(context) -> "a PIN is already set"
      else -> {
        // The wrap from before the PIN also takes the phone's screen lock
        // (or, with no screen lock, nobody at all): it goes once the PIN is
        // in place, and the fingerprint, if wanted, is sealed anew,
        // biometric-only, with the key still in hand.
        // A process that dies in between leaves the note, and the next
        // unlock drops the old wrap ([dropOldWrap]).
        var released = false
        val err = presence.with { k2 ->
          released = true
          markOldWrap(context)
          PinUnlock.set(context, pin, k2).also {
            if (it.isEmpty()) {
              PresenceUnlock.forget(context)
              oldWrap(context).delete()
              also(biometrics, k2)
            } else {
              oldWrap(context).delete()
            }
          }
        }
        // Gone before it was released: only then is the kept key lost.
        if (released || err != UnlockFailure.GONE) return err
        PresenceUnlock.forget(context)
        DeviceUnlock.turnOn(context, request, made)
      }
    }
  }

  /** There while a wrap from before the PIN is being replaced by it. */
  private fun oldWrap(context: Context) = File(context.noBackupFilesDir, OLD_WRAP)

  const val OLD_WRAP = "presence-before-pin"

  private fun markOldWrap(context: Context) {
    Durable.write(oldWrap(context), byteArrayOf(1))
    Durable.syncDir(context.noBackupFilesDir)
  }

  /**
   * The PIN was put in place and the process died before the wrap from
   * before it (the screen lock opens that one too) was gone: gone now. With
   * no PIN the note means nothing. On the actions' own queue only.
   */
  private fun dropOldWrap(context: Context) {
    val note = oldWrap(context)
    if (!note.isFile) return
    if (PinUnlock.saved(context)) PresenceUnlock.forget(context)
    note.delete()
  }

  private fun also(biometrics: Biometrics?, k2: ByteArray) {
    if (biometrics == null) return
    val err = try {
      biometrics.adopt(k2)
    } catch (e: Exception) {
      e.toString()
    }
    if (err.isNotEmpty()) Log.i(TAG, "the fingerprint is not turned on: $err")
  }

  /** `open`: the messages, by the PIN (DeviceUnlock.openMain with the PIN's K2). */
  fun open(context: Context, request: DeviceUnlock.Request, pin: String, held: Boolean, opened: (ByteArray) -> Unit = {}): String {
    dropOldWrap(context)
    return DeviceUnlock.openMain(context, request, pinKey(context, pin, opened), held)
  }

  /**
   * `check`: "is it you?" by the PIN, asked by the page before Settings'
   * private parts: the wrap opened for real, counted and made to wait as an
   * unlock is, and the key zeroed at once. Nothing is sent to the store and
   * no copy is kept.
   */
  fun check(context: Context, pin: String): String = PinUnlock.withKey(context, pin) { "" }

  /** `check-bio`: the same by the fingerprint or face; [presence] keeps no copy either. */
  fun checkBio(context: Context, presence: DeviceUnlock.MainKey): String {
    if (!PinUnlock.saved(context)) return PinUnlock.NONE
    return byFinger(context) { presence.with { "" } }
  }

  /**
   * `open-bio`: the messages, by the fingerprint or face. A right finger
   * ends the count of wrong PINs. A wrap that is gone for good is dropped
   * and said as [BIO_GONE]; the keypad is the way in.
   */
  fun openBio(context: Context, request: DeviceUnlock.Request, presence: DeviceUnlock.MainKey, held: Boolean): String {
    dropOldWrap(context)
    return byFinger(context) { DeviceUnlock.openMain(context, request, presence, held) }
  }

  /** What the fingerprint's answer means for the PIN's count and for the wrap itself. */
  private fun byFinger(context: Context, ask: () -> String): String {
    if (!PresenceUnlock.saved(context)) return BIO_GONE
    val err = ask()
    if (err.isEmpty()) PinUnlock.proved(context)
    if (err == UnlockFailure.GONE && PinUnlock.saved(context)) {
      PresenceUnlock.forget(context)
      return BIO_GONE
    }
    return err
  }

  /**
   * `change`: the new PIN wraps the K2 the old one opens (or, with
   * `old` empty, the one the fingerprint releases: the way for a
   * forgotten PIN). The old wrap stays until the new one is proven.
   */
  fun change(context: Context, old: String, new: String, presence: DeviceUnlock.MainKey): String {
    if (!PinUnlock.valid(new)) return PinUnlock.LENGTH
    val set: (ByteArray) -> String = { k2 -> PinUnlock.set(context, new, k2) }
    if (old.isNotEmpty()) return PinUnlock.withKey(context, old, set)
    if (!PresenceUnlock.saved(context)) return PinUnlock.WRONG
    return presence.with(set)
  }

  /** `bio-on`: the PIN opens K2, the fingerprint seals it too. */
  fun biometricsOn(context: Context, pin: String, biometrics: Biometrics): String =
    PinUnlock.withKey(context, pin) { k2 -> biometrics.adopt(k2) }

  /**
   * `bio-off`: the fingerprint wrap gone, by the PIN. Only a PIN that
   * opens proves there is another way in: one who has opened by the finger
   * for months and no longer knows the PIN, or whose phone lost the PIN's
   * Keystore key, would otherwise delete the only way that still works. A
   * wrong PIN counts as a try and the wrap stays.
   */
  fun biometricsOff(context: Context, pin: String): String =
    PinUnlock.withKey(context, pin) {
      PresenceUnlock.forget(context)
      ""
    }

  private fun pinKey(context: Context, pin: String, opened: (ByteArray) -> Unit) = DeviceUnlock.MainKey { use ->
    PinUnlock.withKey(context, pin) { k2 -> use(k2).also { if (it.isEmpty()) opened(k2) } }
  }

  /**
   * Whether an action that would make a new K2 where none opens (`on`,
   * `split`) may do so: never while a PIN is set, whose wrap would then
   * open a key the store no longer has.
   */
  fun mayMakeKey(context: Context, make: Boolean): Boolean = make && !PinUnlock.saved(context)

  /** `pinState()`: what the page draws from. */
  fun state(context: Context, canBiometrics: Boolean): String =
    JSONObject()
      .put("set", PinUnlock.saved(context))
      .put("biometrics", PresenceUnlock.saved(context))
      .put("canBiometrics", canBiometrics)
      .put("wait", PinUnlock.waitLeft(context))
      .put("fails", PinUnlock.fails(context))
      .put("min", PinUnlock.MIN)
      .put("max", PinUnlock.MAX)
      .toString()
}
