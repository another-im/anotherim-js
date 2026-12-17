import type { ThreadRow } from '../protocol/model.js';
import type { Store } from './store.js';

/*
 * The open chat's threads as the timeline needs them: their ids, counts and
 * newest stamps (`message threads` with `light`), for the footers
 * (state/threads.ts) and for whether a room offers its threads view
 * (state/room-threads.ts). One request for both, sent once the chat just
 * opened is on screen: libtacky answers one request at a time, so a list
 * asked for before the chat's page held that page back by the list's time.
 */

/** How long requests made close together wait to be one. */
const COALESCE_MS = 20;

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** How long a burst of thread events waits before the list is asked again, and at most from its first event. */
const SOON_MS = 250;
const SOON_MAX_MS = 1000;

/** Runs `run` once the pokes pause for SOON_MS, and at the latest SOON_MAX_MS after the first one held back. */
export class Soon {
    #run: () => void;
    #timer: ReturnType<typeof setTimeout> | undefined;
    #first = 0;

    constructor(run: () => void) {
        this.#run = run;
    }

    poke(): void {
        clearTimeout(this.#timer);
        const now = Date.now();
        if (!this.#first) this.#first = now;
        this.#timer = setTimeout(
            () => {
                this.#first = 0;
                this.#run();
            },
            Math.max(0, Math.min(SOON_MS, this.#first + SOON_MAX_MS - now)),
        );
    }
}

export class ThreadList {
    #store: Store;
    /** Asked for and not sent yet, and sent and not answered, by chat. */
    #due = new Map<string, Promise<ThreadRow[] | null>>();
    #out = new Map<string, Promise<unknown>>();

    constructor(store: Store) {
        this.#store = store;
    }

    /** The chat's light list, as it is after this call; null when the chat was left before it was sent. */
    ask(acc: string, jid: string): Promise<ThreadRow[] | null> {
        const k = `${acc}\n${jid}`;
        const due = this.#due.get(k);
        if (due) return due;
        const p = this.#send(k, acc, jid);
        this.#due.set(k, p);
        return p;
    }

    /** Asked for and not sent yet: what it answers has all that happened up to now. */
    waiting(acc: string, jid: string): boolean {
        return this.#due.has(`${acc}\n${jid}`);
    }

    async #send(k: string, acc: string, jid: string): Promise<ThreadRow[] | null> {
        await this.#store.afterOpen(acc, jid);
        await wait(COALESCE_MS);
        // What is out was read before whatever asked for this one.
        await this.#out.get(k)?.catch(() => undefined);
        this.#due.delete(k);
        const s = this.#store.state;
        if (s.activeAccount !== acc || s.openChat !== jid) return null;
        const out = this.#store.api.messageThreads(acc, jid, { light: true });
        this.#out.set(k, out);
        try {
            const rows = await out;
            return Array.isArray(rows) ? rows : [];
        } finally {
            if (this.#out.get(k) === out) this.#out.delete(k);
        }
    }
}

/** The store's one `ThreadList`. */
export function threadList(store: Store): ThreadList {
    return store.feature('thread-list', (s) => new ThreadList(s));
}
