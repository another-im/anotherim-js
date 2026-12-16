// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { Message, Transfer } from '../src/protocol/model.js';
import { share } from '../src/protocol/mock/fixtures.js';
import { ownCopy, pastedFiles } from '../src/views/composer.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';

function msg(over: Partial<Message> = {}): Message {
    return {
        timestamp: 1000,
        from_jid: 'me@example.com',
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

async function row(m: Message, transfers: Record<string, Transfer> = {}): Promise<AimMessageRow> {
    const el = document.createElement('aim-message-row') as AimMessageRow;
    el.message = m;
    el.transfers = transfers;
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

const text = (el: HTMLElement) => el.shadowRoot?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

/*
 * The ticks, as the user asked on 2026-10-25: "in the chat itself, we have
 * only color and instead of colouring read - we adding an eye": one dim
 * check for sent, the dim pair for delivered and for read, no third check
 * and no read colour; the eye (`seenCount`, every read row) sits at the meta
 * line's left, drawn as the shield is ("the eye, read indicator - it should
 * be at the left side INSIDE bubble. color and shape is the same as omemo
 * shield").
 */
describe('the delivery ticks', () => {
    it('is one dim check once the server has it', async () => {
        const el = await row(msg({ server_status: '' }));
        expect(el.shadowRoot!.querySelectorAll('svg.tick > path')).toHaveLength(1);
        expect(el.shadowRoot!.querySelectorAll('.tick--sent svg.tick > path')).toHaveLength(1);
        expect(el.shadowRoot!.querySelector('[title="Sent"]')).not.toBeNull();
        expect(el.shadowRoot!.querySelector('.tick--delivered, .tick--read, svg[data-icon="eye"]')).toBeNull();
    });

    it('is the dim pair delivered and read alike, with no third check and no eye of its own', async () => {
        const delivered = await row(msg({ remote_status: 'delivered' }));
        expect(delivered.shadowRoot!.querySelectorAll('.tick--delivered svg.tick > path')).toHaveLength(2);
        expect(delivered.shadowRoot!.querySelector('[title="Delivered"]')).not.toBeNull();

        const read = await row(msg({ remote_status: 'read' }));
        expect(read.shadowRoot!.querySelectorAll('.tick--read svg.tick > path')).toHaveLength(2);
        expect(read.shadowRoot!.querySelector('.meta [title="Read"]')).not.toBeNull();
        expect(read.shadowRoot!.querySelector('svg.tick')!.getAttribute('viewBox')).toBe('0 0 16 12');
        expect(read.shadowRoot!.querySelector('.edge, .tick--3')).toBeNull();
        // The eye is the chat's to hand out, to one row: none unasked.
        expect(read.shadowRoot!.querySelector('.read-eye, svg[data-icon="eye"]')).toBeNull();
    });

    it('draws the eye at the start of our meta line, the ticks after it, inside the bubble, on the row handed a count', async () => {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = msg({ remote_status: 'read' });
        el.seenCount = 1;
        document.body.appendChild(el);
        await el.updateComplete;
        const eye = el.shadowRoot!.querySelector('.read-eye')!;
        expect(eye.parentElement!.classList.contains('meta')).toBe(true);
        // Ours: the eye first, then the time and the ticks at the outer edge (the owner, 2026-12-16).
        expect(eye.previousElementSibling).toBeNull();
        expect(eye.nextElementSibling!.textContent).toMatch(/\d/);
        expect(eye.parentElement!.lastElementChild!.classList.contains('tick--read')).toBe(true);
        expect(eye.querySelector('.read-count')!.textContent).toBe('1');
        expect(eye.closest('.bubble')).not.toBeNull();
        expect(el.shadowRoot!.querySelector('.row > .read-eye')).toBeNull();
        expect(el.shadowRoot!.querySelector('.meta .tick--read svg.tick')).not.toBeNull();
        expect(eye.getAttribute('aria-label')).toBe('Read by 1 person');
        expect(eye.tagName).toBe('BUTTON');
        // 0.9's eye (the owner, 2026-12-16): filled, edged in --shield-edge, the pupil cut in
        // --shield-cut; in a 19px box, so its ink is as tall as the 15px shield's.
        const svg = eye.querySelector('svg[data-icon="eye"]')!;
        expect(svg.getAttribute('width')).toBe('19');
        expect(svg.getAttribute('height')).toBe('19');
        expect(svg.getAttribute('viewBox')).toBe('0 0 24 24');
        expect(svg.getAttribute('stroke-width')).toBe('1.75');
        const path = svg.querySelector('path')!;
        expect(path.getAttribute('fill')).toBe('currentColor');
        expect(path.getAttribute('style')).toContain('var(--shield-edge, currentColor)');
        expect(svg.querySelector('circle')!.getAttribute('style')).toContain('var(--shield-cut');
        expect(eye.classList.contains('read-eye--verified')).toBe(false);
        // No count, no eye.
        el.seenCount = 0;
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.read-eye')).toBeNull();
    });

    it("someone else's meta line mirrors ours: the time first, then the shield, the eye last", async () => {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = msg({ is_outgoing: false, from_jid: 'pavel@another.im', encryption: 'omemo' });
        el.senderTrust = 'verified';
        el.seenCount = 2;
        document.body.appendChild(el);
        await el.updateComplete;
        const meta = el.shadowRoot!.querySelector('.meta')!;
        const kinds = [...meta.children].map((c) => (c.classList.contains('time') ? 'time' : c.classList.contains('omemo') ? 'shield' : c.classList.contains('read-eye') ? 'eye' : c.className));
        expect(kinds).toEqual(['time', 'shield', 'eye']);
        // And ours, the same message sent: the eye, the shield, the time, the ticks.
        el.message = msg({ remote_status: 'read', encryption: 'omemo' });
        await el.updateComplete;
        const own = [...el.shadowRoot!.querySelector('.meta')!.children].map((c) =>
            c.classList.contains('time') ? 'time' : c.classList.contains('omemo') ? 'shield' : c.classList.contains('read-eye') ? 'eye' : c.className.startsWith('tick') ? 'ticks' : c.className,
        );
        expect(own).toEqual(['eye', 'shield', 'time', 'ticks']);
    });

    it("marks the eye beside a verified shield, which is the meta line's colour as the eye", async () => {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = msg({ remote_status: 'read', encryption: 'omemo' });
        el.senderTrust = 'verified';
        el.seenCount = 1;
        document.body.appendChild(el);
        await el.updateComplete;
        const eye = el.shadowRoot!.querySelector('.read-eye')!;
        expect(eye.classList.contains('read-eye--verified')).toBe(true);
        expect(el.shadowRoot!.querySelector('.meta .shield--verified')).not.toBeNull();
        // Right before the shield; the ticks after the time (the owner, 2026-12-16).
        expect(eye.nextElementSibling!.classList.contains('omemo')).toBe(true);
        el.senderTrust = 'trusted';
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.read-eye')!.classList.contains('read-eye--verified')).toBe(false);
    });

    it('colours no tick; the eye in the verified shield\'s colour beside one', () => {
        const css = String((customElements.get('aim-message-row') as unknown as { styles: unknown }).styles);
        const flat = css.replace(/\s+/g, ' ');
        expect(flat).not.toMatch(/\.tick--(sent|delivered|read)[^{]*\{[^}]*color:/);
        expect(flat).not.toContain('receipt-edge');
        expect(flat).toContain('.meta .read-eye { display: inline-flex; align-items: center; opacity: var(--read-eye-opacity, 0.5); }');
        // The shield and the eye on one middle.
        expect(flat).toContain('.meta .omemo svg, .meta .read-eye svg { display: block; }');
        expect(flat).toContain('.meta .read-eye svg { margin-block: -1.5px; }');
        // The words trimmed to their figures, so the line's centring is theirs.
        expect(flat).toContain('.meta > span, .meta > .edited, .meta .read-count { text-box: trim-both cap alphabetic; }');
        expect(flat).not.toContain('meta-mark-drop');
        expect(flat).not.toMatch(/\.read-eye[^{]*\{[^}]*margin-inline-end: auto/);
        expect(flat).not.toContain('.read-eye--verified {');
        expect(flat).not.toContain('.row > .read-eye');
        expect(flat).toContain('.meta .shield--verified { color: inherit; }');
    });

    it('is an ellipsis while on its way, and no tick at all', async () => {
        const el = await row(msg({ server_status: 'pending' }));
        expect(el.shadowRoot!.querySelector('svg.tick')).toBeNull();
        expect(text(el)).toContain('···');
    });
});

describe('a video clip in the feed', () => {
    const clip = () =>
        msg({
            is_outgoing: false,
            content: share({
                url: 'https://dl.example/GET/v.mp4',
                mime: 'video/mp4',
                name: 'v.mp4',
                size: 2048,
                duration: 4100,
                thumb: 'data:image/webp;base64,AAAA',
                thumb_width: 160,
                thumb_height: 90,
            }),
        });

    it("is the sender's thumbnail under a play glyph with the length, before any fetch", async () => {
        const el = await row(clip());
        const idle = el.shadowRoot!.querySelector<HTMLButtonElement>('button.clip--idle')!;
        expect(idle).not.toBeNull();
        expect(idle.querySelector<HTMLImageElement>('img.under')!.src).toBe('data:image/webp;base64,AAAA');
        // A tile of the clip's shape, 320 pixels wide (a width in pixels, not
        // a percentage the bubble would shrink to its glyph).
        expect(idle.style.width).toBe('320px');
        expect(idle.style.aspectRatio).toBe('1.778 / 1');
        expect(text(el)).toContain('0:04');
        expect(text(el)).toContain('2.0 kB');
        expect(el.shadowRoot!.querySelector('video')).toBeNull();
    });

    it('is a player on its poster once the bytes are in', async () => {
        const el = await row(clip(), {
            'https://dl.example/GET/v.mp4': {
                state: 'done',
                loaded: 2048,
                total: 2048,
                src: 'blob:clip',
                poster: 'blob:poster',
                width: 640,
                height: 360,
                error: '',
            },
        });
        const video = el.shadowRoot!.querySelector<HTMLVideoElement>('video.clip')!;
        expect(video).not.toBeNull();
        expect(video.getAttribute('src')).toBe('blob:clip');
        expect(video.getAttribute('poster')).toBe('blob:poster');
        // The box the idle tile had: the player takes its place unmoved.
        expect(video.style.width).toBe('320px');
        expect(video.style.aspectRatio).toBe('1.778 / 1');
        expect(el.shadowRoot!.querySelector('button.clip--idle')).toBeNull();
    });

    it('is a player for any audio file too, its length read off the bytes', async () => {
        const el = await row(
            msg({
                is_outgoing: false,
                content: share({ url: 'https://dl.example/GET/song.mp3', mime: 'audio/mpeg', name: 'song.mp3', size: 9 }),
            }),
        );
        expect(el.shadowRoot!.querySelector('aim-voice-note')).not.toBeNull();
        expect(text(el)).not.toContain('Download');
    });
});

/*
 * Ctrl+V with a picture on the clipboard. `files` is empty on WebKit for a
 * copied image; the items carry it. A file in both is one file.
 */
describe('pastedFiles', () => {
    const png = (name = '') => new File([new Uint8Array([137, 80, 78, 71])], name, { type: 'image/png' });

    it('takes a copied picture from the items when files is empty, and names it', () => {
        const data = {
            files: [] as File[],
            items: [
                { kind: 'file', getAsFile: () => png() },
                { kind: 'string', getAsFile: () => null },
            ],
        } as unknown as DataTransfer;
        const out = pastedFiles(data);
        expect(out).toHaveLength(1);
        expect(out[0]!.type).toBe('image/png');
        expect(out[0]!.name).toMatch(/^paste-.*\.png$/);
    });

    it('does not take a file twice when it is in both lists', () => {
        const f = png('shot.png');
        const data = { files: [f], items: [{ kind: 'file', getAsFile: () => f }] } as unknown as DataTransfer;
        const out = pastedFiles(data);
        expect(out).toHaveLength(1);
        expect(out[0]!.name).toBe('shot.png');
    });

    it('takes a picture Chrome lists in both once, though getAsFile gives a new File each time', () => {
        const data = { files: [png('image.png')], items: [{ kind: 'file', getAsFile: () => png('image.png') }] } as unknown as DataTransfer;
        expect(pastedFiles(data)).toHaveLength(1);
    });

    it('is nothing for text alone', () => {
        const data = { files: [], items: [{ kind: 'string', getAsFile: () => null }] } as unknown as DataTransfer;
        expect(pastedFiles(data)).toHaveLength(0);
    });
});

/* A paste's file that came out empty (issue #193). */
describe('pastedFiles and ownCopy with no bytes', () => {
    const png = (name = '') => new File([new Uint8Array([137, 80, 78, 71])], name, { type: 'image/png' });
    const empty = () => new File([], 'image.png', { type: 'image/png' });

    it('takes the items when `files` lists only empty entries and an item has bytes', () => {
        const data = { files: [empty()], items: [{ kind: 'file', getAsFile: () => png('image.png') }] } as unknown as DataTransfer;
        const out = pastedFiles(data);
        expect(out.map((f) => f.size)).toEqual([4]);
    });

    it('keeps the empty entry when nothing has bytes, for the paste to report', () => {
        const data = { files: [empty()], items: [{ kind: 'file', getAsFile: () => empty() }] } as unknown as DataTransfer;
        expect(pastedFiles(data).map((f) => f.size)).toEqual([0]);
    });

    it('ownCopy of a file that reads back shorter than it says is empty', async () => {
        const short = Object.assign(png('a.png'), { arrayBuffer: async () => new ArrayBuffer(1) });
        expect((await ownCopy(short)).size).toBe(0);
        expect((await ownCopy(png('b.png'))).size).toBe(4);
    });
});
