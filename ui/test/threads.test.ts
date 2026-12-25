// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { HISTORY } from '../src/protocol/mock/fixtures.js';
import { keyOf } from '../src/protocol/message-key.js';
import { noticeFor } from '../src/state/calls.js';
import { Store } from '../src/state/store.js';
import { REPLIERS_PAGE, threads } from '../src/state/threads.js';
import { USE_THREADS, preferences } from '../src/state/preferences.js';
import { lastReply, lastReplyShort, stamp } from '../src/views/format.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import { menuItems } from '../src/views/menus.js';
import { replies } from '../src/views/threads.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/overlays.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { threadComposer, type AimThreadPane } from '../src/views/thread-pane.js';
import { render } from 'lit';
import { WAIT, waitUntil } from './timing.js';

/*
 * XEP-0201 threads (THREADS.md §4), on the mock: with "Threads" on, the
 * timeline without the threads' rows, the footers on their roots, the pane a
 * thread opens in and what its composer sends; off (the default), every row
 * on the timeline and none of the rest.
 */

const ACC = 'ann@another.im';
const MIRA = 'mira@example.org';
const PAVEL = 'pavel@another.im';
const ROOM = 'tacky@conference.another.im';
const TCL9 = HISTORY[ROOM]!.find((m) => m.server_id === 'sid-tcl9')!;
const IN_TCL9 = HISTORY[ROOM]!.filter((m) => m.thread === 'sid-tcl9');
const ROOT = HISTORY[MIRA]!.find((m) => m.own_id === 'oid-mallard')!;
const IN_THREAD = HISTORY[MIRA]!.filter((m) => m.thread === 'oid-mallard');

const settle = (ms = 80) => new Promise((r) => setTimeout(r, ms));

async function mount<T extends HTMLElement>(el: T): Promise<T> {
    document.body.appendChild(el);
    await (el as HTMLElement & { updateComplete?: Promise<unknown> }).updateComplete;
    return el;
}

async function onMock(jid = MIRA, useThreads = true) {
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
    if (useThreads) store.settings.set(USE_THREADS, '1');
    await store.openChat(jid);
    const frames = (m: string, n: string) => sent.filter((f) => f[0] === m && f[1] === n).map((f) => f[2]);
    const requests = (m: string, n: string) => asked.filter((f) => f[0] === m && f[1] === n).map((f) => f[2]);
    return { backend, store, frames, requests };
}

describe('long words in a thread', () => {
    const LONG = 'Title line\n\n' + 'A sentence of the long text. '.repeat(1500);
    async function inThread() {
        const m = await onMock(MIRA);
        const th = threads(m.store);
        await th.open(ROOT);
        th.setText(LONG);
        return { ...m, th };
    }

    it('as a text file: into the thread, answering its root, the words back when it is taken away', async () => {
        const { store, th } = await inThread();
        const files = vi.spyOn(store, 'sendFile').mockImplementation(() => {});
        vi.spyOn(store, 'holdsUpload').mockReturnValue(true);
        const ends = vi.spyOn(store, 'whenFileEnds');
        th.send([], undefined, 'file');
        const [sent, extra] = files.mock.calls[0]!;
        expect([...sent].map((f) => f.name)).toEqual(['message.txt']);
        expect(extra).toMatchObject({ caption: 'Title line', replyTo: keyOf(ROOT), thread: th.pane!.thread });
        expect(th.text).toBe('');
        ends.mock.calls[0]![1](false, '');
        expect(th.text).toBe(LONG.trim());
    });

    it('its field asks as the chat’s does, and keeps the words on Cancel', async () => {
        const { store, th } = await inThread();
        const box = document.createElement('div');
        document.body.appendChild(box);
        render(threadComposer(store, {}), box);
        const c = box.querySelector('aim-composer')!;
        await c.updateComplete;
        expect(c.longAt).toBe(32 * 1024);
        const said = vi.spyOn(store.api, 'messageSend').mockResolvedValue(undefined as never);
        const ask = vi.spyOn(store.ui, 'choose').mockResolvedValue(null);
        const words = 'Some words. '.repeat(1000).trim();
        th.setText(words);
        const send = () => c.dispatchEvent(new CustomEvent('long-compose', { detail: { body: words, mentions: [] } }));
        send();
        await settle();
        expect(ask).toHaveBeenCalledTimes(1);
        expect(said).not.toHaveBeenCalled();
        expect(th.text).toBe(words);
        ask.mockResolvedValue('alternate');
        send();
        await settle();
        expect(said.mock.calls.map((x) => x[2])).toEqual([words]);
        expect(th.text).toBe('');
    });

    it('split: every part in the thread', async () => {
        const { store, th } = await inThread();
        const said = vi.spyOn(store.api, 'messageSend').mockResolvedValue(undefined as never);
        th.send([], undefined, 'split');
        expect(said.mock.calls.map((c) => / \(\d\/3\)$/.exec(c[2])?.[0])).toEqual([' (1/3)', ' (2/3)', ' (3/3)']);
        for (const c of said.mock.calls) expect(c[3]).toMatchObject({ thread: th.pane!.thread });
        expect(th.text).toBe('');
    });
});

describe('threads on the timeline', () => {
    it('pages the timeline without the threads’ rows and counts them on the root', async () => {
        const { backend, store, requests } = await onMock();
        expect(requests('message', 'history')[0]).toMatchObject({ acc: ACC, chat: MIRA, thread: '' });
        const shown = store.state.messages.map((m) => m.timestamp);
        expect(shown).toContain(ROOT.timestamp);
        for (const m of IN_THREAD) expect(shown).not.toContain(m.timestamp);
        const th = threads(store);
        await vi.waitFor(() => expect(th.list.length).toBeGreaterThan(0), WAIT);
        expect(requests('message', 'threads')).toEqual([{ acc: ACC, chat: MIRA, light: true }]);
        expect(th.list).toHaveLength(1);
        expect(th.list[0]).toMatchObject({ thread: 'oid-mallard', count: 2 });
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
        expect(header).toContain('Threads');
        await backend.stop();
    });

    it('opens the thread a message roots, scoped, and sends into it', async () => {
        const { backend, store, requests } = await onMock();
        const th = threads(store);
        await th.open(ROOT);
        expect(requests('message', 'thread_id')).toEqual([{ acc: ACC, chat: MIRA, id: ROOT.id }]);
        expect(th.pane).toMatchObject({ acc: ACC, jid: MIRA, thread: 'oid-mallard', parent: '' });
        expect(th.pane!.root?.timestamp).toBe(ROOT.timestamp);
        await settle();
        expect(requests('message', 'history').filter((r) => r.tag).at(-1)).toMatchObject({ chat: MIRA, thread: 'oid-mallard', tag: `${MIRA}/init` });
        expect(th.history.state.messages.map((m) => m.timestamp)).toEqual(IN_THREAD.map((m) => m.timestamp));
        // The timeline's own window is untouched by the pane's page.
        expect(store.state.messages.map((m) => m.timestamp)).toContain(ROOT.timestamp);

        th.setText('  see you there  ');
        th.send();
        expect(requests('message', 'send')).toEqual([{ acc: ACC, chat: MIRA, body: 'see you there', thread: 'oid-mallard' }]);
        expect(th.text).toBe('');
        // The mock stamps a send with the clock: two in one millisecond
        // would be one row.
        await settle(5);
        // A reply picked inside the thread names its own target.
        th.replyTo(IN_THREAD[0]!);
        th.setText('every morning?');
        th.send();
        expect(requests('message', 'send').at(-1)).toEqual({
            acc: ACC,
            chat: MIRA,
            body: 'every morning?',
            thread: 'oid-mallard',
            reply_to_id: IN_THREAD[0]!.id,
        });
        expect(th.reply).toBeNull();
        // The mock echoes the sends as <New> rows in the thread: the pane
        // shows them, the timeline does not, and the count on the root moves.
        // Asked again once the burst is over.
        await settle(400);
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

    it('a thread whose id comes after another chat was opened does not open over it', async () => {
        const { backend, store } = await onMock();
        const th = threads(store);
        let answer!: (id: { thread: string; parent: string }) => void;
        vi.spyOn(store.api, 'messageThreadId').mockReturnValue(new Promise((r) => (answer = r)));
        const opening = th.open(ROOT);
        await store.openChat(PAVEL);
        answer({ thread: 'oid-mallard', parent: '' });
        await opening;
        expect(th.pane).toBeNull();
        await backend.stop();
    });

    it('says how many replies, singular and plural', () => {
        expect(replies(1)).toBe('1 reply in thread');
        expect(replies(3)).toBe('3 replies in thread');
    });
});

describe('<aim-chat-view> with threads', () => {
    async function page(jid = MIRA, useThreads = true) {
        const { backend, store, frames, requests } = await onMock(jid, useThreads);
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
        const footerOf = async (ts: number) => {
            await view.updateComplete;
            const r = rowOf(ts) as AimMessageRow;
            await r.updateComplete;
            return r.shadowRoot!.querySelector<HTMLButtonElement>('button.thread');
        };
        return { backend, store, view, frames, requests, rows, rowOf, footerOf, done };
    }

    it("a row's own buttons work in the pane as on the timeline: Retry, cancel, a long text sent again into the thread", async () => {
        const { store, view, done } = await page();
        await threads(store).open(ROOT);
        await settle();
        await view.updateComplete;
        const pane = view.shadowRoot!.querySelector('aim-thread-pane') as AimThreadPane;
        await pane.updateComplete;
        const row = pane.shadowRoot!.querySelector('.scroll aim-message-row') as AimMessageRow;
        const fire = (name: string, detail: unknown) => row.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
        const spies = Object.fromEntries((['retryUpload', 'restartUpload', 'cancelDownload', 'cancelTransfer', 'send'] as const).map((n) => [n, vi.spyOn(store, n).mockImplementation(() => undefined)]));
        fire('retry-upload', { id: 'up-1' });
        fire('restart-upload', { id: 'up-2' });
        fire('cancel-download', { url: 'https://x/y' });
        fire('cancel-transfer', { key: 'k', ts: 5 });
        expect(spies.retryUpload).toHaveBeenCalledExactlyOnceWith('up-1');
        expect(spies.restartUpload).toHaveBeenCalledExactlyOnceWith('up-2');
        expect(spies.cancelDownload).toHaveBeenCalledExactlyOnceWith('https://x/y');
        expect(spies.cancelTransfer).toHaveBeenCalledExactlyOnceWith('k', 5);
        const m = threads(store).history.state.messages[0]!;
        fire('long-resend', { key: keyOf(m), way: 'split' });
        expect(spies.send).toHaveBeenCalledWith(expect.any(String), expect.anything(), [], { thread: 'oid-mallard' });
        const menu = vi.spyOn(store.ui, 'menu');
        fire('shield-menu', { key: keyOf(m), fingerprint: 'ab', title: 'x', trustable: false, x: 1, y: 1 });
        expect(menu).toHaveBeenCalledOnce();
        await done();
    });

    it('draws the footer on the root and opens the pane from it', async () => {
        const { store, view, footerOf, done } = await page();
        // The list is asked for once the chat is on screen: a frame and a beat after the page.
        await vi.waitFor(async () => expect(await footerOf(ROOT.timestamp)).toBeTruthy(), WAIT);
        const chip = (await footerOf(ROOT.timestamp))!;
        expect(chip.querySelector('.replies')?.textContent?.trim()).toBe('2 replies');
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

    it('widens the open thread by its edge, kept across openings, and a double-click gives its own width back', async () => {
        localStorage.removeItem('anotherim.columnWidths');
        const { store, view, done } = await page();
        const edge = () => view.shadowRoot!.querySelector<HTMLElement & { min: number }>('.thread-edge > aim-column-divider');
        expect(edge()).toBeNull();
        threads(store).openPane('oid-mallard', '', ROOT);
        await settle();
        await view.updateComplete;
        expect(edge()).toBeTruthy();
        expect(edge()!.min).toBe(320);
        // Its own width until dragged: the share the styles give it.
        expect(view.style.getPropertyValue('--thread-width')).toBe('');
        edge()!.dispatchEvent(new CustomEvent('resize-column', { detail: { width: 520 }, bubbles: true, composed: true }));
        await view.updateComplete;
        expect(view.style.getPropertyValue('--thread-width')).toContain('520px');
        expect(JSON.parse(localStorage.getItem('anotherim.columnWidths')!)).toEqual({ thread: 520 });
        // Closed and opened again, it is as wide as it was left.
        threads(store).close();
        await view.updateComplete;
        expect(edge()).toBeNull();
        threads(store).openPane('oid-mallard', '', ROOT);
        await view.updateComplete;
        expect(view.style.getPropertyValue('--thread-width')).toContain('520px');
        edge()!.dispatchEvent(new CustomEvent('reset-column', { bubbles: true, composed: true }));
        await view.updateComplete;
        expect(view.style.getPropertyValue('--thread-width')).toBe('');
        expect(localStorage.getItem('anotherim.columnWidths')).toBeNull();
        await done();
    });

    it("opens a room-mate's card from the pane, as the chat does (a mention chip's tap)", async () => {
        const { store, view, done } = await page(ROOM);
        await threads(store).open(TCL9);
        await settle();
        await view.updateComplete;
        const pane = view.shadowRoot!.querySelector('aim-thread-pane') as AimThreadPane;
        await pane.updateComplete;
        const row = pane.shadowRoot!.querySelector('aim-message-row')!;
        row.dispatchEvent(new CustomEvent('open-occupant', { detail: { nick: 'Rosa', occupantId: 'occ-rosa' }, bubbles: true, composed: true }));
        const opened = store.ui.state.sheets.filter((x) => x.kind === 'contact-info');
        expect(opened).toHaveLength(1);
        expect(opened[0]!.props).toMatchObject({ acc: ACC, room: threads(store).pane!.jid, nick: 'Rosa', occupantId: 'occ-rosa' });
        await done();
    });

    it('offers Copy link right after Copy in the pane, for a reply with a link only', async () => {
        const { backend, store, view, done } = await page(ROOM);
        try {
            await threads(store).open(TCL9);
            await settle();
            backend.notify('mock', 'threadReply', { jid: ROOM, thread: 'sid-tcl9', nick: 'reed', body: 'Notes at https://wiki.example/tcl9 and www.tcl.tk' });
            await settle();
            await view.updateComplete;
            const pane = view.shadowRoot!.querySelector('aim-thread-pane') as AimThreadPane;
            await pane.updateComplete;
            const rows = [...pane.shadowRoot!.querySelectorAll('aim-message-row')] as AimMessageRow[];
            const linked = rows.find((r) => (r.message?.content?.type === 'text' && r.message.content.body) === 'Notes at https://wiki.example/tcl9 and www.tcl.tk')!;
            const plain = rows.find((r) => r !== linked && r.message?.content?.type === 'text' && !/https?:|www\./.test(r.message.content.body ?? ''))!;
            const menu = (r: AimMessageRow, link?: string) => {
                r.dispatchEvent(new CustomEvent('message-menu', { detail: { key: keyOf(r.message!), x: 1, y: 2, long: false, ...(link ? { link } : {}) }, bubbles: true, composed: true }));
                return store.ui.state.menu!.items;
            };
            const copy = vi.spyOn(store.ui, 'copy').mockResolvedValue();
            const l = menu(linked).map((i) => i.label);
            expect(l.indexOf('Copy link')).toBe(l.indexOf('Copy text') + 1);
            menu(linked).find((i) => i.label === 'Copy link')!.run!();
            expect(copy).toHaveBeenLastCalledWith('https://wiki.example/tcl9', 'Link copied');
            menu(linked, 'https://www.tcl.tk/').find((i) => i.label === 'Copy link')!.run!();
            expect(copy).toHaveBeenLastCalledWith('www.tcl.tk', 'Link copied');
            expect(menu(plain).map((i) => i.label)).not.toContain('Copy link');
        } finally {
            await done();
        }
    });

    it('lists the threads in a sheet and opens one from it', async () => {
        const { store, view, done } = await page();
        store.ui.open('threads', { acc: ACC, chat: MIRA });
        const overlays = document.querySelector('aim-overlays')!;
        const sheetOf = () => overlays.shadowRoot!.querySelector('aim-threads-sheet');
        // The sheet asks for the whole list (roots' words), which comes after the light one.
        await vi.waitFor(async () => {
            const sheet = sheetOf();
            expect(sheet).toBeTruthy();
            await sheet!.updateComplete;
            expect(sheet!.shadowRoot!.querySelector('li .root')?.textContent).toBe('Lovely. Is that the mallard?');
        }, WAIT);
        const sheet = sheetOf()!;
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

describe('"Threads", off by default', () => {
    it('is off unless turned on, and the timeline then pages every row', async () => {
        const { backend, store } = await onMock(MIRA, false);
        expect(preferences(store).get(USE_THREADS)).toBe('0');
        expect(store.timelineScope()).toBeNull();
        store.settings.set(USE_THREADS, '1');
        expect(store.timelineScope()).toBe('');
        await backend.stop();
    });

    it('off: shows the replies made in a thread on the timeline in time order, with no list, menu or footer', async () => {
        const { backend, store, requests } = await onMock(MIRA, false);
        // No thread argument: every row of the chat.
        const asked = requests('message', 'history')[0]!;
        expect(asked).toMatchObject({ acc: ACC, chat: MIRA, tag: `${MIRA}/init` });
        expect('thread' in asked).toBe(false);
        const shown = store.state.messages.map((m) => m.timestamp);
        expect(shown).toEqual(HISTORY[MIRA]!.map((m) => m.timestamp).sort((a, b) => a - b));
        for (const m of IN_THREAD) expect(shown).toContain(m.timestamp);
        const th = threads(store);
        await settle();
        expect(requests('message', 'threads')).toEqual([]);
        expect(th.list).toEqual([]);
        expect(th.summaryFor(ROOT)).toBeNull();
        const chat = store.state.chats.find((c) => c.jid === MIRA)!;
        const labels = menuItems('message', { acc: ACC, chat, message: ROOT }, store).map((i) => i.label);
        expect(labels).not.toContain('Reply in thread');
        expect(labels).not.toContain('Open thread');
        expect(menuItems('chat-header', { acc: ACC, chat }, store).map((i) => i.label)).not.toContain('Threads');
        await backend.stop();
    });

    it('off: a live reply in a thread lands on the timeline', async () => {
        const { backend, store } = await onMock(ROOM, false);
        backend.notify('mock', 'threadReply', { jid: ROOM, thread: 'sid-tcl9', nick: 'reed', body: 'Trying it now.' });
        await settle();
        const last = store.state.messages.at(-1)!;
        expect(last.thread).toBe('sid-tcl9');
        expect(last.content?.type === 'text' && last.content.body).toBe('Trying it now.');
        await backend.stop();
    });

    it('turned on with the chat open, pages the timeline again without the threads’ rows; off again, closes the pane', async () => {
        const { backend, store, requests } = await onMock(MIRA, false);
        expect(store.state.messages.map((m) => m.timestamp)).toContain(IN_THREAD[0]!.timestamp);
        store.settings.set(USE_THREADS, '1');
        await settle();
        expect(requests('message', 'history').filter((r) => r.tag === `${MIRA}/init`).at(-1)).toMatchObject({ thread: '' });
        for (const m of IN_THREAD) expect(store.state.messages.map((x) => x.timestamp)).not.toContain(m.timestamp);
        const th = threads(store);
        await settle();
        expect(th.countFor(ROOT)).toBe(2);
        await th.open(ROOT);
        expect(th.pane).not.toBeNull();
        store.settings.set(USE_THREADS, '0');
        await settle();
        expect(th.pane).toBeNull();
        expect(th.list).toEqual([]);
        expect(store.state.messages.map((m) => m.timestamp)).toContain(IN_THREAD[0]!.timestamp);
        await backend.stop();
    });
});

describe('a root’s thread footer', () => {
    async function view(jid: string, useThreads = true) {
        const { backend, store, requests } = await onMock(jid, useThreads);
        const v = document.createElement('aim-chat-view') as AimChatView;
        const draw = () => {
            const s = store.state;
            v.acc = s.activeAccount;
            v.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
            v.messages = s.messages;
            v.transfers = s.transfers;
            v.uploads = s.uploads;
        };
        v.store = store;
        draw();
        store.subscribe(draw);
        await mount(v);
        await settle(40);
        const rowOf = async (ts: number) => {
            await v.updateComplete;
            const r = [...v.shadowRoot!.querySelectorAll('aim-message-row')].find((x) => x.message?.timestamp === ts) as AimMessageRow;
            await r.updateComplete;
            return r;
        };
        const footerOf = async (ts: number) => (await rowOf(ts)).shadowRoot!.querySelector<HTMLButtonElement>('button.thread');
        const done = async () => {
            await backend.stop();
            v.remove();
        };
        return { backend, store, requests, rowOf, footerOf, done };
    }

    it('says how many replied, who (newest first, up to three) and when the last reply came, from the list and one page per root', async () => {
        const { store, requests, footerOf, done } = await view(ROOM);
        // The count and the last stamp are `message threads`'; who replied is one page of the thread.
        const th = threads(store);
        // The list and the root's page of repliers are two answers apart from the mount.
        await vi.waitFor(() => expect(th.summaryFor(TCL9)?.repliers).toHaveLength(3), WAIT);
        expect(th.list.find((r) => r.thread === 'sid-tcl9')).toMatchObject({ count: 3 });
        expect(requests('message', 'history').filter((r) => r.thread === 'sid-tcl9')).toEqual([
            { acc: ACC, chat: ROOM, thread: 'sid-tcl9', limit: REPLIERS_PAGE },
        ]);
        expect(th.summaryFor(TCL9)).toEqual({
            thread: 'sid-tcl9',
            count: 3,
            lastTs: IN_TCL9.at(-1)!.timestamp,
            repliers: [`${ROOM}/mira`, `${ROOM}/ann`, `${ROOM}/pavel`],
        });
        const f = (await footerOf(TCL9.timestamp))!;
        expect(f.querySelectorAll('.faces aim-avatar')).toHaveLength(3);
        expect([...f.querySelectorAll('aim-avatar')].map((a) => a.nick)).toEqual(['mira', 'ann', 'pavel']);
        expect(f.querySelector('.replies')?.textContent?.trim()).toBe('3 replies');
        expect(f.querySelector('.replies svg')).toBeTruthy();
        expect(f.querySelector('.last .long')?.textContent).toBe(lastReply(IN_TCL9.at(-1)!.timestamp));
        expect(f.querySelector('.last .short')?.textContent).toBe(lastReplyShort(IN_TCL9.at(-1)!.timestamp));
        // A middle dot between them, not a hairline (a black bar on our blue bubble).
        expect(f.querySelector('.sep')?.textContent).toBe('·');
        // A row with no thread under it has no footer.
        expect(await footerOf(HISTORY[ROOM]!.find((m) => m.content?.type === 'text' && (m.content.body ?? '').startsWith('The notifier'))!.timestamp)).toBeNull();
        await done();
    });

    it('moves with a live reply: the count, the newest replier in front, the last reply', async () => {
        const { backend, store, requests, footerOf, done } = await view(ROOM);
        const reads = () => requests('message', 'history').filter((r) => r.thread === 'sid-tcl9').length;
        await vi.waitFor(() => expect(threads(store).summaryFor(TCL9)?.repliers).toHaveLength(3), WAIT);
        const before = reads();
        backend.notify('mock', 'threadReply', { jid: ROOM, thread: 'sid-tcl9', nick: 'reed', body: 'Trying it now.' });
        await vi.waitFor(() => expect(threads(store).summaryFor(TCL9)?.count).toBe(4), WAIT);
        const s = threads(store).summaryFor(TCL9)!;
        expect(s.repliers).toEqual([`${ROOM}/reed`, `${ROOM}/mira`, `${ROOM}/ann`]);
        // Neither the timeline nor a second read of the thread: the event said it all.
        expect(store.state.messages.some((m) => m.thread === 'sid-tcl9')).toBe(false);
        expect(reads()).toBe(before);
        const f = (await footerOf(TCL9.timestamp))!;
        expect(f.querySelector('.replies')?.textContent?.trim()).toBe('4 replies');
        expect(f.querySelector('.last .long')?.textContent).toBe('Last reply just now');
        expect([...f.querySelectorAll('aim-avatar')].map((a) => a.nick)).toEqual(['reed', 'mira', 'ann']);
        await done();
    });

    it('comes under our own room message with a live reply to it, 0 → 1 → 2, without opening the chat again (issue #171)', async () => {
        const { backend, store, footerOf, done } = await view(ROOM);
        await vi.waitFor(() => expect(threads(store).list.length).toBeGreaterThan(0), WAIT);
        // Our message to the room: its stanza-id is the room's, told with the reflection's <Confirmed>.
        let sid = '';
        backend.on('message', 'Confirmed', (a) => {
            if (a.server_id) sid = String(a.server_id);
        });
        void store.api.messageSend(ACC, ROOM, 'Who has the build log?');
        await vi.waitFor(() => expect(sid).not.toBe(''), WAIT);
        const mine = () => store.state.messages.find((m) => m.content?.type === 'text' && m.content.body === 'Who has the build log?')!;
        await vi.waitFor(() => expect(mine().server_id).toBe(sid), WAIT);
        expect(await footerOf(mine().timestamp)).toBeNull();
        // A reply in the thread under it, named by that stanza-id (XEP-0201 + XEP-0461).
        backend.notify('mock', 'threadReply', { jid: ROOM, thread: sid, nick: 'mira', body: 'Here.' });
        await vi.waitFor(async () => expect((await footerOf(mine().timestamp))?.querySelector('.replies')?.textContent?.trim()).toBe('1 reply'), WAIT);
        backend.notify('mock', 'threadReply', { jid: ROOM, thread: sid, nick: 'pavel', body: 'Me too.' });
        await vi.waitFor(async () => expect((await footerOf(mine().timestamp))?.querySelector('.replies')?.textContent?.trim()).toBe('2 replies'), WAIT);
        await done();
    });

    /** A live message in the open chat, as tacky's `message <New>` carries one (the mock stores it too). */
    const live = (backend: Backend, jid: string, message: Record<string, unknown>) => backend.notify('mock', 'message', { jid, message } as never);
    const repliesOf = async (footerOf: (ts: number) => Promise<HTMLButtonElement | null>, ts: number) =>
        (await footerOf(ts))?.querySelector('.replies')?.textContent?.trim() ?? '';

    it('comes under a contact’s live 1:1 message with live replies to it, 0 → 1 → 2 (issue #171)', async () => {
        const { backend, store, footerOf, done } = await view(MIRA);
        await vi.waitFor(() => expect(threads(store).list.length).toBeGreaterThan(0), WAIT);
        live(backend, MIRA, { from_jid: MIRA, origin_id: 'oid-live-root', own_id: 'oid-live-root', server_id: 'sid-live-root', content: { type: 'text', body: 'Anyone seen the ducks?' } });
        const root = () => store.state.messages.find((m) => m.origin_id === 'oid-live-root');
        await vi.waitFor(() => expect(root()).toBeTruthy(), WAIT);
        expect(await footerOf(root()!.timestamp)).toBeNull();
        // In a 1:1 a thread opened from a message is named by its origin-id (THREADS.md §2).
        backend.notify('mock', 'threadReply', { jid: MIRA, thread: 'oid-live-root', body: 'By the pond.' });
        await vi.waitFor(async () => expect(await repliesOf(footerOf, root()!.timestamp)).toBe('1 reply'), WAIT);
        backend.notify('mock', 'threadReply', { jid: MIRA, thread: 'oid-live-root', body: 'Three of them.' });
        await vi.waitFor(async () => expect(await repliesOf(footerOf, root()!.timestamp)).toBe('2 replies'), WAIT);
        // Neither reply is on the timeline: they are the thread's.
        expect(store.state.messages.filter((m) => m.thread === 'oid-live-root')).toEqual([]);
        await done();
    });

    it('comes under a room-mate’s live message with a live reply to it, 0 → 1 (issue #171)', async () => {
        const { backend, store, footerOf, done } = await view(ROOM);
        await vi.waitFor(() => expect(threads(store).list.length).toBeGreaterThan(0), WAIT);
        live(backend, ROOM, { nick: 'reed', server_id: 'sid-live-reed', origin_id: 'oid-live-reed', content: { type: 'text', body: 'Release notes are up.' } });
        const root = () => store.state.messages.find((m) => m.server_id === 'sid-live-reed');
        await vi.waitFor(() => expect(root()).toBeTruthy(), WAIT);
        expect(await footerOf(root()!.timestamp)).toBeNull();
        backend.notify('mock', 'threadReply', { jid: ROOM, thread: 'sid-live-reed', nick: 'mira', body: 'Reading.' });
        await vi.waitFor(async () => expect(await repliesOf(footerOf, root()!.timestamp)).toBe('1 reply'), WAIT);
        await done();
    });

    it('moves with our own reply from another device, in a room and in a 1:1 (issue #171)', async () => {
        for (const [jid, root, thread, from] of [
            [ROOM, TCL9, 'sid-tcl9', `${ROOM}/ann`],
            [MIRA, ROOT, 'oid-mallard', ACC],
        ] as const) {
            const { backend, footerOf, done } = await view(jid);
            const before = (jid === ROOM ? IN_TCL9 : IN_THREAD).length;
            const said = (n: number) => `${n} ${n === 1 ? 'reply' : 'replies'}`;
            await vi.waitFor(async () => expect(await repliesOf(footerOf, root.timestamp)).toBe(said(before)), WAIT);
            // The other device's send, as its carbon or the room's reflection brings it: ours, in the thread.
            live(backend, jid, {
                is_outgoing: true,
                from_jid: from,
                ...(jid === ROOM ? { nick: 'ann' } : {}),
                thread,
                thread_root_ts: root.timestamp,
                reply_id: thread,
                content: { type: 'text', body: 'From my phone.' },
            });
            await vi.waitFor(async () => expect(await repliesOf(footerOf, root.timestamp)).toBe(said(before + 1)), WAIT);
            await done();
        }
    });

    it('counts a reply first told unreadable, once it opens into the thread (<Edited>), 0 → 1 (issue #171)', async () => {
        const { backend, store, footerOf, done } = await view(MIRA);
        await vi.waitFor(() => expect(threads(store).list.length).toBeGreaterThan(0), WAIT);
        live(backend, MIRA, { from_jid: MIRA, origin_id: 'oid-sealed-root', own_id: 'oid-sealed-root', content: { type: 'text', body: 'Keys rotated.' } });
        const root = () => store.state.messages.find((m) => m.origin_id === 'oid-sealed-root');
        await vi.waitFor(() => expect(root()).toBeTruthy(), WAIT);
        // OMEMO could not open the reply yet: a placeholder on the timeline, its thread inside the envelope.
        const at = Date.now() * 1000 + 5;
        live(backend, MIRA, { timestamp: at, from_jid: MIRA, content: { type: 'unreadable', body: '' } });
        await vi.waitFor(() => expect(store.state.messages.some((m) => m.timestamp === at)).toBe(true), WAIT);
        await settle(40);
        expect(await footerOf(root()!.timestamp)).toBeNull();
        // The key came: tacky opens the row in place (sealedOpened) and tells it as <Edited>, now in the thread.
        const opened = { timestamp: at, thread: 'oid-sealed-root', thread_root_ts: root()!.timestamp, reply_id: 'oid-sealed-root', content: { type: 'text', body: 'Got them.' } };
        backend.notify('mock', 'opened', { jid: MIRA, message: opened } as never);
        await vi.waitFor(async () => expect(await repliesOf(footerOf, root()!.timestamp)).toBe('1 reply'), WAIT);
        // And the placeholder leaves the timeline: the reply is the thread's now.
        expect(store.state.messages.some((m) => m.timestamp === at)).toBe(false);
        await done();
    });

    it('counts a reply a reconnect’s catch-up filed into the thread, 3 → 4, without opening the chat again', async () => {
        const { backend, store, requests, footerOf, done } = await view(ROOM);
        const th = threads(store);
        const replies = async () => (await footerOf(TCL9.timestamp))?.querySelector('.replies')?.textContent?.trim();
        await vi.waitFor(async () => expect(await replies()).toBe('3 replies'), WAIT);
        await vi.waitFor(() => expect(th.summaryFor(TCL9)?.repliers).toHaveLength(3), WAIT);
        const emit = (module: string, name: string, args: Record<string, unknown>) => backend.notify('mock', 'emit', { module, name, args: { acc: ACC, ...args } } as never);
        // The session drops and comes up again; the list is asked for at once, before the room's walk.
        emit('conn', 'State', { state: 'disconnected' });
        // Sent a moment later (state/thread-list.ts), nothing pending till then: one sent after the reply is stored would count it.
        const before = requests('message', 'threads').length;
        emit('conn', 'State', { state: 'connected' });
        await waitUntil(() => requests('message', 'threads').length > before);
        await vi.waitFor(() => expect(backend.pendingCount).toBe(0), WAIT);
        const listed = requests('message', 'threads').length;
        // The room's walk stores a reply in the thread, told by no <New>: the footer cannot know yet.
        emit('message', 'CatchupStarted', { jid: ROOM });
        backend.notify('mock', 'threadReply', { jid: ROOM, thread: 'sid-tcl9', nick: 'reed', body: 'Caught up.', catchup: 1 });
        await settle(40);
        expect(await replies()).toBe('3 replies');
        // Its <CatchupDone> for the open room: the list once more, and the root's repliers read again.
        emit('message', 'CatchupDone', { jid: ROOM, count: 1 });
        await vi.waitFor(async () => expect(await replies()).toBe('4 replies'), WAIT);
        await vi.waitFor(() => expect(th.summaryFor(TCL9)?.repliers[0]).toBe(`${ROOM}/reed`), WAIT);
        expect(requests('message', 'threads').length).toBe(listed + 1);
        // Another chat's walk, or one that stored nothing here, asks for nothing.
        emit('message', 'CatchupDone', { jid: MIRA, count: 5 });
        emit('message', 'CatchupDone', { jid: ROOM, count: 0 });
        await settle(40);
        expect(requests('message', 'threads').length).toBe(listed + 1);
        await done();
    });

    it('is not drawn with "Threads" off', async () => {
        const { rowOf, footerOf, done } = await view(ROOM, false);
        expect(await footerOf(TCL9.timestamp)).toBeNull();
        // The replies are rows of the timeline, each quoting the root.
        expect(await footerOf(IN_TCL9[0]!.timestamp)).toBeNull();
        const reply = await rowOf(IN_TCL9[0]!.timestamp);
        expect(reply.shadowRoot!.querySelector('.quote .what')?.textContent).toBe('Anyone got Tcl 9 running under Emscripten yet?');
        await done();
    });

    it('says one reply in the singular, and the last reply relatively', async () => {
        const row = document.createElement('aim-message-row') as AimMessageRow;
        row.message = ROOT;
        row.threadFooter = { count: 1, lastTs: (Date.now() - 3 * 3600_000) * 1000, repliers: [{ jid: MIRA, name: 'Mira' }] };
        await mount(row);
        const f = row.shadowRoot!.querySelector('button.thread')!;
        expect(f.querySelector('.replies')?.textContent?.trim()).toBe('1 reply');
        expect(f.querySelector('.last .long')?.textContent).toBe('Last reply 3 hours ago');
        expect(f.querySelectorAll('aim-avatar')).toHaveLength(1);
        row.remove();
        const now = Date.UTC(2026, 9, 12, 12);
        expect(lastReply((now - 30_000) * 1000, now)).toBe('Last reply just now');
        expect(lastReply((now - 60_000) * 1000, now)).toBe('Last reply 1 minute ago');
        expect(lastReply((now - 5 * 60_000) * 1000, now)).toBe('Last reply 5 minutes ago');
        expect(lastReply((now - 86_400_000) * 1000, now)).toBe('Last reply 1 day ago');
        expect(lastReply((now - 14 * 86_400_000) * 1000, now)).toBe('Last reply 14 days ago');
        expect(lastReply((now - 40 * 86_400_000) * 1000, now)).toMatch(/^Last reply on /);
    });

    it('says the last reply in few words for a narrow row: "just now", "5 min", then a time or a day', () => {
        const now = Date.UTC(2026, 9, 12, 12);
        expect(lastReplyShort((now - 30_000) * 1000, now)).toBe('just now');
        expect(lastReplyShort((now - 60_000) * 1000, now)).toBe('1 min');
        expect(lastReplyShort((now - 5 * 60_000) * 1000, now)).toBe('5 min');
        const twoHours = (now - 2 * 3600_000) * 1000;
        expect(lastReplyShort(twoHours, now)).toBe(stamp(twoHours, now));
        expect(lastReplyShort(twoHours, now)).not.toMatch(/Last reply/);
    });
});

describe('the "Threads" preference', () => {
    it('sits in the Behaviour card, is off by default, and writes use_threads when flipped', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        const overlays = document.createElement('aim-overlays') as AimOverlays;
        overlays.store = store;
        await mount(overlays);
        await settle(30);
        store.ui.open('preferences', { section: 'chats' });
        await overlays.updateComplete;
        const el = overlays.shadowRoot!.querySelector('aim-preferences') as HTMLElement & { updateComplete: Promise<unknown> };
        await el.updateComplete;
        await settle(30);
        await el.updateComplete;
        const toggle = () => el.shadowRoot!.querySelector<HTMLButtonElement>('.card.behaviour .use-threads')!;
        expect(toggle().getAttribute('role')).toBe('switch');
        expect(toggle().getAttribute('aria-checked')).toBe('false');
        toggle().click();
        await settle();
        await el.updateComplete;
        expect(await store.api.settingGet('use_threads')).toBe('1');
        expect(toggle().getAttribute('aria-checked')).toBe('true');
        expect(threads(store).enabled).toBe(true);
        await backend.stop();
        overlays.remove();
    });
});
