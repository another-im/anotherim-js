// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { InboundFrame, JsonValue } from '../src/protocol/frames.js';
import type { Message } from '../src/protocol/model.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { unreadTotal } from '../src/state/unread.js';
import { AimAppShell } from '../src/views/app-shell.js';
import { TapTransport } from './catchup-replay.js';
import { WAIT } from './timing.js';

/*
 * A reconnect and its catch-up through the whole page, as libtacky 1.0.8
 * sends them (the user, 2026-10-21: the desktop app a minute behind the
 * phone on one account, the UI blinking meanwhile "but not always"): the
 * session comes up, the roster's and the bookmarks' fetches each say
 * `chatlist <Changed>`, the contacts' presence comes in, the account's
 * walk stores rows without a `<New>` and closes with a `<CatchupDone>` for
 * each chat it stored rows in and one for the whole account, each room's
 * walk likewise. Counted: what the page asks of libtacky meanwhile --
 * every request queues on the one thread the catch-up runs on -- and
 * whether the open chat's rows stay the elements they were.
 */

const OPEN = 'pavel@another.im';
const nextTask = () => new Promise<void>((r) => setImmediate(r));
const ev = (module: string, name: string, args: Record<string, unknown>): InboundFrame => [
    'event',
    module,
    name,
    { acc: ACCOUNT, ...args } as Record<string, JsonValue>,
];
const item = (jid: string) =>
    ev('chatlist', 'Item', {
        item: { jid, name: jid, groupchat: jid.endsWith('?join'), approved: true, groups: [], last_activity: Date.now() * 1000, unread: 3, unread_mentions: 0 },
    });

describe('a reconnect and its catch-up through the whole page', () => {
    it('asks for the list once per change, reads the open chat once, and keeps its rows', async () => {
        const transport = new TapTransport();
        const backend = new Backend(transport, { timeoutMs: 5000 });
        const store = new Store(backend);
        unreadTotal(store);
        const shell = new AimAppShell();
        shell.store = store;
        document.body.replaceChildren(shell);
        await shell.updateComplete;
        await backend.start();
        await store.begin();
        await store.openChat(OPEN, ACCOUNT);
        // The boot's own session up (the mock says connected 400 ms after
        // the start) and everything it asked for answered: nothing of it
        // left to land among what the reconnect below is counted for.
        await vi.waitFor(() => {
            expect(store.state.connState[ACCOUNT]).toBe('connected');
            expect(backend.pendingCount).toBe(0);
        }, WAIT);
        for (let i = 0; i < 30; i++) await nextTask();
        await vi.waitFor(() => expect(backend.pendingCount).toBe(0), WAIT);
        // happy-dom lays nothing out, so the feed reads as scrolled to the top.
        store.history.loadOlder = () => {};

        // The page read again after the open chat's catch-up holds three
        // rows the walk stored beneath the ones shown.
        const shown = store.state.messages;
        const send = transport.inner.send.bind(transport.inner);
        transport.inner.send = (f) => {
            const a = f[2] as Record<string, unknown>;
            if (f[0] === 'message' && f[1] === 'history' && String(a.tag).endsWith('/fresh')) {
                const mid = shown[Math.floor(shown.length / 2)]!.timestamp;
                const extra: Message[] = [1, 2, 3].map((k) => ({ ...shown[0]!, timestamp: mid - k, content: { type: 'text', body: `stored ${k}` } }));
                const page = [...shown, ...extra].sort((x, y) => x.timestamp - y.timestamp);
                setTimeout(() => transport.deliver(['result', f[3] as number, page as unknown as JsonValue]), 1);
                return;
            }
            send(f);
        };
        const view = shell.shadowRoot!.querySelector('aim-chat-view')!;
        const feed = () =>
            new Map([...view.shadowRoot!.querySelectorAll<HTMLElement & { message?: Message }>('aim-message-row')].map((r) => [r.message!.timestamp, r]));
        const before = feed();
        expect(before.size).toBeGreaterThan(4);

        const contacts = Array.from({ length: 40 }, (_, i) => `c${i}@example.org`);
        const rooms = Array.from({ length: 10 }, (_, i) => `room${i}@conference.example.org?join`);
        const ts = Date.now() * 1000 - 3600e6;
        const frames: InboundFrame[] = [
            ev('conn', 'State', { state: 'disconnected' }),
            ev('presence', 'Changed', { action: 'clear' }),
            ev('conn', 'State', { state: 'connecting' }),
            ev('conn', 'State', { state: 'authenticating' }),
            ev('conn', 'State', { state: 'connected' }),
            ev('roster', 'Changed', { action: 'clear' }),
            ev('chatlist', 'Changed', {}),
            ev('bookmarks', 'Changed', { action: 'clear' }),
            ev('chatlist', 'Changed', {}),
            ...contacts.flatMap((jid) => [ev('presence', 'Changed', { jid, show: 'available', status: '' }), item(jid)]),
            ev('message', 'CatchupStarted', { jid: '' }),
            ...Array.from({ length: 100 }, (_, i) => ev('message', 'Status', { jid: contacts[i % 10], timestamp: ts + i, remote_status: 'displayed' })),
            ...Array.from({ length: 20 }, (_, i) => ev('message', 'Reactions', { jid: contacts[i % 10], timestamp: ts + i, reactions: {} })),
            ...contacts.slice(0, 10).flatMap((jid) => [ev('message', 'CatchupDone', { jid, count: 30 }), item(jid)]),
            ev('message', 'CatchupDone', { jid: OPEN, count: 3 }),
            item(OPEN),
            ev('message', 'CatchupDone', { jid: '', count: 303 }),
            ...rooms.flatMap((jid) => [
                ev('muc', 'Joined', { jid: jid.replace('?join', ''), nick: 'ann' }),
                ev('message', 'CatchupStarted', { jid }),
                ev('message', 'CatchupDone', { jid, count: 20 }),
                item(jid),
            ]),
        ];
        transport.sent = [];
        // As the shell hands them over: a few frames a run.
        for (let i = 0; i < frames.length; i += 4) {
            for (const f of frames.slice(i, i + 4)) transport.deliver(f);
            await nextTask();
        }
        for (let i = 0; i < 10; i++) await nextTask();
        // The open chat's page read again and drawn with the three stored rows,
        // then a while longer for any ask that should not come.
        await vi.waitFor(() => expect(feed().size).toBe(before.size + 3), WAIT);
        await new Promise((r) => setTimeout(r, 300));
        transport.inner.send = send;

        const asked: Record<string, number> = {};
        for (const f of transport.sent) asked[`${f[0]}.${f[1]}`] = (asked[`${f[0]}.${f[1]}`] ?? 0) + 1;
        // The list: the store's re-read on `connected` and one read shared
        // by the list and the unread count for the two <Changed>s that came
        // while it was out (it was seven with the tray's in the app, five here).
        expect(asked['chatlist.get']).toBeLessThanOrEqual(2);
        // The open chat: the newest page once, not again for the account's
        // close, and nothing cancelled.
        expect(asked['message.history']).toBe(1);
        expect(asked['message.cancel'] ?? 0).toBe(0);
        // Nothing asked per contact, per receipt or per room.
        expect(Object.values(asked).reduce((a, b) => a + b, 0)).toBeLessThan(40);

        // Every row shown before is the element it was, holding its own message.
        const after = feed();
        expect(after.size).toBe(before.size + 3);
        for (const [stamp, el] of before) {
            expect(after.get(stamp)).toBe(el);
            expect(el.message!.timestamp).toBe(stamp);
        }
        await backend.stop();
        document.body.replaceChildren();
    }, 60_000);
});
