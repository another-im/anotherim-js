/**
 * Where the saved apps (state/apps.ts) are kept, exactly as the saved GIFs
 * are (gif-shelf.ts): this installation's IndexedDB, one row an app, the
 * .xdc's bytes as a Blob, keyed by their SHA-256. Per installation, not per
 * account. A page with no IndexedDB keeps them in memory for the session.
 * Start over forgets them (`forgetApps`, storage.ts).
 */

/** One saved app as the shelf keeps it. */
export interface AppRecord {
    /** The SHA-256 of its bytes, hex: the same app saved twice is one. */
    id: string;
    /** The manifest's name (libtacky's `webxdc inspect`), else the file's. */
    name: string;
    /** Its file name, for sending it again. */
    file: string;
    /** The icon as a data: URL, '' for none. */
    icon: string;
    /** Its source code address, '' for none. */
    source: string;
    bytes: number;
    /** When it was saved, ms since the epoch. */
    added: number;
    blob: Blob;
}

export interface AppShelf {
    all(): Promise<AppRecord[]>;
    put(r: AppRecord): Promise<void>;
    delete(id: string): Promise<void>;
    clear(): Promise<void>;
}

const DB = 'anotherim-apps';
const STORE = 'apps';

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
export function idbAppShelf(): AppShelf | null {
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
            const rows = (await request((await store('readonly')).getAll())) as AppRecord[];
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
export function memoryAppShelf(): AppShelf {
    const rows = new Map<string, AppRecord>();
    return {
        all: async () => [...rows.values()],
        put: async (r) => void rows.set(r.id, r),
        delete: async (id) => void rows.delete(id),
        clear: async () => rows.clear(),
    };
}

/**
 * Every saved app gone (Start over), when no window has the shelf open;
 * one that has closes it as it is asked to (`onversionchange`). Never
 * waited on: a window that does not close it holds the delete back, not
 * the caller.
 */
export function forgetApps(): void {
    if (typeof indexedDB === 'undefined') return;
    try {
        indexedDB.deleteDatabase(DB);
    } catch {
        // No storage here: nothing kept.
    }
}
