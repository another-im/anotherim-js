// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { Attachment, Message, Transfer } from '../src/protocol/model.js';
import { attachment, share } from '../src/protocol/mock/fixtures.js';
import { fitWithin, WIRE_MAX } from '../src/protocol/thumbs.js';
import type { DirectTransfer } from '../src/state/direct-transfers.js';
import type { PendingUpload } from '../src/state/uploads.js';
import '../src/views/message-row.js';
import { captionBox, clipBox, shotBox, type AimMessageRow } from '../src/views/message-row.js';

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

describe('one picture with a caption is one column with it (#77)', () => {
    it('reaches from the picture\'s own box to its width at 320 pixels high, no further for a small one', () => {
        // Landscape 16:10: 320 wide in its own box, up to 512 under a long caption.
        expect(captionBox(1600, 1000)).toBe('--shot-base: 320px; --shot-cap: 512px');
        // Portrait: already 320 high, so the caption wraps at its width.
        const [w] = fitWithin(800, 1200, WIRE_MAX);
        expect(captionBox(800, 1200)).toBe(`--shot-base: ${w * 2}px; --shot-cap: ${w * 2}px`);
        // Smaller than a thumbnail: its own size, not blown up.
        expect(captionBox(100, 50)).toBe('--shot-base: 100px; --shot-cap: 100px');
        expect(captionBox(0, 0)).toBe('');
    });

    it('draws the picture and the caption in that column; an album or a bare picture keeps its layout', async () => {
        const pic: Attachment = attachment({ url: 'https://example.org/upload/pond.png', type: 'image', name: 'pond.png', mime: 'image/png', size: 4 });
        const row = (caption: string, attachments: Attachment[]) =>
            draw((el) => {
                el.message = { timestamp: 1, is_outgoing: false, from_jid: 'pavel@another.im', body: '', server_status: '', content: { type: 'media', caption, attachments } } as unknown as Message;
                el.transfers = { [pic.url]: transfer('done', { width: 1600, height: 1000 }) };
            });
        const long = 'A long caption.\n\nWith a second paragraph, and a third after it.';
        const one = (await row(long, [pic])).shadowRoot!;
        const col = one.querySelector('.captioned')!;
        expect(col.getAttribute('style')).toBe('--shot-base: 320px; --shot-cap: 512px');
        expect([...col.children].map((c) => c.classList[0])).toEqual(['shot-frame', 'body']);
        expect(col.querySelector('.body')!.textContent).toContain('second paragraph');
        // No caption: the picture alone, as before.
        expect((await row('', [pic])).shadowRoot!.querySelector('.captioned')).toBeNull();
        // Two pictures are an album, the caption under the grid.
        const two = (await row(long, [pic, { ...pic, url: 'https://example.org/upload/b.png' }])).shadowRoot!;
        expect(two.querySelector('.captioned')).toBeNull();
        expect(two.querySelector('.album')).not.toBeNull();
    });
});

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
            id: 1, message: 1000, acc: 'me@another.im', direction: 'upload', state: 'active',
            loaded: 3, total: 9, transport: 'http', peer: '', url: '', error: '',
        };
        const uploading = await draw((el) => {
            el.message = msg({ server_status: 'uploading', content: shotShare({ url: '', path: '/keep/shot.png' }) });
            el.direct = going;
        });
        // Up, and read back from the path or fetched: the thumbnail with the bar.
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
        expect(reading.shadowRoot!.querySelector('.shot-frame > img.shot + progress')).not.toBeNull();
        expect(pending.shadowRoot!.querySelector('.shot-frame [role=progressbar]')).not.toBeNull();
        expect(uploading.shadowRoot!.querySelector('.shot-frame [role=progressbar]')).not.toBeNull();
    });

    it('a sender\'s postage-stamp thumbnail gives way to the picture\'s own size once it is in', async () => {
        const stamp = await draw((el) => {
            el.message = msg({ is_outgoing: false, content: shotShare({ thumb_width: 18, thumb_height: 40 }) });
            el.transfers = { [URL_]: transfer('done', { width: 1080, height: 2400 }) };
        });
        expect(styleOf(stamp)).toBe(shotBox(1080, 2400));
    });
});

describe('a video clip', () => {
    const clip = (over: Partial<Attachment> = {}, m: Partial<Message> = {}) =>
        msg({
            is_outgoing: false,
            content: share({ url: 'https://tg.another.im/f/clip.mp4', mime: 'video/mp4', name: 'clip.mp4', size: 3_400_000, duration: 14_000, ...over }),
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
            (r) => (r.message = clip({ url: 'aesgcm://tg.another.im/f/clip.mp4#00' }, { encryption: 'omemo' })),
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
