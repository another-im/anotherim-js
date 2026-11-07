import { t } from '../i18n/index.js';
import { seenAgo, sinceDate } from '../views/format.js';
import { gatewayChats, gatewayFor } from './gateway-chat.js';
import { Observable } from './observable.js';
import { showText } from './peer-presence.js';
import type { Store } from './store.js';

/**
 * When a gateway's contact was last online, from XEP-0012 (`roster
 * last_activity`, libtacky 1.1.5; tackygram answers it from Telegram's
 * `was_online`), for the presence line of a contact whose presence carries
 * no idle time (XEP-0319) and no status text: "Last seen 3 hours ago" in
 * the reader's own words and time zone, where the gateway's text would be
 * in its. Asked once per contact per ten minutes, and only for a contact
 * behind a gateway: a plain contact's server rarely keeps the time and the
 * question would tell it we looked.
 */

const REASK_MS = 10 * 60_000;

interface Known {
    /** When asked, ms. */
    at: number;
    /** When they were last online, ms since the epoch; 0 when online now or not known. */
    seen: number;
}

export class LastActivity extends Observable {
    #store: Store;
    #known = new Map<string, Known>();
    #asking = new Set<string>();

    constructor(store: Store) {
        super();
        this.#store = store;
    }

    /**
     * When the contact was last online, in ms since the epoch, or 0 when not
     * known (yet): asking the gateway when it has not been asked lately.
     */
    seen(acc: string, jid: string, now = Date.now()): number {
        if (!acc || !jid || !gatewayFor(this.#store, acc, jid)) return 0;
        const k = `${acc}\n${jid}`;
        const known = this.#known.get(k);
        if ((!known || now - known.at > REASK_MS) && !this.#asking.has(k)) this.#ask(k, acc, jid, now);
        return known?.seen ?? 0;
    }

    #ask(k: string, acc: string, jid: string, now: number): void {
        this.#asking.add(k);
        this.#store.api.wire.roster.last_activity({ acc, jid }).then(
            (r) => {
                const seconds = Number(r?.seconds ?? 0) || 0;
                this.#known.set(k, { at: now, seen: seconds > 0 ? Date.now() - seconds * 1000 : 0 });
                this.#asking.delete(k);
                this.changed();
            },
            () => {
                // Refused or not answered: not asked again for a while.
                this.#known.set(k, { at: now, seen: 0 });
                this.#asking.delete(k);
            },
        );
    }
}

export function lastActivity(store: Store): LastActivity {
    return store.feature('last-activity', (s) => new LastActivity(s));
}

/** Telegram's coarse last-seen statuses, as tackygram words them (its gateway.tcl statusWords), in ours. */
function coarseSeen(words: string): string {
    switch (words.toLowerCase().replace(/\.$/, '')) {
        case 'last seen recently':
            return t('Last seen recently');
        case 'last seen within a week':
            return t('Last seen within a week');
        case 'last seen within a month':
            return t('Last seen within a month');
        case 'last seen a long time ago':
            return t('Last seen a long time ago');
        default:
            return '';
    }
}

/** The time in an older tackygram's "Last seen 2026-10-26 22:41 UTC", ms since the epoch; 0 for any other words. */
function utcSeen(words: string): number {
    const m = /^last seen (\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))? ?UTC$/i.exec(words);
    if (!m) return 0;
    const ms = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +(m[6] ?? 0));
    return Number.isFinite(ms) ? ms : 0;
}

/**
 * A gateway contact's presence line when they are not online (#58): the
 * way Telegram says it, in the reader's words and time zone, in the
 * colour of the show the gateway sends with it -- away amber, extended
 * away orange, offline grey (the user, 2026-11-07: "Now 'Last seen 4
 * hours ago' seems to be offline with latest tackygram and anotherim-js",
 * which ends #58's "never in a colour of its own", where an away or
 * extended away from the gateway was offline here). When they were last online comes
 * from XEP-0319's idle time on their presence (tackygram sends it when
 * Telegram gives the time), from an older gateway's "Last seen
 * 2026-10-26 22:41 UTC", or from XEP-0012 (`roster last_activity`, asked
 * now and then): "Last seen 10 minutes ago" under a day, "Last seen 3 Oct,
 * 14:20" after. Telegram's coarse statuses (recently, within a week, within
 * a month, a long time ago) come in our words. A status text of the
 * contact's own (not "Last seen ...") is left alone, and so is anyone not
 * behind a gateway: null then, and the ordinary line (state/idle.ts) is
 * drawn. Online with no idle time and no words is "Online", green.
 */
export function gatewaySeen(
    store: Store,
    acc: string,
    jid: string,
    show: string,
    status: string,
    idleSinceUs: number,
    now = Date.now(),
): { text: string; show: 'offline' | 'away' | 'xa' | 'available' } | null {
    const words = status.trim();
    if (show === 'available' || show === 'chat') {
        // Online by the gateway's word, which Telegram knows for sure: not
        // the halfway "Last seen recently" a contact with no idle time gets.
        // The gateway's own JID too (tackygram's presence says it is linked
        // and ready; 2026-11-01: an online gateway read "Last seen recently").
        if (words || idleSinceUs > 0 || !acc || !jid || !(gatewayFor(store, acc, jid) || isGateway(store, acc, jid))) return null;
        return { text: showText('available'), show: 'available' };
    }
    if (show !== 'away' && show !== 'xa' && show !== 'offline' && show !== '') return null;
    if (words && !/^last seen\b/i.test(words)) return null;
    if (!acc || !jid || !gatewayFor(store, acc, jid)) return null;
    const coarse = coarseSeen(words);
    let seen = idleSinceUs > 0 ? idleSinceUs / 1000 : utcSeen(words);
    // Telegram gives no time with a coarse status; XEP-0012 is asked only without one.
    if (!seen && !coarse) seen = lastActivity(store).seen(acc, jid, now);
    let text = '';
    if (seen > 0) {
        const ago = Math.max(0, now - seen);
        text = ago < 24 * 3600_000 ? seenAgo(ago) : t('Last seen {date}', { date: sinceDate(seen) });
    } else {
        // Words with no time in them we could read stay the gateway's;
        // an away with no words at all is Telegram's "recently".
        text = coarse || words || (show === 'away' || show === 'xa' ? t('Last seen recently') : '');
    }
    return text ? { text, show: show === 'away' || show === 'xa' ? show : 'offline' } : null;
}

/**
 * The show a gateway's contact is coloured by in the lists (#58), over
 * state/idle.ts seenShow: the gateway's away or extended away as it sends
 * it, whatever idle time comes with it (the user, 2026-11-07: "Now 'Last
 * seen 4 hours ago' seems to be offline"; until then both read offline),
 * and online for its available with no idle time, which Telegram knows
 * for sure; undefined for anyone else, and for any other show, to be read
 * as usual.
 */
export function gatewayShow(store: Store, acc: string, jid: string, show: string | undefined, idleSinceUs = 0): string | undefined {
    const away = show === 'away' || show === 'xa';
    const online = (show === 'available' || show === 'chat') && !(idleSinceUs > 0);
    if (!(away || online) || !acc || !jid) return undefined;
    // The gateway's own JID: online is online; its away ("Connecting to
    // Telegram…") is its own, read as usual.
    if (online && isGateway(store, acc, jid)) return 'available';
    if (!gatewayFor(store, acc, jid)) return undefined;
    return away ? show : 'available';
}

/** Whether JID is a gateway itself (its bare domain), as far as is known now. */
function isGateway(store: Store, acc: string, jid: string): boolean {
    return !!gatewayChats(store).gatewayItself(acc, jid);
}
