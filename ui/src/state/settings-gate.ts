import { Observable } from './observable.js';
import { storageControl } from './storage.js';
import type { Store } from './store.js';

/** The sheet that asks (views/settings-lock.ts). */
export const GATE_SHEET = 'settings-lock';

/**
 * The PIN, or the fingerprint beside it, before Settings' private parts on
 * Android (docs/android-pin.md, "The gate in Settings"): Privacy and
 * security, an account's password and privacy, one's own keys and devices,
 * a backup, a new device's code. Against somebody who took the phone
 * unlocked, with the app open. A gate of the interface, not of keys: the
 * messages are open behind it.
 *
 * Asked (`needed`) only where the app has a PIN: not in a browser, on the
 * desktop, or over a store kept plain. Passed once, it holds while a page
 * that stands on it is open (`hold`: Settings, a window of one's own keys),
 * and no longer than the app is in sight and the messages are open.
 *
 * Three ways to put something behind it:
 * - a page or a card that is drawn: `hold()` while it is up, and draw only
 *   while not `locked`;
 * - a dialog of its own: `behindGate` around its renderer (views/settings-lock.ts);
 * - an act: `if (await settingsGate(store).ask()) ...`.
 */
export class SettingsGate extends Observable {
    #store: Store;
    #passed = false;
    #holds = 0;
    /** The questions out (`ask`), answered together as the sheet ends. */
    #asked: ((passed: boolean) => void)[] = [];
    #hadPin: boolean;

    constructor(store: Store) {
        super();
        this.#store = store;
        this.#hadPin = this.needed;
        if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && this.lock());
        }
        store.subscribe((s) => s.storageBlocked && this.lock());
        // A PIN just made from an open page was typed twice by whoever has the phone: not asked for again there.
        storageControl(store).subscribe(() => {
            const has = this.needed;
            if (has && !this.#hadPin && this.#holds) this.pass();
            this.#hadPin = has;
        });
        store.ui.subscribe((s) => {
            // The sheet closed with no answer: Back, a tap beside it.
            if (this.#asked.length && !s.sheets.some((x) => x.kind === GATE_SHEET)) this.#answer(false);
            // A question put by a page that is behind the gate goes when the gate closes.
            if (s.dialog && s.dialog !== this.#dialog) this.#dialog = this.#passed ? s.dialog : null;
        });
    }

    #dialog: Store['ui']['state']['dialog'] = null;

    /** The app has a PIN, so there is something to ask. */
    get needed(): boolean {
        return storageControl(this.#store).pinSet;
    }

    /** What is behind the gate is not to be drawn. */
    get locked(): boolean {
        return !this.#passed && this.needed;
    }

    /** The person proved themselves (views/settings-lock.ts). */
    pass(): void {
        if (!this.#passed) {
            this.#passed = true;
            this.changed();
        }
        this.#answer(true);
        this.#settle();
    }

    /** Asked again from now on; what is drawn behind it goes. */
    lock(): void {
        if (!this.#passed) return;
        this.#passed = false;
        const d = this.#dialog;
        this.#dialog = null;
        if (d && d === this.#store.ui.state.dialog) this.#store.ui.cancelDialog();
        this.changed();
    }

    /** A page that stands on the gate is open; returns its end. */
    hold(): () => void {
        this.#holds++;
        let held = true;
        return () => {
            if (!held) return;
            held = false;
            this.#holds--;
            this.#settle();
        };
    }

    /** Ask, in a sheet of its own, unless it is passed or there is nothing to ask. */
    ask(): Promise<boolean> {
        if (!this.locked) return Promise.resolve(true);
        return new Promise((resolve) => {
            this.#asked.push(resolve);
            this.#store.ui.open(GATE_SHEET);
        });
    }

    #answer(passed: boolean): void {
        const asked = this.#asked.splice(0);
        if (!asked.length) return;
        if (passed) this.#store.ui.closeKind(GATE_SHEET);
        for (const fn of asked) fn(passed);
    }

    /** The last page closed: a moment later, since a sheet brought to the front leaves the page and is back at once. */
    #settle(): void {
        if (this.#holds) return;
        setTimeout(() => {
            if (!this.#holds) this.lock();
        });
    }
}

export function settingsGate(store: Store): SettingsGate {
    return store.feature('settings-gate', (s) => new SettingsGate(s));
}
