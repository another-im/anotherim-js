import { Observable } from './observable.js';
import type { Store } from './store.js';

/**
 * "Hide my IP address from contacts" (libtacky 1.2.13's installation setting
 * `ice_relay_only`), Settings, Privacy: calls and direct files go only
 * through a TURN relay of the account's server, so no contact learns this
 * device's address; a call where the server has no relay fails rather than
 * go direct. Whether each online account's server lists a TURN service
 * (XEP-0215, `extdisco fetch`) is asked when Settings draws the row, never
 * on its own, so the row can say when the switch would leave calls dead.
 */
export const ICE_RELAY_ONLY = 'ice_relay_only';

/** Whether the switch is on (unset is off). */
export function relayOnly(settings: { get(key: string, dflt?: string): string }): boolean {
    return settings.get(ICE_RELAY_ONLY, '0') === '1';
}

/** Whether a list of ICE server URLs, as `extdisco fetch` answers it, holds a TURN service. */
export function hasTurn(reply: unknown): boolean {
    const urls = Array.isArray(reply)
        ? reply.map(String)
        : typeof reply === 'string'
          ? reply.split(/\s+/).map((u) => u.replace(/^\{|\}$/g, ''))
          : [];
    return urls.some((u) => /^turns?:/.test(u));
}

/** What the online accounts' servers offer: every one a relay, some, none, or not known yet. */
export type RelayCover = 'all' | 'some' | 'none' | 'unknown';

export class RelayAvailability extends Observable {
    #store: Store;
    #turn = new Map<string, boolean>();
    #asking = new Set<string>();

    constructor(store: Store) {
        super();
        this.#store = store;
    }

    #online(): string[] {
        const s = this.#store.state;
        return s.accounts.filter((a) => s.connState[a] === 'connected');
    }

    /** Ask each online account's server for its services, once. */
    ensure(): void {
        for (const acc of this.#online()) {
            if (this.#turn.has(acc) || this.#asking.has(acc)) continue;
            this.#asking.add(acc);
            void this.#store.backend
                .request<unknown>('extdisco', 'fetch', { acc })
                .then((reply) => this.#turn.set(acc, hasTurn(reply)))
                // A server that answers nothing lists no relay.
                .catch(() => this.#turn.set(acc, false))
                .finally(() => {
                    this.#asking.delete(acc);
                    this.changed();
                });
        }
    }

    cover(): RelayCover {
        const online = this.#online();
        if (!online.length || online.some((a) => !this.#turn.has(a))) return 'unknown';
        const n = online.filter((a) => this.#turn.get(a)).length;
        return n === online.length ? 'all' : n === 0 ? 'none' : 'some';
    }
}

export function relayAvailability(store: Store): RelayAvailability {
    return store.feature('relay-availability', (s) => new RelayAvailability(s));
}
