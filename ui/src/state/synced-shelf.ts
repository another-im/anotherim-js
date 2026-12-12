import type { Store } from './store.js';
import { Observable, errorText } from './observable.js';
import type { SyncStore } from './sync.js';
import { onAccountRemoved } from './per-account.js';
import type { SyncStatus } from '../protocol/generated/api.js';
import { HttpError, httpGet } from '../protocol/http.js';
import { decryptMedia, isAesgcmUrl, parseAesgcmUrl } from '../protocol/media.js';
import { toBase64 } from '../protocol/bytes.js';
import { writeFile } from '../protocol/transport.js';

/*
 * What the user saved for an account -- GIFs (state/gifs.ts) and apps
 * (state/apps.ts) -- kept so it follows the account to its other devices
 * (DESIGN §5 of webapps-1212; libtacky docs/protocol/sync-0.md §7.1):
 *
 * - The list is the account's sync store, namespace `shared`, one entry an
 *   item: `gif/<sha256>` or `app/<sha256>`, the hex SHA-256 of the plain
 *   bytes, its value the kind's JSON with `added` (seconds) and `url`, an
 *   aesgcm:// link to the bytes on the account's upload service under a
 *   key of their own. Merged by the store (per key, last writer wins);
 *   removing is `sync delete`, a tombstone.
 * - The bytes are fetched the first time the sheet shows an item this
 *   device has not got, checked against the hash (other bytes are not kept:
 *   the item is "Not available"), and kept in this device's cache
 *   (IndexedDB, per account: `acc|sha256`). A cache row whose entry is gone
 *   goes too.
 * - Saving uploads the bytes encrypted under a fresh key, then writes the
 *   entry. Without OMEMO the store stays on this device (`sync status`
 *   `local`): the entry is written with no url and nothing goes up.
 * - A url the server no longer has (404) is cleared from the entry by the
 *   device that found it so ("" = no copy on the server); a device that
 *   holds the bytes uploads them again when its sheet shows the item and
 *   writes the new url. An item whose bytes are nowhere stays greyed.
 * - No silent eviction (the owner, 2026-12-12): a save past the kind's
 *   bounds (count, bytes), a store refusing the write (`TACKY SYNC FULL`,
 *   the server's resource-constraint) or a refused kept upload is not
 *   saved -- `ShelfFull`, which the views say as "Storage full". Uploads
 *   ask the server to keep them (`file upload -keep 1`, upload-keep/0).
 * - `TACKY SYNC FULL` (or a store whose `sync status` says the entry would
 *   not fit): nothing is uploaded, nothing kept, `ShelfFull` thrown.
 *
 * Nothing here asks any server for anything the user did not save.
 */

/** What every entry has; a kind adds its own fields. */
export interface ShelfEntry {
    name: string;
    size: number;
    /** When it was saved, seconds since the epoch. */
    added: number;
    /** The aesgcm:// link to the bytes; '' when the server has no copy. */
    url: string;
}

/** One kind of item on the shelf. */
export interface ShelfKind<E extends ShelfEntry> {
    /** `gif` or `app`: the keys' prefix (`gif/`) and the cache's store. */
    kind: 'gif' | 'app';
    /** How many may be kept; a save past it is refused (`ShelfFull`). */
    max: number;
    /** The most bytes all of them may take together (apps); a save past it is refused. */
    maxBytes?: number;
    /** An entry's value as the kind writes it, or null for one that is not (left out of the list). */
    parse(v: unknown): E | null;
    /** The value written: exactly the kind's fields. */
    write(e: E): Record<string, string | number>;
    /** What this device reads off the bytes once, kept beside them in the cache (an app's name and icon). */
    describe?(acc: string, blob: Blob, entry: E): Promise<Record<string, string>>;
    /** The media type the cached blob is given. */
    mime(e: E): string;
}

/** One item as the sheet draws it. */
export interface ShelfItem<E extends ShelfEntry> {
    acc: string;
    /** The hex SHA-256 of the bytes. */
    id: string;
    entry: E;
    /** `ready`: the bytes are here; `loading`: being fetched; `missing`: not to be had now ("Not available"). */
    state: 'ready' | 'loading' | 'missing';
    /** An object URL over the bytes, '' unless ready. */
    src: string;
    /** What `describe` read off the bytes; {} until then. */
    meta: Record<string, string>;
}

/** A save that does not fit in the account's sync store: nothing was written. */
export class ShelfFull extends Error {
    constructor() {
        super('TACKY SYNC FULL');
        this.name = 'ShelfFull';
    }
}

/** A link the server answered 404 for. */
export class DeadLink extends Error {
    constructor(url: string) {
        super(`gone: ${url.replace(/#.*$/, '')}`);
        this.name = 'DeadLink';
    }
}

/**
 * Whether `err` is a refusal for want of room, in libtacky's words: the
 * sync store's `TACKY SYNC FULL`, and the upload service's for a kept
 * object (`file upload -keep 1` and `file keep` answer `storage full: …`,
 * upload-keep-0.md). An ordinary upload's failure is not one: it keeps its
 * own words.
 */
export function syncFull(err: unknown): boolean {
    return err instanceof ShelfFull || /SYNC FULL|^\s*storage full\b/i.test(errorText(err));
}

/**
 * The most the saved GIFs and apps of one account take together: the
 * upload service's quota of kept objects (32 MiB per account on our
 * server), so a server without the keep feature behaves the same. Past it
 * a save is refused ("Storage full"), never made room for.
 */
export const SAVED_MAX_BYTES = 32 * 1024 * 1024;

/** Every shelf of a store, for the bound the GIFs and the apps share. */
const shelves = new WeakMap<object, Set<{ entries(acc: string): Array<{ entry: ShelfEntry }> }>>();

/** The bytes the saved items of `acc` take on every shelf of `store`. */
export function savedBytes(store: object, acc: string): number {
    let n = 0;
    for (const shelf of shelves.get(store) ?? []) for (const x of shelf.entries(acc)) n += Number(x.entry.size) || 0;
    return n;
}

// -- the cache --------------------------------------------------------------

export interface ShelfCacheRow {
    /** `acc|sha256`. */
    key: string;
    acc: string;
    id: string;
    blob: Blob;
    meta: Record<string, string>;
}

export interface ShelfCache {
    all(kind: string, acc: string): Promise<ShelfCacheRow[]>;
    put(kind: string, row: ShelfCacheRow): Promise<void>;
    delete(kind: string, key: string): Promise<void>;
    /** Every row of `acc` gone, of every kind. */
    clearAccount(acc: string): Promise<void>;
    clear(): Promise<void>;
}

export const cacheKey = (acc: string, id: string) => `${acc}|${id}`;

const DB = 'anotherim-shelf';
const KINDS = ['gif', 'app'] as const;

function request<T>(req: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

/** This device's IndexedDB cache; null where the page has none. */
export function idbShelfCache(): ShelfCache | null {
    if (typeof indexedDB === 'undefined') return null;
    let db: Promise<IDBDatabase> | null = null;
    const open = () => {
        db ??= new Promise<IDBDatabase>((resolve, reject) => {
            const req = indexedDB.open(DB, 1);
            req.onupgradeneeded = () => {
                for (const k of KINDS) {
                    if (req.result.objectStoreNames.contains(k)) continue;
                    req.result.createObjectStore(k, { keyPath: 'key' }).createIndex('acc', 'acc');
                }
            };
            req.onsuccess = () => {
                // Another window's Start over deletes the database: let it.
                req.result.onversionchange = () => (req.result.close(), (db = null));
                resolve(req.result);
            };
            req.onerror = () => reject(req.error);
        }).catch((err: unknown) => {
            db = null;
            throw err;
        });
        return db;
    };
    const store = async (kind: string, mode: IDBTransactionMode) => (await open()).transaction(kind, mode).objectStore(kind);
    return {
        async all(kind, acc) {
            const rows = (await request((await store(kind, 'readonly')).index('acc').getAll(acc))) as ShelfCacheRow[];
            return rows.filter((r) => r && typeof r.id === 'string' && r.blob instanceof Blob);
        },
        async put(kind, row) {
            await request((await store(kind, 'readwrite')).put(row));
        },
        async delete(kind, key) {
            await request((await store(kind, 'readwrite')).delete(key));
        },
        async clearAccount(acc) {
            for (const k of KINDS) {
                const s = await store(k, 'readwrite');
                for (const key of await request(s.index('acc').getAllKeys(acc))) await request((await store(k, 'readwrite')).delete(key));
            }
        },
        async clear() {
            for (const k of KINDS) await request((await store(k, 'readwrite')).clear());
        },
    };
}

/** A cache for this session only (no IndexedDB, a test). */
export function memoryShelfCache(): ShelfCache {
    const rows = new Map<string, Map<string, ShelfCacheRow>>();
    const of = (kind: string) => {
        let m = rows.get(kind);
        if (!m) rows.set(kind, (m = new Map()));
        return m;
    };
    return {
        all: async (kind, acc) => [...of(kind).values()].filter((r) => r.acc === acc),
        put: async (kind, row) => void of(kind).set(row.key, row),
        delete: async (kind, key) => void of(kind).delete(key),
        clearAccount: async (acc) => {
            for (const m of rows.values()) for (const [k, r] of m) if (r.acc === acc) m.delete(k);
        },
        clear: async () => rows.clear(),
    };
}

/**
 * The cache gone whole (Start over) when nothing here has it open; a window
 * that has closes it as asked (`onversionchange`). Never waited on.
 */
export function forgetShelfCache(): void {
    if (typeof indexedDB === 'undefined') return;
    try {
        indexedDB.deleteDatabase(DB);
    } catch {
        // No storage here: nothing kept.
    }
}

// -- the bytes on the server --------------------------------------------------

/** How the bytes go up and come down. */
export interface ShelfTransfer {
    /** Upload `blob` encrypted under a fresh key; its aesgcm:// url. */
    upload(acc: string, blob: Blob): Promise<string>;
    /** The plain bytes behind an aesgcm:// url; `DeadLink` for a 404. */
    download(acc: string, url: string): Promise<Uint8Array>;
    /**
     * Ask the server to keep (or, `keep` false, to let expire again) a file
     * of the account's own already on its upload service (`file keep`): a
     * GIF or app saved from a message this account sent needs no copy.
     * Rejects when the server will not (not our upload, no such service).
     */
    keep(acc: string, url: string, keep: boolean): Promise<void>;
}

let uploads = 0;

/** A 404 in libtacky's words (`file download`) or the page's (HttpError). */
function notFound(err: unknown): boolean {
    if (err instanceof HttpError) return err.status === 404 || err.status === 410;
    return /\b(404|410)\b|not found/i.test(errorText(err));
}

/**
 * The transfer of this backend. Up: libtacky's `file upload -encrypt 1
 * -hide 1 -keep 1` (a fresh key, the slot hiding name and type, the object
 * exempt from expiry), by path where the backend takes files by path (the
 * shells), else the bytes as base64 `data` (a browser tab's worker). Down:
 * `file download` + `file read` on the shells; in a browser tab, whose
 * worker moves no file of this kind (no sockets; it hands the page sealed
 * transfers of Megolm files alone), the page fetches and opens it itself.
 */
export function shelfTransfer(store: Store): ShelfTransfer {
    const api = store.api;
    const byBackend = () => store.backend.hostUploads && !!store.backend.files;
    return {
        async upload(acc, blob) {
            // keep: the slot asks the server to exempt the object from expiry (upload-keep/0).
            const where =
                byBackend() ? { path: await writeFile(store.backend.files!, 'xfer', 'saved', blob) } : { data: toBase64(new Uint8Array(await blob.arrayBuffer())), name: 'saved' };
            const url = String((await api.wire.file.upload({ acc, id: `shelf-${++uploads}`, ...where, encrypt: 1, hide: '1', keep: true })) ?? '');
            if (!isAesgcmUrl(url)) throw new Error('the upload was not encrypted');
            return url;
        },
        async keep(acc, url, keep) {
            await api.wire.file.keep({ acc, url, keep });
        },
        async download(acc, url) {
            const secret = parseAesgcmUrl(url);
            if (!secret) throw new Error('not an aesgcm:// link');
            try {
                if (byBackend()) {
                    await api.fileDownload(acc, url);
                    return await api.fileRead(acc, url);
                }
                return new Uint8Array(await decryptMedia(await httpGet(secret.url, { acc }), secret));
            } catch (err) {
                if (notFound(err)) throw new DeadLink(url);
                throw err;
            }
        },
    };
}

export async function sha256Hex(blob: Blob | Uint8Array): Promise<string> {
    const buf = blob instanceof Blob ? await blob.arrayBuffer() : (blob as Uint8Array<ArrayBuffer>);
    const digest = await crypto.subtle.digest('SHA-256', buf);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// -- the shelf ------------------------------------------------------------------

/** A fetch that failed for another reason than a 404 or other bytes is tried again after this long. */
const RETRY_MS = 60_000;
/** What an entry takes in the store besides its value, roughly: its key, the stamps, the XML around it. */
const ENTRY_OVERHEAD = 160;

interface Held {
    blob: Blob;
    src: string;
    meta: Record<string, string>;
}

interface AccountState {
    /** id -> the bytes this device holds. */
    held: Map<string, Held>;
    /** The cache read for this account. */
    read: Promise<void> | null;
    /** id -> when its fetch failed, ms. */
    failed: Map<string, number>;
    /** ids being fetched or uploaded again. */
    busy: Set<string>;
    /** The cache rows whose entry is gone were dropped once the store was read. */
    pruned: boolean;
}

export interface SavedResult {
    id: string;
}

const NO_SYNC: Pick<SyncStore, 'entries' | 'loaded' | 'set' | 'load'> = {
    entries: () => [],
    loaded: () => false,
    set: () => Promise.reject(new Error('the sync store is not open')),
    load: () => Promise.resolve(),
};

export class SyncedShelf<E extends ShelfEntry> extends Observable {
    #store: Store;
    #kind: ShelfKind<E>;
    #cache: ShelfCache;
    #transfer: ShelfTransfer;
    #open: SyncStore | null = null;
    #prefix: string;
    #accounts = new Map<string, AccountState>();
    #status = new Map<string, string>();
    #now: () => number;

    constructor(store: Store, kind: ShelfKind<E>, opts: { cache: ShelfCache; transfer: ShelfTransfer; sync?: SyncStore; now?: () => number }) {
        super();
        this.#store = store;
        this.#kind = kind;
        let mine = shelves.get(store);
        if (!mine) shelves.set(store, (mine = new Set()));
        mine.add(this);
        this.#cache = opts.cache;
        this.#transfer = opts.transfer;
        this.#now = opts.now ?? (() => Date.now());
        this.#prefix = `${kind.kind}/`;
        if (opts.sync) this.#attach(opts.sync);
        else void this.#sync;
        store.backend.on('sync', 'Synced', (args) => {
            const acc = String(args.acc ?? '');
            if (acc) this.#status.delete(acc);
        });
        onAccountRemoved(store.backend, (acc) => void this.forget(acc));
    }

    /**
     * The account's sync store (state/sync.ts), which opens with the store
     * (state/shelf-hooks.ts); not imported here, as store.ts reaches this
     * module through content.ts before its own hooks exist. Until it is
     * open, a store with nothing in it that takes no write.
     */
    get #sync(): Pick<SyncStore, 'entries' | 'loaded' | 'set' | 'load'> {
        if (!this.#open) {
            const sync = this.#store.peekFeature<SyncStore>('sync');
            if (sync) this.#attach(sync);
        }
        return this.#open ?? NO_SYNC;
    }

    #attach(sync: SyncStore): void {
        this.#open = sync;
        sync.on(this.#prefix, (acc, key, value) => {
            const id = key.slice(this.#prefix.length);
            const a = this.#accounts.get(acc);
            if (!value) {
                if (a) this.#drop(acc, a, id);
            } else if (a) {
                // A new url may be worth a try at once.
                a.failed.delete(id);
            }
            this.changed();
        });
        sync.subscribe(() => this.changed());
    }

    #account(acc: string): AccountState {
        let a = this.#accounts.get(acc);
        if (!a) {
            a = { held: new Map(), read: null, failed: new Map(), busy: new Set(), pruned: false };
            this.#accounts.set(acc, a);
        }
        if (!a.read) {
            const st = a;
            st.read = this.#cache.all(this.#kind.kind, acc).then(
                (rows) => {
                    if (this.#accounts.get(acc) !== st) return;
                    for (const r of rows) if (!st.held.has(r.id)) st.held.set(r.id, { blob: r.blob, src: URL.createObjectURL(r.blob), meta: r.meta ?? {} });
                    this.changed();
                },
                (err: unknown) => console.warn('anotherim: the saved items were not read', errorText(err)),
            );
        }
        return a;
    }

    /** The account's sync store the list lives in (one that is not open yet holds nothing). */
    get sync(): Pick<SyncStore, 'entries' | 'loaded' | 'set' | 'load'> {
        return this.#sync;
    }

    /** Resolves once `acc`'s cache was read. */
    async ready(acc: string): Promise<void> {
        await this.#account(acc).read;
    }

    /** `acc`'s entries as the store holds them, newest first. */
    entries(acc: string): Array<{ id: string; entry: E }> {
        const out: Array<{ id: string; entry: E }> = [];
        for (const [key, v] of this.#sync.entries(acc, this.#prefix)) {
            const id = key.slice(this.#prefix.length);
            if (!/^[0-9a-f]{64}$/.test(id)) continue;
            let json: unknown;
            try {
                json = JSON.parse(v.value);
            } catch {
                continue;
            }
            const entry = this.#kind.parse(json);
            if (entry) out.push({ id, entry });
        }
        return out.sort((a, b) => b.entry.added - a.entry.added || (a.id < b.id ? -1 : 1));
    }

    /**
     * The items of `acc`, newest first, as the sheet draws them; showing them
     * is what fetches the bytes this device lacks (and uploads again the ones
     * the server lost, from here).
     */
    items(acc: string): Array<ShelfItem<E>> {
        const a = this.#account(acc);
        const list = this.entries(acc);
        if (this.#sync.loaded(acc) && !a.pruned) void a.read!.then(() => this.#prune(acc, a));
        return list.map(({ id, entry }) => {
            const held = a.held.get(id);
            if (held) {
                if (!entry.url) void this.#reupload(acc, a, id);
                return { acc, id, entry, state: 'ready', src: held.src, meta: held.meta };
            }
            const failedAt = a.failed.get(id);
            const fetchable = !!entry.url && (failedAt === undefined || this.#now() - failedAt > RETRY_MS);
            if (fetchable) void this.#fetch(acc, a, id, entry);
            return { acc, id, entry, state: a.busy.has(id) || fetchable ? 'loading' : 'missing', src: '', meta: {} };
        });
    }

    /** The bytes of an item, fetched when not here; null when not to be had. */
    async blob(acc: string, id: string): Promise<Blob | null> {
        const a = this.#account(acc);
        await a.read;
        const held = a.held.get(id);
        if (held) return held.blob;
        const found = this.entries(acc).find((x) => x.id === id);
        if (!found) return null;
        await this.#fetch(acc, a, id, found.entry);
        return a.held.get(id)?.blob ?? null;
    }

    /** The account's `sync status` state, asked once until the store syncs again: `local` keeps everything here. */
    async #state(acc: string): Promise<SyncStatus | null> {
        try {
            const s = await this.#store.api.wire.sync.status<SyncStatus>({ acc });
            if (s?.state) this.#status.set(acc, String(s.state));
            return s ?? null;
        } catch {
            return null;
        }
    }

    /** Whether `acc`'s store stays on this device (no OMEMO identity): nothing goes up. */
    async local(acc: string): Promise<boolean> {
        const known = this.#status.get(acc);
        if (known !== undefined) return known === 'local';
        return (await this.#state(acc))?.state === 'local';
    }

    /**
     * Keep `blob` on `acc`'s shelf: uploaded (unless the store is local),
     * then its entry written. The same bytes again move to the front. Throws
     * `ShelfFull` with nothing written past the kind's bounds, when the store
     * or the server has no room; else the upload's or the store's error.
     */
    async save(acc: string, blob: Blob, fields: Omit<E, 'added' | 'size' | 'url'>, opts: { added?: number; reuse?: string } = {}): Promise<SavedResult> {
        const a = this.#account(acc);
        await a.read;
        const id = await sha256Hex(blob);
        const key = this.#prefix + id;
        const added = opts.added ?? Math.floor(this.#now() / 1000);
        const had = this.entries(acc).find((x) => x.id === id);
        const status = await this.#state(acc);
        const local = status?.state === 'local';
        let url = had?.entry.url ?? '';
        if (!had) {
            const estimate = key.length + JSON.stringify(this.#kind.write({ ...fields, added, size: blob.size, url: 'x'.repeat(180) } as E)).length + ENTRY_OVERHEAD;
            if (status && status.max_bytes && status.bytes + estimate > status.max_bytes) throw new ShelfFull();
            if (status && status.max_entries && status.entries + 1 > status.max_entries) throw new ShelfFull();
        }
        if (!had) {
            const list = this.entries(acc);
            if (list.length + 1 > this.#kind.max) throw new ShelfFull();
            const max = this.#kind.maxBytes;
            if (max && list.reduce((n, x) => n + x.entry.size, 0) + blob.size > max) throw new ShelfFull();
            if (savedBytes(this.#store, acc) + blob.size > SAVED_MAX_BYTES) throw new ShelfFull();
        }
        if (!url && !local && opts.reuse && isAesgcmUrl(opts.reuse)) {
            // Our own upload already (a message this account sent): kept as it is, no copy.
            try {
                await this.#transfer.keep(acc, opts.reuse, true);
                url = opts.reuse;
            } catch (err) {
                if (syncFull(err)) throw new ShelfFull();
                // Not ours to keep (another's file, a server without it): a copy of our own below.
                console.info('anotherim: a saved item is uploaded anew', errorText(err));
            }
        }
        if (!url && !local) {
            try {
                url = await this.#transfer.upload(acc, blob);
            } catch (err) {
                if (syncFull(err)) throw new ShelfFull();
                throw err;
            }
        }
        const entry = { ...(had?.entry ?? {}), ...fields, added, size: blob.size, url } as E;
        try {
            await this.#sync.set(acc, key, this.#kind.write(entry));
        } catch (err) {
            if (syncFull(err)) throw new ShelfFull();
            throw err;
        }
        await this.#keep(acc, a, id, blob, entry);
        return { id };
    }

    /**
     * Remove an item: its entry deleted (a tombstone the other devices take),
     * its bytes here dropped, and the server told it need not keep the file
     * any longer (`file keep -keep 0`, whatever it answers).
     */
    async remove(acc: string, id: string): Promise<void> {
        const a = this.#account(acc);
        const url = this.entries(acc).find((x) => x.id === id)?.entry.url ?? '';
        this.#drop(acc, a, id);
        this.changed();
        await this.#sync.set(acc, this.#prefix + id, null);
        if (url) await this.#transfer.keep(acc, url, false).catch(() => undefined);
    }

    /** Everything this device keeps of `acc` gone (the account removed); the entries stay the account's. */
    async forget(acc: string): Promise<void> {
        const a = this.#accounts.get(acc);
        if (a) for (const h of a.held.values()) URL.revokeObjectURL(h.src);
        this.#accounts.delete(acc);
        this.#status.delete(acc);
        this.changed();
        await this.#cache.clearAccount(acc).catch(() => undefined);
    }

    /** Every account's bytes gone from this device (Start over). */
    async clear(): Promise<void> {
        for (const a of this.#accounts.values()) for (const h of a.held.values()) URL.revokeObjectURL(h.src);
        this.#accounts.clear();
        this.#status.clear();
        this.changed();
        await this.#cache.clear().catch(() => undefined);
    }

    #drop(acc: string, a: AccountState, id: string): void {
        const h = a.held.get(id);
        if (h) URL.revokeObjectURL(h.src);
        a.held.delete(id);
        a.failed.delete(id);
        void this.#cache.delete(this.#kind.kind, cacheKey(acc, id)).catch(() => undefined);
    }

    async #keep(acc: string, a: AccountState, id: string, blob: Blob, entry: E): Promise<void> {
        const typed = blob.type === this.#kind.mime(entry) ? blob : new Blob([blob], { type: this.#kind.mime(entry) });
        let meta: Record<string, string> = a.held.get(id)?.meta ?? {};
        if (!Object.keys(meta).length && this.#kind.describe) {
            meta = await this.#kind.describe(acc, typed, entry).catch((err: unknown) => {
                console.warn('anotherim: a saved item was not read', errorText(err));
                return {};
            });
        }
        if (this.#accounts.get(acc) !== a) return;
        const old = a.held.get(id);
        if (old) URL.revokeObjectURL(old.src);
        a.held.set(id, { blob: typed, src: URL.createObjectURL(typed), meta });
        a.failed.delete(id);
        await this.#cache.put(this.#kind.kind, { key: cacheKey(acc, id), acc, id, blob: typed, meta }).catch((err: unknown) => {
            console.warn('anotherim: a saved item was not cached', errorText(err));
        });
        this.changed();
    }

    /** Cache rows whose entry is gone, dropped once the store was read. */
    #prune(acc: string, a: AccountState): void {
        if (a.pruned || this.#accounts.get(acc) !== a || !this.#sync.loaded(acc)) return;
        a.pruned = true;
        const live = new Set(this.entries(acc).map((x) => x.id));
        let any = false;
        for (const id of [...a.held.keys()]) {
            if (live.has(id)) continue;
            this.#drop(acc, a, id);
            any = true;
        }
        if (any) this.changed();
    }

    async #fetch(acc: string, a: AccountState, id: string, entry: E): Promise<void> {
        if (a.busy.has(id) || a.held.has(id) || !entry.url) return;
        a.busy.add(id);
        try {
            const bytes = await this.#transfer.download(acc, entry.url);
            if ((await sha256Hex(bytes)) !== id) throw new Error('the bytes are not the saved ones');
            await this.#keep(acc, a, id, new Blob([bytes as BlobPart], { type: this.#kind.mime(entry) }), entry);
        } catch (err) {
            a.failed.set(id, err instanceof DeadLink || /not the saved ones/.test(errorText(err)) ? Infinity : this.#now());
            console.warn('anotherim: a saved item was not fetched', errorText(err));
            // The server lost it: said so in the entry, so a device that holds the bytes puts them up again.
            if (err instanceof DeadLink) await this.#clearUrl(acc, id, entry.url);
        } finally {
            a.busy.delete(id);
            this.changed();
        }
    }

    async #clearUrl(acc: string, id: string, url: string): Promise<void> {
        const now = this.entries(acc).find((x) => x.id === id);
        if (!now || now.entry.url !== url) return;
        await this.#sync.set(acc, this.#prefix + id, this.#kind.write({ ...now.entry, url: '' })).catch(() => undefined);
    }

    /** An entry with no copy on the server whose bytes are here: put up again and the entry given the new url. */
    async #reupload(acc: string, a: AccountState, id: string): Promise<void> {
        if (a.busy.has(id)) return;
        const held = a.held.get(id);
        if (!held) return;
        a.busy.add(id);
        try {
            if (await this.local(acc)) return;
            const url = await this.#transfer.upload(acc, held.blob);
            const now = this.entries(acc).find((x) => x.id === id);
            if (!now || now.entry.url) return;
            await this.#sync.set(acc, this.#prefix + id, this.#kind.write({ ...now.entry, url }));
        } catch (err) {
            console.warn('anotherim: a saved item was not put up again', errorText(err));
        } finally {
            a.busy.delete(id);
        }
    }
}

