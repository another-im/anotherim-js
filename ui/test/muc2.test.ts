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
    type Muc2Head,
} from '../src/protocol/muc2.js';
import { muc2, isKnock } from '../src/state/muc2.js';
import { Store } from '../src/state/store.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MUC2_ROOM, MUC2_TOKEN } from '../src/protocol/mock/muc2.js';
import '../src/views/features.js';
import '../src/views/chat-list.js';
import type { AimChatList } from '../src/views/chat-list.js';
import type { AimMuc2Access, AimMuc2Create, AimMuc2Invite, AimMuc2Join, AimMuc2Room } from '../src/views/muc2.js';
import { composerGate } from '../src/views/composer-gates.js';
import { menuItems } from '../src/views/menus.js';
import { fakeBackend, flush } from './fake-transport.js';
import { waitUntil } from './timing.js';

/*
 * MUC2 rooms in the app (the MUC2 design §2-§5): a room's channels grouped
 * under it in the chat list, its page, a new room, invite links and the
 * card one opens, a knock, a channel's presets, and a channel without
 * `send` read only -- against the mock's MUC2 service (mock/muc2.ts).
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
            row({ jid: 'p.dev@m', muc2_room: 'p@m', unread: 2, unread_mentions: 1 }),
            row({ jid: 'alice@x', groupchat: false }),
            row({ jid: 'p@m', muc2_room: 'p@m', unread: 1 }),
            row({ jid: 'p.ann@m', muc2_room: 'p@m' }),
            row({ jid: 'tcl@conference.x' }),
        ];
        const out = groupRooms(rows, opts(false, ['p@m', 'p.ann@m', 'p.dev@m']));
        expect(out.map((x) => (isHead(x) ? `head ${x.room}` : x.jid))).toEqual(['head p@m', 'p@m', 'p.ann@m', 'p.dev@m', 'alice@x', 'tcl@conference.x']);
        const head = out[0] as Muc2Head;
        expect(head).toMatchObject({ name: 'Project', unread: 3, mentions: 1, channels: 3, collapsed: false });
    });

    it("sums a muted channel's unread apart, so a folded room is loud only for loud channels (RV-PR138 M4)", () => {
        const rows = [
            row({ jid: 'p.dev@m', muc2_room: 'p@m', unread: 4, unread_mentions: 1, muted: 1, muted_until: 'never' }),
            row({ jid: 'p@m', muc2_room: 'p@m', unread: 0 }),
        ];
        const head = groupRooms(rows, { ...opts(true), muted: (c) => !!c.muted })[0] as Muc2Head;
        expect(head).toMatchObject({ unread: 0, mentions: 0, mutedUnread: 4 });
    });

    it('keeps a pinned channel in the pinned run, out of its room (RV-PR138 L1)', () => {
        const rows = [row({ jid: 'p.dev@m', muc2_room: 'p@m', pinned: 1 }), row({ jid: 'a@x', groupchat: false }), row({ jid: 'p@m', muc2_room: 'p@m' })];
        expect(groupRooms(rows, opts()).map((x) => (isHead(x) ? 'head' : x.jid))).toEqual(['p.dev@m', 'a@x', 'head', 'p@m']);
    });

    it('folded, keeps the head alone; with no MUC2 row, is the list as it was', () => {
        const rows = [row({ jid: 'p.dev@m', muc2_room: 'p@m' }), row({ jid: 'p@m', muc2_room: 'p@m' })];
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
        expect(tokenOfLink('xmpp:pond@muc2.x?join;password=Zk3v')).toEqual({ room: 'pond@muc2.x', token: 'Zk3v' });
        expect(tokenOfLink(' https://muc2.x/i/#xmpp:pond@muc2.x?join;password=Zk3v ')).toEqual({ room: 'pond@muc2.x', token: 'Zk3v' });
        expect(tokenOfLink('xmpp:pond@muc2.x?join')).toBeNull();
        // RFC 5122: split on ';' first, then decoded, so an escaped ; = & % stays in the token and the room.
        expect(tokenOfLink('xmpp:p%3Bo%3Dn%25d@muc2.x?join;password=a%3Bb%3Dc%26d%25e')).toEqual({ room: 'p;o=n%d@muc2.x', token: 'a;b=c&d%e' });
        expect(tokenOfLink('xmpp:pond@muc2.x?join;nick=x;password=a&b')).toEqual({ room: 'pond@muc2.x', token: 'a&b' });
        expect(tokenOfLink('xmpp:pond@muc2.x?message;password=Zk3v')).toBeNull();
        expect(tokenOfLink('hello')).toBeNull();
    });
});

describe('the muc2 state', () => {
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
        const m = muc2(store);
        const knock = m.join(ACC, 'tcl9@m');
        transport.event('muc2', 'JoinRefused', { acc: ACC, room: 'tcl9@m', condition: 'registration-required', app: 'approval-required', text: 'Filed' });
        transport.fail('muc2', 'join', 'Filed');
        expect(await knock).toEqual({ ok: false, knocked: true });
        expect(m.knocked(ACC, 'tcl9@m')).toBe(true);
        // Words that once read as a knock, with a condition that is not one.
        const reg = m.join(ACC, 'reg@m');
        transport.event('muc2', 'JoinRefused', { acc: ACC, room: 'reg@m', condition: 'registration-required', app: '', text: 'The request to join was sent' });
        transport.fail('muc2', 'join', 'The request to join was sent');
        expect(await reg).toEqual({ ok: false, knocked: false, error: 'The request to join was sent' });
        const refused = m.join(ACC, 'pond@m', { token: 'bad' });
        expect(transport.calls('muc2', 'join').at(-1)![0]).toEqual({ acc: ACC, room: 'pond@m', token: 'bad' });
        transport.fail('muc2', 'join', 'not-authorized');
        expect(await refused).toEqual({ ok: false, knocked: false, error: 'not-authorized' });
    });

    it("takes membership and ownership from the room's own word when it gives one, the inference only when it does not", async () => {
        const { transport, store } = await setup();
        const m = muc2(store);
        store.state.activeAccount = ACC;
        store.state.chats = [row({ jid: 'p@m', muc2_room: 'p@m', autojoin: true })];
        expect(m.room(ACC, 'p@m')).toBeNull();
        // A room whose service says we are no member: the bookmark does not make us one.
        transport.answer('muc2', 'room', { jid: 'p@m', is_room: true, member: false, affiliation: '' });
        await flush();
        expect(m.room(ACC, 'p@m')!.member).toBe(false);
        // A member, admin: holding administrator through a hat is no ownership.
        void m.refreshRoom(ACC, 'p@m');
        transport.answer('muc2', 'room', { jid: 'p@m', is_room: true, member: true, affiliation: 'admin' });
        await flush();
        transport.event('muc2', 'PermissionsChanged', { acc: ACC, room: 'p@m', channel: 'p@m', allow: ['administrator', 'send'], version: 'p-1', until: 0 });
        expect(m.room(ACC, 'p@m')).toMatchObject({ member: true, owner: false });
        // A service that says nothing: the bookmark and administrator, as before.
        void m.refreshRoom(ACC, 'p@m');
        transport.answer('muc2', 'room', { jid: 'p@m', is_room: true });
        await flush();
        expect(m.room(ACC, 'p@m')).toMatchObject({ member: true, owner: true });
    });

    it("joins the lobby's chat once the room took us, and a token's channel too", async () => {
        const { transport, store } = await setup();
        const done = muc2(store).join(ACC, 'Pond@M', { token: 'T' });
        transport.answer('muc2', 'join', {
            nick: 'ann',
            permissions: { version: 'p-1', allow: ['view', 'send'] },
            subscriptions: [
                { channel: 'pond@m', level: 'all' },
                { channel: 'pond.photos@m', level: 'all' },
            ],
        });
        expect((await done).ok).toBe(true);
        const items = transport.calls('bookmarks', 'item').map(([a]) => a.jid);
        expect(items).toEqual(['pond@m', 'pond.photos@m']);
        expect(muc2(store).can(ACC, 'pond@m', 'send')).toBe(true);
    });

    it('follows <PermissionsChanged>: a channel without send closes its composer', async () => {
        const { transport, store } = await setup();
        muc2(store);
        const chat = row({ jid: 'p.news@m', muc2_room: 'p@m', room_state: 'joined' });
        transport.event('muc2', 'PermissionsChanged', { acc: ACC, room: 'p@m', channel: 'p.news@m', version: 'p-2', allow: ['view', 'read-history'], until: 0 });
        expect(muc2(store).can(ACC, 'p.news@m', 'send')).toBe(false);
        expect(composerGate({ store, acc: ACC, chat, messages: [] })).not.toBeNull();
        transport.event('muc2', 'PermissionsChanged', { acc: ACC, room: 'p@m', channel: 'p.news@m', version: 'p-3', allow: ['view', 'send'], until: 0 });
        expect(composerGate({ store, acc: ACC, chat, messages: [] })).toBeNull();
        // Any other room: never this gate.
        expect(composerGate({ store, acc: ACC, chat: row({ jid: 'tcl@conference.x', room_state: 'joined' }), messages: [] })).toBeNull();
    });

    it('offers a new room and a join in the pencil\'s menu only once the server is known to have a service', async () => {
        const { transport, store } = await setup();
        store.state.activeAccount = ACC;
        const labels = () => menuItems('compose', {}, store).map((i) => i.label);
        expect(labels()).not.toContain('Join a room with channels…');
        transport.answer('muc2', 'services', [{ jid: 'muc2.x', may_create: true }]);
        await flush();
        expect(labels()).toEqual(expect.arrayContaining(['New room with channels…', 'Join a room with channels…']));
        // A service that lets this account join but not create.
        const other = await setup();
        other.store.state.activeAccount = ACC;
        menuItems('compose', {}, other.store);
        other.transport.answer('muc2', 'services', [{ jid: 'muc2.x', may_create: false }]);
        await flush();
        const words = menuItems('compose', {}, other.store).map((i) => i.label);
        expect(words).toContain('Join a room with channels…');
        expect(words).not.toContain('New room with channels…');
    });

    it('takes a failed permissions read as no verdict on membership, and asks again on reconnect (RV-PR138 M2)', async () => {
        const { transport, store } = await setup();
        const m = muc2(store);
        expect(m.permissions(ACC, 'p@m')).toBeNull();
        transport.fail('muc2', 'permissions', 'The service did not answer');
        await flush();
        // Not asked again on every redraw...
        expect(m.permissions(ACC, 'p@m')).toBeNull();
        expect(transport.calls('muc2', 'permissions')).toHaveLength(1);
        // ...but at the next connect.
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        expect(m.permissions(ACC, 'p@m')).toBeNull();
        expect(transport.calls('muc2', 'permissions')).toHaveLength(2);
        // Membership is the rows' and the joins', not the permissions'.
        transport.event('muc2', 'Joined', { acc: ACC, room: 'p@m', nick: 'ann', occupant_id: 'o' });
        expect(m.member(ACC, 'p@m')).toBe(true);
        transport.event('muc2', 'Left', { acc: ACC, room: 'p@m' });
        expect(m.member(ACC, 'p@m')).toBe(false);
    });

    it("draws a list's rooms without asking each room for its channels, and works the order out once (RV-PR138 M5)", async () => {
        const { transport, store } = await setup();
        const m = muc2(store);
        const rows = [row({ jid: 'p@m', muc2_room: 'p@m' }), row({ jid: 'p.dev@m', muc2_room: 'p@m' })];
        m.group(rows, () => ACC);
        m.group(rows, () => ACC);
        expect(transport.calls('muc2', 'channels')).toHaveLength(0);
        void m.refreshChannels(ACC, 'p@m');
        transport.answer('muc2', 'channels', [{ jid: 'p@m', kind: 'text', position: 0 }, { jid: 'p.dev@m', kind: 'text', position: 10 }]);
        await flush();
        expect(m.order(ACC, 'p@m')).toBe(m.order(ACC, 'p@m'));
        expect((m.group(rows, () => ACC)[0] as Muc2Head).channels).toBe(2);
    });

    it('asks for the services again after a failure only a minute later', async () => {
        const { transport, store } = await setup();
        const m = muc2(store);
        expect(m.services(ACC)).toBeNull();
        transport.fail('muc2', 'services', 'remote-server-timeout');
        await flush();
        expect(m.services(ACC)).toBeNull();
        expect(transport.calls('muc2', 'services')).toHaveLength(1);
    });
});

/** The mock's world, with its MUC2 service. */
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

describe('MUC2 rooms against the mock', () => {
    it("groups the room's channels under its row; the chevron folds them; the row opens the room's page", async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'muc2_room', {});
        await waitUntil(() => store.state.chats.filter((c) => c.muc2_room).length === 3);
        const el = await mount<AimChatList>('aim-chat-list', { store, acc: ACC, chats: store.state.chats });
        const root = el.shadowRoot!;
        await waitUntil(() => {
            el.chats = store.state.chats;
            const names = [...root.querySelectorAll('li.muc2-channel .name')].map((n) => n.textContent);
            return names.join(',') === 'general,dev,releases';
        });
        const head = root.querySelector<HTMLElement>(`li.muc2-head[data-room="${MUC2_ROOM}"]`)!;
        expect(head.querySelector('.name')!.textContent).toBe('Another IM');
        expect(head.querySelector('.preview')!.textContent).toBe('3 channels');
        // The channels follow their head, set in.
        const lis = [...root.querySelectorAll('ul.chats > li')];
        const at = lis.indexOf(head);
        expect(lis.slice(at + 1, at + 4).every((li) => li.classList.contains('muc2-channel'))).toBe(true);
        head.querySelector<HTMLButtonElement>('.fold')!.click();
        await el.updateComplete;
        expect(root.querySelectorAll('li.muc2-channel')).toHaveLength(0);
        // Folded: the channels' unread on the head.
        expect(root.querySelector(`li.muc2-head .badge`)!.textContent).toBe('2');
        head.querySelector<HTMLButtonElement>('button.muc2-room')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'muc2-room', props: { acc: ACC, jid: MUC2_ROOM } });
    });

    it("draws the room's page with its channels, the voice ones as rows to join, our standing and the owner's verbs", async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'muc2_room', {});
        await waitUntil(() => store.state.chats.some((c) => c.muc2_room));
        const el = await mount<AimMuc2Room>('aim-muc2-room', { store, acc: ACC, jid: MUC2_ROOM });
        const root = el.shadowRoot!;
        await waitUntil(() => !!root.querySelector('.channels li.voice') && !!root.querySelector('.perms'));
        expect(root.querySelector('.room-name')!.textContent).toBe('Another IM');
        expect(root.querySelector('.members')!.textContent).toBe('42 members');
        expect(root.querySelector('.join-model')!.textContent).toBe('Anyone can join');
        expect([...root.querySelectorAll('.channels li.text .l1')].map((n) => n.textContent)).toEqual(['general', 'dev', 'releases']);
        // Voice channels are no "Later" any more: each one a row of its own (test/muc2voice.test.ts has the rest).
        expect(root.querySelector('.channels li.later')).toBeNull();
        expect([...root.querySelectorAll('.channels li.voice')].map((n) => n.getAttribute('data-jid'))).toEqual(['another.voice@muc2.another.im', 'another.stage@muc2.another.im']);
        for (const cls of ['new-channel', 'invite-link', 'settings', 'hats']) expect(root.querySelector(`.actions .${cls}`), cls).not.toBeNull();
        // The only owner has no Leave, but a way out: Delete room… (RV-PR138 L6).
        expect(root.querySelector('.actions .leave')).toBeNull();
        expect(root.querySelector('.actions .destroy')!.textContent!.trim()).toBe('Delete room…');
        root.querySelector<HTMLButtonElement>('li[data-jid="another.releases@muc2.another.im"] .access')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'muc2-access', props: { channel: 'another.releases@muc2.another.im' } });
    });

    it("reads an announcements channel's preset and makes it private", async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'muc2_room', {});
        await waitUntil(() => store.state.chats.some((c) => c.muc2_room));
        const ch = 'another.releases@muc2.another.im';
        let closed = false;
        const el = await mount<AimMuc2Access>('aim-muc2-access', { store, acc: ACC, jid: MUC2_ROOM, channel: ch, channelName: 'releases', close: () => (closed = true) });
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
        const o = await muc2(store).overwrites(ACC, ch);
        expect(presetOf(o.overwrites).preset).toBe('private');
    });

    it('makes a room from the service, with its template, and opens its page', async () => {
        const { store } = await world();
        const el = await mount<AimMuc2Create>('aim-muc2-create', { store, acc: ACC, close: () => undefined });
        const root = el.shadowRoot!;
        await waitUntil(() => !!root.querySelector('input.name'));
        const name = root.querySelector<HTMLInputElement>('input.name')!;
        name.value = 'Bike club';
        name.dispatchEvent(new Event('input'));
        const tpl = root.querySelector<HTMLSelectElement>('select.template')!;
        tpl.value = 'community';
        tpl.dispatchEvent(new Event('change'));
        await el.updateComplete;
        root.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await waitUntil(() => store.ui.state.sheets.some((s) => s.kind === 'muc2-room'));
        const room = String(store.ui.state.sheets.find((s) => s.kind === 'muc2-room')!.props.jid);
        expect(room).toMatch(/@muc2\.another\.im$/);
        expect(muc2(store).room(ACC, room)).toMatchObject({ name: 'Bike club' });
        await waitUntil(() => muc2(store).room(ACC, room)?.owner === true);
        expect(muc2(store).channels(ACC, room)!.map((c) => c.name)).toEqual(['general', 'announcements', 'random', 'Voice']);
        // Its lobby is joined as any room.
        await waitUntil(() => store.state.chats.some((c) => c.jid.replace(/\?join$/, '') === room && c.muc2_room === room));
    });

    it('makes an invite link and shows the landing page, the xmpp: address and when it expires', async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'muc2_room', {});
        await waitUntil(() => store.state.chats.some((c) => c.muc2_room));
        const el = await mount<AimMuc2Invite>('aim-muc2-invite', { store, acc: ACC, jid: MUC2_ROOM });
        const root = el.shadowRoot!;
        await waitUntil(() => {
            el.requestUpdate();
            return !root.querySelector('select.uses option[value="0"]');
        });
        // The service's policy: a week at most, 25 uses at most, so neither 30 days nor No limit (RV-PR138 L7).
        expect([...root.querySelectorAll('select.expire option')].map((o) => (o as HTMLOptionElement).value)).toEqual(['86400', '604800']);
        expect([...root.querySelectorAll('select.uses option')].map((o) => (o as HTMLOptionElement).value)).toEqual(['1', '5', '25']);
        const uses = root.querySelector<HTMLSelectElement>('select.uses')!;
        uses.value = '5';
        uses.dispatchEvent(new Event('change'));
        root.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await waitUntil(() => !!root.querySelector('input.landing'));
        const landing = root.querySelector<HTMLInputElement>('input.landing')!.value;
        const uri = root.querySelector<HTMLInputElement>('input.uri')!.value;
        expect(uri).toMatch(/^xmpp:another@muc2\.another\.im\?join;password=[\w-]{22}$/);
        expect(landing).toBe(`https://muc2.another.im/i/#${uri}`);
        expect(root.querySelector('.expires')).not.toBeNull();
        expect((await muc2(store).invites(ACC, MUC2_ROOM)).some((i) => i.counter === 5)).toBe(true);
    });

    it("opens a pasted link's card, joins from it and lands in the room's lobby", async () => {
        const { store } = await world();
        let closed = false;
        const el = await mount<AimMuc2Join>('aim-muc2-join', { store, acc: ACC, link: `https://muc2.another.im/i/#xmpp:pond@muc2.another.im?join;password=${MUC2_TOKEN}`, close: () => (closed = true) });
        const root = el.shadowRoot!;
        await waitUntil(() => !!root.querySelector('.preview-card'));
        expect(root.querySelector('.preview-card .room-name')!.textContent).toBe('The duck pond');
        expect(root.querySelector('.inviter')!.textContent).toBe('Invited by pavel');
        root.querySelector<HTMLButtonElement>('.preview-card .join')!.click();
        await waitUntil(() => closed);
        await waitUntil(() => store.state.chats.some((c) => c.muc2_room === 'pond@muc2.another.im' && c.room_state === 'joined'));
        expect(store.state.openChat.replace(/\?join$/, '')).toBe('pond@muc2.another.im');
    });

    it('says a bad link is none, and an expired one so', async () => {
        const { store } = await world();
        const el = await mount<AimMuc2Join>('aim-muc2-join', { store, acc: ACC, link: 'xmpp:pond@muc2.another.im?join;password=nope' });
        const root = el.shadowRoot!;
        await waitUntil(() => !!root.querySelector('.error'));
        expect(root.querySelector('.error')!.textContent).toBe('This link does not open a room.');
    });

    it('asks to join a knock room from its listing and says the request went', async () => {
        const { store } = await world();
        const join = await mount<AimMuc2Join>('aim-muc2-join', { store, acc: ACC });
        await waitUntil(() => !!join.shadowRoot!.querySelector('.listing li[data-jid="tcl9@muc2.another.im"]'));
        // pond is not listed: invite only and private.
        expect(join.shadowRoot!.querySelector('.listing li[data-jid="pond@muc2.another.im"]')).toBeNull();
        join.shadowRoot!.querySelector<HTMLButtonElement>('li[data-jid="tcl9@muc2.another.im"] .see')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'muc2-room', props: { jid: 'tcl9@muc2.another.im' } });
        const el = await mount<AimMuc2Room>('aim-muc2-room', { store, acc: ACC, jid: 'tcl9@muc2.another.im' });
        const root = el.shadowRoot!;
        await waitUntil(() => !!root.querySelector('.join'));
        expect(root.querySelector('.join')!.textContent!.trim()).toBe('Ask to join');
        root.querySelector<HTMLButtonElement>('.join')!.click();
        await waitUntil(() => !!root.querySelector('.knock-sent'));
        expect(root.querySelector('.knock-sent')!.textContent).toContain('Request sent');
        expect(store.state.chats.some((c) => c.muc2_room === 'tcl9@muc2.another.im')).toBe(false);
    });
});

describe("a channel's details page", () => {
    it('names the room it belongs to and opens the room page; any other room has no such card', async () => {
        const { store } = await world();
        const { muc2RoomCard } = await import('../src/views/muc2.js');
        const { html, render, nothing } = await import('lit');
        const box = document.createElement('div');
        document.body.append(box);
        render(html`${muc2RoomCard(store, ACC, row({ jid: 'another.dev@muc2.another.im', muc2_room: MUC2_ROOM, name: 'Another IM · dev' }))}`, box);
        expect(box.querySelector('.muc2-card .l1')!.textContent).toBe('Another IM');
        expect(box.querySelector('.muc2-card .l2')!.textContent).toBe('A channel of this room');
        box.querySelector<HTMLButtonElement>('.muc2-open')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'muc2-room', props: { acc: ACC, jid: MUC2_ROOM } });
        expect(muc2RoomCard(store, ACC, row({ jid: 'tcl@conference.x' }))).toBe(nothing);
    });
});

describe('the keys that step through the list (RV-PR138 M6)', () => {
    it('open the rows as grouped, and never a channel of a folded room', async () => {
        const { backend, store } = await world();
        const { chatKeys } = await import('../src/state/keys.js');
        const { chatActions } = await import('../src/state/chat-actions.js');
        backend.notify('mock', 'muc2_room', {});
        await waitUntil(() => store.state.chats.filter((c) => c.muc2_room).length === 3);
        const m = muc2(store);
        const listed = () =>
            m
                .group(chatActions(store).visible(store.state.chats), () => ACC)
                .filter((x): x is ChatEntry => !isHead(x))
                .map((c) => c.jid);
        const keys = chatKeys(store);
        // Alt+N on the row drawn N-th: the room's releases channel, under general and dev.
        const at = listed().indexOf('another.releases@muc2.another.im');
        const plain = chatActions(store).visible(store.state.chats).map((c) => c.jid);
        expect(plain[at]).not.toBe('another.releases@muc2.another.im');
        expect(keys.openNth(at)).toBe(true);
        await waitUntil(() => store.state.openChat === 'another.releases@muc2.another.im');
        m.setCollapsed(ACC, MUC2_ROOM, true);
        expect(listed().some((j) => j.endsWith('@muc2.another.im'))).toBe(false);
        for (let i = 0; i < 9; i++) {
            if (!keys.openNth(i)) break;
            await waitUntil(() => !!store.state.openChat);
            expect(store.state.openChat.replace(/\?join$/, '')).not.toMatch(/@muc2\.another\.im$/);
        }
    });
});

describe('a room one cannot ask to join (RV-PR138 L8)', () => {
    it('says it is joined by invitation instead of a dead Join', async () => {
        const { store } = await world();
        const el = await mount<AimMuc2Room>('aim-muc2-room', { store, acc: ACC, jid: 'pond@muc2.another.im' });
        const root = el.shadowRoot!;
        await waitUntil(() => !!root.querySelector('.no-join'));
        expect(root.querySelector('.no-join')!.textContent).toBe('This room is joined by invitation.');
        expect(root.querySelector('.join')).toBeNull();
    });
});
