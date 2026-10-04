import type { Store } from './store.js';
import { t, tn } from '../i18n/index.js';
import { showText } from './peer-presence.js';
import { sinceDate } from '../views/format.js';

/**
 * XEP-0319, last user interaction in presence, both ways (the user,
 * 2026-10-05: "prefer to show last user interaction time instead of
 * presence").
 *
 * In: tacky folds a contact's resources into one idle time (`presence
 * idle`: the newest a resource reports, XEP-0256's seconds from an older
 * client too, 0 while an available resource reports none) and puts it on
 * the chat list row as `idle_since`. Where it is there and sane it decides
 * the colour over the show: Online only while the show is and the contact
 * did something in the last `ACTIVE_MS`, away from then until `AWAY_MS`,
 * extended away after; do not disturb and offline stay what they are. The
 * words are the contact's status text first, and only without one the
 * idle time: "Online", "Last seen 12 minutes ago", "Away since 3 Oct,
 * 14:20".
 *
 * Out: `presence set_idle` with when we last touched the app, once nothing
 * has for `ACTIVE_MS` or the page went to the background, and 0 again on
 * the next touch -- unless the `send_idle` setting is "0" (unset means on).
 */

/** Idle for less than this is active. */
export const ACTIVE_MS = 5 * 60_000;
/** Idle for this long or more is extended away. */
export const AWAY_MS = 24 * 3600_000;

/** The setting: "0" sends no idle time; unset or "1" sends it. */
export const SEND_IDLE = 'send_idle';

/** How long ago, in ms, an idle stamp (µs) is, or null when there is none worth trusting. */
function idleFor(idleSinceUs: number | undefined, now: number): number | null {
    const since = Number(idleSinceUs ?? 0);
    if (!Number.isFinite(since) || since <= 0) return null;
    // Tacky takes a stamp in the future as now; a minute of skew either way is ours.
    return Math.max(0, now - since / 1000);
}

/** The show to colour a contact by: the idle time's over the presence's, as above. */
export function seenShow(show: string | undefined, idleSinceUs: number | undefined, now = Date.now()): string {
    const s = show ?? '';
    if (s !== 'available' && s !== 'chat' && s !== 'away' && s !== 'xa') return s;
    const idle = idleFor(idleSinceUs, now);
    if (idle === null) return s;
    if (idle < ACTIVE_MS) return s;
    return idle < AWAY_MS ? 'away' : 'xa';
}

/** The words under a contact's name: their status text, else the idle time's, else the show's. */
export function seenText(show: string | undefined, status: string, idleSinceUs: number | undefined, now = Date.now()): string {
    if (status) return status;
    const seen = seenShow(show, idleSinceUs, now);
    const idle = idleFor(idleSinceUs, now);
    if (idle === null || idle < ACTIVE_MS || (seen !== 'away' && seen !== 'xa')) return showText(seen);
    if (seen === 'xa') return t('Away since {date}', { date: sinceDate(now - idle) });
    const mins = Math.floor(idle / 60_000);
    if (mins < 60) return tn('Last seen {n} minute ago', 'Last seen {n} minutes ago', mins);
    return tn('Last seen {n} hour ago', 'Last seen {n} hours ago', Math.floor(mins / 60));
}

/** Our own idle time, sent with our presence (`presence set_idle`). */
export class IdleReport {
    #store: Store;
    #last = Date.now();
    /** What each account was last told, µs; 0 not idle. */
    #told = new Map<string, number>();
    #since = 0;

    constructor(store: Store, win: Window = window) {
        this.#store = store;
        const touch = () => this.touch();
        for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const) {
            win.addEventListener(type, touch, { capture: true, passive: true });
        }
        const doc = win.document;
        doc.addEventListener('visibilitychange', () => (doc.hidden ? this.check(true) : this.touch()));
        win.setInterval(() => this.check(doc.hidden), 30_000);
        void store.settings.read(SEND_IDLE).catch(() => '');
        store.settings.subscribe((key) => key === SEND_IDLE && this.#tell());
        store.subscribe(() => this.#tell());
    }

    /** The user did something: not idle. */
    touch(now = Date.now()): void {
        this.#last = now;
        if (this.#since) {
            this.#since = 0;
            this.#tell();
        }
    }

    /** Idle once nothing happened for `ACTIVE_MS`, or at once while hidden. */
    check(hidden = false, now = Date.now()): void {
        if (this.#since || (!hidden && now - this.#last < ACTIVE_MS)) return;
        this.#since = this.#last * 1000;
        this.#tell();
    }

    #tell(): void {
        const since = this.#store.settings.get(SEND_IDLE, '1') === '0' ? 0 : this.#since;
        for (const acc of this.#store.state.accounts) {
            if ((this.#told.get(acc) ?? 0) === since) continue;
            this.#told.set(acc, since);
            this.#store.backend.notify('presence', 'set_idle', { acc, since });
        }
    }
}

export function idleReport(store: Store): IdleReport {
    return store.feature('idle-report', (s) => new IdleReport(s));
}
