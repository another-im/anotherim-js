import { t } from '../i18n/index.js';
import { seenAgo, sinceDate } from '../views/format.js';
import { gatewayFor } from './gateway-chat.js';
import { Observable } from './observable.js';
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

/**
 * The words for a contact who is offline with no status text and no idle
 * time, from when the gateway says they were last online: "Last seen 3
 * hours ago" under a day, "Last seen 3 Oct, 14:20" after; '' when it does
 * not apply or is not known.
 */
export function gatewaySeenText(store: Store, acc: string, jid: string, show: string, status: string, idleSinceUs: number, now = Date.now()): string {
    if (status || idleSinceUs > 0 || (show !== 'offline' && show !== '')) return '';
    const seen = lastActivity(store).seen(acc, jid, now);
    if (!seen) return '';
    const ago = Math.max(0, now - seen);
    return ago < 24 * 3600_000 ? seenAgo(ago) : t('Last seen {date}', { date: sinceDate(seen) });
}
