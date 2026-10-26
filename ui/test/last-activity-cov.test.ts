import { describe, expect, it } from 'vitest';
import { gateways } from '../src/state/gateways.js';
import { lastActivity } from '../src/state/last-activity.js';
import { seededStore } from './seeded-store.js';
import { flush } from './fake-transport.js';

/*
 * "Last seen" for a contact behind a gateway when the gateway refuses to
 * say: nothing shown, and not asked again for ten minutes.
 */

const ACC = 'ann@another.im';
const PEER = '100200300@tg.another.im';
const TG = { jid: 'tg.another.im', name: 'Telegram', category: 'gateway', type: 'telegram', features: [], identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }] };

describe('last seen, refused', () => {
    it('shows nothing, and asks again only after ten minutes', async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        gateways(store).apply(ACC, [TG] as never);
        const la = lastActivity(store);
        const t0 = 1_000_000;
        expect(la.seen(ACC, PEER, t0)).toBe(0);
        expect(transport.calls('roster', 'last_activity').map(([a]) => a)).toEqual([{ acc: ACC, jid: PEER }]);
        transport.fail('roster', 'last_activity', 'feature-not-implemented');
        await flush();
        expect(la.seen(ACC, PEER, t0 + 60_000)).toBe(0);
        expect(transport.calls('roster', 'last_activity')).toHaveLength(1);
        la.seen(ACC, PEER, t0 + 10 * 60_000 + 1);
        expect(transport.calls('roster', 'last_activity')).toHaveLength(2);
        // A plain contact is never asked.
        expect(la.seen(ACC, 'bob@another.im', t0)).toBe(0);
        expect(transport.calls('roster', 'last_activity')).toHaveLength(2);
    });
});
