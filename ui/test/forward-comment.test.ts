// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Attachment, Message } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { CHATS } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { drafts } from '../src/state/drafts.js';
import { forwardPreview, forwardWithComment } from '../src/state/forward.js';
import type { AimChatPicker } from '../src/views/chat-picker.js';
import '../src/views/chat-picker.js';
import '../src/views/composer.js';
import type { AimComposer } from '../src/views/composer.js';
import { flush } from './fake-transport.js';

/*
 * Forward with a comment (the user, 2026-10-26: "telegram do this, after
 * you selected contact to whom you wish to forward message - you can add
 * some caption/comment to it. we need something similar"): one chat picked
 * holds the forward over its composer and Send sends the words, then the
 * forward; several chats picked take one comment from the picker.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const MIRA = 'mira@example.org';
const NADIA = 'nadia@example.org';

async function seeded() {
    const backend = new Backend(new MockTransport({ autoScript: false, accounts: [ACC] }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    vi.spyOn(store.api, 'chatList').mockResolvedValue(CHATS);
    await store.refreshChats(ACC);
    vi.spyOn(store.api, 'rosterGet').mockResolvedValue([]);
    return store;
}

function row(over: Partial<Message>): Message {
    return {
        timestamp: 1,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: '' },
        ...over,
    } as Message;
}

function photo(caption: string, a: Partial<Attachment> = {}): Message {
    const att = { url: 'https://up.example/pond.jpg', path: '', type: 'image', name: 'pond.jpg', size: 4, mime: 'image/jpeg', thumb: '', thumb_width: 0, thumb_height: 0, ...a };
    return row({ timestamp: 2, from_jid: PAVEL, content: { type: 'media', caption, attachments: [att] } as Message['content'] });
}

/** Every call to the wire's send and forward, in the order they were made. */
function wire(store: Store) {
    const calls: string[] = [];
    vi.spyOn(store.api, 'messageSend').mockImplementation(async (acc, jid, body) => {
        calls.push(`send ${acc} ${jid} ${body}`);
        return 0;
    });
    vi.spyOn(store.api, 'messageForward').mockImplementation((acc, jid, ts, to) => {
        calls.push(`forward ${acc} ${jid} ${ts} ${to}`);
    });
    return calls;
}

afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

describe('what the forward bar shows', () => {
    it('one message: its author and its words, as a reply quotes them', async () => {
        const store = await seeded();
        const p = forwardPreview(store, ACC, PAVEL, [row({ from_jid: PAVEL, content: { type: 'text', body: 'Hello\nthere' } as Message['content'] })]);
        expect(p.author).toBe('Pavel');
        expect(p.body).toBe('Hello');
        expect(p.kind).toBe('');
        expect(p.thumb).toBe('');
    });

    it('our own message is from You, and a forward keeps its original author', async () => {
        const store = await seeded();
        expect(forwardPreview(store, ACC, PAVEL, [row({ is_outgoing: true, content: { type: 'text', body: 'mine' } as Message['content'] })]).author).toBe('You');
        expect(forwardPreview(store, ACC, PAVEL, [row({ forward_author: 'Olga', content: { type: 'text', body: 'hers' } as Message['content'] })]).author).toBe('Olga');
    });

    it('a photo: its glyph and caption, else "Photo", and the thumbnail it carried', async () => {
        const store = await seeded();
        const thumb = 'data:image/png;base64,AAAA';
        const p = forwardPreview(store, ACC, PAVEL, [photo('', { thumb })]);
        expect(p).toMatchObject({ kind: 'image', body: 'Photo', thumb });
        expect(forwardPreview(store, ACC, PAVEL, [photo('the pond')]).body).toBe('the pond');
        // Only a data: picture, as every other thumbnail (inlineThumb; the final audit of 2026-10-27, L15).
        expect(forwardPreview(store, ACC, PAVEL, [photo('', { thumb: 'https://tracker.example/p.png' })]).thumb).toBe('');
        expect(forwardPreview(store, ACC, PAVEL, [photo('', { thumb: 'javascript:alert(1)' })]).thumb).toBe('');
    });

    it('a photo with no thumbnail takes the copy this page drew, for the bar to copy', async () => {
        const store = await seeded();
        vi.spyOn(store, 'state', 'get').mockReturnValue({ ...store.state, transfers: { 'https://up.example/pond.jpg': { state: 'done', loaded: 4, total: 4, src: 'blob:drawn', width: 1, height: 1, error: '' } } });
        expect(forwardPreview(store, ACC, PAVEL, [photo('')]).src).toBe('blob:drawn');
    });

    it('several messages: "N messages" under their authors, each named once', async () => {
        const store = await seeded();
        const p = forwardPreview(store, ACC, PAVEL, [
            row({ from_jid: PAVEL, content: { type: 'text', body: 'a' } as Message['content'] }),
            row({ is_outgoing: true, content: { type: 'text', body: 'b' } as Message['content'] }),
            row({ from_jid: PAVEL, content: { type: 'text', body: 'c' } as Message['content'] }),
        ]);
        expect(p.author).toBe('Pavel, You');
        expect(p.body).toBe('3 messages');
    });
});

describe('the forward waiting over a composer', () => {
    it('Send sends the words first, then each message forwarded, and the bar goes', async () => {
        const store = await seeded();
        await store.openChat(MIRA);
        const calls = wire(store);
        const d = drafts(store);
        d.forward(ACC, MIRA, PAVEL, ['r10', 'r20'], { author: 'Pavel', body: '2 messages', kind: '', thumb: '' });
        expect(d.canSend(ACC, MIRA)).toBe(true);
        d.setText(ACC, MIRA, 'look at these');
        d.send(ACC, MIRA);
        expect(calls).toEqual([`send ${ACC} ${MIRA} look at these`, `forward ${ACC} ${PAVEL} r10 ${MIRA}`, `forward ${ACC} ${PAVEL} r20 ${MIRA}`]);
        expect(d.get(ACC, MIRA).forward).toBeNull();
        expect(d.get(ACC, MIRA).text).toBe('');
    });

    it('with no words Send sends the forward alone', async () => {
        const store = await seeded();
        await store.openChat(MIRA);
        const calls = wire(store);
        drafts(store).forward(ACC, MIRA, PAVEL, ['r10'], { author: 'Pavel', body: 'hi', kind: '', thumb: '' });
        drafts(store).send(ACC, MIRA);
        expect(calls).toEqual([`forward ${ACC} ${PAVEL} r10 ${MIRA}`]);
    });

    it('is one chat\'s: another chat has none, and it stays while away', async () => {
        const store = await seeded();
        const d = drafts(store);
        d.forward(ACC, MIRA, PAVEL, ['r10'], { author: 'Pavel', body: 'hi', kind: '', thumb: '' });
        expect(d.get(ACC, NADIA).forward ?? null).toBeNull();
        await store.openChat(NADIA);
        await store.openChat(MIRA);
        expect(d.get(ACC, MIRA).forward?.keys).toEqual(['r10']);
    });

    it('a reply takes its place and it takes a reply\'s; the cross drops it', async () => {
        const store = await seeded();
        const d = drafts(store);
        d.replyTo(ACC, MIRA, row({ timestamp: 5, from_jid: MIRA, content: { type: 'text', body: 'q' } as Message['content'] }));
        d.forward(ACC, MIRA, PAVEL, ['r10'], { author: 'Pavel', body: 'hi', kind: '', thumb: '' });
        expect(d.get(ACC, MIRA).reply).toBeNull();
        d.replyTo(ACC, MIRA, row({ timestamp: 5, from_jid: MIRA, content: { type: 'text', body: 'q' } as Message['content'] }));
        expect(d.get(ACC, MIRA).forward).toBeNull();
        d.forward(ACC, MIRA, PAVEL, ['r10'], { author: 'Pavel', body: 'hi', kind: '', thumb: '' });
        d.cancelForward(ACC, MIRA);
        expect(d.get(ACC, MIRA).forward).toBeNull();
    });

    it('an edit sent meanwhile leaves it waiting; a scheduled send leaves it too', async () => {
        const store = await seeded();
        await store.openChat(MIRA);
        const calls = wire(store);
        const edit = vi.spyOn(store.api, 'messageEdit').mockImplementation(() => Promise.resolve());
        const d = drafts(store);
        d.forward(ACC, MIRA, PAVEL, ['r10'], { author: 'Pavel', body: 'hi', kind: '', thumb: '' });
        d.edit(ACC, MIRA, row({ timestamp: 7, is_outgoing: true, content: { type: 'text', body: 'old' } as Message['content'] }));
        d.setText(ACC, MIRA, 'new');
        d.send(ACC, MIRA);
        expect(edit).toHaveBeenCalledWith(ACC, MIRA, '@7', 'new');
        expect(d.get(ACC, MIRA).forward?.keys).toEqual(['r10']);
        d.setText(ACC, MIRA, 'later');
        d.send(ACC, MIRA, [], { at: 2_000_000_000 });
        expect(calls.filter((c) => c.startsWith('forward'))).toEqual([]);
        expect(d.get(ACC, MIRA).forward?.keys).toEqual(['r10']);
    });

    it('copies a picture the page drew into one of its own, and lets it go with the forward', async () => {
        const store = await seeded();
        const blob = new Blob(['x'], { type: 'image/png' });
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(blob));
        const made = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:ours');
        const revoked = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
        const d = drafts(store);
        d.forward(ACC, MIRA, PAVEL, ['r10'], { author: 'Pavel', body: 'Photo', kind: 'image', thumb: '', src: 'blob:theirs' });
        await flush();
        await flush();
        expect(made).toHaveBeenCalled();
        expect(d.get(ACC, MIRA).forward?.thumb).toBe('blob:ours');
        d.cancelForward(ACC, MIRA);
        expect(revoked).toHaveBeenCalledWith('blob:ours');
    });

    it('forwardWithComment: the comment, then the forwards; no words, no comment', async () => {
        const store = await seeded();
        const calls = wire(store);
        forwardWithComment(store, ACC, PAVEL, ['r1', 'r2'], MIRA, '  hi  ');
        forwardWithComment(store, ACC, PAVEL, ['r3'], NADIA, '   ');
        expect(calls).toEqual([`send ${ACC} ${MIRA} hi`, `forward ${ACC} ${PAVEL} r1 ${MIRA}`, `forward ${ACC} ${PAVEL} r2 ${MIRA}`, `forward ${ACC} ${PAVEL} r3 ${NADIA}`]);
    });

});

describe('the picker with several chats ticked', () => {
    async function picker(store: Store) {
        const el = document.createElement('aim-chat-picker') as AimChatPicker;
        el.mode = 'forward';
        el.store = store;
        el.acc = ACC;
        el.chat = PAVEL;
        el.messageKey = '@1234';
        document.body.appendChild(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        const tick = async (jid: string) => {
            root.querySelector<HTMLButtonElement>(`.picker-row[data-jid="${jid}"]`)!.click();
            await el.updateComplete;
        };
        return { el, root, tick };
    }

    it('offers a comment field only for two chats or more, and sends it to each before its forward', async () => {
        const store = await seeded();
        const calls = wire(store);
        const { el, root, tick } = await picker(store);
        await tick(MIRA);
        expect(root.querySelector('#forward-comment')).toBeNull();
        await tick(NADIA);
        const field = root.querySelector<HTMLInputElement>('#forward-comment')!;
        expect(field.placeholder).toBe('Add a comment');
        field.value = 'for you both';
        field.dispatchEvent(new Event('input'));
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('.picker-action')!.click();
        expect(calls).toEqual([
            `send ${ACC} ${MIRA} for you both`,
            `forward ${ACC} ${PAVEL} @1234 ${MIRA}`,
            `send ${ACC} ${NADIA} for you both`,
            `forward ${ACC} ${PAVEL} @1234 ${NADIA}`,
        ]);
    });

    it('sends on Enter in the comment field', async () => {
        const store = await seeded();
        const calls = wire(store);
        const { el, root, tick } = await picker(store);
        await tick(MIRA);
        await tick(NADIA);
        const field = root.querySelector<HTMLInputElement>('#forward-comment')!;
        field.value = 'hi';
        field.dispatchEvent(new Event('input'));
        await el.updateComplete;
        field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true, cancelable: true }));
        expect(calls).toHaveLength(4);
        expect(calls[0]).toBe(`send ${ACC} ${MIRA} hi`);
    });

    it('hands the opener\'s preview to the one chat picked', async () => {
        const store = await seeded();
        const { el, tick, root } = await picker(store);
        el.preview = { author: 'Pavel', body: 'Photo', kind: 'image', thumb: 'data:image/png;base64,AAAA' };
        await tick(MIRA);
        root.querySelector<HTMLButtonElement>('.picker-action')!.click();
        expect(drafts(store).get(ACC, MIRA).forward).toMatchObject({ chat: PAVEL, keys: ['@1234'], author: 'Pavel', body: 'Photo', kind: 'image' });
    });

});

describe('the composer\'s forward bar', () => {
    it('draws the arrow in place of the stripe, the thumbnail, and cancels on the cross', async () => {
        const el = document.createElement('aim-composer') as AimComposer;
        el.banner = { title: 'Pavel', body: 'Photo', kind: 'image', cancel: 'Cancel forward', forward: true, thumb: 'data:image/png;base64,AAAA' };
        el.emptySends = true;
        document.body.appendChild(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        const bar = root.querySelector('.banner.forward')!;
        expect(bar.querySelector('.arrow')).not.toBeNull();
        expect(bar.querySelector('.bar')).toBeNull();
        expect(bar.querySelector<HTMLImageElement>('img.thumb')!.getAttribute('src')).toBe('data:image/png;base64,AAAA');
        expect(bar.querySelector('strong')!.textContent).toBe('Pavel');
        let cancelled = 0;
        el.addEventListener('cancel-banner', () => cancelled++);
        bar.querySelector<HTMLButtonElement>('.x')!.click();
        expect(cancelled).toBe(1);
        // Send with an empty field still sends: the forward alone.
        let composed = 0;
        el.addEventListener('compose', () => composed++);
        root.querySelector<HTMLFormElement>('form')!.requestSubmit();
        expect(composed).toBe(1);
    });
});
