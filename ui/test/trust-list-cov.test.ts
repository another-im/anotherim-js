// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Store } from '../src/state/store.js';
import { shieldFor, trustWord } from '../src/views/trust-list.js';
import type { AimTrustList } from '../src/views/trust-list.js';
import '../src/views/trust-list.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The account's own device list: this device named plainly where the list
 * holds no controls of its own, a device that could not be removed and
 * inactive devices that could not be cleared said as such; and the words
 * and glyphs for the trust states the pickers do not offer.
 */

const ACC = 'ann@another.im';
const FP = '05a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f';
const ROWS = [
    { device: 4242, active: true, trust: 'trusted', fingerprint: FP },
    { device: 11, active: true, trust: 'undecided', fingerprint: FP, label: 'Pixel' },
    { device: 12, active: false, trust: 'trusted', fingerprint: FP },
];

afterEach(() => {
    document.body.innerHTML = '';
});

async function ours(set: (el: AimTrustList) => void = () => {}, rows: readonly object[] = ROWS) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    void store.begin();
    const el = document.createElement('aim-trust-list') as AimTrustList;
    el.store = store;
    el.acc = ACC;
    el.jid = ACC;
    el.own = true;
    set(el);
    document.body.appendChild(el);
    await el.updateComplete;
    transport.answer('omemo', 'trust_list', rows as never);
    transport.answer('omemo', 'own_fingerprint', FP);
    transport.answer('omemo', 'device_id', 4242);
    await flush();
    await el.updateComplete;
    const confirms: boolean[] = [];
    store.ui.confirm = async () => confirms.shift() ?? false;
    return { transport, store, el, root: el.shadowRoot!, confirms };
}

describe('the trust words and glyphs', () => {
    it('name an untrusted key and nothing for a state not known', () => {
        expect(trustWord('untrusted')).toBe('Not trusted');
        expect(trustWord('')).toBe('');
        expect(shieldFor('untrusted')).toBe('shieldCross');
        expect(shieldFor('')).toBe('shield');
    });
});

describe("the account's own list", () => {
    it('without its own controls names this device plainly, with no field to rename it', async () => {
        const { root } = await ours((el) => (el.ownControls = false));
        const name = root.querySelector('.this-device-name')!;
        expect(name.querySelector('.id')!.textContent).toBe('#4242');
        expect(name.querySelector('.mark')!.textContent).toBe('This device');
        expect(root.querySelector('form.own-name')).toBeNull();
    });

    it('a device the backend would not remove, or that failed to be, is said so', async () => {
        const { transport, store, root, confirms } = await ours((el) => (el.removable = true));
        const remove = () => root.querySelector<HTMLButtonElement>('.device[data-device="11"] .remove')!.click();
        confirms.push(true);
        remove();
        await flush();
        transport.answer('omemo', 'wipe_own_device', { ok: false } as never);
        await flush();
        await flush();
        expect(store.ui.state.toast).toBe('The device could not be removed.');
        // The list is read again after a removal.
        transport.answer('omemo', 'trust_list', ROWS as never);
        await flush();
        await (root.host as AimTrustList).updateComplete;
        store.ui.toast('', 1);
        confirms.push(true);
        remove();
        await flush();
        transport.fail('omemo', 'wipe_own_device', 'not connected');
        await flush();
        await flush();
        expect(store.ui.state.toast).toBe('The device could not be removed.');
    });

    it('inactive devices that could not be cleared are said so', async () => {
        const { transport, store, root, confirms } = await ours();
        confirms.push(true);
        root.querySelector<HTMLButtonElement>('.clear-inactive')!.click();
        await flush();
        transport.fail('omemo', 'forget_inactive', 'busy');
        await flush();
        await flush();
        expect(store.ui.state.toast).toBe('The inactive devices could not be cleared.');
    });

    // History and the synced lists go between own devices that trust each
    // other (libtacky 1.3.11): the line is up while one is still undecided.
    const HINT = 'Verify your devices to share history and settings between them.';

    it('says to verify while another active device is undecided', async () => {
        const { root } = await ours(() => {});
        expect(root.querySelector('.own .sync-hint')!.textContent).toBe(HINT);
    });

    it('says it without the own controls too, and not once the other device is trusted, Accepted or Verified', async () => {
        expect((await ours((el) => (el.ownControls = false))).root.querySelector('.sync-hint')!.textContent).toBe(HINT);
        for (const verified of [false, true]) {
            document.body.innerHTML = '';
            const rows = [ROWS[0], { device: 11, active: true, trust: 'trusted', verified, fingerprint: FP }, ROWS[2]];
            expect((await ours(() => {}, rows)).root.querySelector('.sync-hint')).toBeNull();
        }
    });

    it('says nothing of a device the user declined', async () => {
        const rows = [ROWS[0], { device: 11, active: true, trust: 'untrusted', fingerprint: FP }, ROWS[2]];
        expect((await ours(() => {}, rows)).root.querySelector('.sync-hint')).toBeNull();
    });

    it('says nothing while there is no other active device to sync with', async () => {
        // An inactive Verified one (12 is no longer listed) does not count either way.
        const { root } = await ours(() => {}, [ROWS[0], ROWS[2]]);
        expect(root.querySelector('.sync-hint')).toBeNull();
    });
});

describe("a key's trust menu", () => {
    it("opens under the trust word with the word's top to flip to, never over it near the bottom edge", async () => {
        const { store, root } = await ours();
        const specs: Array<{ x: number; y: number; above?: number }> = [];
        store.ui.menu = (spec) => void specs.push(spec);
        const button = root.querySelector<HTMLElement>('.device[data-device="11"] button.trust')!;
        button.getBoundingClientRect = () => ({ left: 1100, right: 1260, top: 636, bottom: 666, width: 160, height: 30 }) as DOMRect;
        button.click();
        expect(specs).toHaveLength(1);
        expect(specs[0]).toMatchObject({ x: 1020, y: 670, above: 632 });
    });
});
