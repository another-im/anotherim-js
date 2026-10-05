import { chatAcc, type ChatEntry } from '../protocol/model.js';
import type { Store } from './store.js';

/**
 * Muting (NOTIFY.md §2): a muted chat raises no notice and plays no sound;
 * its unread count still moves. The state is tacky's, published to the
 * account's private PEP node so every device agrees, and reaches the
 * clients as the `muted` / `muted_until` fields of the chat row. This is
 * the client's view of it: the row's fields read with the expiry applied,
 * and a small cache across every account, keyed by (account, JID), fed
 * from every account's rows in `store.state.chats` and from every
 * `chatlist <Item>` the backend emits, whichever account it is for.
 */

export interface MuteChoice {
    id: string;
    /** Seconds from now, or `never`. */
    until: number | 'never';
}

export const MUTE_CHOICES: readonly MuteChoice[] = [
    { id: '1h', until: 3600 },
    { id: '8h', until: 8 * 3600 },
    { id: '1d', until: 24 * 3600 },
    { id: 'forever', until: 'never' },
];

/** Whether the row says muted and the expiry, if any, has not passed. */
export function isMuted(c: Pick<ChatEntry, 'muted' | 'muted_until'> | undefined, now = Date.now()): boolean {
    if (!c) return false;
    const m = c.muted;
    if (!(m === 1 || m === true || (m as unknown) === '1')) return false;
    return !expired(c.muted_until, now);
}

function expired(until: string | undefined, now: number): boolean {
    if (!until || until === 'never') return false;
    const at = Date.parse(until);
    return !Number.isNaN(at) && at <= now;
}

export class Mutes {
    #store: Store;
    /** acc\u001fjid -> `muted_until` as the row carried it, and whether a mention still alerts. */
    #until = new Map<string, { until: string; mentions: boolean }>();

    constructor(store: Store) {
        this.#store = store;
        store.backend.on('chatlist', 'Item', (args) => {
            const acc = typeof args.acc === 'string' ? args.acc : '';
            const item = args.item as unknown as ChatEntry | undefined;
            if (acc && item && typeof item.jid === 'string') this.#note(acc, item);
        });
        let seen: ChatEntry[] | null = null;
        const scan = () => {
            const { chats, activeAccount } = store.state;
            if (chats === seen) return;
            seen = chats;
            for (const c of chats) {
                const acc = chatAcc(c, activeAccount);
                if (acc) this.#note(acc, c);
            }
        };
        store.subscribe(scan);
        scan();
    }

    #note(acc: string, c: ChatEntry): void {
        const k = keyOf(acc, c.jid);
        if (isMuted(c)) this.#until.set(k, { until: c.muted_until || 'never', mentions: c.notify === 'mentions' });
        else this.#until.delete(k);
    }

    isMuted(acc: string, jid: string, now = Date.now()): boolean {
        const row = this.#until.get(keyOf(acc, jid));
        return row !== undefined && !expired(row.until, now);
    }

    /**
     * Whether an alert for the chat stays quiet: muted, unless it is a
     * mention and the chat lets mentions through (`notify` `mentions`, a
     * room's default) -- tacky alerted for it on exactly that ground.
     */
    silences(acc: string, jid: string, mention: boolean, now = Date.now()): boolean {
        if (!this.isMuted(acc, jid, now)) return false;
        return !(mention && this.#until.get(keyOf(acc, jid))?.mentions);
    }

    mute(acc: string, jid: string, until: number | 'never'): void {
        this.#store.api.chatMute(acc, jid, until);
    }

    unmute(acc: string, jid: string): void {
        this.#store.api.chatUnmute(acc, jid);
    }
}

function keyOf(acc: string, jid: string): string {
    return `${acc}\u001f${jid}`;
}

export function mutes(store: Store): Mutes {
    return store.feature('mutes', (s) => new Mutes(s));
}
