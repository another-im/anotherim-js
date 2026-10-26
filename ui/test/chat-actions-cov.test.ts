// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import { attachment } from '../src/protocol/mock/fixtures.js';
import { menuItems } from '../src/views/menus.js';
import { openAttachment, retry } from '../src/views/chat-actions.js';
import '../src/views/chat-actions.js';
import { chatRow, seededStore } from './seeded-store.js';
import { flush } from './fake-transport.js';

/*
 * The message menu's retries and the edges of its file verbs
 * (views/chat-actions.ts): a failed send retried or sent in the clear, an
 * upload whose file is gone, a picked-text read that throws, an Open whose
 * bytes never come, an auto-download change the backend refuses.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const chat = chatRow({ jid: PAVEL });

function failed(over: Partial<Message> = {}): Message {
    return {
        timestamp: 42,
        is_outgoing: true,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        server_status: 'failed',
        content: { type: 'text', body: 'hi' },
        ...over,
    };
}

const items = (store: Awaited<ReturnType<typeof seededStore>>['store'], m: Message) => menuItems('message', { acc: ACC, chat, message: m }, store);
const item = (store: Awaited<ReturnType<typeof seededStore>>['store'], m: Message, label: string) => items(store, m).find((i) => i.label === label);

afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

describe('the message menu, for a send that failed', () => {
    it('resends a failed text with Retry, and an encryption refusal also offers it in the clear', async () => {
        const { transport, store } = await seededStore({ [ACC]: [chat] });
        const plain = failed();
        expect(item(store, plain, 'Send without encryption')).toBeUndefined();
        item(store, plain, 'Retry')!.run();
        expect(transport.calls('message', 'resend').map(([a]) => a)).toEqual([{ acc: ACC, chat: PAVEL, timestamp: 42, plaintext: 0 }]);

        const refused = failed({ timestamp: 43, encryption: 'omemo', fail_reason: 'encrypt' });
        item(store, refused, 'Send without encryption')!.run();
        expect(transport.calls('message', 'resend').at(-1)![0]).toEqual({ acc: ACC, chat: PAVEL, timestamp: 43, plaintext: 1 });
    });

    it('re-uploads a file that never landed, and says so instead when the file is no longer on the device', async () => {
        const { transport, store } = await seededStore({ [ACC]: [chat] });
        const upload = failed({
            content: { type: 'media', caption: '', attachments: [attachment({ type: 'file', name: 'a.pdf', mime: 'application/pdf', path: '/home/ann/a.pdf', url: '' })] },
        });
        item(store, upload, 'Retry')!.run();
        expect(transport.calls('message', 'retry_upload').map(([a]) => a)).toEqual([{ acc: ACC, chat: PAVEL, timestamp: 42 }]);

        // The file found gone: the menu has no Retry, and the row's own Retry (chat-view) is told why.
        const real = store.state;
        vi.spyOn(store, 'state', 'get').mockReturnValue({ ...real, goneFiles: { '/home/ann/a.pdf': true } });
        expect(item(store, upload, 'Retry')).toBeUndefined();
        const toast = vi.spyOn(store.ui, 'toast');
        transport.sent = [];
        retry(store, ACC, PAVEL, upload);
        expect(toast).toHaveBeenCalledWith('Not sent: the file is no longer on this device', 5000);
        expect(transport.sent).toEqual([]);
    });
});

describe('the message menu, around it', () => {
    it('is still offered when reading the picked text throws, with plain Copy and no Copy selection', async () => {
        const { store } = await seededStore({ [ACC]: [chat] });
        vi.spyOn(window, 'getSelection').mockImplementation(() => {
            throw new Error('no selection here');
        });
        const labels = items(store, failed({ server_status: 'delivered' })).map((i) => i.label);
        expect(labels).toContain('Copy');
        expect(labels).not.toContain('Copy selection');
        expect(labels).not.toContain('Copy message');
    });

    it('closes the tab it opened for Open when the bytes never come', async () => {
        const { store } = await seededStore({ [ACC]: [chat] });
        const tab = { opener: {} as unknown, close: vi.fn(), location: { href: '' } };
        vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
        vi.spyOn(store, 'openAttachment').mockRejectedValue(new Error('not in the cache'));
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        openAttachment(store, 'https://files.example.org/a.png', 'image/png', 'a.png');
        expect(tab.opener).toBeNull();
        await flush();
        expect(tab.close).toHaveBeenCalled();
        expect(tab.location.href).toBe('');
        expect(err).toHaveBeenCalledWith('anotherim: could not open the attachment', expect.any(Error));
    });

    it('says when the auto-download list could not be changed', async () => {
        const { transport, store } = await seededStore({ [ACC]: [chat] });
        const m = failed({
            server_status: 'delivered',
            is_outgoing: false,
            content: { type: 'media', caption: '', attachments: [attachment({ type: 'image', name: 'a.png', mime: 'image/png', url: 'https://files.example.org/a.png' })] },
        });
        const toast = vi.spyOn(store.ui, 'toast');
        item(store, m, 'Allow media from files.example.org')!.run();
        transport.fail('autofetch', 'add', 'storage is locked');
        await flush();
        expect(toast).toHaveBeenCalledWith(expect.stringMatching(/^Could not change the auto-download list: .*storage is locked/), 5000);
    });
});
