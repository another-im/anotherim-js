import { describe, expect, it, vi } from 'vitest';
import { Blocking } from '../src/state/blocking.js';
import { Store } from '../src/state/store.js';
import { fakeBackend } from './fake-transport.js';

/*
 * The block list as tacky's <Changed> may carry it: a list of JIDs, one
 * string of them separated by spaces, or nothing usable at all.
 */

const ACC = 'ann@another.im';

describe('the block list on <Changed>', () => {
    it('takes a space-separated string as the list, and anything else as empty', async () => {
        const { transport, backend } = await fakeBackend();
        const b = new Blocking(new Store(backend));
        const told = vi.fn();
        b.subscribe(told);
        transport.event('blocking', 'Changed', { acc: ACC, list: ' spam@x.example  bot@y.example ' });
        expect(b.list(ACC)).toEqual(['spam@x.example', 'bot@y.example']);
        expect(b.isBlocked(ACC, 'bot@y.example/phone')).toBe(true);
        expect(b.supported(ACC)).toBe(true);
        transport.event('blocking', '<Changed>', { acc: ACC, list: 7 });
        expect(b.list(ACC)).toEqual([]);
        expect(told).toHaveBeenCalledTimes(2);
    });
});
