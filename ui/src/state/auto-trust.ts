import { Observable } from './observable.js';
import type { Store } from './store.js';

/**
 * "Automatic trust" (Settings, Privacy and security, per account): libtacky's
 * `omemo auto_trust`, XEP-0450 trust messages over OMEMO 2. On (the engine's
 * default since libtacky 1.4.0-rc2), a device the user verifies is told to
 * their verified contacts and own devices, and theirs to us, so a contact
 * who verified us need not verify our new device again. Kept in the
 * account's store, not synced between devices.
 */
export class AutoTrust extends Observable {
    #store: Store;
    #values = new Map<string, boolean>();
    #asking = new Set<string>();

    constructor(store: Store) {
        super();
        this.#store = store;
    }

    /** Read each account's switch, once. */
    ensure(): void {
        for (const acc of this.#store.state.accounts) {
            if (this.#values.has(acc) || this.#asking.has(acc)) continue;
            this.#asking.add(acc);
            void this.#store.api.wire.omemo
                .auto_trust<unknown>({ acc })
                .then((v) => {
                    if (!this.#values.has(acc)) this.#values.set(acc, v === true || v === 1 || v === '1' || v === 'true');
                    this.changed();
                })
                .catch(() => undefined)
                .finally(() => this.#asking.delete(acc));
        }
    }

    /** Whether the account's automatic trust is on (on until read, as the engine's default). */
    on(acc: string): boolean {
        return this.#values.get(acc) ?? true;
    }

    set(acc: string, on: boolean): void {
        this.#values.set(acc, on);
        this.#store.api.wire.tell.omemo.set_auto_trust({ acc, enabled: on ? 1 : 0 });
        this.changed();
    }
}

export function autoTrust(store: Store): AutoTrust {
    return store.feature('auto-trust', (s) => new AutoTrust(s));
}
