import { describe, expect, it } from 'vitest';
import { callReach } from '../src/state/call-reach.js';
import type { ChatEntry } from '../src/protocol/model.js';

/*
 * Issue #252 K201: Saved messages offered Audio and Video call. libtacky
 * may say the chat with oneself is `callable` (another device of ours
 * takes calls); the own address is never rung all the same.
 */

const ACC = 'ann@another.im';

function row(over: Partial<ChatEntry> & Pick<ChatEntry, 'jid'>): ChatEntry {
    return { groupchat: false, autojoin: false, last_activity: 1, unread: 0, unread_mentions: 0, approved: true, groups: [], source: 'roster', ...over };
}

describe('the call reach of the chat with oneself', () => {
    it('is no, callable or not, by address or by the self mark', () => {
        expect(callReach(row({ jid: ACC, callable: true }), ACC)).toBe('no');
        expect(callReach(row({ jid: `${ACC}/phone`, callable: true }), ACC)).toBe('no');
        expect(callReach(row({ jid: ACC, callable: true, self: true } as Partial<ChatEntry> & { jid: string }), '')).toBe('no');
        expect(callReach(row({ jid: ACC }), ACC)).toBe('no');
    });

    it('leaves a callable contact callable', () => {
        expect(callReach(row({ jid: 'bob@another.im', callable: true }), ACC)).toBe('yes');
    });
});
