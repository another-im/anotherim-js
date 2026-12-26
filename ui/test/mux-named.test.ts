// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { chatAcc } from '../src/protocol/model.js';
import { isGhost, isRow, type PlacedRow } from '../src/protocol/mux.js';
import { gatewayOf } from '../src/state/gateway-chat.js';
import { authorOf, authors } from '../src/state/authors.js';
import { filterCandidates, mentionSource } from '../src/state/mentions.js';
import { RECOUNT_MS, SAID_AGAIN_MS, SAID_MS, mux } from '../src/state/mux.js';
import { CATCHUP_MAX_MS, JOIN_GAP_MS, NO_CATCHUP_MS, WAIT_MS, watchNamedChannels } from '../src/state/mux-named.js';
import { localJson, localSetJson } from '../src/state/local.js';
import { BEGUN_KEY, forgetLocal } from '../src/state/local-keys.js';
import { roomFollow } from '../src/state/room-follow.js';
import { Store } from '../src/state/store.js';
import '../src/views/chat-view.js';
import '../src/views/mux-lobby.js';
import '../src/views/mux-space.js';
import '../src/views/composer.js';
import type { AimComposer } from '../src/views/composer.js';
import type { AimChatView } from '../src/views/chat-view.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The channels a MUX room names in its <joined/> (a gateway's forum: its
 * lively topics) joined by themselves (state/mux-named.ts), what the room
 * says is unread in the rest, its members' number and the search for one.
 */

const ACC = 'ann@another.im';
const GW = 'gw.example';
const FORUM = `-100@${GW}`;
const CATS = `-100.7@${GW}`;
const DOGS = `-100.9@${GW}`;
const FISH = `-100.11@${GW}`;
const PLAIN = 'mux.another.im';
const TEAM = `team@${PLAIN}`;
const DEV = `team.dev@${PLAIN}`;

const row = (jid: string, over: Partial<ChatEntry> = {}): ChatEntry =>
    ({
        jid: `${jid}?join`,
        name: jid,
        groupchat: true,
        autojoin: true,
        approved: true,
        groups: [],
        last_activity: 0,
        unread: 0,
        unread_mentions: 0,
        room_state: 'joined',
        source: 'bookmarks',
        mux_room: FORUM,
        mux_kind: 'text',
        mux_encryption: 'none',
        ...over,
    }) as ChatEntry;

type Sub = { channel: string; level: string; origin?: string };
const topic = (channel: string, level = 'all'): Sub => ({ channel, level, origin: 'explicit' });

async function world(rows: ChatEntry[], over: { late?: boolean; unlisted?: boolean; listed?: string[]; archive?: Record<string, Array<{ id: string; timestamp: number; mentions_me?: boolean }>>; named?: Sub[]; member?: boolean; refuse?: string; said?: Array<{ channel: string; unread: number; mentions: number }> } = {}) {
    const { transport, backend } = await fakeBackend();
    const lists: Record<string, string[]> = { [FORUM]: [FORUM, CATS, DOGS, FISH, ...(over.listed ?? [])], [TEAM]: [TEAM, DEV, ...(over.listed ?? [])] };
    /** What each channel's archive holds, and this device's read points. */
    const archive = over.archive ?? {};
    const points = new Map<string, number>();
    const w = { named: over.named ?? [topic(CATS), topic(DOGS)], members: null as null | (() => JsonValue) };
    const inside = new Set<string>();
    let down = false;
    const ev = (m: string, n: string, a: Record<string, JsonValue>) => {
        transport.event(m, n, { acc: ACC, ...a });
        if (m === 'muc' && n === 'Joined') inside.add(String(a.jid));
        if (m === 'muc' && n === 'Left') inside.delete(String(a.jid));
        if (m === 'conn' && a.state !== 'connected') down = true;
        if (m === 'conn' && a.state === 'connected' && down) {
            down = false;
            // A new stream: libtacky tells every room it was in as left. A resumed one tells nothing.
            if (!a.resumed) for (const jid of [...inside]) ev('muc', 'Left', { jid, involuntary: true, codes: [] });
        }
        // The account's archive is read as the stream comes up.
        if (m === 'conn' && a.state === 'connected' && !over.late && !a.resumed) transport.event('message', 'CatchupDone', { acc: ACC, jid: '', count: 0 });
    };
    const auto = transport.auto;
    auto.set('mux.services', () => [{ jid: GW, name: 'Gateway' }, { jid: PLAIN, name: 'Rooms' }]);
    auto.set('mux.room', (a) => ({ jid: String(a.jid), is_room: String(a.jid) === FORUM || String(a.jid) === TEAM, member: over.member ?? true, members: 4321, online: 1, features: [] }));
    auto.set('mux.channels', (a) => (lists[String(a.room)] ?? []).map((jid, position) => ({ jid, name: jid, kind: 'text', position })));
    auto.set('mux.join', (a) => ({ room: String(a.room), nick: 'Ann', occupant_id: 'me', subscriptions: [{ channel: String(a.room), level: 'all', origin: 'explicit' }, ...w.named] }) as unknown as JsonValue);
    auto.set('mux.summary', () => (over.said ?? []).map((x) => ({ ...x })) as unknown as JsonValue);
    const services = [{ jid: GW, name: 'Gateway', identities: [{ category: 'gateway', type: 'x', name: 'Gateway' }], features: [] }] as unknown as JsonValue;
    // Not listed yet: the question is out until `list`.
    if (!over.unlisted) auto.set('search.services', () => services);
    auto.set('disco.info', (a) => ({ identities: a.jid === GW ? [{ category: 'gateway', type: 'x', name: 'Gateway' }] : [], features: [], forms: [] }) as unknown as JsonValue);
    auto.set('message.own_read', (a) => ({ timestamp: points.get(String(a.chat)) ?? 0, unread: 0, unread_again_ts: 0 }));
    // An empty store asks the archive: the page is in it from then on, unread until the read point passes it.
    auto.set('message.history', (a) => {
        const chat = String(a.chat);
        const page = (archive[chat.replace('?join', '')] ?? []).slice(-Number(a.limit));
        if (page.length) ev('chatlist', 'Item', { item: row(chat.replace('?join', ''), { source: 'free', autojoin: false, room_state: 'idle', unread: page.length, unread_mentions: page.filter((x) => x.mentions_me).length, last_message: page.at(-1) } as never) as unknown as JsonValue });
        return page as unknown as JsonValue;
    });
    auto.set('message.mark_own_read', (a) => {
        const chat = String(a.chat);
        const at = (archive[chat.replace('?join', '')] ?? []).find((x) => x.id === a.id)!.timestamp;
        points.set(chat, at);
        ev('message', 'OwnRead', { jid: chat, timestamp: at });
        const now = store.state.chats.find((c) => c.jid === chat);
        if (now) ev('chatlist', 'Item', { item: { ...now, unread: 0, unread_mentions: 0 } as unknown as JsonValue });
        return '';
    });
    // A join answered as libtacky tells it: the row is in, then the answer.
    auto.set('muc.join', (a) => {
        const jid = String(a.jid);
        if (jid !== over.refuse) {
            ev('muc', 'Joined', { jid, nick: 'Ann' });
            const had = store.state.chats.find((c) => c.jid === `${jid}?join`);
            ev('chatlist', 'Item', { item: { ...(had ?? {}), ...row(jid, { source: 'free', autojoin: false, unread: had?.unread ?? 0, unread_mentions: had?.unread_mentions ?? 0 }) } as unknown as JsonValue });
        }
        return '';
    });
    const store = new Store(backend);
    void store.begin();
    watchNamedChannels(store);
    ev('conn', 'State', { state: 'connected' });
    for (const r of rows) ev('chatlist', 'Item', { item: r as unknown as JsonValue });
    await flush();
    void gatewayOf(store, ACC, FORUM);
    await flush();
    const run = async (ms = 40 * JOIN_GAP_MS) => {
        await flush();
        await vi.advanceTimersByTimeAsync(ms);
        await flush();
    };
    const lobby = async (jid = FORUM) => {
        ev('muc', 'Joined', { jid, nick: 'Ann' });
        await run();
    };
    const joins = () => transport.calls('muc', 'join').map(([a]) => String(a.jid));
    const list = () => ev('search', 'Services', { services });
    return { ...w, w, list, transport, store, ev, run, lobby, joins, done: () => backend.stop() };
}

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
    localStorage.clear();
});

describe('the channels a room names in <joined/>', () => {
    it('are joined by themselves once we are in its lobby: no history, no bookmark, no level set', async () => {
        const w = await world([row(FORUM)]);
        roomFollow(w.store).watch();
        await w.lobby();
        expect(w.joins()).toEqual([CATS, DOGS]);
        expect(w.transport.calls('muc', 'join')[0]![0]).toEqual({ acc: ACC, jid: CATS, nick: 'Ann', history: { maxstanzas: 0 } });
        expect(w.transport.calls('bookmarks', 'item')).toEqual([]);
        expect(w.transport.calls('mux', 'set_subscription').map(([a]) => a.channel)).not.toContain(CATS);
        w.done();
    });

    it('are paced: thirty are not sent at once', async () => {
        const w = await world([row(FORUM)], { named: Array.from({ length: 30 }, (_, i) => topic(`-100.${i + 20}@${GW}`)), listed: Array.from({ length: 30 }, (_, i) => `-100.${i + 20}@${GW}`) });
        w.ev('muc', 'Joined', { jid: FORUM, nick: 'Ann' });
        await w.run(1);
        expect(w.joins().length).toBeLessThanOrEqual(4);
        await w.run();
        expect(new Set(w.joins()).size).toBe(30);
        expect(w.joins()).toHaveLength(30);
        w.done();
    });

    it('are no more than three out at once for the account, whatever its rooms, and one told to wait goes again', async () => {
        const w = await world([row(FORUM), row(TEAM, { mux_room: TEAM })], { named: [topic(CATS), topic(DOGS), topic(FISH), topic(DEV)] });
        w.transport.auto.delete('muc.join');
        w.ev('muc', 'Joined', { jid: FORUM, nick: 'Ann' });
        w.ev('muc', 'Joined', { jid: TEAM, nick: 'Ann' });
        await w.run();
        expect(w.joins()).toHaveLength(3);
        const refuse = (n: number, type: string) =>
            w.transport.deliver(['error', w.transport.calls('muc', 'join')[n]![1]!, 'no', { condition: 'resource-constraint', type }] as never);
        refuse(0, 'wait');
        refuse(1, 'cancel');
        await w.run(WAIT_MS[0]! - 200);
        expect(w.joins().filter((j) => j === CATS)).toHaveLength(1);
        await w.run(400);
        expect(w.joins().filter((j) => j === CATS)).toHaveLength(2);
        expect(w.joins().filter((j) => j === DOGS)).toHaveLength(1);
        w.done();
    });

    it('are joined again after every return of the service in one stream: only what stands counts', async () => {
        const topics = Array.from({ length: 30 }, (_, i) => `-100.${i + 20}@${GW}`);
        const w = await world([row(FORUM)], { named: topics.map((c) => topic(c)), listed: topics });
        await w.lobby();
        for (let n = 1; n <= 5; n++) {
            for (const jid of [FORUM, ...topics]) w.ev('muc', 'Left', { jid, involuntary: true, codes: ['332'] });
            const had = w.joins().length;
            await w.lobby();
            expect(new Set(w.joins().slice(had)).size).toBe(30);
        }
        w.done();
    });

    it('do not start read before it is known which services are gateways, and do as that comes, however late', async () => {
        const w = await world([row(FORUM)], { named: [topic(CATS, 'none')], archive: { [CATS]: [{ id: 'm', timestamp: 9 }] }, said: [{ channel: CATS, unread: 4, mentions: 1 }], unlisted: true });
        w.ev('mux', 'Joined', { room: FORUM, nick: 'Ann', occupant_id: 'me' });
        await w.lobby();
        await w.run(200_000);
        expect(w.transport.calls('message', 'history')).toEqual([]);
        expect(w.joins()).toEqual([]);
        w.list();
        await w.run();
        expect(w.joins()).toEqual([CATS]);
        await mux(w.store).refreshChannels(ACC, FORUM);
        expect(mux(w.store).roomItems(w.store.state.chats, ACC, FORUM).filter(isRow).map((r) => [r.unread, r.unread_mentions])).toEqual([[0, 0], [4, 1]]);
        w.done();
    });

    it('start read after the account\'s archive was read, one with a copy from it as it is; and without it after a bound', async () => {
        const w = await world([row(FORUM)], { late: true, named: [topic(CATS), topic(DOGS)], archive: { [CATS]: [{ id: 'm', timestamp: 9 }], [DOGS]: [{ id: 'd', timestamp: 9 }] } });
        w.ev('message', 'CatchupStarted', { jid: '' });
        await w.lobby();
        await w.run(NO_CATCHUP_MS);
        expect(w.joins()).toEqual([]);
        // A mention's copy, filed by the archive's walk: it is unread, and rings as itself.
        w.ev('chatlist', 'Item', { item: row(CATS, { source: 'free', room_state: 'idle', unread: 1, unread_mentions: 1, last_message: { id: 'c', timestamp: 8 } as never }) as unknown as JsonValue });
        w.ev('message', 'CatchupDone', { jid: '', count: 1, reason: 'error' });
        await w.run();
        expect(w.joins().sort()).toEqual([CATS, DOGS].sort());
        expect(w.transport.calls('message', 'mark_own_read').map(([a]) => a.chat)).toEqual([`${DOGS}?join`]);
        w.done();
        const never = await world([row(FORUM)], { late: true, named: [topic(CATS)] });
        never.ev('message', 'CatchupStarted', { jid: '' });
        await never.lobby();
        await never.run(CATCHUP_MAX_MS - 10_000);
        expect(never.joins()).toEqual([]);
        await never.run(20_000);
        expect(never.joins()).toEqual([CATS]);
        never.done();
        // A resumed stream reads no archive: a room joined in it does not wait for one.
        const resumed = await world([row(FORUM)], { late: true, named: [topic(CATS)] });
        await resumed.run(NO_CATCHUP_MS);
        await resumed.lobby();
        expect(resumed.joins()).toEqual([CATS]);
        resumed.done();
    });

    it("have the lobby start read beside them, on the first join of a gateway's room: its number is the room's, until it is read here", async () => {
        const old = [{ id: 'a', timestamp: 7 }, { id: 'b', timestamp: 8 }, { id: 'new', timestamp: 9 }];
        const said = [{ channel: FORUM, unread: 0, mentions: 0 }];
        const w = await world([row(FORUM)], { archive: { [FORUM]: old }, said });
        const counts = () => mux(w.store).roomItems(w.store.state.chats, ACC, FORUM).filter(isRow).map((r) => [r.unread, r.unread_mentions])[0];
        const filed = () => {
            w.ev('chatlist', 'Item', { item: row(FORUM, { unread: 3, unread_mentions: 1, last_message: old.at(-1) as never }) as unknown as JsonValue });
            w.ev('message', 'CatchupDone', { jid: `${FORUM}?join`, count: 3 });
        };
        await w.lobby();
        // Its page is on its way: nothing is read before it is here.
        expect(w.transport.calls('message', 'mark_own_read').map(([a]) => a.chat)).not.toContain(`${FORUM}?join`);
        w.ev('message', 'New', { jid: `${FORUM}?join`, message: { id: 'new', timestamp: 9 } });
        filed();
        await w.run();
        expect(w.transport.calls('message', 'mark_own_read').filter(([a]) => a.chat === `${FORUM}?join`).map(([a]) => a.id)).toEqual(['b']);
        expect(counts()).toEqual([0, 0]);
        // What Telegram has unread there is what it shows.
        said[0] = { channel: FORUM, unread: 4, mentions: 1 };
        await mux(w.store).refreshUnread(ACC, FORUM);
        expect(counts()).toEqual([4, 1]);
        // The next time in the lobby reads nothing by itself.
        w.ev('muc', 'Left', { jid: FORUM, involuntary: true, codes: ['332'] });
        await w.lobby();
        filed();
        await w.run();
        expect(w.transport.calls('message', 'mark_own_read').filter(([a]) => a.chat === `${FORUM}?join`)).toHaveLength(1);
        w.done();
    });

    it("have what they had missed counted once, by their row and not by the room's number beside it", async () => {
        localSetJson(BEGUN_KEY, { [`${ACC} ${CATS}`]: 5, [`${ACC} ${DOGS}`]: 5 });
        const w = await world([row(FORUM), ...[CATS, DOGS].map((c) => row(c, { source: 'free', autojoin: false, room_state: 'idle', last_message: { id: 'a', timestamp: 5 } as never }))], { said: [{ channel: CATS, unread: 2, mentions: 1 }] });
        const cats = () => mux(w.store).roomItems(w.store.state.chats, ACC, FORUM).filter(isRow).map((r) => [r.unread, r.unread_mentions]).filter(([n]) => n);
        w.ev('mux', 'Joined', { room: FORUM, nick: 'Ann', occupant_id: 'me' });
        await w.lobby();
        expect(cats()).toEqual([[2, 1]]);
        const asked = w.transport.calls('mux', 'summary').length;
        // Joined, the two lines the room counted come by the catch-up.
        w.ev('chatlist', 'Item', { item: row(CATS, { source: 'free', autojoin: false, unread: 2, unread_mentions: 1, last_message: { id: 'c', timestamp: 9 } as never }) as unknown as JsonValue });
        w.ev('message', 'CatchupDone', { jid: `${CATS}?join`, count: 2 });
        w.ev('message', 'CatchupDone', { jid: `${DOGS}?join`, count: 1 });
        await w.run(RECOUNT_MS + 100);
        expect(cats()).toEqual([[2, 1]]);
        expect(w.transport.calls('mux', 'summary')).toHaveLength(asked + 1);
        w.done();
    });

    it('leave the lobby its own count where something of it was here, and in a room of no gateway', async () => {
        const last = { id: 'a', timestamp: 7 };
        const w = await world([row(FORUM, { unread: 1, last_message: last as never }), row(TEAM, { mux_room: TEAM })], { archive: { [FORUM]: [last], [TEAM]: [last] }, said: [{ channel: FORUM, unread: 0, mentions: 0 }] });
        for (const jid of [FORUM, TEAM]) {
            await w.lobby(jid);
            w.ev('message', 'CatchupDone', { jid: `${jid}?join`, count: 1 });
            await w.run();
        }
        expect(w.transport.calls('message', 'mark_own_read').map(([a]) => a.chat).filter((c) => c !== `${CATS}?join` && c !== `${DOGS}?join`)).toEqual([]);
        expect(mux(w.store).roomItems(w.store.state.chats, ACC, FORUM).filter(isRow)[0]!.unread).toBe(1);
        w.done();
    });

    it('do not pass a line that came while the first page was fetched', async () => {
        const w = await world([row(FORUM)], { named: [topic(CATS)], archive: { [CATS]: [{ id: 'a', timestamp: 7 }, { id: 'b', timestamp: 8 }, { id: 'new', timestamp: 9 }] } });
        const page = w.transport.auto.get('message.history')!;
        w.transport.auto.set('message.history', (a) => {
            w.ev('message', 'New', { jid: `${CATS}?join`, message: { id: 'new', timestamp: 9 } });
            return page(a);
        });
        await w.lobby();
        expect(w.transport.calls('message', 'mark_own_read').map(([a]) => a.id)).toEqual(['b']);
        expect(w.joins()).toEqual([CATS]);
        w.done();
    });

    it('are joined once a connection, and once more after a new stream or a service that came back', async () => {
        const w = await world([row(FORUM)]);
        await w.lobby();
        await w.lobby();
        expect(w.joins()).toHaveLength(2);
        // Back on a resumed stream: no room tells a join.
        w.ev('conn', 'State', { state: 'connected' });
        await w.run();
        expect(w.joins()).toHaveLength(2);
        // The service stopped: out of every room with it, and in the lobby again.
        for (const jid of [FORUM, CATS, DOGS]) w.ev('muc', 'Left', { jid, involuntary: true, codes: ['332'] });
        await w.lobby();
        expect(w.joins()).toEqual([CATS, DOGS, CATS, DOGS]);
        w.ev('conn', 'State', { state: 'disconnected' });
        w.ev('conn', 'State', { state: 'connected' });
        await w.lobby();
        expect(w.joins()).toHaveLength(6);
        w.done();
    });

    it('leaves alone one that was left, has a bookmark of its own, was closed or refused us', async () => {
        const w = await world([row(FORUM), row(CATS, { autojoin: false, room_state: 'idle' }), row(DOGS, { source: 'free', closed: true, room_state: 'idle' })], {
            named: [topic(CATS), topic(DOGS), topic(FISH)],
            refuse: FISH,
        });
        await w.lobby();
        expect(w.joins()).toEqual([FISH]);
        await w.lobby();
        expect(w.joins()).toEqual([FISH]);
        expect(w.store.ui.state.toast).toBeFalsy();
        w.done();
    });

    it('asks again as the person opens a room that named the lobby alone, once an opening', async () => {
        const w = await world([row(FORUM)], { named: [] });
        await w.lobby();
        expect(w.joins()).toEqual([]);
        await w.run();
        expect(w.transport.calls('mux', 'join')).toHaveLength(1);
        mux(w.store).unfold(ACC, FORUM, true);
        await w.run();
        expect(w.transport.calls('mux', 'join')).toHaveLength(2);
        w.w.named.push(topic(CATS));
        mux(w.store).openPage(ACC, FORUM);
        await w.run();
        expect(w.joins()).toEqual([CATS]);
        mux(w.store).openPage('', null);
        mux(w.store).openPage(ACC, FORUM);
        await w.run();
        expect(w.transport.calls('mux', 'join')).toHaveLength(3);
        w.done();
    });

    it('are not followed by choice, and one never joined is joined as it is opened', async () => {
        const w = await world([row(FORUM), row(FISH, { source: 'free', room_state: 'idle', unread: 1 })], { named: [topic(CATS)] });
        roomFollow(w.store);
        w.ev('mucsub', 'Subscribed', { jid: FISH, nick: 'Ann' });
        await w.lobby();
        const fish = () => w.store.state.chats.find((c) => c.jid === `${FISH}?join`)!;
        expect(roomFollow(w.store).followed(ACC, FISH)).toBe(true);
        expect(fish().followed).not.toBe(true);
        expect(w.joins()).toEqual([CATS]);
        void w.store.openChat(fish().jid, ACC);
        await w.run();
        expect(w.joins()).toEqual([CATS, FISH]);
        expect(w.transport.calls('bookmarks', 'item')).toEqual([]);
        w.done();
    });

    it("show the room's own lines under the channel's name", async () => {
        const w = await world([row(CATS, { source: 'free', name: 'Forum · Cats' })]);
        const names = authors(w.store);
        w.transport.auto.set('author.get', () => ({ [`${CATS}/Bob`]: 'Bob' }));
        names.names(ACC, `${CATS}?join`);
        await w.run();
        expect(authorOf(names.names(ACC, `${CATS}?join`), CATS)).toBe('Cats');
        w.done();
    });

    it('asks a room of a single channel for nothing', async () => {
        const w = await world([row(FORUM)]);
        w.transport.auto.set('mux.room', (a) => ({ jid: String(a.jid), is_room: true, member: true, channels: 1 }));
        await w.lobby();
        expect(w.transport.calls('mux', 'join')).toEqual([]);
        w.done();
    });

    it('asks nothing of a room we are no member of, and joins nothing where the lobby alone is named', async () => {
        const out = await world([row(FORUM)], { member: false });
        await out.lobby();
        expect(out.transport.calls('mux', 'join')).toEqual([]);
        out.done();
        const old = await world([row(FORUM)], { named: [] });
        await old.lobby();
        expect(old.joins()).toEqual([]);
        old.done();
    });

    it("joins a gateway room's channels at level none, the whole room's mute, and no other room's", async () => {
        const w = await world([row(FORUM), row(TEAM, { mux_room: TEAM })], { named: [topic(CATS, 'none')] });
        await w.lobby();
        expect(w.joins()).toEqual([CATS]);
        w.w.named = [topic(DEV, 'none')];
        w.done();
        const plain = await world([row(TEAM, { mux_room: TEAM })], { named: [topic(DEV, 'none')] });
        await plain.lobby(TEAM);
        expect(plain.joins()).toEqual([]);
        plain.done();
    });

    it("takes the answer of the user's own join: one <join/>, and no bookmarks for a gateway's topics", async () => {
        const w = await world([]);
        const p = mux(w.store).join(ACC, FORUM);
        await w.run();
        expect((await p).ok).toBe(true);
        w.ev('chatlist', 'Item', { item: row(FORUM) as unknown as JsonValue });
        await w.lobby();
        expect(w.transport.calls('mux', 'join')).toHaveLength(1);
        expect(w.transport.calls('bookmarks', 'item').map(([a]) => a.jid)).toEqual([FORUM]);
        expect(w.joins()).toEqual([CATS, DOGS]);
        w.done();
    });

    it("keeps a bookmark for a channel another MUX service's join names", async () => {
        const w = await world([], { named: [topic(DEV)] });
        void mux(w.store).join(ACC, TEAM);
        await w.run();
        expect(w.transport.calls('bookmarks', 'item').map(([a]) => a.jid)).toEqual([TEAM, DEV]);
        w.done();
    });

    it('joins none once the room was left', async () => {
        const w = await world([row(FORUM)], { named: Array.from({ length: 30 }, (_, i) => topic(`-100.${i + 20}@${GW}`)), listed: Array.from({ length: 30 }, (_, i) => `-100.${i + 20}@${GW}`) });
        w.ev('muc', 'Joined', { jid: FORUM, nick: 'Ann' });
        await w.run(1);
        const n = w.joins().length;
        expect(n).toBeGreaterThan(0);
        w.ev('mux', 'Left', { room: FORUM, reason: 'left' });
        await w.run();
        expect(w.joins()).toHaveLength(n);
        w.done();
    });
});

describe("a gateway's room that was left", () => {
    const closed = (w: Awaited<ReturnType<typeof world>>) => w.transport.calls('chatlist', 'close').map(([a]) => String(a.jid));

    it('goes from the list with its channels, and brings them back when it is joined again', async () => {
        const w = await world([row(FORUM), row(CATS, { source: 'free' }), row(TEAM, { mux_room: TEAM })], { named: [topic(CATS)] });
        await w.lobby();
        w.ev('mucsub', 'Subscribed', { jid: CATS, nick: 'Ann' });
        expect(roomFollow(w.store).followed(ACC, CATS)).toBe(true);
        w.ev('mux', 'Left', { room: FORUM, reason: 'left' });
        await w.run();
        expect(roomFollow(w.store).followed(ACC, CATS)).toBe(false);
        expect(closed(w).sort()).toEqual([`${FORUM}?join`, `${CATS}?join`].sort());
        w.ev('mux', 'Left', { room: TEAM, reason: 'left' });
        expect(closed(w)).toHaveLength(2);
        for (const jid of [FORUM, CATS]) w.ev('chatlist', 'Item', { item: row(jid, { source: 'free', closed: true, room_state: 'idle' }) as unknown as JsonValue });
        const n = w.joins().length;
        await w.lobby();
        expect(w.transport.calls('chatlist', 'reopen').map(([a]) => a.jid).sort()).toEqual([`${FORUM}?join`, `${CATS}?join`].sort());
        expect(w.joins().slice(n)).toEqual([CATS]);
        w.done();
    });

    it('stays where the service had no such room once, and goes with a word where we were put out', async () => {
        const w = await world([row(FORUM), row(CATS, { source: 'free' })]);
        w.ev('chatlist', 'Item', { item: row(FORUM, { autojoin: false, room_state: 'idle' }) as unknown as JsonValue });
        w.ev('mux', 'Left', { room: FORUM, reason: 'removed' });
        await w.run();
        expect(closed(w)).toEqual([]);
        expect(w.store.ui.state.toast).toBeFalsy();
        w.ev('chatlist', 'Item', { item: row(FORUM, { source: 'free', autojoin: false, room_state: 'idle', name: 'Forum' }) as unknown as JsonValue });
        w.ev('mux', 'Left', { room: FORUM, reason: 'removed' });
        await w.run(400);
        expect(closed(w)).toHaveLength(2);
        expect(JSON.stringify(w.store.ui.state.toast)).toContain('You are no longer a member of this room.');
        w.done();
    });

    it("does not take an answer nobody used for the next stream's", async () => {
        const w = await world([row(FORUM)], { named: [topic(CATS)] });
        void mux(w.store).join(ACC, FORUM);
        await w.run();
        w.ev('conn', 'State', { state: 'disconnected' });
        w.ev('conn', 'State', { state: 'connected' });
        w.w.named.splice(0, 1, topic(DOGS));
        await w.lobby();
        expect(w.joins()).toEqual([DOGS]);
        w.done();
    });

    it('has a channel deleted there go from the list alone', async () => {
        const w = await world([row(FORUM), row(CATS, { source: 'free' }), row(DOGS, { source: 'free' })]);
        w.ev('mux', 'ChannelsChanged', { room: FORUM, changed: [], removed: [CATS] });
        await w.run();
        expect(closed(w)).toEqual([`${CATS}?join`]);
        w.done();
    });
});

describe('unread the room tells', () => {
    it("counts on the room's row and on a channel's never opened, and not twice for one we are in", async () => {
        const w = await world([row(FORUM, { unread: 1 }), row(CATS, { source: 'free', unread: 2 }), row(DOGS, { source: 'free', room_state: 'idle' })], {
            named: [],
            said: [
                { channel: FORUM, unread: 9, mentions: 0 },
                { channel: CATS, unread: 9, mentions: 0 },
                { channel: DOGS, unread: 4, mentions: 1 },
                { channel: FISH, unread: 3, mentions: 2 },
            ],
        });
        w.ev('mux', 'Joined', { room: FORUM, nick: 'Ann', occupant_id: 'me' });
        await w.run();
        expect(w.transport.calls('mux', 'summary')).toHaveLength(1);
        const m = mux(w.store);
        await m.refreshChannels(ACC, FORUM).catch(() => undefined);
        const head = m.flat(w.store.state.chats, (c) => chatAcc(c, ACC)).find((x) => isRow(x) && !!x.mux_place?.head) as PlacedRow;
        expect([head.unread, head.unread_mentions]).toEqual([1 + 2 + 4 + 3, 1 + 2]);
        expect(head.mux_place?.head?.channels).toBe(3);
        // Every channel on mentions only: the sum is grey, the mentions told all the same.
        const only = w.store.state.chats.map((c) => ({ ...c, muted: 1 as const, muted_until: 'never', notify: 'mentions' as const }));
        const quiet = m.flat(only as ChatEntry[], (c) => chatAcc(c, ACC)).find((x) => isRow(x) && !!x.mux_place?.head) as PlacedRow;
        expect([quiet.unread_mentions, quiet.mux_place?.head?.quiet]).toEqual([3, true]);
        const items = m.roomItems(w.store.state.chats, ACC, FORUM);
        expect(items.filter(isGhost).map((g) => [g.jid, g.unread])).toEqual([[FISH, 3]]);
        expect(items.filter(isRow).map((r) => r.unread)).toEqual([1, 2, 4]);
        // Left: it counts no more.
        w.ev('chatlist', 'Item', { item: row(DOGS, { autojoin: false, room_state: 'idle' }) as unknown as JsonValue });
        await w.run();
        expect(m.roomItems(w.store.state.chats, ACC, FORUM).filter(isRow).map((r) => r.unread)).toEqual([1, 2, 0]);
        // Its page asks again, and draws the number on the channel never opened.
        m.openPage(ACC, FORUM);
        await w.run();
        expect(w.transport.calls('mux', 'summary')).toHaveLength(2);
        const el = Object.assign(document.createElement('aim-mux-space'), { store: w.store, acc: ACC, jid: FORUM }) as HTMLElement & { updateComplete: Promise<boolean> };
        document.body.append(el);
        await el.updateComplete;
        const fish = el.shadowRoot!.querySelector(`[data-jid="${FISH}"]`);
        expect(fish?.querySelector('.end')?.textContent).toContain('3');
        w.done();
    });
});

describe('a channel joined by itself for the first time', () => {
    const lines = (n: number, mentions: number[] = []) => Array.from({ length: n }, (_, i) => ({ id: `m${i}`, timestamp: 1000 + i, server_id: `s${i}`, mentions_me: mentions.includes(i) }));
    const rowsOf = (w: Awaited<ReturnType<typeof world>>) =>
        mux(w.store)
            .roomItems(w.store.state.chats, ACC, FORUM)
            .filter(isRow)
            .map((r) => [r.jid.split('?')[0], r.unread, r.unread_mentions]);

    it('starts read before the join, shows what the room says is unread, and counts what comes after', async () => {
        const w = await world([row(FORUM)], { named: [topic(CATS), topic(DOGS)], archive: { [CATS]: lines(60, [3, 58]), [DOGS]: lines(4) }, said: [{ channel: CATS, unread: 7, mentions: 1 }, { channel: DOGS, unread: 0, mentions: 0 }] });
        w.ev('mux', 'Joined', { room: FORUM, nick: 'Ann', occupant_id: 'me' });
        await w.lobby();
        const order = w.transport.sent.filter((f) => (f[2] as { chat?: string; jid?: string })?.chat === `${CATS}?join` || (f[2] as { jid?: string })?.jid === CATS).map((f) => `${f[0]}.${f[1]}`);
        expect(order.filter((x) => x !== 'message.own_read')).toEqual(['message.history', 'message.mark_own_read', 'muc.join']);
        expect(w.transport.calls('message', 'mark_own_read').map(([a]) => [a.chat, a.id])).toEqual([[`${CATS}?join`, 'm59'], [`${DOGS}?join`, 'm3']]);
        // Here alone: nobody is told of it.
        expect(w.transport.calls('message', 'mark_displayed')).toEqual([]);
        await mux(w.store).refreshChannels(ACC, FORUM);
        expect(rowsOf(w)).toEqual([[FORUM, 0, 0], [CATS, 7, 1], [DOGS, 0, 0]]);
        const cats = () => w.store.state.chats.find((c) => c.jid === `${CATS}?join`)!;
        w.ev('chatlist', 'Item', { item: { ...cats(), unread: 1, unread_mentions: 1 } as unknown as JsonValue });
        await w.run();
        expect(rowsOf(w)[1]).toEqual([CATS, 8, 2]);
        // Read here: the row counts alone, and the read goes out though the read point stands past it.
        mux(w.store).viewed(ACC, `${CATS}?join`, 'm59');
        w.ev('chatlist', 'Item', { item: { ...cats(), unread: 0, unread_mentions: 0 } as unknown as JsonValue });
        await w.run();
        expect(rowsOf(w)[1]).toEqual([CATS, 0, 0]);
        expect(w.transport.calls('message', 'mark_displayed').map(([a]) => a)).toEqual([{ acc: ACC, chat: `${CATS}?join`, id: 'm59' }]);
        mux(w.store).viewed(ACC, `${CATS}?join`, 'm59');
        expect(w.transport.calls('message', 'mark_displayed')).toHaveLength(1);
        w.done();
    });

    it("asks once more after the joins, for a line that came between the room's count and the join", async () => {
        const said = [{ channel: CATS, unread: 2, mentions: 0 }];
        const w = await world([row(FORUM)], { named: [topic(CATS)], archive: { [CATS]: lines(9) }, said });
        w.ev('mux', 'Joined', { room: FORUM, nick: 'Ann', occupant_id: 'me' });
        w.ev('muc', 'Joined', { jid: FORUM, nick: 'Ann' });
        // Written after the first count, before we are in: in the first page, which starts read.
        await w.run(1);
        said[0] = { channel: CATS, unread: 3, mentions: 1 };
        await w.run();
        expect(w.transport.calls('mux', 'summary')).toHaveLength(2);
        await mux(w.store).refreshChannels(ACC, FORUM);
        expect(rowsOf(w)).toEqual([[FORUM, 0, 0], [CATS, 3, 1]]);
        // Nothing starts read at the next stream: one question.
        w.ev('conn', 'State', { state: 'disconnected' });
        w.ev('conn', 'State', { state: 'connected' });
        w.ev('mux', 'Joined', { room: FORUM, nick: 'Ann', occupant_id: 'me' });
        await w.lobby();
        expect(w.transport.calls('mux', 'summary')).toHaveLength(3);
        w.done();
    });

    it('takes no answer for unknown, not for none, and asks again', async () => {
        const w = await world([row(FORUM)], { named: [], said: [{ channel: FISH, unread: 3, mentions: 0 }] });
        const m = mux(w.store);
        await m.refreshChannels(ACC, FORUM);
        await m.refreshUnread(ACC, FORUM);
        const fish = () => m.roomItems(w.store.state.chats, ACC, FORUM).filter(isGhost).find((g) => g.jid === FISH)?.unread ?? 0;
        expect(fish()).toBe(3);
        const was = w.transport.auto.get('mux.summary')!;
        w.transport.auto.delete('mux.summary');
        void m.refreshUnread(ACC, FORUM);
        await flush();
        w.transport.deliver(['error', w.transport.calls('mux', 'summary')[1]![1]!, 'no', { condition: 'resource-constraint', type: 'wait' }] as never);
        await flush();
        expect(fish()).toBe(3);
        w.transport.auto.set('mux.summary', () => [{ channel: FISH, last: 'x', unread: 5, mentions: 0 }]);
        await w.run(SAID_AGAIN_MS[0]! + 100);
        expect(fish()).toBe(5);
        // A refusal is an answer.
        w.transport.auto.delete('mux.summary');
        void m.refreshUnread(ACC, FORUM);
        await flush();
        const n = w.transport.calls('mux', 'summary').length;
        w.transport.deliver(['error', w.transport.calls('mux', 'summary').at(-1)![1]!, 'no', { condition: 'forbidden', type: 'auth' }] as never);
        w.transport.auto.set('mux.summary', was);
        await w.run(60_000);
        expect(w.transport.calls('mux', 'summary')).toHaveLength(n);
        w.done();
    });

    it('counts nothing of the first page while it lands', async () => {
        const w = await world([row(FORUM)], { named: [topic(CATS)], archive: { [CATS]: lines(50) } });
        w.transport.auto.delete('message.mark_own_read');
        await w.lobby();
        expect(w.store.state.chats.find((c) => c.jid === `${CATS}?join`)?.unread).toBe(50);
        await mux(w.store).refreshChannels(ACC, FORUM);
        expect(rowsOf(w)).toEqual([[FORUM, 0, 0], [CATS, 0, 0]]);
        w.done();
    });

    it('is not joined when its first page did not come, and is when the room refuses it', async () => {
        const w = await world([row(FORUM)], { named: [topic(CATS), topic(DOGS)] });
        w.transport.auto.delete('message.history');
        await w.lobby();
        const [cats, dogs] = w.transport.calls('message', 'history');
        w.transport.deliver(['error', cats![1]!, 'no answer'] as never);
        w.transport.deliver(['error', dogs![1]!, 'no archive', { condition: 'service-unavailable', type: 'cancel' }] as never);
        await w.run();
        expect(w.joins()).toEqual([DOGS]);
        w.done();
    });

    it('is joined as it is where this device has something of it', async () => {
        const w = await world([row(FORUM), row(CATS, { source: 'free', room_state: 'idle', unread: 2, last_message: { id: 'x', timestamp: 5 } as never })], { named: [topic(CATS)], archive: { [CATS]: lines(9) } });
        await w.lobby();
        expect(w.joins()).toEqual([CATS]);
        expect(w.transport.calls('message', 'history')).toEqual([]);
        expect(w.transport.calls('message', 'mark_own_read')).toEqual([]);
        w.done();
    });
});

describe('what is kept of it in the browser', () => {
    it('goes with the account', () => {
        localSetJson(BEGUN_KEY, { [`${ACC} ${CATS}`]: 5, [`bob@x ${CATS}`]: 6 });
        forgetLocal(ACC);
        expect(localJson(BEGUN_KEY)).toEqual({ [`bob@x ${CATS}`]: 6 });
        forgetLocal();
        expect(localJson(BEGUN_KEY)).toBeNull();
    });
});

describe('what a service may name', () => {
    it('is joined only where the room lists it, on its own domain, as a text channel', async () => {
        const elsewhere = 'x@conference.elsewhere';
        const hidden = `-100.99@${GW}`;
        const w = await world([row(FORUM)], { named: [topic(elsewhere), topic(hidden), topic(`bea@${GW}`), topic(CATS)], listed: [elsewhere] });
        await w.lobby();
        expect(w.joins()).toEqual([CATS]);
        w.done();
        const none = await world([row(FORUM)], { named: [topic(CATS)] });
        none.transport.auto.set('mux.channels', () => []);
        await none.lobby();
        expect(none.joins()).toEqual([]);
        none.done();
    });

    it('is joined thirty a room and a hundred in all, the first named of every room before the rest', async () => {
        const rooms = Array.from({ length: 5 }, (_, i) => `-20${i}@${GW}`);
        const topics = (r: string) => Array.from({ length: 40 }, (_, i) => r.replace('@', `.${i + 2}@`));
        const w = await world(rooms.map((r) => row(r, { mux_room: r })), {});
        w.transport.auto.set('mux.room', (a) => ({ jid: String(a.jid), is_room: true, member: true, channels: 41 }));
        w.transport.auto.set('mux.channels', (a) => [String(a.room), ...topics(String(a.room))].map((jid, position) => ({ jid, name: jid, kind: 'text', position })));
        w.transport.auto.set('mux.join', (a) => ({ room: a.room!, nick: 'Ann', subscriptions: topics(String(a.room)).map((c) => topic(c)) }) as unknown as JsonValue);
        for (const r of rooms) w.ev('muc', 'Joined', { jid: r, nick: 'Ann' });
        await w.run(200 * JOIN_GAP_MS);
        const joins = w.joins();
        expect(joins).toHaveLength(100);
        const of = (r: string) => joins.filter((j) => j.startsWith(r.split('@')[0]!));
        for (const r of rooms) {
            expect(of(r).length).toBeLessThanOrEqual(30);
            expect(of(r)).toContain(topics(r)[0]);
            expect(of(r)).not.toContain(topics(r)[30]);
        }
        // Past the bounds: joined as it is opened.
        const last = topics(rooms[0]!)[39]!;
        w.ev('chatlist', 'Item', { item: row(last, { mux_room: rooms[0]!, source: 'free', room_state: 'idle' }) as unknown as JsonValue });
        void w.store.openChat(`${last}?join`, ACC);
        await w.run();
        expect(w.joins().at(-1)).toBe(last);
        w.done();
    });
});

describe('a link that dropped and was resumed', () => {
    const free = (jid: string) => row(jid, { source: 'free', room_state: 'idle', autojoin: false });
    const blink = (w: Awaited<ReturnType<typeof world>>) => {
        w.ev('conn', 'State', { state: 'disconnected' });
        w.ev('conn', 'State', { state: 'connected', resumed: true });
    };

    it('has the topic opened joined, and joins none of those that stand again', async () => {
        const w = await world([row(FORUM), free(FISH)], { named: [topic(CATS), topic(DOGS)] });
        await w.lobby();
        expect(w.joins()).toEqual([CATS, DOGS]);
        blink(w);
        await w.run();
        void w.store.openChat(`${FISH}?join`, ACC);
        await w.run();
        expect(w.joins()).toEqual([CATS, DOGS, FISH]);
        expect(w.transport.calls('mux', 'join')).toHaveLength(1);
        w.done();
    });

    it('goes on with first joins it cut off, and passes no page of the stream before', async () => {
        const w = await world([row(FORUM)], { named: [topic(CATS), topic(DOGS)], archive: { [CATS]: [{ id: 'm', timestamp: 9 }] } });
        const page = w.transport.auto.get('message.history')!;
        w.transport.auto.delete('message.history');
        await w.lobby();
        const [first] = w.transport.calls('message', 'history');
        w.ev('conn', 'State', { state: 'disconnected' });
        // The page comes with the link gone: neither read nor joined by it.
        w.transport.deliver(['result', first![1]!, page(first![0])]);
        await w.run(100);
        expect(w.transport.calls('message', 'mark_own_read')).toEqual([]);
        expect(w.joins()).toEqual([]);
        w.transport.auto.set('message.history', page);
        w.ev('conn', 'State', { state: 'connected', resumed: true });
        await w.run(NO_CATCHUP_MS + 10_000);
        expect([...w.joins()].sort()).toEqual([CATS, DOGS].sort());
        w.done();
    });

    it('is told from a new stream: every topic once, none taken for joined', async () => {
        const w = await world([row(FORUM)], { named: [topic(CATS), topic(DOGS)] });
        await w.lobby();
        w.ev('conn', 'State', { state: 'disconnected' });
        w.ev('conn', 'State', { state: 'connected' });
        await w.run();
        // Not in the lobby yet: nothing.
        expect(w.joins()).toHaveLength(2);
        await w.lobby();
        await w.run();
        expect(w.joins()).toEqual([CATS, DOGS, CATS, DOGS]);
        expect(w.transport.calls('mux', 'join')).toHaveLength(2);
        w.done();
    });

    it('waits for the archive of each stream, whatever the last one read', async () => {
        const w = await world([row(FORUM)], { late: true, named: [topic(CATS)] });
        w.ev('message', 'CatchupStarted', { jid: '' });
        w.ev('message', 'CatchupDone', { jid: '', count: 0 });
        w.ev('conn', 'State', { state: 'disconnected' });
        // The reading that was cut off says it is over after the drop.
        w.ev('message', 'CatchupDone', { jid: '', count: 0, reason: 'stopped' });
        w.ev('conn', 'State', { state: 'connected' });
        w.ev('message', 'CatchupStarted', { jid: '' });
        await w.lobby();
        expect(w.joins()).toEqual([]);
        w.ev('message', 'CatchupDone', { jid: '', count: 0 });
        await w.run();
        expect(w.joins()).toEqual([CATS]);
        w.done();
    });
});

describe('a forum that named its lobby alone', () => {
    it('is asked again by its opening though the archive is still being read', async () => {
        const w = await world([row(FORUM)], { late: true, named: [] });
        w.ev('message', 'CatchupStarted', { jid: '' });
        await w.lobby();
        w.w.named.push(topic(CATS));
        mux(w.store).openPage(ACC, FORUM);
        await w.run();
        expect(w.transport.calls('mux', 'join')).toHaveLength(2);
        w.done();
    });
});

describe("our server's list of services failing", () => {
    it('holds back no ordinary MUX room, whose service says it is no gateway', async () => {
        const w = await world([row(TEAM, { mux_room: TEAM })], { unlisted: true, named: [topic(DEV)] });
        await w.lobby(TEAM);
        expect(w.joins()).toEqual([DEV]);
        w.done();
    });
});

describe('a topic on the screen', () => {
    const free = (jid: string) => row(jid, { source: 'free', room_state: 'idle', autojoin: false });

    it('is joined again with a new stream though the room does not name it', async () => {
        const w = await world([row(FORUM), free(FISH)], { named: [topic(CATS)] });
        await w.lobby();
        void w.store.openChat(`${FISH}?join`, ACC);
        await w.run();
        expect(w.joins()).toEqual([CATS, FISH]);
        w.ev('conn', 'State', { state: 'disconnected' });
        for (const jid of [FISH, CATS]) w.ev('chatlist', 'Item', { item: free(jid) as unknown as JsonValue });
        w.ev('conn', 'State', { state: 'connected' });
        await w.lobby();
        expect(w.joins().slice(2).sort()).toEqual([CATS, FISH].sort());
        w.done();
    });

    it('is joined at a start once we are in the lobby', async () => {
        const w = await world([row(FORUM), free(FISH)], { named: [] });
        void w.store.openChat(`${FISH}?join`, ACC);
        await w.run();
        expect(w.joins()).toEqual([]);
        await w.lobby();
        expect(w.joins()).toEqual([FISH]);
        w.done();
    });

    it('is tried again by its opening when it refused us', async () => {
        const w = await world([row(FORUM), free(CATS)], { named: [topic(CATS)] });
        w.transport.auto.delete('muc.join');
        await w.lobby();
        w.transport.deliver(['error', w.transport.calls('muc', 'join')[0]![1]!, 'no', { condition: 'internal-server-error', type: 'cancel' }] as never);
        await w.run();
        expect(w.joins()).toEqual([CATS]);
        void w.store.openChat(`${CATS}?join`, ACC);
        await w.run();
        expect(w.joins()).toEqual([CATS, CATS]);
        w.done();
    });

    it('is given up after three pauses by one that says to wait, and other rooms go on meanwhile', async () => {
        const w = await world([row(FORUM), row(TEAM, { mux_room: TEAM })], { named: [topic(CATS), topic(DOGS), topic(FISH), topic(DEV)] });
        const wait = (n: number) => w.transport.deliver(['error', w.transport.calls('muc', 'join')[n]![1]!, 'no', { condition: 'resource-constraint', type: 'wait' }] as never);
        w.transport.auto.delete('muc.join');
        w.ev('muc', 'Joined', { jid: FORUM, nick: 'Ann' });
        await w.run();
        for (const n of [0, 1, 2]) wait(n);
        await flush();
        w.ev('muc', 'Joined', { jid: TEAM, nick: 'Ann' });
        await w.run(500);
        expect(w.joins()).toContain(DEV);
        for (const pause of [...WAIT_MS, 60_000]) {
            await w.run(pause);
            w.transport.calls('muc', 'join').forEach(([a], n) => a.jid !== DEV && wait(n));
            await flush();
        }
        expect(w.joins().filter((j) => j === CATS)).toHaveLength(1 + WAIT_MS.length);
        w.done();
    });
});

describe('unread of an ordinary MUX room', () => {
    it('is the rows\' own: the service is not asked, and a channel never joined shows none', async () => {
        const w = await world([row(TEAM, { mux_room: TEAM })], { said: [{ channel: DEV, unread: 5, mentions: 1 }] });
        w.ev('mux', 'Joined', { room: TEAM, nick: 'Ann', occupant_id: 'me' });
        await w.run();
        mux(w.store).openPage(ACC, TEAM);
        await w.run();
        expect(w.transport.calls('mux', 'summary')).toEqual([]);
        expect(mux(w.store).roomItems(w.store.state.chats, ACC, TEAM).filter(isGhost).map((g) => [g.jid, g.unread ?? 0])).toEqual([[DEV, 0]]);
        w.done();
    });
});

describe("the forum's grey number", () => {
    it('goes when it was read on another device, asked again as the window is looked at, once a minute', async () => {
        const w = await world([row(FORUM)], { named: [], said: [{ channel: FISH, unread: 3, mentions: 0 }] });
        const m = mux(w.store);
        await m.refreshChannels(ACC, FORUM);
        await m.refreshUnread(ACC, FORUM);
        const fish = () => m.roomItems(w.store.state.chats, ACC, FORUM).filter(isGhost).find((g) => g.jid === FISH)?.unread ?? 0;
        expect(fish()).toBe(3);
        w.transport.auto.set('mux.summary', () => [{ channel: FISH, last: 'x', unread: 0, mentions: 0 }]);
        window.dispatchEvent(new Event('focus'));
        await flush();
        expect(fish()).toBe(3);
        await vi.advanceTimersByTimeAsync(SAID_MS);
        window.dispatchEvent(new Event('focus'));
        await flush();
        await flush();
        expect(fish()).toBe(0);
        w.done();
    });
});

describe('the channels copies come of', () => {
    it("are asked again as we get into a gateway's room and as its page opens, while none of its channels is among them", async () => {
        const w = await world([row(FORUM)]);
        let subs = [FORUM];
        const asked = () => w.transport.calls('mucsub', 'subscriptions').length;
        w.transport.auto.set('mucsub.subscriptions', () => subs.map((jid) => ({ jid, nick: 'Ann', events: [] })) as unknown as JsonValue);
        void roomFollow(w.store).reconcile(ACC);
        await w.run();
        const n = asked();
        await w.lobby();
        expect(asked()).toBe(n + 1);
        subs = [FORUM, FISH];
        mux(w.store).openPage(ACC, FORUM);
        await w.run();
        expect(asked()).toBe(n + 2);
        expect(roomFollow(w.store).followed(ACC, FISH)).toBe(true);
        mux(w.store).openPage('', null);
        mux(w.store).openPage(ACC, FORUM);
        await w.run();
        expect(asked()).toBe(n + 2);
        w.done();
    });
});

describe("the People button of a gateway's room", () => {
    it('is how many members the room says it has, as members', async () => {
        const w = await world([row(FORUM), row(CATS, { source: 'free' })]);
        w.transport.auto.set('mux.participants', () => ({ participants: [{ occupant_id: 'me', nick: 'Ann', online: true }], count: 1 }) as unknown as JsonValue);
        for (const jid of [FORUM, CATS]) {
            const el = document.createElement('aim-chat-view') as AimChatView;
            Object.assign(el, { store: w.store, acc: ACC, chat: w.store.state.chats.find((c) => c.jid === `${jid}?join`) });
            document.body.append(el);
            await w.run();
            await el.updateComplete;
            await w.run();
            await el.updateComplete;
            const b = el.renderRoot.querySelector('.lobby-members');
            expect(b?.querySelector('.people-count')?.textContent).toBe('4321');
            expect(b?.getAttribute('title')).toBe('4321 members');
            el.remove();
        }
        w.done();
    });
});

describe("the Members of a gateway's room", () => {
    it('say who is online, what we hear of a contact, and nothing of the rest', async () => {
        const w = await world([row(FORUM), row(TEAM, { mux_room: TEAM })]);
        const who = [
            { occupant_id: 'o1', nick: 'Bea', affiliation: 'member', jid: `bea@${GW}`, online: true },
            { occupant_id: 'o2', nick: 'Cid', affiliation: 'member', jid: `cid@${GW}`, online: false },
            { occupant_id: 'o3', nick: 'Dan', affiliation: 'member', jid: `dan@${GW}`, online: false },
        ];
        w.transport.auto.set('mux.participants', () => ({ participants: who, count: 3 }) as unknown as JsonValue);
        w.ev('chatlist', 'Item', { item: { ...row(`cid@${GW}`), jid: `cid@${GW}`, groupchat: false, mux_room: '', source: 'roster', presence: 'dnd' } as unknown as JsonValue });
        await w.run();
        const lines = async (room: string) => {
            const el = Object.assign(document.createElement('aim-mux-lobby'), { store: w.store, acc: ACC, jid: `${room}?join`, inline: true }) as HTMLElement & { updateComplete: Promise<boolean> };
            document.body.append(el);
            await w.run();
            await el.updateComplete;
            return [...el.shadowRoot!.querySelectorAll('[data-occupant]')].map((r) => [r.getAttribute('data-nick'), r.querySelector('.state')?.textContent?.trim() ?? '', r.classList.contains('offline')]);
        };
        expect(await lines(FORUM)).toEqual([['Bea', 'Online', false], ['Cid', 'Busy', false], ['Dan', '', false]]);
        expect(await lines(TEAM)).toEqual([['Bea', 'Online', false], ['Cid', 'Offline', true], ['Dan', 'Offline', true]]);
        w.done();
    });
});

describe("the room's own search for a member", () => {
    const people = (names: string[]) => ({ participants: names.map((nick) => ({ occupant_id: `o-${nick}`, nick, affiliation: 'member', jid: nick === 'Ann' ? ACC : `${nick}@${GW}` })), count: names.length }) as unknown as JsonValue;

    it('is asked of the forum from two letters on, once the typing rests, and drops a late answer', async () => {
        const w = await world([row(FORUM), row(CATS, { source: 'free' })]);
        const src = mentionSource(w.store, ACC, { jid: `${CATS}?join`, groupchat: true })!;
        const calls = () => w.transport.calls('mux', 'participants');
        let told = 0;
        src.subscribe(() => told++);
        src.search!('z');
        await w.run(1000);
        expect(calls()).toEqual([]);
        src.search!('zo');
        await w.run(200);
        src.search!('zoe');
        await w.run(250);
        expect(calls()).toEqual([]);
        await w.run(100);
        expect(calls().map(([a]) => a)).toEqual([{ acc: ACC, room: FORUM, query: 'zoe', max: 20 }]);
        const first = calls()[0]![1]!;
        src.search!('zor');
        await w.run(400);
        w.transport.deliver(['result', first, people(['zoe'])]);
        await flush();
        expect(filterCandidates(src.people(), 'zo')).toEqual([]);
        w.transport.answer('mux', 'participants', people(['zora', 'Ann']));
        await flush();
        expect(told).toBeGreaterThan(0);
        expect(filterCandidates(src.people(), 'zor')).toMatchObject([{ nick: 'zora', occupant_id: 'o-zora', jid: `zora@${GW}`, absent: true, unsaid: true }]);
        // Found by a word none of the names shown has.
        expect(filterCandidates([{ nick: 'Kim', absent: true, hit: 'zor' }], 'zor')).toHaveLength(1);
        w.done();
    });

    it('reaches the @ list of the composer, by the word typed, with no word of who is offline', async () => {
        const w = await world([row(FORUM), row(CATS, { source: 'free' })]);
        const el = Object.assign(document.createElement('aim-composer'), { mentionSource: mentionSource(w.store, ACC, { jid: `${CATS}?join`, groupchat: true }) }) as AimComposer;
        document.body.append(el);
        await el.updateComplete;
        const area = el.shadowRoot!.querySelector('textarea')!;
        area.value = 'hi @zo';
        area.setSelectionRange(6, 6);
        area.dispatchEvent(new InputEvent('input', { bubbles: true }));
        await w.run(400);
        w.transport.answer('mux', 'participants', people(['zoe']));
        await flush();
        await el.updateComplete;
        const li = el.shadowRoot!.querySelector('#mention-picker li');
        expect(li?.querySelector('.nick')?.textContent).toBe('zoe');
        expect(li?.querySelector('.hint')?.textContent).toBe('');
        expect(li?.classList.contains('away')).toBe(false);
        w.done();
    });

    it('never tells the service whom an encrypted message is to name: the members read are looked through here', async () => {
        for (const enc of ['omemo', undefined]) {
            const w = await world([row(TEAM, { mux_room: TEAM }), row(DEV, { mux_room: TEAM, mux_encryption: enc } as never)]);
            w.transport.auto.set('mux.participants', () => people(['Zoe', 'Bob']));
            const src = mentionSource(w.store, ACC, { jid: `${DEV}?join`, groupchat: true })!;
            src.search!('zo');
            await w.run(400);
            const asked = w.transport.calls('mux', 'participants').map(([a]) => a);
            expect(asked.length).toBeGreaterThan(0);
            for (const a of asked) expect(a).not.toHaveProperty('query');
            expect(filterCandidates(src.people(), 'zo').map((c) => c.nick)).toEqual(['Zoe']);
            w.done();
        }
    });

    it('keeps what is there when the room asks to wait', async () => {
        const w = await world([row(FORUM)]);
        const src = mentionSource(w.store, ACC, { jid: `${FORUM}?join`, groupchat: true })!;
        src.search!('zo');
        await w.run(400);
        w.transport.answer('mux', 'participants', people(['zoe', 'zora']));
        await flush();
        src.search!('zor');
        await w.run(400);
        const [, token] = w.transport.calls('mux', 'participants').at(-1)!;
        w.transport.deliver(['error', token!, 'resource-constraint: wait']);
        await flush();
        expect(filterCandidates(src.people(), 'zor').map((c) => c.nick)).toEqual(['zora']);
        src.search!('');
        expect(filterCandidates(src.people(), 'zor')).toEqual([]);
        w.done();
    });
});
