import type { Store } from './store.js';
import { Observable, errorText } from './observable.js';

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
 */
export class StorageControl extends Observable {
    #store: Store;
    #busy = false;
    #error = '';
    #done = 0;
    #total = 0;

    constructor(store: Store) {
        super();
        this.#store = store;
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
