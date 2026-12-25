import type { VcardCard } from '../protocol/generated/api.js';
import { chatAcc, roomOf, type ChatEntry } from '../protocol/model.js';
import type { Store } from './store.js';
import { isListed } from './chat-actions.js';
import { MAIL_FEATURE, mailChats } from './chatmail.js';
import { gateways } from './gateways.js';
import { Observable } from './observable.js';
import { dropAccount, onAccountRemoved } from './per-account.js';

/** One person asking to be a contact. */
export interface SubscriptionRequest {
    jid: string;
    /** The XEP-0172 nick the request carried. */
    nick: string;
    /** The status line the request carried: what they said when asking. */
    status: string;
    /** Their public vCard's name once it is in, else the nick. */
    name: string;
    /** When the request first came, in the chat list's microseconds: the row's place and stamp. */
    at: number;
}

/**
 * The people asking to be contacts: `SubscriptionRequests.cpp`.
 *
 * A stranger may send one thing, a presence subscription request, and it
 * arrives as `roster <Subscribe>`. Nothing is re-read on reconnect -- the
 * server repeats the open ones on every login -- so this only listens. Each
 * new asker's vCard is fetched, because it is readable by anyone and lets the
 * card say who is asking, in their own published words, before anything is
 * granted.
 *
 * Kept per account, so switching accounts on the rail shows that account's
 * requests without waiting for a login that would repeat them.
 *
 * A request is an ordinary row of the chat list (`withRequestRows`), answered
 * from the bar under the chat's header (`views/request-bar.ts`); one accepted
 * here stays a row for the session, the contact's chat, even with no history.
 *
 * Bounded: the askers are whoever sends a subscribe,
 * one new JID per stanza in a spam wave. Each is kept by JID, so a stanza
 * costs the same however many asked before, and at most MAX_REQUESTS per
 * account: past that the oldest question is forgotten here, unanswered --
 * the server keeps it, and repeats it at the next login.
 */
export class SubscriptionRequests extends Observable {
    #store: Store;
    /** acc -> JID -> request, in the order they first asked. */
    #asking = new Map<string, Map<string, SubscriptionRequest>>();
    /** acc -> `rows` as last handed out: the same array until a change, which app-shell's memo relies on. */
    #rows = new Map<string, SubscriptionRequest[]>();
    #accepted = new Map<string, SubscriptionRequest[]>();

    constructor(store: Store) {
        super();
        this.#store = store;
        onAccountRemoved(store.backend, (acc) => {
            if (dropAccount(acc, this.#asking, this.#rows, this.#accepted)) this.changed();
        });
        store.backend.on('roster', 'Subscribe', (args) => {
            const acc = String(args.acc ?? '');
            const jid = String(args.jid ?? '');
            const type = String(args.type ?? '');
            if (!acc || !jid) return;
            if (type === 'subscribe') {
                // One tacky answered itself (an invitation's token) is not a question.
                if (args.preauth === true || args.preauth === 1 || args.preauth === '1') return;
                // A room or channel of ours is no person: libtacky
                // says so itself (preauth, reason `room`);
                // a row of the list that is a room, or a MUX room's, is the
                // same answer here, so no request ever draws in a room's chat.
                if (isRoomJid(this.#store, acc, jid)) return;
                // A contact of a gateway the account linked (XEP-0100: the
                // gateway asks on its users' behalf) is no stranger: approved
                // and added without a question. libtacky does the same
                // once our subscription to the gateway is through; right after
                // linking it may not be yet, and the contacts' requests came
                // as a flood of "wants to add you".
                const at = jid.indexOf('@');
                const gw = at > 0 ? gateways(this.#store).find(acc, jid.slice(at + 1)) : undefined;
                const nick = String(args.nick ?? '');
                const status = String(args.status ?? '');
                if (gw?.registered === true && !this.#byMail(acc, jid, gw.features)) {
                    // Added without a name: the subscribe's nick is their own
                    // word, and a roster name is one we chose, so it is never
                    // taken as ours; the
                    // name drawn is then theirs, from their vCard or nick.
                    // approve asks for theirs back as well.
                    this.#store.backend.notify('roster', 'approve', { acc, jid });
                    return;
                }
                this.#add(acc, jid, nick, status);
            } else if (type === 'unsubscribe' || type === 'unsubscribed') {
                // They withdrew it, or another client of ours refused it.
                this.#remove(acc, jid);
            }
        });
    }

    /**
     * Whether the asker comes through a mail gateway, or may: anybody can
     * write a mail, so linking it vouches for nobody. A contact of hers
     * there libtacky lets in itself; one it asks about is a question.
     */
    #byMail(acc: string, jid: string, features: readonly string[] | undefined): boolean {
        const mail = mailChats(this.#store);
        if (features?.includes(MAIL_FEATURE) || mail.carries(acc, jid)) return true;
        return !features?.length && mail.undecided(acc, jid);
    }

    rows(acc: string): SubscriptionRequest[] {
        let rows = this.#rows.get(acc);
        if (!rows) {
            rows = [...(this.#asking.get(acc)?.values() ?? [])];
            this.#rows.set(acc, rows);
        }
        return rows;
    }

    /** The requests accepted here this session, which keep their row once the contact's chat is empty. */
    accepted(acc: string): SubscriptionRequest[] {
        return this.#accepted.get(acc) ?? [];
    }

    /**
     * Mutual, in one action: `approve`
     * lets them see us and asks to see them back unless we already do or
     * asked, and their client, or their server's
     * pre-approval, answers that without a question. A name the user gave
     * goes in first as the roster item's; with none the server makes the
     * item, unnamed. `add` beside it would ask a second time.
     */
    accept(acc: string, jid: string, name = ''): void {
        if (!jid) return;
        if (name) this.#store.backend.notify('roster', 'item', { acc, jid, name });
        this.#store.backend.notify('roster', 'approve', { acc, jid });
        const r = this.#asking.get(acc)?.get(jid);
        if (r) this.#accepted.set(acc, [...this.accepted(acc).filter((x) => x.jid !== jid), r]);
        this.#remove(acc, jid);
    }

    /**
     * Add contact pressed on somebody whose own request waits here: adding
     * them is the answer to it too. `roster add` grants theirs only where
     * the server holds pre-approvals (RFC 6121 3.4), which Openfire does
     * not: there it ended one way, the request still waiting. The question
     * back is `add`'s own, so nothing is asked a second time.
     */
    added(acc: string, jid: string): void {
        const r = this.#asking.get(acc)?.get(jid);
        if (!r) return;
        this.#store.backend.notify('roster', 'approve', { acc, jid, reciprocate: false });
        this.#accepted.set(acc, [...this.accepted(acc).filter((x) => x.jid !== jid), r]);
        this.#remove(acc, jid);
    }

    /** One way: we let them see us, and ask nothing back (the contact sheet's "Share my status"). */
    share(acc: string, jid: string): void {
        if (!jid) return;
        this.#store.backend.notify('roster', 'approve', { acc, jid, reciprocate: false });
        this.#remove(acc, jid);
    }

    /** Whether `jid` is asking to see `acc`'s status, unanswered. */
    pending(acc: string, jid: string): boolean {
        return this.#asking.get(acc)?.has(jid) ?? false;
    }

    decline(acc: string, jid: string): void {
        if (!jid) return;
        this.#store.backend.notify('roster', 'deny', { acc, jid });
        this.#remove(acc, jid);
    }

    #add(acc: string, jid: string, nick: string, status: string): void {
        let asking = this.#asking.get(acc);
        if (!asking) this.#asking.set(acc, (asking = new Map()));
        const old = asking.get(jid);
        if (old) {
            // Asked again: the newer words replace the older ones.
            asking.set(jid, { ...old, nick, status, name: old.name || nick });
            this.#changed(acc);
            return;
        }
        asking.set(jid, { jid, nick, status, name: nick, at: Date.now() * 1000 });
        // One over: the oldest question goes (the first in, never this one).
        if (asking.size > MAX_REQUESTS) asking.delete(asking.keys().next().value as string);
        this.#changed(acc);
        void this.#fetchName(acc, jid);
    }

    #remove(acc: string, jid: string): void {
        if (this.#asking.get(acc)?.delete(jid)) this.#changed(acc);
    }

    /** `fn`, else given + family, else the vCard nickname; nothing found leaves the nick. */
    async #fetchName(acc: string, jid: string): Promise<void> {
        let v: VcardCard;
        try {
            v = await this.#store.backend.request<VcardCard>('vcard', 'fetch', { acc, jid });
        } catch {
            return;
        }
        const pick = (k: 'fn' | 'given' | 'family' | 'nickname') => (typeof v?.[k] === 'string' ? (v[k] as string) : '');
        const name = pick('fn') || `${pick('given')} ${pick('family')}`.trim() || pick('nickname');
        if (!name) return;
        const asking = this.#asking.get(acc);
        const r = asking?.get(jid);
        if (!asking || !r) return;
        asking.set(jid, { ...r, name });
        this.#changed(acc);
    }

    #changed(acc: string): void {
        this.#rows.delete(acc);
        this.changed();
    }
}

/** Whether `jid` is a room or channel `acc` has a chat row for: a group chat, or a MUX room's channel. */
function isRoomJid(store: Store, acc: string, jid: string): boolean {
    const k = jid.toLowerCase();
    const { chats, activeAccount } = store.state;
    return chats.some((c) => (c.groupchat || !!c.mux_room) && roomOf(c.jid).toLowerCase() === k && chatAcc(c, activeAccount) === acc);
}

/** The most open requests kept per account. */
export const MAX_REQUESTS = 200;

/**
 * `chats` with each of `acc`'s requests a row of the list: the asker's chat
 * when there is one -- listed even with no history, or closed -- else a row
 * of their own, at the request's time in the list's order. The accepted ones
 * of `accepted` stay so, the contact's chat now. The same list when nobody
 * asks.
 *
 * One pass over each list, whatever their lengths:
 * the chats are looked up by JID and the new rows merged in, newest first,
 * each before the first chat of the account older than it as the list came
 * (an empty chat a request lists takes the request's time only after).
 */
export function withRequestRows(
    chats: ChatEntry[],
    acc: string,
    asking: readonly SubscriptionRequest[],
    accepted: readonly SubscriptionRequest[] = [],
): ChatEntry[] {
    if (!acc || (!asking.length && !accepted.length)) return chats;
    // The first chat of `acc` (or of no account) per JID, as `sameChat` finds it.
    const index = new Map<string, number>();
    chats.forEach((c, i) => {
        if ((!c.acc || c.acc === acc) && !index.has(c.jid)) index.set(c.jid, i);
    });
    let out = chats;
    const fresh: ChatEntry[] = [];
    const made = new Set<string>();
    for (const r of [...asking, ...accepted]) {
        const at = index.get(r.jid);
        if (at !== undefined) {
            const c = out[at]!;
            if (!isListed(c)) {
                if (out === chats) out = chats.slice();
                out[at] = { ...c, last_activity: c.last_activity || r.at, closed: false };
            }
            continue;
        }
        // Asked and accepted both: the one row, as the first made it.
        if (made.has(r.jid)) continue;
        made.add(r.jid);
        fresh.push({
            acc,
            jid: r.jid,
            name: r.name,
            groupchat: false,
            autojoin: false,
            last_activity: r.at,
            unread: 0,
            unread_mentions: 0,
            approved: false,
            groups: [],
            source: 'free',
            pinned: 0,
        });
    }
    if (!fresh.length) return out;
    // The backend's rows are newest first: each new row in before the first
    // older chat of the account, the newer of two new rows first (a stable
    // sort keeps the order they came in when their times are the same).
    fresh.sort((a, b) => b.last_activity - a.last_activity);
    const merged: ChatEntry[] = [];
    let k = 0;
    chats.forEach((c, i) => {
        if ((c.acc || acc) === acc) while (k < fresh.length && c.last_activity < fresh[k]!.last_activity) merged.push(fresh[k++]!);
        merged.push(out[i]!);
    });
    while (k < fresh.length) merged.push(fresh[k++]!);
    return merged;
}

export function subscriptionRequests(store: Store): SubscriptionRequests {
    return store.feature('subscription-requests', (s) => new SubscriptionRequests(s));
}
