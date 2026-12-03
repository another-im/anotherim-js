// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import { keyOf } from '../src/protocol/message-key.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { HISTORY } from '../src/protocol/mock/fixtures.js';
import { drafts } from '../src/state/drafts.js';
import { Store } from '../src/state/store.js';
import { threads } from '../src/state/threads.js';
import { USE_THREADS } from '../src/state/preferences.js';
import '../src/views/chat-view.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimThreadPane } from '../src/views/thread-pane.js';
import { WAIT } from './timing.js';

/*
 * The owner, 2026-12-03: a reply picked on a row in the thread pane -- ours
 * or the bot's -- went out on the chat's timeline, not in the thread. The
 * pane's Reply set the pane's banner but left the caret nowhere, and the
 * words typed next were the chat's field's (chat-view `#onStrayKey`). Now
 * the caret goes into the pane's field, a key typed with the focus nowhere
 * goes there too while a thread is open, and Send sends into the thread.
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

afterEach(() => {
    document.body.innerHTML = '';
});

/** The element holding the focus, through every shadow root. */
function deepActive(): Element | null {
    let a: Element | null = document.activeElement;
    while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
    return a;
}

/** Whether `el` is inside `host` (through shadow roots). */
function within(el: Element | null, host: Element): boolean {
    let n: Node | null = el;
    while (n) {
        if (n === host) return true;
        n = n.parentNode ?? (n instanceof ShadowRoot ? n.host : null);
    }
    return false;
}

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
    threads(store).openPane('oid-mallard', '', ROOT);
    await until(() => threads(store).history.state.messages.length === IN_THREAD.length);
    await view.updateComplete;
    await settle();
    await view.updateComplete;
    const pane = view.shadowRoot!.querySelector('aim-thread-pane') as AimThreadPane;
    await pane.updateComplete;
    await settle();
    return { backend, store, sent, view, pane };
}

describe('a reply picked in the thread pane stays in the thread', () => {
    for (const whose of ['ours', 'theirs'] as const) {
        it(`on ${whose} row: the caret goes to the pane's field, and Send sends into the thread`, async () => {
            const { backend, store, sent, view, pane } = await rig();
            const target = IN_THREAD.find((m) => m.is_outgoing === (whose === 'ours'))!;
            const row = [...pane.shadowRoot!.querySelectorAll('aim-message-row')].find(
                (r) => (r as unknown as { message?: { timestamp: number } }).message?.timestamp === target.timestamp,
            )!;
            row.dispatchEvent(new CustomEvent('message-menu', { detail: { key: keyOf(target), x: 1, y: 1, long: false }, bubbles: true, composed: true }));
            const menu = store.ui.state.menu!;
            expect(menu.items[0]!.label).toBe('Reply');
            menu.items[0]!.run();
            await pane.updateComplete;
            await settle();
            expect(threads(store).reply?.key).toBe(keyOf(target));
            // The pane's field has the caret, not the chat's.
            const chatField = view.shadowRoot!.querySelector('.main aim-composer, aim-composer:not(aim-thread-pane aim-composer)');
            expect(within(deepActive(), pane)).toBe(true);
            // A key typed with the focus put nowhere goes to the pane's field too.
            (document.activeElement as HTMLElement | null)?.blur();
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true }));
            await settle();
            expect(within(deepActive(), pane)).toBe(true);
            if (chatField) expect(within(deepActive(), chatField)).toBe(false);
            threads(store).setText('yes');
            threads(store).send();
            await until(() => sent.some((s) => s.n === 'send' && s.a.body === 'yes'));
            const send = sent.find((s) => s.n === 'send' && s.a.body === 'yes')!.a;
            expect(send).toMatchObject({ chat: MIRA, thread: 'oid-mallard', reply_to_id: keyOf(target) });
            // Nothing in the chat's own draft.
            expect(drafts(store).get(ACC, MIRA).reply ?? null).toBeNull();
            // The row is the thread's, not the timeline's.
            await until(() => threads(store).history.state.messages.some((m) => m.content?.type === 'text' && (m.content as { body?: string }).body === 'yes'));
            expect(store.history.state.messages.some((m) => m.content?.type === 'text' && (m.content as { body?: string }).body === 'yes')).toBe(false);
            await backend.stop();
        });
    }

    it("a reply on the chat's timeline to a thread's root stays the timeline's", async () => {
        const { backend, store, sent } = await rig();
        threads(store).close();
        drafts(store).replyTo(ACC, MIRA, ROOT);
        drafts(store).setText(ACC, MIRA, 'plain');
        drafts(store).send(ACC, MIRA);
        await until(() => sent.some((s) => s.n === 'send' && s.a.body === 'plain'));
        const send = sent.find((s) => s.n === 'send' && s.a.body === 'plain')!.a;
        expect(send).toMatchObject({ chat: MIRA, reply_to_id: keyOf(ROOT) });
        expect(send.thread).toBeUndefined();
        await backend.stop();
    });
});
