import { onBeforeOpen, onPlaintextStart, onStoreOpen, type Store } from './store.js';
import { rawReason } from './reason.js';
import { Observable, errorText } from './observable.js';
import { desktopKey, inDesktopApp, keyringNoAnswer } from './desktop-key.js';
import { androidCallbacks, androidShell, type AndroidShell, type DeviceUnlockAction, type PinAction } from './android-shell.js';
import type { StorageInfoReply } from '../protocol/generated/api.js';
import { t } from '../i18n/index.js';
import { startMark } from '../startup-trace.js';
import type { RoomLeft } from './room-left.js';
import type { RoomMirror } from './room-mirror.js';
import type { PushTold } from './push-told.js';
import { accountFiles } from './account-files.js';
import { forgetLocal } from './local-keys.js';
import { wipe } from '../push/keystore.js';
import { forgetGifs } from './gif-shelf.js';
import { forgetShelfCache } from './synced-shelf.js';
import type { AppStore } from './apps.js';
import type { GifStore } from './gifs.js';
import { ATTACHMENTS_HELD, KEEP_DECRYPTED, STORE_PLAIN } from './preferences.js';
import { orAfter } from './or-after.js';
import { shellForgets } from './shell-gone.js';

/**
 * The Android shell's half of "unlock with this device" (DeviceUnlock.kt,
 * PresenceUnlock.kt).
 *
 * `deviceUnlockEncrypt` is encryption on by default: `StorageControl.encryptWithDevice` calls it -- at
 * start for a plaintext store (`autoEncrypt`), from Preferences' "Encrypt
 * now" and after the gate's Start over -- and the shell encrypts the store
 * with a new Keystore key as its only slot, splits it with the presence key
 * after one prompt, and answers `__anotherDeviceUnlock` ('' done, a
 * cancelled prompt included, or why not). A shell from before it keeps the
 * passphrase path and the "Unlock with this device" switch.
 */
/** How long the gate waits for the shell's silent reopen before it offers the fingerprint (`relockPending`). */
export const RELOCK_WAIT_MS = 15_000;

export type DeviceUnlockShell = Pick<
    AndroidShell,
    | 'deviceUnlockSaved'
    | 'deviceUnlock'
    | 'deviceUnlockSplit'
    | 'deviceUnlockPrompt'
    | 'deviceUnlockHardware'
    | 'deviceLocked'
    | 'deviceRelockPending'
    | 'deviceUnlockEncrypt'
    | 'deviceUnlockDecrypt'
    | 'deviceUnlockStrongBox'
    | 'pinState'
    | 'pin'
    | 'pinWords'
>;

/** The app's PIN as the shell has it (`AndroidShell.pinState`, docs/android-pin.md). */
export interface PinState {
    /** A PIN opens the messages. */
    set: boolean;
    /** So does the fingerprint or face. */
    biometrics: boolean;
    /** A strong fingerprint or face is enrolled on the phone. */
    canBiometrics: boolean;
    /** Milliseconds until the next PIN may be tried; 0 now. */
    wait: number;
    /** Wrong entries in a row. */
    fails: number;
    /** The PIN's length. */
    min: number;
    max: number;
}

const NO_PIN: PinState = { set: false, biometrics: false, canBiometrics: false, wait: 0, fails: 0, min: 6, max: 12 };

/**
 * sessionStorage: the PIN an install from before it has to make could not be
 * made (`requirePin`); not asked again before the app is next started, though
 * the page may be reloaded meanwhile (the phone locked and unlocked).
 */
export const PIN_PUT_OFF = 'aim-pin-put-off';

function pinPutOff(): boolean {
    try {
        return sessionStorage.getItem(PIN_PUT_OFF) === '1';
    } catch {
        return false;
    }
}

/** Where an account's walk over its stored encrypted files stands (`file <Sweep>`). */
export interface SweepProgress {
    done: number;
    total: number;
}

/**
 * Whether a prompt's answer was the person backing out rather than a
 * failure. Exactly the word: the
 * Kotlin bridge and the desktop shell's commands both answer `cancelled`
 * and nothing else for a cancel, and a failure whose words merely contain
 * it ("the operation was cancelled by the system because the key is gone")
 * must not be swallowed as one.
 */
export function cancelled(error: string): boolean {
    return error === 'cancelled';
}

/**
 * Why the presence key did not open the messages, as a word the gate words
 * (`mainFailureText`): `failed` (refused for a reason not told apart),
 * `damaged` (a real decrypt failure: the key does not open the store),
 * `gone` (no key kept here any more), `unavailable` (the platform could
 * not ask now: Windows Hello over a remote session or while its PIN is
 * reset, the TPM locked out after too many tries, Touch ID locked out), or
 * '' (it did, or the person cancelled). The phone's own, from the shell's
 * UnlockFailure words (forge #303: a stuck biometric service is not a
 * damaged store): `stuck`, `no-hardware`, `lockout`, `lockout-permanent`,
 * `no-biometrics`, `no-credential`, `interrupted`, `no-prompt`,
 * `keystore`, `not-confirmed`. Only `gone`, `damaged` and `failed` offer
 * to start over.
 */
export type MainFailure =
    | ''
    | 'failed'
    | 'damaged'
    | 'gone'
    | 'unavailable'
    | 'stuck'
    | 'no-hardware'
    | 'lockout'
    | 'lockout-permanent'
    | 'no-biometrics'
    | 'no-credential'
    | 'interrupted'
    | 'no-prompt'
    | 'keystore'
    | 'not-confirmed';

/** The Android shell's UnlockFailure words (UnlockFailure.kt), without their `unlock:`. */
const SHELL_FAILURES: readonly MainFailure[] = [
    'stuck',
    'no-hardware',
    'lockout',
    'lockout-permanent',
    'no-biometrics',
    'no-credential',
    'interrupted',
    'no-prompt',
    'keystore',
    'not-confirmed',
    'gone',
    'damaged',
];

/**
 * The shell's answer to `open`/`open-main` as a failure: its UnlockFailure
 * word, a key it no longer keeps (`gone`), libtacky's "incorrect key" (the
 * key does not open the store: `damaged`), else `failed`. '' for a cancel.
 */
export function presenceFailure(why: string): MainFailure {
    if (!why || cancelled(why)) return '';
    if (why.startsWith('unlock:')) {
        const word = why.slice('unlock:'.length) as MainFailure;
        return SHELL_FAILURES.includes(word) ? word : 'failed';
    }
    if (why.startsWith('this device keeps no key that opens')) return 'gone';
    if (/^incorrect \w+$/.test(why)) return 'damaged';
    return 'failed';
}

/** The failures after which the screen lock alone may still open the messages: the gate offers it. */
export function credentialHelps(failure: MainFailure): boolean {
    return failure === 'stuck' || failure === 'no-hardware' || failure === 'lockout' || failure === 'lockout-permanent' || failure === 'no-biometrics' || failure === 'no-prompt';
}

/** The failures that may mean the messages are lost here: only these offer to start over. */
export function mayBeLost(failure: MainFailure): boolean {
    return failure === 'gone' || failure === 'damaged' || failure === 'failed';
}

/**
 * The gate's hold over the store: '' none; `migrate` an unsplit store this
 * device opened, held behind the gate until the presence key splits it (the
 * split vault); `encrypt` a plaintext store held while
 * it is encrypted with this device's key at start,
 * and an unopenable one while it is started over; `pin` an open store on
 * Android that has no PIN yet, until one is made (`requirePin`).
 */
export type TierStep = '' | 'migrate' | 'encrypt' | 'pin';

/** How many times `decryptStore` asks `storage status` again while it goes unanswered (each the backend's 30 s). */
export const STATUS_TRIES = 10;

/** How long the start waits for the credential store to answer before it opens a plaintext store as it is (a keyring asking for its password may take a while). */
export const KEY_STORE_WAIT_MS = 30_000;

/** The Android shell's half of it; null in a browser and on the desktop. */
export function deviceUnlockShell(shell: AndroidShell | null = androidShell()): DeviceUnlockShell | null {
    return shell;
}

/** How long Start over waits for the pushes to be withdrawn. */
const LEAVE_MS = 3000;

/**
 * Local storage encryption, as `StorageController` runs it: the actions the
 * gate and the Preferences card take, whether one is out, the migration's
 * progress, and the last error.
 *
 * The status itself stays with the store (`storageStatus`/`storageBlocked`),
 * which is what holds the app back; this asks it to re-read after every
 * action, because the answer is not always the obvious one -- unlocking an
 * encrypted store with a decrypt pending lands on `pending-decrypt`, and that
 * second gate has to appear. `storage` is the one module installed while
 * locked, so none of this waits for anything but a live transport.
 *
 * On Android it also runs "unlock with this device": the store's `device`
 * slot, 32 random bytes the shell keeps sealed by the Keystore
 * (DeviceUnlock.kt). The shell sends the key to the backend itself, so the
 * page never holds it; the page asks for `on`, `off` or `open` and reads
 * the slots (`storage info`). The passphrase slot stays either way.
 *
 * Encryption is on by default: a plaintext store is held behind the gate at
 * start and encrypted with this device's key as its only slot wherever a
 * platform key store answers (`autoEncrypt`, `encryptWithDevice`: the
 * desktop's credential store through state/desktop-key.ts, the Android
 * shell's `deviceUnlockEncrypt`: the Keystore). No passphrase and no
 * recovery key; where no key store answers the store stays plaintext, and
 * no passphrase is offered. A
 * store from before with a passphrase still opens with it (`unlock`,
 * `unlockMain`), and one an older version left pending encryption is
 * finished with the passphrase the gate collects (`encrypt`).
 *
 * The split vault: the store has two tiers,
 * accounts.db (the credentials a call needs, under the device key K1, which
 * opens without anybody) and every account's messages (under their own key,
 * opened by the passphrase or by the presence key K2, which the platform
 * releases only to the person). `storage status` says `call` while only the
 * first is open; the gate stays up then (`storageGating`), and calls ring.
 * Here: the Android half of it (the shell's `open-main` and `split`, with
 * the prompt's words set first) and the gate's hold over an unsplit store it
 * is splitting. The desktop half is state/desktop-key.ts.
 */
export class StorageControl extends Observable {
    #store: Store;
    #busy = false;
    #error = '';
    #done = 0;
    #total = 0;
    #device: DeviceUnlockShell | null;
    /** The keyring's slots as last read; null before. */
    #slots: string[] | null = null;
    #deviceTried = false;
    #deviceTrying = false;
    /** Why this device's key did not open the locked store, as a word (`presenceFailure`); '' when it did or was not tried. */
    #deviceFailure: MainFailure = '';
    /** `storage info` as last read; null before. */
    #info: StorageInfoReply | null = null;
    #step: TierStep = '';
    /** The store's hold on the gate while `#step` is out. */
    #release: (() => void) | null = null;
    /** The main tier's unlock through the shell is out. */
    #mainTrying = false;
    /** Why the shell's presence key did not open the messages ('' when it did, or was cancelled). */
    #mainFailure: MainFailure = '';
    /** `deviceUnlockHardware()` as last asked; undefined before (asked again after `on` and `split`). */
    #hardware: boolean | null | undefined = undefined;
    /** `deviceUnlockStrongBox()` as last asked; undefined before (asked again after the store is encrypted). */
    #strongBox: boolean | null | undefined = undefined;
    /** A call was answered over the lock screen and the page has not been hidden since (an older shell without `deviceLocked`). */
    #overLockSeen = false;
    /** The store was started over (`startOver`) and is being made again. */
    #startingOver = false;
    /** The notice that the data stays plain stands (`#warnPlain`). */
    #warningPlain = false;
    /** The shell said the silent reopen opened the messages; the status is being read again. */
    #reopened = false;
    /** `decryptStore` is out: the store's reopen in its course is not a decrypt that never finished. */
    #decrypting = false;
    /** Each account's unsealing walk still under way (`file <Sweep>` mode `unseal`, done below total). */
    #unsealing = new Map<string, SweepProgress>();
    /** The gate asks for a new PIN and waits (`#askNewPin`): told `true` once the store is encrypted under it, `false` for a plain store. */
    #pinAsked: ((made: boolean) => void) | null = null;
    /** The last PIN action's refusal, as the shell's word; '' for none. */
    #pinWhy = '';
    /** The action it refused. */
    #pinAction: PinAction | '' = '';
    /** The last PIN action's answer as it came, a cancel included. */
    #pinAnswer = '';
    /** The prompt did not release the messages' key for a new PIN: the steps offer it again, and the screen lock (`pinUnreleased`). */
    #pinUnreleased = false;
    /** This page asked for the PIN an older install has to make: once. */
    #pinRequired = false;
    /** What waits for the shell's `__anotherDeviceUnlock`, in the order asked: it answers in that order. */
    #shellAsked: ((error: string) => void)[] = [];
    /** A PIN is being checked at the gate; the fingerprint's prompt is out over the keypad. */
    #pinTrying = false;
    #bioTrying = false;
    /** The shell made the PIN; the store is being read again before the gate goes. */
    #pinSettling = false;
    /** `storage <FoundPlaintext>` came: this start found the store plaintext though no decrypt left it so (libtacky 1.3.5). */
    #found = false;
    /** The found-plaintext question is out (`#askFound`), once per window. */
    #askedFound = false;

    constructor(store: Store, device: DeviceUnlockShell | null = deviceUnlockShell()) {
        super();
        this.#store = store;
        this.#device = device;
        // Per staged file. Indeterminate until the first one names a total,
        // since the file scan comes first.
        store.backend.on('storage', 'MigrateProgress', (args) => {
            this.#done = Number(args.done) || 0;
            this.#total = Number(args.total) || 0;
            this.changed();
        });
        // The walk that decrypts the stored attachments in place once
        // they are kept decrypted (libtacky's file.tcl Sweep, resumed at
        // the account's next start after a kill), for the Database card's
        // progress line. A sealing walk is not shown: it only follows an
        // Encrypt, which says itself.
        store.backend.on('file', 'Sweep', (args) => {
            const acc = typeof args.acc === 'string' ? args.acc : '';
            const done = Number(args.done) || 0;
            const total = Number(args.total) || 0;
            if (args.mode === 'unseal' && done < total) this.#unsealing.set(acc, { done, total });
            else if (!this.#unsealing.delete(acc)) return;
            this.changed();
        });
        // A plaintext store found where an encrypted one was (a file restored
        // or put there, a decrypt of an older version cut short): libtacky
        // moved the keyrings aside and opened it plaintext; it is encrypted
        // again at this start (`autoEncrypt`).
        store.backend.on('storage', 'FoundPlaintext', () => {
            this.#found = true;
            this.changed();
        });
        // The shell tried the silent reopen at the phone's unlock: the gate
        // looks again (opened, `storage <Unlocked>` brings the app; not,
        // it asks for the fingerprint as after any close).
        if (device) androidCallbacks().__anotherRelock = (opened) => this.#relocked(!!opened);
    }

    /**
     * The shell's word on the silent reopen. Opened: the gate keeps waiting
     * until the store's status is read again, since the shell's word may
     * come before libtacky's `<Unlocked>` and the gate would otherwise
     * prompt for a tier already open.
     */
    #relocked(opened: boolean): void {
        if (!opened) {
            this.changed();
            return;
        }
        this.#reopened = true;
        this.changed();
        void this.#store
            .recheckStorage()
            .catch(() => undefined)
            .finally(() => {
                this.#reopened = false;
                this.changed();
            });
    }

    /**
     * The messages were closed because the phone locked, and the shell
     * opens them again by itself at the unlock, with no prompt
     * (DeviceLock.kt, Relock.kt): the gate shows "Opening…" and puts no
     * prompt up meanwhile. False on a shell without it.
     */
    get relockPending(): boolean {
        if (this.#reopened) return true;
        const d = this.#device;
        if (!d || typeof d.deviceRelockPending !== 'function') return false;
        let pending = false;
        try {
            pending = !!d.deviceRelockPending();
        } catch {
            pending = false;
        }
        if (!pending) {
            this.#relockSince = 0;
            return false;
        }
        if (this.#relockHold) return true;
        // A reopen that never comes (the shell's worker stuck, a keyguard
        // that never reads unlocked) is waited for RELOCK_WAIT_MS, then the
        // gate offers the fingerprint.
        const now = Date.now();
        if (!this.#relockSince) {
            this.#relockSince = now;
            setTimeout(() => this.changed(), RELOCK_WAIT_MS + 50);
        }
        return now - this.#relockSince < RELOCK_WAIT_MS;
    }

    /** When `relockPending` first read true in this wait; 0 for none. */
    #relockSince = 0;

    /**
     * Whether the screen is still locked: the wait for the silent reopen
     * has not begun. The reopen can only come at the unlock, so
     * RELOCK_WAIT_MS counts from there, not from the lock: counted from the
     * lock, a long lock puts the fingerprint prompt up while the reopen
     * opens the messages under it. A state, not a reset: every read while it
     * holds would start the clock again.
     */
    #relockHold = false;

    holdRelockWait(hold: boolean): void {
        this.#relockHold = hold;
        if (hold) this.#relockSince = 0;
    }

    get busy(): boolean {
        return this.#busy;
    }

    get error(): string {
        return this.#error;
    }

    get progressDone(): number {
        return this.#done;
    }

    /** 0 while the size of the migration is not known yet. */
    get progressTotal(): number {
        return this.#total;
    }

    /** The Android shell encrypts a plaintext store with its own key (`deviceUnlockEncrypt`): encryption is forced on there. */
    get deviceEncrypt(): boolean {
        return typeof this.#device?.deviceUnlockEncrypt === 'function';
    }

    /**
     * The stored attachments still being decrypted in place, over every
     * account, after attachment encryption went off; null when none is.
     */
    get attachmentsUnsealing(): SweepProgress | null {
        if (!this.#unsealing.size) return null;
        let done = 0;
        let total = 0;
        for (const p of this.#unsealing.values()) {
            done += p.done;
            total += p.total;
        }
        return { done, total };
    }

    /** The person turned database encryption off and the store is plaintext by that choice (`store_plain`, as last read). */
    get plainChosen(): boolean {
        return this.#store.settings.get(STORE_PLAIN) === '1';
    }

    /**
     * This start found the store plaintext though nothing of ours decrypted
     * it (`storage <FoundPlaintext>`, `storage info` foundPlaintext, libtacky
     * 1.3.5): its keyrings were moved aside, and it is to be encrypted again.
     */
    get foundPlaintext(): boolean {
        return this.#found || !!this.#info?.foundPlaintext;
    }

    /** Whether this shell can keep a device key at all: the Android app. */
    get deviceAvailable(): boolean {
        return this.#device !== null;
    }

    /** The shell keeps a key and the store has the slot it opens; a key left from a decrypted store is not on. */
    get deviceOn(): boolean {
        return !!this.#device?.deviceUnlockSaved() && !!this.#slots?.includes('device');
    }

    /** Why this device's key did not open the locked store, as a word. */
    get deviceFailure(): MainFailure {
        return this.#deviceFailure;
    }

    /** The start's attempt with the device key is out. */
    get deviceTrying(): boolean {
        return this.#deviceTrying;
    }

    /** The keyring's slots as last read; empty before. */
    get slots(): string[] {
        return this.#slots ?? [];
    }

    /** The store has two tiers (`data.keys` exists); false before `storage info` answered, and from an older backend. */
    get split(): boolean {
        return !!this.#info?.split;
    }

    /**
     * `storage info` said whether the store is split at all: false before
     * it answered and from a libtacky from before the split, which has no
     * such field. Only then is an unsplit store held and split: an older backend read as "unsplit" would
     * prompt for a presence key at every start and fail `split` as an
     * unknown method.
     */
    get splitKnown(): boolean {
        return typeof this.#info?.split === 'boolean';
    }

    /** Which tier is open as last read: `none`, `call`, `main`, or '' before. */
    get tier(): string {
        return this.#info?.tier ?? '';
    }

    /** The main keyring's slots; the call keyring's on an unsplit store. */
    get mainSlots(): string[] {
        return this.#info?.mainSlots ?? this.slots;
    }

    /**
     * A split store whose passphrase opens accounts.db but not the messages:
     * split by the presence key alone. This device's key is then the only
     * way into the messages, so Android's switch does not turn it off.
     */
    get mainPassphraseMissing(): boolean {
        return this.split && this.slots.includes('passphrase') && !this.mainSlots.includes('passphrase');
    }

    /** The store has a passphrase slot (`storage info` as last read): the gate asks for it when this device's key fails. */
    get hasPassphrase(): boolean {
        return this.slots.includes('passphrase');
    }

    /** The messages open with the passphrase too: the main keyring's slot, or the one keyring of an unsplit store. */
    get mainHasPassphrase(): boolean {
        return this.mainSlots.includes('passphrase');
    }

    /** Whether `storage info` has been read since the start. */
    get slotsKnown(): boolean {
        return this.#slots !== null;
    }

    /** The shell has the presence key's actions (a shell from before the split has not). */
    get deviceTiers(): boolean {
        const d = this.#device;
        return !!d && typeof d.deviceUnlockSplit === 'function' && typeof d.deviceUnlockPrompt === 'function';
    }

    /**
     * Whether the shell's presence key is held to the screen lock by
     * hardware; null where it cannot say. Asked once and kept, not at every
     * draw, and asked
     * again after `on` and `split`, which may have made the key. False
     * means the shell shows no prompt for the presence key at all.
     */
    get deviceHardware(): boolean | null {
        if (this.#hardware === undefined) this.#hardware = this.#askHardware();
        return this.#hardware;
    }

    /**
     * Whether the shell's device key is sealed by StrongBox; null where the
     * shell cannot say (an older one). False also on Android 11, which
     * cannot tell StrongBox from the TEE. Asked once, and again after the
     * store is encrypted, which makes the key.
     */
    get deviceStrongBox(): boolean | null {
        if (this.#strongBox === undefined) {
            const d = this.#device;
            try {
                this.#strongBox = d && typeof d.deviceUnlockStrongBox === 'function' ? !!d.deviceUnlockStrongBox() : null;
            } catch {
                this.#strongBox = null;
            }
        }
        return this.#strongBox;
    }

    #askHardware(): boolean | null {
        const d = this.#device;
        if (!d || typeof d.deviceUnlockHardware !== 'function') return null;
        try {
            return !!d.deviceUnlockHardware();
        } catch {
            return null;
        }
    }

    /**
     * The phone is locked right now and the page shows over the lock screen
     * (a call answered there, MainActivity's showWhenLocked). The presence
     * key cannot be had then -- PresenceUnlock.kt's key needs an unlocked
     * device (setUnlockedDeviceRequired) -- so nothing prompts, holds or
     * splits while it is. The shell's
     * synchronous `deviceLocked()` says it; a shell without it is taken at
     * the word of `__anotherOverLockScreen` until the page is next hidden.
     */
    get overLockScreen(): boolean {
        const d = this.#device;
        if (!d) return false;
        if (typeof d.deviceLocked === 'function') {
            try {
                return !!d.deviceLocked();
            } catch {
                return false;
            }
        }
        return this.#overLockSeen;
    }

    /** Whether `overLockScreen` is the shell's live answer (and so worth asking again) rather than the page's guess. */
    get overLockScreenLive(): boolean {
        return typeof this.#device?.deviceLocked === 'function';
    }

    /** A call was just answered over the lock screen (`__anotherOverLockScreen`). */
    noteOverLockScreen(): void {
        if (this.#overLockSeen) return;
        this.#overLockSeen = true;
        this.changed();
    }

    /** The page was hidden: an older shell's over-the-lock-screen guess ends. */
    pageHidden(): void {
        if (!this.#overLockSeen) return;
        this.#overLockSeen = false;
        this.changed();
    }

    /** The gate's split-vault step. */
    get tierStep(): TierStep {
        return this.#step;
    }

    /** The shell's prompt for the main tier is out. */
    get mainTrying(): boolean {
        return this.#mainTrying;
    }

    /** Why the presence key did not open the messages; the gate then asks for the passphrase, or offers to start over. */
    get mainError(): string {
        return this.mainFailureText(this.#mainFailure);
    }

    /** The same as a word. */
    get mainFailure(): MainFailure {
        return this.#mainFailure;
    }

    /**
     * A presence key's failure in words. "Enter your passphrase" only where
     * the passphrase opens the messages: not on a store whose main keyring
     * has no passphrase slot, which is every store encrypted by default.
     */
    mainFailureText(failure: MainFailure): string {
        if (!failure) return '';
        // The phone's passing failures, said for what they are (forge #303): one short line each.
        switch (failure) {
            case 'stuck':
                return t("The phone's fingerprint service isn't responding. Use your screen lock, or restart the phone.");
            case 'no-hardware':
                return t('This phone has no fingerprint or face unlock. Use your screen lock.');
            case 'lockout':
                return t('Too many tries. Wait, or use your screen lock.');
            case 'lockout-permanent':
                return t('Fingerprint is locked. Use your screen lock.');
            case 'no-biometrics':
                return t('No fingerprint or face is set up. Use your screen lock.');
            case 'no-credential':
                return t('Set a screen lock on the phone, then try again.');
            case 'interrupted':
                return t('The unlock was interrupted. Try again.');
            case 'no-prompt':
                return t("The unlock prompt didn't appear. Use your screen lock, or restart the phone.");
            case 'keystore':
                return t("The phone's key store isn't responding. Try again, or restart the phone.");
            case 'not-confirmed':
                return t("The phone didn't confirm it's you. Try again.");
        }
        if (!this.mainHasPassphrase) {
            if (failure === 'unavailable') return t('This device cannot open your messages right now. Try again in a moment.');
            if (failure === 'gone') return t('This device no longer has the key that opens your messages.');
            if (failure === 'damaged') return t("Your messages can't be opened with this device's key.");
            return t('Could not open your messages. Try again.');
        }
        return failure === 'gone'
            ? t('This device no longer has the key that opens your messages. Enter your passphrase.')
            : t('This device could not open your messages. Enter your passphrase.');
    }

    /** Read the keyring again (`storage info`, answered in every state). */
    async readSlots(): Promise<void> {
        try {
            this.#info = await this.#store.api.storageInfo();
            this.#slots = this.#info.slots ?? [];
        } catch {
            this.#slots = [];
        }
        this.changed();
        // The person's choice of a plain store, which the card words; read
        // beside, not waited for.
        void this.#store.settings.read(STORE_PLAIN).then(
            () => this.changed(),
            () => undefined,
        );
    }

    /**
     * Keep the gate up over the store until `release` (Store.holdStorageGate):
     * taken before an unsplit store is opened by this device's key, so the
     * split runs before any chat is drawn.
     */
    hold(step: Exclude<TierStep, ''> = 'migrate'): void {
        if (this.#release) return;
        this.#release = this.#store.holdStorageGate();
        this.#step = step;
        this.changed();
    }

    /** Let the gate go: the app opens if the store is open. */
    release(): void {
        const r = this.#release;
        this.#release = null;
        this.#step = '';
        this.changed();
        r?.();
    }

    /** The split is done: read the keyring and let the gate go. */
    async afterSplit(): Promise<void> {
        await this.readSlots();
        this.release();
    }

    /**
     * Whether this device can encrypt the store with a key of its own: the
     * desktop app's credential store answers (asked afresh with `again`),
     * or the Android shell has `deviceUnlockEncrypt`. Never in a browser.
     */
    async canEncryptWithDevice(again = false): Promise<boolean> {
        const d = this.#device;
        if (d) return typeof d.deviceUnlockEncrypt === 'function';
        const dk = desktopKey(this.#store);
        return dk.present && (await dk.probe(again));
    }

    /**
     * No key store answered here, so the store stays plaintext: the desktop
     * app asked its credential store and none answered. The start says so
     * once (`#warnPlain`). False in a browser and on Android.
     */
    get keyStoreMissing(): boolean {
        return !this.#device && desktopKey(this.#store).missing;
    }

    /**
     * Encrypt the plaintext store with this device's key as its only slot:
     * on the desktop `DesktopKey.encryptStore` (K1
     * in the credential store, then the split with K2), on Android the
     * shell's `deviceUnlockEncrypt`. Runs at once, in this process, with the
     * migration's progress; the accounts reconnect after. Resolves whether
     * the store is encrypted now; `error` says why not.
     */
    async encryptWithDevice(): Promise<boolean> {
        if (this.#busy || !(await this.canEncryptWithDevice())) return false;
        const d = this.#device;
        if (d) return this.#encryptOnPhone(d);
        await this.#act(() => desktopKey(this.#store).encryptStore());
        if (this.#error) return false;
        this.#hardware = undefined;
        this.#leavePlain();
        await this.readSlots();
        return true;
    }

    /**
     * The store is encrypted again (or will be, at the next start) after
     * the person had turned encryption off: start-up may encrypt it again.
     * Attachment encryption comes back with the store's own, once it is
     * encrypted (`#releaseAttachments`).
     */
    #leavePlain(): void {
        const settings = this.#store.settings;
        const leave = (v: string) => {
            if (v === '1') settings.set(STORE_PLAIN, '0');
            if (this.#store.state.storageStatus === 'unlocked') void this.#releaseAttachments().catch(() => undefined);
        };
        if (settings.has(STORE_PLAIN)) leave(settings.get(STORE_PLAIN));
        else void settings.read(STORE_PLAIN).then(leave, () => undefined);
    }

    /**
     * A plaintext store, however it came to be (a file's decryption key
     * would sit in the plain database):
     * attachment encryption off, which has libtacky decrypt the files kept
     * encrypted in the background (`attachmentsUnsealing`), and marked as
     * held for that reason (ATTACHMENTS_HELD).
     */
    async #holdAttachments(): Promise<void> {
        const settings = this.#store.settings;
        const [keep, held] = await Promise.all([settings.read(KEEP_DECRYPTED).catch(() => ''), settings.read(ATTACHMENTS_HELD).catch(() => '')]);
        // Held only where this turned it off: attachment encryption the person had already turned off is
        // their choice, and the store's encryption coming back must not turn
        // it on again.
        if (keep === '1') return;
        if (held !== '1') settings.set(ATTACHMENTS_HELD, '1');
        settings.set(KEEP_DECRYPTED, '1');
    }

    /**
     * The store is encrypted: attachment encryption held off for a
     * plaintext store goes back to its default, on. One the person turned off on an encrypted
     * store was never held, and stays as it is.
     */
    async #releaseAttachments(): Promise<void> {
        const settings = this.#store.settings;
        if ((await settings.read(ATTACHMENTS_HELD).catch(() => '')) !== '1') return;
        // A decrypt begun meanwhile holds them again: not undone here.
        if (this.#decrypting || this.#store.state.storageStatus !== 'unlocked') return;
        settings.set(ATTACHMENTS_HELD, '0');
        settings.set(KEEP_DECRYPTED, '0');
    }

    /**
     * Turn database encryption off, and attachment encryption with it,
     * behind the card's
     * confirm. The choice is written first and read back, so the store
     * carries it into its plaintext copy and a start after a kill
     * mid-decrypt never encrypts it again; then libtacky's `storage
     * decrypt`, one staged migration that leaves the store encrypted or
     * plaintext and never half of each (resumed at the next start once
     * past its commit point), both keyrings gone with it. On Android the
     * shell runs it and forgets the Keystore's keys (`deviceUnlockDecrypt`);
     * on the desktop the credential store's are forgotten after; a browser
     * has none. Then attachment encryption goes off, which has libtacky
     * decrypt the files kept encrypted in the background
     * (`attachmentsUnsealing`). A failure leaves the store encrypted, the
     * choice undone, and `error` says why. Resolves whether the store is
     * plaintext now.
     */
    async decryptStore(): Promise<boolean> {
        if (this.#busy || this.#decrypting || this.#store.state.storageStatus !== 'unlocked') return false;
        this.#decrypting = true;
        try {
            const settings = this.#store.settings;
            settings.set(STORE_PLAIN, '1');
            // Read back: answered once libtacky has committed the write. A
            // read already in flight (the open's `reconcilePlain`) is not
            // joined, since it answers what was there before.
            await settings.read(STORE_PLAIN).catch(() => '');
            const d = this.#device;
            const viaShell = typeof d?.deviceUnlockDecrypt === 'function';
            await this.#act(() => (viaShell ? this.#answered(() => d!.deviceUnlockDecrypt!()) : this.#store.api.storageDecrypt()));
            // Whatever the answer, the store's own status decides what is
            // forgotten and what the choice is: an error after the swap (the plaintext files live, a
            // reopen refused) still leaves the store plaintext, and a status
            // asked while the migration still runs answers only once it ends.
            const failed = this.#error;
            const status = await this.#settledStatus();
            if (status !== 'plaintext') {
                // Unknown, the choice stays written: a store that went
                // plaintext stays so, and one still encrypted has the
                // choice undone at the next open (`reconcilePlain`), which
                // says so. Encrypted, it is undone now.
                if (status) settings.set(STORE_PLAIN, '0');
                this.#error = failed || t('Turning off database encryption did not finish. Your data is still encrypted.');
                console.warn('anotherim: the store was not decrypted', status || 'its status unknown', this.#error);
                this.changed();
                return false;
            }
            this.#error = '';
            if (failed) await this.#store.recheckStorage().catch(() => undefined);
            if (!viaShell) await desktopKey(this.#store).forget();
            await this.#holdAttachments();
            this.#hardware = undefined;
            this.#strongBox = undefined;
            await this.readSlots();
            return true;
        } finally {
            this.#decrypting = false;
            this.changed();
        }
    }

    /**
     * `storage status` after a migration: asked again while it goes
     * unanswered, for up to STATUS_TRIES requests (each the backend's own
     * clock), since libtacky answers it only once a migration still under
     * way ends; '' when it never did, or the backend refused.
     */
    async #settledStatus(): Promise<string> {
        for (let i = 0; i < STATUS_TRIES; i++) {
            try {
                return await this.#store.api.storageStatus();
            } catch (err) {
                if (!/no reply in/.test(rawReason(err))) return '';
            }
        }
        return '';
    }

    /**
     * At every open of the store (`installAutoEncrypt`). A plaintext store,
     * by choice, because no key store answered or in a browser: attachment
     * encryption held off (`#holdAttachments`) -- also what a kill between
     * a decrypt and that write leaves to this start; libtacky's walk then
     * decrypts the files, resumed per account at its start. An encrypted
     * store: attachment encryption held for a plaintext one is back on;
     * and with the person's choice of a plain store still written, a
     * decrypt that never finished (killed before its commit point), so the
     * store is as it was: the choice is undone and the card says so.
     */
    async reconcilePlain(): Promise<void> {
        const status = this.#store.state.storageStatus;
        if (status === 'plaintext' || status === 'pending-encrypt') {
            await this.#holdAttachments();
            return;
        }
        if (status !== 'unlocked' || this.#busy || this.#decrypting) return;
        await this.#releaseAttachments();
        const settings = this.#store.settings;
        if ((await settings.read(STORE_PLAIN).catch(() => '')) !== '1') return;
        if (this.#busy || this.#decrypting) return;
        settings.set(STORE_PLAIN, '0');
        this.#error = t('Turning off database encryption did not finish. Your data is still encrypted.');
        this.changed();
    }

    /**
     * The Android half of `encryptWithDevice`: the shell encrypts and
     * splits (DeviceUnlock.encrypt), its prompt worded for protecting the
     * messages.
     */
    async #encryptOnPhone(d: DeviceUnlockShell): Promise<boolean> {
        d.deviceUnlockPrompt?.(t('Protect your messages'), t('Your messages open only with your fingerprint, face or screen lock.'));
        await this.#act(() => this.#answered(() => d.deviceUnlockEncrypt!()));
        // The shell made both keys: where they are kept is asked again.
        this.#hardware = undefined;
        this.#strongBox = undefined;
        if (!this.#error) this.#leavePlain();
        await this.readSlots();
        return !this.#error;
    }

    /**
     * A restored store, under the backup's passphrase, gains this phone's
     * key beside it (the shell's `on`, no prompt on an unsplit store), so
     * it opens without the passphrase and the gate splits it at the next
     * start. Only where the shell encrypts with its own key; the desktop's
     * is `DesktopKey.addDeviceSlot`.
     */
    async addDeviceSlot(): Promise<void> {
        if (!this.deviceEncrypt) return;
        await this.#askDevice('on');
        await this.readSlots();
    }

    /**
     * At start, a plaintext store where this device has a key store: held
     * behind the gate -- taken before the first wait, so
     * Store.begin sees the hold and opens nothing -- and encrypted with
     * this device's key, the gate's progress line meanwhile; then let go.
     * Where no key store answers in time, or the encryption fails, the
     * store opens as it was and is tried again at the next start.
     */
    async autoEncrypt(): Promise<void> {
        if (this.#release) return;
        const d = this.#device;
        const desktop = !d && (this.#store.hasFeature('desktop-key') || inDesktopApp()) && desktopKey(this.#store).present;
        if (d ? typeof d.deviceUnlockEncrypt !== 'function' : !desktop) return;
        this.hold('encrypt');
        let chosen = false;
        let found = false;
        try {
            found = await this.#readFound();
            // The person turned encryption off (STORE_PLAIN): it stays off.
            // Unless the store was found plaintext: then that word comes from
            // the very file found, which nothing of ours left so, and the
            // person is asked rather than taken at it (`#askFound`).
            chosen = (await this.#store.settings.read(STORE_PLAIN).catch(() => '')) === '1';
            if (chosen) return;
            // A phone with the app's PIN: the person makes one, or says no, first.
            if (this.pinShell) {
                if ((await this.#askNewPin()) && found) this.#store.ui.toast(t('Your data was found unencrypted and is encrypted again'), 6000);
                return;
            }
            const can = await orAfter(this.canEncryptWithDevice(true), KEY_STORE_WAIT_MS, false);
            if (can && (await this.encryptWithDevice())) {
                if (found) this.#store.ui.toast(t('Your data was found unencrypted and is encrypted again'), 6000);
            } else if (can) {
                console.warn('anotherim: the store was not encrypted with this device\'s key; it opens as it was', this.#error);
                // A keyring not answered (or the person's Not now) is no
                // failure to show: tried again at the next start.
                if (this.#error === t('The system keyring did not answer.')) {
                    this.#error = '';
                    this.changed();
                }
            }
        } finally {
            this.release();
            if (chosen && found) void this.#askFound().catch(() => undefined);
        }
        if (this.keyStoreMissing && !this.plainChosen) void this.#warnPlain();
    }

    /** Whether this start found the store plaintext: the event's word, else `storage info` asked now. */
    async #readFound(): Promise<boolean> {
        if (this.#found) return true;
        try {
            this.#info = await this.#store.api.storageInfo();
            this.#slots = this.#info.slots ?? this.#slots;
        } catch {
            return false;
        }
        return this.foundPlaintext;
    }

    /**
     * A store found plaintext whose own settings say the person turned
     * encryption off: asked over the opened app, once per window, whether
     * to encrypt it again with this device's key. No leaves it plaintext.
     */
    async #askFound(): Promise<void> {
        if (this.#askedFound) return;
        this.#askedFound = true;
        const ok = await this.#store.ui.confirm({
            title: t('Your data was found unencrypted'),
            text: t("Encrypt it again with this device's key?"),
            confirm: t('Encrypt'),
        });
        if (!ok) return;
        if (this.pinShell) {
            this.#store.ui.open('app-pin', { mode: 'encrypt' });
            return;
        }
        if (await this.encryptWithDevice()) this.#store.ui.toast(t('Your data was found unencrypted and is encrypted again'), 6000);
    }

    /**
     * Said once per installation, at the first start that found no keyring
     * (the database stays plain): a dialog over the opened app. Once the person
     * has answered it, not again at later starts (`plain_warned`), where Preferences keeps saying it; a keyring
     * that answers at a later start has the store encrypted then.
     */
    async #warnPlain(): Promise<void> {
        const { settings, ui } = this.#store;
        if (this.#warningPlain) return;
        this.#warningPlain = true;
        // Read, not only looked up: nothing else asks for it at a start.
        const warned = await settings.read('plain_warned').catch(() => '');
        if (warned !== '1') {
            await ui.confirm({
                title: t('Your data is not encrypted'),
                text: t(
                    'No keyring (GNOME Keyring or KWallet) answered, so your data stays in plain files until one does.',
                ),
                confirm: t('OK'),
            });
        }
        this.#warningPlain = false;
        if (warned === '1') return;
        // Another question took its place before it was answered (a link's,
        // at a first start): said again after that one.
        if (!ui.state.dialog) return settings.set('plain_warned', '1');
        const again = (): void => {
            if (!ui.state.dialog) return void this.#warnPlain();
            const off = ui.subscribe((s) => {
                if (s.dialog) return;
                off();
                // Later, not here: this may be one question making way for the next.
                setTimeout(again);
            });
        };
        again();
    }

    /** The store is being started over (`startOver`). */
    get startingOver(): boolean {
        return this.#startingOver;
    }

    /**
     * Start over (the gate's, behind its own confirm): the store this
     * device's key no longer opens, and nothing else does, is destroyed
     * with every keyring (`storage destroy`), the kept keys are forgotten,
     * and the fresh plaintext store is encrypted with new ones, as a first
     * start's is. The accounts are signed in again, or a backup restored.
     * On Android the shell's `deviceUnlockEncrypt` forgets what the phone
     * kept (both sealed keys and their Keystore entries) itself, before it
     * makes new keys for the fresh store.
     */
    async startOver(): Promise<void> {
        if (this.#busy || this.#startingOver) return;
        this.#startingOver = true;
        this.#error = '';
        this.#release?.();
        this.#release = this.#store.holdStorageGate();
        this.#step = 'encrypt';
        this.changed();
        try {
            // While a session may still be there to tell the servers.
            const { leavePushes } = await import('./push.js');
            await orAfter(leavePushes(this.#store), LEAVE_MS, undefined).catch((err: unknown) => console.warn('anotherim: the pushes were not withdrawn', err));
            await this.#store.api.storageDestroy();
            await desktopKey(this.#store).forget();
            // The page's own entries naming accounts and chats go too.
            this.#store.peekFeature<RoomMirror>('room-mirror')?.forget();
            this.#store.peekFeature<RoomLeft>('room-left')?.forget();
            forgetLocal();
            // What the service worker names and mutes its notices by, and the push keys (push/keystore.ts).
            void wipe().catch((err: unknown) => console.warn('anotherim: what the pushes kept was not deleted', errorText(err)));
            // What the pushes told of (state/push-told.ts), and the Android shell's own notes of it.
            void this.#store.peekFeature<PushTold>('push-told')?.forgetAll().catch(() => undefined);
            void shellForgets('');
            // The saved GIFs too (state/gifs.ts): every account's bytes cached here, and the installation's GIFs of before.
            const saved = this.#store.peekFeature<GifStore>('gifs');
            if (saved) void saved.clear();
            else forgetGifs();
            // And the saved apps' (state/apps.ts), in the same cache.
            const apps = this.#store.peekFeature<AppStore>('apps');
            if (apps) void apps.clear();
            if (!saved && !apps) forgetShelfCache();
            // And what the apps kept themselves (state/webxdc.ts): the shells' per-instance storage, a tab's stand-in.
            // Open web apps close first, so that their storage goes with every app's (forgetAll).
            this.#store.peekFeature<{ closeAll(): void }>('webapps')?.closeAll();
            void import('./webxdc.js').then(({ webxdc }) => webxdc(this.#store).forgetAll());
            // And every account's files outside the store (state/account-files.ts).
            void accountFiles(this.#store).forgetAll();
            this.#slots = null;
            this.#info = null;
            this.#mainFailure = '';
            if (this.pinShell) await this.#askNewPin();
            else if (await this.canEncryptWithDevice(true)) await this.encryptWithDevice();
        } catch (err) {
            this.#error = errorText(err);
            console.warn('anotherim: the store was not started over', this.#error);
        } finally {
            this.#startingOver = false;
            this.release();
        }
    }

    /** The messages opened with the passphrase, from `call`. */
    unlockMain(passphrase: string): Promise<void> {
        return this.#act(() => this.#store.api.storageUnlockMain({ passphrase }));
    }

    /** Add the device slot (a new key) or remove it, the passphrase left as it is. */
    async setDeviceUnlock(on: boolean): Promise<void> {
        // Never off while the device slot is the only way into the messages;
        // Preferences disables the
        // switch and says why, this is the backstop.
        if (!on && this.mainPassphraseMissing) return;
        // On a split store the shell prompts for the presence key as well.
        if (on) this.setDevicePrompt();
        await this.#act(() => this.#askDevice(on ? 'on' : 'off'));
        // `on` may have made the presence key: hardware is asked again.
        this.#hardware = undefined;
        await this.readSlots();
    }

    /**
     * The presence key made again after the passphrase opened a split
     * store: the shell's `on` writes
     * K1 and a new K2 into both device slots, one prompt. Only where the
     * shell keeps a device key already; quiet, logged when it fails.
     */
    async healDevice(): Promise<boolean> {
        const d = this.#device;
        // A new key would leave the PIN opening nothing; and with none set, the
        // PIN the store's open asks for (`requirePin`) makes the key again.
        if (!d || !this.deviceTiers || !d.deviceUnlockSaved() || this.overLockScreen || this.pinShell) return false;
        this.setDevicePrompt();
        try {
            await this.#askDevice('on');
        } catch (err) {
            console.warn('anotherim: the presence key was not made again; the passphrase still opens the messages', errorText(err));
            return false;
        }
        this.#hardware = undefined;
        await this.readSlots();
        return true;
    }

    /** The words the shell's next prompt shows, in the page's language; nothing on an older shell. */
    setDevicePrompt(): void {
        this.#device?.deviceUnlockPrompt?.(t('Unlock another.im'), t('Your messages open only with your fingerprint, face or screen lock.'));
    }

    /**
     * Open the messages with the shell's presence key (`open-main`: one
     * BiometricPrompt, then `storage unlock {mainKey}` from `call`, or
     * `{key, mainKey}` from `locked`). Resolves whether they opened. A
     * cancel leaves the store in `call` and the gate up without a word;
     * anything else is said in its own words (`presenceFailure`), and the
     * gate offers the screen lock alone (`credentialOnly`:
     * `open-main-credential`) where the fingerprint failed, the passphrase,
     * or a start over only where the key may be lost.
     */
    async unlockMainWithDevice(credentialOnly = false): Promise<boolean> {
        if (!this.deviceTiers || this.#mainTrying) return false;
        this.#mainTrying = true;
        this.#mainFailure = '';
        this.changed();
        this.setDevicePrompt();
        startMark('prompt');
        try {
            await this.#askDevice(credentialOnly ? 'open-main-credential' : 'open-main');
            this.#callOffClose();
        } catch (err) {
            this.#mainTrying = false;
            const why = rawReason(err);
            if (!cancelled(why)) {
                console.warn('anotherim: the presence key did not open the messages', why);
                this.#mainFailure = presenceFailure(why);
            }
            this.changed();
            return false;
        }
        await this.#store.recheckStorage().catch(() => undefined);
        this.#mainTrying = false;
        this.changed();
        return true;
    }

    /**
     * The shell called a held close off with the messages' key in hand
     * (DeviceUnlock.callOff); this page's own mark of it goes too.
     */
    #callOffClose(): void {
        if (this.#store.closeHeld) this.#store.releaseClose();
    }

    // -- the app's PIN on Android (docs/android-pin.md) -----------------

    /** The shell keeps a PIN: without it nothing here changes from before. */
    get pinShell(): boolean {
        return typeof this.#device?.pin === 'function' && typeof this.#device.pinState === 'function';
    }

    /** The PIN as the phone has it now, asked afresh: the wait outlives a reload. */
    get pinState(): PinState {
        if (!this.pinShell) return NO_PIN;
        try {
            return { ...NO_PIN, ...(JSON.parse(this.#device!.pinState!()) as Partial<PinState>) };
        } catch {
            return NO_PIN;
        }
    }

    /** A PIN opens the messages. */
    get pinSet(): boolean {
        return this.pinState.set;
    }

    /** The gate is to draw the steps of a new PIN: a first start, or after Start over. */
    get pinWanted(): boolean {
        return this.#pinAsked !== null;
    }

    /** The PIN was just made: the gate waits, and asks nothing more. */
    get pinSettling(): boolean {
        return this.#pinSettling;
    }

    /** The last PIN action's refusal, as the shell's word (`pin:wrong`, `unlock:stuck`, ...); '' for none. */
    get pinWhy(): string {
        return this.#pinWhy;
    }

    /** The same in words, one short line; '' while the wait says it. */
    get pinError(): string {
        return this.pinErrorText(this.#pinWhy);
    }

    /** A PIN is being checked at the gate. */
    get pinTrying(): boolean {
        return this.#pinTrying;
    }

    /** The fingerprint's prompt is out over the keypad. */
    get bioTrying(): boolean {
        return this.#bioTrying;
    }

    /** Forget the last refusal: a new step, or the person types again. */
    clearPinError(): void {
        if (!this.#pinWhy) return;
        this.#pinWhy = '';
        this.changed();
    }

    /** A PIN action's refusal in one short line. The PIN is the way in beside the fingerprint, so no line sends to the screen lock. */
    pinErrorText(why: string): string {
        if (!why || cancelled(why)) return '';
        switch (why) {
            case 'pin:wrong':
                return t('Wrong PIN');
            case 'pin:wait':
                return '';
            case 'pin:gone':
                // With the fingerprint on there is a next step: said instead.
                return this.pinState.biometrics ? t('Unlock with your fingerprint, then set a new PIN in Settings.') : t("The phone lost this PIN's key.");
            case 'pin:count':
                return t('Free some space on the phone, then try again.');
            case 'pin:none':
                return t('No PIN is set.');
            case 'pin:length':
                return t('6 to 12 digits');
            case 'pin:bio-gone':
                return t("Fingerprint unlock is off: the phone's fingerprints changed.");
        }
        const checking = this.#pinAction === 'check' || this.#pinAction === 'check-bio';
        // A change of the store's key that a restart finishes (libtacky's swap, the shell's kept wrap): trying again does nothing.
        if (/restart (the app )?to complete it/.test(why)) return t('Restart the app to finish setting the PIN.');
        const failure = presenceFailure(why);
        switch (failure) {
            case 'stuck':
            case 'no-prompt':
                return t("The phone's fingerprint service isn't responding.");
            case 'lockout':
            case 'lockout-permanent':
                return t('Too many tries. Fingerprint is locked for now.');
            case 'no-hardware':
            case 'no-biometrics':
                return t('No fingerprint or face is set up.');
            case 'gone':
            case 'damaged':
            case 'failed':
                // At a creation nothing was being opened.
                if (this.#pinAction === 'create' || this.#pinAction === 'create-credential') return t("Couldn't set the PIN. Try again.");
                return checking ? t("The phone didn't confirm it's you. Try again.") : t("Couldn't open your messages. Try again.");
        }
        return this.mainFailureText(failure);
    }

    /** One PIN action through the shell; resolves its refusal's word, '' when done. The PIN goes no further than this call. */
    #askPin(action: PinAction, a = '', b = '', title = t('Unlock another.im')): Promise<string> {
        const d = this.#device!;
        d.deviceUnlockPrompt?.(title, '');
        d.pinWords?.(t('Use PIN'));
        this.#pinAction = action;
        // The fingerprint's prompt may still be out under a PIN: the shell
        // takes it down first, and its answer comes first (`#shellAnswer`).
        return this.#shellAnswer(() => d.pin!(action, a, b));
    }

    /**
     * An action that changes the PIN or its fingerprint, `busy` meanwhile
     * with the migration's progress. Resolves whether it was done;
     * `pinWhy` says why not ('' after a cancel).
     */
    async #setPin(action: PinAction, a: string, b: string, title: string): Promise<boolean> {
        if (!this.pinShell || this.#busy) return false;
        this.#pinWhy = '';
        let why = '';
        await this.#act(async () => {
            why = this.#pinAnswer = await this.#askPin(action, a, b, title);
            this.#pinSettling = !why;
        });
        if (why && !cancelled(why)) {
            console.warn('anotherim: the PIN was not changed', action, why);
            this.#pinWhy = why;
        }
        // The shell may have made keys: where they are kept is asked again.
        this.#hardware = undefined;
        this.#strongBox = undefined;
        await this.readSlots();
        this.#pinSettling = false;
        // The gate's hold ends in the same breath, so its steps are not drawn again.
        if (!why && (action === 'create' || action === 'create-credential')) this.#pinAsked?.(true);
        this.changed();
        return !why;
    }

    /**
     * Make the PIN: a plaintext store is encrypted and split under it, an
     * open one gains it beside the fingerprint. `biometrics` turns that on
     * as well, the system's prompt once; a prompt that failed leaves the
     * PIN made, and says so. `credentialOnly`: the messages' key of an open
     * store released by the phone's screen lock alone, where the fingerprint
     * did not (`pinUnreleased`).
     */
    async createPin(pin: string, biometrics: boolean, credentialOnly = false): Promise<boolean> {
        if (this.#busy) return false;
        this.#pinUnreleased = false;
        const status = this.#store.state.storageStatus;
        const plain = status === 'plaintext' || status === 'pending-encrypt';
        const title = biometrics ? t('Unlock with fingerprint or face') : t('Create a PIN');
        let ok = await this.#setPin(credentialOnly ? 'create-credential' : 'create', pin, biometrics ? '1' : '', title);
        if (!ok && plain) {
            await this.#store.recheckStorage().catch(() => undefined);
            if (this.#store.state.storageStatus === 'unlocked' && this.pinSet) {
                ok = true;
                this.#pinWhy = '';
            }
        }
        if (ok) {
            this.#leavePlain();
            this.#pinAsked?.(true);
            // The shell makes the PIN though the prompt failed or was cancelled ('' all the same): said, not left to be found out.
            if (biometrics && !this.pinState.biometrics) this.#store.ui.toast(t('The fingerprint is not on. You can turn it on in Settings.'), 5000);
        } else if (this.#step === 'migrate' && this.#pinWhy && !this.#pinWhy.startsWith('pin:')) {
            // As a failed split: in on the store as it was, tried again at the next start.
            this.#putOffPin();
            this.release();
            return false;
        } else if (!plain && this.#pinAnswer !== 'pin:length') {
            // The key was not released, but may be: the prompt again, or the screen lock alone. A prompt
            // the person closed or left (`interrupted`: Home, the screen off) is no failure, however often.
            const failure = presenceFailure(this.#pinAnswer);
            const left = cancelled(this.#pinAnswer) || failure === 'interrupted';
            if (left || (!credentialOnly && (credentialHelps(failure) || failure === 'not-confirmed'))) {
                this.#pinUnreleased = true;
                this.changed();
            } else if (this.#step === 'pin') {
                // The screen lock failed too, or something else did: never shut out for it.
                this.#putOffPin();
                this.#pinAsked?.(false);
            }
        }
        if (ok && this.#step === 'migrate') this.release();
        return ok;
    }

    /** Making the PIN stopped at the prompt that releases the messages' key: it can be asked again, or the screen lock alone. */
    get pinUnreleased(): boolean {
        return this.#pinUnreleased;
    }

    /**
     * An install from before the PIN: its messages are about to open and it
     * has none, so the gate stays up until one is made (views/pin-steps.ts,
     * `required`; docs/android-pin.md), a "Later" of 1.5.0-beta1 or not. Where
     * it cannot be made the messages open for this run (`#putOffPin`).
     * Called before every open of an encrypted store (store.ts `onBeforeOpen`).
     */
    requirePin(): void {
        if (this.#release || this.#pinRequired || !this.pinShell || this.pinSet || pinPutOff()) return;
        this.#pinRequired = true;
        this.hold('pin');
        void (async () => {
            try {
                await this.readSlots();
                // Opened by this phone's key; one of a passphrase alone has nothing for a PIN to stand beside.
                if (this.deviceOn) await this.#askNewPin();
            } finally {
                this.release();
            }
        })();
    }

    /** The PIN cannot be made now: said, with why, and not asked again before the next start. */
    #putOffPin(): void {
        try {
            sessionStorage.setItem(PIN_PUT_OFF, '1');
        } catch {
            // Asked again at the next reload then.
        }
        const why = this.pinErrorText(this.#pinAnswer);
        this.#pinWhy = '';
        this.#store.ui.toast(`${why} ${t('You will be asked to create a PIN again at the next start.')}`, 10_000);
    }

    /**
     * "Is it you?" for Settings' gate (state/settings-gate.ts): the PIN, or
     * with none given the fingerprint's prompt, opens its wrap of the
     * messages' key and lets it go again; a wrong PIN counts and waits as at
     * the unlock. Resolves whether it did; `pinWhy` says why not.
     */
    async checkOwner(pin = ''): Promise<boolean> {
        if (!this.pinShell || this.#pinTrying || (!pin && this.#bioTrying)) return false;
        if (pin) this.#pinTrying = true;
        else this.#bioTrying = true;
        this.#pinWhy = '';
        const asked = this.#askPin(pin ? 'check' : 'check-bio', pin, '', t("Confirm it's you"));
        this.changed();
        const why = await asked;
        // Not over what a PIN typed meanwhile is told.
        if (why && !cancelled(why) && (pin || !this.#pinTrying)) this.#pinWhy = why;
        if (pin) this.#pinTrying = false;
        else this.#bioTrying = false;
        this.changed();
        return !why;
    }

    /** A new PIN, by the old one or ('') by the fingerprint. */
    changePin(old: string, pin: string): Promise<boolean> {
        return this.#setPin('change', old, pin, t('Change PIN'));
    }

    /**
     * The fingerprint beside the PIN, on or off: either takes the PIN. Off
     * too, or one who no longer knows the PIN would switch away the only
     * way in that still works.
     */
    setPinBiometrics(on: boolean, pin: string): Promise<boolean> {
        return this.#setPin(on ? 'bio-on' : 'bio-off', pin, '', t('Unlock with fingerprint or face'));
    }

    /**
     * Open the messages by the PIN. The fingerprint's prompt may still be
     * out (a service that never answers): its own late answer is not taken
     * for the PIN's.
     */
    async openWithPin(pin: string): Promise<boolean> {
        if (!this.pinShell || this.#pinTrying) return false;
        this.#pinTrying = true;
        this.#pinWhy = '';
        const asked = this.#askPin('open', pin);
        this.changed();
        const why = await asked;
        if (!why) await this.#pinOpened();
        else if (!cancelled(why)) {
            console.warn('anotherim: the PIN did not open the messages', why);
            this.#pinWhy = why;
        }
        this.#pinTrying = false;
        this.changed();
        return !why;
    }

    /** Open them through the fingerprint's prompt, over the keypad. */
    async openWithBiometrics(): Promise<boolean> {
        if (!this.pinShell || this.#bioTrying || this.#pinTrying) return false;
        this.#bioTrying = true;
        this.#pinWhy = '';
        this.changed();
        startMark('prompt');
        const why = await this.#askPin('open-bio');
        if (!why) await this.#pinOpened();
        else if (!cancelled(why)) {
            console.warn('anotherim: the fingerprint did not open the messages', why);
            // Not over what a PIN typed meanwhile is told.
            if (!this.#pinTrying) this.#pinWhy = why;
        }
        this.#bioTrying = false;
        this.changed();
        return !why;
    }

    async #pinOpened(): Promise<void> {
        this.#callOffClose();
        await this.#store.recheckStorage().catch(() => undefined);
    }

    /** Hold the gate on the steps of a new PIN until it is made (true) or the person keeps a plain store (`keepPlain`). */
    async #askNewPin(): Promise<boolean> {
        try {
            return await new Promise<boolean>((resolve) => {
                this.#pinAsked = (made) => {
                    this.#pinAsked = null;
                    resolve(made);
                };
                this.changed();
            });
        } finally {
            this.#pinAsked = null;
            this.changed();
        }
    }

    /**
     * "Don't use database encryption", after its question: the same
     * choice Settings' switch writes (`decryptStore`), so no start asks or
     * encrypts again; attachment encryption goes off with it at the open
     * (`reconcilePlain`).
     */
    async keepPlain(): Promise<void> {
        if (!this.#pinAsked) return;
        const settings = this.#store.settings;
        settings.set(STORE_PLAIN, '1');
        // Read back: answered once libtacky has committed the write.
        await settings.read(STORE_PLAIN).catch(() => '');
        this.#pinAsked?.(false);
    }

    /**
     * Split the open, unsplit store with the shell's presence key (`split`,
     * or `deviceUnlockSplit` with the passphrase as the main keyring's
     * passphrase slot too), then let the gate go.
     * A cancel keeps the gate held for Unlock to ask again; a failure lets
     * the person in on the unsplit store, which is tried again next start.
     */
    async splitWithDevice(passphrase = ''): Promise<boolean> {
        if (!this.deviceTiers || this.#mainTrying) return false;
        this.#mainTrying = true;
        this.#mainFailure = '';
        this.changed();
        this.setDevicePrompt();
        try {
            await (passphrase ? this.#askDeviceSplit(passphrase) : this.#askDevice('split'));
        } catch (err) {
            this.#mainTrying = false;
            const why = rawReason(err);
            if (cancelled(why)) {
                this.changed();
            } else {
                console.warn('anotherim: the store was not split; it opens as it was', why);
                this.release();
            }
            return false;
        }
        // `split` may have made the presence key: hardware is asked again.
        this.#hardware = undefined;
        this.#mainTrying = false;
        await this.afterSplit();
        return true;
    }

    /**
     * Open the locked store with the device key, once per start, where the
     * shell keeps one and the store has its slot. Resolves whether it
     * opened; when it did not, the gate asks for the passphrase and says
     * why. Marked trying before its first wait, so the gate never draws the
     * passphrase field for a store about to open.
     */
    async unlockWithDevice(again = false): Promise<boolean> {
        const device = this.#device;
        if (!device || (this.#deviceTried && !again) || this.#deviceTrying || !device.deviceUnlockSaved()) return false;
        this.#error = '';
        this.#deviceFailure = '';
        this.#deviceTried = true;
        this.#deviceTrying = true;
        this.changed();
        await this.readSlots();
        if (!this.#slots?.includes('device')) {
            this.#deviceTrying = false;
            this.changed();
            return false;
        }
        // An unsplit store this shell can split: held behind the gate from
        // before it opens, so the split (one prompt) comes before any chat.
        // Not from a libtacky that does not say `split`, and not
        // over the lock screen: the presence key cannot be had
        // there, so the store opens as before, in one tier, and is split
        // at a later start (the gate holds it then, behind the prompt).
        if (this.deviceTiers && this.splitKnown && !this.split && !this.overLockScreen) this.hold();
        startMark('device-open');
        try {
            await this.#askDevice('open');
        } catch (err) {
            this.release();
            this.#deviceTrying = false;
            console.warn("anotherim: this device's key did not open the store", rawReason(err));
            this.#deviceFailure = presenceFailure(rawReason(err));
            // Where the device key was the only way in, the gate's lost card
            // says it in its own words (or, for a Keystore that does not
            // answer, that it does not); the shell's are the detail.
            this.#error = this.hasPassphrase ? t('This device could not open the store. Enter your passphrase.') : errorText(err);
            this.changed();
            return false;
        }
        await this.#store.recheckStorage().catch(() => undefined);
        this.#deviceTrying = false;
        this.changed();
        return true;
    }

    /** One action through the shell, answered by `__anotherDeviceUnlock(error)`. */
    #askDevice(action: DeviceUnlockAction): Promise<void> {
        const device = this.#device!;
        return this.#answered(() => device.deviceUnlock(action));
    }

    #askDeviceSplit(passphrase: string): Promise<void> {
        const device = this.#device!;
        return this.#answered(() => device.deviceUnlockSplit!(passphrase));
    }

    async #answered(ask: () => void): Promise<void> {
        const error = await this.#shellAnswer(ask);
        if (error) throw new Error(error);
    }

    /** One request to the shell and its answer. It works them off one after another, so the first answer is the first one's asked, whatever its words. */
    #shellAnswer(ask: () => void): Promise<string> {
        return new Promise((resolve) => {
            this.#shellAsked.push(resolve);
            const cbs = androidCallbacks();
            const answered = (error: string) => {
                const first = this.#shellAsked.shift();
                if (!this.#shellAsked.length && cbs.__anotherDeviceUnlock === answered) delete cbs.__anotherDeviceUnlock;
                first?.(error);
            };
            cbs.__anotherDeviceUnlock = answered;
            ask();
        });
    }

    unlock(passphrase: string): Promise<void> {
        return this.#act(() => this.#store.api.storageUnlock(passphrase));
    }

    encrypt(passphrase: string): Promise<void> {
        return this.#act(() => this.#store.api.storageEncrypt(passphrase));
    }

    decrypt(): Promise<void> {
        return this.#act(() => this.#store.api.storageDecrypt());
    }

    requestDecrypt(): Promise<void> {
        return this.#act(() => this.#store.api.storageRequestDecrypt());
    }

    cancelPending(): Promise<void> {
        return this.#act(() => this.#store.api.storageCancelPending());
    }

    async #act(run: () => Promise<unknown>): Promise<void> {
        if (this.#busy) return;
        this.#error = '';
        this.#done = 0;
        this.#total = 0;
        this.#busy = true;
        this.changed();
        try {
            await run();
        } catch (err) {
            this.#busy = false;
            const why = rawReason(err);
            this.#error = keyringNoAnswer(err)
                ? t('The system keyring did not answer.')
                : why.startsWith('unlock:')
                  ? this.mainFailureText(presenceFailure(why))
                  : errorText(err);
            this.changed();
            return;
        }
        this.#busy = false;
        this.changed();
        // Ask rather than assume.
        await this.#store.recheckStorage().catch((err: unknown) => {
            this.#error = errorText(err);
            this.changed();
        });
    }
}

/**
 * The plain warning where the store's only key is this device's: no passphrase
 * and no recovery key, so a key the platform loses is every
 * message lost. `desktop` the computer's keyring (Secret Service, the
 * Keychain, the Credential Manager or Windows Hello); `phone-lock` a phone
 * whose messages' key is bound to the screen lock, which Android erases
 * when the lock is turned off; `phone` the Keystore's key otherwise.
 */
export function keyLossText(where: 'desktop' | 'phone-lock' | 'phone'): string {
    if (where === 'desktop') {
        return t(
            "There is no recovery key: if this computer's keyring is reset or lost, your messages here are gone. Keep a backup.",
        );
    }
    if (where === 'phone-lock') {
        return t(
            "There is no recovery key: turning off the screen lock erases this phone's key, and your messages here are gone. Keep a backup.",
        );
    }
    return t(
        'There is no recovery key: if the phone is reset or its data moved, your messages here are gone. Keep a backup.',
    );
}

export function storageControl(store: Store): StorageControl {
    return store.feature('storage', (s) => new StorageControl(s));
}

/**
 * A plaintext store at the main window's start: encrypted with this
 * device's key where it has a key store (`autoEncrypt`). Installed by
 * boot.ts before the store begins (not at this module's load: store.ts may
 * still be loading then, through the import cycle with desktop-key.ts).
 */
export function installAutoEncrypt(): () => void {
    const offStart = onPlaintextStart((store) => void storageControl(store).autoEncrypt());
    // An older install on Android has a PIN to make before its messages open.
    const offBefore = onBeforeOpen((store) => storageControl(store).requirePin());
    // The person's choice of a plain store, settled at every open (`reconcilePlain`).
    // A backend stopped meanwhile (a window closing) refuses the writes: nothing to settle then.
    const offOpen = onStoreOpen((store) => void storageControl(store).reconcilePlain().catch(() => undefined));
    return () => {
        offStart();
        offBefore();
        offOpen();
    };
}

/**
 * A stand-in for the Android shell's key store, for the mock (`?keyring=android`
 * and its kinds, boot.ts): the bridge's actions run against the backend from
 * here, with keys made in the page -- what DeviceUnlock.kt does with the
 * Keystore, minus the Keystore and the prompt. `android` keeps the key in
 * StrongBox with a screen lock, `android-keystore` in the TEE, and
 * `android-nolock` on a phone with no secure screen lock; `fail`, a word
 * of the shell's UnlockFailure that `open-main` answers (the screen lock
 * alone, `open-main-credential`, still opens); `seeded`, both keys kept
 * from the start (a store made split by them, boot.ts `?storage=call&keyonly`). The smoke checks
 * and the dev server only; nothing of a phone is reached.
 */
export function mockDeviceUnlockShell(store: Store, kind: string, fail = '', seeded = ''): DeviceUnlockShell {
    const kept: { k1: string | null; k2: string | null } = { k1: seeded || null, k2: seeded || null };
    const fresh = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    const answer = (run: () => Promise<unknown>) =>
        void run().then(
            () => androidCallbacks().__anotherDeviceUnlock?.(''),
            (err: unknown) => androidCallbacks().__anotherDeviceUnlock?.(errorText(err)),
        );
    const split = async (passphrase = '') => {
        kept.k2 = fresh();
        await store.api.storageSplit({ ...(passphrase ? { passphrase } : {}), mainKey: kept.k2 });
    };
    return {
        deviceUnlockSaved: () => kept.k1 !== null,
        deviceUnlockHardware: () => kind !== 'android-nolock',
        deviceUnlockStrongBox: () => kind === 'android',
        deviceLocked: () => false,
        deviceUnlockPrompt: () => undefined,
        deviceUnlockSplit: (passphrase) => answer(() => split(passphrase)),
        deviceUnlock: (action) =>
            answer(async () => {
                if (action === 'split') return split();
                if (action === 'on') return store.api.storageSetDeviceKey((kept.k1 = fresh()));
                if (action === 'off') return (kept.k1 = kept.k2 = null);
                if (!kept.k1) throw new Error('this device keeps no key that opens the store');
                // `?unlockfail=unlock:stuck` (boot.ts): the fingerprint's prompt fails so; the screen lock alone still opens.
                if (fail && action === 'open-main') throw new Error(fail);
                return store.api.storageUnlockWithKey(kept.k1, action.startsWith('open-main') ? (kept.k2 ?? undefined) : undefined);
            }),
        deviceUnlockDecrypt: () =>
            answer(async () => {
                await store.api.storageDecrypt();
                kept.k1 = kept.k2 = null;
            }),
        deviceUnlockEncrypt: () =>
            answer(async () => {
                const status = await store.api.storageStatus();
                if (status !== 'plaintext' && status !== 'pending-encrypt') {
                    if (kept.k1 && (await store.api.storageInfo()).slots?.includes('device')) return;
                    throw new Error('storage is not plaintext');
                }
                kept.k1 = kept.k2 = null;
                const k1 = fresh();
                await store.api.storageEncryptWithKey(k1);
                kept.k1 = k1;
                await split().catch(() => undefined);
            }),
    };
}
