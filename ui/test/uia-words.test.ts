import { afterEach, describe, expect, it } from 'vitest';
import { BackendError } from '../src/protocol/backend.js';
import { errorText } from '../src/state/observable.js';
import { reason } from '../src/state/reason.js';
import { pushError } from '../src/state/push-errors.js';
import { personName, type PersonRow } from '../src/state/person-name.js';

/*
 * Lane "words" of the 0.10.0 UI audit (issue #250 and its neighbours): what
 * the reader sees in place of addresses and the backend's console prefixes.
 */

describe('K140: the words of a refusal, without the method names put in front for the console', () => {
    it("drops the backend's own method name after module.method", () => {
        const err = new BackendError('calls', 'start', 'start: calls are unavailable');
        expect(reason(err)).toBe('calls are unavailable');
        expect(errorText(err)).toBe('calls are unavailable');
        expect(reason(new BackendError('message', 'react', 'react: "+1" is not one emoji'))).toBe('"+1" is not one emoji');
    });

    it('keeps an XMPP condition, which callers tell a refusal by, and a prefix that is all there is', () => {
        expect(reason(new BackendError('muc', 'leave', "not-allowed: the room's only owner cannot leave"))).toBe("not-allowed: the room's only owner cannot leave");
        expect(reason(new BackendError('muc', 'join', 'remote-server-not-found'))).toBe('remote-server-not-found');
        expect(reason(new BackendError('calls', 'start', 'start: '))).toBe('start: ');
        expect(reason(new Error('start: words'))).toBe('start: words');
        expect(reason('plain words')).toBe('plain words');
    });

    it('is one function under both names', () => {
        expect(errorText).toBe(reason);
    });
});

describe("K208: a room's row is never named by its own address", () => {
    const ROOM = 'design@conference.another.im';

    it("drops a name that is the room's address, in any case", () => {
        expect(personName(null, 'ann@another.im', { jid: ROOM, name: ROOM, groupchat: true })).toBe('');
        expect(personName(null, 'ann@another.im', { jid: ROOM, name: 'Design@Conference.Another.IM', groupchat: true })).toBe('');
    });

    it('takes the room name the row carries instead', () => {
        expect(personName(null, 'ann@another.im', { jid: ROOM, name: ROOM, groupchat: true, room_name: 'Design' } as PersonRow)).toBe('Design');
    });

    it("names a private message by the occupant's nick, not the room's address", () => {
        const pm = { jid: `${ROOM}/bob`, name: ROOM, pm: true, nick: 'bob' } as PersonRow;
        expect(personName(null, 'ann@another.im', pm)).toBe('bob');
        expect(personName(null, 'ann@another.im', { jid: `${ROOM}/bob`, name: `${ROOM}/bob`, pm: true } as PersonRow)).toBe('');
    });

    it('keeps a real name', () => {
        expect(personName(null, 'ann@another.im', { jid: ROOM, name: 'Design team', groupchat: true })).toBe('Design team');
        expect(personName(null, 'ann@another.im', { jid: ROOM, name: '', groupchat: true })).toBe('');
    });
});

describe('K37: a push timeout names UnifiedPush only where UnifiedPush is used', () => {
    const g = globalThis as { AndroidShell?: unknown };
    afterEach(() => {
        delete g.AndroidShell;
    });

    it('says a plain sentence for a bare timeout in a browser', () => {
        const e = pushError('timeout');
        expect(e.kind).toBe('no-answer');
        expect(e.text).not.toMatch(/UnifiedPush|ntfy/);
        expect(e.text).toBe('Push could not be set up. Retry; if it keeps failing, see Details.');
        expect(e.raw).toBe('timeout');
    });

    it('names the distributor on Android, or where the words name one', () => {
        expect(pushError('the UnifiedPush distributor gave no endpoint').text).toBe(
            'The UnifiedPush app does not answer. Open it, allow UnifiedPush, check its server, then Retry.',
        );
        expect(pushError('timeout', 'ntfy').text).toContain('The ntfy app does not answer.');
        g.AndroidShell = { pushStatus: () => '' };
        expect(pushError('registration timed out').text).toContain('The UnifiedPush app does not answer.');
    });
});
