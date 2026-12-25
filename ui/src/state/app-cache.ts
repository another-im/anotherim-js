import { errorText } from './observable.js';
import { sha256Hex } from './synced-shelf.js';
import type { Attachment } from '../protocol/model.js';
import { isDirectUrl } from './attachments.js';
import { instanceKey } from './webxdc-cards.js';
import type { Store } from './store.js';

/*
 * The webxdc archives this device has, each once for the whole application
 * (docs/webxdc.md "One copy per app"): under the SHA-256 of its bytes as
 * computed here, whatever chat or account it came by, so an app had once is
 * had everywhere. A hash a message claims only looks one up: what is found
 * hashes to it.
 *
 * On disk (IndexedDB) nothing is readable: each archive, and the index that
 * says which there are and who refers to them, is sealed with AES-256-GCM
 * under a key of this installation kept in the backend's store (`KEY`),
 * where the keys of the encrypted attachments are. The files' names are
 * random. Only archives are here, never what an app stores.
 *
 * An archive stays while an account of the device refers to it (a message's
 * card, a file it sent, its saved apps), and at most `MAX_TOTAL` are kept,
 * the longest unused going first.
 */

/** The installation setting with the sealing key, base64. */
export const KEY = 'app_cache_key';
/** One archive's most: libtacky's reader takes no larger. */
export const MAX_ONE = 32 * 1024 * 1024;
export const MAX_TOTAL = 128 * 1024 * 1024;
/** The names one account keeps on one archive, the oldest forgotten first. */
const MAX_NAMES = 200;

/** Where the sealed bytes lie. */
export interface SealedFiles {
    get(name: string): Promise<Uint8Array | null>;
    put(name: string, bytes: Uint8Array): Promise<void>;
    delete(name: string): Promise<void>;
    clear(): Promise<void>;
}

interface Item {
    /** The file it is in. */
    file: string;
    size: number;
    used: number;
    /** By account: what it knows the archive by (`cardName`, `sentName`, `savedName`). */
    refs: Record<string, string[]>;
}

type Index = Record<string, Item>;

const INDEX = 'index';
/** What a saved app of an account's is known by: its id on the shelf, the hash. */
export const savedName = (id: string) => `saved|${id}`;

/** What a message's app is known by: the message, never its file's address (the same one under another message is another card). */
export function cardName(acc: string, chat: string, appId: string, msg: string): string {
    return `card|${instanceKey(acc, chat, appId)}|${msg}`;
}

/** What an app sent from here is known by, before its message has a key or an address. */
export function sentName(acc: string, chat: string, appId: string): string {
    return `sent|${instanceKey(acc, chat, appId)}`;
}

const HEX64 = /^[0-9a-f]{64}$/;

/** The SHA-256 a message claims for its file, '' for none: its share's, or a direct file's address. */
export function claimedHash(a: Attachment): string {
    const said = String(a.sha256 ?? '').toLowerCase();
    if (HEX64.test(said)) return said;
    const direct = isDirectUrl(a.url) ? (/^p2p:([0-9a-fA-F]{64})\//.exec(a.url)?.[1] ?? '').toLowerCase() : '';
    return direct;
}

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export class AppCache {
    #files: SealedFiles;
    #settings: { read(key: string): Promise<string>; set(key: string, value: string): void };
    #now: () => number;
    #max: number;
    #listeners = new Set<() => void>();
    /** Accounts logged out: what still comes in for one is not kept. */
    #gone = new Set<string>();
    #turn: Promise<unknown> = Promise.resolve();

    constructor(files: SealedFiles, settings: { read(key: string): Promise<string>; set(key: string, value: string): void }, opts: { now?: () => number; max?: number } = {}) {
        this.#files = files;
        this.#settings = settings;
        this.#now = opts.now ?? Date.now;
        this.#max = opts.max ?? MAX_TOTAL;
    }

    /** Told when an archive or a name for one is added: a card with none may have one now. */
    subscribe(fn: () => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /** Keep `bytes` for `acc` under `names`; their hash. Nothing is thrown: a cache that cannot keep keeps nothing. */
    async put(acc: string, bytes: Uint8Array, names: string[]): Promise<string> {
        const sha = await sha256Hex(bytes);
        if (!bytes.length || bytes.length > Math.min(MAX_ONE, this.#max)) return sha;
        let made = '';
        const added = await this.#change(async (index, key) => {
            if (this.#gone.has(acc)) return false;
            const had = index[sha];
            if (had && this.#named(had, acc, names)) return false;
            if (!had) {
                const file = crypto.randomUUID();
                made = file;
                await this.#files.put(file, await seal(key, bytes, file));
                index[sha] = { file, size: bytes.length, used: this.#now(), refs: {} };
                await this.#trim(index, sha);
            }
            this.#name(index[sha]!, acc, names);
            return true;
        });
        // The index was not written: a file it does not name is nobody's.
        if (added === null && made) await this.#files.delete(made).catch(() => undefined);
        if (added) for (const fn of [...this.#listeners]) fn();
        return sha;
    }

    /**
     * The archive known by one of `names`, else the one whose hash is
     * `claimed`; null when none is here. `acc` refers to it from then on.
     */
    async find(acc: string, names: string[], claimed = ''): Promise<Uint8Array | null> {
        let found: Uint8Array | null = null;
        await this.#change(async (index, key) => {
            if (this.#gone.has(acc)) return false;
            const known = Object.keys(index).find((sha) => Object.values(index[sha]!.refs).some((of) => of.some((n) => names.includes(n))));
            const sha = known ?? (Object.hasOwn(index, claimed) ? claimed : '');
            const item = index[sha];
            if (!item) return false;
            const sealed = await this.#files.get(item.file).catch(() => null);
            const bytes = sealed && (await open(key, sealed, item.file));
            if (!bytes || (await sha256Hex(bytes)) !== sha) {
                await this.#drop(index, sha);
                return true;
            }
            found = bytes;
            item.used = this.#now();
            this.#name(item, acc, names);
            return true;
        });
        return found;
    }

    /** Whether one of `names` is an archive here. */
    async has(names: string[]): Promise<boolean> {
        let yes = false;
        await this.#change(async (index) => {
            yes = Object.values(index).some((i) => Object.values(i.refs).some((of) => of.some((n) => names.includes(n))));
            return false;
        });
        return yes;
    }

    /** `acc` no longer knows an archive by `names` (by any, without them); one nobody refers to goes. Whether it was done. */
    async forget(acc: string, names?: string[]): Promise<boolean> {
        if (!names) this.#gone.add(acc);
        return this.#change(async (index) => {
            let any = false;
            for (const [sha, item] of Object.entries(index)) {
                const had = item.refs[acc];
                if (!had) continue;
                const left = names ? had.filter((n) => !names.includes(n)) : [];
                if (names && left.length === had.length) continue;
                any = true;
                if (left.length) item.refs[acc] = left;
                else delete item.refs[acc];
                if (!Object.keys(item.refs).length) await this.#drop(index, sha);
            }
            return any;
        }).then((r) => r !== null);
    }

    /** `acc` is signed in (again). */
    welcome(acc: string): void {
        this.#gone.delete(acc);
    }

    /** Everything gone, the key with it (Start over, no account left). */
    async clear(): Promise<boolean> {
        return this.#lock(async () => {
            await this.#files.clear();
            this.#settings.set(KEY, '');
            return true;
        }).catch(() => false);
    }

    #named(item: Item, acc: string, names: string[]): boolean {
        const had = item.refs[acc];
        return !!had && names.every((n) => had.includes(n));
    }

    #name(item: Item, acc: string, names: string[]): void {
        const had = item.refs[acc] ?? [];
        item.refs[acc] = [...had.filter((n) => !names.includes(n)), ...names].slice(-MAX_NAMES);
    }

    async #drop(index: Index, sha: string): Promise<void> {
        const item = index[sha];
        if (!item) return;
        delete index[sha];
        await this.#files.delete(item.file);
    }

    /** Within the bound, the longest unused first, never `keep`. */
    async #trim(index: Index, keep: string): Promise<void> {
        const byUse = Object.entries(index).sort((a, b) => a[1].used - b[1].used);
        let total = byUse.reduce((n, [, i]) => n + i.size, 0);
        for (const [sha, item] of byUse) {
            if (total <= this.#max) return;
            if (sha === keep) continue;
            total -= item.size;
            await this.#drop(index, sha);
        }
    }

    /** One at a time, in every window of the application that shares the files. */
    #lock<T>(fn: () => Promise<T>): Promise<T> {
        const turn = this.#turn.then(async () => {
            const locks = typeof navigator === 'undefined' ? undefined : (navigator as { locks?: LockManager }).locks;
            return locks ? ((await locks.request('anotherim-app-cache', fn)) as T) : fn();
        });
        this.#turn = turn.catch(() => undefined);
        return turn;
    }

    /** Run `fn` over the index and write it when it says so; null where the cache cannot be used now. */
    #change(fn: (index: Index, key: CryptoKey) => Promise<boolean>): Promise<boolean | null> {
        return this.#lock(async () => {
            const raw = await this.#settings.read(KEY);
            let key: CryptoKey;
            let index: Index = {};
            if (raw) {
                key = await cryptoKey(unb64(raw));
                const sealed = await this.#files.get(INDEX);
                const text = sealed && (await open(key, sealed, INDEX));
                if (text) index = JSON.parse(new TextDecoder().decode(text)) as Index;
                // Sealed under another key: nothing in it can be read.
                else if (sealed) await this.#files.clear();
            } else {
                const bytes = crypto.getRandomValues(new Uint8Array(32));
                await this.#files.clear();
                this.#settings.set(KEY, b64(bytes));
                key = await cryptoKey(bytes);
            }
            const changed = await fn(index, key);
            if (changed) await this.#files.put(INDEX, await seal(key, new TextEncoder().encode(JSON.stringify(index)), INDEX));
            return changed;
        }).catch((err: unknown) => {
            console.warn('anotherim: the cache of apps was not used', errorText(err));
            return null;
        });
    }
}

const cryptoKey = (raw: Uint8Array) => crypto.subtle.importKey('raw', raw as Uint8Array<ArrayBuffer>, 'AES-GCM', false, ['encrypt', 'decrypt']);
const params = (iv: Uint8Array, name: string) => ({ name: 'AES-GCM', iv: iv as Uint8Array<ArrayBuffer>, additionalData: new TextEncoder().encode(name) });

/** `bytes` sealed for the file `name`: a fresh IV, then the ciphertext. */
async function seal(key: CryptoKey, bytes: Uint8Array, name: string): Promise<Uint8Array> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const body = new Uint8Array(await crypto.subtle.encrypt(params(iv, name), key, bytes as Uint8Array<ArrayBuffer>));
    const out = new Uint8Array(iv.length + body.length);
    out.set(iv);
    out.set(body, iv.length);
    return out;
}

async function open(key: CryptoKey, sealed: Uint8Array, name: string): Promise<Uint8Array | null> {
    try {
        return new Uint8Array(await crypto.subtle.decrypt(params(sealed.slice(0, 12), name), key, sealed.slice(12)));
    } catch {
        return null;
    }
}

/** Kept for this session only (no IndexedDB, a test). */
export function memoryFiles(held = new Map<string, Uint8Array>()): SealedFiles {
    return {
        get: async (name) => held.get(name) ?? null,
        put: async (name, bytes) => void held.set(name, bytes),
        delete: async (name) => void held.delete(name),
        clear: async () => held.clear(),
    };
}

const DB = 'anotherim-apps';

function idbFiles(): SealedFiles | null {
    if (typeof indexedDB === 'undefined') return null;
    const run = async <T>(mode: IDBTransactionMode, ask: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
            const req = indexedDB.open(DB, 1);
            req.onupgradeneeded = () => req.result.createObjectStore('files');
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        try {
            return await new Promise<T>((resolve, reject) => {
                const tx = db.transaction('files', mode);
                const req = ask(tx.objectStore('files'));
                tx.oncomplete = () => resolve(req.result);
                tx.onerror = tx.onabort = () => reject(tx.error);
            });
        } finally {
            db.close();
        }
    };
    return {
        get: async (name) => {
            const v: unknown = await run('readonly', (s) => s.get(name) as IDBRequest<unknown>);
            return v instanceof Uint8Array ? v : null;
        },
        put: async (name, bytes) => void (await run('readwrite', (s) => s.put(bytes, name))),
        delete: async (name) => void (await run('readwrite', (s) => s.delete(name))),
        clear: async () => void (await run('readwrite', (s) => s.clear())),
    };
}

/** The application's cache; `files` for a test. */
export function appCache(store: Store, files?: SealedFiles): AppCache {
    return store.feature('app-cache', (s) => new AppCache(files ?? idbFiles() ?? memoryFiles(), s.settings));
}
