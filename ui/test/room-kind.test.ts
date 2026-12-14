import { describe, expect, it } from 'vitest';
import { roomKind } from '../src/state/muc-room.js';

/* What kind of room Room details says it is, from its disco#info (the owner, 2026-12-14). */

describe('a room’s kind', () => {
    it('is one word per pair, in order, the password only when there is one', () => {
        expect(roomKind({ fetched: true, public: true, members_only: false, non_anonymous: false, moderated: true, persistent: true, password_protected: false })).toEqual([
            'Public',
            'Open to all',
            'Addresses hidden',
            'Moderated',
            'Persistent',
        ]);
        expect(roomKind({ fetched: true, public: false, members_only: true, non_anonymous: true, moderated: false, persistent: false, password_protected: true })).toEqual([
            'Hidden',
            'Members only',
            'Addresses shown',
            'Unmoderated',
            'Temporary',
            'Password',
        ]);
    });

    it('says nothing until the room has answered', () => {
        expect(roomKind(null)).toEqual([]);
        expect(roomKind({})).toEqual([]);
        expect(roomKind({ fetched: false, public: true })).toEqual([]);
        // An answer without `fetched` (an older event) counts as said.
        expect(roomKind({ public: true })).toEqual(['Public', 'Open to all', 'Addresses hidden', 'Unmoderated', 'Temporary']);
    });
});
