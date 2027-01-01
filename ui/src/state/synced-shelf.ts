import type { Store } from './store.js';
import { logText, refusedAs } from './reason.js';
import { Observable } from './observable.js';
import type { SyncStore } from './sync.js';
import { onAccountRemoved } from './per-account.js';
import { publishShared } from './shared-items.js';
import type { SharedAudience, SharedBlob, SyncStatus } from '../protocol/generated/api.js';
import { decryptMedia, encryptMedia, IV_BYTES, KEY_BYTES } from '../protocol/media.js';
import { fromBase64, toBase64 } from '../protocol/bytes.js';

/*
 * What the user saved for an account -- GIFs (state/gifs.ts) and apps
 * (state/apps.ts) -- kept so it follows the account to its other devices
 * (DESIGN §5a of webapps-1212, the owner's D18 and D19; libtacky
 * docs/protocol/sync-0.md §7.1):
 *
 * - The list is the account's sync store, namespace `shared`, one entry an
 *   item: `gif/<sha256>` or `app/<sha256>`, the hex SHA-256 of the plain
 *   bytes, its value the kind's JSON with `added` (seconds), and `key`,
 *   `iv` (hex) and `parts` (the blobs' SHA-256, in order): where the
 *   bytes are and how they open. Merged by the store (per key, last writer
 *   wins); removing is `sync delete`, a tombstone. The sync store is
 *   sealed, so the key is read by the account's devices alone.
 * - The bytes are in the account's own PEP, never on an upload service:
 *   sealed once with AES-256-GCM under a fresh key, the ciphertext cut into
 *   parts of at most `PART_BYTES`, each a `shared put_blob` in the
 *   `whitelist` audience with no members (the account alone, as the chat
 *   styles' pictures, state/shared-picture.ts), named by shared items
 *   `saved.<16 hex of the sha256>.<n>`, four blobs an item. One item is at
 *   most `ITEM_MAX_BYTES` ("Too large to save").
 * - The bytes come lazily (D19): libtacky fetches no `saved.*` blob by
 *   itself. An item's parts are asked (`shared fetch`) when its cell is
 *   first shown (`want`, the sheet's visible cells) or when it is sent
 *   (`blob`), a few items at a time; joined, opened, checked against the
 *   hash, and kept in this device's cache (IndexedDB, per account:
 *   `acc|sha256`), which never asks again. A part missing (gone from the
 *   server, or the stream down): "Not available" until the account
 *   connects again; bytes that do not open or are not the saved ones:
 *   "Not available". Saves go one at a time, each `saved.*` item right
 *   after its parts. A cache row whose entry is gone goes too.
 * - Making room (D21): GIFs and apps share one pool, the whitelist data
 *   node's `POOL_PARTS`. A save past a kind's count or the pool, or one
 *   the server or the store refuses for room (`storage full`, `TACKY
 *   SHARED NODE_FULL`, `TACKY SYNC FULL`, a late `sync <Failed>`
 *   resource-constraint), removes whole items, the least recently used
 *   first (`used`, the last send, else `added`), until it fits, and says
 *   how many ("Removed {n} old saved items to make room"). Only a save on
 *   this device removes anything; never a read, never another device's
 *   entry. With nothing left to remove (or the move of the installation's
 *   GIFs, which never removes) what went up of it is retracted and
 *   `ShelfFull` says "Storage full"; a server without shared items
 *   (`TACKY SHARED UNSUPPORTED`) is `ShelfUnsupported`. A send writes
 *   `used` again only when the one held is a day old.
 * - Without OMEMO the store stays on this device (`sync status` `local`):
 *   the entry is written with no parts and nothing is published.
 * - Entries of the shape before (an aesgcm:// `url`) are dropped on sight.
 *
 * Nothing here asks any server for anything the user did not save or show.
 */

/** What every entry has; a kind adds its own fields. */
export interface ShelfEntry {
    name: string;
    size: number;
    /** When it was saved, seconds since the epoch. */
    added: number;
    /** The AES-256-GCM key and IV, hex; '' for an entry of a local store. */
    key: string;
    iv: string;
    /** The parts' blob hashes (SHA-256 hex), in order; [] for an entry of a local store. */
    parts: string[];
    /** When it was last sent, seconds (D21); absent: `added` stands for it. */
    used?: number;
}

/** The fields the shelf itself writes into every entry. */
type Sealing = Pick<ShelfEntry, 'key' | 'iv' | 'parts'>;
/** What the shelf itself keeps in every entry besides the kind's fields. */
type Own = Sealing & Pick<ShelfEntry, 'used'>;

/** One kind of item on the shelf. */
export interface ShelfKind<E extends ShelfEntry> {
    /** `gif` or `app`: the keys' prefix (`gif/`) and the cache's store. */
    kind: 'gif' | 'app';
    /** How many may be kept; a save past it is refused (`ShelfFull`). */
    max: number;
    /** The kind's own fields of an entry's value (the sealing is read by the shelf), or null for one that is not. */
    parse(v: Record<string, unknown>): Omit<E, keyof Own> | null;
    /** The kind's own fields as written (the shelf adds the sealing). */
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
    /**
     * `ready`: the bytes are here; `remote`: on the server, not asked yet
     * (a cell not shown yet); `loading`: being fetched; `missing`: not to
     * be had ("Not available").
     */
    state: 'ready' | 'remote' | 'loading' | 'missing';
    /** An object URL over the bytes, '' unless ready. */
    src: string;
    /** What `describe` read off the bytes; {} until then. */
    meta: Record<string, string>;
}

/** A save there is no room for (the server's, the store's, the kind's count): nothing was kept. */
export class ShelfFull extends Error {
    constructor() {
        super('TACKY SYNC FULL');
        this.name = 'ShelfFull';
    }
}

/** A save the account's server cannot take: it keeps no shared items. */
export class ShelfUnsupported extends Error {
    constructor() {
        super('TACKY SHARED UNSUPPORTED');
        this.name = 'ShelfUnsupported';
    }
}

/** An item's part `shared fetch` answered missing: not on the server, or the stream down. */
export class PartsMissing extends Error {
    constructor() {
        super('a part is not to be had');
        this.name = 'PartsMissing';
    }
}

/** An item over `ITEM_MAX_BYTES`. */
export class ShelfTooLarge extends Error {
    constructor() {
        super('too large to save');
        this.name = 'ShelfTooLarge';
    }
}

/**
 * Whether `err` is a refusal for want of room, in libtacky's words: the
 * sync store's `TACKY SYNC FULL`, a blob or item the server refused with
 * resource-constraint (`shared put_blob: storage full: …`, `shared
 * publish: storage full: …`) and `TACKY SHARED TOO_LARGE`.
 */
export function syncFull(err: unknown): boolean {
    if (err instanceof ShelfFull) return true;
    return refusedAs(err, {
        code: /^TACKY (SYNC FULL|SHARED (NODE_FULL|TOO_LARGE))$/,
        conditions: ['resource-constraint'],
        text: /SYNC FULL|SHARED TOO_LARGE|(^|:\s*)storage full\b/i,
    });
}

/**
 * Whether `err` is a refusal that making room answers (D21): the pool's or
 * the server's `storage full` (`TACKY SHARED NODE_FULL`, the quota's
 * resource-constraint) and the sync store's `TACKY SYNC FULL`. One part too
 * large is not.
 */
export function noRoom(err: unknown): boolean {
    if (err instanceof ShelfFull) return true;
    return refusedAs(err, { code: /^TACKY (SYNC FULL|SHARED NODE_FULL)$/, conditions: ['resource-constraint'], text: /SYNC FULL|NODE_FULL|(^|:\s*)storage full\b/i });
}

/** Whether `err` says the server keeps no shared items. */
export function sharedUnsupported(err: unknown): boolean {
    return err instanceof ShelfUnsupported || refusedAs(err, { code: /^TACKY SHARED UNSUPPORTED$/, conditions: ['feature-not-implemented'], text: /SHARED UNSUPPORTED/i });
}

/** The words a refused save is shown with; '' for a failure that keeps its own. */
export function refusalLine(err: unknown, t: (s: string) => string): string {
    if (err instanceof ShelfTooLarge) return t('Too large to save');
    if (sharedUnsupported(err)) return t('Not supported by this server');
    if (syncFull(err)) return t('Storage full');
    return '';
}

/** `shared put_blob`'s cap: one part's ciphertext. */
export const PART_BYTES = 73_728;
/** Blobs one shared item names. */
export const PART_GROUP = 4;
/** One saved item's most, its plain bytes (57 parts). */
export const ITEM_MAX_BYTES = 4 * 1024 * 1024;
/** The parts all saved items of an account may hold together: the whitelist data node's 900 (sync-0.md §5). */
export const POOL_PARTS = 900;
/** A send writes `used` again only when the one held is older than this, seconds. */
export const USED_STALE_S = 86_400;
/** `shared fetch`'s most hashes a call. */
const FETCH_MAX = 64;
/** Items fetched at once. */
const FETCHING = 3;
/** The audience: the account alone. */
export const SAVED_AUDIENCE = 'whitelist';

/** The ciphertext cut into parts of at most `PART_BYTES`, in order (never none). */
export function cutParts(bytes: Uint8Array): Uint8Array[] {
    const out: Uint8Array[] = [];
    for (let i = 0; i < bytes.length; i += PART_BYTES) out.push(bytes.subarray(i, i + PART_BYTES));
    return out.length ? out : [bytes.subarray(0, 0)];
}

/** The shared items' keys an item's parts are named by: `saved.<16 hex>.<n>`. */
export function partItems(id: string, parts: number): string[] {
    const keys: string[] = [];
    for (let n = 0; n * PART_GROUP < parts; n++) keys.push(`saved.${id.slice(0, 16)}.${n}`);
    return keys;
}

const HEX64 = /^[0-9a-f]{64}$/;

/** The sealing fields of an entry's value, checked; null when they are not. */
function readSealing(o: Record<string, unknown>): Sealing | null {
    const key = typeof o.key === 'string' ? o.key.toLowerCase() : '';
    const iv = typeof o.iv === 'string' ? o.iv.toLowerCase() : '';
    const parts = Array.isArray(o.parts) ? o.parts.map((x) => String(x).toLowerCase()) : null;
    if (!parts || parts.length > Math.ceil((ITEM_MAX_BYTES + 16) / PART_BYTES) || !parts.every((h) => HEX64.test(h))) return null;
    if (!parts.length) return key || iv ? null : { key: '', iv: '', parts: [] };
    if (!new RegExp(`^[0-9a-f]{${KEY_BYTES * 2}}$`).test(key) || !new RegExp(`^[0-9a-f]{${IV_BYTES * 2}}$`).test(iv)) return null;
    return { key, iv, parts };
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

// -- the bytes in the account's PEP ---------------------------------------------

/** How the bytes go up and come down. */
export interface ShelfTransfer {
    /**
     * Seal `bytes` (the item `id`'s) and publish them as `saved.*` parts;
     * the sealing for its entry. On a refusal, what was published of it is
     * retracted before the error is thrown.
     */
    put(acc: string, id: string, bytes: Uint8Array): Promise<Sealing>;
    /**
     * The plain bytes, its parts asked of the server where not here; null
     * when they do not open; `PartsMissing` when a part is not to be had
     * now (tried again after a reconnect).
     */
    get(acc: string, id: string, sealing: Sealing): Promise<Uint8Array | null>;
    /** Retract the item's parts (`shared retract` of its `saved.*` keys), whatever the server answers. */
    drop(acc: string, id: string, parts: number): Promise<void>;
}

/** libtacky's `shared fetch` answer (since 1.4.0, D19): every hash settled, fetched or missing. */
interface SharedFetch {
    fetched?: string[];
    missing?: string[];
}

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
function unhex(s: string): Uint8Array<ArrayBuffer> {
    const out = new Uint8Array(s.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
    return out;
}

/**
 * The transfer through libtacky's module `shared` (sync-0.md §5): blobs
 * in the account's own `whitelist` audience, which must have no members
 * (checked once a session: a member would be handed the parts' ciphertext).
 */
export function pepTransfer(store: Store): ShelfTransfer {
    const shared = store.api.wire.shared;
    const alone = new Map<string, Promise<void>>();
    const checkAlone = (acc: string) => {
        let p = alone.get(acc);
        if (!p) {
            p = shared.audience<SharedAudience>({ acc, audience: SAVED_AUDIENCE }).then((a) => {
                if (a?.members?.length || a?.groups?.length) throw new Error('the private audience has members');
            });
            p.catch(() => alone.delete(acc));
            alone.set(acc, p);
        }
        return p;
    };
    const drop = async (acc: string, id: string, parts: number) => {
        for (const key of partItems(id, parts)) await shared.retract({ acc, key }).catch(() => undefined);
    };
    return {
        async put(acc, id, bytes) {
            await checkAlone(acc);
            const sealed = await encryptMedia(bytes as Uint8Array<ArrayBuffer>);
            const pieces = cutParts(new Uint8Array(sealed.bytes));
            const hashes: string[] = [];
            const keys = partItems(id, pieces.length);
            let published = 0;
            try {
                // Each item right after its parts: libtacky sweeps blobs no item names after an hour.
                for (let n = 0; n < keys.length; n++) {
                    const group: string[] = [];
                    for (const piece of pieces.slice(n * PART_GROUP, (n + 1) * PART_GROUP)) {
                        const b = await shared.put_blob<SharedBlob>({ acc, audience: SAVED_AUDIENCE, data: toBase64(piece), type: 'application/octet-stream' });
                        const h = String(b?.hash ?? '').toLowerCase();
                        if (!HEX64.test(h)) throw new Error('the server kept no part');
                        group.push(h);
                    }
                    await publishShared(store.api, { acc, key: keys[n]!, audience: SAVED_AUDIENCE, value: '{}', blobs: group });
                    hashes.push(...group);
                    published = n + 1;
                }
            } catch (err) {
                // Half an item is none: what went up goes again (its blobs with the items naming them).
                if (published) await drop(acc, id, Math.min(pieces.length, published * PART_GROUP));
                throw err;
            }
            return { key: hex(sealed.key), iv: hex(sealed.iv), parts: hashes };
        },
        async get(acc, _id, sealing) {
            const read = async (h: string) => String((await shared.blob<string>({ acc, hash: h })) ?? '').replace(/\s+/g, '');
            const datas = await Promise.all(sealing.parts.map(read));
            const wanted = sealing.parts.filter((_h, i) => !datas[i]);
            for (let i = 0; i < wanted.length; i += FETCH_MAX) {
                const r = await store.backend.request<SharedFetch>('shared', 'fetch', { acc, hashes: wanted.slice(i, i + FETCH_MAX) });
                // Not had now: gone from the server, or the stream down -- tried again after a reconnect.
                if (r?.missing?.length) throw new PartsMissing();
            }
            for (let i = 0; i < datas.length; i++) if (!datas[i]) datas[i] = await read(sealing.parts[i]!);
            if (datas.some((d) => !d)) return null;
            const chunks = datas.map((d) => fromBase64(d));
            const joined = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
            let at = 0;
            for (const c of chunks) {
                joined.set(c, at);
                at += c.length;
            }
            try {
                return new Uint8Array(await decryptMedia(joined, { key: unhex(sealing.key), iv: unhex(sealing.iv) }));
            } catch {
                return null;
            }
        },
        drop,
    };
}

export async function sha256Hex(blob: Blob | Uint8Array): Promise<string> {
    const buf = blob instanceof Blob ? await blob.arrayBuffer() : (blob as Uint8Array<ArrayBuffer>);
    const digest = await crypto.subtle.digest('SHA-256', buf);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// -- the shelf ------------------------------------------------------------------

/** One saved item of any kind, as making room weighs it. */
interface PoolItem {
    shelf: SyncedShelf<ShelfEntry>;
    id: string;
    entry: ShelfEntry;
}

/** Every shelf of a store: the GIFs and the apps share one pool (D21). */
const pools = new WeakMap<object, Set<SyncedShelf<ShelfEntry>>>();
/** The saves of a store, one at a time (every shelf's), so making room weighs a settled pool. */
const saving = new WeakMap<object, Promise<unknown>>();

/** When an item was last used, for making room: `used`, else `added`. */
const lastUsed = (e: ShelfEntry) => e.used ?? e.added;
const byAge = (a: PoolItem, b: PoolItem) => lastUsed(a.entry) - lastUsed(b.entry) || a.entry.added - b.entry.added || (a.id < b.id ? -1 : 1);

/** A fetch that failed for another reason than a part missing is tried again after this long. */
const RETRY_MS = 60_000;
/** How long after a save the server's late refusal of the store's publish undoes it. */
const LATE_MS = 60_000;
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
    /** id -> when its fetch failed, ms (Infinity: its bytes do not open). */
    failed: Map<string, number>;
    /** ids a part of which was missing: "Not available" until the account connects again. */
    gone: Set<string>;
    /** id -> its fetch under way (or waiting its turn). */
    busy: Map<string, Promise<void>>;
    /** The cache rows whose entry is gone were dropped once the store was read. */
    pruned: boolean;
    /** Keys of the shape before, deleted already. */
    stale: Set<string>;
}

export interface SavedResult {
    id: string;
    /** How many items were removed to make room for it. */
    evicted: number;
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
    /** Fetches running, and those waiting for a turn. */
    #running = 0;
    #queue: Array<() => void> = [];
    /** acc -> the saves whose entry the server may still refuse (`sync <Failed>`): id, when, parts. */
    #recent = new Map<string, Array<{ id: string; at: number; parts: number }>>();
    #onFull: (acc: string) => void;
    #onEvicted: (acc: string, n: number) => void;

    constructor(
        store: Store,
        kind: ShelfKind<E>,
        opts: { cache: ShelfCache; transfer: ShelfTransfer; sync?: SyncStore; now?: () => number; onFull?: (acc: string) => void; onEvicted?: (acc: string, n: number) => void },
    ) {
        super();
        this.#store = store;
        this.#kind = kind;
        this.#cache = opts.cache;
        this.#transfer = opts.transfer;
        this.#now = opts.now ?? (() => Date.now());
        this.#onFull = opts.onFull ?? (() => undefined);
        this.#onEvicted = opts.onEvicted ?? (() => undefined);
        let pool = pools.get(store);
        if (!pool) pools.set(store, (pool = new Set()));
        pool.add(this as unknown as SyncedShelf<ShelfEntry>);
        this.#prefix = `${kind.kind}/`;
        if (opts.sync) this.#attach(opts.sync);
        else void this.#sync;
        store.backend.on('sync', 'Synced', (args) => {
            const acc = String(args.acc ?? '');
            if (acc) this.#status.delete(acc);
        });
        store.backend.on('conn', 'State', (args) => {
            // Parts missing while the stream was down are asked again at the next show.
            const a = this.#accounts.get(String(args.acc ?? ''));
            if (args.state === 'connected' && a?.gone.size) {
                a.gone.clear();
                this.changed();
            }
        });
        store.backend.on('sync', 'Failed', (args) => {
            // libtacky's sync <Failed>: the server refused the store's publish.
            if (String(args.reason ?? '') === 'resource-constraint') void this.#refusedLate(String(args.acc ?? ''));
        });
        onAccountRemoved(store.backend, (acc) => void this.forget(acc));
    }

    /**
     * The server refused the store's publish for room (`sync <Failed>`
     * resource-constraint) after a save here: room is made by removing the
     * least recently used item saved before (libtacky tries the publish
     * again); with none, the saves of the last `LATE_MS` are undone -- the
     * entry deleted, the parts retracted, the bytes dropped -- and "Storage
     * full" is said once.
     */
    async #refusedLate(acc: string): Promise<void> {
        const recent = (this.#recent.get(acc) ?? []).filter((r) => this.#now() - r.at <= LATE_MS);
        if (!recent.length) return;
        const fresh = new Set(recent.map((r) => r.id));
        const oldest = this.#pool(acc).filter((x) => !fresh.has(x.id))[0];
        if (oldest) {
            await oldest.shelf.remove(acc, oldest.id);
            this.#onEvicted(acc, 1);
            return;
        }
        this.#recent.delete(acc);
        const a = this.#account(acc);
        for (const r of recent) {
            this.#drop(acc, a, r.id);
            await this.#sync.set(acc, this.#prefix + r.id, null).catch(() => undefined);
            await this.#transfer.drop(acc, r.id, r.parts);
        }
        this.changed();
        this.#onFull(acc);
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
                // New parts may be worth a try at once.
                a.failed.delete(id);
            }
            this.changed();
        });
        sync.subscribe(() => this.changed());
    }

    #account(acc: string): AccountState {
        let a = this.#accounts.get(acc);
        if (!a) {
            a = { held: new Map(), read: null, failed: new Map(), gone: new Set(), busy: new Map(), pruned: false, stale: new Set() };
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
                (err: unknown) => console.warn('anotherim: the saved items were not read', logText(err)),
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

    /** `acc`'s entries as the store holds them, newest first; an entry of the shape before is deleted on sight. */
    entries(acc: string): Array<{ id: string; entry: E }> {
        const out: Array<{ id: string; entry: E }> = [];
        for (const [key, v] of this.#sync.entries(acc, this.#prefix)) {
            const id = key.slice(this.#prefix.length);
            if (!HEX64.test(id)) continue;
            let json: unknown;
            try {
                json = JSON.parse(v.value);
            } catch {
                continue;
            }
            if (!json || typeof json !== 'object' || Array.isArray(json)) continue;
            const o = json as Record<string, unknown>;
            const sealing = readSealing(o);
            const own = sealing && this.#kind.parse(o);
            if (own && sealing) {
                const used = typeof o.used === 'number' && Number.isFinite(o.used) && o.used > 0 ? Math.floor(o.used) : undefined;
                out.push({ id, entry: { ...own, ...sealing, ...(used !== undefined ? { used } : {}) } as E });
            } else if ('url' in o && !('parts' in o)) {
                this.#dropStale(acc, key);
            }
        }
        return out.sort((a, b) => b.entry.added - a.entry.added || (a.id < b.id ? -1 : 1));
    }

    /** An entry of our own unreleased builds' shape (an upload `url`): deleted, once. */
    #dropStale(acc: string, key: string): void {
        const a = this.#account(acc);
        if (a.stale.has(key)) return;
        a.stale.add(key);
        void this.#sync.set(acc, key, null).catch(() => undefined);
    }

    /**
     * The items of `acc`, newest first, as the sheet draws them. Drawing
     * fetches nothing: a cell shown asks for its bytes (`want`).
     */
    items(acc: string): Array<ShelfItem<E>> {
        const a = this.#account(acc);
        const list = this.entries(acc);
        if (this.#sync.loaded(acc) && !a.pruned) void a.read!.then(() => this.#prune(acc, a));
        return list.map(({ id, entry }) => {
            const held = a.held.get(id);
            if (held) return { acc, id, entry, state: 'ready', src: held.src, meta: held.meta };
            return { acc, id, entry, state: this.#state0(a, id, entry), src: '', meta: {} };
        });
    }

    #state0(a: AccountState, id: string, entry: E): ShelfItem<E>['state'] {
        if (a.busy.has(id)) return 'loading';
        if (!entry.parts.length || a.gone.has(id)) return 'missing';
        const failedAt = a.failed.get(id);
        if (failedAt === Infinity) return 'missing';
        return 'remote';
    }

    /** An item's cell is shown: its bytes asked for when not here (deduplicated, a few at a time). */
    want(acc: string, id: string): void {
        const a = this.#account(acc);
        if (a.held.has(id) || a.busy.has(id)) return;
        const found = this.entries(acc).find((x) => x.id === id);
        if (!found || !found.entry.parts.length || a.gone.has(id)) return;
        const failedAt = a.failed.get(id);
        if (failedAt !== undefined && (failedAt === Infinity || this.#now() - failedAt <= RETRY_MS)) return;
        void this.#fetch(acc, a, id, found.entry);
    }

    /** The bytes of an item, fetched when not here; null when not to be had. */
    async blob(acc: string, id: string): Promise<Blob | null> {
        const a = this.#account(acc);
        await a.read;
        const held = a.held.get(id);
        if (held) return held.blob;
        const found = this.entries(acc).find((x) => x.id === id);
        if (!found) return null;
        a.failed.delete(id);
        a.gone.delete(id);
        await this.#fetch(acc, a, id, found.entry);
        return a.held.get(id)?.blob ?? null;
    }

    /** The account's `sync status`, asked once until the store syncs again: `local` keeps everything here. */
    async #statusOf(acc: string): Promise<SyncStatus | null> {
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
        return (await this.#statusOf(acc))?.state === 'local';
    }

    /** Every saved item of `acc` on every shelf of the store, least recently used first. */
    #pool(acc: string): PoolItem[] {
        const out: PoolItem[] = [];
        for (const shelf of pools.get(this.#store) ?? []) for (const { id, entry } of shelf.entries(acc)) out.push({ shelf, id, entry });
        return out.sort(byAge);
    }

    /**
     * Keep `blob` on `acc`'s shelf: sealed and published in parts (unless
     * the store is local), then its entry written. The same bytes again move
     * to the front. Throws `ShelfTooLarge` past `ITEM_MAX_BYTES` (nothing
     * removed). Where there is no room -- the kind's count, the pool's
     * `POOL_PARTS`, a refusal of the server or the store on the way -- whole
     * items, the least recently used first, are removed until it fits (D21;
     * `onEvicted` told how many); with nothing left to remove, or with
     * `evict` false (the move of the installation's GIFs), `ShelfFull` and
     * nothing kept. `ShelfUnsupported` where the server keeps no shared
     * items; else the error as it came.
     */
    save(acc: string, blob: Blob, fields: Omit<E, 'added' | 'size' | keyof Own>, opts: { added?: number; evict?: boolean } = {}): Promise<SavedResult> {
        const run = (saving.get(this.#store) ?? Promise.resolve()).catch(() => undefined).then(() => this.#save(acc, blob, fields, opts));
        saving.set(this.#store, run);
        return run;
    }

    async #save(acc: string, blob: Blob, fields: Omit<E, 'added' | 'size' | keyof Own>, opts: { added?: number; evict?: boolean }): Promise<SavedResult> {
        const a = this.#account(acc);
        await a.read;
        if (blob.size > ITEM_MAX_BYTES) throw new ShelfTooLarge();
        const id = await sha256Hex(blob);
        const key = this.#prefix + id;
        const added = opts.added ?? Math.floor(this.#now() / 1000);
        const had = this.entries(acc).find((x) => x.id === id);
        const status = await this.#statusOf(acc);
        const local = status?.state === 'local';
        const mayEvict = opts.evict !== false;
        let evicted = 0;
        /** Room made by removing the least recently used item but this one; false when there is none, or none may go. */
        const makeRoom = async (ofKind: boolean): Promise<boolean> => {
            if (!mayEvict) return false;
            const oldest = this.#pool(acc).find((x) => x.id !== id && (!ofKind || x.shelf === (this as unknown as SyncedShelf<ShelfEntry>)));
            if (!oldest) return false;
            await oldest.shelf.remove(acc, oldest.id);
            evicted++;
            return true;
        };
        try {
            if (!had) {
                while (this.entries(acc).length + 1 > this.#kind.max) if (!(await makeRoom(true))) throw new ShelfFull();
                const parts = Math.ceil((blob.size + 16) / PART_BYTES);
                if (!local) {
                    const held = () => this.#pool(acc).reduce((n, x) => n + x.entry.parts.length, 0);
                    while (held() + parts > POOL_PARTS) if (!(await makeRoom(false))) throw new ShelfFull();
                }
                const estimate = key.length + JSON.stringify(this.#kind.write({ ...fields, added, size: blob.size } as E)).length + 120 + parts * 67 + ENTRY_OVERHEAD;
                if (status && status.max_bytes && status.bytes + estimate > status.max_bytes && !(await makeRoom(false))) throw new ShelfFull();
                if (status && status.max_entries && status.entries + 1 > status.max_entries && !(await makeRoom(false))) throw new ShelfFull();
            }
            let sealing: Sealing = had && (had.entry.parts.length || local) ? { key: had.entry.key, iv: had.entry.iv, parts: had.entry.parts } : { key: '', iv: '', parts: [] };
            let fresh = false;
            while (!sealing.parts.length && !local) {
                try {
                    sealing = await this.#transfer.put(acc, id, new Uint8Array(await blob.arrayBuffer()));
                    fresh = true;
                } catch (err) {
                    // put retracted what went up of it; room made, it goes again.
                    if (!noRoom(err) || !(await makeRoom(false))) throw this.#refusal(err);
                }
            }
            const entry = { ...(had?.entry ?? {}), ...fields, added, size: blob.size, ...sealing } as E;
            for (;;) {
                try {
                    await this.#sync.set(acc, key, this.#write(entry));
                    break;
                } catch (err) {
                    if (noRoom(err) && (await makeRoom(false))) continue;
                    if (fresh) await this.#transfer.drop(acc, id, sealing.parts.length);
                    throw this.#refusal(err);
                }
            }
            if (fresh) {
                const list = (this.#recent.get(acc) ?? []).filter((r) => this.#now() - r.at <= LATE_MS);
                list.push({ id, at: this.#now(), parts: sealing.parts.length });
                this.#recent.set(acc, list);
            }
            await this.#keep(acc, a, id, blob, entry);
            return { id, evicted };
        } finally {
            if (evicted) this.#onEvicted(acc, evicted);
        }
    }

    /**
     * An item sent: its `used` written again when the one held is more than
     * `USED_STALE_S` old (a GIF sent ten times a day costs one publish).
     */
    async touch(acc: string, id: string): Promise<void> {
        const found = this.entries(acc).find((x) => x.id === id);
        if (!found) return;
        const now = Math.floor(this.#now() / 1000);
        if (now - lastUsed(found.entry) <= USED_STALE_S) return;
        await this.#sync.set(acc, this.#prefix + id, this.#write({ ...found.entry, used: now })).catch((err: unknown) => {
            console.warn('anotherim: a saved item was not marked used', logText(err));
        });
    }

    #write(e: E): Record<string, unknown> {
        return { ...this.#kind.write(e), key: e.key, iv: e.iv, parts: e.parts, ...(e.used !== undefined ? { used: e.used } : {}) };
    }

    #refusal(err: unknown): unknown {
        if (sharedUnsupported(err)) return new ShelfUnsupported();
        if (syncFull(err)) return new ShelfFull();
        return err;
    }

    /** Remove an item: its entry deleted (a tombstone the other devices take), then its parts retracted, its bytes here dropped. */
    async remove(acc: string, id: string): Promise<void> {
        const a = this.#account(acc);
        const parts = this.entries(acc).find((x) => x.id === id)?.entry.parts.length ?? 0;
        this.#drop(acc, a, id);
        this.changed();
        await this.#sync.set(acc, this.#prefix + id, null);
        if (parts) await this.#transfer.drop(acc, id, parts);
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
                console.warn('anotherim: a saved item was not read', logText(err));
                return {};
            });
        }
        if (this.#accounts.get(acc) !== a) return;
        const old = a.held.get(id);
        if (old) URL.revokeObjectURL(old.src);
        a.held.set(id, { blob: typed, src: URL.createObjectURL(typed), meta });
        a.failed.delete(id);
        await this.#cache.put(this.#kind.kind, { key: cacheKey(acc, id), acc, id, blob: typed, meta }).catch((err: unknown) => {
            console.warn('anotherim: a saved item was not cached', logText(err));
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

    /** A turn among the fetches (`FETCHING` at once). */
    #turn(): Promise<void> {
        if (this.#running < FETCHING) {
            this.#running++;
            return Promise.resolve();
        }
        return new Promise((resolve) => this.#queue.push(resolve));
    }

    #done(): void {
        const next = this.#queue.shift();
        if (next) next();
        else this.#running--;
    }

    #fetch(acc: string, a: AccountState, id: string, entry: E): Promise<void> {
        const running = a.busy.get(id);
        if (running) return running;
        if (a.held.has(id) || !entry.parts.length) return Promise.resolve();
        const p = (async () => {
            this.changed();
            await this.#turn();
            try {
                const bytes = await this.#transfer.get(acc, id, entry);
                if (!bytes || (await sha256Hex(bytes)) !== id) {
                    a.failed.set(id, Infinity);
                    console.warn('anotherim: a saved item is not available', id.slice(0, 16));
                    return;
                }
                await this.#keep(acc, a, id, new Blob([bytes as BlobPart], { type: this.#kind.mime(entry) }), entry);
            } catch (err) {
                if (err instanceof PartsMissing) a.gone.add(id);
                else a.failed.set(id, this.#now());
                console.warn('anotherim: a saved item was not fetched', logText(err));
            } finally {
                this.#done();
                a.busy.delete(id);
                this.changed();
            }
        })();
        a.busy.set(id, p);
        return p;
    }
}
