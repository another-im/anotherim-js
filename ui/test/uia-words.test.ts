import { describe, expect, it } from 'vitest';
import { BackendError } from '../src/protocol/backend.js';
import { errorText } from '../src/state/observable.js';
import { reason } from '../src/state/reason.js';

/*
 * Lane "words" of the 0.10.0 UI audit (issue #250 and its neighbours): what
 * the reader sees in place of addresses and the backend's console prefixes.
 */

describe('K140/K159: the words of a refusal, without any prefix for the console', () => {
    it("drops the backend's own method name after module.method", () => {
        const err = new BackendError('calls', 'start', 'start: calls are unavailable');
        expect(reason(err)).toBe('calls are unavailable');
        expect(errorText(err)).toBe('calls are unavailable');
    });

    it('drops an XMPP condition in front of the words', () => {
        expect(reason(new BackendError('muc', 'leave', "not-allowed: the room's only owner cannot leave"))).toBe("the room's only owner cannot leave");
        expect(reason(new BackendError('muc', 'join', 'forbidden: banned'))).toBe('banned');
        expect(reason(new Error('item-not-found: no such node'))).toBe('no such node');
    });

    it('keeps a condition that is all there is, and words with spaces or capitals', () => {
        expect(reason(new BackendError('muc', 'join', 'remote-server-not-found'))).toBe('remote-server-not-found');
        expect(reason(new BackendError('muc', 'join', 'not-allowed: '))).toBe('not-allowed: ');
        expect(reason(new Error('Removed by vm: spam'))).toBe('Removed by vm: spam');
        expect(reason(new Error('the server said: no'))).toBe('the server said: no');
        expect(reason('plain words')).toBe('plain words');
    });

    it('is one function under both names', () => {
        expect(errorText).toBe(reason);
    });
});
