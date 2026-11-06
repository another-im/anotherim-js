// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import { previewParts } from '../src/views/chat-list.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';

/*
 * The user, 2026-11-06: a nick changed on the desktop in a room, the phone
 * (same account) showed the desktop's messages on the left under the new
 * nick, as another member's, unread. Whose a room message is, is
 * libtacky's word (`is_outgoing`, by the room's occupant id or the real JID
 * it shows): a message of ours under a nick that is not this device's is
 * drawn and listed as ours, never by the nick it came under.
 */
const ROOM = 'team@conference.another.im';

function msg(over: Partial<Message> = {}): Message {
    return {
        timestamp: 1000,
        jid: `${ROOM}?join`,
        from_jid: `${ROOM}/специальная мирная операция`,
        nick: 'специальная мирная операция',
        is_outgoing: true,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: 'серёжа, а тебе слабо?' },
        ...over,
    };
}

describe('our message in a room under our other device nick', () => {
    it('the chat list says "Me:", not the nick it came under', () => {
        expect(previewParts(msg(), true).lead).toBe('Me:');
        expect(previewParts(msg({ is_outgoing: false }), true).lead).toBe('специальная мирная операция:');
    });

    it('the row is drawn as ours', async () => {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = msg();
        document.body.appendChild(el);
        await el.updateComplete;
        const row = el.shadowRoot!.querySelector('[data-testid="message"]')!;
        expect(row.getAttribute('data-direction')).toBe('out');
        expect(row.classList.contains('row--own')).toBe(true);
        el.remove();
    });
});
