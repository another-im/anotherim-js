// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { Message, Transfer } from '../src/protocol/model.js';
import { share } from '../src/protocol/mock/fixtures.js';
import { pastedFiles } from '../src/views/composer.js';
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
 * The ticks, as the user asked on 2026-10-25: "sent = one dim mark,
 * delivered = two dim marks, read = three colored marks plus eye icon", then
 * "let's move eye icon to the left side of my bubble". One glyph per state,
 * so the pair and the triple take little more room than the single.
 */
describe('the delivery ticks', () => {
    it('is one dim check once the server has it', async () => {
        const el = await row(msg({ server_status: '' }));
        expect(el.shadowRoot!.querySelectorAll('svg.tick > path')).toHaveLength(1);
        expect(el.shadowRoot!.querySelectorAll('.tick--sent svg.tick > path')).toHaveLength(1);
        expect(el.shadowRoot!.querySelector('[title="Sent"]')).not.toBeNull();
        expect(el.shadowRoot!.querySelector('.tick--delivered, .tick--read, svg[data-icon="eye"]')).toBeNull();
    });

    it("is the dim pair on the peer's receipt, and three coloured checks with the eye once read", async () => {
        const delivered = await row(msg({ remote_status: 'delivered' }));
        expect(delivered.shadowRoot!.querySelectorAll('svg.tick > path')).toHaveLength(2);
        expect(delivered.shadowRoot!.querySelectorAll('.tick--delivered svg.tick > path')).toHaveLength(2);
        expect(delivered.shadowRoot!.querySelector('.tick--read, svg[data-icon="eye"]')).toBeNull();
        expect(delivered.shadowRoot!.querySelector('[title="Delivered"]')).not.toBeNull();

        const read = await row(msg({ remote_status: 'read' }));
        expect(read.shadowRoot!.querySelectorAll('.tick--read svg.tick > path')).toHaveLength(3);
        expect(read.shadowRoot!.querySelector('svg.tick')!.classList.contains('tick--3')).toBe(true);
        expect(read.shadowRoot!.querySelector('.meta [title="Read"]')).not.toBeNull();
        // The eye is the row's, before the bubble (so at its left), never in the meta line.
        const eye = read.shadowRoot!.querySelector('.row > .read-eye svg');
        expect(eye!.getAttribute('data-icon')).toBe('eye');
        expect(eye!.closest('.bubble')).toBeNull();
        expect(eye!.closest('.read-eye')!.nextElementSibling!.classList.contains('bubble')).toBe(true);
        expect(read.shadowRoot!.querySelector('.meta svg[data-icon="eye"], .read-until')).toBeNull();
        expect(delivered.shadowRoot!.querySelector('.read-eye')).toBeNull();
    });

    it('colours read alone, edge and all; sent and delivered keep the meta line\'s dim colour', () => {
        const css = String((customElements.get('aim-message-row') as unknown as { styles: unknown }).styles);
        const flat = css.replace(/\s+/g, ' ');
        expect(flat).toContain('.tick--read { color: var(--receipt); }');
        expect(flat).toMatch(/\.read-eye \{ flex: none; align-self: flex-end; [^}]*color: var\(--accent\); \}/);
        expect(flat).toMatch(/\.tick--read \.edge \{ display: inline; fill: var\(--receipt-edge\);/);
        expect(flat).not.toMatch(/\.tick--(sent|delivered)[^{]*\{[^}]*color:/);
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
