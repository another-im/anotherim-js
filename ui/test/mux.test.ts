// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import {
    HAT_ADMIN,
    HAT_EVERYONE,
    HAT_MODERATOR,
    channelName,
    groupRooms,
    isHead,
    presetChange,
    presetOf,
    tokenOfLink,
    type MuxHead,
} from '../src/protocol/mux.js';
import { mux, isKnock } from '../src/state/mux.js';
import { Store } from '../src/state/store.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MUX_ROOM, MUX_TOKEN } from '../src/protocol/mock/mux.js';
import '../src/views/features.js';
import '../src/views/chat-list.js';
import type { AimChatList } from '../src/views/chat-list.js';
import type { AimMuxAccess, AimMuxInvite, AimMuxRoom } from '../src/views/mux.js';
import type { AimRoomSheet } from '../src/views/room-sheet.js';
import '../src/views/room-sheet.js';
import { composerGate } from '../src/views/composer-gates.js';
import { fakeBackend, flush } from './fake-transport.js';
import { waitUntil } from './timing.js';

/*
 * MUX rooms in the app (the MUX design §2-§5): a room's channels grouped
 * under it in the chat list, its page, a new room, invite links and the
 * card one opens, a knock, a channel's presets, and a channel without
 * `send` read only -- against the mock's MUX service (mock/mux.ts).
 */

const ACC = 'ann@another.im';

function row(over: Partial<ChatEntry> & Pick<ChatEntry, 'jid'>): ChatEntry {
    return { groupchat: true, autojoin: true, last_activity: 1, unread: 0, unread_mentions: 0, approved: true, groups: [], ...over };
}

afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
});

describe('a room and its channels in the list (groupRooms)', () => {
    const opts = (collapsed = false, order: string[] | null = null) => ({
        acc: () => ACC,
        collapsed: () => collapsed,
        name: () => 'Project',
        order: () => order,
    });

    it("puts one head where the room's first row was, then its channels, the lobby first, in the room's order", () => {
        const rows = [
            row({ jid: 'p.dev@m', mux_room: 'p@m', unread: 2, unread_mentions: 1 }),
            row({ jid: 'alice@x', groupchat: false }),
            row({ jid: 'p@m', mux_room: 'p@m', unread: 1 }),
            row({ jid: 'p.ann@m', mux_room: 'p@m' }),
            row({ jid: 'tcl@conference.x' }),
        ];
        const out = groupRooms(rows, opts(false, ['p@m', 'p.ann@m', 'p.dev@m']));
        expect(out.map((x) => (isHead(x) ? `head ${x.room}` : x.jid))).toEqual(['head p@m', 'p@m', 'p.ann@m', 'p.dev@m', 'alice@x', 'tcl@conference.x']);
        const head = out[0] as MuxHead;
        expect(head).toMatchObject({ name: 'Project', unread: 3, mentions: 1, channels: 3, collapsed: false });
    });

    it("sums a muted channel's unread apart, so a folded room is loud only for loud channels (RV-PR138 M4)", () => {
        const rows = [
            row({ jid: 'p.dev@m', mux_room: 'p@m', unread: 4, unread_mentions: 1, muted: 1, muted_until: 'never' }),
            row({ jid: 'p@m', mux_room: 'p@m', unread: 0 }),
        ];
        const head = groupRooms(rows, { ...opts(true), muted: (c) => !!c.muted })[0] as MuxHead;
        expect(head).toMatchObject({ unread: 0, mentions: 0, mutedUnread: 4 });
    });

    it('keeps a pinned channel in the pinned run, out of its room (RV-PR138 L1)', () => {
        const rows = [row({ jid: 'p.dev@m', mux_room: 'p@m', pinned: 1 }), row({ jid: 'a@x', groupchat: false }), row({ jid: 'p@m', mux_room: 'p@m' })];
        expect(groupRooms(rows, opts()).map((x) => (isHead(x) ? 'head' : x.jid))).toEqual(['p.dev@m', 'a@x', 'head', 'p@m']);
    });

    it('folded, keeps the head alone; with no MUX row, is the list as it was', () => {
        const rows = [row({ jid: 'p.dev@m', mux_room: 'p@m' }), row({ jid: 'p@m', mux_room: 'p@m' })];
        expect(groupRooms(rows, opts(true)).map((x) => (isHead(x) ? 'head' : x.jid))).toEqual(['head']);
        const plain = [row({ jid: 'a@x' }), row({ jid: 'b@x' })];
        expect(groupRooms(plain, opts())).toEqual(plain);
    });

    it("names a channel by the room's list, else its row's name less the room's", () => {
        expect(channelName({ jid: 'p.dev@m', name: 'Project · dev' }, 'Project')).toBe('dev');
        expect(channelName({ jid: 'p.dev@m', name: 'Project · dev' }, 'Project', { jid: 'p.dev@m', name: 'development' })).toBe('development');
        expect(channelName({ jid: 'p.dev@m' }, 'Project')).toBe('dev');
    });
});

describe("a channel's presets over its overwrites", () => {
    it('reads each preset back, a hat-gated one with its hat, anything else as custom', () => {
        expect(presetOf([]).preset).toBe('open');
        expect(presetOf([{ hat: HAT_EVERYONE, deny: ['send'] }, { hat: HAT_MODERATOR, allow: ['send'] }]).preset).toBe('announcements');
        expect(presetOf([{ hat: HAT_EVERYONE, deny: ['view'] }, { hat: HAT_ADMIN, allow: ['send', 'view'] }]).preset).toBe('private');
        expect(presetOf([{ hat: HAT_EVERYONE, deny: ['view'] }, { hat: 'urn:h', allow: ['view', 'send'] }])).toEqual({ preset: 'hats', hat: 'urn:h' });
        expect(presetOf([{ jid: 'mallory@x', deny: ['send'] }]).preset).toBe('custom');
    });

    it('sends the new preset and clears every entry it no longer names', () => {
        const have = [
            { hat: HAT_EVERYONE, deny: ['send'] },
            { hat: HAT_MODERATOR, allow: ['send'] },
            { jid: 'mallory@x', deny: ['send'] },
        ];
        // A member's own entry is not the presets' to clear.
        expect(presetChange(have, 'private')).toEqual([
            { hat: HAT_EVERYONE, allow: [], deny: ['view'] },
            { hat: HAT_ADMIN, allow: ['view', 'send'], deny: [] },
            { hat: HAT_MODERATOR, allow: [], deny: [] },
        ]);
        expect(presetChange(have.slice(0, 2), 'open')).toEqual([
            { hat: HAT_EVERYONE, allow: [], deny: [] },
            { hat: HAT_MODERATOR, allow: [], deny: [] },
        ]);
    });
});

describe('a timed overwrite (a timeout) under a preset (RV-PR138 H1)', () => {
    it('reads as the preset and is never cleared by a save, hat or member alike', () => {
        const until = Date.now() * 1000 + 3_600_000_000;
        const have = [
            { hat: HAT_EVERYONE, deny: ['send'] },
            { hat: HAT_MODERATOR, allow: ['send'] },
            { jid: 'mallory@x', deny: ['send'], until },
            { hat: 'urn:h', deny: ['send'], until },
        ];
        expect(presetOf(have).preset).toBe('announcements');
        for (const p of ['open', 'announcements', 'private'] as const) {
            const sent = presetChange(have, p);
            expect(sent.some((o) => o.jid === 'mallory@x' || o.hat === 'urn:h')).toBe(false);
        }
    });
});

describe('an invite link', () => {
    it('is read from the xmpp: URI and from the landing page that carries it in its fragment', () => {
        expect(tokenOfLink('xmpp:pond@mux.x?join;password=Zk3v')).toEqual({ room: 'pond@mux.x', token: 'Zk3v' });
        expect(tokenOfLink(' https://mux.x/i/#xmpp:pond@mux.x?join;password=Zk3v ')).toEqual({ room: 'pond@mux.x', token: 'Zk3v' });
        expect(tokenOfLink('xmpp:pond@mux.x?join')).toBeNull();
        // RFC 5122: split on ';' first, then decoded, so an escaped ; = & % stays in the token and the room.
        expect(tokenOfLink('xmpp:p%3Bo%3Dn%25d@mux.x?join;password=a%3Bb%3Dc%26d%25e')).toEqual({ room: 'p;o=n%d@mux.x', token: 'a;b=c&d%e' });
        expect(tokenOfLink('xmpp:pond@mux.x?join;nick=x;password=a&b')).toEqual({ room: 'pond@mux.x', token: 'a&b' });
        expect(tokenOfLink('xmpp:pond@mux.x?message;password=Zk3v')).toBeNull();
        expect(tokenOfLink('hello')).toBeNull();
    });
});

describe('the mux state', () => {
    async function setup() {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        void store.begin();
        transport.sent = [];
        return { transport, store };
    }

    it("takes a knock by <JoinRefused>'s conditions, never by the words", async () => {
        expect(isKnock('registration-required', 'approval-required')).toBe(true);
        // A bare registration-required is no request filed (RV-PR138 M3).
        expect(isKnock('registration-required', '')).toBe(false);
        expect(isKnock('not-authorized', 'expired-token')).toBe(false);
        const { transport, store } = await setup();
        const m = mux(store);
        const knock = m.join(ACC, 'tcl9@m');
        transport.event('mux', 'JoinRefused', { acc: ACC, room: 'tcl9@m', condition: 'registration-required', app: 'approval-required', text: 'Filed' });
        transport.fail('mux', 'join', 'Filed');
        expect(await knock).toEqual({ ok: false, knocked: true });
        expect(m.knocked(ACC, 'tcl9@m')).toBe(true);
        // Words that once read as a knock, with a condition that is not one.
        const reg = m.join(ACC, 'reg@m');
        transport.event('mux', 'JoinRefused', { acc: ACC, room: 'reg@m', condition: 'registration-required', app: '', text: 'The request to join was sent' });
        transport.fail('mux', 'join', 'The request to join was sent');
        expect(await reg).toEqual({ ok: false, knocked: false, error: 'The request to join was sent' });
        const refused = m.join(ACC, 'pond@m', { token: 'bad' });
        expect(transport.calls('mux', 'join').at(-1)![0]).toEqual({ acc: ACC, room: 'pond@m', token: 'bad' });
        transport.fail('mux', 'join', 'not-authorized');
        expect(await refused).toEqual({ ok: false, knocked: false, error: 'not-authorized' });
    });

    it("takes membership and ownership from the room's own word when it gives one, the inference only when it does not", async () => {
        const { transport, store } = await setup();
        const m = mux(store);
        store.state.activeAccount = ACC;
        store.state.chats = [row({ jid: 'p@m', mux_room: 'p@m', autojoin: true })];
        expect(m.room(ACC, 'p@m')).toBeNull();
        // A room whose service says we are no member: the bookmark does not make us one.
        transport.answer('mux', 'room', { jid: 'p@m', is_room: true, member: false, affiliation: '' });
        await flush();
        expect(m.room(ACC, 'p@m')!.member).toBe(false);
        // A member, admin: holding administrator through a hat is no ownership.
        void m.refreshRoom(ACC, 'p@m');
        transport.answer('mux', 'room', { jid: 'p@m', is_room: true, member: true, affiliation: 'admin' });
        await flush();
        transport.event('mux', 'PermissionsChanged', { acc: ACC, room: 'p@m', channel: 'p@m', allow: ['administrator', 'send'], version: 'p-1', until: 0 });
        expect(m.room(ACC, 'p@m')).toMatchObject({ member: true, owner: false });
        // A service that says nothing: the bookmark and administrator, as before.
        void m.refreshRoom(ACC, 'p@m');
        transport.answer('mux', 'room', { jid: 'p@m', is_room: true });
        await flush();
        expect(m.room(ACC, 'p@m')).toMatchObject({ member: true, owner: true });
    });

    it("joins the lobby's chat once the room took us, and a token's channel too", async () => {
        const { transport, store } = await setup();
        const done = mux(store).join(ACC, 'Pond@M', { token: 'T' });
        transport.answer('mux', 'join', {
            nick: 'ann',
            permissions: { version: 'p-1', allow: ['view', 'send'] },
            subscriptions: [
                { channel: 'pond@m', level: 'all' },
                { channel: 'pond.photos@m', level: 'all' },
            ],
        });
        expect((await done).ok).toBe(true);
        // The token's channels once the room's list is read (an MLS one is not a XEP-0045 room).
        transport.answer('mux', 'channels', [
            { jid: 'pond@m', kind: 'text' },
            { jid: 'pond.photos@m', kind: 'text' },
        ]);
        await flush();
        const items = transport.calls('bookmarks', 'item').map(([a]) => a.jid);
        expect(items).toEqual(['pond@m', 'pond.photos@m']);
        expect(mux(store).can(ACC, 'pond@m', 'send')).toBe(true);
    });

    it("joins a token's MLS channel by its group, never as a room (0.9.0-beta7: a XEP-0045 join the channel refused)", async () => {
        const { transport, store } = await setup();
        const done = mux(store).join(ACC, 'pond@m', { token: 'T' });
        transport.answer('mux', 'join', {
            nick: 'ann',
            permissions: { version: 'p-1', allow: ['view', 'send'] },
            subscriptions: [
                { channel: 'pond@m', level: 'all' },
                { channel: 'pond.sec@m', level: 'all' },
            ],
        });
        expect((await done).ok).toBe(true);
        transport.answer('mux', 'channels', [
            { jid: 'pond@m', kind: 'text' },
            { jid: 'pond.sec@m', kind: 'text', requires: ['https://ns.another.im/mls/1'] },
        ]);
        await flush();
        expect(transport.calls('bookmarks', 'item').map(([a]) => a.jid)).toEqual(['pond@m']);
        expect(transport.calls('mls', 'channel_join').map(([a]) => a.jid)).toEqual(['pond.sec@m']);
    });

    it('follows <PermissionsChanged>: a channel without send closes its composer', async () => {
        const { transport, store } = await setup();
        mux(store);
        const chat = row({ jid: 'p.news@m', mux_room: 'p@m', room_state: 'joined' });
        transport.event('mux', 'PermissionsChanged', { acc: ACC, room: 'p@m', channel: 'p.news@m', version: 'p-2', allow: ['view', 'read-history'], until: 0 });
        expect(mux(store).can(ACC, 'p.news@m', 'send')).toBe(false);
        expect(composerGate({ store, acc: ACC, chat, messages: [] })).not.toBeNull();
        transport.event('mux', 'PermissionsChanged', { acc: ACC, room: 'p@m', channel: 'p.news@m', version: 'p-3', allow: ['view', 'send'], until: 0 });
        expect(composerGate({ store, acc: ACC, chat, messages: [] })).toBeNull();
        // Any other room: never this gate.
        expect(composerGate({ store, acc: ACC, chat: row({ jid: 'tcl@conference.x', room_state: 'joined' }), messages: [] })).toBeNull();
    });

    it('offers a service in New room only where this account may create, in Join room always', async () => {
        const { transport, store } = await setup();
        const el = await mount<AimRoomSheet>('aim-room-sheet', { store, acc: ACC, mode: 'create' });
        const root = el.shadowRoot!;
        root.querySelector<HTMLButtonElement>('.advanced')!.click();
        await waitUntil(() => transport.calls('mux', 'services').length > 0);
        transport.answer('mux', 'services', [{ jid: 'mux.x', may_create: false }]);
        await flush();
        await el.updateComplete;
        expect([...root.querySelectorAll('.chip-service')].map((c) => c.textContent!.trim())).toEqual([]);
        root.querySelector<HTMLButtonElement>('.mode-join')!.click();
        await el.updateComplete;
        expect([...root.querySelectorAll('.chip-service')].map((c) => c.textContent!.trim())).toEqual(['mux.x']);
    });

    it('takes a failed permissions read as no verdict on membership, and asks again on reconnect (RV-PR138 M2)', async () => {
        const { transport, store } = await setup();
        const m = mux(store);
        expect(m.permissions(ACC, 'p@m')).toBeNull();
        transport.fail('mux', 'permissions', 'The service did not answer');
        await flush();
        // Not asked again on every redraw...
        expect(m.permissions(ACC, 'p@m')).toBeNull();
        expect(transport.calls('mux', 'permissions')).toHaveLength(1);
        // ...but at the next connect.
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        expect(m.permissions(ACC, 'p@m')).toBeNull();
        expect(transport.calls('mux', 'permissions')).toHaveLength(2);
        // Membership is the rows' and the joins', not the permissions'.
        transport.event('mux', 'Joined', { acc: ACC, room: 'p@m', nick: 'ann', occupant_id: 'o' });
        expect(m.member(ACC, 'p@m')).toBe(true);
        transport.event('mux', 'Left', { acc: ACC, room: 'p@m' });
        expect(m.member(ACC, 'p@m')).toBe(false);
    });

    it("draws a list's rooms without asking each room for its channels, and works the order out once (RV-PR138 M5)", async () => {
        const { transport, store } = await setup();
        const m = mux(store);
        const rows = [row({ jid: 'p@m', mux_room: 'p@m' }), row({ jid: 'p.dev@m', mux_room: 'p@m' })];
        m.group(rows, () => ACC);
        m.group(rows, () => ACC);
        expect(transport.calls('mux', 'channels')).toHaveLength(0);
        void m.refreshChannels(ACC, 'p@m');
        transport.answer('mux', 'channels', [{ jid: 'p@m', kind: 'text', position: 0 }, { jid: 'p.dev@m', kind: 'text', position: 10 }]);
        await flush();
        expect(m.order(ACC, 'p@m')).toBe(m.order(ACC, 'p@m'));
        expect((m.group(rows, () => ACC)[0] as MuxHead).channels).toBe(2);
    });

    it('asks for the services again after a failure only a minute later', async () => {
        const { transport, store } = await setup();
        const m = mux(store);
        expect(m.services(ACC)).toBeNull();
        transport.fail('mux', 'services', 'remote-server-timeout');
        await flush();
        expect(m.services(ACC)).toBeNull();
        expect(transport.calls('mux', 'services')).toHaveLength(1);
    });
});

/** The mock's world, with its MUX service. */
async function world() {
    const transport = new MockTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 4000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    return { transport, backend, store };
}

async function mount<T extends HTMLElement & { updateComplete: Promise<boolean> }>(tag: string, props: Record<string, unknown>): Promise<T> {
    const el = document.createElement(tag) as T;
    Object.assign(el, props);
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

describe('MUX rooms against the mock', () => {
    it("groups the room's channels under its row; the chevron folds them; the row opens the room's page", async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === 3);
        const el = await mount<AimChatList>('aim-chat-list', { store, acc: ACC, chats: store.state.chats });
        const root = el.shadowRoot!;
        await waitUntil(() => {
            el.chats = store.state.chats;
            const names = [...root.querySelectorAll('li.mux-channel .name')].map((n) => n.textContent);
            return names.join(',') === 'general,dev,releases';
        });
        const head = root.querySelector<HTMLElement>(`li.mux-head[data-room="${MUX_ROOM}"]`)!;
        expect(head.querySelector('.name')!.textContent).toBe('Another IM');
        expect(head.querySelector('.preview')!.textContent).toBe('3 channels');
        // The channels follow their head, set in.
        const lis = [...root.querySelectorAll('ul.chats > li')];
        const at = lis.indexOf(head);
        expect(lis.slice(at + 1, at + 4).every((li) => li.classList.contains('mux-channel'))).toBe(true);
        head.querySelector<HTMLButtonElement>('.fold')!.click();
        await el.updateComplete;
        expect(root.querySelectorAll('li.mux-channel')).toHaveLength(0);
        // Folded: the channels' unread on the head.
        expect(root.querySelector(`li.mux-head .badge`)!.textContent).toBe('2');
        head.querySelector<HTMLButtonElement>('button.mux-room')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'mux-room', props: { acc: ACC, jid: MUX_ROOM } });
    });

    it("draws the room's page with its channels, the voice ones as rows to join, our standing and the owner's verbs", async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.some((c) => c.mux_room));
        const el = await mount<AimMuxRoom>('aim-mux-room', { store, acc: ACC, jid: MUX_ROOM });
        const root = el.shadowRoot!;
        await waitUntil(() => !!root.querySelector('.channels li.voice') && !!root.querySelector('.perms'));
        expect(root.querySelector('.room-name')!.textContent).toBe('Another IM');
        expect(root.querySelector('.members')!.textContent).toBe('42 members');
        expect(root.querySelector('.join-model')!.textContent).toBe('Anyone can join');
        expect([...root.querySelectorAll('.channels li.text .l1')].map((n) => n.textContent)).toEqual(['general', 'dev', 'releases']);
        // Voice channels are no "Later" any more: each one a row of its own (test/muxvoice.test.ts has the rest).
        expect(root.querySelector('.channels li.later')).toBeNull();
        expect([...root.querySelectorAll('.channels li.voice')].map((n) => n.getAttribute('data-jid'))).toEqual(['another.voice@mux.another.im', 'another.stage@mux.another.im']);
        for (const cls of ['new-channel', 'invite-link', 'settings', 'hats']) expect(root.querySelector(`.actions .${cls}`), cls).not.toBeNull();
        // The only owner has no Leave, but a way out: Delete room… (RV-PR138 L6).
        expect(root.querySelector('.actions .leave')).toBeNull();
        expect(root.querySelector('.actions .destroy')!.textContent!.trim()).toBe('Delete room…');
        root.querySelector<HTMLButtonElement>('li[data-jid="another.releases@mux.another.im"] .access')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'mux-access', props: { channel: 'another.releases@mux.another.im' } });
    });

    it("reads an announcements channel's preset and makes it private", async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.some((c) => c.mux_room));
        const ch = 'another.releases@mux.another.im';
        let closed = false;
        const el = await mount<AimMuxAccess>('aim-mux-access', { store, acc: ACC, jid: MUX_ROOM, channel: ch, channelName: 'releases', close: () => (closed = true) });
        const root = el.shadowRoot!;
        await waitUntil(() => !!root.querySelector('input[value="announcements"]'));
        await el.updateComplete;
        expect(root.querySelector<HTMLInputElement>('input[value="announcements"]')!.checked).toBe(true);
        // The preset as it is: nothing to save (RV-PR138 H1).
        expect(root.querySelector<HTMLButtonElement>('.save')!.disabled).toBe(true);
        const priv = root.querySelector<HTMLInputElement>('input[value="private"]')!;
        priv.checked = true;
        priv.dispatchEvent(new Event('change'));
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('.save')!.click();
        await waitUntil(() => closed);
        const o = await mux(store).overwrites(ACC, ch);
        expect(presetOf(o.overwrites).preset).toBe('private');
    });

    it('makes a room from the service, with its template, and opens its page', async () => {
        const { store } = await world();
        const el = await mount<AimRoomSheet>('aim-room-sheet', { store, acc: ACC, mode: 'create' });
        const root = el.shadowRoot!;
        root.querySelector<HTMLButtonElement>('.advanced')!.click();
        await waitUntil(() => !!root.querySelector('select.template'));
        const name = root.querySelector<HTMLInputElement>('#create-room-name')!;
        name.value = 'Bike club';
        name.dispatchEvent(new Event('input'));
        const tpl = root.querySelector<HTMLSelectElement>('select.template')!;
        tpl.value = 'community';
        tpl.dispatchEvent(new Event('change'));
        await el.updateComplete;
        root.querySelector<HTMLFormElement>('#create-room')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await waitUntil(() => store.ui.state.sheets.some((s) => s.kind === 'mux-room'));
        const room = String(store.ui.state.sheets.find((s) => s.kind === 'mux-room')!.props.jid);
        expect(room).toMatch(/@mux\.another\.im$/);
        expect(mux(store).room(ACC, room)).toMatchObject({ name: 'Bike club' });
        await waitUntil(() => mux(store).room(ACC, room)?.owner === true);
        expect(mux(store).channels(ACC, room)!.map((c) => c.name)).toEqual(['general', 'announcements', 'random', 'Voice']);
        // Its lobby is joined as any room.
        await waitUntil(() => store.state.chats.some((c) => c.jid.replace(/\?join$/, '') === room && c.mux_room === room));
    });

    it('makes an invite link and shows only its xmpp: URI, with its code and when it expires, never an https page', async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.some((c) => c.mux_room));
        const el = await mount<AimMuxInvite>('aim-mux-invite', { store, acc: ACC, jid: MUX_ROOM });
        const root = el.shadowRoot!;
        await waitUntil(() => {
            el.requestUpdate();
            return !root.querySelector('select.uses option[value="0"]');
        });
        // The service's policy: a week at most, 25 uses at most, so neither 30 days nor No limit (RV-PR138 L7); the week is its longest (-1, lane GL2).
        expect([...root.querySelectorAll('select.expire option')].map((o) => (o as HTMLOptionElement).value)).toEqual(['3600', '86400', '-1']);
        expect(root.querySelector<HTMLSelectElement>('select.expire')!.selectedOptions[0]!.textContent).toBe('Longest allowed');
        expect([...root.querySelectorAll('select.uses option')].map((o) => (o as HTMLOptionElement).value)).toEqual(['1', '5', '25']);
        const uses = root.querySelector<HTMLSelectElement>('select.uses')!;
        uses.value = '5';
        uses.dispatchEvent(new Event('change'));
        root.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await waitUntil(() => !!root.querySelector('input.uri'));
        const uri = root.querySelector<HTMLInputElement>('input.uri')!.value;
        expect(uri).toMatch(/^xmpp:another@mux\.another\.im\?join;password=[\w-]{22}$/);
        // The mock answers as mux 0.1 does, with a landing_url: nothing of it is shown.
        expect(root.querySelector('input.landing')).toBeNull();
        expect([...root.querySelectorAll('input')].map((i) => (i as HTMLInputElement).value)).toEqual([uri]);
        expect(root.querySelector<HTMLElement & { value: string }>('aim-qr-code')!.value).toBe(uri);
        expect(root.innerHTML).not.toMatch(/https?:\/\//);
        let copied = '';
        store.ui.copy = async (text: string) => void (copied = text);
        root.querySelector<HTMLButtonElement>('button.copy')!.click();
        expect(copied).toBe(uri);
        expect(root.querySelector('.expires')).not.toBeNull();
        expect((await mux(store).invites(ACC, MUX_ROOM)).some((i) => i.counter === 5)).toBe(true);
    });

    it("opens a pasted link's card, joins from it and lands in the room's lobby", async () => {
        const { store } = await world();
        let closed = false;
        const el = await mount<AimRoomSheet>('aim-room-sheet', { store, acc: ACC, prefill: `https://mux.another.im/i/#xmpp:pond@mux.another.im?join;password=${MUX_TOKEN}` });
        el.addEventListener('close', () => (closed = true));
        const root = el.shadowRoot!;
        await waitUntil(() => !!root.querySelector('.preview-card'));
        expect(root.querySelector('.preview-card .room-name')!.textContent).toBe('The duck pond');
        expect(root.querySelector('.inviter')!.textContent).toBe('Invited by pavel');
        root.querySelector<HTMLFormElement>('#join-room')!.requestSubmit();
        await waitUntil(() => closed);
        await waitUntil(() => store.state.chats.some((c) => c.mux_room === 'pond@mux.another.im' && c.room_state === 'joined'));
        expect(store.state.openChat.replace(/\?join$/, '')).toBe('pond@mux.another.im');
    });

    it('says a bad link is none, and an expired one so', async () => {
        const { store } = await world();
        const el = await mount<AimRoomSheet>('aim-room-sheet', { store, acc: ACC, prefill: 'xmpp:pond@mux.another.im?join;password=nope' });
        const root = el.shadowRoot!;
        await waitUntil(() => !!root.querySelector('.error'));
        expect(root.querySelector('.error')!.textContent).toBe('This link does not open a room.');
    });

    it('asks to join a knock room from its listing and says the request went', async () => {
        const { store } = await world();
        const join = await mount<AimRoomSheet>('aim-room-sheet', { store, acc: ACC });
        const jr = join.shadowRoot!;
        const listed = () => [...jr.querySelectorAll('.found .pick .l2')].map((l) => l.textContent!.trim());
        await waitUntil(() => listed().includes('tcl9@mux.another.im'));
        // pond is not listed: invite only and private.
        expect(listed()).not.toContain('pond@mux.another.im');
        [...jr.querySelectorAll<HTMLButtonElement>('.found .pick')].find((b) => b.querySelector('.l2')?.textContent === 'tcl9@mux.another.im')!.click();
        await join.updateComplete;
        jr.querySelector<HTMLFormElement>('#join-room')!.requestSubmit();
        // A knock room: the request filed, said in the sheet, which stays.
        await waitUntil(() => !!jr.querySelector('.knock-sent'));
        expect(jr.querySelector('.knock-sent')!.textContent).toContain('Request sent');
        // The room's page says the same.
        const el = await mount<AimMuxRoom>('aim-mux-room', { store, acc: ACC, jid: 'tcl9@mux.another.im' });
        const root = el.shadowRoot!;
        await waitUntil(() => !!root.querySelector('.knock-sent'));
        expect(root.querySelector('.knock-sent')!.textContent).toContain('Request sent');
        expect(store.state.chats.some((c) => c.mux_room === 'tcl9@mux.another.im')).toBe(false);
    });
});

describe("a channel's details page", () => {
    it('names the room it belongs to and opens the room page; any other room has no such card', async () => {
        const { store } = await world();
        const { muxRoomCard } = await import('../src/views/mux.js');
        const { html, render, nothing } = await import('lit');
        const box = document.createElement('div');
        document.body.append(box);
        render(html`${muxRoomCard(store, ACC, row({ jid: 'another.dev@mux.another.im', mux_room: MUX_ROOM, name: 'Another IM · dev' }))}`, box);
        expect(box.querySelector('.mux-card .l1')!.textContent).toBe('Another IM');
        expect(box.querySelector('.mux-card .l2')!.textContent).toBe('A channel of this room');
        box.querySelector<HTMLButtonElement>('.mux-open')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'mux-room', props: { acc: ACC, jid: MUX_ROOM } });
        expect(muxRoomCard(store, ACC, row({ jid: 'tcl@conference.x' }))).toBe(nothing);
    });
});

describe('the keys that step through the list (RV-PR138 M6)', () => {
    it('open the rows as grouped, and never a channel of a folded room', async () => {
        const { backend, store } = await world();
        const { chatKeys } = await import('../src/state/keys.js');
        const { chatActions } = await import('../src/state/chat-actions.js');
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === 3);
        const m = mux(store);
        const listed = () =>
            m
                .group(chatActions(store).visible(store.state.chats), () => ACC)
                .filter((x): x is ChatEntry => !isHead(x))
                .map((c) => c.jid);
        const keys = chatKeys(store);
        // Alt+N on the row drawn N-th: the room's releases channel, under general and dev.
        const at = listed().indexOf('another.releases@mux.another.im');
        const plain = chatActions(store).visible(store.state.chats).map((c) => c.jid);
        expect(plain[at]).not.toBe('another.releases@mux.another.im');
        expect(keys.openNth(at)).toBe(true);
        await waitUntil(() => store.state.openChat === 'another.releases@mux.another.im');
        m.setCollapsed(ACC, MUX_ROOM, true);
        expect(listed().some((j) => j.endsWith('@mux.another.im'))).toBe(false);
        for (let i = 0; i < 9; i++) {
            if (!keys.openNth(i)) break;
            await waitUntil(() => !!store.state.openChat);
            expect(store.state.openChat.replace(/\?join$/, '')).not.toMatch(/@mux\.another\.im$/);
        }
    });
});

describe('a room one cannot ask to join (RV-PR138 L8)', () => {
    it('says it is joined by invitation instead of a dead Join', async () => {
        const { store } = await world();
        const el = await mount<AimMuxRoom>('aim-mux-room', { store, acc: ACC, jid: 'pond@mux.another.im' });
        const root = el.shadowRoot!;
        await waitUntil(() => !!root.querySelector('.no-join'));
        expect(root.querySelector('.no-join')!.textContent).toBe('This room is joined by invitation.');
        expect(root.querySelector('.join')).toBeNull();
    });
});
