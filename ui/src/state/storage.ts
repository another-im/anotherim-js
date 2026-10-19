import type { Store } from './store.js';
import { Observable, errorText } from './observable.js';
import { androidCallbacks, androidShell, type AndroidShell, type DeviceUnlockAction } from './android-shell.js';
import type { StorageInfoReply } from '../protocol/generated/api.js';
import { appLock } from './app-lock.js';
import { t } from '../i18n/index.js';

/** The Android shell's half of "unlock with this device" (DeviceUnlock.kt, PresenceUnlock.kt). */
export type DeviceUnlockShell = Pick<
    AndroidShell,
    'deviceUnlockSaved' | 'deviceUnlock' | 'deviceUnlockSplit' | 'deviceUnlockPrompt' | 'deviceUnlockHardware' | 'deviceLocked'
>;

/**
 * Whether a prompt's answer was the person backing out rather than a
 * failure. Exactly the word (the review of 2026-10-20, finding 13): the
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
 * (`mainFailureText`): `failed` (refused, broken), `gone` (no key kept
 * here any more), or '' (it did, or the person cancelled).
 */
export type MainFailure = '' | 'failed' | 'gone';

/**
 * The gate's split-vault step (the design of 2026-10-20): '' none; `migrate`
 * an unsplit store this device opened, held behind the gate until the
 * presence key splits it; `phrase` the one-time request for the recovery
 * key, for a store split without it.
 */
export type TierStep = '' | 'migrate' | 'phrase';

/** The Android shell's half of it; null in a browser and on the desktop. */
export function deviceUnlockShell(shell: AndroidShell | null = androidShell()): DeviceUnlockShell | null {
    return shell;
}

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
 * The split vault (the design of 2026-10-20): the store has two tiers,
 * accounts.db (the credentials a call needs, under the device key K1, which
 * opens without anybody) and every account's messages (under their own key,
 * opened by the passphrase or by the presence key K2, which the platform
 * releases only to the person). `storage status` says `call` while only the
 * first is open; the gate stays up then (`storageGating`), and calls ring.
 * Here: the Android half of it (the shell's `open-main` and `split`, with
 * the prompt's words set first), the gate's hold over an unsplit store it is
 * splitting, and the one-time recovery key request after a split made
 * without the passphrase. The desktop half is state/desktop-key.ts.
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
    /** A call was answered over the lock screen and the page has not been hidden since (an older shell without `deviceLocked`). */
    #overLockSeen = false;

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

    /** Whether this shell can keep a device key at all: the Android app. */
    get deviceAvailable(): boolean {
        return this.#device !== null;
    }

    /** The shell keeps a key and the store has the slot it opens; a key left from a decrypted store is not on. */
    get deviceOn(): boolean {
        return !!this.#device?.deviceUnlockSaved() && !!this.#slots?.includes('device');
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
     * such field. Only then is an unsplit store held and split (the review
     * of 2026-10-20, finding 5): an older backend read as "unsplit" would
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
     * A split store whose recovery key opens accounts.db but not yet the
     * messages: split by the presence key alone, at the first start after
     * the update. Until the person enters it once, losing this device's key
     * loses the messages, so the gate asks and Preferences keeps saying so.
     */
    get phraseMissing(): boolean {
        return this.split && this.slots.includes('passphrase') && !this.mainSlots.includes('passphrase');
    }

    /** The shell has the presence key's actions (a shell from before the split has not). */
    get deviceTiers(): boolean {
        const d = this.#device;
        return !!d && typeof d.deviceUnlockSplit === 'function' && typeof d.deviceUnlockPrompt === 'function';
    }

    /**
     * Whether the shell's presence key is held to the screen lock by
     * hardware; null where it cannot say. Asked once and kept (the review
     * of 2026-10-20, finding 15: it was asked at every draw), and asked
     * again after `on` and `split`, which may have made the key. False
     * means the shell shows no prompt for the presence key at all.
     */
    get deviceHardware(): boolean | null {
        if (this.#hardware === undefined) this.#hardware = this.#askHardware();
        return this.#hardware;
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
     * splits while it is (the review of 2026-10-20, finding 3). The shell's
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

    /** Why the presence key did not open the messages; the gate then asks for the recovery key. */
    get mainError(): string {
        return this.mainFailureText(this.#mainFailure);
    }

    /** The same as a word. */
    get mainFailure(): MainFailure {
        return this.#mainFailure;
    }

    /**
     * A presence key's failure in words. Not "enter your recovery key"
     * while the recovery key does not open the messages yet (the review of
     * 2026-10-20, finding 15: a store split by the presence key alone, whose
     * main keyring has no passphrase slot): it could not.
     */
    mainFailureText(failure: MainFailure): string {
        if (!failure) return '';
        if (this.phraseMissing) {
            return failure === 'gone'
                ? t('This device no longer has the key that opens your messages.')
                : t('This device could not open your messages. Try again.');
        }
        return failure === 'gone'
            ? t('This device no longer has the key that opens your messages. Enter your recovery key.')
            : t('This device could not open your messages. Enter your recovery key.');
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
    }

    /**
     * Keep the gate up over the store until `release` (Store.holdStorageGate):
     * taken before an unsplit store is opened by this device's key, so the
     * split runs before any chat is drawn.
     */
    hold(): void {
        if (this.#release) return;
        this.#release = this.#store.holdStorageGate();
        this.#step = 'migrate';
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

    /**
     * The split is done: read the keyring and either let the gate go or ask
     * for the recovery key once, when the main tier has no passphrase slot
     * and the call tier has one to check it against.
     */
    async afterSplit(): Promise<void> {
        await this.readSlots();
        if (this.phraseMissing) {
            this.#release ??= this.#store.holdStorageGate();
            this.#step = 'phrase';
            this.changed();
        } else {
            this.release();
        }
    }

    /** The recovery key, once: the main tier's passphrase slot. Lets the gate go when it took. */
    async addRecoveryPhrase(passphrase: string): Promise<boolean> {
        await this.#act(() => this.#store.api.storageSetPassphrase(passphrase));
        if (this.#error) return false;
        await this.readSlots();
        if (this.#step === 'phrase') this.release();
        return true;
    }

    /** "Later": the gate goes; Preferences keeps the reminder. */
    recoveryLater(): void {
        this.#error = '';
        this.release();
    }

    /** The messages opened with the recovery key, from `call`. */
    unlockMain(passphrase: string): Promise<void> {
        return this.#act(() => this.#store.api.storageUnlockMain({ passphrase }));
    }

    /** Add the device slot (a new key) or remove it, the passphrase left as it is. */
    async setDeviceUnlock(on: boolean): Promise<void> {
        // Never off while the device slot is the only way into the messages
        // (the review of 2026-10-20, finding 11); Preferences disables the
        // switch and says why, this is the backstop.
        if (!on && this.phraseMissing) return;
        // On a split store the shell prompts for the presence key as well.
        if (on) this.setDevicePrompt();
        await this.#act(() => this.#askDevice(on ? 'on' : 'off'));
        // `on` may have made the presence key: hardware is asked again.
        this.#hardware = undefined;
        await this.readSlots();
    }

    /**
     * The presence key made again after the recovery key opened a split
     * store (the review of 2026-10-20, finding 6): the shell's `on` writes
     * K1 and a new K2 into both device slots, one prompt. Only where the
     * shell keeps a device key already; quiet, logged when it fails.
     */
    async healDevice(): Promise<boolean> {
        const d = this.#device;
        if (!d || !this.deviceTiers || !d.deviceUnlockSaved() || this.overLockScreen) return false;
        this.setDevicePrompt();
        try {
            await this.#askDevice('on');
        } catch (err) {
            console.warn('anotherim: the presence key was not made again; the recovery key still opens the messages', errorText(err));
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
     * anything else is said, and the gate offers the recovery key.
     */
    async unlockMainWithDevice(): Promise<boolean> {
        if (!this.deviceTiers || this.#mainTrying) return false;
        this.#mainTrying = true;
        this.#mainFailure = '';
        this.changed();
        this.setDevicePrompt();
        // Marked before the shell is asked (the review of 2026-10-20,
        // finding 1): libtacky's `<Unlocked>` reaches the page before the
        // bridge answers, and the store opening would put the app lock's own
        // prompt up. Only where the shell prompts at all (finding 4).
        const prompted = this.deviceHardware === true;
        const lock = appLock(this.#store);
        if (prompted) lock.expectGrant();
        try {
            await this.#askDevice('open-main');
        } catch (err) {
            lock.dropGrant();
            this.#mainTrying = false;
            const why = errorText(err);
            if (!cancelled(why)) {
                console.warn('anotherim: the presence key did not open the messages', why);
                this.#mainFailure = 'failed';
            }
            this.changed();
            return false;
        }
        if (prompted) lock.grantFromStore();
        await this.#store.recheckStorage().catch(() => undefined);
        this.#mainTrying = false;
        this.changed();
        return true;
    }

    /**
     * Split the open, unsplit store with the shell's presence key (`split`,
     * or `deviceUnlockSplit` with the passphrase as the main keyring's
     * passphrase slot too), then let the gate go or ask for the recovery key.
     * A cancel keeps the gate held for Unlock to ask again; a failure lets
     * the person in on the unsplit store, which is tried again next start.
     */
    async splitWithDevice(passphrase = ''): Promise<boolean> {
        if (!this.deviceTiers || this.#mainTrying) return false;
        this.#mainTrying = true;
        this.#mainFailure = '';
        this.changed();
        this.setDevicePrompt();
        const prompted = this.deviceHardware === true;
        const lock = appLock(this.#store);
        if (prompted) lock.expectGrant();
        try {
            await (passphrase ? this.#askDeviceSplit(passphrase) : this.#askDevice('split'));
        } catch (err) {
            lock.dropGrant();
            this.#mainTrying = false;
            const why = errorText(err);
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
        if (prompted) lock.grantFromStore();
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
    async unlockWithDevice(): Promise<boolean> {
        const device = this.#device;
        if (!device || this.#deviceTried || !device.deviceUnlockSaved()) return false;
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
        // Not from a libtacky that does not say `split` (finding 5), and not
        // over the lock screen (finding 3): the presence key cannot be had
        // there, so the store opens as before, under the app lock the call
        // forces, and is split at a later start.
        if (this.deviceTiers && this.splitKnown && !this.split && !this.overLockScreen) this.hold();
        try {
            await this.#askDevice('open');
        } catch {
            this.release();
            this.#deviceTrying = false;
            this.#error = t('This device could not open the store. Enter your passphrase.');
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

    #answered(ask: () => void): Promise<void> {
        return new Promise<void>((resolve, reject) => {
            androidCallbacks().__anotherDeviceUnlock = (error) => {
                delete androidCallbacks().__anotherDeviceUnlock;
                if (error) reject(new Error(error));
                else resolve();
            };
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

    requestEncrypt(): Promise<void> {
        return this.#act(() => this.#store.api.storageRequestEncrypt());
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
            this.#error = errorText(err);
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

export function storageControl(store: Store): StorageControl {
    return store.feature('storage', (s) => new StorageControl(s));
}
