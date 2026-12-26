// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import type { MenuItem } from '../src/state/ui.js';
import { newDevicePrompts } from '../src/state/omemo-prompt.js';
import { omemoDevices, type OmemoDevices } from '../src/state/omemo.js';
import { ownVerify } from '../src/state/own-verify.js';
import { AimDeviceVerify } from '../src/views/device-verify.js';
import { AimOwnReview } from '../src/views/own-review.js';
import { verifyScanned, omemoQrUri } from '../src/views/verify-keys.js';
import '../src/views/trust-list.js';
import type { AimTrustList } from '../src/views/trust-list.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';
import { mockRig, type MockRig } from './mock-cov-helpers.js';
import { WAIT } from './timing.js';
import { expireLayerGuards } from '../src/views/modal-layer.js';

/*
 * The owner's second ruling of 2026-12-12: the account's own devices are
 * trusted through the verify window alone (libtacky refuses `omemo trust
 * -state trusted`, blind or not, and `accept_identity` for them with
 * {OMEMO OWN_VERIFY}). Every place that could trust one offers Verify (the
 * window, `ownVerify(store).start`) and Decline instead, and never sends
 * those calls.
 */

const ACC = 'me@another.im';
const PEER = 'pavel@another.im';
const OWN_FP = '05c0ffee'.repeat(8);
const FP = '05aa11bb22cc33dd44ee55ff66007711882299aa33bb44cc55dd66ee77ff8800';
const FP2 = '05bb'.repeat(16);
const NEW_FP = '05dd'.repeat(16);

afterEach(() => {
    document.body.replaceChildren();
});

async function setup() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    void store.begin();
    return { transport, store };
}

/** Our own list (or a contact's), its reads answered with `rows`. */
async function list(transport: FakeTransport, store: Store, rows: Record<string, JsonValue>[], jid = ACC): Promise<OmemoDevices> {
    const d = omemoDevices(store, ACC, jid);
    if (jid === ACC) {
        transport.answer('omemo', 'device_id', 4242);
        transport.answer('omemo', 'own_fingerprint', OWN_FP);
    }
    transport.answer('omemo', 'trust_list', rows as unknown as JsonValue);
    await flush();
    return d;
}

const ownRows = (over: Record<string, JsonValue> = {}, phone: Record<string, JsonValue> = {}): Record<string, JsonValue>[] => [
    { device: 4242, active: true, trust: 'trusted', fingerprint: OWN_FP, label: '' },
    { device: 771001, active: true, trust: 'undecided', fingerprint: FP, label: 'Laptop', ...over },
    { device: 771003, active: true, trust: 'trusted', verified: true, fingerprint: FP2, label: 'Phone', ...phone },
];

async function mountList(store: Store, jid = ACC): Promise<AimTrustList> {
    const el = document.createElement('aim-trust-list') as AimTrustList;
    el.store = store;
    el.acc = ACC;
    el.jid = jid;
    el.own = jid === ACC;
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

/** The menus opened, caught. */
function menus(store: Store) {
    const specs: Array<{ items: MenuItem[]; title?: string | undefined }> = [];
    store.ui.menu = (spec) => void specs.push({ items: spec.items.filter((i): i is MenuItem => !!i), title: spec.title });
    return specs;
}

const labels = (items: MenuItem[]) => items.map((i) => i.label);
const deviceRow = (el: AimTrustList, device: number) => el.shadowRoot!.querySelector<HTMLElement>(`.device[data-device="${device}"]`)!;

describe('a new device of our own', () => {
    const own = { acc: ACC, jid: ACC, device: 771001, fingerprint: FP, profiles: ['v2'], own: true };

    async function mount(store: Store) {
        // The prompts' queue hears <NewDevice> and hands ours to the window.
        newDevicePrompts(store);
        const el = new AimDeviceVerify();
        el.store = store;
        document.body.appendChild(el);
        await el.updateComplete;
        return el;
    }

    it('is asked in the verify window with Decline and Verify alone, with no word on blind trust', async () => {
        const { transport, store } = await setup();
        const el = await mount(store);
        transport.event('omemo', 'NewDevice', own);
        await el.updateComplete;
        const buttons = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('button')].map((b) => [b.className.replace(/^btn\s*/, ''), b.textContent!.trim()]);
        expect(buttons).toEqual([
            ['btn--danger decline', 'Decline'],
            ['verify', 'Verify'],
        ]);
        expect(el.shadowRoot!.textContent).not.toContain('Blind trust');
    });

    it('starts the session in that window on Verify and sends no trust; Decline refuses the next one', async () => {
        const { transport, store } = await setup();
        const el = await mount(store);
        const v = ownVerify(store);
        transport.event('omemo', 'NewDevice', own);
        transport.event('omemo', 'NewDevice', { ...own, device: 771002 });
        await el.updateComplete;
        expireLayerGuards(); // past the moment the question's buttons wait (modal-layer.ts GUARD_MS)
        el.shadowRoot!.querySelector<HTMLButtonElement>('button.verify')!.click();
        expect(transport.calls('verify', 'start').map(([a]) => a)).toEqual([{ acc: ACC, device: 771001 }]);
        expect(transport.calls('omemo', 'trust')).toEqual([]);
        transport.answer('verify', 'start', { sid: 'a'.repeat(32), device: 771001, role: 'initiator', state: 'waiting', fingerprint: FP });
        await flush();
        expect(v.window).toEqual({ acc: ACC, sid: 'a'.repeat(32) });
        v.close();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.who .name')!.textContent).toBe('Device 771002');
        expireLayerGuards(); // past the moment the question's buttons wait (modal-layer.ts GUARD_MS)
        el.shadowRoot!.querySelector<HTMLButtonElement>('button.decline')!.click();
        expect(transport.calls('omemo', 'trust').map(([a]) => a)).toEqual([{ acc: ACC, jid: ACC, device: 771002, state: 'untrusted' }]);
        expect(v.window).toBeNull();
    });

    it('sends nothing for Trust or Blind trust of the prompts for a device of our own', async () => {
        const { transport, store } = await setup();
        const prompts = newDevicePrompts(store);
        transport.event('omemo', 'NewDevice', own);
        prompts.trust();
        prompts.blindTrust();
        expect(transport.calls('omemo', 'trust')).toEqual([]);
        expect(prompts.pending).toBeNull();
        // A contact's device keeps its three answers.
        transport.event('omemo', 'NewDevice', { ...own, jid: PEER, own: false });
        prompts.decline();
        transport.event('omemo', 'NewDevice', { ...own, jid: PEER, own: false });
        prompts.blindTrust();
        expect(transport.calls('omemo', 'trust').map(([a]) => a)).toEqual([
            { acc: ACC, jid: PEER, device: 771001, state: 'untrusted' },
            { acc: ACC, jid: PEER, device: 771001, state: 'trusted', blind: 1 },
        ]);
    });
});

describe('own-review', () => {
    it('offers Verify alone, and says nothing of trusting', async () => {
        const { store } = await setup();
        const el = new AimOwnReview();
        el.store = store;
        el.acc = ACC;
        Object.defineProperty(el, 'devices', { get: () => [{ device: 771001, trust: 'undecided', fingerprint: FP, active: true, label: 'Laptop', profiles: [], lastActive: 0, verified: false, newFingerprint: '' }] });
        document.body.appendChild(el);
        await el.updateComplete;
        expect([...el.shadowRoot!.querySelectorAll('button')].map((b) => b.textContent!.trim())).toEqual(['Verify']);
        expect(el.shadowRoot!.querySelector('.why')!.textContent!.trim()).toBe('Your device Laptop is not verified and gets no encrypted messages.');
    });
});

describe('the trust list of our own devices', () => {
    it('gives an undecided device Verify and Decline: Verify starts the window, Decline refuses it, nothing trusts it', async () => {
        const { transport, store } = await setup();
        await list(transport, store, ownRows());
        const el = await mountList(store);
        const specs = menus(store);
        deviceRow(el, 771001).querySelector<HTMLButtonElement>('button.trust')!.click();
        expect(labels(specs.at(-1)!.items)).toEqual(['Verify', 'Decline']);
        specs.at(-1)!.items[0]!.run!();
        expect(transport.calls('verify', 'start').map(([a]) => a)).toEqual([{ acc: ACC, device: 771001 }]);
        specs.at(-1)!.items[1]!.run!();
        expect(transport.calls('omemo', 'trust').map(([a]) => a)).toEqual([{ acc: ACC, jid: ACC, device: 771001, state: 'untrusted' }]);
    });

    it('gives a verified device Decline alone, and a refused one Verify alone', async () => {
        const { transport, store } = await setup();
        await list(transport, store, ownRows({ trust: 'untrusted' }));
        const el = await mountList(store);
        const specs = menus(store);
        deviceRow(el, 771003).querySelector<HTMLButtonElement>('button.trust')!.click();
        expect(labels(specs.at(-1)!.items)).toEqual(['Decline']);
        deviceRow(el, 771001).querySelector<HTMLButtonElement>('button.trust')!.click();
        expect(labels(specs.at(-1)!.items)).toEqual(['Verify']);
    });

    it('offers the comparison of a verified device whose codes were never compared, once, and no other (libtacky 1.5)', async () => {
        const { transport, store } = await setup();
        const rows = ownRows().map((r) => ({ ...r, compared: r.device !== 771003 }));
        await list(transport, store, rows);
        const el = await mountList(store);
        const offers = () => [...el.shadowRoot!.querySelectorAll<HTMLElement>('.not-compared')];
        expect(offers()).toHaveLength(1);
        expect(deviceRow(el, 771003).contains(offers()[0]!)).toBe(true);
        expect(offers()[0]!.querySelector('.caption')!.textContent).toBe('For older messages, compare codes.');
        const specs = menus(store);
        deviceRow(el, 771003).querySelector<HTMLButtonElement>('button.trust')!.click();
        expect(labels(specs.at(-1)!.items)).toEqual(['Decline']);
        const go = offers()[0]!.querySelector<HTMLButtonElement>('button')!;
        expect(go.textContent!.trim()).toBe('Verify with emoji');
        go.click();
        expect(transport.calls('verify', 'start').map(([a]) => a)).toEqual([{ acc: ACC, device: 771003 }]);
        transport.event('omemo', 'TrustList', { acc: ACC, jid: ACC, trustList: rows.map((r) => ({ ...r, compared: true })) as never });
        await el.updateComplete;
        expect(offers()).toEqual([]);
    });

    it('offers none where libtacky does not say, nor of a contact’s', async () => {
        const { transport, store } = await setup();
        await list(transport, store, ownRows());
        expect((await mountList(store)).shadowRoot!.querySelector('.not-compared')).toBeNull();
        await list(transport, store, [{ device: 11, active: true, trust: 'trusted', verified: true, fingerprint: FP, compared: false }], PEER);
        expect((await mountList(store, PEER)).shadowRoot!.querySelector('.not-compared')).toBeNull();
    });

    it('keeps a contact’s menu: Verified, Accepted and Not trusted', async () => {
        const { transport, store } = await setup();
        await list(transport, store, [{ device: 11, active: true, trust: 'undecided', fingerprint: FP }], PEER);
        const el = await mountList(store, PEER);
        const specs = menus(store);
        deviceRow(el, 11).querySelector<HTMLButtonElement>('button.trust')!.click();
        expect(labels(specs.at(-1)!.items)).toEqual(['Verified', 'Accepted', 'Not trusted']);
        specs.at(-1)!.items[0]!.run!();
        expect(transport.calls('omemo', 'trust').map(([a]) => a)).toEqual([{ acc: ACC, jid: PEER, device: 11, state: 'trusted' }]);
    });

    it('offers Not trusted alone under Set all keys…', async () => {
        const { transport, store } = await setup();
        await list(transport, store, ownRows());
        const el = await mountList(store);
        const specs = menus(store);
        el.shadowRoot!.querySelector<HTMLButtonElement>('button.set-all')!.click();
        expect(labels(specs.at(-1)!.items)).toEqual(['Not trusted']);
    });

    it('gives a device whose key changed under it Verify, which pins the new key, and no Accept new key', async () => {
        const { transport, store } = await setup();
        const d = await list(transport, store, ownRows({ trust: 'compromised', new_fingerprint: NEW_FP }, { new_fingerprint: NEW_FP }));
        const el = await mountList(store);
        const specs = menus(store);
        // Compromised: its trust word a button all the same, Verify alone (compromised takes no refusal).
        const laptop = deviceRow(el, 771001);
        laptop.querySelector<HTMLButtonElement>('button.trust')!.click();
        expect(labels(specs.at(-1)!.items)).toEqual(['Verify']);
        expect(laptop.querySelector('.accept-key')).toBeNull();
        expect(laptop.querySelector('.new-key-text')!.textContent).toBe('This device now uses a new key. Verify it again.');
        laptop.querySelector<HTMLButtonElement>('button.verify-key')!.click();
        expect(transport.calls('verify', 'start').map(([a]) => a)).toEqual([{ acc: ACC, device: 771001 }]);
        // Verified, its new key waiting: Verify and Decline.
        deviceRow(el, 771003).querySelector<HTMLButtonElement>('button.trust')!.click();
        expect(labels(specs.at(-1)!.items)).toEqual(['Verify', 'Decline']);
        await d.acceptKey(771001, NEW_FP);
        expect(transport.calls('omemo', 'accept_identity')).toEqual([]);
        expect(transport.calls('omemo', 'trust')).toEqual([]);
    });
});

describe('our own devices in the list model', () => {
    it('sends no trust, blind or not, for a device of our own from any of its calls; a refusal still goes', async () => {
        const { transport, store } = await setup();
        const d = await list(transport, store, ownRows());
        d.setTrust(771001, 'trusted');
        d.setTrust(771001, 'trusted', true);
        d.setLevel(771001, 'verified');
        d.setLevel(771001, 'accepted');
        d.trustKey(FP, 'trusted');
        d.trustUnchecked([FP]);
        d.setAllLevel('accepted', d.rows);
        d.setAllTrust('trusted');
        expect(transport.calls('omemo', 'trust')).toEqual([]);
        d.setLevel(771001, 'untrusted');
        expect(transport.calls('omemo', 'trust').map(([a]) => a)).toEqual([{ acc: ACC, jid: ACC, device: 771001, state: 'untrusted' }]);
    });

    it('sends no trust for our own row in a room’s list, and a member’s still', async () => {
        const { transport, store } = await setup();
        const room = 'room@muc.another.im';
        const d = await list(
            transport,
            store,
            [
                { jid: ACC, device: 771001, active: true, trust: 'undecided', fingerprint: FP },
                { jid: PEER, device: 11, active: true, trust: 'undecided', fingerprint: FP2 },
            ],
            room,
        );
        d.trustKey(FP, 'trusted');
        d.trustUnchecked([FP, FP2]);
        expect(transport.calls('omemo', 'trust').map(([a]) => a)).toEqual([{ acc: ACC, jid: PEER, device: 11, state: 'trusted', blind: 1 }]);
    });

    it('takes no scanned code for our own devices on the key sheet', async () => {
        const { transport, store } = await setup();
        const d = await list(transport, store, ownRows());
        expect(verifyScanned(d, ACC, omemoQrUri(ACC, 771001, FP))).toBe(0);
        expect(transport.calls('omemo', 'trust')).toEqual([]);
    });
});

describe('the mock backend, as libtacky 1.3.11', () => {
    let rig: MockRig;
    afterEach(async () => {
        await rig.stop();
    });
    const acc = ACCOUNT;
    type Row = { device: number; trust: string; verified?: boolean; fingerprint?: string; new_fingerprint?: string };

    it('refuses a trust, blind or not, and a new key for a device of our own with OWN_VERIFY; a refusal and a contact go', async () => {
        rig = await mockRig();
        await expect(rig.refused('omemo', 'trust', { acc, jid: acc, device: 771001, state: 'trusted' })).resolves.toMatch(/OWN_VERIFY/);
        await expect(rig.refused('omemo', 'trust', { acc, jid: acc, device: 771001, state: 'trusted', blind: 1 })).resolves.toMatch(/OWN_VERIFY/);
        await expect(rig.refused('omemo', 'accept_identity', { acc, jid: acc, device: 771001, fingerprint: FP })).resolves.toMatch(/OWN_VERIFY/);
        await rig.call('omemo', 'trust', { acc, jid: acc, device: 771001, state: 'untrusted' });
        const own = await rig.call<Row[]>('omemo', 'trust_list', { acc, jid: acc });
        expect(own.find((r) => r.device === 771001)!.trust).toBe('untrusted');
        await rig.call('omemo', 'trust', { acc, jid: PEER, device: 993311, state: 'trusted', blind: 1 });
        const theirs = await rig.call<Row[]>('omemo', 'trust_list', { acc, jid: PEER });
        expect(theirs.find((r) => r.device === 993311)!.trust).toBe('trusted');
    });

    it('names a device of ours whose key changed among the undecided, and pins its new key at verify start, done trusted under it', async () => {
        rig = await mockRig();
        await rig.call('mock', 'ownKeyChanged', {});
        const told = rig.seen('verify', 'Undecided').at(-1) as { devices: Row[] };
        expect(told.devices.map((r) => [r.device, r.trust])).toEqual([[771001, 'compromised']]);
        const undecided = await rig.call<Row[]>('verify', 'undecided', { acc });
        expect(undecided.map((r) => r.device)).toEqual([771001]);
        const fresh = undecided[0]!.new_fingerprint!;
        const s = await rig.call<{ sid: string; state: string; fingerprint: string }>('verify', 'start', { acc, device: 771001 });
        expect(s.fingerprint).toBe(fresh);
        let own = await rig.call<Row[]>('omemo', 'trust_list', { acc, jid: acc });
        expect(own.find((r) => r.device === 771001)).toMatchObject({ trust: 'undecided', fingerprint: fresh, new_fingerprint: '' });
        await vi.waitFor(() => expect((rig.seen('verify', 'Session').at(-1) as { state: string }).state).toBe('ready'), WAIT);
        await rig.call('verify', 'confirm', { acc, sid: s.sid });
        await vi.waitFor(() => expect((rig.seen('verify', 'Session').at(-1) as { state: string }).state).toBe('done'), WAIT);
        own = await rig.call<Row[]>('omemo', 'trust_list', { acc, jid: acc });
        expect(own.find((r) => r.device === 771001)).toMatchObject({ trust: 'trusted', verified: true, fingerprint: fresh });
    });

    it('asks about the Qt device as a new device of ours', async () => {
        rig = await mockRig();
        await rig.call('mock', 'ownNewDevice', {});
        expect(rig.seen('omemo', 'NewDevice').map((e) => [e.jid, e.device, e.own])).toEqual([[acc, 771001, true]]);
    });
});

describe('the reminder', () => {
    it('keeps a device of ours whose key changed, as verify undecided names it', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        const v = ownVerify(store);
        backend.notify('mock', 'ownKeyChanged', {});
        await vi.waitFor(() => expect(v.devices(ACCOUNT).map((d) => [d.device, d.trust])).toEqual([[771001, 'compromised']]), WAIT);
        // Read again (as a trust event of the own JID does): still named.
        v.refresh(ACCOUNT);
        await new Promise((r) => setTimeout(r, 50));
        expect(v.devices(ACCOUNT).map((d) => d.device)).toEqual([771001]);
        await backend.stop();
    });
});
