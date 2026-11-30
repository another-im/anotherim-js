import type { MamDefault, MamPrefs } from '../protocol/generated/api.js';
import { t } from '../i18n/index.js';
import { Observable } from './observable.js';
import { reason } from './reason.js';
import type { Store } from './store.js';

/**
 * "Keep history on the server" (XEP-0441 MAM Preferences, libtacky's `mam
 * prefs` and `mam set_prefs`), Settings, Privacy: whether each
 * account's server archives its messages at all. Off is the archive's
 * default `never` (the lists passed back as they are), so other devices and a new
 * sign-in cannot catch up on what they missed; on is `always`. What is in
 * the archive already stays.
 *
 * One switch for every account that is online and whose server lets the
 * preferences be set; asked when Settings draws it, never on its own.
 */
export class ServerHistory extends Observable {
    #store: Store;
    #prefs = new Map<string, MamPrefs>();
    #asking = new Set<string>();
    /** Accounts whose archive (or libtacky) cannot be configured. */
    #missing = new Set<string>();

    constructor(store: Store) {
        super();
        this.#store = store;
    }

    /** The online accounts whose archive answered its preferences. */
    accounts(): string[] {
        const s = this.#store.state;
        return s.accounts.filter((a) => s.connState[a] === 'connected' && this.#prefs.has(a));
    }

    /** Ask each online account's archive, once. */
    ensure(): void {
        const s = this.#store.state;
        for (const acc of s.accounts) {
            if (s.connState[acc] !== 'connected' || this.#prefs.has(acc) || this.#asking.has(acc) || this.#missing.has(acc)) continue;
            this.#asking.add(acc);
            void this.#store.backend
                .request<MamPrefs>('mam', 'prefs', { acc })
                .then((p) => {
                    if (p && typeof p === 'object') this.#prefs.set(acc, norm(p));
                    this.changed();
                })
                .catch(() => {
                    // Not implemented here, or the server's feature-not-implemented.
                    this.#missing.add(acc);
                })
                .finally(() => this.#asking.delete(acc));
        }
    }

    /** Whether the switch is on: every account it covers archives. */
    keeps(): boolean {
        return this.accounts().every((a) => this.#prefs.get(a)!.default !== 'never');
    }

    /** Whether this one account's archive keeps its messages; null while it is offline or its archive cannot be set. */
    keepsFor(acc: string): boolean | null {
        return this.accounts().includes(acc) ? this.#prefs.get(acc)!.default !== 'never' : null;
    }

    /** Turn one account's archive on or off. */
    setKeepFor(acc: string, on: boolean): Promise<void> {
        return this.#set(this.accounts().filter((a) => a === acc), on);
    }

    /** Turn the archive on or off for every account the switch covers. */
    setKeep(on: boolean): Promise<void> {
        return this.#set(this.accounts(), on);
    }

    async #set(accounts: string[], on: boolean): Promise<void> {
        const failed: string[] = [];
        await Promise.all(
            accounts.map(async (acc) => {
                const now = this.#prefs.get(acc)!;
                if ((now.default !== 'never') === on) return;
                const want: MamDefault = on ? 'always' : 'never';
                this.#prefs.set(acc, { ...now, default: want });
                this.changed();
                try {
                    const got = await this.#store.backend.request<MamPrefs>('mam', 'set_prefs', {
                        acc,
                        default: want,
                        always: now.always,
                        never: now.never,
                    });
                    this.#prefs.set(acc, got && typeof got === 'object' ? norm(got) : { ...now, default: want });
                } catch (err) {
                    this.#prefs.set(acc, now);
                    failed.push(reason(err));
                }
                this.changed();
            }),
        );
        if (failed.length) this.#store.ui.toast(t('Could not change the server’s history: {reason}', { reason: failed[0]! }), 5000);
    }
}

function norm(p: Partial<MamPrefs>): MamPrefs {
    const d = p.default;
    return {
        default: d === 'never' || d === 'roster' ? d : 'always',
        always: Array.isArray(p.always) ? p.always.map(String) : [],
        never: Array.isArray(p.never) ? p.never.map(String) : [],
    };
}

export function serverHistory(store: Store): ServerHistory {
    return store.feature('server-history', (s) => new ServerHistory(s));
}
