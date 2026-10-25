import { describe, expect, it } from 'vitest';
import { messageBody, type Attachment, type Message } from '../src/protocol/model.js';
import { carriesEncryptedFile } from '../src/state/forward.js';

/*
 * The user, 2026-10-25: an OMEMO picture forwarded into an open room went
 * out with its aesgcm:// url -- the key in the fragment -- as the
 * forwarded text, and our own view showed the url over the picture. The
 * picker asks before such a file goes into a chat that is not encrypted
 * (chat-picker.test.ts), and a row whose caption is only such a url shows
 * the file alone.
 */

const KEYED = `aesgcm://up.example/upload/abc/image-42.png#${'0a'.repeat(12)}${'1b'.repeat(32)}`;

function att(url: string): Attachment {
    return { url, path: '', type: 'image', name: 'image-42.png', size: 4, mime: 'image/png' } as Attachment;
}

function media(caption: string, url: string): Message {
    return {
        timestamp: 1,
        is_outgoing: true,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'media', caption, attachments: [att(url)] },
    } as Message;
}

describe('a forwarded file that came encrypted', () => {
    it('is told by its aesgcm:// share', () => {
        expect(carriesEncryptedFile(media('', KEYED))).toBe(true);
        expect(carriesEncryptedFile(media('', 'https://up.example/upload/abc/image-42.png'))).toBe(false);
        expect(carriesEncryptedFile({ ...media('', KEYED), retracted: true })).toBe(false);
    });

    it('never shows an aesgcm:// caption as words beside the file', () => {
        expect(messageBody(media(KEYED, 'https://up.example/upload/fresh/image-42.png'))).toBe('');
        expect(messageBody(media(` ${KEYED}\n`, 'https://up.example/upload/fresh/image-42.png'))).toBe('');
        // Words stay words, a link in them included.
        expect(messageBody(media(`look ${KEYED}`, 'https://up.example/upload/fresh/image-42.png'))).toBe(`look ${KEYED}`);
        expect(messageBody(media('a caption', 'https://up.example/upload/fresh/image-42.png'))).toBe('a caption');
    });
});
