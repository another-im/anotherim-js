// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { Attachment, Message } from '../src/protocol/model.js';
import { inlineThumb } from '../src/protocol/thumbs.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';

/*
 * `Attachment.thumb` is the XEP-0264 thumbnail Tacky resolved from the
 * stanza's own `cid:` -- always a `data:` URI. Review 2026-09-28 (L1): the
 * rows drew whatever the field held, trusting the backend's formatting; now
 * only `data:image/…` reaches an `<img src>` or a `poster`.
 */
const PNG = 'data:image/png;base64,iVBORw0KGgo=';

describe('inlineThumb', () => {
    it('passes a data image through and drops anything else', () => {
        expect(inlineThumb(PNG)).toBe(PNG);
        expect(inlineThumb('DATA:IMAGE/JPEG;base64,/9j/')).toBe('DATA:IMAGE/JPEG;base64,/9j/');
        expect(inlineThumb('')).toBe('');
        expect(inlineThumb(undefined)).toBe('');
        expect(inlineThumb('https://tracker.example/pixel.png')).toBe('');
        expect(inlineThumb('http://x/y.png')).toBe('');
        expect(inlineThumb('data:text/html,<script>')).toBe('');
        expect(inlineThumb('javascript:alert(1)')).toBe('');
        expect(inlineThumb('blob:https://x/abc')).toBe('');
        expect(inlineThumb(' data:image/png;base64,AA==')).toBe('');
    });
});

describe('a row with a thumbnail that is not a data image', () => {
    function withThumb(thumb: string, over: Partial<Attachment> = {}): Message {
        return {
            timestamp: 1,
            is_outgoing: false,
            from_jid: 'pavel@another.im',
            edited: false,
            edited_ts: 0,
            retracted: false,
            reply_to_ts: 0,
            reactions: {},
            content: {
                type: 'media',
                caption: '',
                attachments: [
                    {
                        url: 'https://files.example/a',
                        path: '',
                        type: 'image',
                        name: 'a.png',
                        size: 10,
                        mime: 'image/png',
                        thumb,
                        thumb_width: 160,
                        thumb_height: 90,
                        ...over,
                    },
                ],
            },
        };
    }

    async function draw(m: Message) {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = m;
        el.transfers = {};
        document.body.appendChild(el);
        await el.updateComplete;
        // A video note draws inside its own element's shadow root.
        const roots: ParentNode[] = [el.shadowRoot!];
        for (const inner of el.shadowRoot!.querySelectorAll('aim-video-note')) {
            await (inner as HTMLElement & { updateComplete: Promise<unknown> }).updateComplete;
            roots.push(inner.shadowRoot!);
        }
        const srcs = roots.flatMap((r) =>
            [...r.querySelectorAll<HTMLImageElement | HTMLVideoElement>('img, video')].flatMap((n) => [
                n.getAttribute('src') ?? '',
                n.getAttribute('poster') ?? '',
            ]),
        );
        el.remove();
        return srcs;
    }

    it('draws the data image, and no address, for a picture, a clip and a video note', async () => {
        for (const over of [{}, { type: 'file', mime: 'video/mp4', name: 'a.mp4' }, { type: 'file', mime: 'video/mp4', kind: 'video_note', name: 'n.mp4' }]) {
            expect((await draw(withThumb(PNG, over))).filter(Boolean)).toContain(PNG);
            const shown = await draw(withThumb('https://tracker.example/pixel.png', over));
            expect(shown.some((s) => s.includes('tracker.example'))).toBe(false);
            expect((await draw(withThumb('javascript:alert(1)', over))).some((s) => s.startsWith('javascript:'))).toBe(false);
        }
    });
});
