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
        expect(sendErrorText('file exceeds server limit (11534336 > 10485760)')).toBe('The file is larger than your server accepts (10 MB)');
        expect(sendErrorText('PUT status=ok code=413')).toBe('The file is larger than your server accepts');
        expect(sendErrorText('no upload service advertised by server')).toBe('Your server takes no file uploads');
        expect(sendErrorText('a channel takes no message without encryption')).toBe('A channel takes encrypted messages only');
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

    it('shows them on the row, over the bare code', async () => {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = failed({ fail_reason: 'upload', error: 'file exceeds server limit (11534336 > 10485760)' });
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.failed-line .why')?.textContent).toBe('The file is larger than your server accepts (10 MB)');
        el.message = failed({ fail_reason: 'policy-violation', error: 'Messages from strangers are rejected' });
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.failed-line .why')?.textContent).toBe('Messages from strangers are rejected');
        el.message = failed({ fail_reason: 'upload' });
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.failed-line .why')?.textContent).toBe('Upload failed');
        el.remove();
    });
});
