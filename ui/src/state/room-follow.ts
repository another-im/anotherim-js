import type { JsonValue } from '../protocol/frames.js';
import { roomOf, type ChatEntry } from '../protocol/model.js';
import { Observable } from './observable.js';
import type { Store } from './store.js';
import { isMaking } from './create-room.js';
import { mux } from './mux.js';
import { throughGateway } from './through-gateway.js';
import { isLobby, type MuxSubscription } from '../protocol/mux.js';
import { FOLLOW_ROOMS } from './preferences.js';
import { roomWord } from './room-word.js';
import { wireBool } from '../protocol/coerce.js';
import { isGuestAccount } from './guest-link.js';
import { dropAccount } from './per-account.js';
import { roomIn } from './rooms-in.js';

/**
 * Following a room without joining it: ejabberd's MUC/Sub
 * (urn:xmpp:mucsub:0, libtacky's `mucsub`). A subscribed room sends the
 * account its messages with no presence in it, so they reach the account's
 * archive and its push while no client is in the room -- the phone asleep,
 * the app closed. Only where the room's service advertises MUC/Sub; on any
 * other server none of this is tried.
 *
 * What the user does:
 *
 * - "Follow" in Join room, and "Follow without joining" on a room's menu:
 *   subscribe; the room is listed with its messages and a "Following"
 *   mark, and writing in it takes a join ("Join to write").
 * - "Unfollow": unsubscribe. A room we are in stays joined; one we are not
 *   in keeps its row while it has history (no message is ever deleted).
 * - "Leave, keep following" on a joined room we follow: out of the room,
 *   the subscription kept.
 *
 * And by itself, while Settings' "Room notifications while the app is closed" is on (Expert
 * settings, Experimental; the installation setting `mucsub_auto`, unset is
 * on), so a joined room's messages reach a phone whose app is closed:
 *
 * - a room joined on a MUC/Sub service is followed too (`muc <Joined>`);
 * - after each connect the account's subscriptions are read (`mucsub
 *   subscriptions`) and every room we are in or set to join that is not
 *   among them is followed -- an install from before this is caught up;
 * - leaving a room ends its subscription too, unless the user asked to keep
 *   following;
 * - a room the user unfollowed while staying in it is left alone from then
 *   on (kept in `mucsub_unfollowed`, this installation's) until they follow
 *   it again or leave it.
 *
 * A MUX room or channel is never subscribed over MUC/Sub: that would be a
 * choice of `all` over whatever the member or the room's rules chose (mux-0
 * §8). Its level is the service's own (`mux set_subscription`), and by itself
 * only one nobody chose is set: none at all, or the service's default
 * (`none`, or `mentions`). It is `all`, whatever the chat's own mute or
 * "Mentions only" says: those decide what alerts, as in any room. Joined
 * again by hand after it was left, whose leave set `none`, it is set again.
 * Its menu has "Channel notifications…" for the Follow verbs.
 *
 * Off, nothing is subscribed or unsubscribed but by the user's own verbs.
 * A room the creator makes (state/create-room.ts) is subscribed there.
 */

/** The installation setting behind "Room notifications while the app is closed" (state/preferences.ts). */
export { FOLLOW_ROOMS };

/** The rooms unfollowed while joined, as a JSON list of `acc room` keys (lower case). */
export const UNFOLLOWED = 'mucsub_unfollowed';

/** Whether rooms are followed by themselves (unset is on). */
export function followRoomsAuto(settings: { get(key: string, dflt?: string): string }): boolean {
    return settings.get(FOLLOW_ROOMS, '1') !== '0';
}

const str = (v: JsonValue | undefined) => (typeof v === 'string' ? v : '');
const bare = (jid: string) => roomOf(jid).toLowerCase();
const key = (acc: string, room: string) => `${acc} ${bare(room)}`;

/** The service part of a room's JID: `room@service` -> `service`; a service is itself. */
export function serviceOf(jid: string): string {
    const b = bare(jid);
    const at = b.indexOf('@');
    return (at < 0 ? b : b.slice(at + 1)).split('/')[0] ?? '';
}

/** A room we are in, on our way in, or set to join. */
function inRoom(c: ChatEntry): boolean {
    if (c.room_state === 'joined' || c.room_state === 'joining') return true;
    return c.autojoin === true || (c.autojoin as unknown) === 1;
}

export class RoomFollow extends Observable {
    #store: Store;
    /** acc -> room (lower case) -> our nick in the subscription. */
    #subs = new Map<string, Map<string, string>>();
    /** `acc service` -> whether it speaks MUC/Sub, or the question out. */
    #support = new Map<string, boolean | Promise<boolean>>();
    /** Accounts whose subscriptions this session has read since their last connect. */
    #read = new Set<string>();
    /** `acc room` keys a subscribe is out for, so two paths do not both send one. */
    #out = new Set<string>();
    /** `acc room` keys whose automatic subscribe the room refused this session: not asked again. */
    #refused = new Set<string>();
    /** `acc room` keys of rooms joined by hand after they were left: a level `none` there is the leave's (`joining`). */
    #again = new Set<string>();
    /** `acc room` -> our levels in that MUX room, asked once a connect for all its channels. */
    #levels = new Map<string, Promise<MuxSubscription[]>>();
    /** The automatic follow is the main window's (`watch`); a window beside it only reads. */
    #watching = false;

    constructor(store: Store) {
        super();
        this.#store = store;
        store.backend.on('mucsub', 'Subscribed', (a) => this.#set(str(a.acc), str(a.jid), str(a.nick) || '-'));
        store.backend.on('mucsub', 'Unsubscribed', (a) => this.#set(str(a.acc), str(a.jid), null));
        store.backend.on('muc', 'Joined', (a) => void this.#joined(str(a.acc), str(a.jid), str(a.nick)));
        store.onConnected((acc) => void this.reconcile(acc));
        store.backend.on('account', 'Removed', (a) => {
            const acc = str(a.acc);
            this.#subs.delete(acc);
            this.#read.delete(acc);
            for (const k of [...this.#support.keys()]) if (k.startsWith(`${acc} `)) this.#support.delete(k);
        });
    }

    /** Follow rooms by themselves from this window (the main one's, boot.ts). */
    watch(): void {
        this.#watching = true;
    }

    /** Whether rooms are followed by themselves now (Settings' switch). */
    get auto(): boolean {
        return followRoomsAuto(this.#store.settings);
    }

    /** Whether the account follows the room (its chat JID or its bare JID). */
    followed(acc: string, jid: string): boolean {
        return !!acc && !!jid && !!this.#subs.get(acc)?.has(bare(jid));
    }

    /** Our nick in the room's subscription, '' when none is known. */
    nickOf(acc: string, jid: string): string {
        const nick = this.#subs.get(acc)?.get(bare(jid)) ?? '';
        return nick === '-' ? '' : nick;
    }

    /**
     * Whether the room's service speaks MUC/Sub as far as known: true or
     * false once asked, undefined before. Nothing is asked here (the menus
     * read it as they are built): each connect asks for the services of
     * the account's rooms, a join for its room's, Join room for the typed
     * one (`supports`).
     */
    supported(acc: string, jid: string): boolean | undefined {
        const v = this.#support.get(`${acc} ${serviceOf(jid)}`);
        return typeof v === 'boolean' ? v : undefined;
    }

    /** Whether the room's service advertises urn:xmpp:mucsub:0 (`mucsub supported` on the service, asked once). */
    supports(acc: string, jid: string): Promise<boolean> {
        const service = serviceOf(jid);
        if (!acc || !service) return Promise.resolve(false);
        const k = `${acc} ${service}`;
        const had = this.#support.get(k);
        if (had !== undefined) return Promise.resolve(had);
        const ask = this.#store.backend
            .request<JsonValue>('mucsub', 'supported', { acc, jid: service })
            .then(
                (v) => {
                    const on = wireBool(v);
                    this.#support.set(k, on);
                    this.changed();
                    return on;
                },
                () => {
                    // Not answered (offline, an older backend): no, for now, and asked again later.
                    this.#support.delete(k);
                    return false;
                },
            );
        this.#support.set(k, ask);
        return ask;
    }

    /**
     * Follow the room (the user's Follow): subscribed with `nick`, and kept
     * followed from then on. Rejects with the room's refusal.
     */
    async follow(acc: string, jid: string, nick: string, password = ''): Promise<void> {
        const room = bare(jid);
        await this.#optOut(acc, room, false);
        await this.#subscribe(acc, room, nick || this.#nickFor(acc, room), password);
    }

    /**
     * Unfollow (the user's): the subscription ends; a room we are in stays
     * joined, and is not followed again by itself.
     */
    async unfollow(acc: string, jid: string): Promise<void> {
        const room = bare(jid);
        const row = this.#row(acc, room);
        if (row && inRoom(row)) await this.#optOut(acc, room, true);
        await this.#store.backend.request('mucsub', 'unsubscribe', { acc, jid: room });
        this.#set(acc, room, null);
    }

    /**
     * The room was left (Leave, Leave and close, a bookmark removed): its
     * subscription ends too while the switch is on, unless `keep` (Leave,
     * keep following), which follows it if it was not. Called after the
     * leave went out.
     */
    left(acc: string, jid: string, keep = false): void {
        const room = bare(jid);
        void this.#optOut(acc, room, false);
        if (keep) {
            if (!this.followed(acc, room)) void this.#subscribe(acc, room, this.#nickFor(acc, room)).catch(() => undefined);
            return;
        }
        if (!this.auto || !this.followed(acc, room)) return;
        this.#store.backend.request('mucsub', 'unsubscribe', { acc, jid: room }).then(
            () => this.#set(acc, room, null),
            () => undefined,
        );
    }

    /** Whether the server still has a subscription of ours to the room, asked now: another device may have ended it. */
    async stillFollowed(acc: string, jid: string): Promise<boolean> {
        if (this.supported(acc, jid) !== false) await this.#readSubs(acc);
        return this.followed(acc, jid);
    }

    /** The user joins a room (chat-actions.ts `joinRoom`), told before it goes out. */
    joining(acc: string, jid: string): void {
        const room = bare(jid);
        const row = this.#row(acc, room);
        if (!row || !inRoom(row)) this.#again.add(key(acc, room));
    }

    /**
     * After a connect: the account's subscriptions as the server has them,
     * then -- with the switch on -- every room we are in or set to join on
     * a MUC/Sub service that is not among them followed, but for one the
     * user unfollowed.
     */
    async reconcile(acc: string): Promise<void> {
        if (!acc) return;
        this.#read.delete(acc);
        dropAccount(acc, this.#levels);
        if (!(await this.#readSubs(acc))) return;
        this.#read.add(acc);
        // The services of the account's rooms, asked once each, so the menus know.
        const rows = this.#store.state.chats.filter((c) => c.acc === acc && c.groupchat && !c.pm);
        await Promise.all([...new Set(rows.map((c) => serviceOf(c.jid)))].filter(Boolean).map((sv) => this.supports(acc, sv)));
        await this.#store.settings.load([FOLLOW_ROOMS, UNFOLLOWED]).catch(() => undefined);
        if (!this.#watching || !this.auto) return;
        for (const c of rows.filter(inRoom)) await this.#auto(acc, bare(c.jid), c.nick ?? '');
    }

    /** The account's subscriptions read from the server into the store and here; false when it did not answer. */
    async #readSubs(acc: string): Promise<boolean> {
        let list: JsonValue;
        try {
            list = await this.#store.backend.request<JsonValue>('mucsub', 'subscriptions', { acc });
        } catch {
            return false;
        }
        const subs = new Map<string, string>();
        if (Array.isArray(list)) {
            for (const s of list) {
                if (!s || typeof s !== 'object' || Array.isArray(s)) continue;
                const jid = str(s.jid);
                if (jid) subs.set(bare(jid), str(s.nick) || '-');
            }
        }
        this.#subs.set(acc, subs);
        this.#publish(acc);
        return true;
    }

    /**
     * Read again when the last answer names no channel of a MUX room beside
     * its lobby: a service just up may not know them yet, and the copies of
     * a channel that is not named are not believed. Asked as we get into
     * the room and as its page opens.
     */
    recheck(acc: string, room: string): void {
        const subs = this.#subs.get(acc);
        // What it is the gateway's may have been learnt since.
        if (subs) this.#publish(acc);
        const channels = mux(this.#store).order(acc, room) ?? [];
        if (!subs || channels.some((c) => c !== bare(room) && subs.has(c))) return;
        void this.#readSubs(acc);
    }

    /** A MUX room we are no member of any more: neither it nor its CHANNELS are followed. */
    ended(acc: string, channels: readonly string[]): void {
        for (const c of channels) this.#set(acc, c, null);
    }

    /** A room we got into: followed too, once the account's list is read (the reconcile covers the rooms joined before). */
    async #joined(acc: string, jid: string, nick: string): Promise<void> {
        if (!acc || !jid || !this.#read.has(acc)) return;
        // Asked in every window, so its menus know; followed from the main one alone.
        const on = await this.supports(acc, jid);
        if (!this.#watching || !on) return;
        await this.#store.settings.load([FOLLOW_ROOMS, UNFOLLOWED]).catch(() => undefined);
        if (!this.auto) return;
        await this.#auto(acc, bare(jid), nick);
    }

    /** One room's automatic follow, where nothing says no. */
    async #auto(acc: string, room: string, nick: string): Promise<void> {
        // A guest is followed nowhere: MUX gives a guest nothing while away and
        // refuses its subscription (anotherim-js#202), and the session ends with the tab.
        if (isGuestAccount(acc)) return;
        const k = key(acc, room);
        if (this.#out.has(k) || this.#refused.has(k) || this.#unfollowed().has(k)) return;
        // Among the subscriptions already; a MUX channel is there at `mentions` too, which may be nobody's choice.
        const isMux = this.isMux(acc, room);
        if (!isMux && this.followed(acc, room)) return;
        // The creator subscribes the room it makes itself.
        if (isMaking(acc, room)) return;
        if (isMux || (await mux(this.#store).knownRoom(acc, room))) return this.#muxLevel(acc, room, k);
        if (!(await this.supports(acc, room))) return;
        if (this.followed(acc, room) || !this.auto) return;
        await this.#subscribe(acc, room, nick || this.#nickFor(acc, room), '', true).catch(() => this.#refused.add(k));
    }

    /** Whether a room is a MUX one as far as known now: its row says so, or its service is one of the account's server. */
    isMux(acc: string, room: string): boolean {
        const row = this.#row(acc, room);
        return !!row?.mux_room || !!row?.mux_encryption || !!mux(this.#store).services(acc)?.some((s) => s.jid.toLowerCase() === serviceOf(room));
    }

    /** A MUX room's or channel's level where nobody chose one, so its messages reach a phone whose app is closed. */
    async #muxLevel(acc: string, room: string, k: string): Promise<void> {
        const row = this.#row(acc, room);
        // A voice channel's chat has a level of its own by default (mux-voice-0 §12).
        if (row?.mux_kind && row.mux_kind !== 'text') return;
        const parent = bare(row?.mux_room ?? room);
        this.#out.add(k);
        try {
            const again = this.#again.has(k);
            const blind = !(await this.#seesMentions(acc, row));
            const unchosen = (rows: MuxSubscription[]) => {
                const has = Array.isArray(rows) ? rows.find((s) => bare(s.channel) === room) : undefined;
                // The service's own default, `none` or (mux 0.4) `mentions`, is nobody's choice; a rule's (`hat`) is the room's.
                const byDefault = !!has && !has.hat && ((has.level === 'none' && has.origin !== 'explicit') || (has.level === 'mentions' && has.origin === 'default' && blind));
                return !has || byDefault || (has.level === 'none' && again);
            };
            // One is set only by what was read right before: a choice made meanwhile stands.
            const had = this.#levels.get(key(acc, parent));
            let set = again || !had || unchosen(await had);
            if (set) {
                if (had) this.#levels.delete(key(acc, parent));
                set = unchosen(await this.#muxRows(acc, parent, !!had || again)) && this.auto;
            }
            if (set) {
                this.#levels.delete(key(acc, parent));
                await this.#setMuxLevel(acc, parent, room);
            }
            this.#again.delete(k);
        } catch {
            // Not a member, or no answer: asked again at the next connect or join.
            this.#levels.delete(key(acc, parent));
        } finally {
            this.#out.delete(k);
        }
    }

    /**
     * Whether the service can tell who is mentioned in a channel, so that
     * its default `mentions` reaches us and stands: one known to be in the
     * clear. A lobby in the clear may be encrypted by its members all the
     * same (mux-0 §6.4 rule 4).
     */
    async #seesMentions(acc: string, row: ChatEntry | undefined): Promise<boolean> {
        if (row?.mux_encryption !== 'none') return false;
        return !isLobby(row) || (await roomWord(this.#store.api, acc, row.jid).catch(() => 'unknown')) === 'clear';
    }

    /** Our levels in a MUX room, asked once for all its channels (`#levels`). */
    #muxRows(acc: string, parent: string, fresh = false): Promise<MuxSubscription[]> {
        const k = key(acc, parent);
        let rows = this.#levels.get(k);
        if (!rows) {
            rows = mux(this.#store).readSubscriptions(acc, parent, fresh);
            this.#levels.set(k, rows);
        }
        return rows;
    }

    async #setMuxLevel(acc: string, parent: string, room: string): Promise<void> {
        await this.#store.backend.request('mux', 'set_subscription', { acc, room: parent, channel: room, level: 'all' });
        mux(this.#store).subscriptionsMoved(acc, parent);
        this.#set(acc, room, '-');
    }

    /** `inside`: a room we are in, or kept joined, followed by itself. */
    async #subscribe(acc: string, room: string, nick: string, password = '', inside = false): Promise<void> {
        if (this.isMux(acc, room)) return this.#setMuxLevel(acc, bare(this.#row(acc, room)?.mux_room ?? room), room);
        const k = key(acc, room);
        this.#out.add(k);
        try {
            await this.#bookmark(acc, room, nick, password, inside);
            await this.#store.backend.request('mucsub', 'subscribe', { acc, jid: room, nick, ...(password ? { password } : {}) });
            this.#set(acc, room, nick);
        } finally {
            this.#out.delete(k);
        }
    }

    /**
     * The room bookmarked before it is subscribed: our other devices take a
     * subscription no bookmark names for somebody else's doing, and show an
     * invitation (libtacky 1.5). One it has is left as it is; a refusal
     * keeps us from subscribing. One we are `inside` is set to join, whatever
     * its row says: the row comes after `muc <Joined>` and may not be there
     * yet, or say we are out. Not one left since.
     */
    async #bookmark(acc: string, room: string, nick: string, password: string, inside: boolean): Promise<void> {
        const list = await this.#store.backend.request<JsonValue>('bookmarks', 'get', { acc });
        if (Array.isArray(list) && list.some((b) => !!b && typeof b === 'object' && !Array.isArray(b) && bare(str(b.jid)) === room)) return;
        const row = this.#row(acc, room);
        await this.#store.backend.request('bookmarks', 'item', {
            acc,
            jid: room,
            nick,
            autojoin: (inside && roomIn(acc, room) !== 'left') || (row && inRoom(row)) ? 1 : 0,
            ...(row?.name ? { name: row.name } : {}),
            ...(password ? { password } : {}),
        });
    }

    /** Our nick for a subscription: the bookmark's, else the account's local part. */
    #nickFor(acc: string, room: string): string {
        const nick = this.#row(acc, room)?.nick ?? '';
        return nick || acc.split('@')[0] || acc;
    }

    #row(acc: string, room: string): ChatEntry | undefined {
        return this.#store.state.chats.find((c) => c.acc === acc && c.groupchat && !c.pm && bare(c.jid) === room);
    }

    #unfollowed(): Set<string> {
        try {
            const v = JSON.parse(this.#store.settings.get(UNFOLLOWED, '[]')) as unknown;
            return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
        } catch {
            return new Set();
        }
    }

    /** Mark (or clear) a room as unfollowed while joined. */
    async #optOut(acc: string, room: string, on: boolean): Promise<void> {
        // A mark is read before it is added to; a clear goes by what is known
        // (the reconcile reads the list at each connect), so a leave asks nothing.
        if (on) await this.#store.settings.load([UNFOLLOWED]).catch(() => undefined);
        const set = this.#unfollowed();
        const k = key(acc, room);
        if (set.has(k) === on) return;
        if (on) set.add(k);
        else set.delete(k);
        this.#store.settings.set(UNFOLLOWED, set.size ? JSON.stringify([...set].sort()) : '');
    }

    #set(acc: string, jid: string, nick: string | null): void {
        if (!acc || !jid) return;
        const room = bare(jid);
        let subs = this.#subs.get(acc);
        if (nick === null) {
            if (!subs?.delete(room)) return;
        } else {
            if (!subs) this.#subs.set(acc, (subs = new Map()));
            if (subs.get(room) === nick || (subs.has(room) && nick === '-')) return;
            subs.set(room, nick);
        }
        this.#publish(acc);
    }

    #publish(acc: string): void {
        // A gateway's MUX room sends copies of all its channels: nobody chose to follow one, and opening it joins it.
        const own = [...(this.#subs.get(acc)?.keys() ?? [])].filter((j) => !(throughGateway(this.#store, acc, j) && this.isMux(acc, j)));
        this.#store.setFollowed(acc, new Set(own));
        this.changed();
    }
}

export function roomFollow(store: Store): RoomFollow {
    return store.feature('room-follow', (s) => new RoomFollow(s));
}
