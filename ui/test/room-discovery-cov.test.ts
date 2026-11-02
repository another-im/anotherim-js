import { describe, expect, it } from 'vitest';
import { RoomDiscovery } from '../src/state/room-discovery.js';
import { fakeBackend, flush } from './fake-transport.js';

/* The room list cleared while a discovery was out: empty, and the late answer dropped. */

describe('room discovery cleared', () => {
    it('empties the list and drops an answer that comes after', async () => {
        const { transport, backend } = await fakeBackend();
        const d = new RoomDiscovery(backend, 'ann@another.im');
        d.discover('conference.another.im');
        expect(d.state.loading).toBe(true);
        d.clear();
        expect(d.state).toMatchObject({ rooms: [], loading: false, loaded: false, error: '' });
        transport.answer('muc', 'discover_rooms', [{ jid: 'a@conference.another.im', name: 'A' }] as never);
        await flush();
        expect(d.state).toMatchObject({ rooms: [], loaded: false });
    });
});
