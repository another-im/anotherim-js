import { afterPaint } from './after-paint.js';
import type { Store } from './store.js';

/**
 * The page's first picture of the chats, drawn once, whole (the owner's
 * calm reopen, 2026-12-17). A page that opens on what libtacky has stored
 * -- every start, and on Android every unlock after the lock's reload
 * (state/device-lock.ts) -- used to draw the list as "No conversations
 * yet." until the account's `chatlist get` answered, then the rows, then,
 * with a chat kept from the lock, that chat over the list, empty with
 * "Loading" until its page came. Each was a picture of its own, and the
 * whole reopen jumped.
 *
 * So the shell keeps its start screen (views/welcome.ts, phase `boot`) over
 * the panes, which lay out beneath it meanwhile, until
 *
 * - the account in front's chat list is in (`chatsListed`), and
 * - the chat being opened again (`reopening`: the lock's kept chat) is
 *   open with its first page in;
 *
 * and then one frame more, so the feed has been put at its place. Never
 * longer than FIRST_PAINT_HOLD_MS from the moment the messages are open
 * (a backend that does not answer leaves the shell as it would have
 * been), and once: what changes after the first picture is drawn as it
 * comes. A locked store is the gate's, a store with no account the
 * welcome's, and neither waits for this.
 */
export const FIRST_PAINT_HOLD_MS = 2000;

export class FirstPaint {
    #store: Store;
    #held = true;
    #releasing = false;
    #reopen: { acc: string; jid: string } | null = null;
    #timer: ReturnType<typeof setTimeout> | undefined;
    #listeners = new Set<() => void>();
    #offs: Array<() => void> = [];

    constructor(store: Store) {
        this.#store = store;
        this.#offs.push(
            store.subscribe(() => this.#check()),
            store.history.subscribe(() => this.#check()),
        );
        this.#check();
    }

    /** Whether the shell still holds its first picture back. */
    get held(): boolean {
        return this.#held;
    }

    /** Hear the hold end (once). */
    subscribe(fn: () => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /** The first picture is the chat `jid` of `acc`, being opened again (state/device-lock.ts reopenLockChat). */
    reopening(acc: string, jid: string): void {
        if (!this.#held) return;
        this.#reopen = { acc, jid };
        this.#check();
    }

    #ready(): boolean {
        const s = this.#store.state;
        if (!s.accounts.length) return true;
        if (s.activeAccount && !s.chatsListed.includes(s.activeAccount)) return false;
        if (!this.#reopen) return true;
        // The chat opened, the kept one or one a notice's tap opened instead.
        const h = this.#store.history.state;
        if (!s.openChat) return false;
        const history = this.#store.history;
        if (h.chat !== s.openChat || history.inflight('init') || history.inflight('goto')) return false;
        // Its first page in: rows, or none to come (an empty chat, a failure, a page waiting for the network).
        return h.messages.length > 0 || h.olderExhausted || !!h.loadError || !!h.offlineWait;
    }

    #check(): void {
        if (!this.#held || this.#releasing) return;
        const s = this.#store.state;
        // The gate's or the start screen's own: nothing of the chats is drawn yet.
        if (s.fatal) return this.#release();
        if (s.storageBlocked || !s.accountsKnown) return;
        this.#timer ??= setTimeout(() => this.#release(), FIRST_PAINT_HOLD_MS);
        if (!this.#ready()) return;
        this.#releasing = true;
        // One frame for the panes beneath to lay out and the feed to take its place.
        void Promise.race([afterPaint(), new Promise<void>((r) => setTimeout(r, 120))]).then(() => this.#release());
    }

    #release(): void {
        if (!this.#held) return;
        this.#held = false;
        clearTimeout(this.#timer);
        for (const off of this.#offs.splice(0)) off();
        for (const fn of [...this.#listeners]) fn();
        this.#listeners.clear();
    }
}

/** The store's first paint (one per store). */
export function firstPaint(store: Store): FirstPaint {
    return store.feature('first-paint', (s) => new FirstPaint(s));
}
