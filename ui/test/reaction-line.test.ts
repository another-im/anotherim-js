// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import '../src/views/avatar.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';

/*
 * The time line with reactions and the eye: on someone else's room message
 * without reactions the eye at the far end (the user, 2026-11-29); with
 * them the eye stays on the time's side and the pill is the line's far end,
 * and a 1:1's pill shows the givers' faces, a room's how many (as in
 * 0.9.0-beta12, the owner, 2026-12-02); who gave it on a hover.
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
    const foot = el.shadowRoot!.querySelector('.bubble > .reaction-foot, .bubble > .meta')!;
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

describe('the time line of a message with reactions and readers', () => {
    it("someone else's room message: the time and the eye first, the reactions at the line's end", async () => {
        const el = await row({ reactions: { '\u{1f44d}': { reactors: ['mira'], mine: false } } }, { seen: 3 });
        expect(line(el)).toEqual(['time', 'eye', 'reactions']);
        const foot = el.shadowRoot!.querySelector('.reaction-foot')!;
        expect(foot.lastElementChild!.classList.contains('reactions')).toBe(true);
        expect(foot.querySelector('.meta--eye')).toBeNull();
        expect(foot.querySelectorAll('.read-eye')).toHaveLength(1);
        expect(foot.querySelector('.read-count')!.textContent).toBe('3');
    });

    it("someone else's room message without reactions: the eye after the time, at the line's end", async () => {
        const el = await row({}, { seen: 2 });
        expect(line(el)).toEqual(['time', 'eye']);
        expect(el.shadowRoot!.querySelector('.meta')!.lastElementChild!.classList.contains('read-eye')).toBe(true);
    });

    it('ours is as it was: the reactions first, then the eye before the time', async () => {
        const el = await row({ is_outgoing: true, from_jid: ACC, reactions: { '\u{1f44d}': { reactors: ['mira'], mine: false } } }, { seen: 1 });
        expect(line(el)).toEqual(['reactions', 'eye', 'time']);
    });

    it('a room pill says how many, a 1:1 pill shows the faces; both a hover card of who', async () => {
        for (const room of [true, false]) {
            for (const is_outgoing of [false, true]) {
                const el = await row({ is_outgoing, reactions: { '\u{1f525}': { reactors: ['mira', 'me'], mine: true } } }, { room });
                const pill = el.shadowRoot!.querySelector<HTMLButtonElement>('.reactions .reaction')!;
                const where = `${room ? 'room' : '1:1'} ${is_outgoing ? 'ours' : 'theirs'}`;
                expect(pill.querySelector('.emoji')!.textContent, where).toBe('\u{1f525}');
                if (room) {
                    expect(pill.querySelector('.count')!.textContent, where).toBe('2');
                    expect(pill.querySelector('aim-avatar, .faces'), where).toBeNull();
                } else {
                    expect(pill.querySelector('.count'), where).toBeNull();
                    expect(pill.querySelectorAll('.faces aim-avatar'), where).toHaveLength(2);
                }
                expect(pill.classList.contains('reaction--mine'), where).toBe(true);
                pill.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
                await el.updateComplete;
                const card = el.shadowRoot!.querySelector('[data-testid="reactors-card"]')!;
                expect(card, where).not.toBeNull();
                expect(card.querySelectorAll('li'), where).toHaveLength(2);
                el.remove();
            }
        }
    });

    it('a reaction in the clear on an encrypted message wears the open lock, on the pill, in the list and by its giver', async () => {
        const reactions = { '\u{1f525}': { reactors: ['mira', 'me'], mine: true, unsealed: ['mira'] }, '\u{1f44d}': { reactors: ['reed'], mine: false } };
        for (const room of [true, false]) {
            const one = await row({ encryption: 'omemo', reactions: { '\u{1f525}': reactions['\u{1f525}'] } }, { room });
            const pill = one.shadowRoot!.querySelector<HTMLButtonElement>('.reactions .reaction')!;
            expect(pill.querySelector<HTMLElement>('.state.clear')!.title).toBe('Not end-to-end encrypted');
            expect(pill.getAttribute('aria-label')).toBe('\u{1f525} mira (Not end-to-end encrypted), me');
            pill.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
            await one.updateComplete;
            const card = one.shadowRoot!.querySelector('[data-testid="reactors-card"]')!;
            expect([...card.querySelectorAll('li')].map((li) => !!li.querySelector('.state.clear'))).toEqual([true, false]);
            expect(card.querySelector('.seen-clear')!.textContent!.trim()).toBe('Not end-to-end encrypted');
            one.remove();
        }
        const el = await row({ encryption: 'omemo', reactions });
        el.shadowRoot!.querySelector<HTMLButtonElement>('.reaction--folded')!.click();
        await el.updateComplete;
        expect([...el.shadowRoot!.querySelectorAll('.reactions-pop .reaction')].map((b) => !!b.querySelector('.state.clear'))).toEqual([true, false]);
        // None in the clear, or a library that does not say: no mark.
        const plain = await row({ encryption: 'omemo', reactions: { '\u{1f525}': { reactors: ['mira'], mine: false } } });
        expect(plain.shadowRoot!.querySelector('.state.clear')).toBeNull();
    });
});
