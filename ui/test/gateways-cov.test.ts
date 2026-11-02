import { afterEach, describe, expect, it, vi } from 'vitest';
import { AddressResolver, networkName } from '../src/state/gateways.js';
import { seededStore } from './seeded-store.js';

/*
 * A typed address tacky could not resolve and that is no JID of its own
 * (a telephone number with no gateway answering): the field shows why, and
 * nothing to start a chat with. And XMPP named as itself.
 */

const ACC = 'ann@another.im';

afterEach(() => vi.useRealTimers());

describe('an address nobody could resolve', () => {
    it("shows tacky's reason and offers nothing to chat with", async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        vi.useFakeTimers();
        const r = new AddressResolver(store, ACC);
        r.set('+372 5555 1234');
        expect(r.state).toMatchObject({ address: '+372 5555 1234', resolution: null, busy: true });
        vi.advanceTimersByTime(300);
        expect(transport.calls('gateway', 'resolve').map(([a]) => a)).toEqual([{ acc: ACC, address: '+372 5555 1234' }]);
        transport.fail('gateway', 'resolve', 'no gateway for telephone numbers');
        await vi.runAllTimersAsync();
        expect(r.state).toMatchObject({ resolution: null, busy: false, error: 'no gateway for telephone numbers' });
        // Asked again on submit, the text not having resolved.
        void r.resolve();
        expect(transport.calls('gateway', 'resolve')).toHaveLength(2);
        r.dispose();
    });

    it('names each network', () => {
        expect(['xmpp', 'telegram', 'matrix', 'sip', 'irc', ''].map(networkName)).toEqual(['XMPP', 'Telegram', 'Matrix', 'Telephone', 'Irc', 'Another network']);
    });
});
