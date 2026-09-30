// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { HISTORY } from '../src/protocol/mock/fixtures.js';
import { noticeFor } from '../src/state/calls.js';
import { Store } from '../src/state/store.js';
import { threads } from '../src/state/threads.js';
import { menuItems } from '../src/views/menus.js';
import { replies } from '../src/views/threads.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/overlays.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimOverlays } from '../src/views/overlays.js';
import type { AimThreadPane } from '../src/views/thread-pane.js';

/*
 * XEP-0201 threads (THREADS.md §4), on the mock: the timeline without the
 * threads' rows, the counts on their roots, the pane a thread opens in and
 * what its composer sends.
 */

const ACC = 'ann@another.im';
const MIRA = 'mira@example.org';
const PAVEL = 'pavel@another.im';
const ROOT = HISTORY[MIRA]!.find((m) => m.own_id === 'oid-mallard')!;
const IN_THREAD = HISTORY[MIRA]!.filter((m) => m.thread === 'oid-mallard');

const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms));

async function mount<T extends HTMLElement>(el: T): Promise<T> {
    document.body.appendChild(el);
    await (el as HTMLElement & { updateComplete?: Promise<unknown> }).updateComplete;
    return el;
}

async function onMock(jid = MIRA) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const sent: Array<[string, string, Args]> = [];
    const notify = backend.notify.bind(backend);
    vi.spyOn(backend, 'notify').mockImplementation((m, n, a) => {
        sent.push([m, n, a ?? {}]);
        notify(m, n, a);
    });
    const asked: Array<[string, string, Args]> = [];
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'request').mockImplementation((m, n, a) => {
        asked.push([m, n, a ?? {}]);
        return request(m, n, a);
    });
    await store.openChat(jid);
    const frames = (m: string, n: string) => sent.filter((f) => f[0] === m && f[1] === n).map((f) => f[2]);
    const requests = (m: string, n: string) => asked.filter((f) => f[0] === m && f[1] === n).map((f) => f[2]);
    return { backend, store, frames, requests };
}

describe('threads on the timeline', () => {
    it('pages the timeline without the threads’ rows and counts them on the root', async () => {
        const { backend, store, requests } = await onMock();
        expect(requests('message', 'history')[0]).toMatchObject({ acc: ACC, chat: MIRA, thread: '' });
        const shown = store.state.messages.map((m) => m.timestamp);
        expect(shown).toContain(ROOT.timestamp);
        for (const m of IN_THREAD) expect(shown).not.toContain(m.timestamp);
        const th = threads(store);
        await settle();
        expect(requests('message', 'threads')).toEqual([{ acc: ACC, chat: MIRA }]);
        expect(th.list).toHaveLength(1);
        expect(th.list[0]).toMatchObject({ thread: 'oid-mallard', count: 2, root_ts: ROOT.timestamp });
        expect(th.countFor(ROOT)).toBe(2);
        expect(th.countFor(HISTORY[MIRA]![0]!)).toBe(0);
        await backend.stop();
    });

    it('offers "Reply in thread" on a plain row and "Open thread" on a root', async () => {
        const { backend, store } = await onMock();
        // The controller lists the threads once something asks for it; the
        // chat view does on mount, here the menu's contributor will.
        threads(store);
        await settle();
        const chat = store.state.chats.find((c) => c.jid === MIRA)!;
        const plain = menuItems('message', { acc: ACC, chat, message: HISTORY[MIRA]![0]! }, store).map((i) => i.label);
        expect(plain).toContain('Reply in thread');
        const root = menuItems('message', { acc: ACC, chat, message: ROOT }, store).map((i) => i.label);
        expect(root).toContain('Open thread');
        expect(root).not.toContain('Reply in thread');
        const header = menuItems('chat-header', { acc: ACC, chat }, store).map((i) => i.label);
        expect(header).toContain('Threads…');
        await backend.stop();
    });

    it('opens the thread a message roots, scoped, and sends into it', async () => {
        const { backend, store, frames, requests } = await onMock();
        const th = threads(store);
        await th.open(ROOT);
        expect(requests('message', 'thread_id')).toEqual([{ acc: ACC, chat: MIRA, timestamp: ROOT.timestamp }]);
        expect(th.pane).toMatchObject({ acc: ACC, jid: MIRA, thread: 'oid-mallard', parent: '' });
        expect(th.pane!.root?.timestamp).toBe(ROOT.timestamp);
        await settle();
        expect(requests('message', 'history').at(-1)).toMatchObject({ chat: MIRA, thread: 'oid-mallard', tag: `${MIRA}/init` });
        expect(th.history.state.messages.map((m) => m.timestamp)).toEqual(IN_THREAD.map((m) => m.timestamp));
        // The timeline's own window is untouched by the pane's page.
        expect(store.state.messages.map((m) => m.timestamp)).toContain(ROOT.timestamp);

        th.setText('  see you there  ');
        th.send();
        expect(frames('message', 'send')).toEqual([{ acc: ACC, chat: MIRA, body: 'see you there', thread: 'oid-mallard' }]);
        expect(th.text).toBe('');
        // The mock stamps a send with the clock: two in one millisecond
        // would be one row.
        await settle(5);
        // A reply picked inside the thread names its own target.
        th.replyTo(IN_THREAD[0]!);
        th.setText('every morning?');
        th.send();
        expect(frames('message', 'send').at(-1)).toEqual({
            acc: ACC,
            chat: MIRA,
            body: 'every morning?',
            thread: 'oid-mallard',
            reply_to_ts: IN_THREAD[0]!.timestamp,
        });
        expect(th.reply).toBeNull();
        // The mock echoes the sends as <New> rows in the thread: the pane
        // shows them, the timeline does not, and the count on the root moves.
        await settle(50);
        expect(th.history.state.messages).toHaveLength(4);
        expect(store.state.messages.some((m) => m.thread === 'oid-mallard')).toBe(false);
        expect(th.countFor(ROOT)).toBe(4);
        await backend.stop();
    });

    it('closes the pane with the chat it was of, and a rootless thread still opens', async () => {
        const { backend, store } = await onMock();
        const th = threads(store);
        th.openPane('3d0f2b5e-uuid', '', null);
        expect(th.pane?.thread).toBe('3d0f2b5e-uuid');
        expect(th.pane?.root).toBeNull();
        await store.openChat(PAVEL);
        expect(th.pane).toBeNull();
        await settle();
        expect(th.list).toEqual([]);
        await backend.stop();
    });

    it('says how many replies, singular and plural', () => {
        expect(replies(1)).toBe('1 reply in thread');
        expect(replies(3)).toBe('3 replies in thread');
    });
});

describe('<aim-chat-view> with threads', () => {
    async function page() {
        const { backend, store, frames } = await onMock();
        const view = document.createElement('aim-chat-view') as AimChatView;
        const draw = () => {
            const s = store.state;
            view.acc = s.activeAccount;
            view.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
            view.messages = s.messages;
            view.transfers = s.transfers;
            view.uploads = s.uploads;
            view.callNotice = noticeFor(s.callNotices, s.activeAccount, s.openChat);
        };
        view.store = store;
        draw();
        store.subscribe(draw);
        await mount(view);
        const overlays = document.createElement('aim-overlays') as AimOverlays;
        overlays.store = store;
        await mount(overlays);
        await settle();
        await view.updateComplete;
        const rows = () => [...view.shadowRoot!.querySelectorAll('aim-message-row')];
        const rowOf = (ts: number) => rows().find((r) => r.message?.timestamp === ts)!;
        const done = async () => {
            await backend.stop();
            view.remove();
            overlays.remove();
        };
        return { store, view, frames, rows, rowOf, done };
    }

    it('draws the count on the root and opens the pane from it', async () => {
        const { store, view, rowOf, done } = await page();
        const root = rowOf(ROOT.timestamp);
        expect(root).toBeTruthy();
        await root.updateComplete;
        const chip = root.shadowRoot!.querySelector('button.thread')!;
        expect(chip.textContent?.trim()).toBe('2 replies in thread');
        expect(view.shadowRoot!.querySelector('aim-thread-pane')).toBeNull();
        chip.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
        await settle();
        await view.updateComplete;
        const pane = view.shadowRoot!.querySelector('aim-thread-pane') as AimThreadPane | null;
        expect(pane).toBeTruthy();
        expect(threads(store).pane?.thread).toBe('oid-mallard');
        await settle();
        await pane!.updateComplete;
        // The root is pinned above the replies, and its quote is not drawn again.
        expect(pane!.shadowRoot!.querySelector('.root .body')?.textContent).toBe('Lovely. Is that the mallard?');
        const paneRows = [...pane!.shadowRoot!.querySelectorAll('aim-message-row')];
        expect(paneRows).toHaveLength(2);
        for (const r of paneRows) {
            await r.updateComplete;
            expect(r.shadowRoot!.querySelector('.quote')).toBeNull();
        }
        // Back closes it.
        pane!.shadowRoot!.querySelector<HTMLButtonElement>('header button')!.click();
        await view.updateComplete;
        expect(view.shadowRoot!.querySelector('aim-thread-pane')).toBeNull();
        await done();
    });

    it('lists the threads in a sheet and opens one from it', async () => {
        const { store, view, done } = await page();
        store.ui.open('threads', { acc: ACC, chat: MIRA });
        await settle();
        const overlays = document.querySelector('aim-overlays')!;
        const sheet = overlays.shadowRoot!.querySelector('aim-threads-sheet')!;
        await sheet.updateComplete;
        const items = [...sheet.shadowRoot!.querySelectorAll('li')];
        expect(items).toHaveLength(1);
        expect(items[0]!.querySelector('.root')?.textContent).toBe('Lovely. Is that the mallard?');
        expect(items[0]!.querySelector('.count')?.textContent).toContain('2 replies in thread');
        items[0]!.querySelector('button')!.click();
        await settle();
        await view.updateComplete;
        expect(threads(store).pane?.thread).toBe('oid-mallard');
        expect(view.shadowRoot!.querySelector('aim-thread-pane')).toBeTruthy();
        await done();
    });
});
