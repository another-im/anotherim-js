// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { quoteParts, type Message } from '../src/protocol/model.js';
import { previewParts } from '../src/views/chat-list.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';

/*
 * The user, 2026-10-22: a reply to a picture showed the picture's encrypted
 * link -- "we can use same approach as in chat list" -- and a forward in
 * the chat list read "Forwarded: ...", where Telegram has an arrow, with
 * Telegram's "Forwarded from" header in the bubble.
 */
function msg(over: Partial<Message> = {}): Message {
    return {
        timestamp: 1000,
        from_jid: 'mira@example.org',
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: 'hello' },
        ...over,
    };
}

const PHOTO = msg({
    timestamp: 500,
    content: {
        type: 'media',
        caption: '',
        attachments: [{ url: 'aesgcm://h/p.jpg#k', path: '', type: 'image', name: 'p.jpg', size: 1, mime: 'image/jpeg', thumb: '', thumb_width: 0, thumb_height: 0 }],
    },
} as Partial<Message>);

const LONG = `aesgcm://upload.example.org/${'a'.repeat(40)}/IMG_2026.jpg#${'f'.repeat(88)}`;

describe("a reply's quote", () => {
    it('reads a file from the target row: its glyph and caption, or "Photo"', () => {
        expect(quoteParts(LONG.slice(0, 80) + '…', PHOTO)).toEqual({ kind: 'image', words: 'Photo' });
        const captioned = { ...PHOTO, content: { ...PHOTO.content!, caption: 'the  pond' } } as Message;
        expect(quoteParts('x', captioned)).toEqual({ kind: 'image', words: 'the pond' });
        // Words stay words, a link in them included.
        expect(quoteParts('https://example.org/a.png', msg({ content: { type: 'text', body: 'https://example.org/a.png' } }))).toEqual({
            kind: '',
            words: 'https://example.org/a.png',
        });
    });

    it('without the row, reads a lone URL by its extension, and never shows an encrypted one', () => {
        expect(quoteParts(LONG)).toEqual({ kind: 'image', words: 'Photo' });
        expect(quoteParts('aesgcm://h/clip.mp4#k')).toEqual({ kind: 'video', words: 'Video' });
        expect(quoteParts('aesgcm://h/notes%20v2.pdf#k')).toEqual({ kind: 'file', words: 'notes v2.pdf' });
        // libtacky 1.3.0's hidden slot name says nothing to a reader.
        expect(quoteParts('aesgcm://h/u/0123456789abcdef#k')).toEqual({ kind: 'file', words: 'Attachment' });
        // Cut by tacky at 80 characters, the name with it.
        expect(quoteParts(LONG.slice(0, 80) + '…')).toEqual({ kind: 'file', words: 'Attachment' });
        expect(quoteParts('https://example.org/page')).toEqual({ kind: '', words: 'https://example.org/page' });
        expect(quoteParts('see https://example.org/a.png')).toEqual({ kind: '', words: 'see https://example.org/a.png' });
    });

    it("reads libtacky's reply_kind where the row is not on the page", () => {
        expect(quoteParts('', null, 'image')).toEqual({ kind: 'image', words: 'Photo' });
        expect(quoteParts('the pond', null, 'video')).toEqual({ kind: 'video', words: 'the pond' });
        expect(quoteParts('', null, 'voice')).toEqual({ kind: 'voice', words: 'Voice message' });
        expect(quoteParts('', null, 'video_note')).toEqual({ kind: 'video', words: 'Video message' });
        expect(quoteParts('n.pdf', null, 'file')).toEqual({ kind: 'file', words: 'n.pdf' });
        expect(quoteParts('', null, 'sticker')).toEqual({ kind: '', words: 'Sticker' });
        expect(quoteParts('\u{1f986}', null, 'sticker')).toEqual({ kind: '', words: '\u{1f986} Sticker' });
    });

    it('quotes a caption-less picture by reply_kind alone, with no reply_body', async () => {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = msg({ reply_to_ts: 500, reply_kind: 'image' });
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.quote .what')?.textContent?.trim()).toBe('Photo');
        el.remove();
    });

    it('in the bubble: the glyph and the word, not the link', async () => {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = msg({ reply_to_ts: 500, reply_body: LONG.slice(0, 80) + '…' });
        el.replyTarget = PHOTO;
        document.body.appendChild(el);
        await el.updateComplete;
        const what = el.shadowRoot!.querySelector('.quote .what')!;
        expect(what.textContent?.trim()).toBe('Photo');
        expect(what.querySelector('svg[data-icon="image"]')).not.toBeNull();
        el.remove();
    });
});

describe('a forward', () => {
    it('in the chat list: an arrow ahead of the words, not "Forwarded:"', () => {
        const p = previewParts(msg({ is_outgoing: true, forward_author: 'Mira', content: { type: 'text', body: 'Hi' } }), false);
        expect(p).toEqual({ lead: 'Me:', forwarded: true, kind: '', words: 'Hi' });
        const photo = previewParts({ ...PHOTO, forward_from: 'mira@example.org' }, false);
        expect(photo).toMatchObject({ forwarded: true, kind: 'image', words: 'Picture' });
        expect(previewParts(msg({ retracted: true, forward_author: 'Mira', content: undefined }), false).forwarded).toBe(false);
    });

    it('in the bubble: "Forwarded from" on its own, the date on hover', async () => {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = msg({ forward_author: 'Mira', forward_from: 'mira@example.org', forward_date: 1_700_000_000 });
        document.body.appendChild(el);
        await el.updateComplete;
        const head = el.shadowRoot!.querySelector('.forwarded')!;
        expect(head.textContent?.trim()).toBe('Forwarded from Mira');
        expect(head.getAttribute('title')).toMatch(/^Forwarded from Mira, /);
        el.remove();
    });
});
