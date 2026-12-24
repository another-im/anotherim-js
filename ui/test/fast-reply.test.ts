// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import '../src/views/message-row.js';
import { fastReplyRefused, onWords, type AimMessageRow } from '../src/views/message-row.js';

/*
 * The fast reply on a desktop: a double click on a message's row, beside
 * the bubble or on its edges, answers it (swipe-reply, as the finger's
 * swipe does), and so does one on the blank beside a short line of the
 * text; one on the words picks a word, and the quote, a link, a
 * button or a file keep their own clicks.
 */

const ROOM = 'tacky@conference.another.im';

afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
});

function msg(over: Partial<Message> = {}): Message {
    return {
        timestamp: 1000,
        from_jid: `${ROOM}/mira`,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: 'hi https://example.org there' },
        ...over,
    };
}

async function draw(m: Message, set: (el: AimMessageRow) => void = () => {}): Promise<AimMessageRow> {
    const el = document.createElement('aim-message-row') as AimMessageRow;
    el.message = m;
    set(el);
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

function replies(el: HTMLElement): unknown[] {
    const got: unknown[] = [];
    el.addEventListener('swipe-reply', (e) => got.push((e as CustomEvent).detail));
    return got;
}

const q = (el: AimMessageRow, sel: string) => el.shadowRoot!.querySelector<HTMLElement>(sel)!;
const dbl = (target: Element, over: MouseEventInit = {}) =>
    target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true, button: 0, ...over }));

describe('a double click answers the message', () => {
    it('on the row beside the bubble', async () => {
        const el = await draw(msg());
        const got = replies(el);
        dbl(q(el, '.row'));
        expect(got).toEqual([{ key: expect.anything(), caret: true }]);
    });

    it('on the bubble, off its words', async () => {
        const el = await draw(msg());
        const got = replies(el);
        dbl(q(el, '.bubble'));
        expect(got).toHaveLength(1);
    });

    it('our own message too', async () => {
        const el = await draw(msg({ is_outgoing: true }));
        const got = replies(el);
        dbl(q(el, '.row'));
        expect(got).toHaveLength(1);
    });
});

describe('where it stays out', () => {
    it('on the words, which pick a word instead', async () => {
        const el = await draw(msg());
        const got = replies(el);
        dbl(q(el, '.body'));
        expect(got).toEqual([]);
    });

    it("on the words as laid out, while the blank beside the line's end answers", async () => {
        // One line of words, 100 px wide at the top left of the screen.
        vi.spyOn(Range.prototype, 'getClientRects').mockReturnValue([new DOMRect(0, 0, 100, 16)] as unknown as DOMRectList);
        const el = await draw(msg({ content: { type: 'text', body: 'hi there' } }));
        const got = replies(el);
        dbl(q(el, '.body'), { clientX: 50, clientY: 8 });
        expect(got).toEqual([]);
        dbl(q(el, '.body'), { clientX: 180, clientY: 8 });
        expect(got).toHaveLength(1);
    });

    it('on a link', async () => {
        const el = await draw(msg());
        const got = replies(el);
        dbl(q(el, 'a'));
        expect(got).toEqual([]);
    });

    it('on the quote of a reply', async () => {
        const el = await draw(msg({ reply_to_ts: 5, reply_body: 'q', reply_author_jid: `${ROOM}/reed`, content: { type: 'text', body: '> q\n\nhi' } }));
        const got = replies(el);
        dbl(q(el, '.quote'));
        expect(got).toEqual([]);
    });

    it('on a sticker, whose click opens its pack', async () => {
        const el = await draw(
            msg({ sticker: true, content: { type: 'media', body: 'duck', attachments: [{ url: 'https://x.example/a.webp', mime: 'image/webp', name: 'a.webp', type: 'image' }] } } as never),
            (r) => (r.transfers = { 'https://x.example/a.webp': { state: 'done', src: 'blob:x' } } as never),
        );
        const got = replies(el);
        dbl(q(el, '.sticker-pic').firstElementChild!);
        expect(got).toEqual([]);
        dbl(q(el, '.row'));
        expect(got).toHaveLength(1);
    });

    it('on a retracted message, in selection mode, from a finger and for another button', async () => {
        const gone = await draw(msg({ retracted: true }));
        const a = replies(gone);
        dbl(q(gone, '.row'));
        const picking = await draw(msg(), (r) => (r.selecting = true));
        const b = replies(picking);
        dbl(q(picking, '.row'));
        const touched = await draw(msg());
        const c = replies(touched);
        const ev = new MouseEvent('dblclick', { bubbles: true, composed: true, button: 0 });
        Object.defineProperty(ev, 'sourceCapabilities', { value: { firesTouchEvents: true } });
        q(touched, '.row').dispatchEvent(ev);
        const middle = await draw(msg());
        const d = replies(middle);
        dbl(q(middle, '.row'), { button: 1 });
        expect([a, b, c, d]).toEqual([[], [], [], []]);
    });
});

describe('fastReplyRefused', () => {
    const stop = document.createElement('div');
    const at = (...tags: HTMLElement[]) => [...tags, stop];
    const el = (tag: string, set: (n: HTMLElement) => void = () => {}) => {
        const n = document.createElement(tag);
        set(n);
        return n;
    };

    const words = () => true;

    it('lets a plain box through, and stops at the row', () => {
        expect(fastReplyRefused(at(el('div'), el('span')), stop, words)).toBe(false);
        expect(fastReplyRefused([stop, el('button')], stop, words)).toBe(false);
    });

    it("leaves the text's box to `words`: on the words it stays out, beside them it answers", () => {
        const body = el('div', (n) => n.classList.add('body'));
        expect(fastReplyRefused(at(el('span'), body), stop, () => true)).toBe(true);
        expect(fastReplyRefused(at(body), stop, () => false)).toBe(false);
    });

    it('refuses a control, a file, a focusable and a gesture of its own', () => {
        for (const n of [
            el('button'),
            el('a'),
            el('input'),
            el('video'),
            el('div', (n) => (n.dataset.att = '0')),
            el('div', (n) => n.setAttribute('tabindex', '0')),
            el('div', (n) => n.setAttribute('role', 'button')),
            el('div', (n) => n.setAttribute('data-own-swipe', '')),
            el('div', (n) => n.classList.add('body')),
            el('div', (n) => n.classList.add('quote')),
        ])
            expect(fastReplyRefused(at(el('span'), n), stop, words), n.outerHTML).toBe(true);
    });
});

describe('onWords', () => {
    const line = (left: number, top: number, width: number, height = 16) => new DOMRect(left, top, width, height);

    it('is on a line, and a slip past its edge or into the gap below still is', () => {
        expect(onWords([line(10, 0, 200)], 100, 8)).toBe(true);
        expect(onWords([line(10, 0, 200)], 212, 8)).toBe(true);
        expect(onWords([line(10, 0, 200)], 100, 18)).toBe(true);
    });

    it('is off the blank beside a short last line', () => {
        expect(onWords([line(10, 0, 300), line(10, 20, 80)], 200, 28)).toBe(false);
        expect(onWords([line(10, 0, 300), line(10, 20, 80)], 60, 28)).toBe(true);
    });

    it('is words with nothing laid out', () => {
        expect(onWords([], 5, 5)).toBe(true);
        expect(onWords([line(0, 0, 0, 0)], 5, 5)).toBe(true);
    });
});
