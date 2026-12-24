// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Message, StyledBlock, StyledRun } from '../src/protocol/model.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import { marksIn } from '../src/views/styled.js';

/*
 * A message row's leftovers of ui-map's review (issue #261): a search hit in
 * a styled message, a hidden message's tick, a small picture not loaded.
 */

afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
});

const run = (text: string, styles: StyledRun['styles'] = [], marker = false): StyledRun => ({ text, styles, marker });

async function messageRow(m: Partial<Message>, over: Partial<AimMessageRow> = {}): Promise<ShadowRoot> {
    const el = document.createElement('aim-message-row') as AimMessageRow;
    el.message = { timestamp: 1, is_outgoing: false, edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, content: { type: 'text', body: 'hello' }, ...m } as Message;
    Object.assign(el, over);
    document.body.appendChild(el);
    await el.updateComplete;
    return el.shadowRoot!;
}

describe('a search hit in a styled message (issue #261)', () => {
    const bold: StyledBlock[] = [{ kind: 'plain', runs: [run('say ', []), run('*', ['bold'], true), run('it loud', ['bold']), run('*', ['bold'], true)] }] as StyledBlock[];

    it('keeps the formatting, the hit washed inside it', async () => {
        const root = await messageRow({ content: { type: 'text', body: 'say *it loud*' }, styled: bold } as Partial<Message>, { marks: [{ offset: 8, length: 4 }] });
        const body = root.querySelector('.body--styled')!;
        expect(body.textContent).toBe('say *it loud*');
        expect(body.querySelector('.s-bold .m-match')!.textContent).toBe('loud');
    });

    it('finds the hits in quotes and code, by code points, across a link', () => {
        const quoted = { kind: 'plain', runs: [run('one two')] } as StyledBlock;
        const code = { kind: 'pre', lang: 'js', text: 'let a;\nlet b;' } as StyledBlock;
        const last = { kind: 'plain', runs: [run('two')] } as StyledBlock;
        const body = '> 😀 one two\n```js\nlet a;\nlet b;\n```\ntwo';
        const cps = [...body];
        const at = (word: string, nth = 0) => {
            let i = -1;
            const s = cps.map((c) => (c.length > 1 ? '#' : c)).join('');
            for (let n = 0; n <= nth; n++) i = s.indexOf(word, i + 1);
            return { offset: i, length: word.length };
        };
        const emoji = { ...quoted, runs: [run('😀 one two')] } as StyledBlock;
        const got = marksIn([{ kind: 'quote', depth: 1, blocks: [emoji] } as StyledBlock, code, last], body, [at('two'), at('let', 1), at('two', 1)]);
        expect(got.get(emoji)).toEqual([[7, 10]]);
        expect(got.get(code)).toEqual([[7, 10]]);
        expect(got.get(last)).toEqual([[0, 3]]);
    });
});

describe('a hidden message while selecting (issue #261)', () => {
    it('has the tick every other row has', async () => {
        const root = await messageRow({}, { veiled: true, selecting: true, selected: true });
        expect(root.querySelector('.pick.on')!.getAttribute('aria-checked')).toBe('true');
    });
});

describe('a small picture not loaded (issue #261)', () => {
    const photo = (thumb_width: number, thumb_height: number) =>
        ({ content: { type: 'media', caption: '', attachments: [{ type: 'image', url: 'https://x/a.png', name: 'harbour.png', mime: 'image/png', size: 4000, path: '', thumb_width, thumb_height }] } }) as unknown as Partial<Message>;

    it('is its icon alone, the name in the title; a big one has the words', async () => {
        const small = (await messageRow(photo(48, 48))).querySelector('.shot--waiting')!;
        expect(small.querySelector('span')).toBeNull();
        expect(small.getAttribute('title')).toContain('harbour.png');
        const big = (await messageRow(photo(160, 120))).querySelector('.shot--waiting')!;
        expect(big.textContent).toContain('harbour.png');
    });
});
