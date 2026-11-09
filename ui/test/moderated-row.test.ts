// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { TackyApi } from '../src/protocol/api.js';
import type { JsonValue } from '../src/protocol/frames.js';
import type { Message } from '../src/protocol/model.js';
import { messagePreview, retractedWords } from '../src/protocol/model.js';
import { ChatHistory } from '../src/state/history.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * A room moderator's removal (XEP-0425, interop B2 item 9): the row says
 * who removed it and why, as Gajim does, from the live <Retracted> and from
 * the fields libtacky 1.2.6 stores on the row; a sender's own retraction
 * still reads "Message retracted".
 */

const ACC = 'ann@another.im';
const ROOM = 'pond@conference.another.im';

function row(ts: number, over: Partial<Message> = {}): Message {
    return {
        timestamp: ts,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        from_jid: `${ROOM}/kiwi`,
        nick: 'kiwi',
        server_id: `s-${ts}`,
        content: { type: 'text', body: `row ${ts}` },
        ...over,
    };
}

describe('a moderated room message', () => {
    it('keeps the moderator and the reason from the live <Retracted>, and reads "Removed by {nick}: {reason}"', async () => {
        const { transport, backend } = await fakeBackend();
        const history = new ChatHistory(backend, new TackyApi(backend));
        const done = history.open(ACC, ROOM, true);
        transport.answer('message', 'history', [row(100), row(200), row(300)] as unknown as JsonValue);
        await done;
        transport.event('message', 'Retracted', { acc: ACC, jid: ROOM, timestamp: 100, moderated_by: `${ROOM}/vm-gajim`, reason: 'kiwi spam' });
        transport.event('message', 'Retracted', { acc: ACC, jid: ROOM, timestamp: 200, moderated_by: `${ROOM}/vm-gajim`, reason: '' });
        transport.event('message', 'Retracted', { acc: ACC, jid: ROOM, timestamp: 300, moderated_by: '', reason: '' });
        await flush();
        const [withReason, noReason, own] = history.state.messages;
        expect(withReason).toMatchObject({ retracted: true, moderated_by: `${ROOM}/vm-gajim`, retract_reason: 'kiwi spam' });
        expect(noReason).toMatchObject({ retracted: true, moderated_by: `${ROOM}/vm-gajim` });
        expect(noReason!.retract_reason).toBeUndefined();
        expect(own!.moderated_by).toBeUndefined();
        expect(retractedWords(withReason!)).toBe('Removed by vm-gajim: kiwi spam');
        expect(retractedWords(noReason!)).toBe('Removed by vm-gajim');
        expect(retractedWords(own!)).toBe('Message retracted');
        expect(messagePreview(withReason!, true)).toBe('kiwi: Removed by vm-gajim: kiwi spam');
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = withReason!;
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.body.retracted')!.textContent).toBe('Removed by vm-gajim: kiwi spam');
        el.remove();
    });

    it('reads the same from the stored row (libtacky 1.2.6: Message.moderated_by / retract_reason, after a reload or from the archive)', () => {
        const stored = row(1, { retracted: true, content: undefined, moderated_by: `${ROOM}/mod`, retract_reason: 'off topic' });
        expect(retractedWords(stored)).toBe('Removed by mod: off topic');
        // A room that names no nick (its bare address) is named as it is.
        expect(retractedWords({ moderated_by: ROOM })).toBe(`Removed by ${ROOM}`);
        // A disappearing message stays "disappeared".
        expect(retractedWords({ ttl: 30, moderated_by: `${ROOM}/mod` })).toBe('Message disappeared');
    });
});
