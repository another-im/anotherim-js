import type { Store } from './store.js';
import { t } from '../i18n/index.js';

/**
 * The link's traffic for the list header (the user, 2026-09-28: "network
 * activity indicator and traffic counter, should be optional and switchable
 * off"): the bytes an account's connection has carried, asked of tacky's
 * `conn traffic` once a second while `start`ed, and `active` for the tick
 * after the count moved, which the mark beside the numbers lights on.
 * Nothing is asked while stopped (the setting off, the account offline, the
 * list not on screen), so an indicator switched off costs nothing. The
 * counts are the session's since it was made, every connection counted.
 */
export interface TrafficState {
    rx: number;
    tx: number;
    active: boolean;
    known: boolean;
}

const NONE: TrafficState = { rx: 0, tx: 0, active: false, known: false };

type Listener = () => void;

export class Traffic {
    #store: Store;
    #byAcc = new Map<string, TrafficState>();
    #timers = new Map<string, ReturnType<typeof setInterval>>();
    #asking = new Set<string>();
    #listeners = new Set<Listener>();

    constructor(store: Store) {
        this.#store = store;
    }

    subscribe(fn: Listener): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    of(acc: string): TrafficState {
        return this.#byAcc.get(acc) ?? NONE;
    }

    /** Ask now and on every tick from here on; the first answer is the baseline. */
    start(acc: string, tickMs = 1000): void {
        if (!acc || this.#timers.has(acc)) return;
        this.#timers.set(
            acc,
            setInterval(() => void this.poll(acc), tickMs),
        );
        void this.poll(acc);
    }

    /** No more ticks, and the count forgotten. */
    stop(acc: string): void {
        const timer = this.#timers.get(acc);
        if (timer !== undefined) clearInterval(timer);
        this.#timers.delete(acc);
        if (this.#byAcc.delete(acc)) this.#changed();
    }

    running(acc: string): boolean {
        return this.#timers.has(acc);
    }

    /** One tick: ask, unless the last question is still out. */
    async poll(acc: string): Promise<void> {
        if (this.#asking.has(acc)) return;
        this.#asking.add(acc);
        try {
            const got = await this.#store.backend.request<{ rx: number; tx: number }>('conn', 'traffic', { acc });
            this.apply(acc, Number(got?.rx ?? 0), Number(got?.tx ?? 0));
        } catch {
            // An older backend without `conn traffic`, or the link down: the
            // numbers stay where they were until the next tick.
        } finally {
            this.#asking.delete(acc);
        }
    }

    /** An answer landed (public for the tests). */
    apply(acc: string, rx: number, tx: number): void {
        if (!this.#timers.has(acc)) return;
        const was = this.of(acc);
        // The first answer sets the baseline: a count that was already there
        // when the meter started is history, not activity.
        const moved = was.known && (rx !== was.rx || tx !== was.tx);
        const next: TrafficState = { rx, tx, active: moved, known: true };
        if (was.known && was.rx === rx && was.tx === tx && was.active === moved) return;
        this.#byAcc.set(acc, next);
        this.#changed();
    }

    #changed(): void {
        for (const fn of this.#listeners) fn();
    }
}

export function traffic(store: Store): Traffic {
    return store.feature('traffic', (s) => new Traffic(s));
}

/** A byte count the short way: 999 B, 1.5 KB, 20 KB, 3.5 MB, 2.00 GB. */
export function shortBytes(bytes: number): string {
    if (bytes < 1024) return t('{n} B', { n: bytes });
    if (bytes < 1024 * 1024) return t('{n} KB', { n: bytes < 10 * 1024 ? (bytes / 1024).toFixed(1) : Math.round(bytes / 1024) });
    if (bytes < 1024 * 1024 * 1024) return t('{n} MB', { n: (bytes / (1024 * 1024)).toFixed(1) });
    return t('{n} GB', { n: (bytes / (1024 * 1024 * 1024)).toFixed(2) });
}
