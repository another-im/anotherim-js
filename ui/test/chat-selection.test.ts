// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { TagFilter } from '../src/state/tag-filter.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { chatKey, type ChatEntry } from '../src/protocol/model.js';
import { ChatSelection, chatSelection } from '../src/state/chat-selection.js';
import { chatActions } from '../src/state/chat-actions.js';
import { Store } from '../src/state/store.js';
import { tags } from '../src/state/tags.js';
import type { MenuItem } from '../src/state/ui.js';
import { holdsAll, withChats } from '../src/state/workspace-membership.js';
import { workspaces } from '../src/state/workspaces.js';
import { batchItems, closeMany, deleteMany, exitEntry, removeEntry, rowKind, workspaceMenu, type Target } from '../src/views/chat-batch.js';
import { menuItems } from '../src/views/menus.js';
import { remove } from '../src/views/contacts.js';
import '../src/views/features.js';
import '../src/views/overlays.js';
import '../src/views/chat-list.js';
import type { AimChatList } from '../src/views/chat-list.js';
import type { AimWorkspaceEditorSheet } from '../src/views/workspace-editor-sheet.js';
import { waitUntil } from './timing.js';

/*
 * The chat list's menus reworked and its selection mode (the user,
 * 2026-11-27: "Move to workspace… with New workspace in it", "multi-select
 * in the chat list -- Ctrl(/Shift)-click on desktop, Select from the context
 * menu on Android -- to move many contacts to a group or a workspace,
 * delete them, close them", "deleting a bookmark should also close the
 * chat", "too many close buttons").
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const MIRA = 'mira@example.org';
const NADIA = 'nadia@example.org';
const ROOM = 'tacky@conference.another.im';

const settle = () => new Promise((r) => setTimeout(r, 20));

const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
    for (const stop of stops.splice(0)) await stop();
    vi.restoreAllMocks();
    document.body.replaceChildren();
    localStorage.clear();
});

async function world(names: string[] = ['Duck pond', 'Work']) {
    const transport = new MockTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 4000 });
    await backend.start();
    await backend.request('mock', 'workspaces', { names });
    const store = new Store(backend);
    await store.begin();
    await waitUntil(() => tags(store).loaded);
    stops.push(() => backend.stop());
    // What the verbs tell the backend (notify, no answer): [module, method, args].
    const sent: Array<[string, string, Record<string, unknown>]> = [];
    const notify = backend.notify.bind(backend);
    vi.spyOn(backend, 'notify').mockImplementation(((m: string, f: string, a?: Record<string, unknown>) => {
        sent.push([m, f, a ?? {}]);
        return notify(m, f, a as never);
    }) as never);
    return { transport: { get sent() { return sent; }, set sent(v: typeof sent) { sent.splice(0, sent.length, ...v); } }, store };
}

function groups(items: MenuItem[]): string[][] {
    return items.reduce<string[][]>((out, i, n) => {
        if (n === 0 || i.separator) out.push([]);
        out[out.length - 1]!.push(i.label);
        return out;
    }, []);
}

const row = (over: Partial<ChatEntry> & { jid: string }): ChatEntry =>
    ({ groupchat: false, autojoin: false, last_activity: 1, unread: 0, unread_mentions: 0, approved: true, groups: [], pinned: 0, source: 'roster', ...over }) as ChatEntry;

describe('the selection model', () => {
    it('starts with one, toggles, ends with the last one out', () => {
        const s = new ChatSelection();
        const seen = vi.fn();
        s.subscribe(seen);
        expect(s.on).toBe(false);
        s.start('a');
        expect([s.on, s.keys]).toEqual([true, ['a']]);
        s.toggle('b');
        s.toggle('a');
        expect(s.keys).toEqual(['b']);
        s.toggle('b');
        expect(s.on).toBe(false);
        expect(seen).toHaveBeenCalledTimes(4);
    });

    it('picks a Shift range from the anchor either way, beside what is picked; no anchor picks the one', () => {
        const order = ['a', 'b', 'c', 'd', 'e'];
        const s = new ChatSelection();
        s.range(order, 'c');
        expect(s.keys).toEqual(['c']);
        s.range(order, 'e');
        expect(s.keys).toEqual(['c', 'd', 'e']);
        s.toggle('a');
        s.range(order, 'b');
        expect([...s.keys].sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
        s.clear();
        s.start('d');
        s.range(order, 'b');
        expect(s.keys).toEqual(['d', 'b', 'c']);
    });

    it('keeps only rows still there, all() picks the rest, clear() ends it', () => {
        const s = new ChatSelection();
        s.start('a');
        s.all(['a', 'b', 'c']);
        expect(s.keys).toEqual(['a', 'b', 'c']);
        s.keep(new Set(['b']));
        expect([s.keys, s.anchor]).toEqual([['b'], 'b']);
        s.clear();
        expect(s.on).toBe(false);
    });

    it('toggleAll picks a section whole, or lets it go when all of it was picked; count() says how many are in', () => {
        const s = new ChatSelection();
        s.start('x');
        s.toggleAll(['a', 'b']);
        expect([s.keys, s.count(['a', 'b', 'c'])]).toEqual([['x', 'a', 'b'], 2]);
        s.toggle('b');
        s.toggleAll(['a', 'b']);
        expect(s.keys).toEqual(['x', 'a', 'b']);
        s.toggleAll(['a', 'b']);
        expect([s.keys, s.anchor, s.count(['a', 'b'])]).toEqual([['x'], 'x', 0]);
    });
});

describe('a workspace\'s own lists (withChats)', () => {
    const pavel = row({ jid: PAVEL, groups: ['Duck pond'] });

    it('puts a chat in on its account and out of the left-out list', () => {
        const f = withChats({ exclude: [PAVEL], exclude_accounts: { [PAVEL]: [ACC] } } as TagFilter, [{ key: PAVEL, acc: ACC }], true);
        expect(f).toEqual({ chats: [PAVEL], chat_accounts: { [PAVEL]: [ACC] } });
    });

    it('adds the account to one listed on another, and leaves one listed on every account as it is', () => {
        const other = 'bob@work.example';
        expect(withChats({ chats: [PAVEL], chat_accounts: { [PAVEL]: [other] } } as TagFilter, [{ key: PAVEL, acc: ACC }], true)).toEqual({
            chats: [PAVEL],
            chat_accounts: { [PAVEL]: [other, ACC] },
        });
        expect(withChats({ chats: [PAVEL] } as TagFilter, [{ key: PAVEL, acc: ACC }], true)).toEqual({ chats: [PAVEL] });
    });

    it('takes a listed chat out, and leaves out one a rule still shows', () => {
        expect(withChats({ chats: [PAVEL, MIRA], symbol: '⚙' } as TagFilter, [{ key: PAVEL, acc: ACC }], false, [pavel])).toEqual({ chats: [MIRA], symbol: '⚙' });
        // In by the group rule: left out by hand.
        expect(withChats({ groups: ['Duck pond'] } as TagFilter, [{ key: PAVEL, acc: ACC }], false, [{ ...pavel, acc: ACC }])).toEqual({
            groups: ['Duck pond'],
            exclude: [PAVEL],
            exclude_accounts: { [PAVEL]: [ACC] },
        });
    });
});

describe('the row menu per kind', () => {
    it('one way out per kind, one red removal at most', async () => {
        const { store } = await world();
        const at = (c: ChatEntry) => ({ exit: exitEntry(ACC, c, store)?.label ?? null, remove: removeEntry(ACC, c, store, remove)?.label ?? null, kind: rowKind(ACC, c) });
        expect(at(row({ jid: PAVEL }))).toEqual({ kind: 'contact', exit: 'Close chat', remove: 'Remove…' });
        expect(at(row({ jid: 'x@y.org', source: 'free' }))).toEqual({ kind: 'stranger', exit: 'Close chat', remove: null });
        expect(at(row({ jid: ACC, self: 1 }))).toEqual({ kind: 'self', exit: null, remove: null });
        expect(at(row({ jid: `${ROOM}/Kalev`, source: 'free', pm: true, room: ROOM }))).toEqual({ kind: 'pm', exit: 'Close chat', remove: null });
        expect(at(row({ jid: ROOM, groupchat: true, source: 'bookmarks', room_state: 'joined', autojoin: true }))).toEqual({ kind: 'room', exit: 'Leave and close…', remove: 'Remove bookmark…' });
        expect(at(row({ jid: ROOM, groupchat: true, source: 'bookmarks' }))).toEqual({ kind: 'room', exit: 'Close chat', remove: 'Remove bookmark…' });
        const lobby = row({ jid: 'r@mux.x', groupchat: true, source: 'bookmarks', mux_room: 'r@mux.x', room_state: 'joined', autojoin: true });
        expect(at(lobby)).toEqual({ kind: 'mux-lobby', exit: 'Leave room…', remove: null });
        expect(at({ ...lobby, room_state: undefined, autojoin: false })).toEqual({ kind: 'mux-lobby', exit: 'Close chat', remove: null });
        expect(at(row({ jid: 'c@mux.x', groupchat: true, source: 'bookmarks', mux_room: 'r@mux.x' }))).toEqual({ kind: 'mux-channel', exit: 'Close chat', remove: null });
    });

    it('a MUX lobby: no Edit name…, no Remove bookmark…; Leave room… red last', async () => {
        const { store } = await world();
        const lobby = row({ jid: 'r@mux.x', groupchat: true, source: 'bookmarks', mux_room: 'r@mux.x', room_state: 'joined', autojoin: true });
        const g = groups(menuItems('chat-row', { acc: ACC, chat: lobby }, store));
        expect(g.flat()).not.toContain('Edit name…');
        expect(g.flat()).not.toContain('Remove bookmark…');
        expect(g.at(-1)).toEqual(['Leave room…', 'Clear history…']);
        expect(menuItems('chat-header', { acc: ACC, chat: lobby }, store).at(-1)!.label).toBe('Leave room…');
    });

    it('Move to workspace › only while Workspaces is on, and none for a private message', async () => {
        const { store } = await world();
        const labels = (c: ChatEntry) => menuItems('chat-row', { acc: ACC, chat: c }, store).map((i) => i.label);
        expect(labels(row({ jid: PAVEL }))).toContain('Show in window');
        expect(labels(row({ jid: `${ROOM}/Kalev`, source: 'free', pm: true, room: ROOM }))).not.toContain('Show in window');
        await workspaces(store).setEnabled(false);
        expect(labels(row({ jid: PAVEL }))).not.toContain('Show in window');
    });

    it('Select starts the selection mode with the row picked', async () => {
        const { store } = await world();
        menuItems('chat-row', { acc: ACC, chat: row({ jid: PAVEL }) }, store)
            .find((i) => i.label === 'Select')!
            .run();
        expect(chatSelection(store).keys).toEqual([chatKey(ACC, PAVEL)]);
    });
});

describe('Move to workspace ›', () => {
    it('lists the workspaces but Chats, ticked where they hold the chat; a tick puts it in, another takes it out; Create new… last', async () => {
        const { store } = await world();
        const pavel = store.state.chats.find((c) => c.jid === PAVEL)!;
        const nadia = store.state.chats.find((c) => c.jid === NADIA)!;
        store.ui.menu({ x: 5, y: 6, items: menuItems('chat-row', { acc: ACC, chat: pavel }, store) });
        store.ui.state.menu!.items.find((i) => i.label === 'Show in window')!.run();
        const shown = () => store.ui.state.menu!.items.map((i) => (i.toggle ? `${i.checked ? '[x]' : '[ ]'} ${i.label}` : i.label));
        expect(store.ui.state.menu!.title).toBe('Show in window');
        expect(shown()).toEqual(['[x] Duck pond', '[ ] Work', 'Create new…']);
        // Into Work: its own list gets him, the menu stays up.
        store.ui.state.menu!.items.find((i) => i.label === 'Work')!.run();
        await waitUntil(() => shown().includes('[x] Work'));
        const work = () => workspaces(store).list.find((w) => w.name === 'Work')!;
        expect(work().filter.chats).toEqual([ROOM, NADIA, PAVEL]);
        expect(holdsAll(store, work(), [pavel, nadia], ACC)).toBe(true);
        // Out of Duck pond, which shows him by its group rule: left out there.
        store.ui.state.menu!.items.find((i) => i.label === 'Duck pond')!.run();
        await waitUntil(() => shown().includes('[ ] Duck pond'));
        const duck = workspaces(store).list.find((w) => w.name === 'Duck pond')!;
        expect(duck.filter.exclude).toEqual([PAVEL]);
        expect(workspaces(store).shows(duck, pavel, ACC)).toBe(false);
    });

    it('Create new… opens the editor with the chats already added, and the mode ends', async () => {
        const { store } = await world();
        const targets: Target[] = [PAVEL, MIRA].map((jid) => ({ acc: ACC, chat: store.state.chats.find((c) => c.jid === jid)! }));
        chatSelection(store).start(chatKey(ACC, PAVEL));
        workspaceMenu(store, targets, { x: 1, y: 1 });
        expect(store.ui.state.menu!.subtitle).toBe('2 chats');
        store.ui.state.menu!.items.find((i) => i.label === 'Create new…')!.run();
        expect(chatSelection(store).on).toBe(false);
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'workspace-editor', props: { chats: [{ acc: ACC, jid: PAVEL }, { acc: ACC, jid: MIRA }] } });
        const sheet = document.createElement('aim-workspace-editor-sheet') as AimWorkspaceEditorSheet;
        sheet.store = store;
        sheet.picks = [{ acc: ACC, jid: PAVEL }, { acc: ACC, jid: MIRA }];
        document.body.append(sheet);
        await sheet.updateComplete;
        expect(sheet.filter()).toMatchObject({ chats: [PAVEL, MIRA], chat_accounts: { [PAVEL]: [ACC], [MIRA]: [ACC] } });
    });
});

describe('the batch verbs', () => {
    const targetsOf = (store: Store, jids: string[]): Target[] => jids.map((jid) => ({ acc: ACC, chat: store.state.chats.find((c) => c.jid === jid)! }));

    it('the ⋮ menu: Move to workspace, Add to group, Pin, Mute, Mark read; Close; Delete… red', async () => {
        const { store } = await world();
        const items = batchItems(store, targetsOf(store, [PAVEL, ROOM]));
        expect(groups(items)).toEqual([['Show in window', 'Add to group', 'Pin', 'Mute', 'Mark read'], ['Close'], ['Delete…']]);
        expect(items.filter((i) => i.danger).map((i) => i.label)).toEqual(['Delete…']);
    });

    it("Add to group's New group… asks for a name that cannot be empty (issue #252 K115)", async () => {
        const { store } = await world();
        const prompt = vi.spyOn(store.ui, 'prompt').mockResolvedValue(null);
        batchItems(store, targetsOf(store, [PAVEL, MIRA])).find((i) => i.label === 'Add to group')!.run();
        store.ui.state.menu!.items.find((i) => i.label === 'New group…')!.run();
        expect(prompt.mock.calls[0]![0]).toMatchObject({ title: 'New group', required: true });
    });

    it('Pin pins the ones not pinned, Unpin when all are; Mark read reads each; the mode ends', async () => {
        const { store } = await world();
        chatSelection(store).start('x');
        const t = targetsOf(store, [PAVEL, MIRA]);
        const pin = vi.spyOn(chatActions(store), 'pin').mockImplementation(() => {});
        batchItems(store, t).find((i) => i.label === 'Pin')!.run();
        expect(pin.mock.calls).toEqual([
            [ACC, PAVEL],
            [ACC, MIRA],
        ]);
        expect(chatSelection(store).on).toBe(false);
        // Every one pinned (in the workspace in front, or the account's): Unpin.
        const place = vi.spyOn(chatActions(store), 'pinPlace').mockReturnValue(1);
        expect(batchItems(store, t).map((i) => i.label)).toContain('Unpin');
        place.mockRestore();
        const read = vi.spyOn(store.api, 'chatMarkRead');
        batchItems(store, t).find((i) => i.label === 'Mark read')!.run();
        // Only Pavel has unread messages in the mock.
        expect(read.mock.calls.map((c) => c[1])).toEqual([PAVEL]);
    });

    it('Mute › mutes each for the time picked', async () => {
        const { store } = await world();
        const mute = vi.spyOn(store.api, 'chatMute');
        store.ui.menu({ x: 1, y: 1, items: batchItems(store, targetsOf(store, [PAVEL, MIRA])) });
        store.ui.state.menu!.items.find((i) => i.label === 'Mute')!.run();
        expect(store.ui.state.menu!.items.map((i) => i.label)).toEqual(['For 1 hour', 'For 8 hours', 'For 1 day', 'Until I turn it back on']);
        store.ui.state.menu!.items.at(-1)!.run();
        expect(mute.mock.calls.map((c) => [c[1], c[2]])).toEqual([
            [PAVEL, 'never'],
            [MIRA, 'never'],
        ]);
    });

    it('Close asks once when rooms are among them (leaving those), then closes each', async () => {
        const { store, transport } = await world();
        transport.sent = [];
        const going = closeMany(store, targetsOf(store, [PAVEL, ROOM]));
        await settle();
        const d = store.ui.state.dialog!;
        expect(d).toMatchObject({ type: 'confirm', title: 'Close 2 chats?', list: ['tacky'] });
        d.resolve(true as never);
        expect(await going).toBe(true);
        expect(transport.sent.filter(([m]) => m === 'chatlist' || m === 'bookmarks').map(([m, v, a]) => [m, v, (a as { jid: string }).jid])).toEqual([
            ['chatlist', 'close', PAVEL],
            ['bookmarks', 'leave', ROOM],
            ['chatlist', 'close', ROOM],
        ]);
        // Contacts alone: no question.
        transport.sent = [];
        await closeMany(store, targetsOf(store, [PAVEL, MIRA]));
        expect(store.ui.state.dialog).toBeNull();
        expect(transport.sent.filter(([m]) => m === 'chatlist').length).toBe(2);
    });

    it('Close and Delete… say what happens to what is selected, one room or one secret chat alike (issue #251 K48)', async () => {
        const { store } = await world();
        const textOf = async (go: (t: Target[]) => Promise<boolean>, targets: Target[]) => {
            const going = go(targets);
            await settle();
            const d = store.ui.state.dialog!;
            const text = d.type === 'confirm' ? d.text : '';
            d.resolve(false as never);
            await going;
            return text;
        };
        const one = (jid: string) => targetsOf(store, [jid]);
        const secret: Target[] = [{ acc: ACC, chat: row({ jid: 'zoe@example.org', kind: 'secret', source: 'free' }) }];
        expect(await textOf((x) => closeMany(store, x), one(ROOM))).toBe('You leave the room; its bookmark is kept.');
        expect(await textOf((x) => closeMany(store, x), targetsOf(store, [PAVEL, ROOM]))).toBe('You leave the room; its bookmark is kept.');
        expect(await textOf((x) => deleteMany(store, x), secret)).toBe('The chat closes; its messages stay on this device.');
        expect(await textOf((x) => deleteMany(store, x), one(PAVEL))).toBe('The person is removed from your contacts.');
        expect(await textOf((x) => deleteMany(store, x), targetsOf(store, [PAVEL, MIRA]))).toBe('They are removed from your contacts.');
        expect(await textOf((x) => deleteMany(store, x), one(ROOM))).toBe('You leave the room; its bookmark is deleted.');
        expect(await textOf((x) => deleteMany(store, x), targetsOf(store, [PAVEL, ROOM]))).toBe('Contacts are removed, rooms left and their bookmarks deleted.');
    });

    it("Delete… asks once with the count and the names; contacts removed, a room's bookmark deleted, each closed", async () => {
        const { store, transport } = await world();
        transport.sent = [];
        const going = deleteMany(store, targetsOf(store, [PAVEL, ROOM]));
        await settle();
        const d = store.ui.state.dialog!;
        expect(d).toMatchObject({ type: 'confirm', title: 'Delete 2 chats?', list: ['Pavel', 'tacky'], danger: true });
        d.resolve(true as never);
        await going;
        const sent = transport.sent.filter(([m]) => m !== 'notify' && m !== 'settings').map(([m, v, a]) => [m, v, (a as { jid: string }).jid]);
        expect(sent).toEqual(expect.arrayContaining([
            ['roster', 'remove', PAVEL],
            ['chatlist', 'close', PAVEL],
            ['bookmarks', 'remove', ROOM],
            ['chatlist', 'close', ROOM],
        ]));
        // Each chat closed once, not again by the remove.
        expect(sent.filter(([m, v]) => m === 'chatlist' && v === 'close').map(([, , j]) => j).sort()).toEqual([PAVEL, ROOM].sort());
        // Cancelled: nothing.
        transport.sent = [];
        const again = deleteMany(store, targetsOf(store, [MIRA]));
        await settle();
        store.ui.state.dialog!.resolve(false as never);
        expect(await again).toBe(false);
        expect(transport.sent.filter(([m]) => m === 'roster' || m === 'chatlist')).toEqual([]);
    });
});

describe('the list in selection mode', () => {
    async function list() {
        const { store, transport } = await world();
        const overlays = document.createElement('aim-overlays');
        (overlays as unknown as { store: Store }).store = store;
        const el = document.createElement('aim-chat-list') as AimChatList;
        el.store = store;
        el.acc = ACC;
        el.chats = store.state.chats;
        document.body.append(el, overlays);
        await el.updateComplete;
        const rowOf = (name: string) => [...el.shadowRoot!.querySelectorAll<HTMLElement>('ul.chats > li')].find((li) => li.querySelector('.name')?.textContent?.trim() === name)!;
        const click = async (name: string, init: MouseEventInit = {}) => {
            rowOf(name).querySelector<HTMLButtonElement>('button.row')!.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, cancelable: true, ...init }));
            await el.updateComplete;
        };
        return { store, transport, el, rowOf, click };
    }

    it('Ctrl+click picks without opening; a plain click then toggles; the bar counts; Esc ends it', async () => {
        const { store, el, rowOf, click } = await list();
        const opened = vi.fn();
        el.addEventListener('open-chat', opened);
        await click('Pavel', { ctrlKey: true });
        expect(opened).not.toHaveBeenCalled();
        expect(rowOf('Pavel').hasAttribute('data-selected')).toBe(true);
        expect(el.shadowRoot!.querySelector('.title.selecting .sel-count')!.textContent!.trim()).toBe('1 selected');
        await click('Mira');
        expect(chatSelection(store).size).toBe(2);
        expect(opened).not.toHaveBeenCalled();
        expect(rowOf('Mira').querySelector('button.row')!.getAttribute('aria-pressed')).toBe('true');
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        await el.updateComplete;
        expect(chatSelection(store).on).toBe(false);
        expect(el.shadowRoot!.querySelector('.title.selecting')).toBeNull();
        await click('Pavel');
        expect(opened).toHaveBeenCalledOnce();
    });

    it('Shift+click picks the run between; the bar\'s cross ends the mode; ⋮ opens the batch menu', async () => {
        const { store, el, click } = await list();
        const order = [...el.shadowRoot!.querySelectorAll<HTMLElement>('ul.chats > li')].map((li) => li.querySelector('.name')?.textContent?.trim());
        const [first, , third] = order as string[];
        await click(first!, { ctrlKey: true });
        await click(third!, { shiftKey: true });
        expect(chatSelection(store).size).toBe(3);
        el.shadowRoot!.querySelector<HTMLButtonElement>('.sel-more')!.click();
        expect(store.ui.state.menu!.title).toBe('3 selected');
        expect(store.ui.state.menu!.items.map((i) => i.label)).toContain('Delete…');
        store.ui.closeMenu();
        el.shadowRoot!.querySelector<HTMLButtonElement>('.sel-cancel')!.click();
        await el.updateComplete;
        expect(chatSelection(store).on).toBe(false);
    });

    it('a right-click in the mode opens the batch menu over the picks, the row added', async () => {
        const { store, rowOf, click } = await list();
        await click('Pavel', { ctrlKey: true });
        rowOf('Mira').querySelector('button.row')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: 3, clientY: 3 }));
        expect(chatSelection(store).size).toBe(2);
        expect(store.ui.state.menu!.title).toBe('2 selected');
    });
});
