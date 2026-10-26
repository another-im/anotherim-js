import { describe, expect, it } from 'vitest';
import { InviteCode } from '../src/state/invite.js';
import { fakeBackend } from './fake-transport.js';

/* An invitation sheet with no account behind it: it says so and asks nothing. */

describe('an invitation with no account', () => {
    it('says not connected for a new code or a pasted one, and sends nothing', async () => {
        const { transport, backend } = await fakeBackend();
        const inv = new InviteCode(backend, '');
        inv.create();
        expect(inv.state).toMatchObject({ error: 'Not connected.', busy: false, uri: '' });
        inv.reset();
        inv.accept(' xmpp:bob@x?roster;preauth=T ');
        expect(inv.state).toMatchObject({ error: 'Not connected.', busy: false, accepted: '' });
        expect(transport.sent).toEqual([]);
    });
});
