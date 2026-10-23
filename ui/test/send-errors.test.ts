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
        expect(sendErrorText('PUT status=ok code=500')).toBe('PUT status=ok code=500');
        expect(failReasonText('upload')).toBe('Upload failed');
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
