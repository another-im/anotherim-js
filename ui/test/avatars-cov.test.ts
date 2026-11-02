import { afterEach, describe, expect, it, vi } from 'vitest';
import { TackyApi } from '../src/protocol/api.js';
import { Avatars, sniff } from '../src/state/avatars.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * Avatars beyond the plain fetch: asking the server again, the marks placed
 * again for a new backend, a picture gone while its bytes were fetched, a
 * listener that throws, and the AVIF and unknown magics.
 */

async function setup() {
    const { transport, backend } = await fakeBackend();
    return { transport, avatars: new Avatars(backend, new TackyApi(backend)) };
}

afterEach(() => vi.restoreAllMocks());

describe('Avatars, the rest', () => {
    it('asks the server again for a JID, by its bare room, and not without one', async () => {
        const { transport, avatars } = await setup();
        avatars.refresh('a@x', 'room@conf.x?join');
        avatars.refresh('', 'b@x');
        avatars.refresh('a@x', '');
        expect(transport.calls('avatar', 'refresh').map(([a]) => a)).toEqual([{ acc: 'a@x', jid: 'room@conf.x' }]);
    });

    it('places each mark again after a reset, for a backend that knows none', async () => {
        const { transport, avatars } = await setup();
        avatars.src('a@x', 'b@x');
        avatars.src('a@x', 'b@x');
        avatars.reset();
        avatars.src('a@x', 'b@x');
        expect(transport.calls('avatar', 'visible')).toHaveLength(2);
    });

    it('keeps no picture whose bytes came back empty, and asks again on the next Update', async () => {
        const { transport, avatars } = await setup();
        transport.event('avatar', 'Update', { acc: 'a@x', jid: 'b@x', hash: 'h1' });
        transport.answer('avatar', 'data', '');
        await flush();
        expect(avatars.src('a@x', 'b@x')).toBe('');
        expect(avatars.hashFor('a@x', 'b@x')).toBe('h1');
        transport.event('avatar', 'Update', { acc: 'a@x', jid: 'b@x', hash: 'h1' });
        expect(transport.calls('avatar', 'data')).toHaveLength(2);
    });

    it('tells the other listeners though one throws', async () => {
        const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const { transport, avatars } = await setup();
        let heard = 0;
        avatars.subscribe(() => {
            throw new Error('boom');
        });
        avatars.subscribe(() => heard++);
        transport.event('avatar', 'Update', { acc: 'a@x', jid: 'b@x', hash: '' });
        expect(heard).toBe(1);
        expect(errors).toHaveBeenCalledWith('anotherim: avatar listener threw', expect.any(Error));
    });

    it('reads AVIF by its magic and takes anything else for PNG', () => {
        expect(sniff('AAAAHGZ0eXBhdmlm')).toBe('image/avif');
        expect(sniff('Qk0=')).toBe('image/png');
    });
});
