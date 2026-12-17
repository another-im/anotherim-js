// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MUX_ROOM } from '../src/protocol/mock/mux.js';
import { chatAcc } from '../src/protocol/model.js';
import type { TagFilter } from '../src/state/tag-filter.js';
import { chatActions } from '../src/state/chat-actions.js';
import { mux } from '../src/state/mux.js';
import { tags } from '../src/state/tags.js';
import { workspaces } from '../src/state/workspaces.js';
import { Store } from '../src/state/store.js';
import '../src/views/features.js';
import '../src/views/chat-list.js';
import '../src/views/mux-space.js';
import '../src/views/workspace-rail.js';
import type { AimChatList } from '../src/views/chat-list.js';
import { waitUntil } from './timing.js';

/*
 * A workspace the user made that holds one MUX room and nothing else (the
 * user's ruling of 2026-11-27) is drawn in "Mattermost mode": the lobby
 * first, then every channel a row of its own, the room's picture and name
 * in the header. Any other chat in it, and it is nested as Chats is.
 */

const ACC = 'ann@another.im';
const DEV = 'another.dev@mux.another.im';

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
    // A workspace of the user's: the Workspaces switch, never set, reads on.
    await waitUntil(() => workspaces(store).list.some((x) => x.id === w.id) && workspaces(store).enabled);
    return workspaces(store).list.find((x) => x.id === w.id)!;
}

async function list(store: Store) {
    const el = document.createElement('aim-chat-list') as AimChatList;
    Object.assign(el, { store, acc: ACC, chats: store.state.chats });
    document.body.appendChild(el);
    await el.updateComplete;
    const off = store.subscribe(() => (el.chats = store.state.chats));
    const offWs = workspaces(store).subscribe(() => el.requestUpdate());
    const offMux = mux(store).subscribe(() => el.requestUpdate());
    cleanups.push(off, offWs, offMux);
    return el;
}

const cleanups: Array<() => void> = [];
afterEach(() => {
    for (const c of cleanups.splice(0)) c();
    document.body.innerHTML = '';
});

const other = (store: Store) => store.state.chats.find((c) => !c.groupchat && !c.mux_room && !c.self)!;

describe('a workspace of one MUX room alone', () => {
    it("is the room's by its explicit list (the lobby alone, or the lobby and a channel), and holds every chat of the room", async () => {
        const { store } = await world();
        const ws = workspaces(store);
        const lobby = await made(store, 'Room', { chats: [MUX_ROOM] });
        expect(ws.muxRoom(lobby)).toEqual({ acc: ACC, jid: MUX_ROOM });
        // The room's channels are the workspace's then, though its list names the lobby alone.
        const dev = store.state.chats.find((c) => c.jid.toLowerCase().startsWith(DEV))!;
        expect(ws.shows(lobby, dev, chatAcc(dev, ACC))).toBe(true);
        const two = await made(store, 'Two', { chats: [MUX_ROOM, DEV] });
        expect(ws.muxRoom(two)).toEqual({ acc: ACC, jid: MUX_ROOM });
        // A channel alone is its room's too.
        const ch = await made(store, 'Dev', { chats: [DEV] });
        expect(ws.muxRoom(ch)).toEqual({ acc: ACC, jid: MUX_ROOM });
    });

    it("is the room's by a rule that takes that room alone (an address pattern), not by category rules (part of a room)", async () => {
        const { store } = await world();
        const ws = workspaces(store);
        const glob = await made(store, 'Glob', { jid: 'another*@mux.another.im' });
        expect(ws.muxRoom(glob)).toEqual({ acc: ACC, jid: MUX_ROOM });
        // A support desk's New and In progress: its rows of their own, as before, not the whole room.
        const cats = await made(store, 'Text', { room_categories: [{ acc: ACC, room: MUX_ROOM, categories: ['Text'] }] });
        expect(ws.muxRoom(cats)).toBeNull();
    });

    it('is no room\'s with any other chat in it, for Chats, or for an empty one', async () => {
        const { store } = await world();
        const ws = workspaces(store);
        const mixed = await made(store, 'Mixed', { chats: [MUX_ROOM, other(store).jid] });
        expect(ws.muxRoom(mixed)).toBeNull();
        const empty = await made(store, 'Empty', { chats: ['nobody@nowhere.example'] });
        expect(ws.muxRoom(empty)).toBeNull();
        expect(ws.muxRoom(ws.list.find((w) => w.isDefault)!)).toBeNull();
        // Adding a chat to the room's workspace makes it nested again; taking it out, flat again.
        const room = await made(store, 'Room', { chats: [MUX_ROOM] });
        expect(ws.muxRoom(room)).not.toBeNull();
        const more = await tags(store).save({ id: room.id, name: room.name, filter: { ...room.filter, chats: [MUX_ROOM, other(store).jid] } });
        await waitUntil(() => ws.list.find((w) => w.id === more.id)?.filter.chats?.length === 2);
        expect(ws.muxRoom(ws.list.find((w) => w.id === more.id)!)).toBeNull();
    });

    it('lists flat (the lobby first, every channel a row of its own, no fold) with the room in the header', async () => {
        const { store } = await world();
        const w = await made(store, 'Our room', { chats: [MUX_ROOM] });
        workspaces(store).select(w.id);
        expect(chatActions(store).viewRoom()).toEqual({ acc: ACC, jid: MUX_ROOM });
        const el = await list(store);
        const root = el.shadowRoot!;
        await waitUntil(() => {
            el.chats = [...store.state.chats];
            return root.querySelectorAll('ul.chats > li[data-jid$="@mux.another.im"]').length >= 3;
        });
        const lis = [...root.querySelectorAll<HTMLElement>('ul.chats > li[data-jid$="@mux.another.im"]')];
        expect(lis[0]!.dataset.jid).toBe(MUX_ROOM);
        // The lobby a compact row by its word, the room the header's alone (the owner, 2026-12-01).
        expect(lis[0]!.querySelector('.name')!.textContent).toBe('Lobby');
        expect(lis[0]!.classList.contains('compact')).toBe(true);
        expect(lis.slice(1).every((li) => !li.querySelector('.name')!.textContent!.includes(' · '))).toBe(true);
        expect(root.querySelector('.fold, li.mux-head, li.set-in')).toBeNull();
        // The header: the room's picture, its name and description.
        await waitUntil(() => {
            el.requestUpdate();
            return root.querySelector('.title .me strong')?.textContent?.trim() === 'Another IM';
        });
        expect(root.querySelector('.title .me aim-avatar[room]')).not.toBeNull();
        expect(root.querySelector('.title .presence')?.textContent?.trim()).toBe('The app, the library and the server');
    });

    it('lists nested once another chat is in it, the header the workspace\'s own', async () => {
        const { store } = await world();
        const w = await made(store, 'Mixed', { chats: [MUX_ROOM, other(store).jid] });
        workspaces(store).select(w.id);
        expect(chatActions(store).viewRoom()).toBeNull();
        const el = await list(store);
        const root = el.shadowRoot!;
        await waitUntil(() => {
            el.chats = [...store.state.chats];
            el.requestUpdate();
            return root.querySelector('.title .me strong')?.textContent?.trim() === 'Mixed' && !!root.querySelector('ul.chats > li.mux-head');
        });
        expect(root.querySelector('.title .me aim-avatar[room]')).toBeNull();
        expect(root.querySelectorAll('ul.chats > li[data-jid$="@mux.another.im"]').length).toBe(1);
    });

    it("puts the room's page away when the room's own window is put in front, so the two never both draw its call bar (RVK-3); a page opened there stays", async () => {
        const { store } = await world();
        const ws = workspaces(store);
        const room = await made(store, 'Room', { chats: [MUX_ROOM] });
        const chats = ws.list.find((w) => w.isDefault)!;
        ws.select(chats.id);
        await waitUntil(() => chatActions(store).viewWorkspace()?.id === chats.id);
        mux(store).openPage(ACC, MUX_ROOM);
        expect(mux(store).page).toEqual({ acc: ACC, jid: MUX_ROOM });
        // The rail's tile of the room's window.
        ws.select(room.id);
        await waitUntil(() => !!chatActions(store).viewRoom());
        expect(mux(store).page).toBeNull();
        // Opened again with the window in front, it stays through the window's own changes.
        mux(store).openPage(ACC, MUX_ROOM);
        await tags(store).save({ name: 'Other', filter: { symbol: '◆', chats: [other(store).jid] } });
        await waitUntil(() => ws.list.some((w) => w.name === 'Other'));
        expect(mux(store).page).toEqual({ acc: ACC, jid: MUX_ROOM });
        // Another window in front leaves the page as it is: it is not that window's room.
        ws.select(chats.id);
        await waitUntil(() => chatActions(store).viewWorkspace()?.id === chats.id);
        expect(mux(store).page).toEqual({ acc: ACC, jid: MUX_ROOM });
    });

    it("is made from the room's page (its menu's Add to dock): the rail draws the room's picture, a press the room's channels with no Back, its name the room's menu", async () => {
        const { store } = await world();
        mux(store).openPage(ACC, MUX_ROOM);
        const el = await list(store);
        const root = el.shadowRoot!;
        const space = document.createElement('aim-mux-space');
        Object.assign(space, { store, acc: ACC, jid: MUX_ROOM, inline: true });
        document.body.appendChild(space);
        await waitUntil(() => !!space.shadowRoot?.querySelector('button.room-menu'));
        space.shadowRoot!.querySelector<HTMLButtonElement>('button.room-menu')!.click();
        const add = store.ui.state.menu!.items.find((i) => i.label === 'Add to dock')!;
        store.ui.closeMenu();
        add.run!();
        await waitUntil(() => !!chatActions(store).viewRoom());
        expect(chatActions(store).viewRoom()).toEqual({ acc: ACC, jid: MUX_ROOM });
        // The page gives way to the window, which is the room's channels: no Back, the room's name and its menu.
        expect(mux(store).page).toBeNull();
        await waitUntil(() => {
            el.requestUpdate();
            return root.querySelector('.title .me .room-name')?.textContent === 'Another IM';
        });
        expect(root.querySelector('header .back')).toBeNull();
        expect(el.hasAttribute('room-view')).toBe(true);
        root.querySelector<HTMLButtonElement>('.title .me')!.click();
        expect(store.ui.state.menu!.items.map((i) => i.label)).toContain('Room info');
        expect(store.ui.state.menu!.items.map((i) => i.label)).not.toContain('Add to dock');
        store.ui.closeMenu();
        // The rail: the window's tile is the room's picture, in front with its pill.
        const rail = document.createElement('aim-workspace-rail') as HTMLElement & { store: Store; updateComplete: Promise<boolean> };
        rail.store = store;
        document.body.appendChild(rail);
        await rail.updateComplete;
        const tile = rail.shadowRoot!.querySelector<HTMLElement>('.ws[aria-selected="true"]')!;
        expect(tile.querySelector('.tile.pic.room aim-avatar[room]')).not.toBeNull();
    });
});
