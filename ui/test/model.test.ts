import { describe, expect, it } from 'vitest';
import { messagePreview, storageGating, type Message } from '../src/protocol/model.js';

/** A stored text message with every typed key, to override from. */
function msg(over: Partial<Message> = {}): Message {
    return {
        timestamp: 1,
        from_jid: 'alice@example.com',
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: 'hi' },
        ...over,
    };
}

/*
 * The one-line reading of a chat's newest message. The cases are tacky's
 * own (tests/gui/test_messagedict.tcl upstream), so the three clients and
 * the Tk list agree on what a row says.
 */
describe('messagePreview', () => {
    it("a peer's message in a 1:1 is just its text", () => {
        expect(messagePreview(msg(), false)).toBe('hi');
    });

    it('your own message is prefixed You:', () => {
        expect(messagePreview(msg({ is_outgoing: true }), false)).toBe('You: hi');
    });

    it("a room-mate's message is prefixed with their nick, yours still says You", () => {
        expect(messagePreview(msg({ from_jid: 'room@conf.example.com/bob' }), true)).toBe('bob: hi');
        expect(messagePreview(msg({ from_jid: 'room@conf.example.com/me', is_outgoing: true }), true)).toBe(
            'You: hi',
        );
    });

    it('a retracted message reads as deleted', () => {
        expect(messagePreview(msg({ retracted: true, is_outgoing: true, content: undefined }), false)).toBe(
            'You: Message retracted',
        );
    });

    it('a captioned attachment previews its caption; a caption-less one, what it is', () => {
        const image = { url: 'u', path: '', type: 'image', name: 'roof.jpg', size: 1, mime: '', thumb: '', thumb_width: 0, thumb_height: 0 };
        const file = { ...image, type: 'file', name: 'notes.pdf' };
        expect(messagePreview(msg({ content: { type: 'media', caption: 'the roof', attachments: [image] } }), false)).toBe('the roof');
        expect(messagePreview(msg({ content: { type: 'media', caption: '', attachments: [image] } }), false)).toBe('Photo');
        expect(messagePreview(msg({ content: { type: 'media', caption: '', attachments: [file] } }), false)).toBe('notes.pdf');
        expect(messagePreview(msg({ content: { type: 'media', caption: '', attachments: [image, file] } }), false)).toBe(
            '2 attachments',
        );
    });

    it('a logged call says how it went, and is nobody\'s to have said', () => {
        const missed = msg({ content: { type: 'call', state: 'missed', direction: 'in', duration_ms: 0, video: false } });
        expect(messagePreview(missed, false)).toBe('☎ Missed call');
        const video = msg({ content: { type: 'call', state: 'ended', direction: 'out', duration_ms: 9000, video: true } });
        expect(messagePreview(video, true)).toBe('📹 Outgoing call');
    });

    it('newlines and runs of whitespace collapse to one line', () => {
        expect(messagePreview(msg({ content: { type: 'text', body: 'first\n\n  second\tline ' } }), false)).toBe(
            'first second line',
        );
    });

    it('a long body is cut with an ellipsis at the limit', () => {
        const p = messagePreview(msg({ content: { type: 'text', body: 'x'.repeat(100) } }), false, 20);
        expect(p).toHaveLength(20);
        expect(p.endsWith('…')).toBe(true);
    });
});

/*
 * The states that keep the chat UI behind the storage gate. `call` (the
 * split-vault design, 2026-10-20) is one: accounts.db is open so a call can
 * ring, the messages are not.
 */
describe('storageGating', () => {
    it('gates locked, call and the pending migrations, and nothing else', () => {
        expect(['locked', 'call', 'pending-encrypt', 'pending-decrypt'].map(storageGating)).toEqual([true, true, true, true]);
        expect(['plaintext', 'unlocked', ''].map(storageGating)).toEqual([false, false, false]);
    });
});
