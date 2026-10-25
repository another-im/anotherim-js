// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatEntry, Message } from '../src/protocol/model.js';
import { CHATS, attachment } from '../src/protocol/mock/fixtures.js';
import '../src/views/chat-list.js';
import type { AimChatList } from '../src/views/chat-list.js';

/*
 * The chat list row of a file is its glyph and its word, never a thumbnail
 * (the user, 2026-10-25: "because of image preview in chat list, there are
 * inconsistent height. please use just '<picture symbol> Picture' in chat
 * list as a preview"). #34's thumbnail is gone: every row keeps one height.
 */

/** A data:image thumbnail, as a share carries one: never drawn in the list. */
const THUMB = 'data:image/webp;base64,UklGRg==';
const PEER = CHATS[2]!;

function media(type: string, a: Partial<Parameters<typeof attachment>[0]> = {}, over: Partial<Message> = {}): Message {
    return {
        timestamp: 5,
        jid: PEER.jid,
        from_jid: PEER.jid,
        is_outgoing: false,
        body: '',
        content: {
            type: 'media',
            caption: '',
            attachments: [attachment({ url: 'https://x/p.jpg', type, name: 'p.jpg', mime: type === 'video' ? 'video/mp4' : 'image/jpeg', thumb: THUMB, ...a })],
        },
        ...over,
    } as Message;
}

async function preview(m: Message) {
    const el = document.createElement('aim-chat-list') as AimChatList;
    el.chats = [{ ...PEER, last_message: m } as ChatEntry];
    document.body.appendChild(el);
    await el.updateComplete;
    const p = el.shadowRoot!.querySelector('.preview')!;
    return { p, glyph: p.querySelector('.media svg')?.getAttribute('data-icon') ?? '', text: p.textContent!.replace(/\s+/g, ' ').trim() };
}

afterEach(() => {
    document.body.innerHTML = '';
});

describe('the chat list row of a file', () => {
    it('is the picture glyph and "Picture" for a picture, with no thumbnail', async () => {
        const { p, glyph, text } = await preview(media('image'));
        expect(p.querySelector('img')).toBeNull();
        expect(glyph).toBe('image');
        expect(text).toBe('Picture');
    });

    it('is our own "Me:" ahead of them for ours', async () => {
        const { p, text } = await preview(media('image', {}, { is_outgoing: true }));
        expect(p.querySelector('img')).toBeNull();
        expect(text).toBe('Me: Picture');
    });

    it('keeps the caption after the glyph when there is one', async () => {
        const m = media('image');
        m.content!.caption = 'the roof';
        const { p, text } = await preview(m);
        expect(p.querySelector('img')).toBeNull();
        expect(text).toBe('the roof');
    });

    it('is "Video" for a clip, "Video message" for a circle, "Voice message" for a note', async () => {
        const clip = await preview(media('video', { url: 'https://x/v.mp4' }));
        expect(clip.p.querySelector('img')).toBeNull();
        expect(clip.text).toBe('Video');
        document.body.innerHTML = '';
        const circle = await preview(media('video', { url: 'https://x/c.mp4', kind: 'video_note' }));
        expect(circle.text).toBe('Video message');
        document.body.innerHTML = '';
        const voice = await preview(media('audio', { url: 'https://x/n.ogg', name: 'n.ogg', mime: 'audio/ogg', kind: 'voice', thumb: '' }));
        expect(voice.text).toBe('Voice message');
    });

    it('is "Sticker" for a sticker, and a file its name', async () => {
        const sticker = await preview(media('image', {}, { sticker: true }));
        expect(sticker.p.querySelector('img')).toBeNull();
        expect(sticker.text).toBe('Sticker');
        document.body.innerHTML = '';
        const file = await preview(media('file', { url: 'https://x/a.pdf', name: 'a.pdf', mime: 'application/pdf' }));
        expect(file.p.querySelector('img')).toBeNull();
        expect(file.text).toBe('a.pdf');
    });
});
