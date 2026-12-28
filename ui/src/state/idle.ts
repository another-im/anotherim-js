import type { Message } from '../protocol/model.js';
import type { Store } from './store.js';
import { t, tn } from '../i18n/index.js';
import { showText } from './peer-presence.js';
import { presenceTone } from './chat-actions.js';
import { clock, dayMonth, seenAgo, sinceDate } from '../views/format.js';
import { statusText } from './one-status.js';
import { privacyChoices, type PrivacyKey } from './privacy-choices.js';

/**
 * XEP-0319, last user interaction in presence, both ways: shown in
 * preference to the presence.
 *
 * In: tacky folds a contact's resources into one idle time (`presence
 * idle`: the newest a resource reports, XEP-0256's seconds from an older
 * client too, 0 while an available resource reports none) and puts it on
 * the chat list row as `idle_since`. Where it is there and sane it decides
 * the colour over the show: online while the contact did something in the
 * last `ACTIVE_MS`, is typing or is in the chat (XEP-0085), away (yellow)
 * from then until `AWAY_MS`, offline-looking (`LAPSED`) after; extended
 * away, do not disturb and offline stay what they are. The words are the contact's status text
 * first, and only without one the idle time: "Online", "Last seen 3 hours
 * ago" under a day, "Last seen 3 Oct, 14:20" after.
 *
 * Out: `presence set_idle` with when we last touched the app, once nothing
 * has for `ACTIVE_MS` or the page went to the background, and 0 again on
 * the next touch -- to each account whose `send_idle` is on (its effective
 * value, state/privacy-choices.ts; the app's to enforce, libtacky syncs it).
 */

/** Idle for less than this is active. */
export const ACTIVE_MS = 5 * 60_000;
/** Idle for this long or more is extended away. */
export const AWAY_MS = 24 * 3600_000;

/** The account setting: "0" sends no idle time (state/privacy-choices.ts). */
export const SEND_IDLE = 'send_idle' satisfies PrivacyKey;

/** How long ago, in ms, an idle stamp (µs) is, or null when there is none worth trusting. */
function idleFor(idleSinceUs: number | undefined, now: number): number | null {
    const since = Number(idleSinceUs ?? 0);
    if (!Number.isFinite(since) || since <= 0) return null;
    // Tacky takes a stamp in the future as now; a minute of skew either way is ours.
    return Math.max(0, now - since / 1000);
}

/**
 * The show to colour a contact by: online while `engaged` -- typing, or focused on the chat (XEP-0085
 * `active`; state/typing.ts) -- or while the last interaction (XEP-0319)
 * is under `ACTIVE_MS` old, whatever show the presence says; away from
 * then until `AWAY_MS`, `LAPSED` after (an away presence stays away).
 * Extended away only by the presence's own word. Do not disturb and
 * offline stay what they are, and without an idle time the presence's show
 * stands, unless engaged.
 */
export function seenShow(show: string | undefined, idleSinceUs: number | undefined, now = Date.now(), engaged = false): string {
    const s = show ?? '';
    if (s !== 'available' && s !== 'chat' && s !== 'away' && s !== 'xa') return s;
    if (engaged) return s === 'chat' ? s : 'available';
    const idle = idleFor(idleSinceUs, now);
    // No idle time and nothing typed: online is not known for sure, so not
    // green but "recent", halfway to away ("Last seen recently"). An away
    // the presence says itself stands.
    if (idle === null) return s === 'available' || s === 'chat' ? 'recent' : s;
    if (idle < ACTIVE_MS) return s === 'chat' ? s : 'available';
    // Extended away is only a presence that says so. An online or away one
    // untouched for a day or more is a session the server still holds for a
    // device that is asleep -- a phone reachable by push, a desktop left
    // running -- or one it never closed: not there, and no more extended
    // away than offline is. "lapsed" reads as offline, no dot, "Last seen
    // <date>" (the owner, 2026-12-14: "don't confuse xa with 'offline but
    // here and receiving push'").
    if (s === 'xa') return s;
    if (idle < AWAY_MS) return 'away';
    return s === 'away' ? s : LAPSED;
}

/** seenShow's online presence idle for `AWAY_MS` or more: drawn as offline, with its last seen. */
export const LAPSED = 'lapsed';

/**
 * A contact's idle time (XEP-0319, µs) brought forward to their last
 * message in the chat when that is newer: a message is an interaction, and
 * the device that sent it (a phone that wakes for a push and sends no
 * presence of its own) may not be the one whose presence we hold. Only
 * over an idle time: with none the presence stands as it is (seenShow's
 * "recent"), and offline stays offline.
 */
export function heardIdle(idleSinceUs: number | undefined, last: Pick<Message, 'timestamp' | 'is_outgoing'> | undefined | null): number {
    const idle = Number(idleSinceUs ?? 0) || 0;
    if (idle <= 0 || !last || last.is_outgoing) return idle;
    const at = Number(last.timestamp) || 0;
    return at > idle ? at : idle;
}

/**
 * The line under a person's name, in the chat header and on the contact
 * page, one of three:
 *
 * - `status`: their one status (state/one-status.ts), led by the presence
 *   dot in the show's colour, which says the state the words do not;
 * - `seen`: no status, but a last seen to say -- "Last seen recently" (an
 *   online presence with no idle time), "Last seen 3 hours ago" under a
 *   day, "Last seen 3 Oct, 14:20" after, or a
 *   gateway's (`gateway`, last-activity.ts gatewaySeen: Telegram's "within
 *   a week" and the like, in our words and zone) -- no dot, the words say
 *   it;
 * - `state`: neither, the state alone (`stateWord`), no dot.
 *
 * The tone, for the words' and the dot's colour, is `seenShow`'s as it
 * always was (a gateway's is the show it sends: online, away, extended
 * away or offline), whichever line.
 */
export interface PersonLine {
    kind: 'status' | 'seen' | 'state';
    text: string;
    /** presenceTone's: 'good', 'free', 'recent', 'busy', 'xa', 'bad', or '' for none. */
    tone: '' | 'good' | 'free' | 'recent' | 'busy' | 'xa' | 'bad';
    /** Whether the presence dot leads the words. */
    dot: boolean;
    /** The last known presence, the session not sure of it yet (state/last-presence.ts): drawn dimmed. */
    stale?: boolean;
}

/** The line under our own server's name (protocol/jid.ts isOwnServer), which writes to us itself and has no presence. */
export function ownServerLine(): PersonLine {
    return { kind: 'state', text: t('Your server'), tone: '', dot: false };
}

export function personLine(
    show: string | undefined,
    status: string,
    idleSinceUs: number | undefined,
    now = Date.now(),
    engaged = false,
    gateway: { text: string; show: string } | null = null,
): PersonLine {
    if (gateway?.text) {
        // gatewaySeen gives its words only for a status that is no status of
        // their own: Telegram's online, or its last seen.
        const online = gateway.show === 'available';
        return { kind: online ? 'state' : 'seen', text: online ? stateWord('available') : gateway.text, tone: presenceTone(gateway.show), dot: false };
    }
    const seen = seenShow(show, idleSinceUs, now, engaged);
    const tone = presenceTone(seen);
    const words = status.trim();
    if (words) return { kind: 'status', text: statusText(words), tone, dot: true };
    const idle = idleFor(idleSinceUs, now);
    if (seen === 'recent') return { kind: 'seen', text: t('Last seen recently'), tone, dot: false };
    if (idle !== null && (seen === 'away' || seen === 'xa' || seen === LAPSED)) {
        return { kind: 'seen', text: idle >= AWAY_MS ? t('Last seen {date}', { date: sinceDate(now - idle) }) : seenAgo(idle), tone, dot: false };
    }
    return { kind: 'state', text: stateWord(seen), tone, dot: false };
}

/**
 * The state alone, with no status and no last seen to say: "Online" for
 * available and free to chat, "Busy" for do not disturb, "Not available"
 * for away, extended away and offline.
 */
export function stateWord(show: string | undefined): string {
    switch (show) {
        case 'available':
        case 'chat':
        case 'recent':
            return t('Online');
        case 'dnd':
            return t('Busy');
        default:
            return t('Not available');
    }
}

/** The words of `personLine`, for a line drawn without a gateway's. */
export function seenText(
    show: string | undefined,
    status: string,
    idleSinceUs: number | undefined,
    now = Date.now(),
    engaged = false,
): string {
    return personLine(show, status, idleSinceUs, now, engaged).text;
}

/**
 * One device of a contact, its dot and its words: the colour by its own show and idle time
 * (`seenShow`); its presence state, its own <status/>, plain
 * (`statusText`) if it has one, and its last interaction (XEP-0319) as
 * "active 3 minutes ago", and `seen`, the same moment as "was seen 3
 * minutes ago". The chat header's devices popover and the contact page's
 * "Devices" draw each device on one line from `seen` alone, no dot and no
 * state or status (views/device-rows.ts); own
 * sessions read the rest.
 * `text` is the three in one, "Away · On the bus · active 3 minutes ago".
 */
export function deviceSeen(
    show: string | undefined,
    status: string,
    idleSinceUs: number | undefined,
    now = Date.now(),
): { tone: string; text: string; state: string; status: string; time: string; seen: string } {
    const s = show || 'available';
    const state = showText(s);
    const own = statusText(status);
    const idle = idleFor(idleSinceUs, now);
    const time = idle !== null ? activeAgo(idle, now) : '';
    const seen = idle !== null ? wasSeen(idle, now) : '';
    const text = [state, own, time].filter(Boolean).join(' · ');
    return { tone: presenceTone(seenShow(show, idleSinceUs, now)) || 'off', text, state, status: own, time, seen };
}

/**
 * A gateway's device (last-activity.ts gatewaySeen) in `deviceSeen`'s
 * shape: online, or away, extended away or offline as the gateway says,
 * with Telegram's last seen as its time.
 */
export function gatewayDeviceSeen(gone: { text: string; show: string }): { tone: string; text: string; state: string; status: string; time: string; seen: string } {
    if (gone.show === 'available') return { tone: 'good', text: gone.text, state: gone.text, status: '', time: '', seen: '' };
    const state = showText(gone.show);
    return { tone: presenceTone(gone.show) || 'off', text: `${state} · ${gone.text}`, state, status: '', time: gone.text, seen: gone.text };
}

/** A device's last interaction, `ms` ago: "active 3 minutes ago", "active 2 hours ago", "active 3 Oct, 14:20" past a day. */
export function activeAgo(ms: number, now = Date.now()): string {
    const minutes = Math.max(1, Math.floor(ms / 60_000));
    if (minutes < 60) return tn('active {n} minute ago', 'active {n} minutes ago', minutes);
    if (ms < AWAY_MS) return tn('active {n} hour ago', 'active {n} hours ago', Math.floor(minutes / 60));
    return t('active {date}', { date: sinceDate(now - ms) });
}

/**
 * A device's last interaction, `ms` ago, as the chat header's devices
 * popover says it after the device's name ("was seen 1 minute ago", "was
 * seen 18 Oct at 13:33"): minutes, then hours,
 * then past a day the date and the time; the year only when it is not
 * this one.
 */
export function wasSeen(ms: number, now = Date.now()): string {
    const minutes = Math.max(1, Math.floor(ms / 60_000));
    if (minutes < 60) return tn('was seen {n} minute ago', 'was seen {n} minutes ago', minutes);
    if (ms < AWAY_MS) return tn('was seen {n} hour ago', 'was seen {n} hours ago', Math.floor(minutes / 60));
    const then = new Date(now - ms);
    const date = dayMonth(then, then.getFullYear() !== new Date(now).getFullYear());
    return t('was seen {date} at {time}', { date, time: clock(then.getTime() * 1000) });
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
        // Each account's own send_idle (libtacky issue #88), its effective value.
        privacyChoices(store).subscribe(() => this.#tell());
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
        const privacy = privacyChoices(this.#store);
        for (const acc of this.#store.state.accounts) {
            // Unread: nothing told (fail private; libtacky's set_idle has no check of its own).
            // Once read, a stamp held back goes out only if the account's send_idle is on.
            if (!privacy.known(acc)) continue;
            const since = privacy.on(acc, SEND_IDLE) ? this.#since : 0;
            if ((this.#told.get(acc) ?? 0) === since) continue;
            this.#told.set(acc, since);
            this.#store.backend.notify('presence', 'set_idle', { acc, since });
        }
    }
}

export function idleReport(store: Store): IdleReport {
    return store.feature('idle-report', (s) => new IdleReport(s));
}
