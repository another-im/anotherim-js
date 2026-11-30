// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import '../src/views/avatar.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';

/*
 * The time line and the eye (the user, 2026-11-29): on someone else's room
 * message the eye at the line's far end, the time first; ours keeps it
 * before the time. The reactions are a row of their own over the line
 * (PR #180, views/message-row.ts #reactions).
 */

const ACC = 'ann@another.im';
const ROOM = 'tacky@conference.another.im';

function msg(over: Partial<Message> = {}): Message {
    return {
        timestamp: 1000,
        from_jid: `${ROOM}/reed`,
        nick: 'reed',
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        server_status: '',
        remote_status: '',
        content: { type: 'text', body: 'hi' },
        ...over,
    };
}

async function row(over: Partial<Message>, opts: { room?: boolean; seen?: number } = {}): Promise<AimMessageRow> {
    const el = document.createElement('aim-message-row') as AimMessageRow;
    el.message = msg(opts.room === false ? { from_jid: 'pavel@another.im', nick: '', ...over } : over);
    el.showNick = opts.room !== false;
    el.avatarAcc = ACC;
    el.seenCount = opts.seen ?? 0;
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

/** The time line's parts in order: the meta's own (time, eye), the pill. */
function line(el: AimMessageRow): string[] {
    const foot = el.shadowRoot!.querySelector('.bubble > .meta, .bubble .meta')!;
    const parts: string[] = [];
    const walk = (n: Element) => {
        if (n.classList.contains('reactions')) parts.push('reactions');
        else if (n.classList.contains('read-eye')) parts.push('eye');
        else if (n.tagName === 'SPAN' && /\d\d:\d\d/.test(n.textContent ?? '')) parts.push('time');
        else for (const c of n.children) walk(c);
    };
    walk(foot);
    return parts;
}

afterEach(() => document.body.replaceChildren());

describe('the time line of a message with readers', () => {
    it("someone else's room message: the eye after the time, at the line's end", async () => {
        const el = await row({}, { seen: 2 });
        expect(line(el)).toEqual(['time', 'eye']);
        expect(el.shadowRoot!.querySelector('.meta')!.lastElementChild!.classList.contains('read-eye')).toBe(true);
    });

    it("with reactions too: the reactions a row over the line, the eye still at its end", async () => {
        const el = await row({ reactions: { '\u{1f44d}': { reactors: ['mira'], mine: false } } }, { seen: 3 });
        expect(line(el)).toEqual(['time', 'eye']);
        expect(el.shadowRoot!.querySelector('.bubble .reactions')).not.toBeNull();
    });

    it('ours keeps the eye before the time', async () => {
        const el = await row({ is_outgoing: true, from_jid: ACC }, { seen: 1 });
        expect(line(el)).toEqual(['eye', 'time']);
    });
});
