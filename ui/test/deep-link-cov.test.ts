import { describe, expect, it } from 'vitest';
import { classify } from '../src/state/deep-link.js';

/* An xmpp: link with an action this app does not know is not acted on. */

describe('an unknown action in a link', () => {
    it('is unknown, whatever the address', () => {
        expect(classify('xmpp:bob@example.org?pubsub;action=subscribe')).toEqual({ kind: 'unknown', uri: 'xmpp:bob@example.org?pubsub;action=subscribe' });
        expect(classify('xmpp:bob@example.org?vcard')).toEqual({ kind: 'unknown', uri: 'xmpp:bob@example.org?vcard' });
    });
});
