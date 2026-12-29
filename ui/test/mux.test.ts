// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import {
    HAT_ADMIN,
    HAT_EVERYONE,
    HAT_MODERATOR,
    channelName,
    guestJidsOf,
    isCategoryHead,
    isGhost,
    isVoiceRow,
    roomRows,
    roomWorkspaceRows,
    presetChange,
    presetOf,
    tokenOfLink,
    type ListItem,
} from '../src/protocol/mux.js';
import { mux, isKnock } from '../src/state/mux.js';
import { Store } from '../src/state/store.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MUX_DESK, MUX_ROOM, MUX_TOKEN } from '../src/protocol/mock/mux.js';
import type { TagFilter } from '../src/state/tag-filter.js';
import { chatAcc } from '../src/protocol/model.js';
import { chatActions } from '../src/state/chat-actions.js';
import { tags } from '../src/state/tags.js';
import { workspaces } from '../src/state/workspaces.js';
import { CLEAR_NS, missingFeatures } from '../src/state/requires.js';
import { DEFAULT_WORKSPACE } from '../src/protocol/mock/sync.js';
import '../src/views/features.js';
import '../src/views/chat-list.js';
import '../src/views/chat-view.js';
import type { AimChatList } from '../src/views/chat-list.js';
import type { AimMuxSpace } from '../src/views/mux-space.js';
import type { AimMuxAccess, AimMuxInvite, AimMuxRoom } from '../src/views/mux.js';
import type { AimRoomSheet } from '../src/views/room-sheet.js';
import '../src/views/room-sheet.js';
import '../src/views/chat-picker.js';
import { TELEGRAM_PEER } from '../src/protocol/mock/fixtures.js';
import type { AimRoomSettings } from '../src/views/sheets/room-settings.js';
import '../src/views/sheets/room-settings.js';
import { composerGate } from '../src/views/composer-gates.js';
import { fakeBackend, flush } from './fake-transport.js';
import { waitUntil } from './timing.js';

/*
 * MUX rooms in the app (the MUX design §2-§5): a room one row of the chat
 * list, the channels the user shows rows of their own, its page, a new room, invite links and the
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

describe('a room one row of the list, its page a press away (roomRows)', () => {
    type Ch = { jid: string; name?: string; kind?: string; position?: number; category?: string };
    const opts = (listed: string[] = [], channels: Ch[] | null = null) => ({
        acc: () => ACC,
        listed: () => listed,
        channels: () => channels,
        muted: (c: ChatEntry) => !!c.muted,
    });
    const nest = (rows: ChatEntry[], o: ReturnType<typeof opts>) => roomRows(rows, o);
    const ids = (out: ListItem[]) => out.map((x) => (isVoiceRow(x) ? `voice ${x.jid}` : isGhost(x) ? `ghost ${x.jid}` : x.jid));

    it("draws a room as its lobby where the room's newest row stood, its other channels left out, none nested", () => {
        const rows = [
            row({ jid: 'p.dev@m', mux_room: 'p@m', unread: 2, unread_mentions: 1 }),
            row({ jid: 'alice@x', groupchat: false }),
            row({ jid: 'p@m', mux_room: 'p@m', unread: 1 }),
            row({ jid: 'p.ann@m', mux_room: 'p@m' }),
            row({ jid: 'tcl@conference.x' }),
        ];
        const out = nest(rows, opts());
        expect(ids(out)).toEqual(['p@m', 'alice@x', 'tcl@conference.x']);
        expect(out[0]).toMatchObject({ mux_place: { head: { room: 'p@m', channels: 2 } } });
        // Its list read: every channel it has counts, no channel without a chat drawn.
        const chans: Ch[] = [{ jid: 'p@m' }, { jid: 'p.ann@m' }, { jid: 'p.dev@m' }, { jid: 'p.voice@m', kind: 'voice' }];
        const read = nest(rows, opts([], chans));
        expect(ids(read)).toEqual(['p@m', 'alice@x', 'tcl@conference.x']);
        expect(read[0]).toMatchObject({ mux_place: { head: { channels: 3 } } });
    });

    it("rolls the channels up onto the room's row: unread (a muted channel's too, as its row shows it), mentions (a muted one's too) and a newer last message", () => {
        const newer = { id: 'm2', from: 'bob', body: 'in dev', timestamp: 50 } as unknown as ChatEntry['last_message'];
        const rows = [
            row({ jid: 'p.dev@m', mux_room: 'p@m', unread: 2, unread_mentions: 1, last_activity: 50, last_message: newer }),
            row({ jid: 'p.off@m', mux_room: 'p@m', unread: 7, unread_mentions: 3, muted: 1, muted_until: 'never' }),
            row({ jid: 'p@m', mux_room: 'p@m', unread: 1, last_activity: 10 }),
        ];
        const [head] = nest(rows, opts()) as ChatEntry[];
        expect(head).toMatchObject({ jid: 'p@m', unread: 10, unread_mentions: 4, last_activity: 50, mux_place: { head: { quiet: false } } });
        expect(head!.last_message).toBe(newer);
        // The rows themselves are left as they were.
        expect(rows[2]!.unread).toBe(1);
    });

    it("shows a designated text channel as its own row, out of the roll-up, and a designated voice channel after the room's row", () => {
        const rows = [row({ jid: 'p.dev@m', mux_room: 'p@m', unread: 2 }), row({ jid: 'a@x', groupchat: false }), row({ jid: 'p@m', mux_room: 'p@m', unread: 1 })];
        const out = nest(rows, opts(['p.dev@m', 'p.voice@m'], [{ jid: 'p.voice@m', name: 'Voice', kind: 'voice' }, { jid: 'p.stage@m', name: 'Stage', kind: 'voice' }]));
        expect(ids(out)).toEqual(['p.dev@m', 'a@x', 'p@m', 'voice p.voice@m']);
        expect((out[2] as ChatEntry).unread).toBe(1);
        expect(out[3]).toMatchObject({ mux_voice: true, room: 'p@m', name: 'Voice' });
    });

    // The owner, 2026-12-05 (Groups tab): two "lovesyou", the room's row with
    // its channel's preview and a second, green, with no preview or date --
    // the lobby's bookmark, which libtacky had not yet marked the room's.
    it("takes in a room row libtacky has not said is the room's: the lobby's bookmark, a listed channel, any case or ?join", () => {
        const said = { id: 'm1', from: 'tlasol', body: 'Ага могу', timestamp: 50 } as unknown as ChatEntry['last_message'];
        const rows = [
            row({ jid: 'lovesyou.mlsochka@mux.x?join', mux_room: 'lovesyou@mux.x', last_activity: 50, last_message: said, unread: 2 }),
            row({ jid: 'other@conference.x?join' }),
            row({ jid: 'LovesYou@mux.x?join', name: 'lovesyou', last_activity: 0 }),
        ];
        const out = nest(rows, opts());
        expect(ids(out)).toEqual(['LovesYou@mux.x?join', 'other@conference.x?join']);
        expect(out[0]).toMatchObject({ mux_room: 'lovesyou@mux.x', unread: 2, last_activity: 50, mux_place: { head: { room: 'lovesyou@mux.x', channels: 1 } } });
        expect((out[0] as ChatEntry).last_message).toBe(said);
        // The rows given are left as they were.
        expect(rows[2]!.mux_room).toBeUndefined();
        // A channel of the room's list with no mux_room yet: in the room too.
        const chans: Ch[] = [{ jid: 'lovesyou@mux.x' }, { jid: 'lovesyou.mlsochka@mux.x' }, { jid: 'lovesyou.dev@mux.x' }];
        const more = nest([...rows, row({ jid: 'lovesyou.dev@mux.x?join', unread: 1 })], opts([], chans));
        expect(ids(more)).toEqual(['LovesYou@mux.x?join', 'other@conference.x?join']);
        expect((more[0] as ChatEntry).unread).toBe(3);
        // Another account's room of the same address, a 1:1 and a PM stay their own.
        const own = roomRows(
            [rows[0]!, row({ jid: 'lovesyou@mux.x?join', acc: 'bob@x' }), row({ jid: 'lovesyou@mux.x', groupchat: false }), row({ jid: 'lovesyou@mux.x/tlasol', groupchat: false, pm: true })],
            { ...opts(), acc: (c: ChatEntry) => c.acc ?? ACC },
        );
        expect(ids(own)).toEqual(['lovesyou.mlsochka@mux.x?join', 'lovesyou@mux.x?join', 'lovesyou@mux.x', 'lovesyou@mux.x/tlasol']);
    });

    it("lets the room's newest row stand for it while its lobby is not in the list, never twice with a shown channel", () => {
        const rows = [row({ jid: 'p.dev@m', mux_room: 'p@m', unread: 2 }), row({ jid: 'p.ann@m', mux_room: 'p@m', unread: 1 })];
        const out = nest(rows, opts());
        expect(ids(out)).toEqual(['p.dev@m']);
        expect((out[0] as ChatEntry).unread).toBe(3);
        expect(ids(nest([row({ jid: 'p.dev@m', mux_room: 'p@m' })], opts(['p.dev@m'])))).toEqual(['p.dev@m']);
    });

    it('keeps a pinned channel as a row of its own; with no MUX row, is the list as it was', () => {
        const rows = [row({ jid: 'p.dev@m', mux_room: 'p@m', pinned: 1, unread: 5 }), row({ jid: 'a@x', groupchat: false }), row({ jid: 'p@m', mux_room: 'p@m' })];
        const out = nest(rows, opts());
        expect(ids(out)).toEqual(['p.dev@m', 'a@x', 'p@m']);
        expect((out[2] as ChatEntry).unread).toBe(0);
        const plain = [row({ jid: 'a@x' }), row({ jid: 'b@x' })];
        expect(nest(plain, opts())).toEqual(plain);
    });

    it("keeps a pinned room as the room's row, in the pin's place, its channels rolled up (#190: its press opened the lobby)", () => {
        const rows = [row({ jid: 'p@m', mux_room: 'p@m', pinned: 1, unread: 1 }), row({ jid: 'a@x', groupchat: false }), row({ jid: 'p.dev@m', mux_room: 'p@m', unread: 2 })];
        const out = nest(rows, opts());
        expect(ids(out)).toEqual(['p@m', 'a@x']);
        expect(out[0]).toMatchObject({ jid: 'p@m', pinned: 1, unread: 3, mux_place: { head: { room: 'p@m' } } });
    });

    it("names a channel by the room's list, else its row's name less the room's", () => {
        expect(channelName({ jid: 'p.dev@m', name: 'Project · dev' }, 'Project')).toBe('dev');
        expect(channelName({ jid: 'p.dev@m', name: 'Project · dev' }, 'Project', { jid: 'p.dev@m', name: 'development' })).toBe('development');
        expect(channelName({ jid: 'p.dev@m' }, 'Project')).toBe('dev');
    });
});

describe("a room's page, and its own window (roomWorkspaceRows)", () => {
    const chans = [
        { jid: 'p@m', name: 'general', position: 10 },
        { jid: 'p.random@m', name: 'random', position: 20 },
        { jid: 'p.dev@m', name: 'dev', position: 30 },
        { jid: 'p.voice@m', name: 'Voice', kind: 'voice', position: 40 },
    ];
    const ids = (out: ListItem[]) => out.map((x) => (isVoiceRow(x) ? `voice ${x.jid}` : isGhost(x) ? `ghost ${x.jid}` : x.jid));
    const o = (list: typeof chans | null = chans) => ({ acc: () => ACC, channels: () => list });

    it('lists the lobby first, then every channel in the room\'s order as rows of their own, none nested, the ones without a chat dimmed', () => {
        const rows = [row({ jid: 'p.dev@m', mux_room: 'p@m', unread: 2 }), row({ jid: 'p@m', mux_room: 'p@m' }), row({ jid: 'p.random@m', mux_room: 'p@m' })];
        const out = roomWorkspaceRows(rows, ACC, 'p@m', o());
        expect(ids(out)).toEqual(['p@m', 'p.random@m', 'p.dev@m', 'ghost p.voice@m']);
        expect(out[2]).toMatchObject({ unread: 2, mux_place: { inner: { room: 'p@m' } } });
        expect(out.some((x) => (x as { mux_place?: { head?: unknown } }).mux_place?.head)).toBe(false);
    });

    it("takes a row as the room's by its JID while libtacky has not said so (no mux_room yet), and shows the room's channels before any row of theirs", () => {
        const out = roomWorkspaceRows([row({ jid: 'p@m' })], ACC, 'p@m', o());
        expect(ids(out)).toEqual(['p@m', 'ghost p.random@m', 'ghost p.dev@m', 'ghost p.voice@m']);
        expect(out[0]).toMatchObject({ mux_place: { inner: { room: 'p@m' } } });
        // Its list not read yet: the lobby alone, as it is.
        expect(ids(roomWorkspaceRows([row({ jid: 'p@m' })], ACC, 'p@m', o(null)))).toEqual(['p@m']);
    });

    it('leaves other rows and pinned ones where they are', () => {
        const rows = [row({ jid: 'a@x', groupchat: false }), row({ jid: 'p.dev@m', mux_room: 'p@m', pinned: 1 }), row({ jid: 'p@m', mux_room: 'p@m' })];
        expect(ids(roomWorkspaceRows(rows, ACC, 'p@m', o(chans.slice(0, 3))))).toEqual(['a@x', 'p.dev@m', 'p@m', 'ghost p.random@m']);
    });

    it("heads the channels on the room's page by category where it changes, the lobby under none; a room of one category too", () => {
        const cats = [
            { jid: 'p@m', name: 'general', position: 10, category: 'Text' },
            { jid: 'p.random@m', name: 'random', position: 20, category: 'Text' },
            { jid: 'p.dev@m', name: 'dev', position: 30, category: 'Dev' },
            { jid: 'p.voice@m', name: 'Voice', kind: 'voice', position: 40, category: 'Voice' },
        ];
        const rows = [row({ jid: 'p@m', mux_room: 'p@m' }), row({ jid: 'p.dev@m', mux_room: 'p@m' })];
        const label = (out: ListItem[]) => out.map((x) => (isCategoryHead(x) ? `# ${x.name}` : isGhost(x) ? `ghost ${x.jid}` : (x as ChatEntry).jid));
        const page = roomWorkspaceRows(rows, ACC, 'p@m', { acc: () => ACC, channels: () => cats, heads: true });
        expect(label(page)).toEqual(['p@m', '# Text', 'ghost p.random@m', '# Dev', 'p.dev@m', '# Voice', 'ghost p.voice@m']);
        // A room's own window draws its categories as the groups' tabs, no headings.
        expect(roomWorkspaceRows(rows, ACC, 'p@m', { acc: () => ACC, channels: () => cats }).some(isCategoryHead)).toBe(false);
        // One category is headed too (Discord's); none at all, none.
        const one = cats.map((c) => ({ ...c, category: 'Text' }));
        expect(label(roomWorkspaceRows(rows, ACC, 'p@m', { acc: () => ACC, channels: () => one, heads: true }))).toEqual(['p@m', '# Text', 'ghost p.random@m', 'p.dev@m', 'ghost p.voice@m']);
        const none = cats.map((c) => ({ ...c, category: '' }));
        expect(roomWorkspaceRows(rows, ACC, 'p@m', { acc: () => ACC, channels: () => none, heads: true }).some(isCategoryHead)).toBe(false);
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

describe("a channel's guest-jids (mux-0 §6)", () => {
    const form = (fields: Array<[string, string[]]>) => ({ forms: [{ type: 'result', fields: fields.map(([v, value]) => ({ var: v, type: 'text-single', label: '', required: false, value })) }] });
    const CH = 'https://ns.another.im/mux/0#channel';
    it("reads 1 or true in the #channel form, and nothing else as yes", () => {
        expect(guestJidsOf(form([['FORM_TYPE', [CH]], ['guest-jids', ['1']]]))).toBe(true);
        expect(guestJidsOf(form([['FORM_TYPE', [CH]], ['guest-jids', ['true']]]))).toBe(true);
        expect(guestJidsOf(form([['FORM_TYPE', [CH]], ['guest-jids', ['0']]]))).toBe(false);
        // A service before the field, another form's guest-jids, no forms at all.
        expect(guestJidsOf(form([['FORM_TYPE', [CH]], ['kind', ['text']]]))).toBe(false);
        expect(guestJidsOf(form([['FORM_TYPE', ['https://ns.another.im/mux/0#room']], ['guest-jids', ['1']]]))).toBe(false);
        expect(guestJidsOf({ features: [] })).toBe(false);
        expect(guestJidsOf(null)).toBe(false);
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
        expect(await refused).toEqual({ ok: false, knocked: false, error: 'Not authorized' });
        // A nick the server refuses is told apart beside the words, which are for the reader (libtacky 1.5.0 names a condition too).
        for (const [words, condition] of [['nick_not_accepted', 'bad-request'], ['Неверный адрес', 'jid-malformed']] as const) {
            const nick = m.join(ACC, 'pond@m', { nick: 'ann 🦆' });
            transport.fail('mux', 'join', words, { condition, type: 'modify' });
            expect(await nick).toMatchObject({ ok: false, knocked: false, nickRefused: true });
        }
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
        // The token's channels once the room's list is read.
        transport.answer('mux', 'channels', [
            { jid: 'pond@m', kind: 'text' },
            { jid: 'pond.photos@m', kind: 'text' },
        ]);
        await flush();
        const items = transport.calls('bookmarks', 'item').map(([a]) => a.jid);
        expect(items).toEqual(['pond@m', 'pond.photos@m']);
        expect(mux(store).can(ACC, 'pond@m', 'send')).toBe(true);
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

    it('reads a held list again that could not be read when it moved: libtacky tells of it once', async () => {
        const { transport, store } = await setup();
        const m = mux(store);
        const names = () => (m.channels(ACC, 'p@m') ?? []).map((c) => c.jid);
        const asked = () => transport.calls('mux', 'channels').length;
        names();
        transport.answer('mux', 'channels', [{ jid: 'p@m', kind: 'text' }]);
        await flush();
        transport.event('mux', 'ChannelsChanged', { acc: ACC, room: 'p@m', changed: ['p.dev@m'], removed: [] });
        transport.fail('mux', 'channels', 'The service did not answer');
        await flush();
        const was = asked();
        // Held and shown meanwhile, and not asked for at every redraw.
        expect([names(), names()]).toEqual([['p@m'], ['p@m']]);
        expect(asked()).toBe(was);
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        expect(names()).toEqual(['p@m']);
        expect(asked()).toBe(was + 1);
        transport.answer('mux', 'channels', [{ jid: 'p@m', kind: 'text', position: 0 }, { jid: 'p.dev@m', kind: 'text', position: 10 }]);
        await flush();
        expect(names()).toEqual(['p@m', 'p.dev@m']);
        expect(asked()).toBe(was + 1);
    });

    it('takes a failed read of a room or its channels as no answer: not asked at every redraw, again at the next connect', async () => {
        const { transport, store } = await setup();
        const m = mux(store);
        // Every answer draws again, and a draw asks what it lacks.
        const draw = () => void (m.room(ACC, 'p@m'), m.channels(ACC, 'p@m'));
        m.subscribe(draw);
        draw();
        transport.fail('mux', 'room', 'The service did not answer');
        transport.fail('mux', 'channels', 'The service did not answer');
        await flush();
        expect(transport.calls('mux', 'room')).toHaveLength(1);
        expect(transport.calls('mux', 'channels')).toHaveLength(1);
        expect(m.roomFailed(ACC, 'p@m')).toBe(true);
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        expect(transport.calls('mux', 'room')).toHaveLength(2);
        expect(transport.calls('mux', 'channels')).toHaveLength(2);
        transport.answer('mux', 'channels', [{ jid: 'p@m', kind: 'text' }]);
        transport.answer('mux', 'room', { jid: 'p@m', name: 'Project' });
        await flush();
        expect(m.channels(ACC, 'p@m')).toHaveLength(1);
        expect(m.room(ACC, 'p@m')?.name).toBe('Project');
        expect(m.roomFailed(ACC, 'p@m')).toBe(false);
    });

    it("draws a list's rooms without asking each room for its channels, and works the order out once (RV-PR138 M5)", async () => {
        const { transport, store } = await setup();
        const m = mux(store);
        const rows = [row({ jid: 'p@m', mux_room: 'p@m' }), row({ jid: 'p.dev@m', mux_room: 'p@m' })];
        m.flat(rows, () => ACC);
        m.flat(rows, () => ACC);
        expect(transport.calls('mux', 'channels')).toHaveLength(0);
        void m.refreshChannels(ACC, 'p@m');
        transport.answer('mux', 'channels', [{ jid: 'p@m', kind: 'text', position: 0 }, { jid: 'p.dev@m', kind: 'text', position: 10 }]);
        await flush();
        expect(m.order(ACC, 'p@m')).toBe(m.order(ACC, 'p@m'));
    });

    it("keeps the channels shown in the room's bookmark: shown at once, joined when text, put back when the write fails", async () => {
        const { transport, store } = await setup();
        const m = mux(store);
        expect(m.listed(ACC, 'p@m')).toEqual([]);
        transport.answer('bookmarks', 'get', [{ jid: 'p@m', name: 'Project', autojoin: true, nick: 'ann', listed: ['p.voice@m'] }]);
        await flush();
        expect(m.listed(ACC, 'P@m')).toEqual(['p.voice@m']);
        void m.refreshChannels(ACC, 'p@m');
        transport.answer('mux', 'channels', [{ jid: 'p@m', kind: 'text' }, { jid: 'p.dev@m', kind: 'text' }, { jid: 'p.voice@m', kind: 'voice', name: 'Voice' }]);
        await flush();
        const shown = m.setListed(ACC, 'p@m', 'p.dev@m', true);
        expect(m.listed(ACC, 'p@m')).toEqual(['p.voice@m', 'p.dev@m']);
        expect(transport.calls('bookmarks', 'set_listed').at(-1)![0]).toEqual({ acc: ACC, jid: 'p@m', channels: ['p.voice@m', 'p.dev@m'] });
        transport.answer('bookmarks', 'set_listed', '');
        expect(await shown).toBe('');
        // A text channel shown is joined, through its bookmark as any room.
        expect(transport.sent.some((f) => f[0] === 'bookmarks' && (f[1] === 'item' || f[1] === 'force_join') && (f[2] as { jid?: string }).jid === 'p.dev@m')).toBe(true);
        // The voice channel follows the room's row; the lobby is never listed.
        const out = m.flat([row({ jid: 'p@m', mux_room: 'p@m' })], () => ACC);
        expect(out.map((x) => (isVoiceRow(x) ? `voice ${x.jid}` : x.jid))).toEqual(['p@m', 'voice p.voice@m']);
        expect(await m.setListed(ACC, 'p@m', 'p@m', true)).toBe('');
        const hidden = m.setListed(ACC, 'p@m', 'p.voice@m', false);
        expect(m.listed(ACC, 'p@m')).toEqual(['p.dev@m']);
        transport.fail('bookmarks', 'set_listed', 'no bookmark');
        expect(await hidden).toBe('no bookmark');
        expect(m.listed(ACC, 'p@m')).toEqual(['p.voice@m', 'p.dev@m']);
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
/** The steady line over a chat's field, '' for none. */
function composerSays(view: HTMLElement): string {
    return view.shadowRoot!.querySelector('aim-composer')?.shadowRoot!.querySelector('.field-note')?.textContent?.trim() ?? '';
}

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
    it("draws the room as one row in Chats, its channels' unread on it and a chevron; the chevron's press opens its page beside the chat, the list staying", async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === 3);
        const el = await mount<AimChatList>('aim-chat-list', { store, acc: ACC, chats: store.state.chats });
        const off = store.subscribe(() => (el.chats = store.state.chats));
        const root = el.shadowRoot!;
        await waitUntil(() => !!root.querySelector(`li[data-jid="${MUX_ROOM}"] .badge`));
        const lobby = root.querySelector<HTMLElement>(`li[data-jid="${MUX_ROOM}"]`)!;
        expect(lobby.querySelector('.name')!.textContent).toBe('Another IM');
        // dev's two unread roll up onto the room's row, no channel under it, no fold: a chevron pointing to its page.
        expect(lobby.querySelector('.badge')!.textContent).toBe('2');
        expect(lobby.classList.contains('mux-head')).toBe(true);
        expect(root.querySelectorAll('li[data-jid$="@mux.another.im"]')).toHaveLength(1);
        expect(root.querySelector('.fold, li.set-in')).toBeNull();
        expect(lobby.querySelector('.go')).not.toBeNull();
        expect(lobby.querySelector('button.row')!.getAttribute('aria-expanded')).toBe('false');
        // The chevron's press opens no chat: the room's page, a panel of its own (views/mux-space.ts); the list stays the list.
        let opened: unknown = null;
        el.addEventListener('open-chat', (e) => (opened = (e as CustomEvent).detail));
        lobby.querySelector<HTMLButtonElement>('button.go-hit')!.click();
        expect(opened).toBeNull();
        expect(store.state.openChat).toBeFalsy();
        expect(mux(store).page).toEqual({ acc: ACC, jid: MUX_ROOM });
        expect([...store.ui.state.attached, ...store.ui.state.sheets].some((d) => d.kind === 'mux-space')).toBe(true);
        await el.updateComplete;
        expect(root.querySelector('header .back')).toBeNull();
        expect(root.querySelector(`li.mux-head[data-jid="${MUX_ROOM}"]`)).not.toBeNull();
        // The page: the lobby, then every channel by its own name, nothing of the rest of the list.
        const panel = await mount<AimMuxSpace>('aim-mux-space', { store, acc: ACC, jid: MUX_ROOM, inline: true });
        const proot = panel.shadowRoot!;
        await waitUntil(() => proot.querySelectorAll('ul.channels li[data-jid]').length >= 3);
        const lis = [...proot.querySelectorAll<HTMLElement>('ul.channels > li[data-jid]')];
        expect(lis[0]!.dataset.jid).toBe(MUX_ROOM);
        expect(lis[0]!.querySelector('.t1')!.textContent).toBe('Lobby');
        expect(lis.every((li) => li.dataset.jid!.endsWith('@mux.another.im'))).toBe(true);
        expect([...proot.querySelectorAll('ul.channels .t1')].every((n) => !n.textContent!.includes(' · '))).toBe(true);
        expect(proot.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Another IM');
        // A channel opened from the page opens as any chat; the page beside it stays.
        proot.querySelector<HTMLButtonElement>('ul.channels li[data-jid^="another.dev@"] button.row')!.click();
        await waitUntil(() => store.state.openChat.startsWith('another.dev@'));
        expect(mux(store).page).not.toBeNull();
        // Put away (its ✕, Esc): the list as it was.
        mux(store).openPage(ACC, null);
        expect(mux(store).page).toBeNull();
        off();
    });

    it('marks a channel made without encryption in the list, the header and the composer, and no other (libtacky 1.5)', async () => {
        localStorage.removeItem('aim.mux.unfolded');
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === 3);
        const dev = () => store.state.chats.find((c) => c.jid.startsWith('another.dev@'))!;
        const say = async (mux_encryption: string) => {
            backend.notify('mock', 'emit', { module: 'chatlist', name: 'Item', args: { acc: ACC, item: { ...dev(), mux_encryption } } as never });
            await waitUntil(() => dev().mux_encryption === mux_encryption);
        };
        const list = await mount<AimChatList>('aim-chat-list', { store, acc: ACC, chats: store.state.chats });
        const view = await mount<HTMLElement & { chat: ChatEntry; updateComplete: Promise<boolean> }>('aim-chat-view', { store, acc: ACC, chat: dev() });
        const row = () => list.shadowRoot!.querySelector(`li[data-jid^="another.dev@"]`);
        await waitUntil(() => !!list.shadowRoot!.querySelector(`li.mux-head[data-jid="${MUX_ROOM}"]`));
        list.shadowRoot!.querySelector<HTMLButtonElement>(`li.mux-head[data-jid="${MUX_ROOM}"] button.row`)!.click();
        const seen = async () => {
            list.chats = store.state.chats;
            view.chat = dev();
            await list.updateComplete;
            await view.updateComplete;
            await waitUntil(() => !!row());
            const lock = view.shadowRoot!.querySelector('.tool.lock');
            return [
                row()!.querySelector('.state.clear')?.getAttribute('title') ?? '',
                lock?.classList.contains('lock--off') ?? null,
                composerSays(view),
            ];
        };
        await say('none');
        expect(await seen()).toEqual(['Not end-to-end encrypted', true, 'Not end-to-end encrypted']);
        // Still there while writing.
        const box = view.shadowRoot!.querySelector('aim-composer')!;
        const field = box.shadowRoot!.querySelector('textarea, [contenteditable]') as HTMLTextAreaElement;
        field.value = 'hello';
        field.dispatchEvent(new Event('input', { bubbles: true }));
        await box.updateComplete;
        expect(composerSays(view)).toBe('Not end-to-end encrypted');
        await say('omemo');
        expect((await seen())[0]).toBe('');
        expect((await seen())[2]).toBe('');
    });

    it('offers one made without encryption that is not joined yet, marked, in the list, the space and the room page (libtacky 1.5)', async () => {
        localStorage.removeItem('aim.mux.unfolded');
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', { unjoined: ['another.dev@mux.another.im'] });
        await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === 2);
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        const ch = mux(store).channel(ACC, MUX_ROOM, 'another.dev@mux.another.im')!;
        Object.assign(ch, { requires: [CLEAR_NS], encryption: 'none' });
        const ghost = { mux_ghost: true, acc: ACC, room: MUX_ROOM, jid: ch.jid, name: 'dev', kind: 'text', requires: [CLEAR_NS] };
        expect(missingFeatures(store, ACC, ghost)).toEqual([]);
        const title = 'Not end-to-end encrypted';
        const space = await mount<AimMuxSpace>('aim-mux-space', { store, acc: ACC, jid: MUX_ROOM, inline: true });
        await waitUntil(() => !!space.shadowRoot!.querySelector('li.ghost[data-jid^="another.dev@"]'));
        const li = space.shadowRoot!.querySelector('li.ghost[data-jid^="another.dev@"]')!;
        expect(li.textContent).toContain('Not joined');
        expect(li.querySelector('.state.clear')?.getAttribute('title')).toBe(title);
        const page = await mount<AimMuxRoom>('aim-mux-room', { store, acc: ACC, jid: MUX_ROOM });
        const marked = () => [...page.shadowRoot!.querySelectorAll('[data-jid]')].filter((x) => x.querySelector('.state.clear')).map((x) => x.getAttribute('data-jid'));
        await waitUntil(() => !!page.shadowRoot!.querySelector('[data-jid^="another.dev@"]'));
        expect(marked()).toEqual([ch.jid]);
    });

    it("unfolds the space in the list on the row's press (the owner, 2026-12-17): its channels under it with their own badges, remembered on this device; again folds it", async () => {
        localStorage.removeItem('aim.mux.unfolded');
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === 3);
        const el = await mount<AimChatList>('aim-chat-list', { store, acc: ACC, chats: store.state.chats });
        const off = store.subscribe(() => (el.chats = store.state.chats));
        const root = el.shadowRoot!;
        await waitUntil(() => !!root.querySelector(`li.mux-head[data-jid="${MUX_ROOM}"] .badge`));
        const head = () => root.querySelector<HTMLElement>(`li.mux-head[data-jid="${MUX_ROOM}"]`)!;
        head().querySelector<HTMLButtonElement>('button.row')!.click();
        await el.updateComplete;
        // Unfolded: no chat, no page; the row says so, its own badge gives way to its channels'.
        expect(store.state.openChat).toBeFalsy();
        expect(mux(store).page).toBeNull();
        expect(head().querySelector('button.row')!.getAttribute('aria-expanded')).toBe('true');
        expect(head().querySelector('.badge')).toBeNull();
        const kids = [...root.querySelectorAll<HTMLElement>('ul.chats > li.mux-child')];
        expect(kids.length).toBeGreaterThanOrEqual(3);
        expect(kids[0]!.dataset.jid).toBe(MUX_ROOM);
        expect(kids[0]!.querySelector('.name')!.textContent).toBe('Lobby');
        const dev = kids.find((k) => k.dataset.jid!.startsWith('another.dev@'))!;
        expect(dev.querySelector('.name')!.textContent).toBe('dev');
        expect(dev.querySelector('.badge')!.textContent).toBe('2');
        // Right under the space's row, and remembered on this device.
        const lis = [...root.querySelectorAll('ul.chats > li')];
        expect(lis[lis.indexOf(head()) + 1]).toBe(kids[0]);
        expect(JSON.parse(localStorage.getItem('aim.mux.unfolded') ?? '[]')).toEqual(['ann@another.im another@mux.another.im']);
        // A channel's press opens its chat, the space staying unfolded.
        let opened: { jid?: string } | null = null;
        el.addEventListener('open-chat', (e) => (opened = (e as CustomEvent).detail));
        dev.querySelector<HTMLButtonElement>('button.row')!.click();
        expect(opened!.jid).toMatch(/^another\.dev@/);
        expect(mux(store).unfolded(ACC, MUX_ROOM)).toBe(true);
        // The arrow toward the chevron opens the page; the row's press again folds it.
        head().querySelector('button.row')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, composed: true }));
        expect(mux(store).page).toEqual({ acc: ACC, jid: MUX_ROOM });
        mux(store).openPage(ACC, null);
        head().querySelector<HTMLButtonElement>('button.row')!.click();
        await el.updateComplete;
        expect(root.querySelector('li.mux-child')).toBeNull();
        expect(head().querySelector('button.row')!.getAttribute('aria-expanded')).toBe('false');
        expect(head().querySelector('.badge')!.textContent).toBe('2');
        expect(localStorage.getItem('aim.mux.unfolded')).toBeNull();
        off();
    });

    it("puts the room's page away when its account is removed, not when another one is (RVK-4)", async () => {
        const transport = new MockTransport({ autoScript: false, accounts: [ACC, 'work@another.im'] });
        const backend = new Backend(transport, { timeoutMs: 4000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.some((c) => c.mux_room));
        mux(store).openPage(ACC, MUX_ROOM);
        expect(mux(store).page).toEqual({ acc: ACC, jid: MUX_ROOM });
        await backend.request('account', 'remove', { acc: 'work@another.im' });
        await waitUntil(() => !store.state.accounts.includes('work@another.im'));
        expect(mux(store).page).toEqual({ acc: ACC, jid: MUX_ROOM });
        await backend.request('account', 'remove', { acc: ACC });
        await waitUntil(() => mux(store).page === null);
        expect([...store.ui.state.attached, ...store.ui.state.sheets].some((d) => d.kind === 'mux-space')).toBe(false);
    });

    it("searches the room's channels alone on its page; Esc empties the field", async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === 3);
        const panel = await mount<AimMuxSpace>('aim-mux-space', { store, acc: ACC, jid: MUX_ROOM, inline: true });
        const root = panel.shadowRoot!;
        await waitUntil(() => root.querySelectorAll('ul.channels li[data-jid]').length >= 3);
        const input = root.querySelector<HTMLInputElement>('#channel-filter')!;
        const type = (v: string) => {
            input.value = v;
            input.dispatchEvent(new Event('input'));
        };
        type('e');
        await waitUntil(() => !root.querySelector('ul.channels li.cat'));
        const found = [...root.querySelectorAll<HTMLElement>('ul.channels > li')].map((li) => li.dataset.jid!);
        expect(found.length).toBeGreaterThan(0);
        expect(found.every((j) => j.endsWith('@mux.another.im'))).toBe(true);
        type('no such channel');
        await waitUntil(() => !root.querySelector('ul.channels > li'));
        expect(root.querySelector('.empty-note')?.textContent).toContain('Nothing found');
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await waitUntil(() => !!root.querySelector('ul.channels li.cat'));
        expect(input.value).toBe('');
    });

    it("offers New channel from the room's menu (its page's ⋯) to whoever may make channels, and puts the page away when the room is left", async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === 3);
        mux(store).openPage(ACC, MUX_ROOM);
        await waitUntil(() => mux(store).can(ACC, MUX_ROOM, 'manage-channels') === true);
        const panel = await mount<AimMuxSpace>('aim-mux-space', { store, acc: ACC, jid: MUX_ROOM, inline: true });
        const root = panel.shadowRoot!;
        await waitUntil(() => !!root.querySelector('li[data-action="add-channels"]'));
        const labels = () => store.ui.state.menu!.items.map((i) => i.label);
        root.querySelector<HTMLButtonElement>('button.room-menu')!.click();
        expect(labels()).toEqual(expect.arrayContaining(['Room info', 'Invite…', 'Invite link…', 'New channel…', 'Add to dock', 'Leave room']));
        // Invite… picks people from the roster, as a plain room's does.
        store.ui.state.menu!.items.find((i) => i.label === 'Invite…')!.run!();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'muc-invite', props: { acc: ACC, jid: MUX_ROOM, name: 'Another IM' } });
        store.ui.close();
        store.ui.closeMenu();
        root.querySelector<HTMLButtonElement>('button.room-menu')!.click();
        // New channel for the room: text, voice or stage (views/mux.ts).
        store.ui.state.menu!.items.find((i) => i.label === 'New channel…')!.run!();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'mux-channel-new', props: { acc: ACC, jid: MUX_ROOM } });
        store.ui.close();
        store.ui.closeMenu();
        // Without manage-channels: none in the menu, no Add channels, no category "+".
        const can = mux(store).can.bind(mux(store));
        mux(store).can = (a: string, j: string, p: string) => (p === 'manage-channels' ? false : can(a, j, p));
        const perms = mux(store).permissions;
        mux(store).permissions = () => ({ allow: [], deny: [] }) as never;
        panel.requestUpdate();
        await panel.updateComplete;
        expect(root.querySelector('li[data-action="add-channels"], li.cat:not(.dm-head) .add')).toBeNull();
        root.querySelector<HTMLButtonElement>('button.room-menu')!.click();
        expect(labels()).not.toContain('New channel…');
        mux(store).permissions = perms;
        // The room gone (its owner deleted it): the page with it.
        mux(store).can = can;
        expect(mux(store).page).not.toBeNull();
        expect(await mux(store).destroy(ACC, MUX_ROOM)).toBe('');
        expect(mux(store).page).toBeNull();
    });

    it("draws a channel not joined on the room's page as one dim line saying so, never the room's address", async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === 3);
        const chan = store.state.chats.find((c) => c.mux_room && !c.jid.startsWith(MUX_ROOM))!;
        Object.assign(chan, { room_state: 'idle', autojoin: false, last_message: undefined, unread: 0, unread_mentions: 0 });
        const panel = await mount<AimMuxSpace>('aim-mux-space', { store, acc: ACC, jid: MUX_ROOM, inline: true });
        const root = panel.shadowRoot!;
        await waitUntil(() => !!root.querySelector(`li[data-jid="${chan.jid}"]`));
        const row = root.querySelector(`li[data-jid="${chan.jid}"] button.row`)!;
        expect(row.classList.contains('unjoined')).toBe(true);
        expect(row.querySelector('.t2')!.textContent).toBe('Not joined');
        expect(row.querySelector('aim-avatar')).toBeNull();
        expect(row.textContent).not.toContain('@');
    });

    it("drops a channel's rolled-up unread from the room's row once it is read elsewhere, the row following live", async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === 3);
        const el = await mount<AimChatList>('aim-chat-list', { store, acc: ACC, chats: store.state.chats });
        // The shell's part: every change of the store's rows is the list's.
        const off = store.subscribe(() => (el.chats = store.state.chats));
        const root = el.shadowRoot!;
        const badge = () => root.querySelector(`li[data-jid="${MUX_ROOM}"] .badge`)?.textContent ?? '';
        await waitUntil(() => badge() === '2');
        // dev read on another device (or opened from the room page): libtacky's row for it says 0.
        const dev = store.state.chats.find((c) => c.jid.startsWith('another.dev@'))!;
        backend.notify('chats', 'show', { acc: ACC, jid: dev.jid });
        backend.notify('chats', 'view', { acc: ACC, jid: dev.jid });
        await waitUntil(() => store.state.chats.find((c) => c.jid === dev.jid)!.unread === 0);
        await waitUntil(() => badge() === '');
        expect(root.querySelector(`li[data-jid="${MUX_ROOM}"]`)!.getAttribute('data-unread')).toBe('0');
        off();
    });

    it("drops a channel's rolled-up unread once it is read from the room page: the channel opened there and shown", async () => {
        const { backend, store } = await world();
        await import('../src/views/chat-view.js');
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === 3);
        const el = await mount<AimChatList>('aim-chat-list', { store, acc: ACC, chats: store.state.chats });
        const off = store.subscribe(() => (el.chats = store.state.chats));
        const root = el.shadowRoot!;
        const badge = () => root.querySelector(`li[data-jid="${MUX_ROOM}"] .badge`)?.textContent ?? '';
        await waitUntil(() => badge() === '2');
        // The chat pane, as the shell draws it: the open chat's view.
        const view = document.createElement('aim-chat-view') as HTMLElement & { store: Store; acc: string; chat: ChatEntry | null; messages: unknown };
        const draw = () => {
            const s = store.state;
            view.acc = s.activeAccount;
            view.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
            view.messages = s.messages;
        };
        view.store = store;
        draw();
        const offView = store.subscribe(draw);
        document.body.appendChild(view);
        const page = await mount<AimMuxRoom>('aim-mux-room', { store, acc: ACC, jid: MUX_ROOM });
        const proot = page.shadowRoot!;
        await waitUntil(() => !!proot.querySelector('.channels li[data-jid="another.dev@mux.another.im"] button.pick'));
        proot.querySelector<HTMLButtonElement>('.channels li[data-jid="another.dev@mux.another.im"] button.pick')!.click();
        await waitUntil(() => store.state.openChat.startsWith('another.dev@'));
        await waitUntil(() => badge() === '');
        offView();
        off();
    });

    it('names the lobby Lobby on the room page, as the chat list does, not by its channel name (issue #251, P5-11)', async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === 3);
        const page = await mount<AimMuxRoom>('aim-mux-room', { store, acc: ACC, jid: MUX_ROOM });
        const proot = page.shadowRoot!;
        await waitUntil(() => !!proot.querySelector(`.channels li[data-jid="${MUX_ROOM}"] .l1`));
        expect(proot.querySelector(`.channels li[data-jid="${MUX_ROOM}"] .l1`)!.textContent!.trim()).toBe('Lobby');
        expect(proot.querySelector('.channels li[data-jid="another.dev@mux.another.im"] .l1')!.textContent!.trim()).toBe('dev');
    });

    it("shows a channel the room page's menu designates as a row of its own, Channel · Room, and stops on the second press", async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === 3);
        const page = await mount<AimMuxRoom>('aim-mux-room', { store, acc: ACC, jid: MUX_ROOM });
        const proot = page.shadowRoot!;
        await waitUntil(() => !!proot.querySelector('.channels li[data-jid="another.dev@mux.another.im"] .channel-more'));
        // The lobby is the room's row already: no menu of its own.
        expect(proot.querySelector(`.channels li[data-jid="${MUX_ROOM}"] .channel-more`)).toBeNull();
        const press = () => proot.querySelector<HTMLButtonElement>('.channels li[data-jid="another.dev@mux.another.im"] .channel-more')!.click();
        press();
        let item = store.ui.state.menu!.items.find((i) => i.label === 'Show in chat list')!;
        expect(item).toMatchObject({ checked: false, toggle: true });
        item.run();
        const el = await mount<AimChatList>('aim-chat-list', { store, acc: ACC, chats: store.state.chats });
        const root = el.shadowRoot!;
        await waitUntil(() => {
            el.chats = store.state.chats;
            return !!root.querySelector('li[data-jid="another.dev@mux.another.im"]');
        });
        expect(root.querySelector('li[data-jid="another.dev@mux.another.im"] .name')!.textContent).toBe('dev');
        expect(root.querySelector('li[data-jid="another.dev@mux.another.im"] .room-chip')!.textContent!.trim()).toBe('Another IM');
        // Its unread are its own row's now, no longer the room's.
        expect(root.querySelector(`li[data-jid="${MUX_ROOM}"] .badge`)).toBeNull();
        press();
        item = store.ui.state.menu!.items.find((i) => i.label === 'Show in chat list')!;
        expect(item.checked).toBe(true);
        item.run();
        await waitUntil(() => {
            el.chats = store.state.chats;
            return !root.querySelector('li[data-jid="another.dev@mux.another.im"]');
        });
    });

    it('shows a designated voice channel as a row, Voice · Room, that joins its call', async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', { listed: ['another.voice@mux.another.im'] });
        await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === 3);
        void mux(store).refreshChannels(ACC, MUX_ROOM);
        const el = await mount<AimChatList>('aim-chat-list', { store, acc: ACC, chats: store.state.chats });
        const root = el.shadowRoot!;
        await waitUntil(() => {
            el.chats = store.state.chats;
            return !!root.querySelector('li.mux-voice');
        });
        const v = root.querySelector<HTMLElement>('li.mux-voice')!;
        expect(v.querySelector('.name')!.textContent).toBe('Voice');
        expect(v.querySelector('.room-chip')!.textContent!.trim()).toBe('Another IM');
        // Right after the room's row.
        const lis = [...root.querySelectorAll('ul.chats > li')];
        expect(lis[lis.indexOf(v) - 1]!.getAttribute('data-jid')).toBe(MUX_ROOM);
    });

    it("opens the room page from a channel's title", async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.some((c) => c.jid === MUX_ROOM || c.jid === `${MUX_ROOM}?join`));
        const chat = store.state.chats.find((c) => c.mux_room && c.jid.startsWith(MUX_ROOM))!;
        await import('../src/views/chat-view.js');
        const view = await mount<HTMLElement & { updateComplete: Promise<boolean> }>('aim-chat-view', { store, acc: ACC, chat });
        await waitUntil(() => !!view.shadowRoot!.querySelector('button.who-button'));
        view.shadowRoot!.querySelector<HTMLButtonElement>('button.who-button')!.click();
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
        expect([...root.querySelectorAll('.channels li.text .l1')].map((n) => n.textContent)).toEqual(['Lobby', 'dev', 'releases']);
        // Voice channels are no "Later" any more: each one a row of its own (test/muxvoice.test.ts has the rest).
        expect(root.querySelector('.channels li.later')).toBeNull();
        expect([...root.querySelectorAll('.channels li.voice')].map((n) => n.getAttribute('data-jid'))).toEqual(['another.voice@mux.another.im', 'another.stage@mux.another.im']);
        for (const cls of ['new-channel', 'invite', 'invite-link', 'settings', 'hats']) expect(root.querySelector(`.actions .${cls}`), cls).not.toBeNull();
        // Invite… is a plain room's: the contacts picker, several people at once.
        root.querySelector<HTMLButtonElement>('.actions .invite')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'muc-invite', props: { acc: ACC, jid: MUX_ROOM, name: 'Another IM' } });
        store.ui.close();
        // The only owner has no Leave, but a way out: Delete room… (RV-PR138 L6).
        expect(root.querySelector('.actions .leave')).toBeNull();
        expect(root.querySelector('.actions .destroy')!.textContent!.trim()).toBe('Delete room…');
        root.querySelector<HTMLButtonElement>('li[data-jid="another.releases@mux.another.im"] .access')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'mux-access', props: { channel: 'another.releases@mux.another.im' } });
    });

    it("says an OMEMO channel's encryption as libtacky's room status has it (FR13 A3)", async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.some((c) => c.mux_room));
        const ch = 'another.releases@mux.another.im';
        const el = await mount<AimMuxAccess>('aim-mux-access', { store, acc: ACC, jid: MUX_ROOM, channel: ch, channelName: 'releases', close: () => undefined });
        const root = el.shadowRoot!;
        const said = (enabled: boolean) =>
            backend.notify('mock', 'emit', { module: 'omemo', name: 'RoomStatus', args: { acc: ACC, jid: ch, status: { jid: ch, eligible: enabled, enabled, reasons: [], members: [], channel: true } } });
        said(false);
        await waitUntil(() => !!root.querySelector('.omemo-off'));
        expect(root.querySelector('.omemo-off')!.textContent!.trim()).toBe('Not end-to-end encrypted');
        said(true);
        await waitUntil(() => !!root.querySelector('.omemo-on'));
        expect(root.querySelector('.omemo-on')!.textContent!.trim()).toBe('Encrypted with OMEMO');
    });

    it("tells the channel's manager when its guests see the members' addresses: the access sheet and the channel's settings, not the lobby", async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === 3);
        const LINE = "Guests can see members' addresses here";
        const dev = 'another.dev@mux.another.im';
        const access = await mount<AimMuxAccess>('aim-mux-access', { store, acc: ACC, jid: MUX_ROOM, channel: dev, channelName: 'dev', close: () => undefined });
        await waitUntil(() => !!access.shadowRoot!.querySelector('.guest-jids'));
        expect(access.shadowRoot!.querySelector('.guest-jids')!.textContent!.trim()).toBe(LINE);
        expect(mux(store).guestJids(ACC, dev)).toBe(true);
        // The lobby: no OMEMO chat, guest-jids 0, no line.
        const lobby = await mount<AimMuxAccess>('aim-mux-access', { store, acc: ACC, jid: MUX_ROOM, channel: MUX_ROOM, channelName: 'general', close: () => undefined });
        await mux(store).refreshGuestJids(ACC, MUX_ROOM);
        await lobby.updateComplete;
        expect(lobby.shadowRoot!.querySelector('.guest-jids')).toBeNull();
        // The channel's own settings (its room configuration): the same line, in Who can join.
        const settings = await mount<AimRoomSettings>('aim-room-settings', { store, acc: ACC, jid: dev });
        await waitUntil(() => !!settings.shadowRoot!.querySelector('.guest-jids'));
        expect(settings.shadowRoot!.querySelector('.cfg-access .guest-jids')!.textContent!.trim()).toBe(LINE);
        // A room that is no MUX channel never asks.
        const plain = await mount<AimRoomSettings>('aim-room-settings', { store, acc: ACC, jid: 'tacky@conference.another.im' });
        await waitUntil(() => !!plain.shadowRoot!.querySelector('form#room-settings'));
        expect(plain.shadowRoot!.querySelector('.guest-jids')).toBeNull();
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
        // Its lobby is joined as any room, and so is every text channel it was made with (lane MW).
        await waitUntil(() => store.state.chats.some((c) => c.jid.replace(/\?join$/, '') === room && c.mux_room === room));
        const texts = mux(store).channels(ACC, room)!.filter((c) => c.kind !== 'voice' && c.jid !== room).map((c) => c.jid.toLowerCase());
        expect(texts.length).toBe(2);
        await waitUntil(() => texts.every((j) => store.state.chats.some((c) => c.jid.replace(/\?join$/, '').toLowerCase() === j)));
        // No workspace made for it (the user, 2026-11-27: workspaces are the user's alone).
        expect(workspaces(store).list.some((w) => w.room?.jid === room)).toBe(false);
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

describe('inviting people into a MUX room (the user, 2026-12-03: "as in a MUC")', () => {
    it("picks several contacts, leaves out the room's members, and sends each a direct invitation with the room's token", async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.some((c) => c.mux_room));
        const m = mux(store);
        await m.refreshChannels(ACC, MUX_ROOM);
        await m.refreshMembers(ACC, MUX_ROOM);
        await waitUntil(() => !!m.members(ACC, MUX_ROOM)?.list.length);
        const notify = vi.spyOn(backend, 'notify');
        const el = await mount<HTMLElement & { updateComplete: Promise<boolean> }>('aim-chat-picker', { store, acc: ACC, mode: 'invite', room: MUX_ROOM, roomName: 'Another IM' });
        const root = el.shadowRoot!;
        const jids = () => [...root.querySelectorAll<HTMLButtonElement>('.picker-row')].map((r) => r.dataset.jid);
        await waitUntil(() => jids().includes(TELEGRAM_PEER));
        // Pavel is in the lobby, Mira a member who is not: neither is offered.
        expect(jids()).not.toContain('pavel@another.im');
        expect(jids()).not.toContain('mira@example.org');
        root.querySelector<HTMLButtonElement>(`.picker-row[data-jid="${TELEGRAM_PEER}"]`)!.click();
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('.picker-action')!.click();
        await waitUntil(() => notify.mock.calls.some(([mod, f]) => mod === 'muc' && f === 'direct_invite'));
        const sent = notify.mock.calls.filter(([mod, f]) => mod === 'muc' && (f === 'direct_invite' || f === 'invite')).map(([, f, a]) => [f, a]);
        // One direct invitation (libtacky puts a single-use token of the room in it), nothing through the room.
        expect(sent).toEqual([['direct_invite', expect.objectContaining({ acc: ACC, jid: MUX_ROOM, to: TELEGRAM_PEER })]]);
        el.remove();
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
        expect(box.querySelector('.mux-card .l2')!.textContent).toBe("This channel's room");
        box.querySelector<HTMLButtonElement>('.mux-open')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'mux-room', props: { acc: ACC, jid: MUX_ROOM } });
        expect(muxRoomCard(store, ACC, row({ jid: 'tcl@conference.x' }))).toBe(nothing);
    });
});

describe('the keys that step through the list (RV-PR138 M6)', () => {
    it("open the rows as drawn: the room's lobby, a designated channel, never a channel left out", async () => {
        const { backend, store } = await world();
        const { chatKeys } = await import('../src/state/keys.js');
        const { chatActions } = await import('../src/state/chat-actions.js');
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === 3);
        const m = mux(store);
        const listed = () =>
            m
                .flat(chatActions(store).visible(store.state.chats), () => ACC)
                .filter((x): x is ChatEntry => !isVoiceRow(x) && !isGhost(x))
                .map((c) => c.jid.replace(/\?join$/, ''));
        const keys = chatKeys(store);
        expect(listed().filter((j) => j.endsWith('@mux.another.im'))).toEqual([MUX_ROOM]);
        for (let i = 0; i < 9; i++) {
            if (!keys.openNth(i)) break;
            await waitUntil(() => !!store.state.openChat);
            expect(store.state.openChat.replace(/\?join$/, '')).not.toMatch(/^another\.(dev|releases)@/);
        }
        await m.setListed(ACC, MUX_ROOM, 'another.releases@mux.another.im', true);
        await waitUntil(() => listed().includes('another.releases@mux.another.im'));
        expect(keys.openNth(listed().indexOf('another.releases@mux.another.im'))).toBe(true);
        await waitUntil(() => store.state.openChat.replace(/\?join$/, '') === 'another.releases@mux.another.im');
    });
});

describe("a workspace's category rules (a support desk)", () => {
    it('joins the tickets under the rule\'s categories, shows them as rows of their own in that workspace alone, and lets one moved to Archive leave it live', async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_desk', {});
        await waitUntil(() => store.state.chats.some((c) => c.jid.startsWith(MUX_DESK)));
        const m = mux(store);
        const desk = await tags(store).save({ name: 'Desk', filter: { room_categories: [{ acc: ACC, room: MUX_DESK, categories: ['New', 'In progress'] }], color: 'teal' } as TagFilter });
        workspaces(store).select(desk.id);
        // The two open tickets are joined by the rule; the archived one is not.
        const ticket = (n: string) => store.state.chats.find((c) => c.jid.replace(/\?join$/, '') === `desk.t${n}@mux.another.im`);
        await waitUntil(() => !!ticket('101') && !!ticket('102'));
        expect(ticket('103')).toBeUndefined();
        const shown = () =>
            m
                .flat(chatActions(store).workspaceRows(store.state.chats, ACC), (c) => chatAcc(c, ACC))
                .map((x) => (isVoiceRow(x) ? `voice ${x.jid}` : x.jid.replace(/\?join$/, '')));
        await waitUntil(() => shown().length === 2);
        expect(shown().sort()).toEqual(['desk.t101@mux.another.im', 'desk.t102@mux.another.im']);
        // Default keeps the room one row: the tickets fold into it there.
        workspaces(store).select(DEFAULT_WORKSPACE);
        expect(shown().filter((j) => j.startsWith('desk'))).toEqual([MUX_DESK]);
        // A ticket moved to Archive leaves the desk's list as its row learns its category.
        workspaces(store).select(desk.id);
        backend.notify('mock', 'mux_desk', { move: 'desk.t101@mux.another.im', category: 'Archive' });
        await waitUntil(() => shown().length === 1);
        expect(shown()).toEqual(['desk.t102@mux.another.im']);
        // A ticket moved into New comes in, joined first.
        backend.notify('mock', 'mux_desk', { move: 'desk.t103@mux.another.im', category: 'New' });
        await waitUntil(() => shown().length === 2);
        expect(shown().sort()).toEqual(['desk.t102@mux.another.im', 'desk.t103@mux.another.im']);
    });

    it('takes no channel of a room we left, or were put out of, back in (libtacky #136, #143)', async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_desk', {});
        await waitUntil(() => store.state.chats.some((c) => c.jid.startsWith(MUX_DESK)));
        const m = mux(store);
        await m.refreshChannels(ACC, MUX_DESK);
        // Told before the rule is there: none of its channels was joined by it.
        backend.notify('mock', 'emit', { module: 'mux', name: 'Left', args: { acc: ACC, room: MUX_DESK, reason: 'removed' } });
        await waitUntil(() => !m.member(ACC, MUX_DESK));
        const join = vi.spyOn(chatActions(store), 'joinRoom');
        await tags(store).save({ name: 'Desk', filter: { room_categories: [{ acc: ACC, room: MUX_DESK, categories: ['New', 'In progress'] }], color: 'teal' } as TagFilter });
        await new Promise((r) => setTimeout(r, 600));
        expect(join.mock.calls).toEqual([]);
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
