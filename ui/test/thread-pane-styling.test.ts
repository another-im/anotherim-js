// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { HISTORY } from '../src/protocol/mock/fixtures.js';
import { noticeFor } from '../src/state/calls.js';
import { Store } from '../src/state/store.js';
import { threads } from '../src/state/threads.js';
import { USE_THREADS } from '../src/state/preferences.js';
import '../src/views/chat-view.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import type { AimThreadPane } from '../src/views/thread-pane.js';

/*
 * The owner, 2026-12-03, over a thread's reply with `length` in it: "the
 * thread pane shows raw backticks, the timeline styles it". It does not: the
 * pane's rows are the timeline's own (message-feed.ts `messageRow`, one
 * `aim-message-row` with one body renderer), so XEP-0393 is drawn the same --
 * the code in a monospace face, its backticks kept but dimmed (§8 of the XEP
 * recommends they stay, styled.ts) -- and the words are the timeline's size.
 * This holds it so.
 */

const MIRA = 'mira@example.org';
const ROOT = HISTORY[MIRA]!.find((m) => m.own_id === 'oid-mallard')!;
const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms));

const BODY = 'It says `length` and *bold*';
const STYLED = [
    {
        kind: 'plain',
        runs: [
            { text: 'It says ', styles: [], marker: false },
            { text: '`', styles: ['mono'], marker: true },
            { text: 'length', styles: ['mono'], marker: false },
            { text: '`', styles: ['mono'], marker: true },
            { text: ' and ', styles: [], marker: false },
            { text: '*', styles: ['bold'], marker: true },
            { text: 'bold', styles: ['bold'], marker: false },
            { text: '*', styles: ['bold'], marker: true },
        ],
    },
];

describe('a styled reply in the thread pane', () => {
    it('is drawn by the same row as on the timeline: code in mono, bold in bold, the markers dimmed', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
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
            view.callNotice = noticeFor(s.callNotices, s.activeAccount, s.openChat);
        };
        view.store = store;
        draw();
        store.subscribe(draw);
        document.body.appendChild(view);
        await view.updateComplete;
        threads(store).openPane('oid-mallard', '', ROOT);
        await settle();
        backend.notify('mock', 'message', {
            jid: MIRA,
            message: { from_jid: MIRA, thread: 'oid-mallard', thread_root_ts: ROOT.timestamp, content: { type: 'text', body: BODY }, styled: STYLED },
        });
        await settle(60);
        await view.updateComplete;
        const pane = view.shadowRoot!.querySelector('aim-thread-pane') as AimThreadPane;
        await pane.updateComplete;
        const row = [...pane.shadowRoot!.querySelectorAll('aim-message-row')].find((r) => (r as AimMessageRow).message?.content?.body === BODY) as AimMessageRow;
        expect(row).toBeTruthy();
        await row.updateComplete;
        const body = row.shadowRoot!.querySelector('.body.body--styled')!;
        expect(body).not.toBeNull();
        expect(body.querySelector('.s-mono:not(.marker)')!.textContent).toBe('length');
        expect(body.querySelector('.s-bold:not(.marker)')!.textContent).toBe('bold');
        expect([...body.querySelectorAll('.marker')].map((m) => m.textContent).join('')).toBe('``**');
        // The same element and flags as a timeline row: one renderer.
        const timeline = view.shadowRoot!.querySelector('.rows aim-message-row') as AimMessageRow;
        expect(row.constructor).toBe(timeline.constructor);
        expect(row.plain).toBe(timeline.plain);
        await backend.stop();
        view.remove();
    });
});
