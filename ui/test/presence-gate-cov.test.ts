import { describe, expect, it } from 'vitest';
import { gateText } from '../src/state/presence-gate.js';

/* The presence gate's line for each state, in ChatPage.qml's words. */

describe("the gate's line", () => {
    it('says why the composer is not there, and nothing when it is', () => {
        expect(gateText('bounced', 'Bob')).toBe('The server did not deliver your message: Bob has not accepted you as a contact yet. Ask first.');
        expect(gateText('waiting', 'Bob')).toBe('Waiting for Bob to accept your contact request. Messages can be sent once they do.');
        expect(gateText('ask', 'Bob')).toBe('Bob is not a contact yet. Ask first; messages to strangers are not delivered here.');
        expect(gateText('open', 'Bob')).toBe('');
    });
});
