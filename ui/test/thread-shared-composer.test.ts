// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import { keyOf } from '../src/protocol/message-key.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { HISTORY } from '../src/protocol/mock/fixtures.js';
import { drafts } from '../src/state/drafts.js';
import { Store } from '../src/state/store.js';
import { threads } from '../src/state/threads.js';
import { THREAD_AUTO_OPEN, USE_THREADS } from '../src/state/preferences.js';
import '../src/views/chat-view.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimComposer } from '../src/views/composer.js';
import type { AimThreadPane } from '../src/views/thread-pane.js';
import { WAIT } from './timing.js';

/*
 * The owner, 2026-12-03: one composer on a wide window, under the timeline
 * and the thread, rather than two. While the thread pane is open the field
 * writes into the thread, the chip "In thread: AUTHOR: WORDS" over it; its
 * cross or Escape on an empty field give the field to the chat, the pane
 * staying open; a press in the pane or a reply picked there give it back.
 * The thread's words and files and the chat's draft are kept apart: the
 * field swaps, it never mixes them.
 */

const ACC = 'ann@another.im';
const MIRA = 'mira@example.org';
const ROOT = HISTORY[MIRA]!.find((m) => m.own_id === 'oid-mallard')!;
const IN_THREAD = HISTORY[MIRA]!.filter((m) => m.thread === 'oid-mallard');

const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms));
async function until(test: () => boolean, ms = WAIT.timeout): Promise<void> {
    const end = Date.now() + ms;
    while (!test() && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
}

let wide = true;
beforeEach(() => {
    wide = true;
    vi.stubGlobal('matchMedia', (q: string) => ({
        matches: /min-width:\s*960px/.test(q) ? wide : false,
        media: q,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
    }));
});
afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
});

async function rig() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const sent: Array<{ n: string; a: Args }> = [];
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'request').mockImplementation((m, n, a) => {
        sent.push({ n, a: a ?? {} });
        return request(m, n, a);
    });
    store.settings.set(USE_THREADS, '1');
    await store.openChat(MIRA);
    const view = document.createElement('aim-chat-view') as AimChatView;
    const draw = () => {
        const s = store.state;
        view.acc = s.activeAccount;
        view.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
        view.messages = s.messages;
        view.transfers = s.transfers;
        view.uploads = s.uploads;
    };
    view.store = store;
    draw();
    store.subscribe(draw);
    document.body.appendChild(view);
    const th = threads(store);
    th.openPane('oid-mallard', '', ROOT);
    await until(() => th.history.state.messages.length === IN_THREAD.length);
    await redraw(view);
    const pane = () => view.shadowRoot!.querySelector('aim-thread-pane') as AimThreadPane;
    await pane().updateComplete;
    const chip = () => view.shadowRoot!.querySelector<HTMLElement>('.shared-composer .thread-target');
    const field = () => view.shadowRoot!.querySelector('aim-composer') as AimComposer;
    const fire = (el: Element, type: string, detail: unknown = {}) =>
        el.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true, cancelable: true }));
    const type = async (text: string) => {
        // Into the field itself: words only told of leave it empty until some redraw of the chat fills it,
        // and a redraw between "kept" and "" (the mock's own events, on a loaded machine) then left them there.
        const area = field().shadowRoot!.querySelector('textarea')!;
        area.value = text;
        area.dispatchEvent(new Event('input', { bubbles: true }));
        await redraw(view);
    };
    return { backend, store, sent, view, th, pane, chip, field, fire, type };
}

async function redraw(view: AimChatView) {
    await view.updateComplete;
    await settle();
    await view.updateComplete;
}

describe('one composer under the timeline and the thread (wide)', () => {
    it("writes into the thread under its chip; the pane has none of its own showing; the chat's draft untouched", async () => {
        const r = await rig();
        expect(r.th.target).toBe('thread');
        expect(r.chip()!.textContent).toContain('In thread:');
        expect(r.chip()!.textContent).toContain('Lovely. Is that the mallard?');
        // Under both: after the timeline-and-thread row, not inside the timeline's column.
        expect(r.field().closest('.shared-composer')).not.toBeNull();
        expect(r.view.shadowRoot!.querySelector('.main aim-composer')).toBeNull();
        expect(r.field().classList.contains('thread-composer')).toBe(true);
        await r.type('into the thread');
        expect(r.th.text).toBe('into the thread');
        expect(drafts(r.store).get(ACC, MIRA).text).toBe('');
        r.fire(r.field(), 'compose', { mentions: [] });
        await until(() => r.sent.some((s) => s.n === 'send' && s.a.body === 'into the thread'));
        expect(r.sent.find((s) => s.n === 'send' && s.a.body === 'into the thread')!.a).toMatchObject({ chat: MIRA, thread: 'oid-mallard' });
        await r.backend.stop();
    });

    it("the chip's cross gives the field to the chat, the pane open; a press in the pane gives it back; the two drafts kept apart", async () => {
        const r = await rig();
        await r.type('thread words');
        r.chip()!.querySelector<HTMLButtonElement>('.drop')!.click();
        await redraw(r.view);
        expect(r.th.target).toBe('chat');
        expect(r.th.pane).not.toBeNull();
        expect(r.chip()).toBeNull();
        expect(r.field().classList.contains('thread-composer')).toBe(false);
        await r.type('chat words');
        expect(drafts(r.store).get(ACC, MIRA).text).toBe('chat words');
        expect(r.th.text).toBe('thread words');
        r.pane().dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true }));
        await redraw(r.view);
        expect(r.th.target).toBe('thread');
        expect(r.chip()).not.toBeNull();
        expect(r.field().value).toBe('thread words');
        expect(drafts(r.store).get(ACC, MIRA).text).toBe('chat words');
        await r.backend.stop();
    });

    it('Escape on an empty field gives it to the chat; not while words are in it', async () => {
        const r = await rig();
        await r.type('kept');
        r.field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true, cancelable: true }));
        await redraw(r.view);
        expect(r.th.target).toBe('thread');
        await r.type('');
        r.field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true, cancelable: true }));
        await redraw(r.view);
        expect(r.th.target).toBe('chat');
        await r.backend.stop();
    });

    it("a reply picked on a pane row, ours or theirs, makes the thread the target again; one on the timeline, the chat", async () => {
        const r = await rig();
        r.th.setTarget('chat');
        await redraw(r.view);
        for (const target of IN_THREAD) {
            r.th.setTarget('chat');
            const row = [...r.pane().shadowRoot!.querySelectorAll('aim-message-row')].find(
                (x) => (x as unknown as { message?: { timestamp: number } }).message?.timestamp === target.timestamp,
            )!;
            r.fire(row, 'swipe-reply', { key: keyOf(target) });
            await redraw(r.view);
            expect(r.th.target).toBe('thread');
            expect(r.th.reply?.key).toBe(keyOf(target));
            expect(r.chip()).not.toBeNull();
        }
        // A reply on the timeline: the chat's.
        drafts(r.store).replyTo(ACC, MIRA, ROOT);
        await redraw(r.view);
        await redraw(r.view);
        expect(r.th.target).toBe('chat');
        expect(r.chip()).toBeNull();
        await r.backend.stop();
    });

    it("the pane's menu is the timeline's: Edit on our own row edits it in the one field, the chat's; Reply answers in the thread", async () => {
        const r = await rig();
        const ours = IN_THREAD.find((m) => m.is_outgoing)!;
        const row = [...r.pane().shadowRoot!.querySelectorAll('aim-message-row')].find(
            (x) => (x as unknown as { message?: { timestamp: number } }).message?.timestamp === ours.timestamp,
        )!;
        r.fire(row, 'message-menu', { key: keyOf(ours), x: 1, y: 1, long: false });
        const menu = r.store.ui.state.menu!;
        const labels = menu.items.map((i) => i.label);
        expect(labels).toContain('Edit');
        expect(labels).not.toContain('Select');
        menu.items.find((i) => i.label === 'Edit')!.run();
        await redraw(r.view);
        await redraw(r.view);
        expect(drafts(r.store).get(ACC, MIRA).editing).toBeTruthy();
        expect(r.th.target).toBe('chat');
        r.fire(row, 'message-menu', { key: keyOf(ours), x: 1, y: 1, long: false });
        r.store.ui.state.menu!.items.find((i) => i.label === 'Reply')!.run();
        await redraw(r.view);
        expect(r.th.target).toBe('thread');
        expect(r.th.reply?.key).toBe(keyOf(ours));
        await r.backend.stop();
    });

    it("files go where the field writes: the thread's tray, or the chat's", async () => {
        const r = await rig();
        const png = (n: string) => new File([new Uint8Array([1, 2, 3])], n, { type: 'image/png' });
        r.fire(r.field(), 'attach', { files: [png('t.png')] });
        expect(r.th.tray.map((q) => q.name)).toEqual(['t.png']);
        expect(drafts(r.store).get(ACC, MIRA).tray).toEqual([]);
        r.th.setTarget('chat');
        await redraw(r.view);
        r.fire(r.field(), 'attach', { files: [png('c.png')] });
        expect(drafts(r.store).get(ACC, MIRA).tray.map((q) => q.name)).toEqual(['c.png']);
        expect(r.th.tray.map((q) => q.name)).toEqual(['t.png']);
        await r.backend.stop();
    });

    it("a double click on the timeline answers in the chat: the field is the chat's, not the thread's", async () => {
        const r = await rig();
        const row = [...r.view.shadowRoot!.querySelectorAll('aim-message-row')].find((x) => (x as { message?: { thread?: string } }).message && !(x as { message?: { thread?: string } }).message!.thread)!;
        row.shadowRoot!.querySelector('.row')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true, button: 0 }));
        await redraw(r.view);
        expect(r.th.target).toBe('chat');
        expect(drafts(r.store).get(ACC, MIRA).reply).not.toBeNull();
        expect(r.field().classList.contains('thread-composer')).toBe(false);
        await r.backend.stop();
    });

    it("the pane closed: no chip, the chat's composer in the timeline's column", async () => {
        const r = await rig();
        r.th.close();
        await redraw(r.view);
        expect(r.chip()).toBeNull();
        expect(r.view.shadowRoot!.querySelector('.shared-composer')).toBeNull();
        expect(r.view.shadowRoot!.querySelector('.main aim-composer')).not.toBeNull();
        await r.backend.stop();
    });

    it('opened by itself on a reply while the reader types in the chat: the field stays the chat\'s until it is empty', async () => {
        const r = await rig();
        r.th.close();
        await redraw(r.view);
        r.store.settings.set(THREAD_AUTO_OPEN, '1');
        drafts(r.store).setText(ACC, MIRA, 'half a sentence');
        r.backend.notify('mock', 'threadReply', { jid: MIRA, thread: 'oid-mallard', body: 'He is back!' });
        await until(() => !!r.th.pane);
        await redraw(r.view);
        expect(r.th.target).toBe('chat');
        expect(r.field().value).toBe('half a sentence');
        // The chip at once, offered (dimmed), not the target.
        const offered = () => r.view.shadowRoot!.querySelector<HTMLButtonElement>('.shared-composer .thread-target.offered');
        expect(offered()!.textContent!.trim()).toBe('Thread opened · tap to write there');
        expect(r.field().classList.contains('thread-composer')).toBe(false);
        await r.type('');
        expect(r.th.target).toBe('thread');
        expect(offered()).toBeNull();
        expect(r.chip()!.textContent).toContain('In thread:');
        await r.backend.stop();
    });

    it('the offered chip pressed: the thread is the target, the chat keeps its words', async () => {
        const r = await rig();
        r.th.close();
        await redraw(r.view);
        r.store.settings.set(THREAD_AUTO_OPEN, '1');
        drafts(r.store).setText(ACC, MIRA, 'half a sentence');
        r.backend.notify('mock', 'threadReply', { jid: MIRA, thread: 'oid-mallard', body: 'He is back!' });
        await until(() => !!r.th.pane);
        await redraw(r.view);
        r.view.shadowRoot!.querySelector<HTMLButtonElement>('.thread-target.offered')!.click();
        await redraw(r.view);
        expect(r.th.target).toBe('thread');
        expect(r.field().classList.contains('thread-composer')).toBe(true);
        expect(r.view.shadowRoot!.querySelector('.thread-target.offered')).toBeNull();
        expect(drafts(r.store).get(ACC, MIRA).text).toBe('half a sentence');
        await r.backend.stop();
    });
});

describe('narrow: the thread over the chat keeps its own composer', () => {
    it('no shared composer, no chip; the pane writes into the thread', async () => {
        wide = false;
        const r = await rig();
        expect(r.view.shadowRoot!.querySelector('.shared-composer')).toBeNull();
        expect(r.view.shadowRoot!.querySelector('.main aim-composer')).not.toBeNull();
        expect(r.pane().shadowRoot!.querySelector('aim-composer.thread-composer')).not.toBeNull();
        await r.backend.stop();
    });
});

/*
 * The owner, 2026-12-05 (0.9.4, Android): a thread just opened had words in
 * its field he had not typed there. Every thread keeps its own words, the
 * chat its own, and a field never carries another's: a thread's are there
 * again when it opens again (after another thread, after the pane closed),
 * and its field is a new one for each thread.
 */
describe("each thread's words are its own", () => {
    const OTHER = 'oid-other-thread';
    const paneField = (r: Awaited<ReturnType<typeof rig>>) => r.pane().shadowRoot!.querySelector('aim-composer.thread-composer') as AimComposer;

    it('narrow: the pane field holds only the open thread\'s words, the chat\'s stay the chat\'s', async () => {
        wide = false;
        const r = await rig();
        const chatField = () => r.view.shadowRoot!.querySelector('.main aim-composer') as AimComposer;
        r.fire(chatField(), 'draft-input', { text: 'chat words' });
        await redraw(r.view);
        expect(paneField(r).value).toBe('');
        const first = paneField(r);
        r.fire(first, 'draft-input', { text: 'words for the mallard' });
        expect(r.th.text).toBe('words for the mallard');
        // Another thread: an empty field, a new one, nothing of the mallard's.
        r.th.openPane(OTHER, '', null);
        await redraw(r.view);
        await r.pane().updateComplete;
        expect(r.th.text).toBe('');
        expect(paneField(r)).not.toBe(first);
        expect(paneField(r).value).toBe('');
        r.fire(paneField(r), 'draft-input', { text: 'other words' });
        // Back: the mallard's words, the other's kept for it.
        r.th.openPane('oid-mallard', '', ROOT);
        await redraw(r.view);
        await r.pane().updateComplete;
        expect(paneField(r).value).toBe('words for the mallard');
        // Closed and opened again: still its own.
        r.th.close();
        await redraw(r.view);
        expect(r.view.shadowRoot!.querySelector('aim-thread-pane')).toBeNull();
        expect(chatField().value).toBe('chat words');
        r.th.openPane('oid-mallard', '', ROOT);
        await redraw(r.view);
        await r.pane().updateComplete;
        expect(paneField(r).value).toBe('words for the mallard');
        r.th.openPane(OTHER, '', null);
        await redraw(r.view);
        await r.pane().updateComplete;
        expect(paneField(r).value).toBe('other words');
        expect(drafts(r.store).get(ACC, MIRA).text).toBe('chat words');
        await r.backend.stop();
    });

    it('a thread\'s words sent are gone from it, and from no other', async () => {
        wide = false;
        const r = await rig();
        r.th.openPane(OTHER, '', null);
        await redraw(r.view);
        r.th.setText('kept for the other');
        r.th.openPane('oid-mallard', '', ROOT);
        await redraw(r.view);
        await r.pane().updateComplete;
        r.th.setText('sent from the mallard');
        r.fire(paneField(r), 'compose', { mentions: [] });
        await until(() => r.sent.some((s) => s.n === 'send' && s.a.body === 'sent from the mallard'));
        expect(r.th.text).toBe('');
        r.th.openPane(OTHER, '', null);
        expect(r.th.text).toBe('kept for the other');
        await r.backend.stop();
    });

    it('wide: the one field swaps to the open thread\'s words, never the last thread\'s', async () => {
        const r = await rig();
        await r.type('mallard words');
        const first = r.field();
        r.th.openPane(OTHER, '', null);
        await redraw(r.view);
        expect(r.field().classList.contains('thread-composer')).toBe(true);
        expect(r.field()).not.toBe(first);
        expect(r.field().value).toBe('');
        r.th.openPane('oid-mallard', '', ROOT);
        await redraw(r.view);
        expect(r.field().value).toBe('mallard words');
        expect(drafts(r.store).get(ACC, MIRA).text).toBe('');
        await r.backend.stop();
    });
});
