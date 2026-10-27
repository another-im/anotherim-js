// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Store } from '../src/state/store.js';
import { byActivity, UNUSED_DAYS } from '../src/views/trust-list.js';
import type { AimTrustList } from '../src/views/trust-list.js';
import { deviceActivity, unusedFor } from '../src/views/format.js';
import '../src/views/trust-list.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * Our own devices by their last activity (the user, 2026-10-27: an account
 * that kept every reinstall's device): "Used today", "Silent for N days" or
 * "Not seen yet", the live ones first, and "Remove unused devices…" for
 * every other device of ours silent a week or more, or not seen yet though
 * listed that long, in a sheet of ticks (the coordinator's 2026-10-27 rule:
 * one first listed under a week ago is not unused yet).
 */

const ACC = 'ann@another.im';
const NOW = Math.floor(Date.now() / 1000);
const fp = (n: number) => `05${n.toString(16).padStart(8, '0')}`.padEnd(66, 'b');
const ROWS = [
    { device: 4242, active: true, trust: 'trusted', fingerprint: fp(4242) },
    { device: 11, active: true, trust: 'undecided', fingerprint: fp(11), label: 'Old phone', last_active: NOW - 40 * 86_400 },
    { device: 12, active: true, trust: 'trusted', fingerprint: fp(12), label: 'Laptop', last_active: NOW - 3600 },
    { device: 13, active: true, trust: 'undecided', fingerprint: fp(13), last_active: 0, first_seen: NOW - 10 * 86_400 },
    { device: 16, active: true, trust: 'undecided', fingerprint: fp(16), label: 'New phone', last_active: 0, first_seen: NOW - 2 * 86_400 },
    { device: 17, active: true, trust: 'undecided', fingerprint: fp(17), label: 'Unknown age', last_active: 0 },
    { device: 14, active: true, trust: 'trusted', fingerprint: fp(14), label: 'Tablet', last_active: NOW - 3 * 86_400 },
    { device: 15, active: true, trust: 'undecided', fingerprint: fp(15), label: 'Test build', last_active: NOW - 8 * 86_400 },
];

afterEach(() => {
    document.body.innerHTML = '';
});

async function ours() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    void store.begin();
    const el = document.createElement('aim-trust-list') as AimTrustList;
    el.store = store;
    el.acc = ACC;
    el.jid = ACC;
    el.own = true;
    el.removable = true;
    document.body.appendChild(el);
    await el.updateComplete;
    transport.answer('omemo', 'trust_list', ROWS as never);
    transport.answer('omemo', 'own_fingerprint', fp(4242));
    transport.answer('omemo', 'device_id', 4242);
    await flush();
    await el.updateComplete;
    return { transport, store, el, root: el.shadowRoot! };
}

describe('how one of our devices stands', () => {
    it('is used today, silent for days, or never seen', () => {
        const now = 1_800_000_000_000;
        const at = (secs: number) => now / 1000 - secs;
        expect(deviceActivity(0, now)).toBe('Not seen yet');
        expect(deviceActivity(at(3600), now)).toBe('Used today');
        expect(deviceActivity(at(86_400), now)).toBe('Silent for 1 day');
        expect(deviceActivity(at(12 * 86_400 + 60), now)).toBe('Silent for 12 days');
        expect(unusedFor({ lastActive: at(7 * 86_400), firstSeen: 0 }, 7, now)).toBe(true);
        expect(unusedFor({ lastActive: at(6 * 86_400), firstSeen: at(90 * 86_400) }, 7, now)).toBe(false);
        // Not seen yet: by when it was first listed, and not at all while that is not known.
        expect(unusedFor({ lastActive: 0, firstSeen: at(8 * 86_400) }, 7, now)).toBe(true);
        expect(unusedFor({ lastActive: 0, firstSeen: at(2 * 86_400) }, 7, now)).toBe(false);
        expect(unusedFor({ lastActive: 0, firstSeen: 0 }, 7, now)).toBe(false);
    });

    it('sorts the most recently heard from first and the never seen last', () => {
        const rows = byActivity(ROWS.slice(1).map((r) => ({ ...r, lastActive: r.last_active })) as never);
        expect(rows.map((r) => r.device)).toEqual([12, 14, 15, 11, 13, 16, 17]);
    });
});

describe("the account's own list", () => {
    it('lists the devices live first, each by its last activity', async () => {
        const { root } = await ours();
        const rows = [...root.querySelectorAll<HTMLElement>('.device')];
        expect(rows.map((r) => r.dataset.device)).toEqual(['12', '14', '15', '11', '13', '16', '17']);
        expect(rows.map((r) => r.querySelector('.seen')!.textContent!.trim())).toEqual([
            '· Used today',
            '· Silent for 3 days',
            '· Silent for 8 days',
            '· Silent for 40 days',
            '· Not seen yet',
            '· Not seen yet',
            '· Not seen yet',
        ]);
    });

    it(`removes the devices silent ${UNUSED_DAYS} days or more, or not seen yet though listed that long, that stay ticked`, async () => {
        const { transport, store, root } = await ours();
        let asked: { items: { label: string; sub?: string }[] } | undefined;
        // The user leaves the old phone out.
        store.ui.confirmChecks = async (opts) => {
            asked = opts;
            return [1, 2];
        };
        root.querySelector<HTMLButtonElement>('.remove-unused')!.click();
        await flush();
        expect(asked!.items).toEqual([
            { label: 'Test build #15', sub: 'Silent for 8 days' },
            { label: 'Old phone #11', sub: 'Silent for 40 days' },
            { label: 'Unnamed device #13', sub: 'Not seen yet' },
        ]);
        transport.answer('omemo', 'wipe_own_device', { ok: true } as never);
        await flush();
        transport.answer('omemo', 'wipe_own_device', { ok: true } as never);
        await flush();
        await flush();
        const wiped = transport.calls('omemo', 'wipe_own_device').map(([a]) => Number(a.device));
        expect(wiped).toEqual([11, 13]);
    });

    it('offers nothing to remove while every other device spoke within the week', async () => {
        const { transport, el, root } = await ours();
        transport.event('omemo', 'TrustList', { acc: ACC, jid: ACC, trustList: ROWS.filter((r) => r.device === 4242 || r.device === 12) as never });
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.remove-unused')).toBeNull();
    });
});

describe('a confirm of ticks', () => {
    it('answers the ticked items, all ticked to start with, and null on cancel', async () => {
        const { backend } = await fakeBackend();
        const store = new Store(backend);
        const first = store.ui.confirmChecks({ title: 'Remove?', items: [{ label: 'a' }, { label: 'b' }, { label: 'c' }], confirm: 'Remove' });
        const d = store.ui.state.dialog!;
        expect(d.type === 'confirm' && d.checks!.every((c) => c.on)).toBe(true);
        if (d.type === 'confirm') d.checks![1]!.on = false;
        d.resolve(true as never);
        expect(await first).toEqual([0, 2]);
        const second = store.ui.confirmChecks({ title: 'Remove?', items: [{ label: 'a' }], confirm: 'Remove' });
        store.ui.state.dialog!.resolve(false as never);
        expect(await second).toBeNull();
    });
});
