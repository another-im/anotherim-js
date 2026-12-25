import { onAccountRemoved } from './per-account.js';
import type { Store } from './store.js';

/**
 * Uploads of ours that no message points to, taken off the server again
 * (`file delete_upload`): a draft's copy (state/draft-files.ts) and a tray's
 * early upload that was not sent (state/staging.ts).
 *
 * Only a caller that knows the address was never sent asks. Not connected,
 * the question waits for the connection, in this page's memory alone: a page
 * that ends before that leaves the file there. A service that does not offer
 * it, or refuses, is not asked again, and nobody is told.
 */
export class UploadDeletes {
    #store: Store;
    /** Who waits for an account to be connected, told whether it still is an account. */
    #waiting = new Map<string, Array<(here: boolean) => void>>();

    constructor(store: Store) {
        this.#store = store;
        store.onConnected((acc) => this.#wake(acc, true));
        onAccountRemoved(store.backend, (acc) => this.#wake(acc, false));
    }

    /** Resolves once the server answered, whatever it said. */
    async ask(acc: string, url: string): Promise<void> {
        // The address alone: the key after the # is nobody's business.
        const at = url.replace(/#.*$/, '');
        if (!acc || !at) return;
        for (;;) {
            if (!this.#connected(acc) && !(await new Promise<boolean>((go) => this.#waiting.set(acc, [...(this.#waiting.get(acc) ?? []), go])))) return;
            try {
                await this.#store.api.fileDeleteUpload(acc, at);
                return;
            } catch {
                // A no; or the connection went, and then once more.
                if (this.#connected(acc)) return;
            }
        }
    }

    #connected(acc: string): boolean {
        return this.#store.state.connState[acc] === 'connected';
    }

    #wake(acc: string, here: boolean): void {
        const all = this.#waiting.get(acc) ?? [];
        this.#waiting.delete(acc);
        for (const go of all) go(here);
    }
}

export function uploadDeletes(store: Store): UploadDeletes {
    return store.feature('upload-deletes', (s) => new UploadDeletes(s));
}
