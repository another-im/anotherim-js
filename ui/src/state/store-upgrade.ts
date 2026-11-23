import { Observable } from './observable.js';
import type { Store } from './store.js';

/**
 * One account's store doing its one-time work at the first open after an
 * update (libtacky 1.3.0-beta7: the message indexes a release added, built
 * once, about five seconds on a store of 400,000 messages).
 */
export type UpgradeRow = {
    /** The account whose store it is (bare JID). */
    acc: string;
    /** What is being done, as libtacky names it (`indexes`). */
    step: string;
    /** Pieces done so far. */
    done: number;
    /** Pieces in all; 0 while unknown (the bar is indeterminate then). */
    total: number;
    /** `Date.now()` of the first `<Upgrading>` for this account. */
    since: number;
};

/** How long an upgrade runs before the screen adds "This happens once." */
export const UPGRADE_PATIENCE_MS = 30_000;

/**
 * The store upgrades under way, from `storage <Upgrading>` (told with
 * `done` 0 before the first piece, then after each but the last) and
 * `storage <Upgraded>` (once, when the account's store is open or failed
 * to open). Only an existing store lacking what a newer libtacky expects
 * sends them, while the account's client is being built, so the account
 * answers nothing until `<Upgraded>`: the app shows a calm full-window
 * "Updating your messages…" with a bar per account meanwhile
 * (`views/store-upgrade.ts`), instead of what looks like a hang. Not
 * `<MigrateProgress>`, which is the encryption migration's and the gate's.
 *
 * Made at boot, before the store begins: the first `<Upgrading>` comes as
 * the known accounts' clients are built, before any view is on screen.
 */
export class StoreUpgrade extends Observable {
    #rows = new Map<string, UpgradeRow>();
    #timer: ReturnType<typeof setTimeout> | undefined;
    /** After this long under way, `patient` is true. A test or a smoke sets it. */
    patienceMs = UPGRADE_PATIENCE_MS;

    constructor(store: Store) {
        super();
        store.backend.on('storage', 'Upgrading', (args) => {
            const acc = typeof args.acc === 'string' ? args.acc : '';
            const was = this.#rows.get(acc);
            this.#rows.set(acc, {
                acc,
                step: typeof args.step === 'string' ? args.step : was?.step ?? '',
                done: Math.max(0, Number(args.done) || 0),
                total: Math.max(0, Number(args.total) || 0),
                since: was?.since ?? Date.now(),
            });
            this.#arm();
            this.changed();
        });
        store.backend.on('storage', 'Upgraded', (args) => {
            const acc = typeof args.acc === 'string' ? args.acc : '';
            if (!this.#rows.delete(acc)) return;
            if (this.#rows.size === 0) this.#disarm();
            this.changed();
        });
    }

    /** The upgrades under way, the earliest first. */
    get rows(): UpgradeRow[] {
        return [...this.#rows.values()].sort((a, b) => a.since - b.since);
    }

    /** An upgrade is under way for at least one account. */
    get active(): boolean {
        return this.#rows.size > 0;
    }

    /** One of them has run for `patienceMs` or longer: time to say it happens once. */
    get patient(): boolean {
        const now = Date.now();
        for (const r of this.#rows.values()) if (now - r.since >= this.patienceMs) return true;
        return false;
    }

    /** Tell the listeners at the moment the earliest row turns patient, since no event comes then. */
    #arm(): void {
        if (this.#timer !== undefined || this.patient) return;
        let earliest = Infinity;
        for (const r of this.#rows.values()) earliest = Math.min(earliest, r.since);
        if (earliest === Infinity) return;
        this.#timer = setTimeout(
            () => {
                this.#timer = undefined;
                if (this.#rows.size > 0) this.changed();
            },
            Math.max(0, earliest + this.patienceMs - Date.now()),
        );
    }

    #disarm(): void {
        if (this.#timer === undefined) return;
        clearTimeout(this.#timer);
        this.#timer = undefined;
    }
}

export function storeUpgrade(store: Store): StoreUpgrade {
    return store.feature('store-upgrade', (s) => new StoreUpgrade(s));
}
