// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chatKey, type ChatEntry } from '../src/protocol/model.js';
import { isLiveOccupant, isLiveVoice, roomRows, roomWorkspaceRows, type MuxLiveCall } from '../src/protocol/mux.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MUX_ROOM } from '../src/protocol/mock/mux.js';
import { Store } from '../src/state/store.js';
import { mux } from '../src/state/mux.js';
import { muxVoice } from '../src/state/mux-voice.js';
import '../src/views/features.js';
import '../src/views/chat-list.js';
import type { AimChatList } from '../src/views/chat-list.js';
import '../src/views/mux-space.js';
import { waitUntil } from './timing.js';

/*
 * A MUX room in the chat list, compact (the user, 2026-11-27: "mux chat
 * list looks ugly, please do something else"): the room's row a chat row
 * with the room's newest message as its preview ("#dev · mira: ...") and a
 * chevron after its name pointing to its page (the user, 2026-12-01); on
 * the page each channel one compact line -- no picture, the kind's glyph
 * and the name, unread bold with a badge, not joined dim; a channel on a
 * row of its own carries the room as a chip before its name.
 */

const ACC = 'ann@another.im';
const DEV = 'another.dev@mux.another.im';
const VOICE = 'another.voice@mux.another.im';

function row(over: Partial<ChatEntry> & Pick<ChatEntry, 'jid'>): ChatEntry {
    return { groupchat: true, autojoin: true, last_activity: 1, unread: 0, unread_mentions: 0, approved: true, groups: [], ...over };
}

afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
});

describe("the room's row: the newest message across its channels", () => {
    const newer = { id: 'm2', from: 'bob', body: 'in dev', timestamp: 50 } as unknown as ChatEntry['last_message'];
    const rows = () => [
        row({ jid: 'p.dev@m', mux_room: 'p@m', unread: 2, unread_mentions: 1, last_activity: 50, last_message: newer }),
        row({ jid: 'p@m', mux_room: 'p@m', unread: 1, last_activity: 10 }),
    ];
    const opts = { acc: () => ACC, listed: () => [], channels: () => null };

    it("the channels' unread and the newest message, naming the channel it came from", () => {
        const [head] = roomRows(rows(), opts) as ChatEntry[];
        expect(head).toMatchObject({ jid: 'p@m', unread: 3, unread_mentions: 1, mux_place: { head: { from: 'p.dev@m' } } });
        expect(head!.last_message).toBe(newer);
    });

    it("names no channel when the lobby's own message is the newest", () => {
        const own = { id: 'm3', body: 'here', timestamp: 90 } as unknown as ChatEntry['last_message'];
        const r = rows();
        r[1] = { ...r[1]!, last_message: own, last_activity: 90 };
        const [head] = roomRows(r, opts) as ChatEntry[];
        expect(head!.last_message).toBe(own);
        expect((head as { mux_place?: { head?: { from?: string } } }).mux_place?.head?.from).toBeUndefined();
    });

    it("in a call: the room's row first and marked live in the list, the live channel with its people on the page", () => {
        const call: MuxLiveCall = { jid: 'p.voice@m', occupants: ['o1', 'o2'] };
        const o = { ...opts, live: () => call };
        const out = roomRows([row({ jid: 'a@x', groupchat: false }), ...rows()], o);
        expect(out[0]).toMatchObject({ jid: 'p@m', mux_place: { head: { live: true } } });
        expect(out.some((x) => isLiveVoice(x) || isLiveOccupant(x))).toBe(false);
        const page = roomWorkspaceRows(rows(), ACC, 'p@m', { ...o, heads: true });
        expect(page.filter(isLiveOccupant).map((x) => x.occupant_id)).toEqual(['o1', 'o2']);
    });
});

async function world() {
    const transport = new MockTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 4000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    return { backend, store };
}

/** The room's page, the panel (views/mux-space.ts), beside the chat. */
async function panel(store: Store): Promise<ShadowRoot> {
    const el = document.createElement('aim-mux-space');
    Object.assign(el, { store, acc: ACC, jid: MUX_ROOM, inline: true });
    document.body.appendChild(el);
    await el.updateComplete;
    return el.shadowRoot!;
}

async function list(store: Store): Promise<{ el: AimChatList; root: ShadowRoot; off: () => void }> {
    const el = document.createElement('aim-chat-list') as AimChatList;
    Object.assign(el, { store, acc: ACC, chats: store.state.chats });
    document.body.appendChild(el);
    await el.updateComplete;
    const off = store.subscribe(() => (el.chats = [...store.state.chats]));
    const offMux = mux(store).subscribe(() => (el.chats = [...store.state.chats]));
    return { el, root: el.shadowRoot!, off: () => (off(), offMux()) };
}

describe("a MUX room in the chat list and on its page (the mock)", () => {
    it("the room's row: its picture and name, a chevron after the name, dev's newest message as its preview, the badge rolled up", async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === 3);
        const { root, off } = await list(store);
        await waitUntil(() => root.querySelector(`li[data-jid="${MUX_ROOM}"] .badge`)?.textContent === '2');
        const head = root.querySelector<HTMLElement>(`li.mux-head[data-jid="${MUX_ROOM}"]`)!;
        expect(head.querySelector('.name')!.textContent).toBe('Another IM');
        expect(head.querySelector('.preview .from')!.textContent).toBe('#dev');
        expect(head.querySelector('.preview')!.textContent!.replace(/\s+/g, ' ').trim()).toMatch(/^#dev · mira: Tagging after lunch\.$/);
        // The chevron drawn at the end of the marks, its press a button of its own over the row's end (the page);
        // the row's press unfolds the space in the list, the row saying whether it is (the owner, 2026-12-17).
        const go = head.querySelector<HTMLElement>('.marks .go')!;
        expect(go.getAttribute('aria-hidden')).toBe('true');
        expect(go.querySelector('svg')).not.toBeNull();
        expect(head.querySelector('button.go-hit')!.getAttribute('aria-label')).toBe('Open room page: Another IM');
        expect(head.querySelector('button.row')!.getAttribute('aria-expanded')).toBe('false');
        expect(head.querySelector('button.fold')).toBeNull();
        off();
    });

    it("the unfolded Lobby's menu is headed Lobby, as its row says (issue #251)", async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === 3);
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        const { root, off } = await list(store);
        mux(store).unfold(ACC, MUX_ROOM, true);
        const lobby = () => root.querySelector<HTMLElement>(`li.compact[data-jid="${MUX_ROOM}"]`);
        await waitUntil(() => !!lobby());
        expect(lobby()!.querySelector('.name')!.textContent).toBe('Lobby');
        lobby()!.querySelector('button.row')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: 5, clientY: 5 }));
        expect(store.ui.state.menu!.title).toBe('Lobby');
        off();
    });

    it("the space's row swiped open: its Close is its menu's Leave room, of the room and all its channels, not of the Lobby alone", async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === 3);
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        const { el, root, off } = await list(store);
        const head = () => root.querySelector<HTMLElement>(`li.mux-head[data-jid="${MUX_ROOM}"]`)!;
        await waitUntil(() => !!head());
        (el as unknown as { revealKey: string }).revealKey = chatKey(ACC, MUX_ROOM);
        await el.updateComplete;
        head().querySelector('button.row')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: 5, clientY: 5 }));
        const menu = store.ui.state.menu!.items.map((i) => i.label);
        const close = head().querySelector('.row-action.row-close')!;
        expect(menu).toContain(close.getAttribute('aria-label'));
        expect(close.getAttribute('aria-label')).toBe('Leave room…');
        off();
    });

    it("with no message in any channel: the room's row says what the room is on its second line", async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === 3);
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        for (const c of store.state.chats) if (c.mux_room) Object.assign(c, { last_message: undefined });
        const { root, off } = await list(store);
        const line = () => root.querySelector(`li.mux-head[data-jid="${MUX_ROOM}"] .preview .room-line`)?.textContent ?? '';
        await waitUntil(() => line() !== '');
        const r = mux(store).room(ACC, MUX_ROOM);
        expect(line()).toEqual(r?.description?.trim() || expect.stringMatching(/\d+ channels?/));
        off();
    });

    it('on its page: each channel one plain row, its glyph and name, no preview, dev bold with its badge, the one not joined dim', async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', { unjoined: ['another.releases@mux.another.im'] });
        await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === 2);
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        const root = await panel(store);
        await waitUntil(() => root.querySelectorAll('ul.channels li[data-jid]').length >= 3);
        const kids = [...root.querySelectorAll<HTMLElement>('ul.channels > li[data-jid]')];
        // No picture, no preview, no time on any of them: a glyph and a name.
        expect(kids.every((li) => !li.querySelector('aim-avatar:not(aim-live-voice-occupant aim-avatar), .preview, .when'))).toBe(true);
        expect(kids.every((li) => !!li.querySelector('.ic svg'))).toBe(true);
        const dev = root.querySelector<HTMLElement>(`li[data-jid="${DEV}"] button.row`)!;
        expect(dev.classList.contains('unread')).toBe(true);
        expect(dev.querySelector('.t1')!.textContent).toBe('dev');
        expect(dev.querySelector('.end .badge')!.textContent).toBe('2');
        // releases, never joined: dim, saying so, among them.
        const rel = root.querySelector<HTMLElement>('li.ghost[data-jid="another.releases@mux.another.im"] button.row')!;
        expect(rel.classList.contains('unjoined')).toBe(true);
        // The lobby first.
        expect(kids[0]!.getAttribute('data-jid')).toBe(MUX_ROOM);
        // A press opens that channel, as any row's.
        dev.click();
        await waitUntil(() => store.state.openChat === DEV);
    });

    it("a voice channel on the room's page lists who is in its call under it (Discord's), the page watching it", async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === 3);
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        const watch = vi.spyOn(muxVoice(store), 'watch');
        const unwatch = vi.spyOn(muxVoice(store), 'unwatch');
        const root = await panel(store);
        const voice = () => root.querySelector<HTMLElement>(`li.ghost[data-jid="${VOICE}"]`);
        await waitUntil(() => !!voice());
        expect(voice()!.querySelector('button.row')!.classList.contains('unjoined')).toBe(false);
        // The page watches its voice channels; once known, who is in each under it.
        await waitUntil(() => watch.mock.calls.some((c) => c[1] === VOICE));
        await waitUntil(() => (muxVoice(store).occupants(ACC, VOICE)?.length ?? 0) > 0);
        await waitUntil(() => (voice()?.querySelectorAll('ul.voice-people aim-live-voice-occupant').length ?? 0) === muxVoice(store).occupants(ACC, VOICE)!.length);
        // The page put away: no longer watched.
        (root.host as HTMLElement).remove();
        await waitUntil(() => unwatch.mock.calls.some((c) => c[1] === VOICE));
    });

    it("a channel on a row of its own: the room's picture and the room as a chip before the channel's name", async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', { listed: ['another.releases@mux.another.im'] });
        await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === 3);
        const { root, off } = await list(store);
        const rel = () => root.querySelector<HTMLElement>('li[data-jid="another.releases@mux.another.im"]');
        await waitUntil(() => !!rel()?.querySelector('.room-chip'));
        expect(rel()!.classList.contains('compact')).toBe(false);
        expect(rel()!.querySelector('.room-chip')!.textContent!.trim()).toBe('Another IM');
        expect(rel()!.querySelector('.name')!.textContent).toBe('releases');
        expect((rel()!.querySelector('aim-avatar') as HTMLElement & { jid: string }).jid).toBe(MUX_ROOM);
        // The chip comes before the name.
        const t = rel()!.querySelector('.title')!;
        expect([...t.children].indexOf(t.querySelector('.room-chip')!)).toBeLessThan([...t.children].indexOf(t.querySelector('.name')!));
        off();
    });
});
