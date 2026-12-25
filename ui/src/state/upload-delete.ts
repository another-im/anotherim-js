import { onAccountRemoved } from './per-account.js';
import { rawReason } from './reason.js';
import type { Store } from './store.js';

/** Where an upload lies, without the scheme and the key. */
export function addressOf(url: string): string {
    return url.replace(/^[a-z]+:\/\//i, '').replace(/#.*$/, '');
}

/** How long until a question nobody answered is asked again, ms; the last for ever. */
const AGAIN_MS = [5_000, 30_000, 120_000, 600_000];

/**
 * Uploads of ours that no message points to, taken off the server again
 * (`file delete_upload`): a draft's copy (state/draft-files.ts) and a tray's
 * early upload that was not sent (state/staging.ts).
 *
 * Only a caller that knows the address was never sent asks. Only the
 * service's own no ends the asking (`refused`). Not connected, no answer in
 * time, a store that is locked: asked again, from this page's memory alone; a
 * page that ends before that leaves the file there. Nobody is told.
 */
export class UploadDeletes {
    #store: Store;
    /** Who waits for an account to be connected, told whether it still is an account. */
    #waiting = new Map<string, Set<(here: boolean) => void>>();
    /** How often each account was connected: whether an answer is of the connection the question went out on. */
    #times = new Map<string, number>();

    constructor(store: Store) {
        this.#store = store;
        store.onConnected((acc) => {
            this.#times.set(acc, (this.#times.get(acc) ?? 0) + 1);
            this.#wake(acc, true);
        });
        onAccountRemoved(store.backend, (acc) => this.#wake(acc, false));
    }

    /** Resolves once the server answered. The first question goes out in the caller's own turn. */
    async ask(acc: string, url: string): Promise<void> {
        const at = url.replace(/#.*$/, '');
        if (!acc || !at) return;
        let unsupported = 0;
        for (let i = 0; ; i++) {
            if (!this.#connected(acc) && !(await this.#wait(acc))) return;
            const times = this.#times.get(acc);
            try {
                await this.#store.api.fileDeleteUpload(acc, at);
                return;
            } catch (err) {
                const why = rawReason(err);
                if (ENDED.test(why)) return;
                if (!this.#connected(acc) || this.#times.get(acc) !== times) continue;
                if (refused(why)) return;
                // Also what a service looked for in vain, for want of an answer, is called.
                if (why === 'unsupported' && ++unsupported > 1) return;
                if (!(await this.#wait(acc, AGAIN_MS[Math.min(i, AGAIN_MS.length - 1)]))) return;
            }
        }
    }

    #connected(acc: string): boolean {
        return this.#store.state.connState[acc] === 'connected';
    }

    /** Until the account is connected anew, or `ms` are over; false once it is no account any more. */
    #wait(acc: string, ms?: number): Promise<boolean> {
        return new Promise((done) => {
            const all = this.#waiting.get(acc) ?? new Set();
            this.#waiting.set(acc, all);
            const go = (here: boolean) => {
                clearTimeout(timer);
                all.delete(go);
                done(here);
            };
            const timer = ms === undefined ? undefined : setTimeout(() => go(true), ms);
            all.add(go);
        });
    }

    #wake(acc: string, here: boolean): void {
        for (const go of [...(this.#waiting.get(acc) ?? [])]) go(here);
    }
}

/** This page's backend is no more. */
const ENDED = /backend not started|the backend stopped|backend stopped before/;

/** The service's no, or a libtacky that cannot ask: not a question left without an answer. */
function refused(why: string): boolean {
    return /^delete refused: (?!remote-server-timeout\b)|^not the address of an upload|unknown method|no such method|not a method/i.test(why);
}

export function uploadDeletes(store: Store): UploadDeletes {
    return store.feature('upload-deletes', (s) => new UploadDeletes(s));
}
