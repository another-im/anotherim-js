import { afterEach, describe, expect, it } from 'vitest';
import { BackendError } from '../src/protocol/backend.js';
import { errorText } from '../src/state/observable.js';
import { rawReason, reason } from '../src/state/reason.js';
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

    it('keeps a prefix that is all there is, and words that are not a condition', () => {
        expect(reason(new BackendError('calls', 'start', 'start: '))).toBe('start: ');
        expect(reason(new Error('start: words'))).toBe('start: words');
        expect(reason('plain words')).toBe('plain words');
        expect(reason(new BackendError('muc', 'join', 'nick-not-accepted: no'))).toBe('nick-not-accepted: no');
    });

    it('is one function under both names', () => {
        expect(errorText).toBe(reason);
    });
});

describe('K159: a stanza error condition in short words, the server\'s text as the detail', () => {
    const conditions: Array<[string, string]> = [
        ['not-allowed', 'Not allowed'],
        ['forbidden', 'Not allowed'],
        ['item-not-found', 'Not found'],
        ['service-unavailable', 'Not available'],
        ['remote-server-not-found', 'Server not found'],
        ['remote-server-timeout', 'The server did not answer'],
        ['resource-constraint', 'The server is busy'],
        ['policy-violation', "Against the server's rules"],
        ['not-authorized', 'Not authorized'],
        ['bad-request', 'Request not understood'],
        ['conflict', 'Already in use'],
        ['feature-not-implemented', 'Not supported'],
        ['internal-server-error', 'Server error'],
    ];

    it.each(conditions)('says %s as "%s", alone or with the text after it', (condition, words) => {
        expect(reason(new BackendError('muc', 'join', condition))).toBe(words);
        expect(reason(new BackendError('muc', 'join', `join: ${condition}: the room says no`))).toBe(`${words} (the room says no)`);
        expect(errorText(new Error(`${condition}: x`))).toBe(`${words} (x)`);
    });

    it("the toast's case: a refusal to leave, and libtacky's \"<what failed> (<condition>)\"", () => {
        const err = new BackendError('muc', 'leave', "not-allowed: the room's only owner cannot leave");
        expect(reason(err)).toBe("Not allowed (the room's only owner cannot leave)");
        expect(reason(new Error('Command failed (item-not-found)'))).toBe('Command failed (Not found)');
    });

    it('rawReason keeps the condition, for the callers that tell a refusal by it', () => {
        const err = new BackendError('muc', 'leave', "leave: not-allowed: the room's only owner cannot leave");
        expect(rawReason(err)).toBe("not-allowed: the room's only owner cannot leave");
        expect(rawReason(new BackendError('muc', 'join', 'remote-server-not-found'))).toBe('remote-server-not-found');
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

    it('names the distributor where one is known, or where the words name one', () => {
        expect(pushError('the UnifiedPush distributor gave no endpoint').text).toBe(
            'The UnifiedPush app does not answer. Open it, allow UnifiedPush, check its server, then Retry.',
        );
        expect(pushError('timeout', 'ntfy').text).toContain('The ntfy app does not answer.');
        // On Android a bare timeout may be Google push's (0.11): no push app is blamed.
        g.AndroidShell = { pushStatus: () => '' };
        expect(pushError('registration timed out').text).toBe('Push could not be set up. Retry; if it keeps failing, see Details.');
    });
});
