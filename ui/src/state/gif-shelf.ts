/**
 * Where builds before the per-account GIFs (state/gifs.ts, synced-shelf.ts)
 * kept saved GIFs: this installation's IndexedDB, one row a GIF, its bytes
 * as a Blob, shared by every account. Read now only to move them into an
 * account (`gifs().migrate`), which deletes each row it moved and the
 * database once it is empty; what a full account refused stays here. Start
 * over forgets it (`forgetGifs`, storage.ts).
 */

/** One saved GIF as the shelf keeps it. */
export interface GifRecord {
    /** The SHA-256 of its bytes, hex: the same GIF saved twice is one. */
    id: string;
    name: string;
    mime: string;
    width?: number;
    height?: number;
    bytes: number;
    /** When it was saved, ms since the epoch. */
    added: number;
    blob: Blob;
}

export interface GifShelf {
    all(): Promise<GifRecord[]>;
    put(r: GifRecord): Promise<void>;
    delete(id: string): Promise<void>;
    clear(): Promise<void>;
}

const DB = 'anotherim-gifs';
const STORE = 'gifs';

function request<T>(req: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

function openDb(closed: () => void): Promise<IDBDatabase> {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'id' });
    };
    return request(req).then((db) => {
        // Another window's Start over deletes the database: let it.
        db.onversionchange = () => (db.close(), closed());
        return db;
    });
}

/** The IndexedDB shelf; null where the page has no IndexedDB. */
export function idbShelf(): GifShelf | null {
    if (typeof indexedDB === 'undefined') return null;
    let db: Promise<IDBDatabase> | null = null;
    const store = async (mode: IDBTransactionMode) => {
        db ??= openDb(() => (db = null)).catch((err: unknown) => {
            db = null;
            throw err;
        });
        return (await db).transaction(STORE, mode).objectStore(STORE);
    };
    return {
        async all() {
            const rows = (await request((await store('readonly')).getAll())) as GifRecord[];
            return rows.filter((r) => r && typeof r.id === 'string' && r.blob instanceof Blob);
        },
        async put(r) {
            await request((await store('readwrite')).put(r));
        },
        async delete(id) {
            await request((await store('readwrite')).delete(id));
        },
        async clear() {
            await request((await store('readwrite')).clear());
        },
    };
}

/** A shelf for this session only. */
export function memoryShelf(): GifShelf {
    const rows = new Map<string, GifRecord>();
    return {
        all: async () => [...rows.values()],
        put: async (r) => void rows.set(r.id, r),
        delete: async (id) => void rows.delete(id),
        clear: async () => rows.clear(),
    };
}

/**
 * Every saved GIF gone (Start over), when no window has the shelf open;
 * one that has closes it as it is asked to (`onversionchange`). Never
 * waited on: a window that does not close it holds the delete back, not
 * the caller.
 */
export function forgetGifs(): void {
    if (typeof indexedDB === 'undefined') return;
    try {
        indexedDB.deleteDatabase(DB);
    } catch {
        // No storage here: nothing kept.
    }
}
