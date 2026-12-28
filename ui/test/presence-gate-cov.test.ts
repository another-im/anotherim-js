import { describe, expect, it } from 'vitest';
import { gateText, presenceGate } from '../src/state/presence-gate.js';
import type { ChatEntry, Message } from '../src/protocol/model.js';
import { isOwnServer } from '../src/protocol/jid.js';
import { selfEntry } from '../src/state/self-chat.js';

/* The presence gate's line for each state, in ChatPage.qml's words. */

describe("the gate's line", () => {
    it('says why the composer is not there, and nothing when it is', () => {
        expect(gateText('bounced', 'Bob')).toBe('Not delivered: Bob has not accepted you as a contact yet.');
        expect(gateText('waiting', 'Bob')).toBe('You can write once Bob accepts your contact request.');
        expect(gateText('ask', 'Bob')).toBe('Bob is not a contact yet. Send a request first.');
        expect(gateText('open', 'Bob')).toBe('');
    });
});

/* The chat with our own bare JID: the server routes it to our own resources and archive, so it is never a stranger's (the user, 2026-10-31). */
describe('the chat with ourselves', () => {
    const ACC = 'ann@another.im';
    const row = (over: Partial<ChatEntry>): ChatEntry => ({
        jid: ACC,
        groupchat: false,
        autojoin: false,
        last_activity: 1,
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        pinned: 0,
        ...over,
    });
    const bounced = [{ is_outgoing: true, server_status: 'failed', fail_reason: 'policy-violation' } as Message];

    it('keeps its composer with "ask first" on: the synthetic row, the backend\'s flagged row, and an unflagged one of the account', () => {
        expect(presenceGate(selfEntry(ACC), [], true, ACC)).toBe('open');
        expect(presenceGate(row({ self: 1 }), [], true, ACC)).toBe('open');
        expect(presenceGate(row({ acc: ACC }), [], true, '')).toBe('open');
        expect(presenceGate(row({}), [], true, ACC)).toBe('open');
        expect(presenceGate(row({}), bounced, false, ACC)).toBe('open');
    });

    it('is still a stranger\'s chat on another account, and another JID is still gated', () => {
        expect(presenceGate(row({ acc: 'bob@another.im' }), [], true, ACC)).toBe('ask');
        expect(presenceGate(row({ jid: 'kadri@another.im' }), [], true, ACC)).toBe('ask');
        expect(presenceGate(row({ jid: 'kadri@another.im' }), [], true)).toBe('ask');
    });
});

describe('our own server, which writes to us itself', () => {
    it('is asked for no contact request; a look-alike, a subdomain and another account\'s server are', () => {
        const at = (jid: string) => ({ jid, subscription: 'none', groupchat: false, autojoin: false, last_activity: 1, unread: 0, unread_mentions: 0, approved: true, groups: [], pinned: 0 }) as ChatEntry;
        expect(presenceGate(at('another.im'), [], true, 'ann@another.im')).toBe('open');
        for (const jid of ['another.im.example', 'x.another.im', 'an0ther.im', 'another.im@example.org']) expect(presenceGate(at(jid), [], true, 'ann@another.im')).toBe('ask');
        expect(presenceGate(at('another.im'), [], true, 'bob@example.org')).toBe('ask');
    });

    it('is its bare domain alone', () => {
        expect(isOwnServer('ann@another.im', 'Another.im')).toBe(true);
        expect(isOwnServer('ann@another.im/web', 'another.im')).toBe(true);
        for (const jid of ['another.im/announce', 'another.im?join', 'x.another.im', 'ann@another.im', '']) expect(isOwnServer('ann@another.im', jid)).toBe(false);
        expect(isOwnServer('', '')).toBe(false);
    });
});

describe('a contact behind a gateway (issue #177)', () => {
    it('keeps its composer with "ask first" on and no subscription: the gateway delivers; a bounce still asks', () => {
        const ACC = 'ann@another.im';
        const tg = { jid: '123456@telegram.example.org', subscription: 'none', groupchat: false, autojoin: false, last_activity: 1, unread: 0, unread_mentions: 0, approved: true, groups: [], pinned: 0 } as ChatEntry;
        expect(presenceGate(tg, [], true, ACC)).toBe('ask');
        expect(presenceGate(tg, [], true, ACC, true)).toBe('open');
        const bounced = [{ is_outgoing: true, server_status: 'failed', fail_reason: 'policy-violation' } as Message];
        expect(presenceGate(tg, bounced, true, ACC, true)).toBe('bounced');
    });
});
