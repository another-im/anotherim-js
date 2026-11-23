import { afterEach, describe, expect, it } from 'vitest';
import { mockRig, type MockRig } from './mock-cov-helpers.js';

/*
 * The mock's `?upgrade`: an existing store's one-time work at start, as
 * libtacky 1.3.0-beta7 tells it -- `storage <Upgrading>` done 0 of 4 before
 * the first piece and after each but the last, `<Upgraded>` once, and only
 * then the account enabled and connecting; `hold` stays at the second
 * piece for a screen that must not change.
 */

const ACC = 'ann@another.im';
let rig: MockRig | undefined;

afterEach(async () => {
    await rig?.stop();
    rig = undefined;
});

describe("the mock's store upgrade", () => {
    it('does none of it by default', async () => {
        rig = await mockRig();
        await rig.after(2000);
        expect(rig.seen('storage', 'Upgrading')).toEqual([]);
        expect(rig.seen('storage', 'Upgraded')).toEqual([]);
        expect(rig.seen('conn', 'State').map((e) => e.state)).toEqual(['connecting', 'connected']);
    });

    it('runs four pieces, then <Upgraded>, then the account starts', async () => {
        rig = await mockRig({ storeUpgrade: 'run' });
        await rig.after(0);
        expect(rig.seen('account', 'Added')).toEqual([{ acc: ACC }]);
        expect(rig.seen('storage', 'Upgrading')).toEqual([{ acc: ACC, step: 'indexes', done: 0, total: 4 }]);
        expect(rig.seen('account', 'Enabled')).toEqual([]);
        await rig.after(900);
        expect(rig.seen('storage', 'Upgrading').map((e) => e.done)).toEqual([0, 1, 2, 3]);
        expect(rig.seen('storage', 'Upgraded')).toEqual([]);
        await rig.after(300);
        expect(rig.seen('storage', 'Upgraded')).toEqual([{ acc: ACC, step: 'indexes' }]);
        const order = rig.events.filter((e) => (e.module === 'storage' && e.name === 'Upgraded') || e.name === 'Enabled').map((e) => e.name);
        expect(order).toEqual(['Upgraded', 'Enabled']);
        await rig.after(400);
        expect(rig.seen('conn', 'State').map((e) => e.state)).toEqual(['connecting', 'connected']);
    });

    it('`hold` stays at the second piece, the account never started', async () => {
        rig = await mockRig({ storeUpgrade: 'hold' });
        await rig.after(5000);
        expect(rig.seen('storage', 'Upgrading').map((e) => e.done)).toEqual([0, 1]);
        expect(rig.seen('storage', 'Upgraded')).toEqual([]);
        expect(rig.seen('account', 'Enabled')).toEqual([]);
    });
});
