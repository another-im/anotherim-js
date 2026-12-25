import type { SyncEntry, SyncPage } from '../protocol/generated/api.js';
import { wireBool, wireStr } from '../protocol/coerce.js';
import { Observable } from './observable.js';
import { onStoreOpen, type Store } from './store.js';
import { onAccountRemoved } from './per-account.js';

/**
 * The account's sync store (libtacky's module `sync`, docs/protocol/sync-0.md):
 * key/value entries sealed to the account's own devices, merged per key by
 * libtacky (last writer wins on its hybrid clock). libtacky never reads a
 * value: what the drafts, the pins, the workspaces and the chat styles keep
 * there is this app's JSON, under the well-known `shared` keys every host of
 * the user reads (sync-0.md §7.1):
 *
 * - `draft/<chat>` {"text"}            state/draft-sync.ts
 * - `draft-files/<chat>/<id>` {...}    state/draft-files.ts
 * - `pins/<chat>` [{id, at, also}]     state/pins.ts
 * - `msgpin/<chat>/<id>` {"at", "also"} | {"off", "also"}   state/message-pins.ts
 * - `workspaces` {...}                 state/tags.ts
 * - `wspin/<workspace>/<chat>` {"weight"} | {"off"}   state/workspace-pins.ts
 * - `wsmute/<chat>`, `wsraise/<chat>` a word   state/workspace-mutes.ts
 * - `chatstyle/<chat>`, `chatstyle`, `style-publish`   state/chat-style.ts
 * - `hide/<room>/<who>` {"nick", "at"} state/hidden-senders.ts
 *
 * Each account's `shared` namespace is read whole when the store opens (and
 * when an account comes), page by page, and again at `sync <Synced>`; from
 * then on kept by `sync <Changed>`, here or from another device. A write is
 * kept here at once (the views draw it), then sent; libtacky's answer is the
 * entry as stamped.
 *
 * What builds before libtacky 1.3.0-rc9 kept is not carried over
 * (sync-0.md §7.2): nothing is moved into the store, so nothing waits.
 */

export const SHARED_NS = 'shared';

export interface SyncValue {
    value: string;
    /** The entry's stamp on libtacky's hybrid clock, microseconds; 0 for a write not answered yet. */
    ts: number;
    /** The device that wrote it, where it was asked (`sameWriter`), and in which connection it came. */
    dev?: Promise<number>;
    link?: number;
}

/** Someone listening for keys under a prefix. */
/**
 * `read`: told by a whole read of the store (what it holds), not by a change.
 * `was`: the value before; `ts`: the change's stamp, a deletion's too, 0 for a write of this
 * page's own (one of another window of this device has its stamp, and `remote` false).
 */
type Listener = (acc: string, key: string, value: SyncValue | null, remote: boolean, read: boolean, was: SyncValue | undefined, ts: number) => void;

export class SyncStore extends Observable {
    #store: Store;
    /** acc -> key -> value (the `shared` ns). */
    #data = new Map<string, Map<string, SyncValue>>();
    /** Accounts read once at least. */
    #loaded = new Set<string>();
    /** Accounts read again after a `<Synced>` this session: in step with the server, not a copy left from the last run. */
    #synced = new Set<string>();
    #reading = new Map<string, Promise<void>>();
    #listeners = new Set<{ prefix: string; fn: Listener }>();
    /** acc -> key -> the value written here and not answered yet: a read answered meanwhile does not put the older one back. */
    #pending = new Map<string, Map<string, { text: string | null }>>();
    /** Every change taken here takes the next number; acc -> key -> the number of its last change. */
    #seq = 0;
    #changedAt = new Map<string, Map<string, number>>();

    constructor(store: Store) {
        super();
        this.#store = store;
        store.backend.on('sync', 'Changed', (args) => {
            const acc = wireStr(args.acc);
            const ns = wireStr(args.ns);
            const key = wireStr(args.key);
            if (!acc || ns !== SHARED_NS || !key) return;
            const deleted = wireBool(args.deleted);
            const ts = Number(args.ts) || 0;
            this.#take(acc, key, deleted ? null : { value: wireStr(args.value), ts }, wireBool(args.remote), ts);
        });
        store.backend.on('sync', 'Synced', (args) => {
            const acc = wireStr(args.acc);
            if (!acc) return;
            void this.load(acc, true).then(() => {
                if (!this.#loaded.has(acc) || this.#synced.has(acc)) return;
                this.#synced.add(acc);
                this.changed();
            });
        });
        onAccountRemoved(store.backend, (acc) => {
            this.#data.delete(acc);
            this.#loaded.delete(acc);
            this.#synced.delete(acc);
            this.#pending.delete(acc);
            this.#changedAt.delete(acc);
            this.changed();
        });
        for (const acc of Object.keys(store.state.connState)) this.#links.set(acc, 1);
        store.onConnected((acc) => this.#links.set(acc, (this.#links.get(acc) ?? 0) + 1));
        let accounts: readonly string[] = store.state.accounts;
        for (const acc of accounts) void this.load(acc);
        store.subscribe((s) => {
            if (s.accounts === accounts) return;
            accounts = s.accounts;
            for (const acc of accounts) if (!this.#loaded.has(acc)) void this.load(acc);
        });
    }

    /** Whether `acc`'s entries were read once. */
    loaded(acc: string): boolean {
        return this.#loaded.has(acc);
    }

    /**
     * Whether `acc`'s entries were read after a `<Synced>` this session:
     * what another device wrote while this one was away is in. Before it a
     * whole value written here may undo that.
     */
    synced(acc: string): boolean {
        return this.#synced.has(acc);
    }

    /** Resolves once every account the store has now was read (or failed to be). */
    async ready(): Promise<void> {
        await Promise.all(this.#store.state.accounts.map((a) => this.load(a)));
    }

    /**
     * Read `acc`'s `shared` entries whole: joins a read out, unless `fresh`
     * (the store is in step with the server now: `<Synced>`), which reads
     * again; only the newest read's answer is taken.
     */
    load(acc: string, fresh = false): Promise<void> {
        const out = this.#reading.get(acc);
        if (out && !fresh) return out;
        const go: Promise<void> = this.#read(acc, ++this.#reads).finally(() => {
            if (this.#reading.get(acc) === go) this.#reading.delete(acc);
        });
        this.#reading.set(acc, go);
        return go;
    }

    /** Reads begun, numbered; acc -> the number of the newest read taken. */
    #reads = 0;
    #taken = new Map<string, number>();

    async #read(acc: string, n: number): Promise<void> {
        const started = this.#seq;
        const got = new Map<string, SyncValue>();
        let after = '';
        try {
            for (let i = 0; i < 64; i++) {
                const page = await this.#store.api.wire.sync.list<SyncPage>({ acc, ns: SHARED_NS, max: 500, ...(after ? { after } : {}) });
                for (const e of page?.entries ?? []) {
                    if (e.exists === false || e.deleted) continue;
                    got.set(e.key, { value: String(e.value ?? ''), ts: Number(e.ts) || 0 });
                }
                if (!page?.more || !page.last) break;
                after = page.last;
            }
        } catch {
            // A backend without the store, or one not open yet: asked again at <Synced>.
            return;
        }
        // An older read answered after a newer one: stale.
        if ((this.#taken.get(acc) ?? 0) > n) return;
        this.#taken.set(acc, n);
        const was = this.#data.get(acc) ?? new Map<string, SyncValue>();
        // A key changed while the read was out (here or by <Changed>) keeps what that change said: the read's answer is older.
        for (const [k, at] of this.#changedAt.get(acc) ?? []) {
            if (at <= started) continue;
            const now = was.get(k);
            if (now) got.set(k, now);
            else got.delete(k);
        }
        const pending = this.#pending.get(acc);
        for (const [k, v] of pending ?? []) {
            if (v.text === null) got.delete(k);
            else got.set(k, { value: v.text, ts: got.get(k)?.ts ?? 0 });
        }
        this.#data.set(acc, got);
        this.#loaded.add(acc);
        // Tell every key that moved, as <Changed> would have.
        for (const [k, v] of got) {
            const old = was.get(k);
            if (!old || old.value !== v.value) this.#tell(acc, k, v, true, true, old, v.ts);
        }
        for (const [k, old] of was) if (!got.has(k)) this.#tell(acc, k, null, true, true, old, 0);
        this.changed();
    }

    #take(acc: string, key: string, v: SyncValue | null, remote: boolean, ts = v?.ts ?? 0): void {
        // Told before the answer to our newest write of the key: that one came after it.
        const mine = this.#pending.get(acc)?.get(key);
        if (!remote && ts && mine && mine.text !== (v?.value ?? null)) return;
        let m = this.#data.get(acc);
        if (!m) {
            m = new Map();
            this.#data.set(acc, m);
        }
        const old = m.get(key);
        if (v) m.set(key, v);
        else m.delete(key);
        let at = this.#changedAt.get(acc);
        if (!at) {
            at = new Map();
            this.#changedAt.set(acc, at);
        }
        at.set(key, ++this.#seq);
        if ((old?.value ?? null) === (v?.value ?? null)) {
            return;
        }
        this.#tell(acc, key, v, remote, false, old, ts);
        this.changed();
    }

    #tell(acc: string, key: string, v: SyncValue | null, remote: boolean, read: boolean, was: SyncValue | undefined, ts: number): void {
        for (const l of this.#listeners) {
            if (!key.startsWith(l.prefix)) continue;
            try {
                l.fn(acc, key, v, remote, read, was, ts);
            } catch (err) {
                console.error('sync listener failed', err);
            }
        }
    }

    /** Hear every change of a key under `prefix` (a key itself for one): here (remote false) or from another device. */
    on(prefix: string, fn: Listener): () => void {
        const l = { prefix, fn };
        this.#listeners.add(l);
        return () => this.#listeners.delete(l);
    }

    /** The value of `key` on `acc`, undefined when absent. */
    get(acc: string, key: string): SyncValue | undefined {
        return this.#data.get(acc)?.get(key);
    }

    /** The value of `key` as JSON, undefined when absent or unreadable. */
    json<T = unknown>(acc: string, key: string): T | undefined {
        const v = this.get(acc, key);
        if (!v) return undefined;
        try {
            return JSON.parse(v.value) as T;
        } catch {
            return undefined;
        }
    }

    /** Every key of `acc` under `prefix`, with its value. */
    entries(acc: string, prefix = ''): Array<[string, SyncValue]> {
        const m = this.#data.get(acc);
        if (!m) return [];
        return [...m].filter(([k]) => k.startsWith(prefix));
    }

    /**
     * Write `key` on `acc` (a string, else JSON of it); null deletes it.
     * Kept and told here at once; libtacky's refusal (a value past its
     * limits, a backend without the store) rejects, and what was there is
     * read back.
     */
    async set(acc: string, key: string, value: unknown): Promise<void> {
        const text = value === null || value === undefined ? null : typeof value === 'string' ? value : JSON.stringify(value);
        const old = this.get(acc, key);
        if ((old?.value ?? null) === text) return;
        let pending = this.#pending.get(acc);
        if (!pending) {
            pending = new Map();
            this.#pending.set(acc, pending);
        }
        const mine = { text };
        pending.set(key, mine);
        this.#take(acc, key, text === null ? null : { value: text, ts: 0 }, false);
        const { sync } = this.#store.api.wire;
        try {
            const e = text === null ? await sync.delete<SyncEntry>({ acc, ns: SHARED_NS, key }) : await sync.set<SyncEntry>({ acc, ns: SHARED_NS, key, value: text });
            if (pending.get(key) === mine) pending.delete(key);
            if (e && text !== null && this.get(acc, key)?.value === text) {
                this.#data.get(acc)?.set(key, { value: text, ts: Number(e.ts) || 0 });
            }
        } catch (err) {
            if (pending.get(key) === mine) pending.delete(key);
            // Not taken: what was there before stands here again (told to nobody: a listener writing again
            // on every change would go round and round with a backend refusing it), so a later write of the
            // same words goes out; the read below tells what the store really holds.
            if ((this.get(acc, key)?.value ?? null) === text) {
                const m = this.#data.get(acc);
                if (old) m?.set(key, old);
                else m?.delete(key);
            }
            void this.load(acc);
            throw err;
        }
    }

    /** acc -> how often it connected: what came in one connection came in order, with nothing left out. */
    #links = new Map<string, number>();

    /**
     * Whether the device whose change of `key` was just told (`v`, null for a
     * deletion, stamped `ts`) wrote the value before it too (`was`), both in
     * this connection: then it knew that one. False when it cannot be told.
     */
    async sameWriter(acc: string, key: string, v: SyncValue | null, was: SyncValue | undefined, ts: number): Promise<boolean> {
        const link = this.synced(acc) ? this.#links.get(acc) : undefined;
        const now = this.#store.api.wire.sync.get<SyncEntry>({ acc, ns: SHARED_NS, key }).then(
            (e) => (Number(e?.ts) === ts ? Number(e.dev) || 0 : 0),
            () => 0,
        );
        if (v) Object.assign(v, { dev: now, link });
        if (link === undefined || was?.link !== link) return false;
        const [a, b] = await Promise.all([now, was.dev]);
        return a !== 0 && a === b;
    }

    /** `set` that never rejects: for writes nobody waits on (a draft, a pin). */
    put(acc: string, key: string, value: unknown): void {
        this.set(acc, key, value).catch(() => undefined);
    }
}

export function syncStore(store: Store): SyncStore {
    return store.feature('sync', (s) => new SyncStore(s));
}

onStoreOpen((store) => void syncStore(store).ready());
