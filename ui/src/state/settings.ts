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
    #pending = new Map<string, Promise<string>>();
    #listeners = new Set<Listener>();

    constructor(backend: Backend, api: TackyApi) {
        this.#api = api;
        backend.on('setting', 'Changed', (args) => {
            const key = typeof args.key === 'string' ? args.key : '';
            if (!key) return;
            const value = args.value === undefined || args.value === null ? '' : String(args.value);
            this.#store(key, value);
        });
    }

    /** Read the keys a view needs before it draws; one request per key. */
    async load(keys: readonly string[]): Promise<void> {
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

    /** Ask the backend (once per key at a time) and cache the answer. */
    read(key: string): Promise<string> {
        const inflight = this.#pending.get(key);
        if (inflight) return inflight;
        const p = this.#api
            .settingGet(key)
            .then((v) => {
                const value = v ?? '';
                this.#store(key, value);
                return value;
            })
            .finally(() => this.#pending.delete(key));
        this.#pending.set(key, p);
        return p;
    }

    set(key: string, value: string): void {
        this.#api.settingSet(key, value);
        this.#store(key, value);
    }

    subscribe(fn: Listener): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    #store(key: string, value: string): void {
        if (this.#values.get(key) === value) return;
        this.#values.set(key, value);
        for (const fn of [...this.#listeners]) fn(key, value);
    }
}
