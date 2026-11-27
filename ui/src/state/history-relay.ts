import { type Store } from './store.js';
import { Observable } from './observable.js';
import { dropAccount, onAccountRemoved } from './per-account.js';

/** libtacky's per-account setting: "0" off, anything else (unset too) on. */
const KEY = 'history_relay';

/**
 * Whether an account's devices hand each other the messages one of them
 * could not read (libtacky's `historyrelay`): a device the user verified
 * asks, and is answered, without a question. The switch on the account
 * page; on unless turned off, and off for both the asking and the
 * answering of this device.
 */
export class HistoryRelay extends Observable {
    #store: Store;
    /** acc -> on; absent until read. */
    #on = new Map<string, boolean>();
    #asked = new Set<string>();

    constructor(store: Store) {
        super();
        this.#store = store;
        onAccountRemoved(store.backend, (acc) => {
            if (dropAccount(acc, this.#on, this.#asked)) this.changed();
        });
    }

    /** `null` until the setting was read; the read starts here. */
    on(acc: string): boolean | null {
        if (!this.#asked.has(acc)) {
            this.#asked.add(acc);
            this.#store.backend.request<string>('setting', 'get', { acc, key: KEY }).then(
                (v) => this.#put(acc, v !== '0'),
                () => this.#asked.delete(acc),
            );
        }
        return this.#on.get(acc) ?? null;
    }

    set(acc: string, on: boolean): void {
        this.#asked.add(acc);
        this.#put(acc, on);
        this.#store.backend.notify('setting', 'set', { acc, key: KEY, value: on ? '1' : '0' });
        // Turned on: what this device lacks is asked for now, not at the next catch-up.
        if (on) void this.#store.backend.request('historyrelay', 'ask', { acc }).catch(() => undefined);
    }

    #put(acc: string, on: boolean): void {
        if (this.#on.get(acc) === on) return;
        this.#on.set(acc, on);
        this.changed();
    }
}

export function historyRelay(store: Store): HistoryRelay {
    return store.feature('history-relay', (s) => new HistoryRelay(s));
}
