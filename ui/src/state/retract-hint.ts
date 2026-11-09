import { Observable } from './observable.js';
import type { Store } from './store.js';

/**
 * "Let the server delete retracted messages" (Settings, Privacy; the user,
 * 2026-11-09, interop #9 S14): libtacky 1.2.4's account setting
 * `retract_hint`. On (unset, the default), a retraction in an OMEMO 2 chat
 * carries a bare `<retract id/>` beside the sealed one, so the server's
 * archive deletes the original; off, nothing of the retraction leaves the
 * encryption and the archive keeps the encrypted original. Per account,
 * read at each retraction, not synced between devices.
 */
export const RETRACT_HINT = 'retract_hint';

export class RetractHint extends Observable {
    #store: Store;
    #values = new Map<string, string>();
    #asking = new Set<string>();

    constructor(store: Store) {
        super();
        this.#store = store;
        // Another window, or a host, wrote it: the account's <Changed>.
        for (const name of ['Changed', '<Changed>'])
            store.backend.on('setting', name, (args) => {
                const acc = typeof args.acc === 'string' ? args.acc : '';
                if (!acc || args.key !== RETRACT_HINT) return;
                this.#values.set(acc, String(args.value ?? ''));
                this.changed();
            });
    }

    /** Read each account's setting, once. */
    ensure(): void {
        for (const acc of this.#store.state.accounts) {
            if (this.#values.has(acc) || this.#asking.has(acc)) continue;
            this.#asking.add(acc);
            void this.#store.api.wire.setting
                .get<string>({ acc, key: RETRACT_HINT })
                .then((v) => {
                    if (!this.#values.has(acc)) this.#values.set(acc, String(v ?? ''));
                    this.changed();
                })
                .catch(() => undefined)
                .finally(() => this.#asking.delete(acc));
        }
    }

    /** Whether the account sends the server its hint (unset is on). */
    on(acc: string): boolean {
        return this.#values.get(acc) !== '0';
    }

    set(acc: string, on: boolean): void {
        const value = on ? '1' : '0';
        this.#values.set(acc, value);
        this.#store.api.wire.setting.set({ acc, key: RETRACT_HINT, value });
        this.changed();
    }
}

export function retractHint(store: Store): RetractHint {
    return store.feature('retract-hint', (s) => new RetractHint(s));
}
