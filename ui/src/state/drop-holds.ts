import type { Store } from './store.js';
import { drafts } from './drafts.js';
import { heldOf } from './held-file.js';

/**
 * The dropped files the desktop shell holds for the page by their path
 * (`file-drop.ts` `readDropped`, files.rs `file_dropped_hold`), let go
 * when they leave the page unsent: out of the tray, its draft discarded,
 * on no row waiting for its Retry. The shell's copy then goes
 * (`file_dropped_release`); one sent was moved into the outbox
 * (`adopted`) and is the outbox's. Without this a 700 MB drop taken back
 * out of the tray stayed in the cache for good (the review of r12, M1).
 * A run's copies left over are the shell's to sweep at its next start.
 */
export class DropHolds {
    #store: Store;
    #release: (path: string) => Promise<void>;
    #held = new Set<File>();

    constructor(store: Store, release: (path: string) => Promise<void>) {
        this.#store = store;
        this.#release = release;
        store.subscribe(() => this.settle());
        drafts(store).subscribe(() => this.settle());
    }

    /** Files just put in a tray: the held ones among them are watched. */
    add(files: readonly File[]): void {
        for (const f of files) if (heldOf(f)) this.#held.add(f);
    }

    /** Let go of each held file that left the page unsent. */
    settle(): void {
        if (!this.#held.size) return;
        const d = drafts(this.#store);
        for (const f of [...this.#held]) {
            const h = heldOf(f)!;
            if (h.adopted) {
                this.#held.delete(f);
                continue;
            }
            if (d.holds(f) || this.#store.holdsUpload(f)) continue;
            this.#held.delete(f);
            void this.#release(h.path).catch((err: unknown) => console.warn('anotherim: a held drop could not be let go', h.path, err));
        }
    }
}

/** The store's one `DropHolds`, releasing through `release`. */
export function dropHolds(store: Store, release: (path: string) => Promise<void>): DropHolds {
    return store.feature('drop-holds', (s) => new DropHolds(s, release));
}
