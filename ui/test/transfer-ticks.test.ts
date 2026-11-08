// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Attachment, Message, Transfer } from '../src/protocol/model.js';
import { rowTransfers } from '../src/state/attachments.js';
import '../src/views/chat-view.js';
import { AimMessageRow } from '../src/views/message-row.js';
import type { AimChatView } from '../src/views/chat-view.js';

/*
 * A transfer's progress tick redraws the one row that quotes it, not the
 * feed (the review of 2026-11-08, J1). Every row used to be handed the
 * whole chat's `transfers` record, so each tick -- a new record -- was a
 * changed property on every row, and every row ran its body's markup again.
 */

const PAVEL = 'pavel@another.im';
const settle = () => new Promise((r) => setTimeout(r, 20));

function picture(url: string): Attachment {
    return { url, path: '', type: 'image', name: 'p.png', size: 1000, mime: 'image/png', thumb: '', thumb_width: 0, thumb_height: 0 } as Attachment;
}

function row(i: number, url = ''): Message {
    return {
        timestamp: 1_700_000_000_000_000 + i * 60_000_000,
        is_outgoing: i % 3 === 0,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: url ? { type: 'file', body: '', attachments: [picture(url)] } : { type: 'text', body: `words of row ${i}, https://example.org/${i}` },
    } as Message;
}

function active(loaded: number): Transfer {
    return { state: 'active', loaded, total: 1000, src: '', width: 0, height: 0, error: '' };
}

afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

describe('a transfer tick in a feed of two hundred rows', () => {
    it('redraws only the row that quotes the file', async () => {
        const urls = ['https://h/a.png', 'https://h/b.png', 'https://h/c.png'];
        const view = document.createElement('aim-chat-view') as AimChatView;
        view.acc = 'ann@another.im';
        view.chat = { jid: PAVEL, name: 'Pavel', groupchat: false, autojoin: false, last_activity: 0, unread: 0, unread_mentions: 0, approved: true, groups: [] };
        view.messages = Array.from({ length: 200 }, (_, i) => row(i, i === 50 ? urls[0] : i === 120 ? urls[1] : i === 190 ? urls[2] : ''));
        document.body.appendChild(view);
        await view.updateComplete;
        await settle();
        expect(view.shadowRoot!.querySelectorAll('aim-message-row')).toHaveLength(200);
        let renders = 0;
        const render = AimMessageRow.prototype.render;
        vi.spyOn(AimMessageRow.prototype, 'render').mockImplementation(function (this: AimMessageRow) {
            renders++;
            return render.call(this);
        });
        // Ten ticks of one download, one at a time.
        const counts: number[] = [];
        for (let n = 1; n <= 10; n++) {
            renders = 0;
            view.transfers = { ...view.transfers, [urls[0]!]: active(n * 100) };
            await view.updateComplete;
            await settle();
            counts.push(renders);
        }
        // The row of the file, and nothing else.
        expect(counts).toEqual(Array(10).fill(1));
        const quoting = [...view.shadowRoot!.querySelectorAll('aim-message-row')].find((r) => r.message?.timestamp === row(50).timestamp)!;
        expect(quoting.transfers[urls[0]!]?.loaded).toBe(1000);
        // Another file's tick is its own row's.
        renders = 0;
        view.transfers = { ...view.transfers, [urls[2]!]: active(10) };
        await view.updateComplete;
        await settle();
        expect(renders).toBe(1);
        view.remove();
    });
});

describe('rowTransfers', () => {
    it('hands back the same record while the row\'s own entries are the same ones', () => {
        const seen = new WeakMap<object, Record<string, Transfer>>();
        const m = {};
        const a = active(1);
        const first = rowTransfers(seen, m, ['u'], { u: a, other: active(2) });
        expect(first).toEqual({ u: a });
        expect(rowTransfers(seen, m, ['u'], { u: a, other: active(3) })).toBe(first);
        const moved = rowTransfers(seen, m, ['u'], { u: active(4) });
        expect(moved).not.toBe(first);
        expect(moved.u?.loaded).toBe(4);
        // The entry gone (a chat switch keeps only the failed ones).
        expect(rowTransfers(seen, m, ['u'], {})).toEqual({});
        // A row with no file gets one shared empty record.
        expect(rowTransfers(seen, {}, [], { u: a })).toBe(rowTransfers(seen, {}, [''], { u: a }));
    });
});
