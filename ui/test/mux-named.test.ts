// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { chatAcc } from '../src/protocol/model.js';
import { isGhost, isRow, type PlacedRow } from '../src/protocol/mux.js';
import { gatewayOf } from '../src/state/gateway-chat.js';
import { authorOf, authors } from '../src/state/authors.js';
import { filterCandidates, mentionSource } from '../src/state/mentions.js';
import { mux } from '../src/state/mux.js';
import { JOIN_GAP_MS, WAIT_MS, watchNamedChannels } from '../src/state/mux-named.js';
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

async function world(rows: ChatEntry[], over: { named?: Sub[]; member?: boolean; refuse?: string; said?: Array<{ channel: string; unread: number; mentions: number }> } = {}) {
    const { transport, backend } = await fakeBackend();
    const lists: Record<string, string[]> = { [FORUM]: [FORUM, CATS, DOGS, FISH], [TEAM]: [TEAM, DEV] };
    const w = { named: over.named ?? [topic(CATS), topic(DOGS)], members: null as null | (() => JsonValue) };
    const ev = (m: string, n: string, a: Record<string, JsonValue>) => transport.event(m, n, { acc: ACC, ...a });
    const auto = transport.auto;
    auto.set('mux.services', () => [{ jid: GW, name: 'Gateway' }, { jid: PLAIN, name: 'Rooms' }]);
    auto.set('mux.room', (a) => ({ jid: String(a.jid), is_room: String(a.jid) === FORUM || String(a.jid) === TEAM, member: over.member ?? true, members: 4321, online: 1, features: [] }));
    auto.set('mux.channels', (a) => (lists[String(a.room)] ?? []).map((jid, position) => ({ jid, name: jid, kind: 'text', position })));
    auto.set('mux.join', (a) => ({ room: String(a.room), nick: 'Ann', occupant_id: 'me', subscriptions: [{ channel: String(a.room), level: 'all', origin: 'explicit' }, ...w.named] }) as unknown as JsonValue);
    auto.set('mux.summary', () => (over.said ?? []) as unknown as JsonValue);
    auto.set('search.services', () => [{ jid: GW, name: 'Gateway', identities: [{ category: 'gateway', type: 'x', name: 'Gateway' }], features: [] }] as unknown as JsonValue);
    auto.set('disco.info', (a) => ({ identities: a.jid === GW ? [{ category: 'gateway', type: 'x', name: 'Gateway' }] : [], features: [], forms: [] }) as unknown as JsonValue);
    // A join answered as libtacky tells it: the row is in, then the answer.
    auto.set('muc.join', (a) => {
        const jid = String(a.jid);
        if (jid !== over.refuse) {
            ev('muc', 'Joined', { jid, nick: 'Ann' });
            ev('chatlist', 'Item', { item: row(jid, { source: 'free', autojoin: false }) as unknown as JsonValue });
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
    return { ...w, w, transport, store, ev, run, lobby, joins, done: () => backend.stop() };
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
        const w = await world([row(FORUM)], { named: Array.from({ length: 30 }, (_, i) => topic(`-100.${i + 20}@${GW}`)) });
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
        const w = await world([row(FORUM)], { named: Array.from({ length: 30 }, (_, i) => topic(`-100.${i + 20}@${GW}`)) });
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
