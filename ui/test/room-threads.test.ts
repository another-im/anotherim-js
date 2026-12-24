// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import type { Message, ThreadRow } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MOCK_FORUM_ROOM, MOCK_REPLIES_ROOM } from '../src/protocol/mock/room-threads.js';
import { Store } from '../src/state/store.js';
import { GENERAL_SCOPE } from '../src/state/history.js';
import { OTHER_RECENT_MIN, RoomThreads, roomThreads, shelveThreads, threadTitle } from '../src/state/room-threads.js';
import { ROOM_VIEW_KEY } from '../src/state/local-keys.js';
import { localSet } from '../src/state/local.js';
import { chatScreen } from '../src/state/chat-screen.js';
import { drafts } from '../src/state/drafts.js';
import { threads } from '../src/state/threads.js';
import { USE_THREADS } from '../src/state/preferences.js';
import { menuItems } from '../src/views/menus.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import type { AimChatView } from '../src/views/chat-view.js';
import { WAIT } from './timing.js';

/*
 * A room's threads view (state/room-threads.ts) on the mock's "Hiking club"
 * (a room that says it is threaded: General and four topics, one old and
 * quiet) and "Book club" (an ordinary room whose replies each carry a
 * thread, as Cheogram sends them): the Timeline is the default but for a
 * threaded room, the user's choice per room wins and is kept, the open
 * thread is the timeline's scope, a send goes into it and a read reads it
 * alone.
 */

const ACC = 'ann@another.im';

beforeEach(() => {
    localSet(ROOM_VIEW_KEY, null);
});

afterEach(() => {
    localSet(ROOM_VIEW_KEY, null);
});

function threadRow(over: Partial<ThreadRow> & Pick<ThreadRow, 'thread'>): ThreadRow {
    return { parent: '', count: 1, first_ts: 1, last_ts: 1, root_ts: 0, ...over };
}

async function onMock(opts: { useThreads?: boolean } = {}) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const asked: Array<[string, string, Args]> = [];
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'request').mockImplementation((m, n, a) => {
        asked.push([m, n, a ?? {}]);
        return request(m, n, a);
    });
    const sent: Array<[string, string, Args]> = [];
    const notify = backend.notify.bind(backend);
    vi.spyOn(backend, 'notify').mockImplementation((m, n, a) => {
        sent.push([m, n, a ?? {}]);
        notify(m, n, a);
    });
    if (opts.useThreads) store.settings.set(USE_THREADS, '1');
    await backend.request('mock', 'threads_rooms', {});
    await vi.waitFor(() => expect(store.state.chats.some((c) => c.jid === MOCK_REPLIES_ROOM)).toBe(true), WAIT);
    // Made before a room opens, as the chat view makes it at boot.
    const rt = roomThreads(store);
    const requests = (m: string, n: string) => asked.filter((f) => f[0] === m && f[1] === n).map((f) => f[2]);
    const frames = (m: string, n: string) => [...asked, ...sent].filter((f) => f[0] === m && f[1] === n).map((f) => f[2]);
    const open = async (jid: string) => {
        await store.openChat(jid);
        await vi.waitFor(() => expect(rt.list(ACC, jid).length).toBeGreaterThan(0), WAIT);
        await vi.waitFor(() => expect(store.history.state.thread).toBe(store.timelineScope()), WAIT);
        await vi.waitFor(() => expect(store.history.inflight('init')).toBe(false), WAIT);
    };
    return { backend, store, rt, requests, frames, open };
}

describe('the threads list, as drawn', () => {
    it('puts General first, never folds it, and folds the quiet threads under Other unless unread', () => {
        const list = [
            threadRow({ thread: 'a', last_ts: 50, recent: 5 }),
            threadRow({ thread: '', last_ts: 10, recent: 0 }),
            threadRow({ thread: 'quiet', last_ts: 40, recent: OTHER_RECENT_MIN - 1 }),
            threadRow({ thread: 'quiet-unread', last_ts: 30, recent: 0, unread: 2 }),
            threadRow({ thread: 'b', last_ts: 60, recent: OTHER_RECENT_MIN }),
            // An older libtacky says nothing of `recent`: up.
            threadRow({ thread: 'old-backend', last_ts: 5 }),
        ];
        const s = shelveThreads(list);
        expect(s.general.thread).toBe('');
        expect(s.main.map((r) => r.thread)).toEqual(['b', 'a', 'quiet-unread', 'old-backend']);
        expect(s.other.map((r) => r.thread)).toEqual(['quiet']);
        // A room with no message outside a thread still has its General.
        expect(shelveThreads([threadRow({ thread: 'a', recent: 0 })]).general).toMatchObject({ thread: '', count: 0 });
    });

    it('names a thread by its title, else its newest words, else "Thread"', () => {
        const words = (m: Message): string => (m.content?.type === 'text' ? (m.content.body ?? '') : '');
        const last = { timestamp: 1, is_outgoing: false, content: { type: 'text', body: 'Lake loop?\nmore' } } as Message;
        expect(threadTitle(threadRow({ thread: 't', title: 'Routes', last }), 'Thread', words)).toBe('Routes');
        expect(threadTitle(threadRow({ thread: 't', title: '  ', last }), 'Thread', words)).toBe('Lake loop?');
        expect(threadTitle(threadRow({ thread: 't' }), 'Thread', words)).toBe('Thread');
    });
});

describe('a room read as threads', () => {
    it('keeps an ordinary room with Cheogram-style threaded replies on its timeline', async () => {
        const { backend, store, rt, requests, open } = await onMock();
        await open(MOCK_REPLIES_ROOM);
        expect(rt.mode(ACC, MOCK_REPLIES_ROOM)).toBe('timeline');
        expect(rt.active(ACC, MOCK_REPLIES_ROOM)).toBe(false);
        // The switch is offered: the room has threads.
        expect(rt.offered(ACC, MOCK_REPLIES_ROOM)).toBe(true);
        // Its timeline is every row, as ever ("Threads" off): none left out.
        expect(store.history.state.thread).toBeNull();
        const page = requests('message', 'history').filter((a) => a.chat === MOCK_REPLIES_ROOM);
        expect(page.length).toBeGreaterThan(0);
        for (const a of page) {
            expect(a.general).toBeUndefined();
            expect(a.thread).toBeUndefined();
        }
        expect(store.state.messages).toHaveLength(4);
        // A send carries no thread.
        store.send('Friday works');
        expect(requests('message', 'send').at(-1)).not.toHaveProperty('thread');
        await backend.stop();
    });

    it('opens a room that says it is threaded on its threads, General first, the quiet thread under Other', async () => {
        const { backend, store, rt, requests, open } = await onMock();
        await open(MOCK_FORUM_ROOM);
        expect(requests('message', 'threads').at(-1)).toEqual({ acc: ACC, chat: MOCK_FORUM_ROOM, general: true });
        expect(rt.mode(ACC, MOCK_FORUM_ROOM)).toBe('threads');
        expect(rt.active(ACC, MOCK_FORUM_ROOM)).toBe(true);
        const s = rt.shelves(ACC, MOCK_FORUM_ROOM);
        expect(s.general.count).toBe(2);
        expect(s.main.map((r) => r.title)).toEqual(['Routes', 'Gear', 'Photos']);
        expect(s.other.map((r) => r.title)).toEqual(['Winter meetup']);
        expect(s.main[0]!.unread).toBe(3);
        // General has messages: it is the one open, paged as General.
        expect(rt.current(ACC, MOCK_FORUM_ROOM)).toBe('');
        expect(store.history.state.thread).toBe(GENERAL_SCOPE);
        expect(requests('message', 'history').at(-1)).toMatchObject({ chat: MOCK_FORUM_ROOM, general: true });
        expect(store.state.messages.every((m) => !m.thread)).toBe(true);
        expect(store.state.messages).toHaveLength(2);
        await backend.stop();
    });

    it('pages the thread picked, sends into it, and General sends with no thread', async () => {
        const { backend, store, rt, requests, open } = await onMock();
        await open(MOCK_FORUM_ROOM);
        rt.pick(ACC, MOCK_FORUM_ROOM, 'th-routes');
        await vi.waitFor(() => expect(store.history.state.thread).toBe('th-routes'), WAIT);
        await vi.waitFor(() => expect(store.state.messages.length).toBe(5), WAIT);
        expect(requests('message', 'history').at(-1)).toMatchObject({ chat: MOCK_FORUM_ROOM, thread: 'th-routes' });
        expect(requests('message', 'history').at(-1)).not.toHaveProperty('general');
        expect(store.state.messages.every((m) => m.thread === 'th-routes')).toBe(true);

        // The composer's send (drafts.ts) goes into the open thread.
        drafts(store).setText(ACC, MOCK_FORUM_ROOM, 'See you at the gate');
        drafts(store).send(ACC, MOCK_FORUM_ROOM);
        expect(requests('message', 'send').at(-1)).toMatchObject({ chat: MOCK_FORUM_ROOM, body: 'See you at the gate', thread: 'th-routes' });
        // It lands in the thread on screen.
        await vi.waitFor(() => expect(store.state.messages.at(-1)?.content).toMatchObject({ body: 'See you at the gate' }), WAIT);

        rt.pick(ACC, MOCK_FORUM_ROOM, '');
        await vi.waitFor(() => expect(store.history.state.thread).toBe(GENERAL_SCOPE), WAIT);
        await new Promise((r) => setTimeout(r, 5));
        store.send('Anyone for a night hike?');
        const last = requests('message', 'send').at(-1)!;
        expect(last).toMatchObject({ chat: MOCK_FORUM_ROOM, body: 'Anyone for a night hike?' });
        expect(last).not.toHaveProperty('thread');
        await backend.stop();
    });

    it('a recorded note goes into the open thread too, as a file does', async () => {
        const { backend, store, rt, open } = await onMock();
        await open(MOCK_FORUM_ROOM);
        rt.pick(ACC, MOCK_FORUM_ROOM, 'th-routes');
        store.sendVoice(new Blob([new Uint8Array(8)], { type: 'audio/ogg' }), 1200);
        expect(store.state.uploads.at(-1)).toMatchObject({ chat: MOCK_FORUM_ROOM, thread: 'th-routes' });
        await backend.stop();
    });

    it('reads the open thread alone (mark_own_read thread or general), never the whole room', async () => {
        const visibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
        Object.defineProperty(document, 'visibilityState', { get: () => 'visible', configurable: true });
        const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
        try {
            const { backend, store, rt, frames, open } = await onMock();
            await open(MOCK_FORUM_ROOM);
            const screen = chatScreen(store);
            const detach = screen.attach();
            expect(screen.showing(ACC, MOCK_FORUM_ROOM)).toBe(true);
            const general = store.state.messages.at(-1)!;
            screen.view(ACC, MOCK_FORUM_ROOM, general);
            await vi.waitFor(() => expect(frames('message', 'mark_own_read')).toHaveLength(1), WAIT);
            expect(frames('message', 'mark_own_read')[0]).toMatchObject({ acc: ACC, chat: MOCK_FORUM_ROOM, general: true });
            expect(frames('chats', 'view')).toEqual([]);

            rt.pick(ACC, MOCK_FORUM_ROOM, 'th-routes');
            await vi.waitFor(() => expect(store.state.messages.length).toBe(5), WAIT);
            // An older stamp than General's newest: another thread counts afresh.
            const routes = store.state.messages.find((m) => m.timestamp < general.timestamp)!;
            screen.view(ACC, MOCK_FORUM_ROOM, routes);
            await vi.waitFor(() => expect(frames('message', 'mark_own_read')).toHaveLength(2), WAIT);
            expect(frames('message', 'mark_own_read')[1]).toMatchObject({ chat: MOCK_FORUM_ROOM, thread: 'th-routes' });
            expect(frames('message', 'mark_own_read')[1]).not.toHaveProperty('general');
            // The mock moved that thread's read point: the list follows (<Threads>).
            screen.view(ACC, MOCK_FORUM_ROOM, store.state.messages.at(-1)!);
            await vi.waitFor(() => expect(rt.shelves(ACC, MOCK_FORUM_ROOM).main.find((r) => r.thread === 'th-routes')?.unread).toBe(0), WAIT);
            expect(frames('chats', 'view')).toEqual([]);
            detach();
            await backend.stop();
        } finally {
            focus.mockRestore();
            if (visibility) Object.defineProperty(document, 'visibilityState', visibility);
            else delete (document as { visibilityState?: unknown }).visibilityState;
        }
    });

    it('switches per room from the header, keeps the choice, and the choice wins over `threaded`', async () => {
        const { backend, store, rt, open } = await onMock();
        await open(MOCK_FORUM_ROOM);
        const forum = store.state.chats.find((c) => c.jid === MOCK_FORUM_ROOM)!;
        const item = () => menuItems('chat-header', { acc: ACC, chat: forum }, store).find((i) => i.label === 'Threads view');
        expect(item()).toMatchObject({ checked: true, toggle: true });
        item()!.run!();
        expect(rt.mode(ACC, MOCK_FORUM_ROOM)).toBe('timeline');
        await vi.waitFor(() => expect(store.history.state.thread).toBeNull(), WAIT);
        expect(item()).toMatchObject({ checked: false });

        // The ordinary room the other way.
        await open(MOCK_REPLIES_ROOM);
        rt.setMode(ACC, MOCK_REPLIES_ROOM, 'threads');
        await vi.waitFor(() => expect(store.history.state.thread).toBe(GENERAL_SCOPE), WAIT);
        await backend.stop();

        // Another start of the app, on this device: both choices kept.
        const again = new RoomThreads(store);
        expect(again.mode(ACC, MOCK_FORUM_ROOM)).toBe('timeline');
        expect(again.mode(ACC, MOCK_REPLIES_ROOM)).toBe('threads');
        // Per room and account: another account's same room has none.
        expect(again.chosen('bob@another.im', MOCK_FORUM_ROOM)).toBeUndefined();
    });

    it('offers no switch in a 1:1 chat, and none of the older thread pane in a room read as threads', async () => {
        const { backend, store, rt, open } = await onMock({ useThreads: true });
        await store.openChat('mira@example.org');
        expect(rt.offered(ACC, 'mira@example.org')).toBe(false);
        const mira = store.state.chats.find((c) => c.jid === 'mira@example.org')!;
        expect(menuItems('chat-header', { acc: ACC, chat: mira }, store).map((i) => i.label)).not.toContain('Threads view');
        await open(MOCK_FORUM_ROOM);
        const forum = store.state.chats.find((c) => c.jid === MOCK_FORUM_ROOM)!;
        const msg = store.state.messages[0]!;
        expect(threads(store).roomView()).toBe(true);
        expect(menuItems('message', { acc: ACC, chat: forum, message: msg }, store).map((i) => i.label)).not.toContain('Reply in thread');
        expect(menuItems('chat-header', { acc: ACC, chat: forum }, store).map((i) => i.label)).not.toContain('Threads');
        await backend.stop();
    });
});

describe('<aim-chat-view> on a room read as threads', () => {
    it('draws the list beside the feed, and picking a row opens that thread', async () => {
        const { backend, store, rt, open } = await onMock();
        const view = document.createElement('aim-chat-view') as AimChatView;
        const draw = () => {
            const s = store.state;
            view.acc = s.activeAccount;
            view.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
            view.messages = s.messages;
        };
        view.store = store;
        store.subscribe(draw);
        document.body.appendChild(view);
        await open(MOCK_FORUM_ROOM);
        draw();
        await view.updateComplete;
        const list = () => view.shadowRoot!.querySelector('aim-room-threads');
        await vi.waitFor(() => expect(list()?.shadowRoot?.querySelectorAll('li.thread').length).toBe(3), WAIT);
        const titles = [...list()!.shadowRoot!.querySelectorAll('li .name')].map((n) => n.textContent);
        expect(titles).toEqual(['General', 'Routes', 'Gear', 'Photos']);
        // Other folded: its heading, not its row.
        const head = list()!.shadowRoot!.querySelector<HTMLButtonElement>('li.other-head button')!;
        expect(head.getAttribute('aria-expanded')).toBe('false');
        head.click();
        await vi.waitFor(() => expect(list()!.shadowRoot!.querySelectorAll('li.thread').length).toBe(4), WAIT);
        list()!.shadowRoot!.querySelector<HTMLButtonElement>('li[data-thread="th-gear"] button')!.click();
        expect(rt.current(ACC, MOCK_FORUM_ROOM)).toBe('th-gear');
        await vi.waitFor(() => expect(store.history.state.thread).toBe('th-gear'), WAIT);
        await vi.waitFor(() => expect(list()!.shadowRoot!.querySelector('li[data-thread="th-gear"] button')!.getAttribute('aria-pressed')).toBe('true'), WAIT);
        view.remove();
        await backend.stop();
    });
});
