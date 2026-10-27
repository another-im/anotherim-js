import type { Store } from './store.js';
import { t, tn } from '../i18n/index.js';
import { showText } from './peer-presence.js';
import { presenceTone } from './chat-actions.js';
import { seenAgo, sinceDate } from '../views/format.js';

/**
 * XEP-0319, last user interaction in presence, both ways (the user,
 * 2026-10-05: "prefer to show last user interaction time instead of
 * presence").
 *
 * In: tacky folds a contact's resources into one idle time (`presence
 * idle`: the newest a resource reports, XEP-0256's seconds from an older
 * client too, 0 while an available resource reports none) and puts it on
 * the chat list row as `idle_since`. Where it is there and sane it decides
 * the colour over the show: online while the contact did something in the
 * last `ACTIVE_MS`, is typing or is in the chat (XEP-0085), away (yellow)
 * from then until `AWAY_MS`, extended away (red) after; do not disturb and
 * offline stay what they are. The words are the contact's status text
 * first, and only without one the idle time: "Online", "Last seen 3 hours
 * ago" under a day, "Last seen 3 Oct, 14:20" after.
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

/**
 * The show to colour a contact by (the user, 2026-10-05: "Online is last
 * seen <5 minutes ago and/or typing and/or focused. Otherwise yellow and
 * 'Away from <time>'. IF >24h then red away 'Last seen <date time>'"):
 * online while `engaged` -- typing, or focused on the chat (XEP-0085
 * `active`; state/typing.ts) -- or while the last interaction (XEP-0319)
 * is under `ACTIVE_MS` old, whatever show the presence says; away from
 * then until `AWAY_MS`, extended away (red) after. Do not disturb and
 * offline stay what they are, and without an idle time the presence's show
 * stands, unless engaged.
 */
export function seenShow(show: string | undefined, idleSinceUs: number | undefined, now = Date.now(), engaged = false): string {
    const s = show ?? '';
    if (s !== 'available' && s !== 'chat' && s !== 'away' && s !== 'xa') return s;
    if (engaged) return s === 'chat' ? s : 'available';
    const idle = idleFor(idleSinceUs, now);
    // No idle time and nothing typed: online is not known for sure, so not
    // green but "recent", halfway to away (the user, 2026-10-05: "If we do
    // not have last interaction time and contact is not online (we do not
    // know for sure) -- then we display some mid-green mid-yellow 'Last seen
    // recently'"). An away the presence says itself stands.
    if (idle === null) return s === 'available' || s === 'chat' ? 'recent' : s;
    if (idle < ACTIVE_MS) return s === 'chat' ? s : 'available';
    return idle < AWAY_MS ? 'away' : 'xa';
}

/**
 * The words under a contact's name: their status text, else the idle
 * time's -- "Last seen 3 hours ago" under a day (the user, 2026-10-06:
 * "instead of 'Last seen at...' we show 'Last seen 3 hours ago' because we
 * know current time"), "Last seen 3 Oct, 14:20" after -- else the show's.
 */
export function seenText(
    show: string | undefined,
    status: string,
    idleSinceUs: number | undefined,
    now = Date.now(),
    engaged = false,
): string {
    if (status) return status;
    const seen = seenShow(show, idleSinceUs, now, engaged);
    const idle = idleFor(idleSinceUs, now);
    if (seen === 'recent') return t('Last seen recently');
    if (idle === null || (seen !== 'away' && seen !== 'xa')) return showText(seen);
    return seen === 'xa' ? t('Last seen {date}', { date: sinceDate(now - idle) }) : seenAgo(idle);
}

/**
 * One device of a contact, its dot and its words (the user, 2026-10-27:
 * "in popup ... the presence (online/away/xa) - then presence status -
 * then last interaction - then just Online/Away ... each client's last
 * interaction time"): the colour by its own show and idle time
 * (`seenShow`); the words its presence state, then its own <status/> if
 * it has one, then its last interaction (XEP-0319) as "active 3 minutes
 * ago" -- "Away · On the bus · active 3 minutes ago" -- and with neither
 * just the state. The chat header's devices popover and the contact
 * card's "Online on" draw each row from this.
 */
export function deviceSeen(
    show: string | undefined,
    status: string,
    idleSinceUs: number | undefined,
    now = Date.now(),
): { tone: string; text: string } {
    const s = show || 'available';
    const parts = [showText(s)];
    if (status.trim()) parts.push(status.trim());
    const idle = idleFor(idleSinceUs, now);
    if (idle !== null) parts.push(activeAgo(idle, now));
    return { tone: presenceTone(seenShow(show, idleSinceUs, now)) || 'off', text: parts.join(' · ') };
}

/** A device's last interaction, `ms` ago: "active 3 minutes ago", "active 2 hours ago", "active 3 Oct, 14:20" past a day. */
export function activeAgo(ms: number, now = Date.now()): string {
    const minutes = Math.max(1, Math.floor(ms / 60_000));
    if (minutes < 60) return tn('active {n} minute ago', 'active {n} minutes ago', minutes);
    if (ms < AWAY_MS) return tn('active {n} hour ago', 'active {n} hours ago', Math.floor(minutes / 60));
    return t('active {date}', { date: sinceDate(now - ms) });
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
