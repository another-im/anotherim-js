// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { isLiveOccupant, nestRooms, roomWorkspaceRows, type MuxLiveCall } from '../src/protocol/mux.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MUX_ROOM } from '../src/protocol/mock/mux.js';
import { Store } from '../src/state/store.js';
import { mux } from '../src/state/mux.js';
import { muxVoice } from '../src/state/mux-voice.js';
import '../src/views/features.js';
import '../src/views/chat-list.js';
import type { AimChatList } from '../src/views/chat-list.js';
import { waitUntil } from './timing.js';

/*
 * A MUX room in the chat list, compact (the user, 2026-11-27: "mux chat
 * list looks ugly, please do something else"): the room's row a chat row
 * with the room's newest message as its preview ("#dev · mira: ...") and a
 * chevron after its name; unfolded, each channel one compact line under it
 * -- no picture, the kind's glyph and the name, unread bold with a badge,
 * not joined dim -- with a guide ending at the last; a channel on a row of
 * its own carries the room as a chip before its name.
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

describe("the room's row: the newest message across its channels, folded or not", () => {
    const newer = { id: 'm2', from: 'bob', body: 'in dev', timestamp: 50 } as unknown as ChatEntry['last_message'];
    const rows = () => [
        row({ jid: 'p.dev@m', mux_room: 'p@m', unread: 2, unread_mentions: 1, last_activity: 50, last_message: newer }),
        row({ jid: 'p@m', mux_room: 'p@m', unread: 1, last_activity: 10 }),
    ];
    const opts = (open: boolean) => ({ acc: () => ACC, listed: () => [], channels: () => null, open: () => open, ghosts: false });

    it('folded: the channels\' unread and the newest message, naming the channel it came from', () => {
        const [head] = nestRooms(rows(), opts(false)) as ChatEntry[];
        expect(head).toMatchObject({ jid: 'p@m', unread: 3, unread_mentions: 1, mux_place: { head: { open: false, from: 'p.dev@m' } } });
        expect(head!.last_message).toBe(newer);
    });

    it("unfolded: the newest message still, but only the lobby's own unread (each channel shows its own)", () => {
        const [head] = nestRooms(rows(), opts(true)) as ChatEntry[];
        expect(head).toMatchObject({ jid: 'p@m', unread: 1, unread_mentions: 0, mux_place: { head: { open: true, from: 'p.dev@m' } } });
        expect(head!.last_message).toBe(newer);
    });

    it("names no channel when the lobby's own message is the newest", () => {
        const own = { id: 'm3', body: 'here', timestamp: 90 } as unknown as ChatEntry['last_message'];
        const r = rows();
        r[1] = { ...r[1]!, last_message: own, last_activity: 90 };
        const [head] = nestRooms(r, opts(false)) as ChatEntry[];
        expect(head!.last_message).toBe(own);
        expect((head as { mux_place?: { head?: { from?: string } } }).mux_place?.head?.from).toBeUndefined();
    });

    it('says whether the live call\'s people are set in (the nested list) or not (the room\'s own workspace)', () => {
        const call: MuxLiveCall = { jid: 'p.voice@m', occupants: ['o1', 'o2'] };
        const o = { acc: () => ACC, listed: () => [], channels: () => null, open: () => false, ghosts: true, live: () => call };
        expect(nestRooms(rows(), o).filter(isLiveOccupant).every((x) => x.setIn === true)).toBe(true);
        expect(roomWorkspaceRows(rows(), ACC, 'p@m', o).filter(isLiveOccupant).every((x) => x.setIn === false)).toBe(true);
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

async function list(store: Store): Promise<{ el: AimChatList; root: ShadowRoot; off: () => void }> {
    const el = document.createElement('aim-chat-list') as AimChatList;
    Object.assign(el, { store, acc: ACC, chats: store.state.chats });
    document.body.appendChild(el);
    await el.updateComplete;
    const off = store.subscribe(() => (el.chats = [...store.state.chats]));
    const offMux = mux(store).subscribe(() => (el.chats = [...store.state.chats]));
    return { el, root: el.shadowRoot!, off: () => (off(), offMux()) };
}

describe('the nested room in the chat list (the mock)', () => {
    it("folded: the room's picture and name, a chevron right after the name, dev's newest message as its preview, the badge rolled up", async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === 3);
        const { root, off } = await list(store);
        await waitUntil(() => root.querySelector(`li[data-jid="${MUX_ROOM}"] .badge`)?.textContent === '2');
        const head = root.querySelector<HTMLElement>(`li.mux-head[data-jid="${MUX_ROOM}"]`)!;
        expect(head.querySelector('.name')!.textContent).toBe('Another IM');
        expect(head.querySelector('.preview .from')!.textContent).toBe('#dev');
        expect(head.querySelector('.preview')!.textContent!.replace(/\s+/g, ' ').trim()).toMatch(/^#dev · mira: Tagging after lunch\.$/);
        const fold = head.querySelector<HTMLButtonElement>(':scope > button.fold')!;
        expect(fold.getAttribute('aria-expanded')).toBe('false');
        expect(fold.getAttribute('aria-label')).toBe('Show channels');
        off();
    });

    it('unfolded: each channel one compact line under the room, no picture or preview, dev bold with its badge, the guide ending at the last', async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', { unjoined: ['another.releases@mux.another.im'] });
        await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === 2);
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        mux(store).setOpen(ACC, MUX_ROOM, true);
        const { root, off } = await list(store);
        await waitUntil(() => root.querySelectorAll('li.compact.set-in').length >= 3);
        const kids = [...root.querySelectorAll<HTMLElement>('ul.chats > li.compact.set-in')];
        // No picture, no second line, no time on any of them.
        expect(kids.every((li) => !li.querySelector('aim-avatar:not(.voice-faces aim-avatar), .preview, .when'))).toBe(true);
        expect(kids.every((li) => !!li.querySelector('.kind-glyph'))).toBe(true);
        const dev = root.querySelector<HTMLElement>(`li.compact[data-jid="${DEV}"]`)!;
        expect(dev.classList.contains('unread')).toBe(true);
        expect(dev.querySelector('.name')!.textContent).toBe('dev');
        expect(dev.querySelector('.marks .badge')!.textContent).toBe('2');
        // releases, never joined: dim and slanted, among them.
        const rel = root.querySelector<HTMLElement>('li.compact.mux-ghost[data-jid="another.releases@mux.another.im"]')!;
        expect(rel.classList.contains('unjoined')).toBe(true);
        // The guide ends at the room's last channel, and only there.
        expect(kids.filter((li) => li.classList.contains('last'))).toEqual([kids.at(-1)]);
        // The room's row keeps its preview, the badge is dev's own now.
        const head = root.querySelector<HTMLElement>(`li.mux-head[data-jid="${MUX_ROOM}"]`)!;
        expect(head.querySelector('.badge')).toBeNull();
        expect(head.querySelector('.preview .from')!.textContent).toBe('#dev');
        expect(head.querySelector('.fold')!.getAttribute('aria-expanded')).toBe('true');
        // A press on a compact line opens that channel, as any row's.
        let opened: unknown = null;
        root.host.addEventListener('open-chat', (e) => (opened = (e as CustomEvent).detail));
        dev.querySelector<HTMLButtonElement>('button.row')!.click();
        expect(opened).toMatchObject({ acc: ACC, jid: DEV });
        off();
    });

    it("a voice channel under the room says how many are in its call, with their pictures once they are known", async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === 3);
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        mux(store).setOpen(ACC, MUX_ROOM, true);
        muxVoice(store).info(ACC, VOICE);
        await waitUntil(() => !!muxVoice(store).peekInfo(ACC, VOICE));
        const { root, off } = await list(store);
        const voice = () => root.querySelector<HTMLElement>(`li.compact.mux-ghost[data-jid="${VOICE}"]`);
        await waitUntil(() => voice()?.querySelector('.in-voice')?.textContent === '· 3');
        expect(voice()!.classList.contains('unjoined')).toBe(false);
        muxVoice(store).watch(ACC, VOICE);
        await waitUntil(() => (muxVoice(store).occupants(ACC, VOICE)?.length ?? 0) > 0);
        (root.host as AimChatList).requestUpdate();
        await waitUntil(() => (voice()?.querySelectorAll('.voice-faces aim-avatar').length ?? 0) > 0);
        expect(voice()!.querySelectorAll('.voice-faces aim-avatar').length).toBeLessThanOrEqual(4);
        muxVoice(store).unwatch(ACC, VOICE);
        off();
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
