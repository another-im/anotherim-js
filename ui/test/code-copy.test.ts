// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Message, StyledBlock, StyledRun } from '../src/protocol/model.js';
import { keyOf } from '../src/protocol/message-key.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { HISTORY } from '../src/protocol/mock/fixtures.js';
import { noticeFor } from '../src/state/calls.js';
import { Store } from '../src/state/store.js';
import { threads } from '../src/state/threads.js';
import { USE_THREADS } from '../src/state/preferences.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/composer.js';
import '../src/views/message-row.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimComposer } from '../src/views/composer.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import type { AimThreadPane } from '../src/views/thread-pane.js';
import { deepActiveElement } from '../src/views/sheet.js';

/*
 * Issue #256: a ``` block in a message has a Copy button that copies the
 * block's text alone -- no fences, no language, its newlines kept, nothing
 * of the message around it -- through the chat's copy ("Copied"); and after
 * a click in a block Ctrl+A (Cmd+A) picks that block alone, until Esc or a
 * click elsewhere. The composer's Ctrl+A is its own.
 */

const run = (text: string): StyledRun => ({ text, styles: [], marker: false });
const CODE = 'const a = 1;\n  return a;\n';
const OTHER = 'SELECT 1;';

function row(over: Partial<Message>): Message {
    return {
        timestamp: 1,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: 'hello' },
        ...over,
    };
}

/** Words, a ```js block, more words: tacky's tree for that body. */
const ONE: StyledBlock[] = [
    { kind: 'plain', runs: [run('Look:')] },
    { kind: 'pre', text: CODE, lang: 'js', fence: true },
    { kind: 'plain', runs: [run('after')] },
];

async function drawRow(styled: StyledBlock[], body = 'x'): Promise<AimMessageRow> {
    const el = document.createElement('aim-message-row') as AimMessageRow;
    document.body.appendChild(el);
    el.message = row({ content: { type: 'text', body }, styled });
    await el.updateComplete;
    return el;
}

/** The `card-action`s the row sends, as the chat view and the thread pane hear them. */
function heard(): Array<Record<string, unknown>> {
    const out: Array<Record<string, unknown>> = [];
    document.addEventListener('card-action', (e) => out.push((e as CustomEvent).detail));
    return out;
}

const ctrlA = (el: Element, meta = false) => {
    const e = new KeyboardEvent('keydown', { key: 'a', ctrlKey: !meta, metaKey: meta, bubbles: true, cancelable: true, composed: true });
    el.dispatchEvent(e);
    return e;
};

/** The words selected, wherever they are. */
function picked(): string {
    const s = document.getSelection();
    return s && s.rangeCount ? s.getRangeAt(0).toString() : '';
}

afterEach(() => {
    document.getSelection()?.removeAllRanges();
    document.body.replaceChildren();
});

describe("a code block's Copy button", () => {
    it('copies exactly the block: no fences, no language, newlines kept, nothing of the message', async () => {
        const got = heard();
        const el = await drawRow(ONE, 'Look:\n```js\n' + CODE + '```\nafter');
        const pre = el.shadowRoot!.querySelector('pre.pre')!;
        const btn = pre.querySelector<HTMLButtonElement>('button.pre-copy')!;
        expect(btn).toBeTruthy();
        expect(btn.type).toBe('button');
        expect(btn.getAttribute('aria-label')).toBe('Copy code');
        // The button adds no text: the block and the body read as before.
        expect(btn.textContent!.trim()).toBe('');
        expect(pre.querySelector('code')!.textContent).toBe(CODE);
        btn.click();
        expect(got).toEqual([{ key: keyOf(el.message!), action: 'copy', text: CODE }]);
    });

    it('goes no further than the button: no tap on the bubble, no caret back to the composer', async () => {
        const el = await drawRow(ONE);
        const beyond = vi.fn();
        el.addEventListener('click', beyond);
        el.shadowRoot!.querySelector<HTMLButtonElement>('button.pre-copy')!.click();
        expect(beyond).not.toHaveBeenCalled();
    });

    it('is on a block inside a quote too, and copies that block alone', async () => {
        const got = heard();
        const el = await drawRow([
            { kind: 'quote', depth: 1, blocks: [{ kind: 'plain', runs: [run('you wrote')] }, { kind: 'pre', text: CODE, lang: '', fence: true }] },
            { kind: 'plain', runs: [run('and?')] },
        ]);
        const btn = el.shadowRoot!.querySelector<HTMLButtonElement>('blockquote.bq pre.pre button.pre-copy')!;
        expect(btn).toBeTruthy();
        btn.click();
        expect(got.map((d) => d.text)).toEqual([CODE]);
    });

    it('gives each of two blocks its own button, each copying its own text', async () => {
        const got = heard();
        const el = await drawRow([
            { kind: 'pre', text: CODE, lang: 'js', fence: true },
            { kind: 'plain', runs: [run('and')] },
            { kind: 'pre', text: OTHER, lang: 'sql', fence: true },
        ]);
        const buttons = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('pre.pre button.pre-copy')];
        expect(buttons.length).toBe(2);
        buttons[1]!.click();
        buttons[0]!.click();
        expect(got.map((d) => d.text)).toEqual([OTHER, CODE]);
    });

    it('copies through the chat\'s copy, the one that says "Copied", on the timeline and in a thread', async () => {
        const MIRA = 'mira@example.org';
        const ROOT = HISTORY[MIRA]!.find((m) => m.own_id === 'oid-mallard')!;
        const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms));
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        store.settings.set(USE_THREADS, '1');
        await store.openChat(MIRA);
        const copy = vi.fn(async () => {});
        store.ui.copy = copy;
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
        document.body.appendChild(view);
        await view.updateComplete;
        backend.notify('mock', 'message', { jid: MIRA, message: { from_jid: MIRA, content: { type: 'text', body: 'on the timeline' }, styled: ONE as never } });
        await settle(60);
        await view.updateComplete;
        const onTimeline = [...view.shadowRoot!.querySelectorAll('aim-message-row')].find(
            (r) => (r as AimMessageRow).message?.content?.body === 'on the timeline',
        ) as AimMessageRow;
        expect(onTimeline).toBeTruthy();
        await onTimeline.updateComplete;
        onTimeline.shadowRoot!.querySelector<HTMLButtonElement>('button.pre-copy')!.click();
        expect(copy).toHaveBeenCalledWith(CODE);

        // On a desk a click in the block keeps the focus there for its Ctrl+A
        // (the feed's click gives the caret back to the field elsewhere), and
        // a character typed still starts the message.
        const width = window.innerWidth;
        (window as { innerWidth: number }).innerWidth = 1100;
        try {
            const pre = onTimeline.shadowRoot!.querySelector<HTMLElement>('pre.pre')!;
            pre.focus();
            pre.querySelector('code')!.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
            expect(deepActiveElement()).toBe(pre);
            expect(ctrlA(pre).defaultPrevented).toBe(true);
            expect(picked()).toBe(CODE);
            pre.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true, composed: true }));
            expect(deepActiveElement()?.localName).toBe('textarea');

            // Ctrl+C stays the block's; Ctrl+V (Cmd+V) goes to the field, as
            // the click gave it the caret before the block took the focus,
            // and the paste then takes the composer's own way (review RVJ-3).
            for (const meta of [false, true]) {
                pre.focus();
                const copyKey = new KeyboardEvent('keydown', { key: 'c', ctrlKey: !meta, metaKey: meta, bubbles: true, cancelable: true, composed: true });
                pre.dispatchEvent(copyKey);
                expect(copyKey.defaultPrevented).toBe(false);
                expect(deepActiveElement()).toBe(pre);
                const pasteKey = new KeyboardEvent('keydown', { key: 'v', ctrlKey: !meta, metaKey: meta, bubbles: true, cancelable: true, composed: true });
                pre.dispatchEvent(pasteKey);
                expect(pasteKey.defaultPrevented).toBe(false);
                const field = deepActiveElement();
                expect(field?.localName).toBe('textarea');
                const paste = new Event('paste', { bubbles: true, cancelable: true, composed: true });
                const shot = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'shot.png', { type: 'image/png' });
                Object.defineProperty(paste, 'clipboardData', { value: { files: [shot], items: [], types: ['Files'], getData: () => '' } });
                field!.dispatchEvent(paste);
                expect(paste.defaultPrevented).toBe(true);
            }
        } finally {
            (window as { innerWidth: number }).innerWidth = width;
        }

        threads(store).openPane('oid-mallard', '', ROOT);
        await settle();
        backend.notify('mock', 'message', {
            jid: MIRA,
            message: { from_jid: MIRA, thread: 'oid-mallard', thread_root_ts: ROOT.timestamp, content: { type: 'text', body: 'in the thread' }, styled: [{ kind: 'pre', text: OTHER, lang: '', fence: true }] },
        });
        await settle(60);
        await view.updateComplete;
        const pane = view.shadowRoot!.querySelector('aim-thread-pane') as AimThreadPane;
        await pane.updateComplete;
        const inThread = [...pane.shadowRoot!.querySelectorAll('aim-message-row')].find(
            (r) => (r as AimMessageRow).message?.content?.body === 'in the thread',
        ) as AimMessageRow;
        expect(inThread).toBeTruthy();
        await inThread.updateComplete;
        inThread.shadowRoot!.querySelector<HTMLButtonElement>('button.pre-copy')!.click();
        await settle();
        expect(copy).toHaveBeenLastCalledWith(OTHER);
    });
});

describe('Ctrl+A in a code block', () => {
    it('after a click in the block, picks its text alone (Cmd+A too)', async () => {
        const el = await drawRow(ONE);
        const pre = el.shadowRoot!.querySelector<HTMLElement>('pre.pre')!;
        // Focusable on a click, no tab stop.
        expect(pre.getAttribute('tabindex')).toBe('-1');
        pre.focus();
        const e = ctrlA(pre);
        expect(e.defaultPrevented).toBe(true);
        expect(picked()).toBe(CODE);
        document.getSelection()?.removeAllRanges();
        expect(ctrlA(pre, true).defaultPrevented).toBe(true);
        expect(picked()).toBe(CODE);
    });

    it('with the focus on the Copy button picks the block too', async () => {
        const el = await drawRow(ONE);
        const btn = el.shadowRoot!.querySelector<HTMLButtonElement>('button.pre-copy')!;
        btn.focus();
        expect(ctrlA(btn).defaultPrevented).toBe(true);
        expect(picked()).toBe(CODE);
    });

    it('picks the block it is in, of two', async () => {
        const el = await drawRow([
            { kind: 'pre', text: CODE, lang: 'js', fence: true },
            { kind: 'pre', text: OTHER, lang: 'sql', fence: true },
        ]);
        const second = el.shadowRoot!.querySelectorAll<HTMLElement>('pre.pre')[1]!;
        second.focus();
        ctrlA(second);
        expect(picked()).toBe(OTHER);
    });

    it('means the page again after Esc and outside the block', async () => {
        const el = await drawRow(ONE);
        const pre = el.shadowRoot!.querySelector<HTMLElement>('pre.pre')!;
        pre.focus();
        expect(el.shadowRoot!.activeElement).toBe(pre);
        pre.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, composed: true }));
        expect(el.shadowRoot!.activeElement).toBeNull();
        // Outside a block nothing takes Ctrl+A: the engine's select-all.
        expect(ctrlA(document.body).defaultPrevented).toBe(false);
        const line = el.shadowRoot!.querySelector('.line')!;
        expect(ctrlA(line).defaultPrevented).toBe(false);
    });

    it("leaves the composer's Ctrl+A to the composer", async () => {
        await drawRow(ONE);
        const c = document.createElement('aim-composer') as AimComposer;
        document.body.appendChild(c);
        await c.updateComplete;
        const area = c.shadowRoot!.querySelector('textarea')!;
        area.value = 'my draft';
        area.focus();
        expect(ctrlA(area).defaultPrevented).toBe(false);
        expect(c.shadowRoot!.activeElement).toBe(area);
    });
});
