import { DEFAULTS } from './preferences.js';
import { onStoreOpen, STREAM_LANGUAGE, type Store } from './store.js';
import { isMainWindow } from './windows.js';

/*
 * What a new installation starts with switched off: OTR, Telegram secret
 * chats and Megolm. libtacky has all three on while unset, and that stays so
 * for every installation there is: `0` is written once, before an account is
 * signed in, where the store is known to be new, and nowhere else.
 */

/** By the names libtacky takes from every version on (`matrix_e2e_enabled` is `olm_enabled` since 1.5-rc3, which still takes it). */
export const OFF_WHEN_NEW: readonly string[] = ['otr_enabled', 'mtproto_enabled', 'matrix_e2e_enabled'];

/**
 * What every version since 0.5.2 has written by the end of its first start,
 * account or none: any of them there, and the store has been opened before.
 */
const TRACES: readonly string[] = [STREAM_LANGUAGE, 'windows', 'tags_active'];

export class NewInstallation {
    #store: Store;
    /** Counts the looks and the restores: an answer from before the last of either decides nothing. */
    #round = 0;

    constructor(store: Store) {
        this.#store = store;
        // A backup's word counts, its silence too (on, as such chats may be in it):
        // the page forgets what it knew of the store the backup replaced.
        store.backend.on('storage', 'Imported', () => {
            this.#round++;
            void store.settings.load(Object.keys(DEFAULTS));
        });
    }

    /**
     * Ask whether the store is new, and switch the three off if it is: no
     * account in it, no trace of an earlier start, none of the three ever
     * written. Asked as the store opens, ahead of this page's own first
     * writes, and past its cache. No answer, or half of one, changes nothing.
     */
    async look(): Promise<void> {
        const round = ++this.#round;
        const keys = [...TRACES, ...OFF_WHEN_NEW];
        let had: Record<string, unknown> | null;
        try {
            had = await this.#store.api.wire.setting.get_many<Record<string, unknown> | null>({ keys });
        } catch {
            return;
        }
        if (!had || typeof had !== 'object' || !keys.every((k) => had[k] === '')) return;
        await this.#accountsRead();
        if (round !== this.#round || this.#store.state.accounts.length) return;
        for (const k of OFF_WHEN_NEW) this.#store.settings.set(k, '0');
    }

    /** Once the account list was answered: the store asks for it in the same turn as `look`. */
    #accountsRead(): Promise<void> {
        const { state } = this.#store;
        if (state.accountsKnown) return Promise.resolve();
        return new Promise((done) => {
            const off = this.#store.subscribe(() => {
                if (!this.#store.state.accountsKnown) return;
                off();
                done();
            });
        });
    }
}

export function newInstallation(store: Store): NewInstallation {
    return store.feature('new-installation', (s) => new NewInstallation(s));
}

// The main window alone decides; the others hear `setting <Changed>`.
onStoreOpen((store) => {
    const it = newInstallation(store);
    if (isMainWindow()) void it.look();
});
