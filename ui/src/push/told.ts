/**
 * What the service worker's notices told of while no page looked: a row a
 * push shown, kept until the page has said so to libtacky (state/push-told.ts),
 * so that a message told once does not ring again when the app opens.
 *
 * A database of its own beside the keystore's (`keystore.ts`): a page of an
 * older build, still open as the new worker takes over, opens that one by its
 * version and would be refused after a bump.
 */

/** One push shown for a message (the desktop connector's too, push_told.rs). */
export interface ToldRow {
    /** `acc\nchat\nid`: a push that comes twice is one row. */
    key: string;
    acc: string;
    /** The contact's or the room's bare JID, `room/nick` for a room's private message. */
    chat: string;
    /** The message's archive id, else its own; '' where the push named none. */
    id: string;
    /** The push's time by the server's clock (ms), 0 for none. */
    t: number;
    /** How many messages of the chat the notice said: those of a burst pushed as one are named by nothing else. */
    count: number;
    /** When it was shown (ms). */
    at: number;
}

/** The most rows kept, the oldest going first. */
export const TOLD_MAX = 1000;

/** How long a row is kept for an app that is not opened. */
export const TOLD_KEPT_MS = 30 * 24 * 3600 * 1000;

export function toldRow(acc: string, chat: string, id: string, t: number, count: number, at: number): ToldRow {
    return { key: `${acc}\n${chat}\n${id || `@${t}`}`, acc, chat, id, t, count, at };
}

const STORE = 'told';

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('anotherim-push-told', 1);
        req.onupgradeneeded = () => void req.result.createObjectStore(STORE, { keyPath: 'key' });
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
    try {
        return await new Promise<T | undefined>((resolve, reject) => {
            const t = db.transaction(STORE, mode);
            const req = fn(t.objectStore(STORE));
            t.oncomplete = () => resolve(req ? req.result : undefined);
            t.onerror = t.onabort = () => reject(t.error);
        });
    } finally {
        db.close();
    }
}

export const toldStore = {
    /** The rows, oldest first; the ones past their time or over the bound go. */
    async all(now = Date.now()): Promise<ToldRow[]> {
        const rows = ((await tx('readonly', (s) => s.getAll() as IDBRequest<ToldRow[]>)) ?? []).sort((a, b) => a.at - b.at);
        const fresh = rows.filter((r) => now - r.at < TOLD_KEPT_MS).slice(-TOLD_MAX);
        if (fresh.length < rows.length) await toldStore.drop(rows.filter((r) => !fresh.includes(r)).map((r) => r.key));
        return fresh;
    },
    put: (row: ToldRow): Promise<unknown> => tx('readwrite', (s) => s.put(row)),
    drop: (keys: readonly string[]): Promise<unknown> =>
        tx('readwrite', (s) => {
            for (const k of keys) s.delete(k);
        }),
};
