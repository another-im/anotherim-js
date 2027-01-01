// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import { attachment } from '../src/protocol/mock/fixtures.js';
import { menuItems } from '../src/views/menus.js';
import { openAttachment, retry } from '../src/views/chat-actions.js';
import '../src/views/chat-actions.js';
import { chatRow, seededStore } from './seeded-store.js';
import { flush } from './fake-transport.js';
import { BackendError } from '../src/protocol/backend.js';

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
        id: 'r42',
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
/** Our own message that did not go out has its own menu (#148). */
const failedItem = (store: Awaited<ReturnType<typeof seededStore>>['store'], m: Message, label: string) =>
    menuItems('failed-message', { acc: ACC, chat, message: m }, store).find((i) => i.label === label);

afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

describe('the message menu, for a send that failed', () => {
    it('under OpenPGP offers Retry and no way in the clear; an upload cut off by a switch of the encryption goes again', async () => {
        const { transport, store } = await seededStore({ [ACC]: [chat] });
        const refused = failed({ encryption: 'openpgp' as Message['encryption'], fail_reason: 'encrypt' });
        expect(failedItem(store, refused, 'Send without encryption…')).toBeUndefined();
        expect(failedItem(store, refused, 'Retry')).toBeTruthy();
        const cut = failed({ id: 'r44', encryption: 'openpgp' as Message['encryption'], content: { type: 'media', caption: '', attachments: [attachment({ url: '', name: 'a.pdf', path: '/tmp/a.pdf' })] } });
        failedItem(store, cut, 'Retry')!.run();
        expect(transport.calls('message', 'retry_upload')).toHaveLength(1);
        expect(transport.calls('message', 'resend')).toHaveLength(0);
    });

    it('resends a failed text with Retry, and an encryption refusal also offers it in the clear', async () => {
        const { transport, store } = await seededStore({ [ACC]: [chat] });
        const plain = failed();
        expect(failedItem(store, plain, 'Send without encryption…')).toBeUndefined();
        failedItem(store, plain, 'Retry')!.run();
        expect(transport.calls('message', 'resend').map(([a]) => a)).toEqual([{ acc: ACC, chat: PAVEL, id: 'r42', plaintext: 0 }]);

        // In the clear only once asked (#148: "Send without encryption…").
        const refused = failed({ id: 'r43', timestamp: 43, encryption: 'omemo', fail_reason: 'encrypt' });
        failedItem(store, refused, 'Send without encryption…')!.run();
        let d = store.ui.state.dialog;
        expect(d).toMatchObject({ type: 'confirm', title: 'Send without encryption?', danger: true });
        d!.resolve(false as never);
        await flush();
        expect(transport.calls('message', 'resend')).toHaveLength(1);
        failedItem(store, refused, 'Send without encryption…')!.run();
        d = store.ui.state.dialog;
        d!.resolve(true as never);
        await flush();
        expect(transport.calls('message', 'resend').at(-1)![0]).toEqual({ acc: ACC, chat: PAVEL, id: 'r43', plaintext: 1 });
    });

    it('offers no "Send without encryption…" for files sealed in OMEMO, an album or one, while the chat encrypts', async () => {
        const { store } = await seededStore({ [ACC]: [chat] });
        const files = [
            attachment({ type: 'image', name: 'a.jpg', mime: 'image/jpeg', url: 'aesgcm://h/a.jpg#k' }),
            attachment({ type: 'image', name: 'b.jpg', mime: 'image/jpeg', url: 'aesgcm://h/b.jpg#k' }),
        ];
        const album = failed({ encryption: 'omemo', fail_reason: 'encrypt', content: { type: 'media', caption: 'trip', attachments: files } });
        expect(failedItem(store, album, 'Retry')).toBeDefined();
        expect(failedItem(store, album, 'Send without encryption…')).toBeUndefined();
        const one = failed({ encryption: 'omemo', fail_reason: 'encrypt', content: { type: 'media', caption: '', attachments: [files[0]!] } });
        expect(failedItem(store, one, 'Retry')).toBeDefined();
        expect(failedItem(store, one, 'Send without encryption…')).toBeUndefined();
    });

    it('offers no "Send without encryption…" in a MUX channel, which is always encrypted', async () => {
        const channel = chatRow({ jid: 'news@mux.another.im', groupchat: true, mux_room: 'lobby@mux.another.im' });
        const lobby = chatRow({ jid: 'lobby@mux.another.im', groupchat: true, mux_room: 'lobby@mux.another.im' });
        const { store } = await seededStore({ [ACC]: [channel, lobby] });
        const refused = failed({ encryption: 'omemo', fail_reason: 'encrypt' });
        const at = (c: typeof chat, label: string) => menuItems('failed-message', { acc: ACC, chat: c, message: refused }, store).find((i) => i.label === label);
        expect(at(channel, 'Retry')).toBeDefined();
        expect(at(channel, 'Send without encryption…')).toBeUndefined();
        // The lobby is the room's open face: it keeps the way out.
        expect(at(lobby, 'Send without encryption…')).toBeDefined();
    });

    it.each(['upload', 'not_encrypted'])('a file stopped as the chat is not encrypted (%s) goes again by Retry, encrypted or not at all', async (fail_reason) => {
        const { transport, store } = await seededStore({ [ACC]: [chat] });
        const file = (over: Partial<Message>, url: string, path = '') =>
            failed({ fail_reason, error: 'the chat is not encrypted: nothing was sent', content: { type: 'media', caption: '', attachments: [attachment({ type: 'file', name: 'a.pdf', mime: 'application/pdf', path, url })] }, ...over });
        const pressed = (m: Message) => {
            transport.sent = [];
            expect(failedItem(store, m, 'Send without encryption…')).toBeUndefined();
            failedItem(store, m, 'Retry')!.run();
            return ['retry_upload', 'resend'].map((c) => transport.calls('message', c).length);
        };
        const sealed = 'aesgcm://up.example/a.pdf#00';
        expect(pressed(file({ encryption: 'omemo' }, sealed))).toEqual([0, 1]);
        expect(transport.calls('message', 'resend')[0]![0]).not.toMatchObject({ plaintext: 1 });
        expect(pressed(file({ encryption: 'omemo' }, '', '/home/ann/a.pdf'))).toEqual([1, 0]);
        // Stamped for the clear: asked about first, its link never sent as it is.
        expect(pressed(file({}, sealed))).toEqual([0, 0]);
    });

    it('re-uploads a file that never landed, and says so instead when the file is no longer on the device', async () => {
        const { transport, store } = await seededStore({ [ACC]: [chat] });
        const upload = failed({
            content: { type: 'media', caption: '', attachments: [attachment({ type: 'file', name: 'a.pdf', mime: 'application/pdf', path: '/home/ann/a.pdf', url: '' })] },
        });
        failedItem(store, upload, 'Retry')!.run();
        expect(transport.calls('message', 'retry_upload').map(([a]) => a)).toEqual([{ acc: ACC, chat: PAVEL, id: 'r42' }]);

        // Forwarded into an encrypted Matrix chat, or a sticker there: no path of its own, and libtacky still has its bytes (1.5).
        for (const url of ['', 'https://example.org/sticker.png']) {
            transport.sent = [];
            const mx = failed({ encryption: 'matrix', fail_reason: 'upload', content: { type: 'media', caption: '', attachments: [attachment({ type: 'image', name: 'a.png', mime: 'image/png', path: '', url })] } });
            failedItem(store, mx, 'Retry')!.run();
            expect(transport.calls('message', 'retry_upload')).toHaveLength(1);
            expect(transport.calls('message', 'resend')).toEqual([]);
        }

        // The file found gone: the menu has no Retry, and the row's own Retry (chat-view) is told why.
        const real = store.state;
        vi.spyOn(store, 'state', 'get').mockReturnValue({ ...real, goneFiles: { '/home/ann/a.pdf': true } });
        expect(failedItem(store, upload, 'Retry')).toBeUndefined();
        const toast = vi.spyOn(store.ui, 'toast');
        transport.sent = [];
        retry(store, ACC, PAVEL, upload);
        expect(toast).toHaveBeenCalledWith('Not sent: the file is no longer on this device', 5000);
        expect(transport.sent).toEqual([]);
    });
});

describe('the message menu, around it', () => {
    it('is still offered when reading the picked text throws, with Copy text and no Copy selection', async () => {
        const { store } = await seededStore({ [ACC]: [chat] });
        vi.spyOn(document, 'getSelection').mockImplementation(() => {
            throw new Error('no selection here');
        });
        const labels = items(store, failed({ server_status: 'delivered' })).map((i) => i.label);
        expect(labels).toContain('Copy text');
        expect(labels).not.toContain('Copy selection');
        expect(labels).not.toContain('Copy message');
    });

    it('with words picked out, has one Copy, Copy selection, of them; with none, Copy text of the whole message (#231)', async () => {
        const { store } = await seededStore({ [ACC]: [chat] });
        const p = document.body.appendChild(document.createElement('p'));
        p.textContent = 'some picked words';
        const range = document.createRange();
        range.setStart(p.firstChild!, 5);
        range.setEnd(p.firstChild!, 11);
        document.getSelection()!.addRange(range);
        const m = failed({ server_status: 'delivered' });
        const copies = () => items(store, m).filter((i) => i.icon === 'contentCopy');
        expect(copies().map((i) => i.label)).toEqual(['Copy selection']);
        const copy = vi.spyOn(store.ui, 'copy').mockResolvedValue(undefined);
        copies()[0]!.run();
        expect(copy).toHaveBeenCalledWith('picked');
        document.getSelection()!.removeAllRanges();
        p.remove();
        expect(copies().map((i) => i.label)).toEqual(['Copy text']);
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
});

describe('a retraction that could not be encrypted (libtacky 1.5)', () => {
    it('leaves the message as it is and says why', async () => {
        const { store } = await seededStore({ [ACC]: [chat] });
        const toast = vi.spyOn(store.ui, 'toast');
        vi.spyOn(store.api, 'messageRetract').mockRejectedValue(new BackendError('message', 'retract', 'The retraction could not be encrypted: x', 'TACKY_MESSAGE RETRACT ENCRYPTION'));
        const m = failed({ server_status: 'received', encryption: 'openpgp' as Message['encryption'], own_id: 'o1' });
        items(store, m).find((i) => /^Delete/.test(i.label))!.run();
        await flush();
        store.ui.state.dialog!.resolve('confirm' as never);
        await vi.waitFor(() => expect(toast).toHaveBeenCalledWith('Message not deleted: Could not encrypt'));
        expect(m.retracted).toBe(false);
        expect(m.content?.body).toBe('hi');
    });
});
