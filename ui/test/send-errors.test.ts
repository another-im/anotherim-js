// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import { failReasonText, sendErrorText } from '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';

/*
 * The user, 2026-10-23: an 11 MB file ended "Not sent" with no details --
 * "i guess we should save as many details (especially for errors!) as we
 * can". libtacky 1.1 keeps the words a send failed with as the row's
 * `error`; the row says them, in the reader's language where it can.
 */
function failed(over: Partial<Message> = {}): Message {
    return {
        timestamp: 1000,
        from_jid: 'me@example.org',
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

describe("a failed send's words", () => {
    it('names the cases it knows, and passes the rest through', () => {
        // The chat's encryption changed while the file was on its way (libtacky 1.5).
        expect(sendErrorText('the chat is encrypted now; send the files again')).toBe('Not sent: the chat is encrypted now. Send it again');
        expect(sendErrorText('the room is encrypted now; send the file again')).toBe('Not sent: the chat is encrypted now. Send it again');
        expect(sendErrorText('the chat is encrypted now, and the file is not on this device: send it again')).toBe('Not sent: the file is no longer on this device');
        expect(sendErrorText('the chat is encrypted now, and the files were uploaded without encryption: send them again')).toBe('Not sent: the file was uploaded unencrypted');
        expect(sendErrorText('the chat is not encrypted: nothing was sent')).toBe('Not sent: the chat is not encrypted');
        // Too large, as the owner asked (2026-12-05): both numbers, short.
        expect(sendErrorText('file exceeds server limit (11534336 > 10485760)')).toBe('Too large: 11 MB, the server allows 10 MB');
        expect(sendErrorText('file exceeds server limit (209715200 > 104857600)')).toBe('Too large: 200 MB, the server allows 100 MB');
        expect(sendErrorText('message upload_slot: file exceeds server limit (209715200 > 104857600)')).toBe('Too large: 200 MB, the server allows 100 MB');
        expect(sendErrorText('file exceeds gateway limit (5000000000 > 2097152000)')).toBe('Too large: 4.7 GB, the gateway allows 2.0 GB');
        expect(sendErrorText('file exceeds gateway limit')).toBe('Too large for the gateway');
        expect(sendErrorText('slot refused: file-too-large max-file-size=104857600')).toBe('Too large: the server allows 100 MB');
        expect(sendErrorText('slot refused: file-too-large')).toBe('Too large for your server');
        expect(sendErrorText('PUT status=ok code=413')).toBe('Too large for your server');
        expect(sendErrorText('timeout')).toBe('The upload stalled. Try again');
        expect(sendErrorText('no upload service advertised by server')).toBe('Your server takes no file uploads');
        expect(sendErrorText('a channel takes no message without encryption')).toBe('A channel takes encrypted messages only');
        expect(sendErrorText("no usable recipients for kati@another.im: 2 of its devices' keys await a trust decision (blind trust is off)")).toBe('Not sent: their keys wait for your decision');
        expect(sendErrorText("no usable recipients for kati@another.im: its device's key awaits a trust decision (blind trust is off)")).toBe('Not sent: their keys wait for your decision');
        expect(sendErrorText('no usable recipients for kati@another.im: none of its devices is trusted')).toBe('Not sent: you trust none of their devices');
        expect(sendErrorText('PUT status=ok code=500')).toBe('PUT status=ok code=500');
        expect(failReasonText('upload')).toBe('Upload failed');
    });

    /*
     * The user, 2026-10-29: a Retry after a cancel said "file is not
     * readable: /data/user/...another/libtacky/upload...". The words are
     * plain, and no path of this device reaches the row.
     */
    it('never shows a path of this device', () => {
        expect(sendErrorText('file not readable')).toBe('The file could not be read. Try sending it again');
        expect(
            sendErrorText('PUT: transfer request: -file is not readable: /data/user/0/im.another.messenger/cache/libtacky/another-im-js/attachments/upload/1761700000000000.enc'),
        ).toBe('The file could not be read. Try sending it again');
        expect(sendErrorText('upload service discovery failed: remote-server-timeout')).toBe('Your server did not answer the upload request. Try again');
        expect(sendErrorText('timeout')).toBe('The upload stalled. Try again');
        expect(sendErrorText('encrypt: couldn\'t open "/data/user/0/im.another.messenger/outbox/pic.jpg": no such file')).toBe(
            'encrypt: couldn\'t open "pic.jpg": no such file',
        );
        expect(sendErrorText('encrypt: C:\\Users\\ann\\AppData\\outbox\\a b.png gone')).toBe('encrypt: a b.png gone');
        expect(sendErrorText('PUT status=error code=0 (https://up.example/put/abc/pic.png: refused)')).toBe(
            'PUT status=error code=0 (https://up.example/put/abc/pic.png: refused)',
        );
    });

    it('shows the plain words on the row of a Retry that met a missing copy', async () => {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = failed({
            fail_reason: 'upload',
            error: 'PUT: transfer request: -file is not readable: /data/user/0/im.another.messenger/cache/x/upload/1.enc',
        });
        document.body.appendChild(el);
        await el.updateComplete;
        const why = el.shadowRoot!.querySelector('.failed-line .why')?.textContent ?? '';
        expect(why).toBe('The file could not be read. Try sending it again');
        expect(el.shadowRoot!.querySelector('.failed-line .retry-send')).not.toBeNull();
        el.remove();
    });

    it('says the chat is not encrypted, by the word of its own and by the upload it was before', async () => {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        document.body.appendChild(el);
        const said = async (over: Partial<Message>) => {
            el.message = failed(over);
            await el.updateComplete;
            expect(el.shadowRoot!.querySelector('.failed-line .retry-send')?.textContent?.trim()).toBe('Retry');
            return el.shadowRoot!.querySelector('.failed-line .why')?.textContent;
        };
        const words = 'Not sent: the chat is not encrypted';
        const error = 'the chat is not encrypted: nothing was sent';
        expect(await said({ fail_reason: 'upload', error })).toBe(words);
        expect(await said({ fail_reason: 'not_encrypted', error })).toBe(words);
        expect(el.shadowRoot!.querySelector<HTMLElement>('.failed[role=img]')?.title).toBe(words);
        // libtacky's other words for it, and none at all.
        expect(await said({ fail_reason: 'not_encrypted', error: 'no OMEMO devices for kati@another.im' })).toBe(words);
        expect(await said({ fail_reason: 'not_encrypted' })).toBe(words);
        el.remove();
    });

    it('shows them on the row, over the bare code', async () => {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = failed({ fail_reason: 'upload', error: 'file exceeds server limit (11534336 > 10485760)' });
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.failed-line .why')?.textContent).toBe('Too large: 11 MB, the server allows 10 MB');
        el.message = failed({ fail_reason: 'policy-violation', error: 'Messages from strangers are rejected' });
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.failed-line .why')?.textContent).toBe('Messages from strangers are rejected');
        el.message = failed({ fail_reason: 'upload' });
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.failed-line .why')?.textContent).toBe('Upload failed');
        el.remove();
    });
});
