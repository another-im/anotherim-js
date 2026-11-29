import type { SyncEntry, SyncPage, SyncStatus } from '../protocol/generated/api.js';
import { wireBool, wireStr } from '../protocol/coerce.js';
import { t } from '../i18n/index.js';
import { Observable } from './observable.js';
import { onStoreOpen, type Store } from './store.js';
import { onAccountRemoved } from './per-account.js';

/**
 * The account's sync store (libtacky's module `sync`, docs/protocol/sync-0.md):
 * key/value entries sealed to the account's own devices, merged per key by
 * libtacky (last writer wins on its hybrid clock). libtacky never reads a
 * value: what the drafts, the pins, the workspaces and the chat styles keep
 * there is this app's JSON, under the well-known `shared` keys every host of
 * the user reads (sync-0.md §7.2):
 *
 * - `draft/<chat>` {"text"}            state/draft-sync.ts
 * - `pins/<chat>` [{id, at, also}]     state/pins.ts
 * - `workspaces` {...}                 state/tags.ts
 * - `chatstyle/<chat>`, `chatstyle`, `style-publish`   state/chat-style.ts
 *
 * Each account's `shared` namespace is read whole when the store opens (and
 * when an account comes), page by page, and again at `sync <Synced>`; from
 * then on kept by `sync <Changed>`, here or from another device. A write is
 * kept here at once (the views draw it), then sent; libtacky's answer is the
 * entry as stamped.
 *
 * libtacky's one-time move of the older feature nodes into the store
 * (sync-0.md §7) puts the pins, workspaces and chat styles with their old
 * stamps, some while after the store opens. A write here before it would be
 * newer and win over the moved value for good (last writer wins), so a
 * write of a moved key (`movedKey`) is refused with `MovingError` until
 * `sync status` says `migrated` for the account; the status is asked with
 * every whole read. Drafts are not held: words typed here are newer than a
 * moved draft by the user's own doing.
 */

export const SHARED_NS = 'shared';

/** Whether libtacky's move puts `key` (sync-0.md §7.2): written here only once the move is done. */
export function movedKey(key: string): boolean {
    return key === 'workspaces' || key === 'chatstyle' || key === 'style-publish' || key.startsWith('pins/') || key.startsWith('chatstyle/');
}

/** A write of a moved key before the account's move is done (`SyncStore.set`). */
export class MovingError extends Error {
    constructor() {
        super(t('Still moving your synced settings. Try again soon.'));
        this.name = 'MovingError';
    }
}

export interface SyncValue {
    value: string;
    /** The entry's stamp on libtacky's hybrid clock, microseconds; 0 for a write not answered yet. */
    ts: number;
}

/** Someone listening for keys under a prefix. */
/** `read`: told by a whole read of the store (what it holds), not by a change. */
type Listener = (acc: string, key: string, value: SyncValue | null, remote: boolean, read: boolean) => void;

export class SyncStore extends Observable {
    #store: Store;
    /** acc -> key -> value (the `shared` ns). */
    #data = new Map<string, Map<string, SyncValue>>();
    /** Accounts read once at least. */
    #loaded = new Set<string>();
    /** Accounts read again after a `<Synced>` this session: in step with the server, not a copy left from the last run. */
    #synced = new Set<string>();
    /** Accounts whose move into the store is done, read after it (`migrated`). */
    #migrated = new Set<string>();
    #reading = new Map<string, Promise<void>>();
    #listeners = new Set<{ prefix: string; fn: Listener }>();
    /** acc -> key -> the value written here and not answered yet: a read answered meanwhile does not put the older one back. */
    #pending = new Map<string, Map<string, string | null>>();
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
            this.#take(acc, key, deleted ? null : { value: wireStr(args.value), ts }, wireBool(args.remote));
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
        store.backend.on('sync', 'Migrated', (args) => {
            const acc = wireStr(args.acc);
            if (!acc) return;
            void this.load(acc, true);
            if ((Number(args.moved) || 0) > 0) store.ui.toast(t('Synced settings moved to the new store'));
        });
        onAccountRemoved(store.backend, (acc) => {
            this.#data.delete(acc);
            this.#loaded.delete(acc);
            this.#migrated.delete(acc);
            this.#synced.delete(acc);
            this.#pending.delete(acc);
            this.#changedAt.delete(acc);
            this.changed();
        });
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
     * Whether libtacky's move into `acc`'s store is done and its entries
     * were read after it: until then the moved keys (`movedKey`) are not
     * written here, and what the store holds of them may not be all.
     */
    migrated(acc: string): boolean {
        return this.#migrated.has(acc);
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
        // Asked before the entries, beside them: libtacky answers in order, so `migrated` then means the
        // read after it holds what was moved. Refused: as not moved yet, asked again at the next read.
        const migrated = this.#migrated.has(acc)
            ? null
            : this.#store.api.wire.sync.status<SyncStatus>({ acc }).then(
                  (st) => !!st?.migrated,
                  () => false,
              );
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
        // Answered before the list (in order): taken with it.
        const moved = migrated ? await migrated : true;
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
            if (v === null) got.delete(k);
            else got.set(k, { value: v, ts: got.get(k)?.ts ?? 0 });
        }
        this.#data.set(acc, got);
        this.#loaded.add(acc);
        if (moved) this.#migrated.add(acc);
        // Tell every key that moved, as <Changed> would have.
        for (const [k, v] of got) {
            const old = was.get(k);
            if (!old || old.value !== v.value) this.#tell(acc, k, v, true, true);
        }
        for (const k of was.keys()) if (!got.has(k)) this.#tell(acc, k, null, true, true);
        this.changed();
    }

    #take(acc: string, key: string, v: SyncValue | null, remote: boolean): void {
        const pending = this.#pending.get(acc);
        if (!remote && pending?.has(key)) {
            const want = pending.get(key);
            if ((want ?? null) === (v ? v.value : null)) pending.delete(key);
        }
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
        this.#tell(acc, key, v, remote);
        this.changed();
    }

    #tell(acc: string, key: string, v: SyncValue | null, remote: boolean, read = false): void {
        for (const l of this.#listeners) {
            if (!key.startsWith(l.prefix)) continue;
            try {
                l.fn(acc, key, v, remote, read);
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
     * read back. A moved key before the account's move is done rejects
     * with `MovingError`, nothing kept or sent.
     */
    async set(acc: string, key: string, value: unknown): Promise<void> {
        if (movedKey(key) && !this.#migrated.has(acc)) {
            // The first read may be out still, its answer saying so.
            await this.load(acc).catch(() => undefined);
            if (!this.#migrated.has(acc)) throw new MovingError();
        }
        const text = value === null || value === undefined ? null : typeof value === 'string' ? value : JSON.stringify(value);
        const old = this.get(acc, key);
        if ((old?.value ?? null) === text) return;
        let pending = this.#pending.get(acc);
        if (!pending) {
            pending = new Map();
            this.#pending.set(acc, pending);
        }
        pending.set(key, text);
        this.#take(acc, key, text === null ? null : { value: text, ts: 0 }, false);
        const { sync } = this.#store.api.wire;
        try {
            const e = text === null ? await sync.delete<SyncEntry>({ acc, ns: SHARED_NS, key }) : await sync.set<SyncEntry>({ acc, ns: SHARED_NS, key, value: text });
            if (pending.get(key) === text) pending.delete(key);
            if (e && text !== null && this.get(acc, key)?.value === text) {
                this.#data.get(acc)?.set(key, { value: text, ts: Number(e.ts) || 0 });
            }
        } catch (err) {
            if (pending.get(key) === text) pending.delete(key);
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

    /** `set` that never rejects: for writes nobody waits on (a draft, a pin). */
    put(acc: string, key: string, value: unknown): void {
        this.set(acc, key, value).catch(() => undefined);
    }
}

export function syncStore(store: Store): SyncStore {
    return store.feature('sync', (s) => new SyncStore(s));
}

onStoreOpen((store) => void syncStore(store).ready());
