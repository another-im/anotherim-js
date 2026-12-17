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
import '../src/views/message-row.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import type { AimThreadPane } from '../src/views/thread-pane.js';

/*
 * Issue #256: a ``` block in a message has a Copy button that copies the
 * block's text alone -- no fences, no language, its newlines kept, nothing
 * of the message around it -- through the chat's copy ("Copied").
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

afterEach(() => document.body.replaceChildren());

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
