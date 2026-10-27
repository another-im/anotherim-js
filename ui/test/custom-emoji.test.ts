// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { CustomEmoji } from '../src/protocol/generated/api.js';
import type { Message, Transfer } from '../src/protocol/model.js';
import { spanRanges } from '../src/views/linkify.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';

/*
 * Custom emoji (XEP-0514 Emoji Markup, app 0.7.9): a span of the body drawn
 * as its picture the size of the text once the picture is here, its words
 * until then; a message of custom emoji alone (three at most) drawn large.
 */

afterEach(() => {
    document.body.innerHTML = '';
});

const URL_YUM = 'https://emoji.example.org/yum.png';
const URL_DUCK = 'https://emoji.example.org/duck.png';

function emoji(name: string, url: string, begin: number, end: number): CustomEmoji {
    return { algo: 'sha-256', hash: `h-${name}`, begin, end, name: `:${name}:`, media_type: 'image/png', url };
}

function msg(body: string, custom: CustomEmoji[], over: Partial<Message> = {}): Message {
    return {
        timestamp: 7,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        from_jid: 'mira@example.org',
        content: { type: 'text', body },
        custom_emoji: custom,
        ...over,
    };
}

function done(src: string): Transfer {
    return { state: 'done', loaded: 1, total: 1, src, width: 96, height: 96, error: '' } as Transfer;
}

async function draw(m: Message, transfers: Record<string, Transfer> = {}): Promise<ShadowRoot> {
    const el = document.createElement('aim-message-row') as AimMessageRow;
    el.message = m;
    el.transfers = transfers;
    document.body.appendChild(el);
    await el.updateComplete;
    return el.shadowRoot!;
}

describe('a custom emoji in the words', () => {
    it('is its picture in place of its shortcode, the size of the text', async () => {
        const body = 'Lunch was :yum: again';
        const root = await draw(msg(body, [emoji('yum', URL_YUM, 10, 15)]), { [URL_YUM]: done('blob:yum') });
        const img = root.querySelector<HTMLImageElement>('.body img.cemoji')!;
        expect(img.getAttribute('src')).toBe('blob:yum');
        expect(img.getAttribute('alt')).toBe(':yum:');
        expect(root.querySelector('.body')!.textContent).toBe('Lunch was  again');
        expect(root.querySelector('.body')!.classList.contains('body--emoji')).toBe(false);
    });

    it('reads as its words until the picture is here', async () => {
        const root = await draw(msg('Lunch was :yum: again', [emoji('yum', URL_YUM, 10, 15)]));
        expect(root.querySelector('.body img')).toBeNull();
        expect(root.querySelector('.body .cemoji-text')!.textContent).toBe(':yum:');
        expect(root.querySelector('.body')!.textContent).toBe('Lunch was :yum: again');
    });

    it('counts code points: an emoji before it does not shift it', async () => {
        const body = '\u{1F600} :duck:';
        const root = await draw(msg(body, [emoji('duck', URL_DUCK, 2, 8)]), { [URL_DUCK]: done('blob:duck') });
        expect(root.querySelector('.body img.cemoji')!.getAttribute('alt')).toBe(':duck:');
        expect(root.querySelector('.body')!.textContent).toBe('\u{1F600} ');
    });
});

describe('custom emoji alone', () => {
    it('up to three are drawn large', async () => {
        const body = ':duck: :yum:';
        const root = await draw(msg(body, [emoji('duck', URL_DUCK, 0, 6), emoji('yum', URL_YUM, 7, 12)]), {
            [URL_DUCK]: done('blob:duck'),
            [URL_YUM]: done('blob:yum'),
        });
        expect(root.querySelector('.body')!.classList.contains('body--emoji')).toBe(true);
        expect(root.querySelectorAll('.body img.cemoji')).toHaveLength(2);
    });

    it('four, or one with words beside it, are not', async () => {
        const four = await draw(
            msg(':a: :a: :a: :a:', [emoji('a', URL_YUM, 0, 3), emoji('a', URL_YUM, 4, 7), emoji('a', URL_YUM, 8, 11), emoji('a', URL_YUM, 12, 15)]),
        );
        expect(four.querySelector('.body')!.classList.contains('body--emoji')).toBe(false);
        document.body.innerHTML = '';
        const worded = await draw(msg(':a: hi', [emoji('a', URL_YUM, 0, 3)]));
        expect(worded.querySelector('.body')!.classList.contains('body--emoji')).toBe(false);
    });

    it('a retracted row draws none', async () => {
        const root = await draw(msg(':a:', [emoji('a', URL_YUM, 0, 3)], { retracted: true }), { [URL_YUM]: done('blob:a') });
        expect(root.querySelector('img.cemoji')).toBeNull();
    });
});

describe('the ranges', () => {
    it('an emoji span is a range of kind emoji with its picture; an empty or outside one is dropped', () => {
        expect(spanRanges('ab :x: cd', [{ kind: 'emoji', begin: 3, end: 6, src: 'blob:x', alt: ':x:' }])).toEqual([
            { start: 3, end: 6, href: '', kind: 'emoji', src: 'blob:x', alt: ':x:' },
        ]);
        expect(spanRanges('ab', [{ kind: 'emoji', begin: 1, end: 1 }])).toEqual([]);
        expect(spanRanges('ab', [{ kind: 'emoji', begin: 1, end: 9 }])).toEqual([]);
    });
});
