// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MUX_ROOM } from '../src/protocol/mock/mux.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { channelOrder, channelsByCategory, isCategoryHead, isGhost, nestRooms, type ListItem, type MuxChannel } from '../src/protocol/mux.js';
import { groupable } from '../src/views/chat-groups.js';
import type { TagFilter } from '../src/protocol/generated/api.js';
import { chatActions } from '../src/state/chat-actions.js';
import { chatlistView, underTab } from '../src/state/chatlist-view.js';
import { mux } from '../src/state/mux.js';
import { tags } from '../src/state/tags.js';
import { workspaces } from '../src/state/workspaces.js';
import { Store } from '../src/state/store.js';
import '../src/views/features.js';
import '../src/views/chat-list.js';
import '../src/views/mux-lobby.js';
import type { AimChatList } from '../src/views/chat-list.js';
import { waitUntil } from './timing.js';

/*
 * Lane CG (round-notes/nb/CG-DESIGN.md): a MUX room's categories are
 * groups where the list is that room alone (a workspace of one MUX room,
 * drawn flat): the groups' bar has a tab per category, one with a group of
 * the same name, and no Groups tab; anywhere else the bar is the personal
 * groups' alone. A category's heading in the lobby panel sets our level for
 * all its channels at once, and a manager renames it or moves a channel.
 */

const ACC = 'ann@another.im';
const DEV = 'another.dev@mux.another.im';
const RELEASES = 'another.releases@mux.another.im';

async function world() {
    const transport = new MockTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 4000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await waitUntil(() => tags(store).loaded && tags(store).enabledCurrent);
    backend.notify('mock', 'mux_room', {});
    await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === 3);
    mux(store).channels(ACC, MUX_ROOM);
    await waitUntil(() => !!mux(store).channels(ACC, MUX_ROOM));
    return { backend, store };
}

async function made(store: Store, name: string, filter: TagFilter) {
    const w = await tags(store).save({ name, filter: { symbol: '◆', ...filter } });
    await waitUntil(() => workspaces(store).list.some((x) => x.id === w.id) && workspaces(store).enabled);
    return workspaces(store).list.find((x) => x.id === w.id)!;
}

async function roomList(store: Store) {
    const w = await made(store, 'Our room', { chats: [MUX_ROOM] });
    workspaces(store).select(w.id);
    await waitUntil(() => !!chatActions(store).viewRoom());
    return w;
}

const rowsNow = (store: Store) => chatActions(store).workspaceRows(store.state.chats, ACC);
const ids = (store: Store) => chatlistView(store).tabs(rowsNow(store)).map((x) => x.id);
const chan = (store: Store, jid: string) => store.state.chats.find((c) => c.groupchat && c.jid.toLowerCase().startsWith(jid))!;

const cleanups: Array<() => void> = [];
afterEach(() => {
    for (const c of cleanups.splice(0)) c();
    document.body.innerHTML = '';
});

describe("a MUX room's categories as groups", () => {
    it("are the bar's tabs in the room's own workspace, with no Groups tab, and narrow to their channels", async () => {
        const { store } = await world();
        await roomList(store);
        expect(chatlistView(store).oneRoom()).toBe(`${ACC} ${MUX_ROOM}`);
        await waitUntil(() => ids(store).includes('g:Voice'));
        expect(ids(store)).toEqual(['all', 'g:Text', 'g:Voice']);
        chatlistView(store).select('g:Text');
        const text = chatActions(store).chats(store.state.chats, ACC);
        expect(text.map((c) => c.jid.split('?')[0]).sort()).toEqual([DEV, RELEASES, MUX_ROOM].sort());
        chatlistView(store).select('g:Voice');
        expect(chatActions(store).chats(store.state.chats, ACC)).toEqual([]);
        chatlistView(store).select('all');
    });

    it('stay inside the room anywhere else: Chats has no category tab', async () => {
        const { store } = await world();
        expect(chatlistView(store).oneRoom()).toBe('');
        expect(ids(store).some((id) => id === 'g:Text' || id === 'g:Voice')).toBe(false);
        expect(ids(store)).toContain('groups');
        // A channel is under a category's tab only while the list is its room's.
        expect(underTab('g:Text', chan(store, DEV))).toBe(false);
        expect(underTab('g:Text', chan(store, DEV), true)).toBe(true);
    });

    it('are one tab with a personal group of the same name; a personal group is a tab beside them', async () => {
        const { store } = await world();
        await roomList(store);
        await waitUntil(() => ids(store).includes('g:Voice'));
        const rows: ChatEntry[] = rowsNow(store).map((c) => (c.jid.toLowerCase().startsWith(DEV) ? { ...c, groups: ['Text', 'Work'] } : c));
        const tabs = chatlistView(store).tabs(rows).map((x) => x.id);
        expect(tabs).toEqual(['all', 'g:Text', 'g:Voice', 'g:Work']);
        expect(rows.filter((r) => underTab('g:Work', r, true)).map((r) => r.jid.split('?')[0])).toEqual([DEV]);
    });

    it("draw only the tab's own never-joined channels in the flat list", async () => {
        const { store } = await world();
        await roomList(store);
        await waitUntil(() => ids(store).includes('g:Voice'));
        const el = document.createElement('aim-chat-list') as AimChatList;
        Object.assign(el, { store, acc: ACC, chats: store.state.chats });
        document.body.appendChild(el);
        cleanups.push(store.subscribe(() => (el.chats = store.state.chats)), chatlistView(store).subscribe(() => el.requestUpdate()));
        const root = el.shadowRoot!;
        chatlistView(store).select('g:Voice');
        await waitUntil(() => {
            el.requestUpdate();
            return root.querySelectorAll('ul.chats > li.mux-ghost').length === 2;
        });
        expect(root.querySelectorAll('ul.chats > li:not(.mux-ghost)[data-jid$="@mux.another.im"]').length).toBe(0);
        chatlistView(store).select('g:Text');
        await waitUntil(() => {
            el.requestUpdate();
            return root.querySelectorAll('ul.chats > li[data-jid$="@mux.another.im"]').length === 3;
        });
        expect(root.querySelectorAll('ul.chats > li.mux-ghost').length).toBe(0);
        chatlistView(store).select('all');
    });

    it("follow a manager's move of a channel, and a rename of the category", async () => {
        const { store } = await world();
        await roomList(store);
        await waitUntil(() => ids(store).includes('g:Voice'));
        expect(await mux(store).setCategory(ACC, MUX_ROOM, [RELEASES], 'News')).toBe('');
        await waitUntil(() => chan(store, RELEASES).mux_category === 'News' && ids(store).includes('g:News'));
        expect(underTab('g:News', chan(store, RELEASES), true)).toBe(true);
        expect(underTab('g:Text', chan(store, RELEASES), true)).toBe(false);
        // Renamed: every channel under it moves.
        expect(await mux(store).setCategory(ACC, MUX_ROOM, [RELEASES], 'Updates')).toBe('');
        await waitUntil(() => ids(store).includes('g:Updates') && !ids(store).includes('g:News'));
    });

    it("set our level for every text channel of a category at once, and hand them back to the room's rules", async () => {
        const { store } = await world();
        const m = mux(store);
        expect(m.categoryChannels(ACC, MUX_ROOM, 'Text').map((c) => c.jid)).toEqual([MUX_ROOM, DEV, RELEASES]);
        // Voice channels have no level to choose (mux-0 §8.2: not reached).
        expect(m.categoryChannels(ACC, MUX_ROOM, 'Voice')).toEqual([]);
        expect(await m.setCategoryLevel(ACC, MUX_ROOM, 'Text', 'mentions')).toBe('');
        for (const j of [MUX_ROOM, DEV, RELEASES]) expect(m.subscriptionOf(ACC, MUX_ROOM, j)?.level).toBe('mentions');
        expect(await m.setCategoryLevel(ACC, MUX_ROOM, 'Text', 'default')).toBe('');
        for (const j of [DEV, RELEASES]) expect(m.subscriptionOf(ACC, MUX_ROOM, j)?.origin ?? 'default').not.toBe('explicit');
    });

    it("put a menu on a category's heading in the lobby panel: the levels, and Rename… for a manager", async () => {
        const { store } = await world();
        const el = document.createElement('aim-mux-lobby') as HTMLElement & { store: Store; acc: string; jid: string; inline: boolean };
        Object.assign(el, { store, acc: ACC, jid: MUX_ROOM, inline: true });
        document.body.appendChild(el);
        cleanups.push(mux(store).subscribe(() => (el as unknown as { requestUpdate(): void }).requestUpdate()));
        const root = el.shadowRoot!;
        await waitUntil(() => !!root.querySelector('li.cat.menu[data-category="Text"]') && !!mux(store).permissions(ACC, MUX_ROOM));
        let menu: { title?: string; items: Array<{ label: string; checked?: boolean }> } | null = null;
        const was = store.ui.menu.bind(store.ui);
        store.ui.menu = ((o: typeof menu) => void (menu = o)) as typeof store.ui.menu;
        cleanups.push(() => (store.ui.menu = was));
        root.querySelector<HTMLElement>('li.cat.menu[data-category="Text"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, clientX: 5, clientY: 5 }));
        expect(menu!.title).toBe('Text');
        const labels = menu!.items.map((i) => i.label);
        expect(labels).toEqual(expect.arrayContaining(['All messages', 'Mentions', 'Nothing', 'Rename…']));
        // A channel's own menu there: Category… (the account owns the room).
        menu = null;
        root.querySelector<HTMLElement>(`li[data-jid="${DEV}"]`)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, clientX: 5, clientY: 5 }));
        expect(menu!.items.map((i) => i.label)).toEqual(['Category…']);
    });
});

describe("an unfolded room's category headings in the nested list", () => {
    const row = (over: Partial<ChatEntry> & Pick<ChatEntry, 'jid'>): ChatEntry => ({ groupchat: true, autojoin: true, last_activity: 1, unread: 0, unread_mentions: 0, approved: true, groups: [], ...over });
    const rows = () => [row({ jid: 'a@x', groupchat: false }), row({ jid: 'p@m', mux_room: 'p@m' }), row({ jid: 'p.dev@m', mux_room: 'p@m', mux_category: 'Text' })];
    const opts = (chans: MuxChannel[], open = true) => ({
        acc: () => ACC,
        listed: () => [],
        channels: () => chans,
        open: () => open,
        ghosts: true,
        live: () => null,
    });
    const ids = (out: ListItem[]) => out.map((x) => (isCategoryHead(x) ? `# ${x.name}` : isGhost(x) ? `ghost ${x.jid}` : (x as ChatEntry).jid));
    const two: MuxChannel[] = [
        { jid: 'p@m', name: 'general', position: 0, category: 'Text' },
        { jid: 'p.dev@m', name: 'dev', position: 10, category: 'Text' },
        { jid: 'p.news@m', name: 'news', position: 20, category: 'Text' },
        { jid: 'p.voice@m', name: 'Voice', kind: 'voice', position: 30, category: 'Voice' },
    ];

    it('puts a heading before each category of a room that has more than one', () => {
        expect(ids(nestRooms(rows(), opts(two)))).toEqual(['a@x', 'p@m', '# Text', 'p.dev@m', 'ghost p.news@m', '# Voice', 'ghost p.voice@m']);
    });

    it('puts none in a room of one category, nor under a folded room', () => {
        const one = two.map((c) => ({ ...c, category: 'Text' }));
        expect(ids(nestRooms(rows(), opts(one))).some((x) => x.startsWith('# '))).toBe(false);
        expect(ids(nestRooms(rows(), opts(two, false)))).toEqual(['a@x', 'p@m']);
    });
});

describe("an MLS channel's groups", () => {
    it('may be set though it has no bookmark (libtacky keeps them in the private list)', () => {
        const base = { groupchat: true, autojoin: false, last_activity: 1, unread: 0, unread_mentions: 0, approved: true, groups: [] } as unknown as ChatEntry;
        expect(groupable(ACC, { ...base, jid: 'p.secret@m?join', source: 'free', mux_mls: true })).toBe(true);
        expect(groupable(ACC, { ...base, jid: 'r@conference.x?join', source: 'free' })).toBe(false);
        expect(groupable(ACC, { ...base, jid: 'r@conference.x?join', source: 'bookmarks' })).toBe(true);
    });
});

describe("a channel in no category (interop #57, `category=''`)", () => {
    const ch = (jid: string, category: string, position: number): MuxChannel => ({ jid: `${jid}@mux.another.im`, name: jid, category, position }) as MuxChannel;
    // As the service lists the community template with "notes" made after it.
    const listed = [ch('general', 'Text', 0), ch('lounge', 'Voice', 1), ch('mod-log', 'Moderation', 2), ch('notes', '', 3), ch('secret', '', 4)];

    it('comes first in the room order, under no heading, never after the last category', () => {
        expect(channelOrder(listed).map((c) => c.name)).toEqual(['notes', 'secret', 'general', 'lounge', 'mod-log']);
    });

    it('is its own group ahead of the categories, and a category spread out is one group', () => {
        const groups = channelsByCategory([...listed, ch('rules', 'Text', 5)]);
        expect(groups.map(([cat, l]) => [cat, l.map((c) => c.name)])).toEqual([
            ['', ['notes', 'secret']],
            ['Text', ['general', 'rules']],
            ['Voice', ['lounge']],
            ['Moderation', ['mod-log']],
        ]);
        expect(channelsByCategory([ch('general', 'Text', 0)]).map(([cat]) => cat)).toEqual(['Text']);
    });
});
