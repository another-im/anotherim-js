// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { Attachment, Message, Transfer } from '../src/protocol/model.js';
import { share } from '../src/protocol/mock/fixtures.js';
import { fitWithin, WIRE_MAX } from '../src/protocol/thumbs.js';
import type { DirectTransfer } from '../src/state/direct-transfers.js';
import type { PendingUpload } from '../src/state/uploads.js';
import '../src/views/message-row.js';
import { inRing } from './ring-helper.js';
import { clipBox, mediaLed, SHOT_MIN, SHOT_MIN_HEIGHT, shotBox, type AimMessageRow } from '../src/views/message-row.js';

/*
 * The media bubbles keep their size (2026-10-02).
 *
 * The user, over two Android screenshots: "when we uploading file - the
 * bubble is small but then it become bigger and it leads to unneccessary
 * scroll up". A picture's box was an aspect-ratio under `width: min(320px,
 * 100%)`, a percentage that counts for nothing in a bubble sizing itself to
 * its content, so each form of the picture drew at its own natural width:
 * the 160-pixel wire thumbnail while it went up or was read back, at half the
 * box of the 320-pixel copy that replaced it, with a bar under it besides.
 * Now every form is drawn in the one box `shotBox` makes of whichever size
 * is known, and the bar lies over the picture.
 *
 * And: "video previews are broken - thumbnail is not neccessary, just fix the
 * ugliness. also encryption warning should be displayed", over clips drawn as
 * a sliver of black with the play glyph hanging out of it, in a chat in the
 * clear. The clip is a tile of its shape in pixels, the glyph round and
 * inside it, the name, length and size over it; a file that travelled in the
 * clear wears the open padlock in the meta line, whatever kind it is.
 */

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const URL_ = 'https://upload.another.im/a/shot.png';

afterEach(() => {
    document.body.innerHTML = '';
});

function msg(over: Partial<Message>): Message {
    return {
        timestamp: 1000,
        from_jid: 'pavel@another.im',
        is_outgoing: true,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: 'hi' },
        ...over,
    };
}

/** A phone screenshot, 1080x2400, as our own share carries it: the 72x160 wire thumbnail. */
function shotShare(over: Partial<Attachment> = {}): Message['content'] {
    const [tw, th] = fitWithin(1080, 2400, WIRE_MAX);
    return share({ url: URL_, mime: 'image/png', name: 'shot.png', size: 900_000, thumb: PNG, thumb_width: tw, thumb_height: th, ...over });
}

async function draw(set: (el: AimMessageRow) => void): Promise<AimMessageRow> {
    const el = document.createElement('aim-message-row') as AimMessageRow;
    set(el);
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

const styleOf = (el: AimMessageRow) => el.shadowRoot!.querySelector('img.shot')?.getAttribute('style') ?? '';

function transfer(state: Transfer['state'], over: Partial<Transfer> = {}): Transfer {
    return { state, loaded: state === 'done' ? 9 : 3, total: 9, src: state === 'done' ? 'blob:copy' : '', width: 0, height: 0, error: '', ...over };
}

describe('a picture keeps one box from its first paint to its last copy', () => {
    it('is the same box from the original, the 320-pixel copy and the wire thumbnail', () => {
        const [tw, th] = fitWithin(1080, 2400, WIRE_MAX);
        const box = shotBox(1080, 2400);
        expect(box).toBe('width: 144px; height: auto; aspect-ratio: 72 / 160');
        expect(shotBox(144, 320)).toBe(box);
        expect(shotBox(tw, th)).toBe(box);
        // A landscape one, whose thumbnail's height is a rounded number.
        expect(shotBox(4032, 3024)).toBe(shotBox(...fitWithin(4032, 3024, WIRE_MAX)));
        expect(shotBox(4032, 3024)).toContain('width: 320px');
        // A picture smaller than a thumbnail is drawn at its own size.
        expect(shotBox(100, 50)).toBe('width: 100px; height: auto; aspect-ratio: 100 / 50');
        expect(shotBox(0, 0)).toBe('');
    });

    it('the page\'s row going up, the backend\'s row going up, the row reading it back and the sent row reserve the same box', async () => {
        // The page's own row, the preview decoded: the original's size.
        const upload: PendingUpload = {
            id: 'up-1', chat: 'pavel@another.im', name: 'shot.png', size: 900_000, mime: 'image/png',
            preview: 'blob:copy', width: 1080, height: 2400, url: '', path: '', loaded: 3, total: 9, error: '',
        };
        const pending = await draw((el) => (el.upload = upload));
        // The backend's row, sent by path with no copy lent to it: the wire
        // thumbnail, with the upload's progress.
        const going: DirectTransfer = {
            id: 1, message: '@1000', acc: 'me@another.im', direction: 'upload', state: 'active',
            loaded: 3, total: 9, transport: 'http', peer: '', url: '', error: '',
        };
        const uploading = await draw((el) => {
            el.message = msg({ server_status: 'uploading', content: shotShare({ url: '', path: '/keep/shot.png' }) });
            el.direct = going;
        });
        // Up, and read back from the path or fetched: the thumbnail with the ring.
        const reading = await draw((el) => {
            el.message = msg({ content: shotShare() });
            el.transfers = { [URL_]: transfer('active') };
        });
        // Done: the 320-pixel copy, whose size is the original's.
        const sent = await draw((el) => {
            el.message = msg({ content: shotShare() });
            el.transfers = { [URL_]: transfer('done', { width: 1080, height: 2400 }) };
        });

        const box = shotBox(1080, 2400);
        for (const row of [pending, uploading, reading, sent]) expect(styleOf(row)).toBe(box);
        // No bar under any of them: where there is progress, it is over the picture.
        for (const row of [pending, uploading, reading, sent]) {
            expect(row.shadowRoot!.querySelector('.bubble > progress')).toBeNull();
        }
        // The same ring over the picture, up or down (2026-12-05).
        expect(await inRing(reading.shadowRoot!.querySelector('.shot-frame .veil--fetch'), '[role=progressbar]')).not.toBeNull();
        expect(await inRing(pending.shadowRoot!.querySelector('.shot-frame'), '[role=progressbar]')).not.toBeNull();
        expect(await inRing(uploading.shadowRoot!.querySelector('.shot-frame'), '[role=progressbar]')).not.toBeNull();
    });

    it('a sender\'s postage-stamp thumbnail gives way to the picture\'s own size once it is in', async () => {
        const stamp = await draw((el) => {
            el.message = msg({ is_outgoing: false, content: shotShare({ thumb_width: 18, thumb_height: 40 }) });
            el.transfers = { [URL_]: transfer('done', { width: 1080, height: 2400 }) };
        });
        expect(styleOf(stamp)).toBe(shotBox(1080, 2400));
    });
});

describe('one picture with a caption keeps its own box', () => {
    // 0.8.0-rc2 drew a captioned picture in a column with its caption (#77),
    // which shrank every captioned picture to a thumbnail; the picture is in
    // its shotBox again and the caption a block under it, short or long.
    const pic = (caption: string) =>
        draw((el) => {
            el.message = msg({ is_outgoing: false, content: { ...share({ url: URL_, mime: 'image/png', name: 'pond.png', size: 900_000 }), caption } as Message['content'] });
            el.transfers = { [URL_]: transfer('done', { width: 1600, height: 1000 }) };
        });

    it('a short caption: the picture fills its shotBox, the words under it', async () => {
        const row = await pic('деньги');
        expect(styleOf(row)).toBe(shotBox(1600, 1000));
        expect(styleOf(row)).toContain('width: 320px');
        expect(row.shadowRoot!.querySelector('.captioned')).toBeNull();
        expect(row.shadowRoot!.querySelector('.body')!.textContent).toContain('деньги');
    });

    it('a long caption does not change the picture\'s box', async () => {
        const row = await pic('A long caption.\n\nWith a second paragraph, and a third after it.');
        expect(styleOf(row)).toBe(shotBox(1600, 1000));
        expect(row.shadowRoot!.querySelector('.captioned')).toBeNull();
    });
});

/*
 * Tall and narrow pictures (the owner, 2026-12-03, over a phone screenshot
 * sent with a caption): "a small picture in a big dark frame, the bubble much
 * wider than it". The box is the picture's own shape at the 320-pixel cap
 * (centred on its blurred copy where the bubble is wider: see "a media
 * bubble follows its media" below); a
 * caption makes the bubble 220 wide at least and wraps inside it; a 1:6
 * strip is SHOT_MIN wide, a 6:1 panorama SHOT_MIN_HEIGHT tall, both cropped
 * to fill rather than letterboxed; the viewer shows the picture whole.
 */
describe('tall, wide and extreme pictures', () => {
    const tall = (caption: string, over: Partial<Attachment> = {}, tr: Partial<Transfer> = { width: 1080, height: 2400 }, outgoing = false) =>
        draw((el) => {
            el.message = msg({ is_outgoing: outgoing, content: { ...shotShare(over), caption } as Message['content'] });
            el.transfers = { [URL_]: transfer('done', tr) };
        });

    it('a 9:20 screenshot is 320 high and as wide as its shape, incoming and outgoing', async () => {
        for (const out of [false, true]) {
            const row = await tall('', {}, undefined, out);
            expect(styleOf(row)).toBe('width: 144px; height: auto; aspect-ratio: 72 / 160');
            row.remove();
        }
    });

    it('with a caption it keeps its own box, the bubble wide enough for the words', async () => {
        const row = await tall('это я в комнате, но пишет что никого другого нет?)0');
        expect(styleOf(row)).toBe('width: 144px; height: auto; aspect-ratio: 72 / 160');
        expect(row.shadowRoot!.querySelector('.body--caption')!.textContent).toContain('никого');
        // The bubble, not the caption alone, holds the floor: the words never run out of it.
        const css = (row.constructor as typeof AimMessageRow).elementStyles.map((s) => (s as CSSStyleSheet & { cssText: string }).cssText ?? '').join('\n');
        expect(css).toMatch(/\.bubble:has\(\.body--caption\)\s*\{\s*min-width: min\(220px, 100%\)/);
        expect(css).not.toContain('min-width: max(100%, 200px)');
    });

    it('a narrow picture not fetched yet offers its download as the icon alone, a wide one with its words', async () => {
        const narrow = await draw((el) => {
            el.message = msg({ is_outgoing: false, content: shotShare({ size: 0 }) });
            el.transfers = { [URL_]: transfer('idle') };
        });
        const badge = narrow.shadowRoot!.querySelector('button.fetch-badge')!;
        expect(badge.getAttribute('aria-label')).toBe('Download');
        expect(badge.querySelector('span')).toBeNull();
        const wide = await draw((el) => {
            el.message = msg({ is_outgoing: false, content: shotShare({ size: 0, thumb_width: 160, thumb_height: 90 }) });
            el.transfers = { [URL_]: transfer('idle') };
        });
        expect(wide.shadowRoot!.querySelector('button.fetch-badge span')!.textContent).toBe('Download');
    });

    it('a wide picture with a caption keeps its own box', async () => {
        const row = await tall('wide', { thumb_width: 160, thumb_height: 90 }, { width: 1600, height: 900 });
        expect(styleOf(row)).toBe(shotBox(1600, 900));
        expect(styleOf(row)).toContain('width: 320px');
    });

    it('a 1:6 strip is SHOT_MIN wide and a 6:1 panorama SHOT_MIN_HEIGHT high, both cropped to fill', () => {
        expect(shotBox(600, 3600)).toBe(`width: ${SHOT_MIN}px; height: auto; aspect-ratio: ${SHOT_MIN} / 320`);
        expect(shotBox(3600, 600)).toBe(`width: 320px; height: auto; aspect-ratio: 320 / ${SHOT_MIN_HEIGHT}; min-height: ${SHOT_MIN_HEIGHT}px`);
        // A small picture stays at its own size, unless a caption asks for more.
        expect(shotBox(30, 100)).toBe('width: 30px; height: auto; aspect-ratio: 30 / 100');
        expect(shotBox(30, 100, 200)).toBe('width: 200px; height: auto; aspect-ratio: 200 / 320');
    });

    it('a thumbnail of another shape (a square crop) gives way to the picture\'s own shape', async () => {
        const row = await tall('', { thumb_width: 160, thumb_height: 160 });
        expect(styleOf(row)).toBe(shotBox(1080, 2400));
        // Before it is fetched, the size the sender stated wins over the crop too.
        const stated = await draw((el) => (el.message = msg({ is_outgoing: false, content: shotShare({ thumb_width: 160, thumb_height: 160, width: 1080, height: 2400 }) })));
        expect(styleOf(stated)).toBe(shotBox(1080, 2400));
    });

    it('the placeholder before the picture has the same box, so nothing jumps', async () => {
        const row = await tall('caption', {}, { width: 0, height: 0 });
        const veiled = await draw((el) => {
            el.message = msg({ is_outgoing: false, content: { ...shotShare(), caption: 'caption' } as Message['content'] });
            el.transfers = { [URL_]: transfer('idle') };
        });
        expect(styleOf(veiled)).toBe(styleOf(row));
    });

    it('an album of tall pictures keeps its square cells, the caption under the grid', async () => {
        const a = { type: 'image' as const, mime: 'image/png', name: 'a.png', size: 9, path: '', thumb: PNG, thumb_width: 72, thumb_height: 160 };
        const row = await draw((el) => {
            el.message = msg({ is_outgoing: false, content: { type: 'media', caption: 'three', attachments: [0, 1, 2].map((i) => ({ ...a, url: `${URL_}${i}` })) } as Message['content'] });
        });
        expect(row.shadowRoot!.querySelectorAll('.album img.shot').length).toBe(3);
        expect(row.shadowRoot!.querySelector('.album + .body--caption, .album ~ .body--caption')).not.toBeNull();
    });
});

describe('a video clip', () => {
    const clip = (over: Partial<Attachment> = {}, m: Partial<Message> = {}) =>
        msg({
            is_outgoing: false,
            content: share({ url: 'https://tg.example.org/f/clip.mp4', mime: 'video/mp4', name: 'clip.mp4', size: 3_400_000, duration: 14_000, ...over }),
            ...m,
        });

    it('is a 16:9 tile in pixels with a round play button inside it, its name, length and size, with no thumbnail', async () => {
        const el = await draw((r) => (r.message = clip()));
        const tile = el.shadowRoot!.querySelector<HTMLButtonElement>('button.clip--idle')!;
        expect(tile.style.width).toBe('320px');
        expect(tile.style.aspectRatio).toBe('1.778 / 1');
        expect(tile.querySelector('img')).toBeNull();
        expect(tile.querySelector('.play svg')).not.toBeNull();
        expect(tile.querySelector('.clip-name')!.textContent).toBe('clip.mp4');
        const meta = tile.querySelector('.clip-meta')!.textContent!.replace(/\s+/g, ' ');
        expect(meta).toContain('0:14');
        expect(meta).toContain('3.2 MB');
        // The time is in the bubble's meta line, under the tile, not on it.
        expect(tile.querySelector('.meta')).toBeNull();
        expect(el.shadowRoot!.querySelector('.bubble > .meta')).not.toBeNull();
    });

    it('takes the clip\'s shape when it is known, kept between 1:2 and 2:1', () => {
        expect(clipBox(1080, 1920)).toBe('width: 180px; aspect-ratio: 0.563');
        expect(clipBox(160, 90)).toBe('width: 320px; aspect-ratio: 1.778');
        expect(clipBox(100, 1000)).toBe('width: 160px; aspect-ratio: 0.5');
        expect(clipBox(0, 0)).toBe('width: 320px; aspect-ratio: 1.778');
    });

    it('in the clear wears no mark, as a text in the clear does; under OMEMO the shield', async () => {
        const plain = await draw((r) => (r.message = clip()));
        expect(plain.shadowRoot!.querySelector('.meta .plain, .meta .omemo')).toBeNull();

        const sealed = await draw(
            (r) => (r.message = clip({ url: 'aesgcm://tg.example.org/f/clip.mp4#00' }, { encryption: 'omemo' })),
        );
        expect(sealed.shadowRoot!.querySelector('.meta [aria-label="Trusted without checking"] svg.shield')).not.toBeNull();
    });
});

describe('one encryption mark for every kind of message', () => {
    it('no mark on text, a picture, a file or a sound in the clear; the shield on each under OMEMO', async () => {
        for (const kind of ['text', 'image/png', 'application/pdf', 'audio/ogg']) {
            const content = kind === 'text' ? undefined : share({ url: URL_, mime: kind, name: 'x' });
            const plain = await draw((r) => (r.message = msg({ is_outgoing: false, ...(content ? { content } : {}) })));
            expect(plain.shadowRoot!.querySelector('.meta .plain, .meta .omemo'), kind).toBeNull();
            plain.remove();
            const sealed = await draw((r) => (r.message = msg({ is_outgoing: false, encryption: 'omemo', ...(content ? { content } : {}) })));
            expect(sealed.shadowRoot!.querySelector('.meta .omemo'), kind).not.toBeNull();
            sealed.remove();
        }
    });
});

/*
 * The bubble is its media's width (the owner, 0.10.0-rc4, over a phone
 * screenshot under a long reply quote: "something seems off with the
 * proportions of either the bubble or the preview"). A bubble of one picture
 * or clip, or an album, is `.bubble--media`: the nick, a forward's header and
 * the quote are cut at the media's width as the caption wraps at it, 220px
 * at least; a picture narrower than the bubble is centred on a blurred copy
 * of itself rather than left at the start of an empty bubble.
 */
describe('a media bubble follows its media', () => {
    const css = () => (customElements.get('aim-message-row') as unknown as typeof AimMessageRow).elementStyles.map((s) => (s as CSSStyleSheet & { cssText: string }).cssText ?? '').join('\n');
    const pic = (over: Partial<Message> = {}, content: Message['content'] = shotShare()) =>
        draw((el) => {
            el.message = msg({ is_outgoing: false, content, ...over });
            el.transfers = { [URL_]: transfer('done', { width: 1080, height: 2340 }) };
        });

    it('which rows are led by their media: a picture, a clip, an album; not a file, a sticker or words', () => {
        const att = (a: Partial<Attachment>) => ({ url: URL_, name: 'x', mime: '', size: 1, path: '', thumb: '', thumb_width: 0, thumb_height: 0, type: 'file', ...a }) as Attachment;
        const of = (...atts: Attachment[]) => msg({ content: { type: 'media', caption: '', attachments: atts } as Message['content'] });
        expect(mediaLed(of(att({ type: 'image', mime: 'image/png' })))).toBe(true);
        expect(mediaLed(of(att({ type: 'file', mime: 'video/mp4' })))).toBe(true);
        expect(mediaLed(of(att({ type: 'image', mime: 'image/png' }), att({ type: 'image', mime: 'image/jpeg' })))).toBe(true);
        expect(mediaLed(of(att({ type: 'file', mime: 'application/pdf' })))).toBe(false);
        expect(mediaLed(of(att({ type: 'image', mime: 'image/png' }), att({ type: 'file', mime: 'application/pdf' })))).toBe(false);
        expect(mediaLed(of(att({ type: 'file', mime: 'video/mp4', kind: 'video_note' } as Partial<Attachment>)))).toBe(false);
        expect(mediaLed({ ...of(att({ type: 'image', mime: 'image/webp' })), sticker: true })).toBe(false);
        expect(mediaLed(msg({}))).toBe(false);
    });

    it('a phone screenshot is 320px high at most, its width from its shape', () => {
        const box = shotBox(1080, 2340);
        const w = Number(/width: ([\d.]+)px/.exec(box)![1]);
        const [rw, rh] = /aspect-ratio: (\d+) \/ (\d+)/.exec(box)!.slice(1).map(Number) as [number, number];
        expect(w / (rw / rh)).toBeLessThanOrEqual(320);
        expect(w / (rw / rh)).toBeGreaterThan(300);
        expect(Math.abs(rw / rh - 1080 / 2340)).toBeLessThan(0.02);
    });

    it('its bubble is marked, a file\'s is not', async () => {
        const row = await pic({ reply_body: 'a long line quoted from far up the room, far wider than the picture', reply_author_jid: 'mira@example.org' });
        expect(row.shadowRoot!.querySelector('.bubble')!.classList.contains('bubble--media')).toBe(true);
        const file = await pic({}, share({ url: URL_, mime: 'application/pdf', name: 'plan.pdf', size: 9 }));
        expect(file.shadowRoot!.querySelector('.bubble')!.classList.contains('bubble--media')).toBe(false);
    });

    it('the fetched picture carries its blurred copy, shown only where the bubble is wider than it', async () => {
        const row = await pic();
        const halo = row.shadowRoot!.querySelector<HTMLElement>('.shot-frame > .halo')!;
        expect(halo.getAttribute('style')).toContain('blob:copy');
        expect(css()).toMatch(/\.shot-frame > \.halo\s*\{\s*display: none;/);
        expect(css()).toMatch(/\.bubble--media \.shot-frame > \.halo\s*\{\s*display: block;/);
    });

    it('the nick, a forward and the quote add nothing to its width; with them it is 220px at least', () => {
        expect(css()).toMatch(/\.bubble--media > \.nick,\s*\.bubble--media > \.forwarded,\s*\.bubble--media > \.quote\s*\{\s*width: 0;\s*min-width: 100%;/);
        expect(css()).toMatch(/\.bubble--media:has\(> \.nick, > \.forwarded, > \.quote\)\s*\{\s*min-width: min\(220px, 100%\)/);
    });
});
