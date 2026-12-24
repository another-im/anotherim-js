import { describe, expect, it } from 'vitest';
import { gateways } from '../src/state/gateways.js';
import { gatewaySeen, gatewayShow, lastActivity } from '../src/state/last-activity.js';
import { gatewayDeviceSeen } from '../src/state/idle.js';
import { seededStore } from './seeded-store.js';
import { flush } from './fake-transport.js';

/*
 * "Last seen" for a contact behind a gateway when the gateway refuses to
 * say: nothing shown, and not asked again for ten minutes.
 */

const ACC = 'ann@another.im';
const PEER = '100200300@tg.example.org';
const TG = { jid: 'tg.example.org', name: 'Telegram', category: 'gateway', type: 'telegram', features: [], identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }] };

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

describe("a gateway contact's last seen as Telegram says it (#58)", () => {
    async function rig() {
        const { transport, store } = await seededStore({ [ACC]: [] });
        gateways(store).apply(ACC, [TG] as never);
        return { transport, store };
    }

    it('words the exact time in ours, relative under a day, never as Away, never in UTC, coloured by the show it came with', async () => {
        const { transport, store } = await rig();
        const now = Date.UTC(2026, 9, 27, 12, 0);
        // XEP-0319 idle with the gateway's own words beside it: ours win.
        const tenMin = (now - 10 * 60_000) * 1000;
        expect(gatewaySeen(store, ACC, PEER, 'away', 'Last seen today at 13:50', tenMin, now)).toEqual({ text: 'Last seen 10 minutes ago', show: 'away' });
        // An older gateway's raw UTC text, read as the time it is.
        expect(gatewaySeen(store, ACC, PEER, 'away', 'Last seen 2026-10-27 09:00 UTC', 0, now)).toEqual({ text: 'Last seen 3 hours ago', show: 'away' });
        const old = gatewaySeen(store, ACC, PEER, 'xa', 'Last seen 2026-10-20 09:00 UTC', 0, now)!;
        expect(old.show).toBe('xa');
        expect(old.text).toMatch(/^Last seen \S/);
        expect(old.text).not.toContain('UTC');
        // Telegram's coarse statuses, in our words, nothing asked.
        expect(gatewaySeen(store, ACC, PEER, 'away', 'Last seen recently', 0, now)).toEqual({ text: 'Last seen recently', show: 'away' });
        expect(gatewaySeen(store, ACC, PEER, 'xa', 'Last seen within a week', 0, now)).toEqual({ text: 'Last seen within a week', show: 'xa' });
        // Gone offline with its last seen: offline, grey.
        expect(gatewaySeen(store, ACC, PEER, 'offline', 'Last seen within a week', 0, now)).toEqual({ text: 'Last seen within a week', show: 'offline' });
        expect(gatewaySeen(store, ACC, PEER, 'xa', 'Last seen within a month', 0, now)?.text).toBe('Last seen within a month');
        expect(gatewaySeen(store, ACC, PEER, 'xa', 'Last seen a long time ago', 0, now)?.text).toBe('Last seen a long time ago');
        expect(transport.calls('roster', 'last_activity')).toEqual([]);
        // An away with no words and no time yet: Telegram's "recently", and XEP-0012 asked.
        expect(gatewaySeen(store, ACC, PEER, 'away', '', 0, now)).toEqual({ text: 'Last seen recently', show: 'away' });
        expect(transport.calls('roster', 'last_activity')).toHaveLength(1);
        // Words of their own, and anyone not behind a gateway, are left alone.
        expect(gatewaySeen(store, ACC, PEER, 'away', 'Out walking', 0, now)).toBeNull();
        expect(gatewaySeen(store, ACC, 'bob@another.im', 'away', 'Last seen recently', 0, now)).toBeNull();
        expect(gatewaySeen(store, ACC, PEER, 'dnd', '', 0, now)).toBeNull();
    });

    it('colours the list by the gateway: away and extended away as sent, whatever the idle time, online with no idle time online', async () => {
        // The user, 2026-11-07: "Now 'Last seen 4 hours ago' seems to be
        // offline" -- both read offline until then (#58).
        const { store } = await rig();
        expect(gatewayShow(store, ACC, PEER, 'away')).toBe('away');
        expect(gatewayShow(store, ACC, PEER, 'xa')).toBe('xa');
        expect(gatewayShow(store, ACC, PEER, 'away', (Date.now() - 4 * 3600_000) * 1000)).toBe('away');
        expect(gatewayShow(store, ACC, PEER, 'available')).toBe('available');
        expect(gatewayShow(store, ACC, PEER, 'available', 5)).toBeUndefined();
        expect(gatewayShow(store, ACC, PEER, 'dnd')).toBeUndefined();
        expect(gatewayShow(store, ACC, 'bob@another.im', 'away')).toBeUndefined();
    });

    it("says the gateway's own JID online as Online, not Last seen recently; its away is its own", async () => {
        const { store } = await rig();
        expect(gatewaySeen(store, ACC, 'tg.example.org', 'available', '', 0)).toEqual({ text: 'Online', show: 'available' });
        expect(gatewayShow(store, ACC, 'tg.example.org', 'available')).toBe('available');
        expect(gatewaySeen(store, ACC, 'tg.example.org', 'away', 'Connecting to Telegram…', 0)).toBeNull();
        expect(gatewayShow(store, ACC, 'tg.example.org', 'away')).toBeUndefined();
        expect(gatewaySeen(store, ACC, 'tg.example.org', 'xa', 'Not logged in to Telegram', 0)).toBeNull();
        // A domain that is no gateway, and our own server, stay as they are.
        expect(gatewaySeen(store, ACC, 'conference.another.im', 'available', '', 0)).toBeNull();
        expect(gatewaySeen(store, ACC, 'another.im', 'available', '', 0)).toBeNull();
        expect(gatewayShow(store, ACC, 'another.im', 'available')).toBeUndefined();
    });

    it("an online Telegram contact's device reads Online, an away one Away with its last seen (2026-11-01, 2026-11-07)", async () => {
        const { store } = await rig();
        const now = Date.UTC(2026, 10, 1, 12, 0);
        // The gateway: online is no <show/> and no <idle/> from <id>@tg/tg.
        expect(gatewaySeen(store, ACC, PEER, 'available', '', 0, now)).toEqual({ text: 'Online', show: 'available' });
        // not online: away, "Last seen today at …" and XEP-0319 idle since was_online.
        const since = (now - 51 * 60_000) * 1000;
        const gone = gatewaySeen(store, ACC, PEER, 'away', 'Last seen today at 11:09', since, now)!;
        expect(gone).toEqual({ text: 'Last seen 51 minutes ago', show: 'away' });
        expect(gatewayDeviceSeen(gone)).toMatchObject({ tone: 'busy', state: 'Away', text: 'Away · Last seen 51 minutes ago', time: 'Last seen 51 minutes ago' });
        expect(gatewayDeviceSeen({ text: 'Last seen within a week', show: 'xa' })).toMatchObject({ tone: 'xa', state: 'Extended away' });
        expect(gatewayDeviceSeen({ text: 'Last seen within a week', show: 'offline' })).toMatchObject({ tone: 'off', state: 'Offline' });
    });
});

