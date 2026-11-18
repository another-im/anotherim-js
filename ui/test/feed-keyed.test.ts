// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimMessageRow } from '../src/views/message-row.js';

/*
 * The flicker during a catch-up (the user, 2026-10-21: "UI blinks/flickers
 * when sync is in progress but not always"). A catch-up that stored
 * anything reads the open chat's newest page again and swaps it in
 * (history.ts #reconcile -> #refresh -> #swapIn): rows the sync stored
 * beneath the ones on screen come in between them, and rows older than
 * the page go from the top. The feed drew its rows by position, so every
 * row after the first change was handed another message: each bubble
 * redrew another's words, picture and height, and a row whose kind
 * changed at its place (a day heading where a message was) was torn down
 * and made again -- the whole feed blinked, and only when the page moved
 * rows (a sync that brought nothing changed no place). Keyed by the row's
 * own stamp, a row stays the element it was, wherever it moves.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const DAY = 86_400_000_000;
const T0 = Date.UTC(2026, 9, 1, 12) * 1000;

function row(ts: number, body = `m ${ts}`): Message {
    return {
        timestamp: ts,
        is_outgoing: false,
        from_jid: PAVEL,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body },
    } as Message;
}

async function feed(messages: Message[]) {
    const view = document.createElement('aim-chat-view') as AimChatView;
    view.acc = ACC;
    view.chat = { jid: PAVEL, name: 'Pavel', groupchat: false } as AimChatView['chat'];
    view.messages = messages;
    document.body.appendChild(view);
    await view.updateComplete;
    const rows = () => [...view.shadowRoot!.querySelectorAll<AimMessageRow>('aim-message-row')];
    const byTs = () => new Map(rows().map((r) => [r.message!.timestamp, r]));
    const set = async (next: Message[]) => {
        view.messages = next;
        await view.updateComplete;
        await Promise.all(rows().map((r) => r.updateComplete));
    };
    return { view, rows, byTs, set };
}

describe('the feed across a catch-up', () => {
    it('keeps each row the element it was when the sync stores rows beneath the ones shown', async () => {
        // Two days of rows; the sync brings three from the first day's end,
        // older than the second day's rows already on screen.
        const day1 = [1, 2, 3, 4, 5].map((i) => row(T0 + i * 1_000_000));
        const day2 = [1, 2, 3, 4, 5].map((i) => row(T0 + DAY + i * 1_000_000));
        const { byTs, set, view } = await feed([...day1, ...day2]);
        const before = byTs();
        const stored = [6, 7, 8].map((i) => row(T0 + i * 1_000_000));
        await set([...day1, ...stored, ...day2]);
        const after = byTs();
        for (const [ts, el] of before) {
            expect(after.get(ts), `row ${ts}`).toBe(el);
            expect(el.message!.timestamp).toBe(ts);
        }
        view.remove();
    });

    it('keeps the rows that stay when the newest page swaps in and older ones go from the top', async () => {
        const rows = Array.from({ length: 12 }, (_, i) => row(T0 + i * 3_600_000_000));
        const { byTs, set, view } = await feed(rows);
        const before = byTs();
        // The page holds the newest eight and one the sync stored.
        const page = [...rows.slice(4), row(T0 + 11 * 3_600_000_000 + 1)];
        await set(page);
        const after = byTs();
        for (const m of rows.slice(4)) expect(after.get(m.timestamp), `row ${m.timestamp}`).toBe(before.get(m.timestamp));
        view.remove();
    });

    it('redraws only the row that changed when a receipt lands', async () => {
        const rows = [1, 2, 3].map((i) => row(T0 + i * 1_000_000));
        const { byTs, set, view } = await feed(rows);
        const before = byTs();
        await set(rows.map((m, i) => (i === 1 ? { ...m, remote_status: 'displayed' } : m)));
        const after = byTs();
        for (const [ts, el] of before) expect(after.get(ts)).toBe(el);
        view.remove();
    });
});

/*
 * One eye in the chat (the user, 2026-10-25: "should be only ONE eye - in
 * the last read message. so we behave like Conversations with its 'Buddy
 * read up to this point' indicator"): on the newest of our messages the
 * other side has read, inside its bubble; older read rows say nothing, and
 * the eye moves when a newer one is read.
 */
describe('the feed and the read eye', () => {
    const own = (ts: number, remote_status = '') => ({ ...row(ts), is_outgoing: true, from_jid: ACC, server_status: '', remote_status }) as Message;
    const eyes = (byTs: () => Map<number, AimMessageRow>, ts: number[]) =>
        ts.map((t) => byTs().get(t)!.shadowRoot!.querySelectorAll('.bubble .meta .read-eye svg[data-icon="eye"]').length);
    const ts = [1, 2, 3, 4, 5].map((i) => T0 + i * 1_000_000);

    it('draws an eye on every read row of ours (the user, 2026-11-18), and no read-until line', async () => {
        const { view, byTs } = await feed([own(ts[0]!, 'read'), own(ts[1]!, 'read'), row(ts[2]!), own(ts[3]!, 'delivered'), own(ts[4]!)]);
        expect(view.shadowRoot!.querySelectorAll('.read-until')).toHaveLength(0);
        expect(eyes(byTs, ts)).toEqual([1, 1, 0, 0, 0]);
        view.remove();
    });

    it('a newer row read gets its eye, the rows kept', async () => {
        const rows = [own(ts[0]!, 'read'), own(ts[1]!, 'delivered'), own(ts[2]!, 'delivered')];
        const { view, byTs, set } = await feed(rows);
        expect(eyes(byTs, ts.slice(0, 3))).toEqual([1, 0, 0]);
        const before = byTs();
        await set(rows.map((m, i) => (i === 2 ? { ...m, remote_status: 'read' } : m)));
        expect(eyes(byTs, ts.slice(0, 3))).toEqual([1, 0, 1]);
        for (const [t, el] of before) expect(byTs().get(t)).toBe(el);
        view.remove();
    });

    it('an older page coming in above brings its own eyes', async () => {
        const page = [own(ts[3]!, 'read'), own(ts[4]!)];
        const { view, byTs, set } = await feed(page);
        expect(eyes(byTs, ts.slice(3))).toEqual([1, 0]);
        await set([own(ts[0]!, 'read'), own(ts[1]!, 'read'), own(ts[2]!, 'read'), ...page]);
        expect(eyes(byTs, ts)).toEqual([1, 1, 1, 1, 0]);
        view.remove();
    });

    it('keeps it on a read row that is edited; none on one withdrawn or still sending', async () => {
        const rows = [own(ts[0]!, 'read'), own(ts[1]!, 'read')];
        const { view, byTs, set } = await feed(rows);
        await set([rows[0]!, { ...rows[1]!, edited: true, newtimestamp: ts[1]! + 5, content: { type: 'text', body: 'fixed' } } as Message]);
        expect(eyes(byTs, ts.slice(0, 2))).toEqual([1, 1]);
        await set([rows[0]!, { ...rows[1]!, retracted: true, content: undefined } as Message]);
        expect(eyes(byTs, ts.slice(0, 2))).toEqual([1, 0]);
        await set([rows[0]!, { ...rows[1]!, server_status: 'pending' }]);
        expect(eyes(byTs, ts.slice(0, 2))).toEqual([1, 0]);
        view.remove();
    });

    it('draws them in a window away from the end too: each row says its own', async () => {
        const { view, byTs } = await feed([own(ts[0]!, 'read'), own(ts[1]!, 'delivered')]);
        (view as unknown as { hist: unknown }).hist = { atTail: false };
        await view.updateComplete;
        await Promise.all([...byTs().values()].map((r) => r.updateComplete));
        expect(eyes(byTs, ts.slice(0, 2))).toEqual([1, 0]);
        view.remove();
    });

    it('draws none in a room whose readers are not known, its read rows the pair (the user, 2026-11-18: "Let it work like Telegram")', async () => {
        const view = document.createElement('aim-chat-view') as AimChatView;
        view.acc = ACC;
        view.chat = { jid: 'room@muc.another.im', name: 'Room', groupchat: true } as AimChatView['chat'];
        const mine = (t: number, remote_status: string) => ({ ...own(t, remote_status), from_jid: 'room@muc.another.im/ann', nick: 'ann' }) as Message;
        view.messages = [mine(ts[0]!, 'read'), mine(ts[1]!, 'read'), mine(ts[2]!, 'delivered')];
        document.body.appendChild(view);
        await view.updateComplete;
        const rows = [...view.shadowRoot!.querySelectorAll<AimMessageRow>('aim-message-row')];
        await Promise.all(rows.map((r) => r.updateComplete));
        expect(rows.map((r) => r.shadowRoot!.querySelectorAll('.read-eye').length)).toEqual([0, 0, 0]);
        expect(rows.map((r) => r.shadowRoot!.querySelectorAll('.tick--read').length)).toEqual([1, 1, 0]);
        view.remove();
    });
});
