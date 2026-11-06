import { describe, expect, it, vi } from 'vitest';
import { TackyApi } from '../src/protocol/api.js';
import { DirectTransfers } from '../src/state/direct-transfers.js';
import { fakeBackend } from './fake-transport.js';

/*
 * Every direct transfer the page has heard of, by its row: what the
 * controller holds after a contact's offer and its progress.
 */

describe('direct transfers', () => {
    it('holds each transfer by its row, the latest update winning', async () => {
        const { backend } = await fakeBackend();
        const told = vi.fn();
        const d = new DirectTransfers(new TackyApi(backend), told);
        expect(d.transfers).toEqual({});
        d.handle({ acc: 'ann@x', id: 4, message: 70, state: 'offered', transport: 'p2p', direction: 'download', total: 100, peer: 'bob@x/phone' });
        d.handle({ acc: 'ann@x', id: 4, message: 70, state: 'active', loaded: 40 });
        expect(Object.keys(d.transfers)).toEqual(['@70']);
        expect(d.transfers['@70']).toMatchObject({ id: 4, state: 'active', loaded: 40, total: 100, peer: 'bob@x/phone', transport: 'p2p' });
        expect(told).toHaveBeenLastCalledWith(d.transfers);
    });
});
