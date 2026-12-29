// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { chatActions, isListed, roomGate } from '../src/state/chat-actions.js';
import { FOLLOW_ROOMS, UNFOLLOWED, roomFollow, serviceOf } from '../src/state/room-follow.js';
import { Store } from '../src/state/store.js';
import { markGuestAccount } from '../src/state/guest-link.js';
import { menuItems } from '../src/views/menus.js';
import '../src/views/contacts.js';
import '../src/views/chat-list.js';
import '../src/views/room-gate.js';
import type { AimChatList } from '../src/views/chat-list.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';

/*
 * Following a room without joining it (MUC/Sub, lane FS): the user's
 * Follow, Unfollow and "Leave, keep following"; and, while Settings'
 * "Room notifications while the app is closed" is on (unset is on), a joined room on a service
 * that speaks MUC/Sub followed by itself -- at its join, and for the rooms
 * found unfollowed after a connect -- its subscription ending with a leave,
 * a room the user unfollowed in place left alone. Nothing is ever tried on a
 * service without MUC/Sub, nor by itself with the switch off.
 */

const ACC = 'ann@another.im';
const SUB = 'conference.another.im';
const TCL = `tcl@${SUB}`;
const POND = `pond@${SUB}`;
const PROSODY = 'room@muc.prosody.example';

function room(jid: string, over: Partial<ChatEntry> = {}): ChatEntry {
    return {
        jid: `${jid}?join`,
        name: jid.split('@')[0],
        groupchat: true,
        autojoin: true,
        approved: true,
        groups: [],
        last_activity: 0,
        unread: 0,
        unread_mentions: 0,
        room_state: 'joined',
        nick: 'ann',
        source: 'bookmarks',
        ...over,
    } as ChatEntry;
}

interface Server {
    /** The account's subscriptions, room -> nick, as the server keeps them. */
    subs: Map<string, string>;
    /** Services that speak MUC/Sub. */
    mucsub: Set<string>;
    settings: Map<string, string>;
    /** The server's MUX services, and our levels in its rooms' channels. */
    mux?: string[];
    levels?: Array<{ channel: string; level: string; origin: string; hat?: string }>;
    /** Rooms bookmarked beside those in the list; refusing to write one. */
    books?: Set<string>;
    noBooks?: boolean;
    /** Rooms that refuse a subscription. */
    refuse?: Set<string>;
}

/** Answer every request of the follow's that is out, as `server` would, until none is. */
async function pump(t: FakeTransport, server: Server, answered: Set<number>) {
    for (let round = 0; round < 12; round++) {
        await flush();
        let any = false;
        for (const f of t.sent) {
            const token = f[3] as number | undefined;
            if (token === undefined || answered.has(token)) continue;
            const [module, method] = [f[0], f[1]];
            const args = f[2] as Record<string, JsonValue>;
            let value: JsonValue | undefined;
            let error = '';
            if (module === 'mucsub' && method === 'subscriptions') {
                value = [...server.subs].map(([jid, nick]) => ({ jid, nick, events: ['messages'] }));
            } else if (module === 'mucsub' && method === 'supported') {
                value = server.mucsub.has(serviceOf(String(args.jid)));
            } else if (module === 'mucsub' && method === 'subscribe') {
                const jid = String(args.jid);
                if (server.refuse?.has(jid)) error = 'not-allowed';
                else {
                    server.subs.set(jid, String(args.nick));
                    value = '';
                }
            } else if (module === 'mucsub' && method === 'unsubscribe') {
                server.subs.delete(String(args.jid));
                value = '';
            } else if (module === 'bookmarks' && method === 'get') {
                value = [...(server.books ?? [])].map((jid) => ({ jid, autojoin: 1 }));
            } else if (module === 'bookmarks' && method === 'item') {
                if (server.noBooks) error = 'internal-server-error';
                else value = '';
            } else if (module === 'mux' && method === 'services') {
                value = (server.mux ?? []).map((jid) => ({ jid, name: 'Rooms', may_create: true }));
            } else if (module === 'mux' && method === 'subscriptions') {
                value = server.levels ?? [];
            } else if (module === 'mux' && method === 'set_subscription') {
                const channel = String(args.channel);
                server.levels = [...(server.levels ?? []).filter((s) => s.channel !== channel), { channel, level: String(args.level), origin: 'explicit' }];
                value = server.levels;
            } else if (module === 'setting' && method === 'get') {
                value = server.settings.get(String(args.key)) ?? '';
            } else if (module === 'setting' && method === 'get_many') {
                const keys = Array.isArray(args.keys) ? args.keys.map(String) : [];
                value = Object.fromEntries(keys.map((k) => [k, server.settings.get(k) ?? '']));
            } else continue;
            answered.add(token);
            any = true;
            t.deliver(error ? ['error', token, error] : ['result', token, value!]);
        }
        if (!any && round > 2) break;
    }
}

async function world(rows: ChatEntry[], server: Partial<Server> = {}) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    // Its events wired; the storage status it asks is never answered.
    void store.begin();
    const follow = roomFollow(store);
    follow.watch();
    const srv: Server = { subs: new Map(), mucsub: new Set([SUB]), settings: new Map(), ...server };
    const answered = new Set<number>();
    srv.books ??= new Set(rows.filter((r) => r.source === 'bookmarks').map((r) => r.jid.replace(/\?join$/, '')));
    for (const r of rows) transport.event('chatlist', 'Item', { acc: ACC, item: r as unknown as JsonValue });
    await flush();
    const go = () => pump(transport, srv, answered);
    const connect = async () => {
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await go();
    };
    const sent = (method: string) => transport.calls('mucsub', method).map(([a]) => a);
    const row = (jid: string) => store.state.chats.find((c) => c.jid === `${jid}?join`);
    return { transport, store, follow, srv, go, connect, sent, row, done: () => backend.stop() };
}

describe('the bookmark a followed room has (libtacky 1.5: without one our other devices take it for an invitation)', () => {
    it('is written before the subscription where there is none: joined as it is, or not joined; one that is there is left alone', async () => {
        const w = await world([room(TCL), room(POND, { room_state: 'idle', autojoin: false })], { books: new Set() });
        await w.connect();
        const order = () => w.transport.sent.filter((f) => (f[0] === 'bookmarks' && f[1] === 'item') || (f[0] === 'mucsub' && f[1] === 'subscribe')).map((f) => [f[1], (f[2] as Record<string, JsonValue>).jid, (f[2] as Record<string, JsonValue>).autojoin]);
        expect(order()).toEqual([['item', TCL, 1], ['subscribe', TCL, undefined]]);
        const following = w.follow.follow(ACC, POND, 'ann');
        await w.go();
        await following;
        expect(order().slice(2)).toEqual([['item', POND, 0], ['subscribe', POND, undefined]]);
        await w.done();
        const had = await world([room(TCL)]);
        await had.connect();
        expect(had.transport.calls('bookmarks', 'item')).toEqual([]);
        expect(had.sent('subscribe')).toHaveLength(1);
        await had.done();
    });

    it('joins by itself for a room just joined whose row is not here yet or still says we are out, and not for one left meanwhile', async () => {
        const w = await world([room(POND, { room_state: 'idle', autojoin: false, source: 'free' })], { books: new Set() });
        await w.connect();
        const items = () => w.transport.calls('bookmarks', 'item').map(([a]) => [a.jid, a.autojoin]);
        w.transport.event('muc', 'Joined', { acc: ACC, jid: TCL, nick: 'ann' });
        await w.go();
        w.transport.event('muc', 'Joined', { acc: ACC, jid: POND, nick: 'ann' });
        await w.go();
        expect(items()).toEqual([[TCL, 1], [POND, 1]]);
        // Left between the join and the bookmark, the subscription kept: that is no autojoin.
        const gone = `gone@${SUB}`;
        w.transport.event('muc', 'Joined', { acc: ACC, jid: gone, nick: 'ann' });
        chatActions(w.store).leaveRoom(ACC, gone, true);
        await w.go();
        expect(items().filter(([jid]) => jid === gone).every(([, on]) => on === 0)).toBe(true);
        await w.done();
    });

    it('not written, nothing is subscribed, and Follow says so', async () => {
        const w = await world([room(POND, { room_state: 'idle', autojoin: false })], { books: new Set(), noBooks: true });
        await w.connect();
        const following = w.follow.follow(ACC, POND, 'ann').then(() => 'done', () => 'refused');
        await w.go();
        expect(await following).toBe('refused');
        expect(w.sent('subscribe')).toEqual([]);
        await w.done();
    });
});

describe('following rooms by themselves', () => {
    it('after a connect, follows every room we are in on a MUC/Sub service that is not followed yet, once, with its nick', async () => {
        const w = await world([room(TCL), room(POND, { room_state: 'idle', autojoin: true }), room(PROSODY), room(`old@${SUB}`, { autojoin: false, room_state: 'idle' })], {
            subs: new Map([[POND, 'ann']]),
        });
        await w.connect();
        expect(w.sent('subscriptions')).toEqual([{ acc: ACC }]);
        // The services asked once each, the Prosody one too: it says no.
        expect(w.sent('supported').map((a) => a.jid).sort()).toEqual([SUB, 'muc.prosody.example']);
        // Only tcl: pond is followed already, the Prosody room's service has no MUC/Sub, old is a room we left.
        expect(w.sent('subscribe')).toEqual([{ acc: ACC, jid: TCL, nick: 'ann' }]);
        expect(w.follow.followed(ACC, TCL)).toBe(true);
        expect(w.row(TCL)?.followed).toBe(true);
        expect(w.row(POND)?.followed).toBe(true);
        expect(w.row(PROSODY)?.followed).toBeUndefined();
        // A second connect finds them followed: nothing more is sent.
        w.transport.event('conn', 'State', { acc: ACC, state: 'connecting' });
        await w.connect();
        expect(w.sent('subscriptions')).toHaveLength(2);
        expect(w.sent('subscribe')).toHaveLength(1);
        await w.done();
    });

    it('follows a room as it is joined, under the nick it joined with; not one on a service without MUC/Sub', async () => {
        const w = await world([]);
        await w.connect();
        w.transport.event('chatlist', 'Item', { acc: ACC, item: room(TCL) as unknown as JsonValue });
        w.transport.event('muc', 'Joined', { acc: ACC, jid: TCL, nick: 'annika' });
        await w.go();
        expect(w.sent('subscribe')).toEqual([{ acc: ACC, jid: TCL, nick: 'annika' }]);
        w.transport.event('muc', 'Joined', { acc: ACC, jid: PROSODY, nick: 'ann' });
        await w.go();
        expect(w.sent('supported').map((a) => a.jid)).toContain('muc.prosody.example');
        expect(w.sent('subscribe')).toHaveLength(1);
        // A room that refuses is not asked again this session.
        w.srv.refuse = new Set([POND]);
        w.transport.event('muc', 'Joined', { acc: ACC, jid: POND, nick: 'ann' });
        await w.go();
        w.transport.event('muc', 'Joined', { acc: ACC, jid: POND, nick: 'ann' });
        await w.go();
        expect(w.sent('subscribe').filter((a) => a.jid === POND)).toHaveLength(1);
        expect(w.follow.followed(ACC, POND)).toBe(false);
        await w.done();
    });

    it('never follows a guest\u2019s room: MUX gives a guest no subscription (anotherim-js#202)', async () => {
        markGuestAccount(ACC, true);
        try {
            const w = await world([room(TCL)]);
            await w.connect();
            w.transport.event('muc', 'Joined', { acc: ACC, jid: TCL, nick: 'Kati' });
            await w.go();
            expect(w.sent('subscribe')).toEqual([]);
            expect(w.follow.followed(ACC, TCL)).toBe(false);
            await w.done();
        } finally {
            markGuestAccount(ACC, false);
        }
    });

    it('a leave ends the subscription; "Leave, keep following" keeps it, and follows a room that was not', async () => {
        const w = await world([room(TCL), room(POND)], { subs: new Map([[TCL, 'ann'], [POND, 'ann']]) });
        await w.connect();
        chatActions(w.store).leaveRoom(ACC, `${TCL}?join`);
        await w.go();
        expect(w.transport.calls('bookmarks', 'leave').map(([a]) => a.jid)).toEqual([`${TCL}?join`]);
        expect(w.sent('unsubscribe')).toEqual([{ acc: ACC, jid: TCL }]);
        expect(w.follow.followed(ACC, TCL)).toBe(false);
        chatActions(w.store).leaveRoom(ACC, `${POND}?join`, true);
        await w.go();
        expect(w.sent('unsubscribe')).toHaveLength(1);
        expect(w.follow.followed(ACC, POND)).toBe(true);
        // Kept following a room that was not followed: subscribed then.
        w.srv.subs.clear();
        w.transport.event('chatlist', 'Item', { acc: ACC, item: room(`x@${SUB}`) as unknown as JsonValue });
        await flush();
        chatActions(w.store).leaveRoom(ACC, `x@${SUB}?join`, true);
        await w.go();
        expect(w.sent('subscribe').at(-1)).toEqual({ acc: ACC, jid: `x@${SUB}`, nick: 'ann' });
        // A bookmark removed leaves the room: its subscription goes too.
        chatActions(w.store).removeBookmark(ACC, `x@${SUB}`);
        await w.go();
        expect(w.sent('unsubscribe').at(-1)).toEqual({ acc: ACC, jid: `x@${SUB}` });
        await w.done();
    });

    it('a room unfollowed in place stays joined and is not followed again by itself, till it is followed or left', async () => {
        const w = await world([room(TCL)], { subs: new Map([[TCL, 'ann']]) });
        await w.connect();
        const un = w.follow.unfollow(ACC, `${TCL}?join`);
        await w.go();
        await un;
        expect(w.sent('unsubscribe')).toEqual([{ acc: ACC, jid: TCL }]);
        expect(w.transport.calls('bookmarks', 'leave')).toEqual([]);
        const marked = w.transport.calls('setting', 'set').map(([a]) => a).find((a) => a.key === UNFOLLOWED);
        expect(marked?.value).toBe(JSON.stringify([`${ACC} ${TCL}`]));
        w.srv.settings.set(UNFOLLOWED, String(marked?.value));
        // The next connect, and a join, leave it alone.
        w.transport.event('conn', 'State', { acc: ACC, state: 'connecting' });
        await w.connect();
        w.transport.event('muc', 'Joined', { acc: ACC, jid: TCL, nick: 'ann' });
        await w.go();
        expect(w.sent('subscribe')).toEqual([]);
        // Follow again: the mark goes.
        const again = w.follow.follow(ACC, TCL, 'ann');
        await w.go();
        await again;
        expect(w.sent('subscribe')).toEqual([{ acc: ACC, jid: TCL, nick: 'ann' }]);
        expect(w.transport.calls('setting', 'set').map(([a]) => a).filter((a) => a.key === UNFOLLOWED).at(-1)?.value).toBe('');
        await w.done();
    });

    it('with "Room notifications while the app is closed" off: nothing subscribed or unsubscribed by itself, Follow and Unfollow still work', async () => {
        const w = await world([room(TCL), room(POND)], { subs: new Map([[POND, 'ann']]), settings: new Map([[FOLLOW_ROOMS, '0']]) });
        await w.connect();
        w.transport.event('muc', 'Joined', { acc: ACC, jid: TCL, nick: 'ann' });
        await w.go();
        expect(w.follow.auto).toBe(false);
        expect(w.sent('subscribe')).toEqual([]);
        chatActions(w.store).leaveRoom(ACC, `${POND}?join`);
        await w.go();
        expect(w.sent('unsubscribe')).toEqual([]);
        expect(w.follow.followed(ACC, POND)).toBe(true);
        const on = w.follow.follow(ACC, `${TCL}?join`, 'ann');
        await w.go();
        await on;
        expect(w.sent('subscribe')).toEqual([{ acc: ACC, jid: TCL, nick: 'ann' }]);
        const off = w.follow.unfollow(ACC, POND);
        await w.go();
        await off;
        expect(w.sent('unsubscribe')).toEqual([{ acc: ACC, jid: POND }]);
        await w.done();
    });

    it('a window beside the main one reads the subscriptions but follows nothing by itself', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        void store.begin();
        const follow = roomFollow(store);
        transport.event('chatlist', 'Item', { acc: ACC, item: room(TCL) as unknown as JsonValue });
        await flush();
        const srv: Server = { subs: new Map([[POND, 'ann']]), mucsub: new Set([SUB]), settings: new Map() };
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await pump(transport, srv, new Set());
        expect(follow.followed(ACC, POND)).toBe(true);
        expect(transport.calls('mucsub', 'subscribe')).toEqual([]);
        await backend.stop();
    });
});

/*
 * MUX rooms (mux-0 §8): a MUC/Sub subscribe would be a choice of `all` over
 * the member's own or the rooms' rules, so none is ever sent; the service's
 * own level is set where nobody chose one.
 */
describe('MUX rooms', () => {
    const MUX = 'mux.another.im';
    const LOBBY = `team@${MUX}`;
    const ch = (name: string) => `team.${name}@${MUX}`;
    const muxed = (jid: string, over: Partial<ChatEntry> = {}) => room(jid, { mux_room: LOBBY, mux_kind: 'text', ...over });
    const levels = (w: Awaited<ReturnType<typeof world>>) => w.transport.calls('mux', 'set_subscription').map(([a]) => a);

    it('sets a level only where nobody chose one, and sends no MUC/Sub subscribe', async () => {
        const names = ['fresh', 'unset', 'nothing', 'ruled', 'mentions'];
        const w = await world([muxed(LOBBY), ...names.map((n) => muxed(ch(n)))], {
            mucsub: new Set([SUB, MUX]),
            subs: new Map([[LOBBY, 'ann'], [ch('mentions'), 'ann']]),
            levels: [
                { channel: LOBBY, level: 'all', origin: 'default' },
                { channel: ch('unset'), level: 'none', origin: 'default' },
                { channel: ch('nothing'), level: 'none', origin: 'explicit' },
                { channel: ch('ruled'), level: 'none', origin: 'default', hat: 'https://ns.another.im/mux/hat/everyone' },
                { channel: ch('mentions'), level: 'mentions', origin: 'explicit' },
            ],
        });
        await w.connect();
        expect(w.sent('subscribe')).toEqual([]);
        expect(levels(w)).toEqual([
            { acc: ACC, room: LOBBY, channel: ch('fresh'), level: 'all' },
            { acc: ACC, room: LOBBY, channel: ch('unset'), level: 'all' },
        ]);
        await w.done();
    });

    it('raises a channel at `mentions` by the service\u2019s default, listed as a subscription already; not one chosen or ruled so; one question for the room', async () => {
        const names = ['plain', 'chosen', 'ruled', 'older'];
        const w = await world([muxed(LOBBY), ...names.map((n) => muxed(ch(n)))], {
            mucsub: new Set([SUB, MUX]),
            subs: new Map([[LOBBY, 'ann'], ...names.map((n) => [ch(n), 'ann'] as [string, string])]),
            levels: [
                { channel: LOBBY, level: 'all', origin: 'default' },
                { channel: ch('plain'), level: 'mentions', origin: 'default' },
                { channel: ch('chosen'), level: 'mentions', origin: 'explicit' },
                { channel: ch('ruled'), level: 'mentions', origin: 'default', hat: 'https://ns.another.im/mux/hat/everyone' },
                // A service that does not say whose choice it is.
                { channel: ch('older'), level: 'mentions', origin: '' },
            ],
        });
        await w.connect();
        expect(levels(w)).toEqual([{ acc: ACC, room: LOBBY, channel: ch('plain'), level: 'all' }]);
        expect(w.sent('subscribe')).toEqual([]);
        await w.done();
    });

    it('leaves a clear channel at the default `mentions`, which the service can tell; one encrypted or not known yet is raised, and `none` in any', async () => {
        const w = await world(
            [
                muxed(LOBBY, { mux_encryption: 'none' }),
                muxed(ch('clear'), { mux_encryption: 'none' }),
                muxed(ch('off'), { mux_encryption: 'none' }),
                muxed(ch('sealed'), { mux_encryption: 'omemo' }),
                muxed(ch('unknown'), { mux_encryption: 'unknown' as never }),
            ],
            {
                mucsub: new Set([SUB, MUX]),
                levels: [LOBBY, ch('clear'), ch('sealed'), ch('unknown')].map((channel) => ({ channel, level: 'mentions', origin: 'default' })).concat({ channel: ch('off'), level: 'none', origin: 'default' }),
            },
        );
        vi.spyOn(w.store.api, 'omemoRoomStatus').mockResolvedValue({ enabled: false, reasons: ['not_members_only'] } as never);
        await w.connect();
        const raised = [ch('off'), ch('sealed'), ch('unknown')];
        expect(levels(w).map((a) => a.channel)).toEqual(raised);
        // "Reset to default" there holds over a reconnect.
        w.srv.levels = w.srv.levels!.map((l) => (l.channel === ch('clear') ? { ...l, origin: 'default' } : l));
        w.transport.event('conn', 'State', { acc: ACC, state: 'disconnected' });
        await w.connect();
        expect(levels(w)).toHaveLength(raised.length);
        await w.done();
    });

    it('asks for the levels of a room once a connect, however many of its channels say they are joined', async () => {
        const names = ['a', 'b', 'c'];
        const w = await world([muxed(LOBBY), ...names.map((n) => muxed(ch(n)))], {
            mucsub: new Set([SUB, MUX]),
            levels: [LOBBY, ...names.map(ch)].map((channel) => ({ channel, level: 'all', origin: 'explicit' })),
        });
        await w.connect();
        for (const n of names) {
            w.transport.event('muc', 'Joined', { acc: ACC, jid: ch(n), nick: 'ann' });
            await w.go();
        }
        expect(w.transport.calls('mux', 'subscriptions')).toHaveLength(1);
        w.transport.event('conn', 'State', { acc: ACC, state: 'disconnected' });
        await w.connect();
        expect(w.transport.calls('mux', 'subscriptions')).toHaveLength(2);
        await w.done();
    });

    it('a level picked while the pass goes over the channels stands', async () => {
        const levels0 = [LOBBY, ch('a'), ch('b')].map((channel) => ({ channel, level: 'none', origin: 'default' }));
        const w = await world([muxed(LOBBY), muxed(ch('a')), muxed(ch('b'))], { mucsub: new Set([SUB, MUX]), levels: levels0 });
        const send = w.transport.send.bind(w.transport);
        w.transport.send = (f) => {
            // "Nothing" picked for b as a is being set.
            if (f[0] === 'mux' && f[1] === 'set_subscription' && (f[2] as { channel: string }).channel === ch('a')) {
                w.srv.levels = w.srv.levels!.map((l) => (l.channel === ch('b') ? { ...l, origin: 'explicit' } : l));
            }
            send(f);
        };
        await w.connect();
        expect(levels(w).map((a) => a.channel)).toEqual([LOBBY, ch('a')]);
        await w.done();
    });

    it('goes by the service where the row does not say yet, a room just joined', async () => {
        const w = await world([], { mucsub: new Set([SUB, MUX]), mux: [MUX] });
        await w.connect();
        w.transport.event('chatlist', 'Item', { acc: ACC, item: room(LOBBY) as unknown as JsonValue });
        w.transport.event('muc', 'Joined', { acc: ACC, jid: LOBBY, nick: 'ann' });
        await w.go();
        expect(w.sent('subscribe')).toEqual([]);
        expect(levels(w)).toEqual([{ acc: ACC, room: LOBBY, channel: LOBBY, level: 'all' }]);
        await w.done();
    });

    it('a channel left and joined again by hand reaches us again; "Nothing" chosen in one we are in stays', async () => {
        const dev = ch('dev');
        const w = await world([muxed(dev)], { mucsub: new Set([MUX]), subs: new Map([[dev, 'ann']]), levels: [{ channel: dev, level: 'all', origin: 'explicit' }] });
        await w.connect();
        chatActions(w.store).leaveRoom(ACC, `${dev}?join`);
        await w.go();
        expect(w.sent('unsubscribe')).toEqual([{ acc: ACC, jid: dev }]);
        w.srv.levels = [{ channel: dev, level: 'none', origin: 'explicit' }];
        w.transport.event('chatlist', 'Item', { acc: ACC, item: muxed(dev, { autojoin: false, room_state: 'idle' }) as unknown as JsonValue });
        await flush();
        chatActions(w.store).joinRoom(ACC, dev);
        const joined = async () => {
            w.transport.event('chatlist', 'Item', { acc: ACC, item: muxed(dev) as unknown as JsonValue });
            w.transport.event('muc', 'Joined', { acc: ACC, jid: dev, nick: 'ann' });
            await w.go();
        };
        await joined();
        expect(levels(w)).toHaveLength(1);
        // Chosen now: not touched by the next join or connect.
        w.srv.levels = [{ channel: dev, level: 'none', origin: 'explicit' }];
        w.srv.subs.clear();
        w.transport.event('mucsub', 'Unsubscribed', { acc: ACC, jid: dev, reason: 'requested' });
        chatActions(w.store).joinRoom(ACC, dev);
        await joined();
        await w.connect();
        expect(levels(w)).toHaveLength(1);
        expect(w.sent('subscribe')).toEqual([]);
        await w.done();
    });

    it('nothing by itself with the switch off; the Follow verbs are not on its menus', async () => {
        const w = await world([muxed(LOBBY)], { mucsub: new Set([MUX]), settings: new Map([[FOLLOW_ROOMS, '0']]) });
        await w.connect();
        expect(levels(w)).toEqual([]);
        for (const menu of ['chat-row', 'chat-header'] as const) {
            expect(menuItems(menu, { acc: ACC, chat: w.row(LOBBY)! }, w.store).map((i) => i.label).filter((l) => /follow/i.test(l))).toEqual([]);
        }
        await w.done();
    });
});

describe('a followed room in the list and the chat', () => {
    it('is listed with no join and no history, and its composer offers "Join to write"', async () => {
        const free = room(TCL, { autojoin: false, room_state: undefined, source: 'free', nick: undefined });
        const w = await world([free], { subs: new Map([[TCL, 'annika']]) });
        expect(isListed(w.row(TCL)!)).toBe(false);
        await w.connect();
        const r = w.row(TCL)!;
        expect(r.followed).toBe(true);
        expect(isListed(r)).toBe(true);
        expect(roomGate(r, true)).toMatchObject({ followed: true, failed: false, why: 'Following, not joined.' });
        expect(w.follow.nickOf(ACC, TCL)).toBe('annika');
        // Joined, the gate is gone; unfollowed, it is a room we are out of.
        expect(roomGate({ ...r, room_state: 'joined', autojoin: true }, true)).toBeNull();
        expect(roomGate({ ...r, followed: false, room_state: 'idle' }, true)?.followed).toBeUndefined();
        // The subscription ends: the row is a plain room's again.
        w.transport.event('mucsub', 'Unsubscribed', { acc: ACC, jid: TCL, reason: 'requested' });
        await flush();
        expect(w.row(TCL)?.followed).toBeUndefined();
        await w.done();
    });

    it('the row menu: Follow without joining, Follow room -- only where the service speaks MUC/Sub; Unfollow and Leave, keep following on the header alone', async () => {
        const w = await world([room(TCL), room(POND, { autojoin: false, room_state: 'idle' }), room(PROSODY)], { subs: new Map([[TCL, 'ann']]) });
        await w.connect();
        const labels = (jid: string) => menuItems('chat-row', { acc: ACC, chat: w.row(jid)! }, w.store).map((i) => i.label);
        // The row keeps one way out (the user, 2026-11-27): the followed room's two verbs are the header's.
        expect(labels(TCL)).not.toContain('Unfollow');
        expect(labels(TCL)).not.toContain('Leave, keep following');
        expect(menuItems('chat-header', { acc: ACC, chat: w.row(TCL)! }, w.store).map((i) => i.label)).toEqual(expect.arrayContaining(['Unfollow', 'Leave, keep following']));
        expect(labels(POND)).toContain('Follow without joining');
        expect(labels(POND)).not.toContain('Leave, keep following');
        expect(labels(PROSODY).filter((l) => /follow/i.test(l))).toEqual([]);
        const un = w.follow.unfollow(ACC, TCL);
        await w.go();
        await un;
        expect(labels(TCL)).toContain('Follow room');
        menuItems('chat-row', { acc: ACC, chat: w.row(POND)! }, w.store).find((i) => i.label === 'Follow without joining')!.run();
        await w.go();
        expect(w.sent('subscribe').at(-1)).toEqual({ acc: ACC, jid: POND, nick: 'ann' });
        expect(menuItems('chat-header', { acc: ACC, chat: w.row(POND)! }, w.store).map((i) => i.label)).toContain('Unfollow');
        await w.done();
    });
});

describe('the views', () => {
    it('the list marks a followed room we are out of "Following", undimmed; not one we are in', async () => {
        const el = document.createElement('aim-chat-list') as AimChatList;
        el.chats = [
            { ...room(TCL, { autojoin: false, room_state: undefined, source: 'free' }), followed: true, last_activity: 2 },
            { ...room(POND), followed: true, last_activity: 1 },
        ];
        document.body.appendChild(el);
        await el.updateComplete;
        const li = (jid: string) => el.shadowRoot!.querySelector(`li[data-jid="${jid}?join"]`)!;
        expect(li(TCL).querySelector('.kind--following')!.textContent!.trim()).toBe('Following');
        expect(li(TCL).querySelector('.name')!.className).not.toMatch(/name--idle/);
        expect(li(POND).querySelector('.kind--following')).toBeNull();
        el.remove();
    });

    it('the gate over a followed room\'s composer: "Join to write" joins it under the subscription\'s nick', async () => {
        const free = room(TCL, { autojoin: false, room_state: undefined, source: 'free', nick: undefined });
        const w = await world([free], { subs: new Map([[TCL, 'annika']]) });
        await w.connect();
        const r = w.row(TCL)!;
        const gate = document.createElement('aim-room-gate');
        gate.store = w.store;
        gate.acc = ACC;
        gate.jid = r.jid;
        gate.gate = roomGate(r, true);
        document.body.appendChild(gate);
        await gate.updateComplete;
        const root = gate.shadowRoot!;
        expect(root.querySelector('.why')!.textContent).toBe('Following, not joined.');
        const join = root.querySelector<HTMLButtonElement>('.join')!;
        expect(join.textContent!.trim()).toBe('Join to write');
        join.click();
        expect(w.transport.calls('bookmarks', 'item').at(-1)![0]).toEqual({ acc: ACC, jid: `${TCL}?join`, autojoin: 1, nick: 'annika' });
        gate.remove();
        await w.done();
    });
});
