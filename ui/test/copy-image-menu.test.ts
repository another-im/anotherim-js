// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { ChatEntry, Message } from '../src/protocol/model.js';
import { CHATS, HISTORY, attachment } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { menuItems } from '../src/views/menus.js';
import '../src/views/chat-actions.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * #47, bmt: "copying it copies only the file name". The message menu's Copy
 * gives a message's words, which for a picture are its name; "Copy image"
 * puts the picture itself on the clipboard, read as the viewer reads it.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';

async function seeded(chats: ChatEntry[] = CHATS) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const begun = store.begin();
    transport.answer('storage', 'status', 'plaintext');
    await flush();
    transport.answerSettings();
    await flush();
    transport.answer('audio', 'engine', 'native');
    await flush();
    transport.answer('account', 'list', [ACC]);
    await flush();
    transport.answer('chatlist', 'get', chats as never);
    transport.answer('roster', 'get', [] as never);
    await flush();
    transport.answer('calls', 'list', []);
    await begun;
    return { store };
}

function media(type: string, url: string, over: Partial<Message> = {}): Message {
    return {
        ...HISTORY[PAVEL]![0]!,
        timestamp: 42,
        is_outgoing: true,
        retracted: false,
        content: { type: 'media', caption: '', attachments: [attachment({ url, type, name: 'pic.png', mime: 'image/png', path: '/outbox/pic.png' })] },
        ...over,
    } as Message;
}

const items = (store: Store, m: Message) =>
    menuItems('message', { acc: ACC, chat: CHATS.find((c) => c.jid === PAVEL)!, message: m }, store);

describe('Copy image on the message menu', () => {
    it('is offered for a picture in place of Copy, in its own icon, and copies the full picture', async () => {
        const { store } = await seeded();
        const open = vi.spyOn(store, 'openAttachment').mockResolvedValue('blob:full');
        const copy = vi.spyOn(store, 'copyImage').mockResolvedValue();
        const close = vi.spyOn(store, 'closeAttachment').mockImplementation(() => undefined);
        const list = items(store, media('image', 'p2p:beef/pic.png'));
        const labels = list.map((i) => i.label);
        expect(labels).toContain('Copy image');
        // #148: no Copy of the file name beside it; a caption would have Copy text.
        expect(labels).not.toContain('Copy');
        expect(labels).not.toContain('Copy text');
        expect(labels.indexOf('Copy image')).toBe(labels.indexOf('Add caption') + 1);
        expect(list.find((i) => i.label === 'Copy image')!.icon).toBe('image');
        const captioned = items(store, media('image', 'p2p:beef/pic.png', { content: { type: 'media', caption: 'look', attachments: [attachment({ url: 'p2p:beef/pic.png', type: 'image', name: 'pic.png', mime: 'image/png' })] } } as Partial<Message>)).map((i) => i.label);
        expect(captioned.indexOf('Copy image')).toBe(captioned.indexOf('Copy text') + 1);
        list.find((i) => i.label === 'Copy image')!.run!();
        await flush();
        await flush();
        expect(open).toHaveBeenCalledWith('p2p:beef/pic.png', 'image/png');
        expect(copy).toHaveBeenCalledWith('blob:full', 'image/png');
        expect(close).toHaveBeenCalledWith('blob:full');
    });

    it('says so when the picture cannot be read', async () => {
        const { store } = await seeded();
        vi.spyOn(store, 'openAttachment').mockRejectedValue(new Error('file is not on disk'));
        const copy = vi.spyOn(store, 'copyImage').mockResolvedValue();
        const toast = vi.spyOn(store.ui, 'toast').mockImplementation(() => undefined);
        items(store, media('image', 'https://x/pic.png'))
            .find((i) => i.label === 'Copy image')!
            .run!();
        await flush();
        await flush();
        expect(copy).not.toHaveBeenCalled();
        expect(toast).toHaveBeenCalledWith('Could not copy', 5000);
    });

    it('is not offered for a file, a picture with no url yet, or a retracted one', async () => {
        const { store } = await seeded();
        const has = (m: Message) => items(store, m).some((i) => i.label === 'Copy image');
        expect(has(media('file', 'https://x/a.pdf'))).toBe(false);
        expect(has(media('image', ''))).toBe(false);
        expect(has(media('image', 'https://x/pic.png', { retracted: true }))).toBe(false);
    });
});
