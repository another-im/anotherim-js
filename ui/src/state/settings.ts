import type { Backend } from '../protocol/backend.js';
import type { TackyApi } from '../protocol/api.js';

type Listener = (key: string, value: string) => void;

/**
 * tacky's `setting` table, read through and cached: `AppSettings.cpp`'s job.
 *
 * `setting get` answers `""` for a key never written, which callers read as
 * "keep the default" -- so a default lives with the caller (`get(key, dflt)`),
 * not here. Writes are notifies applied optimistically, and `setting
 * <Changed>` keeps the cache honest when another frontend (the Qt client on
 * the same store, or a second tab) writes one.
 *
 * Only for what belongs to the profile. What belongs to this browser alone
 * (the theme pick, a remembered pane width) stays in localStorage.
 */
export class Settings {
    #api: TackyApi;
    #values = new Map<string, string>();
    /** The read out per key, with the write generation it started at. */
    #pending = new Map<string, { gen: number; p: Promise<string> }>();
    /**
     * A counter that every read's start and every write (our `set`, a
     * `<Changed>`) takes the next number of, and the number of each key's
     * last write: a read whose answer comes back after a write to its key
     * answers what was there before that write, which must not undo it.
     */
    #gen = 0;
    #written = new Map<string, number>();
    #listeners = new Set<Listener>();

    constructor(backend: Backend, api: TackyApi) {
        this.#api = api;
        backend.on('setting', 'Changed', (args) => {
            const key = typeof args.key === 'string' ? args.key : '';
            // An account's own setting (`setting set -acc`, e.g. retract_hint)
            // is not the installation's: its owner (state/retract-hint.ts) keeps it.
            if (!key || (typeof args.acc === 'string' && args.acc !== '')) return;
            const value = args.value === undefined || args.value === null ? '' : String(args.value);
            this.#wrote(key);
            this.#store(key, value);
        });
    }

    /**
     * Read the keys a view needs before it draws, in one request (`setting
     * get_many`): Preferences reads some forty-five at the start, which were
     * as many round trips. A key already being read, by a read that went out
     * after its last write, is joined rather than asked again; each key
     * keeps its own number, so a write to one wins over this answer's value
     * for it while the others take theirs.
     */
    async load(keys: readonly string[]): Promise<void> {
        const ask = [...new Set(keys)].filter((k) => !this.#joinable(k));
        if (ask.length > 1) {
            const values = this.#api.settingGetMany(ask);
            for (const key of ask) {
                this.#track(
                    key,
                    values.then((v) => {
                        if (!Object.prototype.hasOwnProperty.call(v, key)) throw new Error(`setting ${key} not read`);
                        return v[key] ?? '';
                    }),
                );
            }
        }
        await Promise.all(keys.map((k) => this.read(k).catch(() => '')));
    }

    /** The cached value, or `dflt` when unread or never written. */
    get(key: string, dflt = ''): string {
        const v = this.#values.get(key);
        return v === undefined || v === '' ? dflt : v;
    }

    /** True when the key was written at all -- `""` included, for keys where it is a real value. */
    has(key: string): boolean {
        return this.#values.has(key);
    }

    /**
     * Ask the backend (once per key at a time) and cache the answer. A key
     * written since the read went out keeps what was written, and the read
     * answers that; a read asked after a write never joins one sent before
     * it, so its answer is the store's after the write (libtacky commits a
     * `setting set` before it answers anything sent later).
     */
    read(key: string): Promise<string> {
        const inflight = this.#pending.get(key);
        if (inflight && this.#joinable(key)) return inflight.p;
        return this.#track(key, this.#api.settingGet(key));
    }

    /** A read of the key is out and went out after the key's last write. */
    #joinable(key: string): boolean {
        const inflight = this.#pending.get(key);
        return !!inflight && inflight.gen > (this.#written.get(key) ?? 0);
    }

    /** Cache what `answer` says of the key unless the key was written since it was asked. */
    #track(key: string, answer: Promise<string>): Promise<string> {
        const gen = ++this.#gen;
        const p = answer
            .then((v) => {
                const value = v ?? '';
                if ((this.#written.get(key) ?? 0) > gen) return this.#values.get(key) ?? value;
                this.#store(key, value);
                return value;
            })
            .finally(() => {
                if (this.#pending.get(key)?.p === p) this.#pending.delete(key);
            });
        this.#pending.set(key, { gen, p });
        return p;
    }

    set(key: string, value: string): void {
        this.#api.settingSet(key, value);
        this.#wrote(key);
        this.#store(key, value);
    }

    subscribe(fn: Listener): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    #wrote(key: string): void {
        this.#written.set(key, ++this.#gen);
    }

    #store(key: string, value: string): void {
        if (this.#values.get(key) === value) return;
        this.#values.set(key, value);
        for (const fn of [...this.#listeners]) fn(key, value);
    }
}
