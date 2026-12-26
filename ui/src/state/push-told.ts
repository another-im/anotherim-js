import { noticeKey } from '../push/notice.js';
import { toldStore, type ToldRow } from '../push/told.js';
import { orAfter } from './or-after.js';
import { onAccountRemoved } from './per-account.js';
import { onStoreOpen, type Store } from './store.js';

/*
 * The messages a push alone told the person of -- the browser's service
 * worker, the desktop's push connector, with this page away -- never ring
 * again as the app opens; they stay unread.
 *
 * libtacky keeps what its own `notify` events told, over restarts too. What a
 * push showed it cannot know, so it is told (`notify told`), each message by
 * its id, as the store opens: that is before anything of the archive is
 * here. Not those whose notice still shows ("2 new messages"): libtacky's
 * `<Notify>` for them brings the words, which take that notice's place
 * quietly (`tells`, state/notifications.ts), and is itself remembered.
 *
 * A burst in a chat is pushed as one or two (mod_apush's push_window), the
 * last naming the newest message and counting them all. The ones between
 * nothing names; as many as were counted and not named, stamped up to that
 * push, pass for told here.
 */

/** How long a notice waits for them to be read. */
const READ_MS = 3000;

/** Where the pushes shown are kept, and what shows of them. */
export interface ToldSource {
    rows(): Promise<ToldRow[]>;
    drop(keys: readonly string[]): Promise<unknown>;
    /** Whether the chat's notice (`noticeKey`) is on screen. */
    showing(key: string): Promise<boolean>;
    /** Calls `fn` when a push was shown with the page here. */
    onShown(fn: () => void): void;
}

export class PushTold {
    readonly #store: Store;
    readonly #source: ToldSource;
    /** The pushes known, by the chat's notice key and the message's id. */
    readonly #named = new Map<string, Map<string, ToldRow>>();
    /** Per chat, the newest push and how many it counted that no push named. */
    readonly #counted = new Map<string, { t: number; at: number; left: number }>();
    #open = false;

    constructor(store: Store, source: ToldSource) {
        this.#store = store;
        this.#source = source;
        onStoreOpen((s) => {
            if (s !== store) return;
            this.#open = true;
            void this.read();
        });
        // Now as well: libtacky connects before the page has its store, and what it told meanwhile comes first of all.
        if (!this.#open) void this.read();
        source.onShown(() => void this.read());
        onAccountRemoved(store.backend, (acc) => {
            const gone = [...this.#named.values()].flatMap((ids) => [...ids.values()]).filter((r) => r.acc === acc);
            for (const r of gone) this.#forget(r);
            void source.drop(gone.map((r) => r.key)).catch(() => undefined);
        });
    }

    /** While what the pushes showed is being read: a notice asks `knows` after it. A near server brings the archive sooner than the shell answers. */
    get reading(): Promise<unknown> | null {
        return this.#reading;
    }

    #reading: Promise<unknown> | null = null;

    /** Read what the pushes showed, and tell libtacky of what no longer shows. */
    async read(): Promise<void> {
        const noted = this.#source.rows().then(
            (rows) => {
                for (const r of rows) this.#note(r);
                return rows;
            },
            (err: unknown) => void console.warn('anotherim: what the pushes showed could not be read', err),
        );
        const reading = orAfter(noted, READ_MS, undefined);
        this.#reading = reading;
        void reading.then(() => {
            if (this.#reading === reading) this.#reading = null;
        });
        const rows = await noted;
        if (!rows) return;
        // The messages are closed: a `told` made now is kept nowhere.
        if (!this.#open) return;
        const chats = new Map<string, ToldRow[]>();
        for (const r of rows) {
            const k = `${r.acc}\n${r.chat}`;
            const list = chats.get(k);
            if (list) list.push(r);
            else chats.set(k, [r]);
        }
        await Promise.all([...chats.values()].map((list) => this.#tell(list)));
    }

    async #tell(rows: ToldRow[]): Promise<void> {
        const { acc, chat } = rows[0]!;
        const showing = await this.#source.showing(noticeKey(acc, chat)).catch(() => false);
        if (showing) return;
        const ids = rows.map((r) => r.id).filter((id) => id !== '');
        try {
            if (ids.length) await this.#store.api.wire.notify.told({ acc, chat, ids });
            await this.#source.drop(rows.map((r) => r.key));
        } catch (err) {
            // Kept, for the next start.
            console.warn('anotherim: what a push showed was not taken', err);
        }
    }

    #note(r: ToldRow): void {
        const key = noticeKey(r.acc, r.chat);
        let ids = this.#named.get(key);
        if (!ids) this.#named.set(key, (ids = new Map()));
        if (ids.has(r.id || r.key)) return;
        ids.set(r.id || r.key, r);
        const last = this.#counted.get(key);
        if (r.t <= (last?.t ?? 0)) return;
        // The count is of all since the chat was last read: one that did not grow began again.
        const named = [...ids.values()].filter((x) => x.t <= r.t).length;
        this.#counted.set(key, { t: r.t, at: r.at, left: Math.max(0, r.count - named) });
    }

    #forget(r: ToldRow): void {
        const key = noticeKey(r.acc, r.chat);
        this.#named.get(key)?.delete(r.id || r.key);
        this.#counted.delete(key);
    }

    /**
     * Whether a push told of this message (its `ids`; `at` its stamp, ms, 0
     * not known), so its notice may only take the place of the push's,
     * quietly: asked once a message, as its notice is made.
     */
    knows(acc: string, chat: string, ids: readonly string[], at: number): boolean {
        const key = noticeKey(acc, chat.replace(/\?join$/, ''));
        const named = this.#named.get(key);
        const row = ids.map((id) => named?.get(id)).find((r) => r);
        if (row) {
            // libtacky has told of it now, and remembers.
            void this.#source.drop([row.key]).catch(() => undefined);
            return true;
        }
        const counted = this.#counted.get(key);
        // Its stamp is this computer's clock, which may be behind the server's:
        // no newer than the push by either.
        if (!counted || counted.left <= 0 || !(at > 0) || at > counted.t || at > counted.at) return false;
        counted.left--;
        return true;
    }

    /** The store was started over: nothing kept names its accounts and chats. */
    async forgetAll(): Promise<void> {
        this.#named.clear();
        this.#counted.clear();
        await this.#source.drop((await this.#source.rows()).map((r) => r.key));
    }

    /** Whether the chat's notice is on screen, for the words to take its place. */
    showing(key: string): Promise<boolean> {
        return this.#source.showing(key).catch(() => false);
    }
}

/** The browser's: what `push/sw.ts` keeps in IndexedDB, and the worker's own notices. */
export function browserToldSource(): ToldSource | null {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator) || typeof indexedDB === 'undefined') return null;
    const sw = navigator.serviceWorker;
    return {
        rows: () => toldStore.all(),
        drop: (keys) => toldStore.drop(keys),
        async showing(tag) {
            for (const reg of await sw.getRegistrations()) if ((await reg.getNotifications({ tag })).length) return true;
            return false;
        },
        onShown: (fn) =>
            sw.addEventListener('message', (e: MessageEvent) => {
                if ((e.data as { type?: string } | null)?.type === 'anotherim:push-told') fn();
            }),
    };
}

/** The desktop connector's (push_told.rs); empty where pushes come another way. */
export const tauriToldSource: ToldSource = {
    rows: async () => (await call<ToldRow[] | null>('pushes_told')) ?? [],
    drop: (keys) => call('pushes_told_drop', { keys: [...keys] }),
    showing: (key) => call<boolean>('notice_showing', { key }),
    onShown: (fn) => void import('@tauri-apps/api/event').then(({ listen }) => listen('pushes://told', () => fn())),
};

async function call<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<T>(cmd, args);
}

export function pushTold(store: Store, source: ToldSource | null): PushTold | null {
    return source && store.feature('push-told', (s) => new PushTold(s, source));
}
