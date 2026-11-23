// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Store } from '../src/state/store.js';
import { AimStorageGate } from '../src/views/storage-gate.js';
import { fakeBackend } from './fake-transport.js';
import { mockRig, type MockRig } from './mock-cov-helpers.js';

/*
 * The one-time store work at the first open after an update (libtacky
 * 1.3.0-beta7: `storage <Upgrading>` per account, `<Upgraded>` once each):
 * the start-up wait stays up with "Updating your messages…" under it from
 * the first <Upgrading> to the last <Upgraded>. Not <MigrateProgress>.
 */

const ANN = 'ann@another.im';
const BOB = 'bob@example.net';
let rig: MockRig | undefined;

afterEach(async () => {
    document.body.replaceChildren();
    await rig?.stop();
    rig = undefined;
});

describe('storage <Upgrading>', () => {
    it('holds `storageUpgrading` from the first <Upgrading>, even one before begin(), to the last <Upgraded>, and the gate says so under Loading…', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        expect(store.state.storageUpgrading).toBe(false);
        // Before begin(): the shell and the worker hand over what taco's
        // constructor emitted at `backend.start()`, which comes first.
        transport.event('storage', 'Upgrading', { acc: ANN, step: 'indexes', done: 0, total: 4 });
        expect(store.state.storageUpgrading).toBe(true);
        void store.begin(); // the status it asks for is never answered here
        transport.event('storage', 'Upgrading', { acc: BOB, step: 'indexes', done: 0, total: 2 });
        expect(store.state.storageUpgrading).toBe(true);
        const gate = new AimStorageGate();
        gate.store = store;
        gate.status = 'unlocked';
        gate.upgrading = store.state.storageUpgrading;
        document.body.appendChild(gate);
        await gate.updateComplete;
        const wait = gate.shadowRoot!.querySelector('.loading')!;
        expect(wait.querySelector('p')!.textContent).toBe('Loading…');
        expect(wait.querySelector('.blurb')!.textContent).toBe('Updating your messages…');
        expect(gate.shadowRoot!.querySelector('input, button')).toBeNull();
        transport.event('storage', 'Upgraded', { acc: ANN, step: 'indexes' });
        expect(store.state.storageUpgrading).toBe(true);
        transport.event('storage', 'Upgraded', { acc: BOB, step: 'indexes' });
        expect(store.state.storageUpgrading).toBe(false);
        // An <Upgraded> for an account that was not upgrading changes nothing.
        transport.event('storage', 'Upgraded', { acc: ANN, step: 'indexes' });
        expect(store.state.storageUpgrading).toBe(false);
    });

    it("the mock's `?upgrade`: four pieces, <Upgraded>, then the account starts; `hold` never finishes", async () => {
        rig = await mockRig({ storeUpgrade: 'run' });
        await rig.after(1200);
        expect(rig.seen('storage', 'Upgrading').map((e) => e.done)).toEqual([0, 1, 2, 3]);
        expect(rig.seen('storage', 'Upgraded')).toEqual([{ acc: ANN, step: 'indexes' }]);
        const order = rig.events.filter((e) => e.name === 'Upgraded' || e.name === 'Enabled').map((e) => e.name);
        expect(order).toEqual(['Upgraded', 'Enabled']);
        await rig.stop();
        rig = await mockRig({ storeUpgrade: 'hold' });
        await rig.after(5000);
        expect(rig.seen('storage', 'Upgrading').map((e) => e.done)).toEqual([0, 1]);
        expect(rig.seen('storage', 'Upgraded')).toEqual([]);
        expect(rig.seen('account', 'Enabled')).toEqual([]);
    });
});
