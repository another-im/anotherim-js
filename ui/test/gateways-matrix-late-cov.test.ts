import { describe, expect, it, vi } from 'vitest';
import { AddressResolver, gateways } from '../src/state/gateways.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush } from './fake-transport.js';
import { WAIT } from './timing.js';

/*
 * A Matrix ID typed before the domain's gateways were known: tacky's
 * `gateway resolve` goes out, then the Matrix gateway is listed while that
 * request is still unanswered. Enter (the chat picker's resolve) must start
 * the chat with the ID translated for the gateway, not wait on the old
 * request and get nothing.
 */

const ACC = 'ann@another.im';
const MATRIX = {
    jid: 'matrix.x',
    name: 'Matrix',
    category: 'gateway',
    type: 'matrix',
    features: ['http://jabber.org/protocol/disco#info'],
    identities: [{ category: 'gateway', type: 'matrix', name: 'Matrix' }],
};

describe('a Matrix ID typed before the gateway was listed', () => {
    it('resolves to the translated ID on submit though tacky’s answer for it is still out', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        gateways(store);
        const r = new AddressResolver(store, ACC);
        r.set('@alice:matrix.org');
        // Asked once the typing pauses.
        await vi.waitFor(() => expect(transport.calls('gateway', 'resolve')).toHaveLength(1), WAIT);

        transport.event('search', 'Services', { acc: ACC, services: [MATRIX] as never });
        await flush();
        expect(r.state.resolution).toMatchObject({ kind: 'matrix', jid: 'alice%matrix.org@matrix.x' });
        // What the field shows is what Enter starts.
        expect(r.ready()).toBe(r.state.resolution);
        const submitted = r.resolve();
        // tacky, knowing nothing of Matrix, answers the old request late.
        transport.answer('gateway', 'resolve', { kind: '', jid: '', gateway: '', label: '', ok: false, error: 'unknown' });
        expect(await submitted).toMatchObject({ kind: 'matrix', jid: 'alice%matrix.org@matrix.x', ok: true });
        // And the late answer does not overwrite the translation.
        await flush();
        expect(r.state.resolution).toMatchObject({ kind: 'matrix', jid: 'alice%matrix.org@matrix.x' });
        r.dispose();
    });
});
