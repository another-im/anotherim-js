import type { Store } from './store.js';
import { Observable } from './observable.js';
import { SENT_FILES_CAP, SENT_FILES_CAP_DEFAULT } from './preferences.js';
import type { OutboxTrim } from '../protocol/transport.js';

/**
 * The bound on the copies of sent files the shell keeps.
 *
 * Where the backend uploads a file itself (`Transport.hostUploads`, the
 * desktop and Android shells), a file sent from here is first copied into
 * the shell's own `outbox/` (`TransportFiles.keep`), so the backend has a
 * path to upload from and a failed upload can be retried from the same bytes
 * after a restart. Nothing removed those copies, and the folder grew by
 * every file ever sent. The user's call (2026-10-01): keep them as the local
 * copy of what was sent, bounded by a size -- the oldest go first, and a
 * copy whose upload has not succeeded is never removed, since it is all a
 * Retry has (`message pending_uploads` names those, across every account).
 *
 * A sent file whose copy is gone is whole on the server, and its row shows
 * it from its url, downloaded or previewed like a received file; only a
 * failed upload whose file is gone has nothing left to send
 * (`AppState.goneFiles`).
 *
 * The bound is applied when the store opens, after each upload that
 * succeeds (`file <Update>` done, direction upload), when the cap is
 * changed, and by "Clear sent-file copies now" (`clear`). Runs are
 * serialised: one at a time, and a request made during one runs once more
 * after it, so the last cap asked for is the one in force.
 *
 * A copy just kept is on no backend list until `send_file`/`send_album`
 * has written its row: the page makes the thumbnail first, and an album
 * waits for all its files. The page holds those paths here (`hold`, until
 * `release`) and every run keeps them too, and the shell leaves a copy
 * kept in the last minutes alone besides (the audit of 2026-10-26,
 * finding 6: a trim in that moment removed the copy the send then named).
 */
export class Outbox extends Observable {
    #store: Store;
    /** The folder's bytes as last read; null until asked. */
    #usage: number | null = null;
    #running: Promise<void> | null = null;
    #again = false;
    #off: Array<() => void> = [];
    /** Paths kept for a send whose row the backend has not written yet, and how many sends hold each. */
    #held = new Map<string, number>();

    constructor(store: Store) {
        super();
        this.#store = store;
    }

    /** Whether this build keeps copies at all: the shell's folder, and a backend that uploads from it. */
    get available(): boolean {
        return this.#store.backend.hostUploads && typeof this.#store.backend.files?.outboxTrim === 'function';
    }

    /** The cap in bytes, the stored setting or the default. */
    get cap(): number {
        const n = Number(this.#store.settings.get(SENT_FILES_CAP, SENT_FILES_CAP_DEFAULT));
        return Number.isFinite(n) && n >= 0 ? n : Number(SENT_FILES_CAP_DEFAULT);
    }

    setCap(bytes: number): void {
        this.#store.settings.set(SENT_FILES_CAP, String(Math.max(0, Math.floor(bytes))));
        // `settings.subscribe` below runs the trim.
    }

    /** The folder's bytes as last read (`refreshUsage`), or null before the first read. */
    get usage(): number | null {
        return this.#usage;
    }

    /** What the store-open hook runs: watch for uploads that finish, and apply the bound now. */
    start(): void {
        if (!this.available || this.#off.length) return;
        const { backend } = this.#store;
        this.#off.push(
            backend.on('file', 'Update', (args) => {
                if (String(args.direction ?? '') === 'upload' && String(args.state ?? '') === 'done') this.trim();
            }),
            this.#store.settings.subscribe((key) => {
                if (key === SENT_FILES_CAP) this.trim();
            }),
        );
        this.trim();
    }

    stop(): void {
        for (const off of this.#off.splice(0)) off();
    }

    /**
     * Bring the folder under the cap (the stored one, or `cap`); resolves
     * when done. A stored `0` is Unlimited (the cache limit's last choice,
     * 2026-11-01): nothing is trimmed, the size is read again for the
     * Clear cache row. A `cap` given is that bound, `0` none left.
     */
    trim(cap?: number): Promise<void> {
        if (!this.available) return Promise.resolve();
        if (cap === undefined && this.cap === 0) return this.refreshUsage();
        cap ??= this.cap;
        if (this.#running) {
            this.#again = true;
            return this.#running;
        }
        this.#running = this.#run(cap).finally(() => {
            this.#running = null;
            if (this.#again) {
                this.#again = false;
                void this.trim();
            }
        });
        return this.#running;
    }

    /** "Clear sent-file copies now": every copy but the pending ones. */
    async clear(): Promise<OutboxTrim | null> {
        if (!this.available) return null;
        const keep = await this.#pending();
        const r = await this.#store.backend.files!.outboxTrim!(0, keep);
        this.#usage = r.left;
        this.changed();
        return r;
    }

    /** Keeps (`files.keep`) not answered yet: a run waits for them, since their paths are not known. */
    #keeping = 0;
    #kept: Array<() => void> = [];

    /**
     * A copy being kept: `keep` is `files.keep(...)`; its path is held as
     * soon as it is answered (until `release`), and a run asked meanwhile
     * waits for it rather than trimming a folder that holds a copy whose
     * path it cannot name yet.
     */
    async keeping(keep: Promise<string>): Promise<string> {
        this.#keeping++;
        try {
            const path = await keep;
            this.hold(path);
            return path;
        } finally {
            if (--this.#keeping === 0) for (const done of this.#kept.splice(0)) done();
        }
    }

    #settled(): Promise<void> {
        return this.#keeping ? new Promise((r) => this.#kept.push(r)) : Promise.resolve();
    }

    /** Keep `path` out of every run until `release`: a copy on its way to the backend's row. */
    hold(path: string): void {
        this.#held.set(path, (this.#held.get(path) ?? 0) + 1);
    }

    /** The send that held `path` is with the backend now (or was dropped). */
    release(path: string): void {
        const n = (this.#held.get(path) ?? 0) - 1;
        if (n > 0) this.#held.set(path, n);
        else this.#held.delete(path);
    }

    /** The paths held now. */
    get held(): string[] {
        return [...this.#held.keys()];
    }

    /** Read the folder's size again, for Preferences. */
    async refreshUsage(): Promise<void> {
        const files = this.#store.backend.files;
        if (!this.available || !files?.outboxUsage) return;
        try {
            const n = await files.outboxUsage();
            if (n !== this.#usage) {
                this.#usage = n;
                this.changed();
            }
        } catch {
            // The folder's size is a nicety; the bound does not wait on it.
        }
    }

    async #run(cap: number): Promise<void> {
        try {
            const keep = await this.#pending();
            const r = await this.#store.backend.files!.outboxTrim!(cap, keep);
            if (r.left !== this.#usage) {
                this.#usage = r.left;
                this.changed();
            }
        } catch (err) {
            console.error('anotherim: the sent-file copies could not be trimmed', err);
        }
    }

    /**
     * The paths still needed, from every account: the outbox is one folder
     * for the profile, and a row of any account may be waiting on a Retry.
     * An account that does not answer keeps the run from removing anything
     * -- its pending files are unknown, and a copy removed is gone for good.
     */
    async #pending(): Promise<string[]> {
        const { api, state } = this.#store;
        const held = [...this.#held.keys()];
        const accounts = state.accounts.length ? state.accounts : await api.accountList();
        const lists = await Promise.all(accounts.map((acc) => api.messagePendingUploads(acc)));
        // Held before the answers and after them: a path released meanwhile
        // may have its row only after the backend answered.
        const keep = new Set<string>(held);
        for (const list of lists) for (const p of list) if (p.path) keep.add(p.path);
        await this.#settled();
        for (const p of this.#held.keys()) keep.add(p);
        return [...keep];
    }
}

export function outbox(store: Store): Outbox {
    return store.feature('outbox', (s) => new Outbox(s));
}
