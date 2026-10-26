import { describe, expect, it, vi } from 'vitest';
import { ContactAdder } from '../src/state/add-contact.js';
import { GATEWAY_NS, gateways } from '../src/state/gateways.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush } from './fake-transport.js';
import { WAIT } from './timing.js';

/*
 * Add contact through gateways that answer for themselves: a Matrix gateway
 * that translates (XEP-0100) is asked for the ID, and a telephone gateway
 * that does not is left to tacky's own reading of the number.
 */

const ACC = 'toomas@another.im';
const MATRIX = { jid: 'matrix.x', name: 'Matrix', category: 'gateway', type: 'matrix', features: [GATEWAY_NS], identities: [{ category: 'gateway', type: 'matrix', name: 'Matrix' }] };
const SIP = { jid: 'sip.x', name: 'Telephone', category: 'gateway', type: 'sip', features: [], identities: [{ category: 'gateway', type: 'sip', name: 'Telephone' }] };

async function adder(services: unknown[]) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    gateways(store).apply(ACC, services as never);
    const a = new ContactAdder(store, ACC, 0);
    await flush();
    transport.sent = [];
    return { transport, a };
}

describe('Add contact through a gateway that answers for itself', () => {
    it('asks a translating Matrix gateway for the ID, and offers what it answers', async () => {
        const { transport, a } = await adder([MATRIX]);
        a.set('@riho:matrix.org');
        expect(a.state.candidates.map((c) => [c.kind, c.state])).toEqual([['matrix', 'busy']]);
        await vi.waitFor(() => expect(transport.calls('gateway', 'translate')).toHaveLength(1), WAIT);
        expect(transport.calls('gateway', 'translate')[0]![0]).toEqual({ acc: ACC, jid: 'matrix.x', address: '@riho:matrix.org' });
        transport.answer('gateway', 'translate', 'riho%matrix.org@matrix.x');
        await flush();
        expect(a.state.candidates.map((c) => [c.kind, c.state, c.resolution?.jid])).toEqual([['matrix', 'ready', 'riho%matrix.org@matrix.x']]);
    });

    it("leaves a number to tacky's reading where the telephone gateway does not translate, with its label or its refusal", async () => {
        const { transport, a } = await adder([SIP]);
        a.set('+372 5555 1234');
        await vi.waitFor(() => expect(transport.calls('gateway', 'resolve')).toHaveLength(1), WAIT);
        expect(transport.calls('gateway', 'resolve')[0]![0]).toEqual({ acc: ACC, address: '+372 5555 1234' });
        transport.answer('gateway', 'resolve', { kind: 'sip', jid: '+37255551234@sip.x', gateway: 'sip.x', label: 'tel', ok: true } as never);
        await flush();
        expect(a.state.candidates).toEqual([
            expect.objectContaining({ kind: 'sip', state: 'ready', resolution: expect.objectContaining({ jid: '+37255551234@sip.x', label: '+372 5555 1234' }) }),
        ]);
        a.set('+372 5555 9999');
        await vi.waitFor(() => expect(transport.calls('gateway', 'resolve')).toHaveLength(2), WAIT);
        transport.answer('gateway', 'resolve', { kind: 'sip', jid: '', label: 'No such number', ok: false } as never);
        await flush();
        expect(a.state.candidates.map((c) => [c.state, c.error])).toEqual([['error', 'No such number']]);
    });
});
