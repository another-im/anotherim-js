// @vitest-environment happy-dom
import { mockId } from '../src/protocol/mock/ids.js';
import { keyOf } from '../src/protocol/message-key.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HISTORY } from '../src/protocol/mock/fixtures.js';
import { USE_THREADS } from '../src/state/preferences.js';
import { threads } from '../src/state/threads.js';
import { pins } from '../src/state/pins.js';
import { webapps } from '../src/state/webapps.js';
import type { Message } from '../src/protocol/model.js';
import { menuItems } from '../src/views/menus.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import type { AimThreadPane } from '../src/views/thread-pane.js';
import '../src/views/thread-pane.js';
import { calls, rig, tick, until, type Rig } from './views2-cov-helpers.js';

/*
 * The thread pane's own handling of what its rows ask: the menu of a row in
 * the thread, a swipe to reply, a card's action, the encryption badge,
 * scrolling up for older replies, and Ctrl+Up/Down through the replies
 * from the pane's field.
 */

const MIRA = 'mira@example.org';
const ROOM = 'tacky@conference.another.im';
const ROOT = HISTORY[MIRA]!.find((m) => m.own_id === 'oid-mallard')!;
const IN_THREAD = HISTORY[MIRA]!.filter((m) => m.thread === 'oid-mallard');
const TCL9 = HISTORY[ROOM]!.find((m) => m.server_id === 'sid-tcl9')!;
const IN_TCL9 = HISTORY[ROOM]!.filter((m) => m.thread === 'sid-tcl9');

afterEach(() => {
    document.body.innerHTML = '';
});

interface Pane {
    r: Rig;
    pane: AimThreadPane;
    root: ShadowRoot;
    rows: () => AimMessageRow[];
    fire: (target: Element, type: string, detail: unknown) => CustomEvent;
}

async function paneOn(jid = MIRA, rootRow = ROOT, count = IN_THREAD.length): Promise<Pane> {
    const r = await rig();
    r.store.settings.set(USE_THREADS, '1');
    await r.store.openChat(jid);
    const th = threads(r.store);
    await th.open(rootRow);
    await until(() => th.history.state.messages.length === count);
    const pane = document.createElement('aim-thread-pane') as AimThreadPane;
    pane.store = r.store;
    document.body.append(pane);
    await pane.updateComplete;
    await tick(5);
    await pane.updateComplete;
    const root = pane.shadowRoot!;
    const rows = () => [...root.querySelectorAll<AimMessageRow>('aim-message-row')];
    const fire = (target: Element, type: string, detail: unknown) => {
        const e = new CustomEvent(type, { detail, bubbles: true, composed: true, cancelable: true });
        target.dispatchEvent(e);
        return e;
    };
    return { r, pane, root, rows, fire };
}

describe("the thread pane's reaction chips", () => {
    it('names a 1:1 chip\'s faces, ours too, and gives a room\'s rows none', async () => {
        const { r, rows } = await paneOn();
        const row = rows()[0]!;
        expect(row.avatarAcc).toBe(r.acc);
        expect(Object.keys(row.reactorNames)).toContain(row.avatarAcc);
        const room = await paneOn(ROOM, TCL9, IN_TCL9.length);
        expect(room.rows()[0]!.reactorNames).toEqual({});
    });
});

describe('the thread pane names a 1:1 peer tacky knows no name for (#118)', () => {
    it('by the local part, never the bare JID tacky stands in with', async () => {
        const { r, pane, root, rows, fire } = await paneOn();
        // libtacky before 1.2.17: no roster name, no nick -> the bare JID itself.
        r.backend.notify('mock', 'emit', { module: 'author', name: 'Changed', args: { acc: r.acc, chat: MIRA, from: MIRA, name: MIRA } });
        await tick(5);
        await pane.updateComplete;
        const theirs = IN_THREAD[0]!;
        fire(rows()[0]!, 'message-menu', { key: mockId(theirs.timestamp), x: 1, y: 1, long: false });
        r.store.ui.state.menu!.items[0]!.run();
        await pane.updateComplete;
        const composer = root.querySelector('aim-composer') as HTMLElement & { banner: { title: string } | null };
        expect(composer.banner!.title).toBe('Reply to mira');
    });
});

describe("the thread pane's header (the owner, 2026-12-03: one row)", () => {
    it('is the root quote with a cross to close; no chat name; the quote goes to the root in the chat', async () => {
        const { r, root } = await paneOn();
        const header = root.querySelector('header')!;
        expect(header.querySelector('.subject')).toBeNull();
        expect(header.querySelector('.root .author')!.textContent).toBe('You');
        expect(header.querySelector('.root .body')!.textContent).toBe('Lovely. Is that the mallard?');
        const goto = vi.spyOn(r.store.history, 'gotoReply');
        header.querySelector<HTMLButtonElement>('.root')!.click();
        expect(goto).toHaveBeenCalledWith(keyOf(ROOT));
        header.querySelector<HTMLButtonElement>('.close')!.click();
        expect(threads(r.store).pane).toBeNull();
        await r.stop();
    });
});

describe("a row's menu in the thread pane", () => {
    it("is the timeline's menu, Reply in the thread, no Select nor Open thread, with the reaction bar, each doing its part", async () => {
        const { r, pane, root, rows, fire } = await paneOn();
        expect(rows()).toHaveLength(2);
        const theirs = IN_THREAD[0]!;
        fire(rows()[0]!, 'message-menu', { key: mockId(theirs.timestamp), x: 10, y: 20, long: false });
        const menu = r.store.ui.state.menu!;
        expect(menu).toMatchObject({ x: 10, y: 20 });
        const labels = menu.items.map((i) => i.label);
        // The timeline's own items for the row (the same contributors), less what is the timeline's alone.
        const chat = r.store.state.chats.find((c) => c.jid === MIRA)!;
        const timeline = menuItems('message', { acc: r.acc, chat, message: theirs }, r.store).map((i) => i.label);
        expect(labels).toEqual(timeline.filter((l) => l !== 'Select' && l !== 'Open thread' && l !== 'Reply in thread'));
        expect(labels.slice(0, 3)).toEqual(['Reply', 'Forward…', 'Copy text']);
        expect(labels).toContain('View XML');
        expect(labels).not.toContain('Select');
        const item = (l: string) => menu.items.find((i) => i.label === l)!;
        expect(menu.quick!.emoji.length).toBeGreaterThan(0);
        expect(menu.quick!.mine).toEqual([]);

        // Reply: the banner over the field names Mira and her words.
        menu.items[0]!.run();
        await pane.updateComplete;
        expect(threads(r.store).reply).toMatchObject({ key: mockId(theirs.timestamp), outgoing: false });
        const composer = root.querySelector('aim-composer') as HTMLElement & { banner: { title: string; body: string } | null };
        expect(composer.banner).toMatchObject({ title: 'Reply to Mira', body: 'It is. He comes by every morning.' });

        item('Forward…').run();
        expect(r.store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'forward', props: { chat: MIRA, messageKey: mockId(theirs.timestamp), encryptedFiles: 0 } });

        const copied: string[] = [];
        r.store.ui.copy = async (text: string) => void copied.push(text);
        item('Copy text').run();
        expect(copied).toEqual(['It is. He comes by every morning.']);

        item('View XML').run();
        expect(r.store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'message-xml', props: { chat: MIRA, messageKey: mockId(theirs.timestamp) } });

        menu.quick!.pick('👍');
        await until(() => calls(r, 'message', 'react').length > 0);
        expect(calls(r, 'message', 'react')[0]!.a).toMatchObject({ id: mockId(theirs.timestamp) });
        await r.stop();
    });

    it('a retracted row offers View XML alone, with no reactions; a row not in the thread gets no menu', async () => {
        const { r, pane, rows, fire } = await paneOn();
        const ours = IN_THREAD[1]!;
        r.store.api.messageRetract(r.acc, MIRA, mockId(ours.timestamp));
        await until(() => !!threads(r.store).history.state.messages.find((m) => m.timestamp === ours.timestamp)?.retracted);
        await pane.updateComplete;
        fire(rows()[1]!, 'message-menu', { key: mockId(ours.timestamp), x: 1, y: 2, long: true });
        const menu = r.store.ui.state.menu!;
        // As on the timeline: no Reply, no reactions on a tombstone.
        expect(menu.items.map((i) => i.label)).not.toContain('Reply');
        expect(menu.items.map((i) => i.label)).toContain('View XML');
        expect(menu.quick).toBeUndefined();
        r.store.ui.closeMenu();
        fire(rows()[0]!, 'message-menu', { key: '@12345', x: 1, y: 2, long: false });
        expect(r.store.ui.state.menu).toBeNull();
        // Nor does a swipe reply to it.
        fire(rows()[1]!, 'swipe-reply', { key: mockId(ours.timestamp) });
        expect(threads(r.store).reply).toBeNull();
        await r.stop();
    });
});

describe("the pane's rows", () => {
    it('a swipe on a row replies to it; our own reply says "Reply to You"', async () => {
        const { r, pane, root, rows, fire } = await paneOn();
        fire(rows()[1]!, 'swipe-reply', { key: mockId(IN_THREAD[1]!.timestamp) });
        await pane.updateComplete;
        expect(threads(r.store).reply).toMatchObject({ key: mockId(IN_THREAD[1]!.timestamp), outgoing: true });
        const composer = root.querySelector('aim-composer') as HTMLElement & { banner: { title: string } | null };
        expect(composer.banner!.title).toBe('Reply to You');
        // A swipe on what is not held does nothing.
        fire(rows()[0]!, 'swipe-reply', { key: '@1' });
        expect(threads(r.store).reply!.key).toBe(mockId(IN_THREAD[1]!.timestamp));
        await r.stop();
    });

    it("a card's action acts on its row (a vote on words says it cannot be), and on nothing for a row not held", async () => {
        const { r, rows, fire } = await paneOn();
        fire(rows()[0]!, 'card-action', { key: '@1', action: 'vote', choices: [0] });
        await tick();
        expect(r.store.ui.state.toast).toBe('');
        fire(rows()[0]!, 'card-action', { key: mockId(IN_THREAD[0]!.timestamp), action: 'vote', choices: [0] });
        await until(() => r.store.ui.state.toast !== '');
        expect(r.store.ui.state.toast).toBe('This poll cannot be voted in yet');
        await r.stop();
    });

    it('Unblock and Retry on a refused reply act in the thread pane too (RV18 L2)', async () => {
        const { r, rows, fire } = await paneOn();
        const row = rows()[0]!;
        fire(row, 'unblock-sender', { key: keyOf(row.message!) });
        await tick();
        expect(calls(r, 'blocking', 'unblock').length).toBe(1);
        fire(row, 'retry-message', { key: keyOf(row.message!) });
        await tick();
        expect(calls(r, 'message', 'resend').length + calls(r, 'message', 'retry_upload').length).toBe(1);
        // A row not in the thread: nothing.
        fire(row, 'retry-message', { key: '@1' });
        await tick();
        expect(calls(r, 'message', 'resend').length + calls(r, 'message', 'retry_upload').length).toBe(1);
        await r.stop();
    });

    it("the encryption badge opens the chat's encryption page, and a room's for a room", async () => {
        const one = await paneOn();
        one.fire(one.rows()[0]!, 'open-encryption', {});
        expect(one.r.store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'encryption-info', props: { acc: one.r.acc, jid: MIRA } });
        await one.r.stop();
        document.body.innerHTML = '';
        const room = await paneOn(ROOM, TCL9, IN_TCL9.length);
        room.fire(room.rows()[0]!, 'open-encryption', {});
        expect(room.r.store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'encryption-info', props: { jid: ROOM, room: true } });
        // In a room, a quote of someone else names them as the room does; a face tapped without a nick opens nothing.
        room.fire(room.rows()[0]!, 'open-occupant', { nick: '', occupantId: '' });
        expect(room.r.store.ui.state.sheets.filter((s) => s.kind === 'contact-info')).toEqual([]);
        await room.r.stop();
    });

    it('scrolling near the top asks for older replies', async () => {
        const { r, root } = await paneOn();
        const before = calls(r, 'message', 'history').length;
        const scroll = root.querySelector('.scroll') as HTMLElement;
        scroll.scrollTop = 0;
        scroll.dispatchEvent(new Event('scroll'));
        await until(() => calls(r, 'message', 'history').length > before);
        expect(calls(r, 'message', 'history').at(-1)!.a).toMatchObject({ chat: MIRA, thread: 'oid-mallard' });
        await r.stop();
    });

    it('draws rows plainly once message styling is turned off', async () => {
        const { r, pane, rows } = await paneOn();
        expect(rows()[0]!.plain).toBe(false);
        r.store.settings.set('message_styling', '0');
        await pane.updateComplete;
        expect(rows()[0]!.plain).toBe(true);
        await r.stop();
    });
});

describe("Ctrl+Up and Ctrl+Down in the pane's field", () => {
    it('steps the reply through the replies, newest first, and out past the newest', async () => {
        const { r, pane, root, fire } = await paneOn();
        const th = threads(r.store);
        const composer = root.querySelector('aim-composer')!;
        const scrolled: string[] = [];
        const up = () => fire(composer, 'reply-step', { older: true });
        const down = () => fire(composer, 'reply-step', { older: false });

        // Down with no reply is not the pane's: the field keeps the key.
        expect(down().defaultPrevented).toBe(false);

        expect(up().defaultPrevented).toBe(true);
        expect(th.reply!.key).toBe(mockId(IN_THREAD[1]!.timestamp));
        expect(th.history.state.highlight).toBe(mockId(IN_THREAD[1]!.timestamp));
        for (const row of root.querySelectorAll<HTMLElement>('aim-message-row')) row.scrollIntoView = () => void scrolled.push(row.dataset.ts!);
        up();
        await pane.updateComplete;
        expect(th.reply!.key).toBe(mockId(IN_THREAD[0]!.timestamp));
        expect(scrolled).toEqual([String(IN_THREAD[0]!.timestamp)]);

        // At the oldest held: it stays there, and older replies are asked for.
        expect(th.history.state.olderExhausted).toBe(false);
        const before = calls(r, 'message', 'history').length;
        expect(up().defaultPrevented).toBe(true);
        expect(th.reply!.key).toBe(mockId(IN_THREAD[0]!.timestamp));
        await until(() => calls(r, 'message', 'history').length > before);
        expect(calls(r, 'message', 'history').at(-1)!.a).toMatchObject({ chat: MIRA, thread: 'oid-mallard' });

        down();
        expect(th.reply!.key).toBe(mockId(IN_THREAD[1]!.timestamp));
        expect(down().defaultPrevented).toBe(true);
        expect(th.reply).toBeNull();
        await r.stop();
    });

    it('does nothing without a store, and in an empty thread says there are no replies', async () => {
        const { r, pane, root } = await paneOn();
        const th = threads(r.store);
        th.openPane('a-thread-of-nothing', '', null);
        await until(() => th.history.state.messages.length === 0 && !th.history.state.loadingOlder);
        await pane.updateComplete;
        expect(root.querySelector('.blank')!.textContent).toBe('No replies in this thread yet.');
        // No root known: the header's quote says "Thread", and is no link.
        expect(root.querySelector('.root .body')).toBeNull();
        expect(root.querySelector('.root .author')!.textContent).toBe('Thread');
        expect(root.querySelector<HTMLButtonElement>('.root')!.disabled).toBe(true);
        const e = new CustomEvent('reply-step', { detail: { older: true }, bubbles: true, composed: true, cancelable: true });
        root.querySelector('aim-composer')!.dispatchEvent(e);
        expect(e.defaultPrevented).toBe(false);
        pane.store = null;
        await pane.updateComplete;
        expect(root.querySelector('aim-composer')).toBeNull();
        await r.stop();
    });
});

describe("the thread pane's rows bound as the chat's", () => {
    it('marks a reply pinned in the chat, and unmarks it once unpinned', async () => {
        const { r, pane, rows } = await paneOn();
        const row = rows()[0]!;
        const k = row.dataset.key!;
        expect(row.pinned).toBe(false);
        await pins(r.store).pin(r.acc, MIRA, row.message!);
        await until(() => rows()[0]!.pinned);
        expect(rows()[0]!.pinned).toBe(true);
        await pins(r.store).unpin(r.acc, MIRA, k);
        await until(() => !rows()[0]!.pinned);
        await pane.updateComplete;
        expect(rows()[0]!.pinned).toBe(false);
    });
});

describe("a gateway contact's web apps in the thread pane (docs/webapps.md)", () => {
    it('a web-app action and a web-app response in a row there open the app; a plain response stays disabled', async () => {
        const { r, pane, rows } = await paneOn();
        const open = vi.spyOn(webapps(r.store), 'open').mockResolvedValue();
        const hist = (pane as unknown as { hist: { messages: Message[] } }).hist;
        const i = hist.messages.findIndex((m) => !m.is_outgoing);
        const { encryption: _sealed, ...plain } = hist.messages[i]!;
        hist.messages[i] = {
            ...plain,
            actions: [{ id: '9:b3Blbg', label: 'Open shop', app: true, app_ref: 'ref-inline' }],
            responses: [{ value: 'Shop', label: 'Shop', app: true, app_ref: 'ref-shop' }, { value: 'Small', label: 'Small' }],
        };
        pane.requestUpdate();
        await pane.updateComplete;
        const row = rows().find((x) => !!x.message && keyOf(x.message) === keyOf(hist.messages[i]!))!;
        await row.updateComplete;
        const [action, app, small] = [...row.shadowRoot!.querySelectorAll<HTMLButtonElement>('.bubble .quick-actions button')];
        expect(small!.disabled).toBe(true);
        expect(app!.disabled).toBe(false);
        action!.click();
        await until(() => open.mock.calls.length === 1);
        expect(open.mock.calls[0]![0]).toMatchObject({ acc: r.acc, chat: MIRA, ref: 'ref-inline' });
        app!.click();
        await until(() => open.mock.calls.length === 2);
        expect(open.mock.calls[1]![0]).toMatchObject({ acc: r.acc, chat: MIRA, ref: 'ref-shop' });
        expect(calls(r, 'message', 'select_action')).toEqual([]);
        await r.stop();
    });
});
