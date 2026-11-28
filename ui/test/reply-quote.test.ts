// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { messageBody, messagePreview, quotesStart, withoutFences, withoutQuote, withoutQuoteBlocks, type Message, type StyledBlock } from '../src/protocol/model.js';
import { previewParts } from '../src/views/chat-list.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';

/*
 * A reply's quote is its banner's (the user: "in message with replies both
 * reply and fallback displays: needs to hide fallback content, both in chat
 * and chat list"): the `>` lines a reply's body opens with -- the XEP-0428
 * fallback for clients with no banner -- are not drawn again under it.
 */
const QUOTED = '> если ты не замеитла\nдада';

function msg(over: Partial<Message> = {}): Message {
    return {
        timestamp: 1000,
        from_jid: 'hx26@example.com',
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: QUOTED },
        ...over,
    };
}

describe('a reply without its quote', () => {
    it('cuts > lines at the start, and the blank line after them', () => {
        expect(withoutQuote('> a\n> b\nwords')).toBe('words');
        expect(withoutQuote('> a\n\nwords')).toBe('words');
        expect(withoutQuote('words\n> later quote')).toBe('words\n> later quote');
        // Nothing but a quote: left whole rather than shown empty.
        expect(withoutQuote('> only a quote')).toBe('> only a quote');
    });

    it('applies to a reply only', () => {
        expect(messageBody(msg({ reply_to_ts: 5 }))).toBe('дада');
        expect(messageBody(msg({ reply_id: 'm1' }))).toBe('дада');
        expect(messageBody(msg())).toBe(QUOTED);
    });

    it('drops the styled tree\'s leading quote blocks the same way', () => {
        const plain = (text: string): StyledBlock => ({ kind: 'plain', runs: text ? [{ text, styles: [], marker: false }] : [] });
        const quote: StyledBlock = { kind: 'quote', depth: 1, blocks: [plain('q')] };
        expect(withoutQuoteBlocks([quote, plain(''), plain('words')])).toEqual([plain('words')]);
        expect(withoutQuoteBlocks([plain('words'), quote])).toEqual([plain('words'), quote]);
        expect(withoutQuoteBlocks([quote])).toEqual([quote]);
    });

    it('in the bubble, plain or styled, and in the chat list', async () => {
        const quote: StyledBlock = { kind: 'quote', depth: 1, blocks: [{ kind: 'plain', runs: [{ text: 'если ты не замеитла', styles: [], marker: false }] }] };
        const styledRow: StyledBlock[] = [quote, { kind: 'plain', runs: [{ text: 'дада', styles: [], marker: false }] }];
        for (const m of [msg({ reply_to_ts: 5, reply_body: 'если ты не замеитла' }), msg({ reply_to_ts: 5, reply_body: 'если ты не замеитла', styled: styledRow })]) {
            const el = document.createElement('aim-message-row') as AimMessageRow;
            el.message = m;
            document.body.appendChild(el);
            await el.updateComplete;
            const body = el.shadowRoot!.querySelector('.body')!;
            expect(body.textContent?.trim()).toBe('дада');
            expect(el.shadowRoot!.querySelector('.body blockquote')).toBeNull();
            // The banner still says what it answers.
            expect(el.shadowRoot!.querySelector('.quote .what')?.textContent).toBe('если ты не замеитла');
            el.remove();
        }
        expect(previewParts(msg({ reply_to_ts: 5 }), false).words).toBe('дада');
    });

    it("keeps the sender's own leading quote once tacky cut the marked fallback (PA1 L15)", async () => {
        // XEP-0428: only the marked range is the fallback; tacky cut it and
        // says so, so a `>` quote left at the start is Bob's own words.
        const own = '> quoting Carol\nand my answer';
        expect(messageBody(msg({ reply_to_ts: 5, reply_fallback: true, content: { type: 'text', body: own } }))).toBe(own);
        expect(messageBody(msg({ reply_id: 'm1', reply_fallback: 1, content: { type: 'text', body: own } }))).toBe(own);
        // Not said (older rows, an unmarked sender): the quote is still the banner's.
        expect(messageBody(msg({ reply_to_ts: 5, reply_fallback: false, content: { type: 'text', body: own } }))).toBe('and my answer');
        const quote: StyledBlock = { kind: 'quote', depth: 1, blocks: [{ kind: 'plain', runs: [{ text: 'quoting Carol', styles: [], marker: false }] }] };
        const styledRow: StyledBlock[] = [quote, { kind: 'plain', runs: [{ text: 'and my answer', styles: [], marker: false }] }];
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = msg({ reply_to_ts: 5, reply_body: 'x', reply_fallback: true, content: { type: 'text', body: own }, styled: styledRow });
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.body blockquote')).not.toBeNull();
        expect(el.shadowRoot!.querySelector('.body')!.textContent).toContain('and my answer');
        el.remove();
    });

    it('in the chat list for any message opening with a quote, the bubble keeping it', async () => {
        // A client's "Quote" action (no XEP-0461): the preview is still the
        // words written, not what they quote (the user, 2026-10-31); a
        // message that is nothing but a quote is previewed whole.
        expect(previewParts(msg(), false).words).toBe('дада');
        expect(messageBody(msg())).toBe(QUOTED);
        expect(previewParts(msg({ content: { type: 'text', body: '> only a quote' } }), false).words).toBe('> only a quote');
    });
});

describe("a reply quoting the answered message's start again (2026-11-28)", () => {
    // The owner's screenshot: the banner ("You" + our message), then the
    // same line again as a quote over the answer. Tacky cut the marked
    // fallback (reply_fallback); the sender put the start of our message in
    // a second time.
    const ours = 'ну чёт любовь закончилась эта как только ты траповать начала, не в этом суть, су…';
    const body = '> ну чёт любовь закончилась эта как только ты траповать начала,\nну и кстати раньше';

    it('matches a quote of where the target begins, cut short, re-wrapped or nested, and nothing else', () => {
        expect(quotesStart('> ну чёт любовь закончилась эта как только ты траповать начала,\n', ours)).toBe(true);
        expect(quotesStart('> ну чёт любовь…\n', ours)).toBe(true);
        expect(quotesStart('> 👋 привет 🎉\n\n', '👋 привет 🎉 и ещё')).toBe(true);
        expect(quotesStart('> line one\n>line   two\n', 'line one')).toBe(true);
        expect(quotesStart('> > older\n> target words\n', 'target words')).toBe(true);
        expect(quotesStart('> про кошку\n', ours)).toBe(false);
        expect(quotesStart('> чёт любовь\n', ours)).toBe(false);
        expect(quotesStart('> ну чёт\n', '')).toBe(false);
    });

    it('drops it from the bubble, plain or styled, and the chat list, the marked fallback cut or not', async () => {
        for (const reply_fallback of [true, false]) {
            expect(messageBody(msg({ reply_to_ts: 5, reply_body: ours, reply_fallback, content: { type: 'text', body } }))).toBe('ну и кстати раньше');
        }
        const quote: StyledBlock = { kind: 'quote', depth: 1, blocks: [{ kind: 'plain', runs: [{ text: 'ну чёт любовь закончилась эта как только ты траповать начала,', styles: [], marker: false }] }] };
        const styledRow: StyledBlock[] = [quote, { kind: 'plain', runs: [{ text: 'ну и кстати раньше', styles: [], marker: false }] }];
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = msg({ reply_to_ts: 5, reply_body: ours, reply_fallback: true, content: { type: 'text', body }, styled: styledRow });
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.body blockquote')).toBeNull();
        expect(el.shadowRoot!.querySelector('.body')!.textContent?.trim()).toBe('ну и кстати раньше');
        expect(el.shadowRoot!.querySelector('.quote .what')?.textContent).toBe(ours);
        el.remove();
        expect(previewParts(msg({ reply_to_ts: 5, reply_body: ours, reply_fallback: true, content: { type: 'text', body } }), false).words).toBe('ну и кстати раньше');
    });

    it("keeps a quote of anything else, flagged or not, where the banner says what it answers", () => {
        const own = '> про кошку\nну и кстати раньше';
        for (const reply_fallback of [true, false]) {
            expect(messageBody(msg({ reply_to_ts: 5, reply_body: ours, reply_fallback, content: { type: 'text', body: own } }))).toBe(own);
        }
    });
});

describe('a one-line preview without code fences', () => {
    it('drops the ``` lines and keeps the block\'s own lines', () => {
        expect(withoutFences('```\nann@undercity ~> free\n```')).toBe('ann@undercity ~> free\n');
        expect(withoutFences('Here is the fix:\n```tcl\nproc x {} {}\n```\nok')).toBe('Here is the fix:\nproc x {} {}\nok');
        expect(withoutFences('an unclosed ```\nline')).toBe('an unclosed ```\nline');
        expect(withoutFences('```\n```')).toBe('```\n```');
        expect(withoutFences('no fences')).toBe('no fences');
    });

    it('is what the chat-list row reads', () => {
        const m = { id: 'f', content: { type: 'text', body: '```\nann@undercity ~> free -m\ntotal 32\n```' }, is_outgoing: true } as unknown as Message;
        expect(messagePreview(m, false)).toBe('You: ann@undercity ~> free -m total 32');
    });
});

