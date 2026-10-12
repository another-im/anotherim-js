import type { Store } from './store.js';
import { Observable, errorText } from './observable.js';
import { androidCallbacks, androidShell, type AndroidShell } from './android-shell.js';
import { t } from '../i18n/index.js';

/** The Android shell's half of "unlock with this device" (DeviceUnlock.kt), where it has both methods. */
export type DeviceUnlockShell = Required<Pick<AndroidShell, 'deviceUnlockSaved' | 'deviceUnlock'>>;

export function deviceUnlockShell(shell: AndroidShell | null = androidShell()): DeviceUnlockShell | null {
    if (!shell || typeof shell.deviceUnlockSaved !== 'function' || typeof shell.deviceUnlock !== 'function') return null;
    return shell as DeviceUnlockShell;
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

    /** Read the keyring's slots again (`storage info`, answered in every state). */
    async readSlots(): Promise<void> {
        if (!this.#device) return;
        try {
            this.#slots = (await this.#store.api.storageInfo()).slots ?? [];
        } catch {
            this.#slots = [];
        }
        this.changed();
    }

    /** Add the device slot (a new key) or remove it, the passphrase left as it is. */
    async setDeviceUnlock(on: boolean): Promise<void> {
        await this.#act(() => this.#askDevice(on ? 'on' : 'off'));
        await this.readSlots();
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
        try {
            await this.#askDevice('open');
        } catch {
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
    #askDevice(action: 'on' | 'off' | 'open'): Promise<void> {
        const device = this.#device!;
        return new Promise<void>((resolve, reject) => {
            androidCallbacks().__anotherDeviceUnlock = (error) => {
                delete androidCallbacks().__anotherDeviceUnlock;
                if (error) reject(new Error(error));
                else resolve();
            };
            device.deviceUnlock(action);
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
