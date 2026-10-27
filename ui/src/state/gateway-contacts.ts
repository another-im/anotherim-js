import type { JsonValue } from '../protocol/frames.js';
import { chatAcc, type ChatEntry } from '../protocol/model.js';
import type { Store } from './store.js';
import { gateways, networkName, type Gateway } from './gateways.js';
import { bareJid } from '../views/jid.js';
import { reason } from './reason.js';

/*
 * The chats of a linked gateway's account, listed by the gateway and searched
 * here (the user, 2026-10-27, on a Telegram account with 1000+ chats behind a
 * server that refuses tackygram the roster privilege: "We should somehow sync
 * the chat names (to let us find it using New chat button) - and in very first
 * interaction - ask the presence").
 *
 * The gateway lists them as XEP-0030 items at node `contacts` on its own JID,
 * paged by XEP-0059 (`disco items` follows the pages, up to libtacky's 50;
 * tackygram 0.3.7 answers 100 a page, 500 at most, so 5,000 chats), each item
 * `<id>@<gateway>` with the chat's name, newest chat first, as "Name
 * (@username)" for one with a public username, or "@username" alone for one
 * with no name; the username is searched beside the name. While it is still
 * reading the chats from Telegram it answers resource-constraint, and is
 * asked again a few seconds later (`BUSY_RETRY_MS`). Nothing
 * here touches the roster: picking one opens a chat with that JID, and the
 * first message out (or the gateway's own subscribe, approved by itself since
 * #54) brings the contact in.
 *
 * Kept per account and gateway for the session; asked again whenever New chat
 * or the chat list's search opens (one request in flight per gateway, the old
 * list standing meanwhile) and when what the gateway's presence or
 * registration says moves -- a gateway just linked, or one come back.
 */

/** XEP-0030 node the gateway lists the account's chats at. */
export const CONTACTS_NODE = 'contacts';

/**
 * A gateway still reading the account's chats from its network answers
 * resource-constraint ("ask again", tackygram's onItems): asked again this
 * much later, up to `BUSY_TRIES` times.
 */
export const BUSY_RETRY_MS = 4000;
export const BUSY_TRIES = 3;

/** The refusal of a gateway that has the list but not yet the chats in it. */
function busy(err: unknown): boolean {
    return /resource-constraint|still being read/i.test(reason(err));
}

/** At most this many hits are drawn for one search; the rest are counted. */
export const GATEWAY_HITS = 50;

/** One chat on the gateway's list. */
export interface GatewayContact {
    acc: string;
    /** The gateway's JID. */
    gateway: string;
    /** The gateway's identity type: `telegram`, `matrix`, ... */
    kind: string;
    /** `<id>@<gateway>`, bare and lower case. */
    jid: string;
    /** The chat's name as the gateway gives it, the `(@username)` taken off. */
    name: string;
    /** The public @username, without the @; '' for none. */
    username: string;
    /** Its place in the gateway's order (most recent first). */
    rank: number;
}

/** A search's hits, the first `GATEWAY_HITS` of `total`. */
export interface GatewayHits {
    hits: GatewayContact[];
    total: number;
}

/**
 * A name as the gateway may give it: "Mari Kask (@mari_k)", "@mari_k", or
 * just "Mari Kask". The username is searched beside the name.
 */
export function splitName(raw: string): { name: string; username: string } {
    const s = raw.trim();
    const tail = /^(.*?)\s*\(@([A-Za-z0-9_]{3,})\)$/.exec(s);
    if (tail) return { name: tail[1]!.trim() || `@${tail[2]}`, username: tail[2]! };
    const bare = /^@([A-Za-z0-9_]{3,})$/.exec(s);
    if (bare) return { name: s, username: bare[1]! };
    return { name: s, username: '' };
}

/**
 * Whether a contact matches the lower-cased query: by name, @username or
 * address; text starting with @ by the username alone, so the @ typed
 * first finds nobody yet.
 */
export function contactMatches(c: GatewayContact, q: string): boolean {
    if (!q) return true;
    const user = c.username.toLowerCase();
    if (q.startsWith('@')) return q.length > 1 && !!user && user.includes(q.slice(1));
    return c.name.toLowerCase().includes(q) || (!!user && user.includes(q)) || c.jid.includes(q);
}

/**
 * A gateway whose chat list is worth asking for: one the account registered
 * with (XEP-0077's <registered/>), or one that registers and is online to us
 * while its registration has not been read yet. Not one that only translates
 * (the telephone gateway lists nobody).
 */
export function listsContacts(g: Pick<Gateway, 'registers' | 'registered' | 'show'>): boolean {
    if (!g.registers || g.registered === false) return false;
    return g.registered === true || g.show !== 'offline';
}

function itemsOf(acc: string, g: Gateway, v: JsonValue): GatewayContact[] {
    const list = Array.isArray(v) ? v : [];
    const gw = g.jid.toLowerCase();
    const out: GatewayContact[] = [];
    const seen = new Set<string>();
    for (const i of list) {
        const m = (i && typeof i === 'object' && !Array.isArray(i) ? i : {}) as Record<string, JsonValue>;
        const jid = bareJid(String(m.jid ?? '')).toLowerCase();
        // Only the gateway's own users, each once; no node of anything.
        if (!jid || !jid.endsWith(`@${gw}`) || String(m.node ?? '') || seen.has(jid)) continue;
        seen.add(jid);
        const { name, username } = splitName(String(m.name ?? ''));
        out.push({ acc, gateway: gw, kind: g.kind, jid, name: name || jid.slice(0, jid.indexOf('@')), username, rank: out.length });
    }
    return out;
}

export class GatewayContacts {
    #store: Store;
    /** `acc|gateway` -> the list as last read. */
    #lists = new Map<string, GatewayContact[]>();
    /** `acc|gateway` -> the read in flight. */
    #asking = new Map<string, Promise<void>>();
    /** `acc|gateway` -> what its presence and registration said when last read. */
    #marks = new Map<string, string>();
    /** The accounts a list was asked for, whose gateways are followed. */
    #wanted = new Set<string>();
    #listeners = new Set<() => void>();

    constructor(store: Store) {
        this.#store = store;
        gateways(store).subscribe(() => this.#gatewaysMoved());
    }

    subscribe(fn: () => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /** Every listed chat of the account's linked gateways, in each gateway's order. */
    list(acc: string): GatewayContact[] {
        const out: GatewayContact[] = [];
        for (const [k, v] of this.#lists) if (k.startsWith(`${acc}|`)) out.push(...v);
        return out;
    }

    /** How many chats the account's gateways list, by network name ("Telegram": 1500). */
    counts(acc: string): Array<{ network: string; n: number }> {
        const by = new Map<string, number>();
        for (const c of this.list(acc)) {
            const n = networkName(c.kind);
            by.set(n, (by.get(n) ?? 0) + 1);
        }
        return [...by].map(([network, n]) => ({ network, n }));
    }

    /** The listed chat at this JID, if a gateway lists it. */
    find(acc: string, jid: string): GatewayContact | undefined {
        const bare = bareJid(jid).toLowerCase();
        const at = bare.indexOf('@');
        if (at < 0) return undefined;
        return this.#lists.get(`${acc}|${bare.slice(at + 1)}`)?.find((c) => c.jid === bare);
    }

    /**
     * The chats matching `q` (name, @username or address; case ignored), less
     * those `skip` holds, in the gateway's order: the first `limit`, and how
     * many matched.
     */
    search(acc: string, q: string, skip: ReadonlySet<string> = new Set(), limit = GATEWAY_HITS): GatewayHits {
        const s = q.trim().toLowerCase();
        if (!s) return { hits: [], total: 0 };
        const hits: GatewayContact[] = [];
        let total = 0;
        for (const c of this.list(acc)) {
            if (skip.has(c.jid) || !contactMatches(c, s)) continue;
            total++;
            if (hits.length < limit) hits.push(c);
        }
        return { hits, total };
    }

    /** Read the lists again: every linked gateway's, one request each at most. */
    refresh(acc: string): void {
        if (!acc) return;
        this.#wanted.add(acc);
        const gws = gateways(this.#store);
        gws.ensure(acc);
        for (const g of gws.list(acc)) {
            const k = `${acc}|${g.jid.toLowerCase()}`;
            this.#marks.set(k, mark(g));
            if (!listsContacts(g)) {
                // Unlinked: its list goes with the link.
                if (this.#lists.delete(k)) this.#changed();
                continue;
            }
            this.#read(acc, g);
        }
    }

    #read(acc: string, g: Gateway, tries = 0): void {
        const k = `${acc}|${g.jid.toLowerCase()}`;
        if (this.#asking.has(k)) return;
        const p = this.#store.backend
            .request<JsonValue>('disco', 'items', { acc, jid: g.jid, node: CONTACTS_NODE })
            .then(
                (v) => {
                    this.#lists.set(k, itemsOf(acc, g, v));
                    this.#changed();
                },
                (err: unknown) => {
                    // A gateway with no such list (item-not-found, an older
                    // tackygram) keeps what it had: nothing, usually. One
                    // still reading the chats is asked again a little later.
                    if (busy(err) && tries + 1 < BUSY_TRIES) {
                        setTimeout(() => {
                            const now = gateways(this.#store).find(acc, g.jid);
                            if (now && listsContacts(now)) this.#read(acc, now, tries + 1);
                        }, BUSY_RETRY_MS);
                    }
                },
            )
            .finally(() => this.#asking.delete(k));
        this.#asking.set(k, p);
    }

    /**
     * The gateways moved -- listed at last, one's presence or registration
     * changed: for every account a list was asked for, a gateway newly
     * linked (or come back) is read, one unlinked loses its list.
     */
    #gatewaysMoved(): void {
        const gws = gateways(this.#store);
        for (const acc of this.#wanted) {
            for (const g of gws.list(acc)) {
                const k = `${acc}|${g.jid.toLowerCase()}`;
                const was = this.#marks.get(k);
                const now = mark(g);
                if (was === now) continue;
                this.#marks.set(k, now);
                if (listsContacts(g)) this.#read(acc, g);
                else if (this.#lists.delete(k)) this.#changed();
            }
        }
    }

    #changed(): void {
        for (const fn of [...this.#listeners]) fn();
    }
}

/** What decides a gateway's list: whether it lists one, and whether it is offline (come back = read again). */
function mark(g: Gateway): string {
    return `${listsContacts(g)}|${g.show === 'offline'}`;
}

export function gatewayContacts(store: Store): GatewayContacts {
    return store.feature('gateway-contacts', (s) => new GatewayContacts(s));
}

/** A row for a listed gateway chat: what the chat pane and the lists draw before it has one of its own. */
export function gatewayEntry(c: GatewayContact): ChatEntry {
    return {
        acc: c.acc,
        jid: c.jid,
        name: c.name,
        groupchat: false,
        kind: 'chat',
        autojoin: false,
        last_activity: 0,
        unread: 0,
        unread_mentions: 0,
        approved: false,
        groups: [],
        source: 'gateway',
    };
}

/**
 * The list with a row for the open chat when it is a listed gateway chat the
 * backend has no row for yet (no message either way, not in the roster): the
 * chat pane draws it by its name, and the first message makes the row real.
 */
export function withGatewayRow(store: Store, chats: ChatEntry[], acc: string, openChat: string): ChatEntry[] {
    if (!acc || !openChat || /[/?]/.test(openChat)) return chats;
    if (chats.some((c) => c.jid === openChat && chatAcc(c, acc) === acc)) return chats;
    const c = gatewayContacts(store).find(acc, openChat);
    return c ? [...chats, gatewayEntry(c)] : chats;
}
