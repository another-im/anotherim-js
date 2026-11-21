// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import '../src/views/rows/service-row.js';
import type { AimServiceRow } from '../src/views/rows/service-row.js';

/*
 * A gateway's service row (https://ns.another.im/service/0) as the chat draws it: the
 * pill with its glyph and line for each kind, the reader's own "You ..."
 * against the other's name, and a pin's pill going to the message.
 */

afterEach(() => {
    document.body.innerHTML = '';
});

function service(kind: string, attrs: Record<string, unknown> = {}, over: Partial<Message> = {}): Message {
    return {
        timestamp: 1000,
        from_jid: 'tg.example/mari',
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'service', kind, attrs, body: '' } as unknown as Message['content'],
        ...over,
    };
}

async function pill(m: Message, own = false): Promise<{ el: AimServiceRow; glyph: string; line: string; tag: string }> {
    const el = document.createElement('aim-service-row') as AimServiceRow;
    el.message = m;
    el.actor = 'Mari';
    el.own = own;
    document.body.appendChild(el);
    await el.updateComplete;
    const p = el.shadowRoot!.querySelector<HTMLElement>('.pill')!;
    return { el, glyph: p.querySelector('svg')!.getAttribute('data-icon')!, line: p.querySelector('.what')!.textContent!, tag: p.tagName.toLowerCase() };
}

describe('a service row', () => {
    it('draws each kind with its glyph and its line, theirs and ours', async () => {
        const cases: Array<[Message, boolean, string, string]> = [
            [service('screenshot'), true, 'image', 'You took a screenshot'],
            [service('screenshot'), false, 'image', 'Mari took a screenshot'],
            [service('joined'), false, 'personAdd', 'Mari joined'],
            [service('gift', { text: 'a star' }), false, 'star', 'Mari sent you a gift: a star'],
            [service('gift'), true, 'star', 'You sent a gift'],
            [service('theme', { emoji: '🌊' }), true, 'palette', 'You changed the chat theme to 🌊'],
            [service('theme', { emoji: '🌊' }), false, 'palette', 'Mari changed the chat theme to 🌊'],
            [service('theme'), true, 'palette', 'You changed the chat theme'],
            [service('theme'), false, 'palette', 'Mari changed the chat theme'],
            [service('photo-suggested'), true, 'person', 'You suggested a profile photo'],
            [service('photo-suggested'), false, 'person', 'Mari suggested a profile photo'],
            [service('ttl', { period: 0 }), true, 'timer', 'You turned off auto-delete'],
            [service('custom', { text: 'Mari boosted the group' }), false, 'info', 'Mari boosted the group'],
        ];
        for (const [m, own, glyph, line] of cases) {
            const got = await pill(m, own);
            expect([got.glyph, got.line]).toEqual([glyph, line]);
            // A note, not a button: nothing to go to.
            expect(got.tag).toBe('div');
            got.el.remove();
        }
    });

    it("a pin's pill goes to the pinned message", async () => {
        const got = await pill(service('pin', {}, { reply_to_ts: 77, reply_body: 'See you at 8' }));
        expect([got.tag, got.glyph, got.line]).toEqual(['button', 'pushPin', 'Mari pinned “See you at 8”']);
        const asked: unknown[] = [];
        document.body.addEventListener('goto-reply', (e) => asked.push((e as CustomEvent).detail));
        got.el.shadowRoot!.querySelector<HTMLButtonElement>('.pill')!.click();
        expect(asked).toEqual([{ key: '@1000' }]);
    });

    it('draws nothing without a message', async () => {
        const el = document.createElement('aim-service-row') as AimServiceRow;
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.pill')).toBeNull();
    });
});
