// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import type { AimChatView } from '../src/views/chat-view.js';
import { AimMessageRow } from '../src/views/message-row.js';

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
 * "Read until here" (the user, 2026-10-25: "add a read indicator as a
 * separate eye icon - let it act just like Conversations's 'this chat read
 * until this message'"): one eye in the feed, after our newest message the
 * peer's display marker reached.
 */
describe('the read-until eye', () => {
    const own = (ts: number, remote_status = '') => ({ ...row(ts), is_outgoing: true, from_jid: ACC, server_status: '', remote_status }) as Message;
    const eyes = (view: AimChatView) => [...view.shadowRoot!.querySelectorAll<HTMLElement>('.read-until')];
    // The row the eye follows: the message row just before it.
    const under = (view: AimChatView) => eyes(view).map((e) => (e.previousElementSibling as AimMessageRow).message!.timestamp);

    it('sits after the newest read message of ours alone', async () => {
        const ts = [1, 2, 3, 4, 5].map((i) => T0 + i * 1_000_000);
        const { view } = await feed([own(ts[0]!, 'read'), own(ts[1]!, 'read'), row(ts[2]!), own(ts[3]!, 'delivered'), own(ts[4]!)]);
        expect(eyes(view)).toHaveLength(1);
        expect(under(view)).toEqual([ts[1]]);
        expect(eyes(view)[0]!.querySelector('svg')!.getAttribute('data-icon')).toBe('eye');
        view.remove();
    });

    it('is absent while nothing is read', async () => {
        const { view } = await feed([own(T0 + 1_000_000, 'delivered'), own(T0 + 2_000_000), row(T0 + 3_000_000)]);
        expect(eyes(view)).toHaveLength(0);
        view.remove();
    });

    it("names the contact in a 1:1 chat and says Read in a room", async () => {
        const { view } = await feed([own(T0 + 1_000_000, 'read')]);
        expect(eyes(view)[0]!.getAttribute('title')).toBe('Read by Pavel');
        view.chat = { jid: 'room@muc.another.im', name: 'Room', groupchat: true } as AimChatView['chat'];
        await view.updateComplete;
        expect(eyes(view)[0]!.getAttribute('title')).toBe('Read');
        view.remove();
    });

    it('moves forward when a newer message is read, drawing only the rows involved again', async () => {
        const ts = [1, 2, 3, 4].map((i) => T0 + i * 1_000_000);
        const start = [own(ts[0]!, 'read'), own(ts[1]!, 'delivered'), own(ts[2]!, 'delivered'), own(ts[3]!)];
        const { view, byTs, set } = await feed(start);
        expect(under(view)).toEqual([ts[0]]);
        const before = byTs();
        const drawn = new Set<number>();
        const update = AimMessageRow.prototype['update' as keyof AimMessageRow] as (this: AimMessageRow, c: Map<string, unknown>) => void;
        const proto = AimMessageRow.prototype as unknown as { update: typeof update };
        proto.update = function (this: AimMessageRow, c) {
            drawn.add(this.message!.timestamp);
            update.call(this, c);
        };
        try {
            await set(start.map((m, i) => (i === 2 ? { ...m, remote_status: 'read' } : m)));
        } finally {
            proto.update = update;
        }
        expect(under(view)).toEqual([ts[2]]);
        const after = byTs();
        for (const [t, el] of before) expect(after.get(t), `row ${t}`).toBe(el);
        // The row the receipt landed on; the row the eye left kept its element and was not drawn again.
        expect([...drawn]).toEqual([ts[2]]);
        view.remove();
    });
});
