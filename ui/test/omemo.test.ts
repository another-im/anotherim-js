// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { OmemoDevices, omemoDevices, wantsReview } from '../src/state/omemo.js';
import { Store } from '../src/state/store.js';
import { fingerprintGroups } from '../src/views/fingerprint.js';
import '../src/views/trust-list.js';
import type { AimTrustList } from '../src/views/trust-list.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'me@another.im';
const PEER = 'pavel@another.im';
const FP = '05a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f';

const ROWS = [
    { device: 4242, active: true, trust: 'trusted', fingerprint: FP },
    { device: 11, active: true, trust: 'undecided', fingerprint: FP },
    { device: 12, active: false, trust: 'trusted', fingerprint: FP },
    { device: 13, active: true, trust: 'compromised', fingerprint: FP },
];

async function setup() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    // `begin` wires the connected hooks the controller re-reads on.
    void store.begin();
    return { transport, store };
}

describe('OmemoDevices', () => {
    it('reads a contact\'s list and the account\'s blind trust, and nothing about this device', async () => {
        const { transport, store } = await setup();
        const d = new OmemoDevices(store, ACC, PEER);
        expect(transport.calls('omemo', 'trust_list')[0]![0]).toEqual({ acc: ACC, jid: PEER });
        expect(transport.calls('omemo', 'blind_trust')[0]![0]).toEqual({ acc: ACC });
        expect(transport.calls('omemo', 'own_fingerprint')).toHaveLength(0);
        expect(transport.calls('omemo', 'device_id')).toHaveLength(0);
        transport.answer('omemo', 'trust_list', ROWS);
        transport.answer('omemo', 'blind_trust', true);
        await flush();
        // By device id, not in the backend's order (which a trust change rewrites).
        expect(d.rows.map((r) => r.device)).toEqual([11, 12, 13, 4242]);
        expect(d.blindTrust).toBe(true);
        // The compromised one is not changeable, and the rest disagree.
        expect(d.settableCount).toBe(3);
        expect(d.commonTrust).toBe('');
    });

    it('for the account itself, reads this device and leaves it out of the list', async () => {
        const { transport, store } = await setup();
        const d = new OmemoDevices(store, ACC, ACC);
        transport.answer('omemo', 'trust_list', ROWS);
        await flush();
        // The list came first and still holds our own row.
        expect(d.rows).toHaveLength(4);
        transport.answer('omemo', 'own_fingerprint', FP);
        transport.answer('omemo', 'device_id', 4242);
        await flush();
        expect(d.ownFingerprint).toBe(FP);
        expect(d.rows.map((r) => r.device)).toEqual([11, 12, 13]);
    });

    it('takes this device from <IdentityReady> when the account had no identity yet', async () => {
        const { transport, store } = await setup();
        const d = new OmemoDevices(store, ACC, ACC);
        transport.answer('omemo', 'trust_list', ROWS);
        transport.answer('omemo', 'own_fingerprint', '');
        transport.answer('omemo', 'device_id', 0);
        await flush();
        expect(d.ownDevice).toBe(0);
        expect(d.ownFingerprint).toBe('');
        expect(d.rows).toHaveLength(4);
        // Another account's identity is not ours.
        transport.event('omemo', 'IdentityReady', { acc: 'other@another.im', device: 4242, fingerprint: FP });
        expect(d.ownDevice).toBe(0);
        transport.event('omemo', 'IdentityReady', { acc: ACC, device: 4242, fingerprint: FP });
        expect(d.ownDevice).toBe(4242);
        expect(d.ownFingerprint).toBe(FP);
        expect(d.rows.map((r) => r.device)).toEqual([11, 12, 13]);
        // A contact's controller ignores it.
        const peer = new OmemoDevices(store, ACC, PEER);
        transport.event('omemo', 'IdentityReady', { acc: ACC, device: 4242, fingerprint: FP });
        expect(peer.ownDevice).toBe(0);
    });

    it('carries each device\'s label, reads our own off the dropped row, and renames this device', async () => {
        const { transport, store } = await setup();
        const d = new OmemoDevices(store, ACC, ACC);
        transport.answer('omemo', 'trust_list', [
            { ...ROWS[0]!, label: 'Laptop' },
            { ...ROWS[1]!, label: 'Phone' },
            ROWS[2]!,
        ]);
        transport.answer('omemo', 'own_fingerprint', FP);
        transport.answer('omemo', 'device_id', 4242);
        await flush();
        expect(d.rows.map((r) => r.label)).toEqual(['Phone', '']);
        expect(d.ownLabelRaw).toBe('Laptop');
        expect(d.ownLabel).toBe('Laptop');
        // No published label: the client's name stands in.
        transport.event('omemo', 'TrustList', { acc: ACC, jid: ACC, trustList: [ROWS[0]!, ROWS[1]!] });
        expect(d.ownLabelRaw).toBe('');
        expect(d.ownLabel).toBe('another.im (Js)');
        // The rename is optimistic and goes out as a notify.
        d.setOwnLabel('  Desk ');
        expect(d.ownLabel).toBe('Desk');
        expect(transport.calls('omemo', 'set_device_label')[0]).toEqual([{ acc: ACC, label: 'Desk' }, undefined]);
    });

    it('sets trust per device as notifies, and "Set all" skips the ones already there', async () => {
        const { transport, store } = await setup();
        const d = new OmemoDevices(store, ACC, PEER);
        transport.answer('omemo', 'trust_list', ROWS);
        await flush();
        d.setTrust(11, 'untrusted');
        expect(transport.calls('omemo', 'trust')[0]).toEqual([
            { acc: ACC, jid: PEER, device: 11, state: 'untrusted' },
            undefined,
        ]);
        d.setAllTrust('trusted');
        expect(transport.calls('omemo', 'trust').slice(1).map(([a]) => a.device)).toEqual([11]);
    });

    it('takes a whole new list from <TrustList>, for this subject only', async () => {
        const { transport, store } = await setup();
        const d = new OmemoDevices(store, ACC, PEER);
        transport.event('omemo', 'TrustList', { acc: ACC, jid: 'other@x', trustList: ROWS });
        expect(d.rows).toHaveLength(0);
        transport.event('omemo', 'TrustList', { acc: ACC, jid: PEER, trustList: [ROWS[1]!] });
        expect(d.rows.map((r) => r.trust)).toEqual(['undecided']);
    });

    it('flips blind trust optimistically with value 1/0, and follows <BlindTrust>', async () => {
        const { transport, store } = await setup();
        const d = new OmemoDevices(store, ACC, ACC);
        d.setBlindTrust(true);
        expect(d.blindTrust).toBe(true);
        expect(transport.calls('omemo', 'set_blind_trust')[0]).toEqual([{ acc: ACC, value: 1 }, undefined]);
        transport.event('omemo', 'BlindTrust', { acc: ACC, value: false });
        expect(d.blindTrust).toBe(false);
        transport.event('omemo', 'BlindTrust', { acc: 'other@x', value: true });
        expect(d.blindTrust).toBe(false);
    });

    it('a blind-trust flip made while the read is out is not undone by its older answer', async () => {
        const { transport, store } = await setup();
        const d = new OmemoDevices(store, ACC, PEER);
        d.setBlindTrust(true);
        transport.answer('omemo', 'blind_trust', false);
        await flush();
        expect(d.blindTrust).toBe(true);
    });

    it('asks everything again when the account connects', async () => {
        const { transport, store } = await setup();
        omemoDevices(store, ACC, ACC);
        transport.event('conn', 'State', { acc: 'other@x', state: 'connected' });
        expect(transport.calls('omemo', 'trust_list')).toHaveLength(1);
        transport.answer('omemo', 'trust_list', []);
        transport.answer('omemo', 'device_id', 7);
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        expect(transport.calls('omemo', 'trust_list')).toHaveLength(2);
        expect(transport.calls('omemo', 'device_id')).toHaveLength(2);
        // One controller per pair, however many views ask.
        expect(omemoDevices(store, ACC, ACC)).toBe(omemoDevices(store, ACC, ACC));
    });
});

describe('fingerprints', () => {
    it('are shown in 8-hex groups, whatever spacing they came with', () => {
        expect(fingerprintGroups('05a1b2c3 d4e5f607\n18293a4b')).toEqual(['05a1b2c3', 'd4e5f607', '18293a4b']);
        expect(fingerprintGroups(FP)).toHaveLength(8);
    });
});

describe('<aim-trust-list>', () => {
    async function mounted(jid: string, own: boolean) {
        const { transport, store } = await setup();
        const el = document.createElement('aim-trust-list') as AimTrustList;
        el.store = store;
        el.acc = ACC;
        el.jid = jid;
        el.own = own;
        document.body.appendChild(el);
        await el.updateComplete;
        return { transport, store, el };
    }

    it('draws a trust button per device, "Compromised" for a pinned one, "Set all keys…" from two, the inactive under a fold', async () => {
        const { transport, el } = await mounted(PEER, false);
        transport.answer('omemo', 'trust_list', ROWS);
        await flush();
        await el.updateComplete;
        const root = el.shadowRoot!;
        // The device no list names is under "Inactive keys", folded.
        expect(root.querySelectorAll('.device')).toHaveLength(3);
        expect(root.querySelectorAll('.device button.trust')).toHaveLength(2);
        expect(root.querySelector('aim-trust-picker')).toBeNull();
        expect(root.querySelector('.trust.compromised')?.textContent).toContain('Key changed');
        expect(root.querySelector('.device[data-device="13"] button.trust')).toBeNull();
        expect(root.querySelector('.foot .set-all')?.textContent?.trim()).toBe('Set all keys…');
        expect(root.querySelector('.foot .clear-inactive')?.textContent?.trim()).toBe('Remove unused keys…');
        expect(root.querySelector('.own')).toBeFalsy();
        const fold = root.querySelector<HTMLButtonElement>('.fold')!;
        expect(fold.textContent?.trim()).toBe('Inactive keys');
        expect(fold.getAttribute('aria-expanded')).toBe('false');
        fold.click();
        await el.updateComplete;
        expect(fold.getAttribute('aria-expanded')).toBe('true');
        // Dimmed, its trust a plain word with no menu: a trusted key gone quiet is "Unused".
        const gone = root.querySelector<HTMLElement>('.inactive-devices .device[data-device="12"]')!;
        expect(gone.classList.contains('inactive')).toBe(true);
        expect(gone.querySelector('button.trust')).toBeNull();
        expect(gone.querySelector('.trust.plain')?.textContent?.trim()).toBe('Unused');
        expect(gone.querySelector('.shield svg[data-icon=schedule]')).not.toBeNull();
        el.remove();
    });

    it('a refused key gone quiet says "Not trusted", plainly', async () => {
        const { transport, el } = await mounted(PEER, false);
        transport.answer('omemo', 'trust_list', [{ device: 7, active: false, trust: 'untrusted', fingerprint: FP }]);
        await flush();
        await el.updateComplete;
        const root = el.shadowRoot!;
        root.querySelector<HTMLButtonElement>('.fold')!.click();
        await el.updateComplete;
        const row = root.querySelector<HTMLElement>('.device[data-device="7"]')!;
        expect(row.querySelector('.trust.plain.refused')?.textContent?.trim()).toBe('Not trusted');
        expect(row.querySelector('button.trust')).toBeNull();
        // One inactive key and no active: no Set all keys…, but Remove unused keys….
        expect(root.querySelector('.set-all')).toBeNull();
        expect(root.querySelector('.clear-inactive')).not.toBeNull();
    });

    it('the trust menu has Verified, Accepted and Not trusted, and each sends its trust', async () => {
        const { transport, store, el } = await mounted(PEER, false);
        transport.answer('omemo', 'trust_list', ROWS);
        await flush();
        await el.updateComplete;
        // The first active row with a menu: 11 (13 is compromised, 4242 comes after).
        const button = el.shadowRoot!.querySelector<HTMLButtonElement>('.device[data-device="11"] button.trust')!;
        expect(button.textContent?.trim()).toBe('Undecided');
        expect(button.classList.contains('undecided')).toBe(true);
        const pick = (label: string) => {
            button.click();
            const menu = store.ui.state.menu!;
            expect(menu.items.map((i) => [i.label, i.subtitle ?? ''])).toEqual([
                ['Verified', 'checked by you'],
                ['Accepted', 'trusted, not checked'],
                ['Not trusted', ''],
            ]);
            // Undecided ticks none: there is no "Undecided" to pick.
            expect(menu.items.map((i) => i.checked)).toEqual([false, false, false]);
            menu.items.find((i) => i.label === label)!.run();
            return transport.calls('omemo', 'trust').at(-1)![0];
        };
        expect(pick('Verified')).toEqual({ acc: ACC, jid: PEER, device: 11, state: 'trusted' });
        expect(pick('Accepted')).toEqual({ acc: ACC, jid: PEER, device: 11, state: 'trusted', blind: 1 });
        expect(pick('Not trusted')).toEqual({ acc: ACC, jid: PEER, device: 11, state: 'untrusted' });
        el.remove();
    });

    it('the menu ticks where a key stands and sends nothing for it', async () => {
        const { transport, store, el } = await mounted(PEER, false);
        transport.answer('omemo', 'trust_list', [
            { device: 1, active: true, trust: 'trusted', fingerprint: FP, verified: true },
            { device: 2, active: true, trust: 'trusted', fingerprint: FP, verified: false },
        ]);
        await flush();
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLButtonElement>('.device[data-device="2"] button.trust')!.click();
        const menu = store.ui.state.menu!;
        expect(menu.items.map((i) => i.checked)).toEqual([false, true, false]);
        menu.items[1]!.run();
        expect(transport.calls('omemo', 'trust')).toHaveLength(0);
        el.remove();
    });

    it('"Set all keys…" sets every active key not already there, through the same three entries', async () => {
        const { transport, store, el } = await mounted(PEER, false);
        transport.answer('omemo', 'trust_list', [
            { device: 1, active: true, trust: 'trusted', fingerprint: FP, verified: true },
            { device: 2, active: true, trust: 'undecided', fingerprint: FP },
            { device: 3, active: false, trust: 'undecided', fingerprint: FP },
            { device: 4, active: true, trust: 'compromised', fingerprint: FP },
        ]);
        await flush();
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLButtonElement>('.set-all')!.click();
        const menu = store.ui.state.menu!;
        expect(menu.items.map((i) => i.label)).toEqual(['Verified', 'Accepted', 'Not trusted']);
        // The keys disagree: nothing ticked.
        expect(menu.items.map((i) => i.checked)).toEqual([false, false, false]);
        // Asked first (audit 2026-11-02 U4-5): nothing goes out until the yes.
        menu.items[0]!.run();
        await flush();
        expect(store.ui.state.dialog).toMatchObject({ type: 'confirm', title: 'Set all keys to “Verified”?', confirm: 'Set' });
        expect(transport.calls('omemo', 'trust')).toHaveLength(0);
        (store.ui.state.dialog as { resolve: (ok: boolean) => void }).resolve(true);
        await flush();
        expect(transport.calls('omemo', 'trust').map(([a]) => a)).toEqual([{ acc: ACC, jid: PEER, device: 2, state: 'trusted' }]);
        menu.items[1]!.run();
        await flush();
        (store.ui.state.dialog as { resolve: (ok: boolean) => void }).resolve(true);
        await flush();
        expect(transport.calls('omemo', 'trust').slice(1).map(([a]) => a)).toEqual([
            { acc: ACC, jid: PEER, device: 1, state: 'trusted', blind: 1 },
            { acc: ACC, jid: PEER, device: 2, state: 'trusted', blind: 1 },
        ]);
        // A no sends nothing.
        menu.items[2]!.run();
        await flush();
        (store.ui.state.dialog as { resolve: (ok: boolean) => void }).resolve(false);
        await flush();
        expect(transport.calls('omemo', 'trust')).toHaveLength(3);
        el.remove();
    });

    it('"Set all keys…" leaves a key the user refused as it is unless its box is ticked (audit 2026-11-02 U4-5)', async () => {
        const { transport, store, el } = await mounted(PEER, false);
        transport.answer('omemo', 'trust_list', [
            { device: 1, active: true, trust: 'untrusted', fingerprint: FP },
            { device: 2, active: true, trust: 'undecided', fingerprint: FP },
        ]);
        await flush();
        await el.updateComplete;
        type Asked = { option?: { label: string; on: boolean }; resolve: (ok: boolean) => void };
        const setAll = async (box: boolean) => {
            el.shadowRoot!.querySelector<HTMLButtonElement>('.set-all')!.click();
            store.ui.state.menu!.items[0]!.run();
            await flush();
            const asked = store.ui.state.dialog as unknown as Asked;
            expect(asked.option).toMatchObject({ label: 'Also the key you marked Not trusted', on: false });
            asked.option!.on = box;
            asked.resolve(true);
            await flush();
        };
        await setAll(false);
        expect(transport.calls('omemo', 'trust').map(([a]) => a)).toEqual([{ acc: ACC, jid: PEER, device: 2, state: 'trusted' }]);
        await setAll(true);
        expect(transport.calls('omemo', 'trust').slice(1).map(([a]) => a)).toEqual([
            { acc: ACC, jid: PEER, device: 1, state: 'trusted' },
            { acc: ACC, jid: PEER, device: 2, state: 'trusted' },
        ]);
        el.remove();
    });

    it('"Set all keys…" sets only the keys the question was asked about, as they were then', async () => {
        const { transport, store, el } = await mounted(PEER, false);
        const FP2 = FP.replace('05', '06');
        const row = (device: number, trust: string, fingerprint = FP) => ({ device, active: true, trust, fingerprint });
        transport.answer('omemo', 'trust_list', [row(1, 'undecided'), row(2, 'untrusted'), row(3, 'undecided')]);
        await flush();
        await el.updateComplete;
        type Asked = { option?: { label: string; on: boolean }; resolve: (ok: boolean) => void };
        const setAll = async (box: boolean, meanwhile: ReturnType<typeof row>[]) => {
            el.shadowRoot!.querySelector<HTMLButtonElement>('.set-all')!.click();
            store.ui.state.menu!.items[0]!.run();
            await flush();
            const asked = store.ui.state.dialog as unknown as Asked;
            expect(asked.option).toMatchObject({ label: 'Also the key you marked Not trusted' });
            transport.event('omemo', 'TrustList', { acc: ACC, jid: PEER, trustList: meanwhile });
            asked.option!.on = box;
            asked.resolve(true);
            await flush();
        };
        // While the question is up a new device comes and 3's key changes: neither is set.
        await setAll(false, [row(1, 'undecided'), row(2, 'untrusted'), row(3, 'undecided', FP2), row(4, 'undecided')]);
        expect(transport.calls('omemo', 'trust').map(([a]) => a)).toEqual([{ acc: ACC, jid: PEER, device: 1, state: 'trusted' }]);
        // The refused key goes with the box, counted from the keys asked about; 5 came later.
        await setAll(true, [row(1, 'undecided'), row(2, 'untrusted'), row(3, 'undecided', FP2), row(4, 'undecided'), row(5, 'undecided')]);
        expect(transport.calls('omemo', 'trust').slice(1).map(([a]) => a)).toEqual([
            { acc: ACC, jid: PEER, device: 1, state: 'trusted' },
            { acc: ACC, jid: PEER, device: 2, state: 'trusted' },
            { acc: ACC, jid: PEER, device: 3, state: 'trusted' },
            { acc: ACC, jid: PEER, device: 4, state: 'trusted' },
        ]);
        el.remove();
    });

    it('for the account itself, shows this device apart with the blind-trust switch', async () => {
        const { transport, el } = await mounted(ACC, true);
        transport.answer('omemo', 'trust_list', ROWS);
        transport.answer('omemo', 'blind_trust', false);
        transport.answer('omemo', 'own_fingerprint', FP);
        transport.answer('omemo', 'device_id', 4242);
        await flush();
        await el.updateComplete;
        const root = el.shadowRoot!;
        const mine = root.querySelector<HTMLElement & { note: string }>('.own aim-fingerprint')!;
        expect(mine.note).toBe('this device');
        // Our inactive device under the fold; Remove unused keys… for it.
        expect(root.querySelectorAll('.device')).toHaveLength(2);
        expect(root.querySelector('.fold')).not.toBeNull();
        expect(root.querySelector('.clear-inactive')).toBeTruthy();
        // The toggle row (settings-rows.ts), as the contact's modern-only switch is drawn.
        const box = root.querySelector<HTMLButtonElement>('.row.toggle .switch.blind-trust')!;
        expect(box.getAttribute('aria-checked')).toBe('false');
        const row = () => root.querySelector('.row.toggle .switch.blind-trust')!.closest('.row')!.textContent;
        expect(row()).toContain('Off: new devices may miss messages');
        box.click();
        expect(transport.calls('omemo', 'set_blind_trust').at(-1)![0]).toEqual({ acc: ACC, value: 1 });
        // On, its line about off goes (issue #261).
        await flush();
        await el.updateComplete;
        expect(row()).not.toContain('Off:');
        el.remove();
    });

    it('clears our inactive devices only after a destructive confirm, with omemo forget_inactive', async () => {
        const { transport, el, store } = await mounted(ACC, true);
        transport.answer('omemo', 'trust_list', ROWS);
        transport.answer('omemo', 'device_id', 4242);
        await flush();
        await el.updateComplete;
        const asked: Array<{ danger?: boolean; safeFocus?: boolean }> = [];
        let answer = false;
        store.ui.confirm = async (o) => (asked.push(o), answer);
        el.shadowRoot!.querySelector<HTMLButtonElement>('.clear-inactive')!.click();
        await flush();
        expect(transport.calls('omemo', 'forget_inactive')).toHaveLength(0);
        answer = true;
        el.shadowRoot!.querySelector<HTMLButtonElement>('.clear-inactive')!.click();
        await flush();
        expect(asked.every((o) => o.danger && o.safeFocus)).toBe(true);
        expect(transport.calls('omemo', 'forget_inactive')[0]![0]).toEqual({ acc: ACC, jid: ACC });
        el.remove();
    });

    it('tells a key the user verified from one trusted blindly', async () => {
        const { transport, el } = await mounted(PEER, false);
        transport.answer('omemo', 'trust_list', [
            { device: 1, active: true, trust: 'trusted', fingerprint: FP, verified: true },
            { device: 2, active: true, trust: 'trusted', fingerprint: FP, verified: false },
        ]);
        await flush();
        await el.updateComplete;
        const states = [...el.shadowRoot!.querySelectorAll('.device .trust')].map((n) => n.textContent?.trim());
        expect(states).toEqual(['Verified', 'Accepted']);
        expect(el.shadowRoot!.querySelector('.device[data-device="1"] .trust.verified svg[data-icon=shieldCheck]')).not.toBeNull();
        expect(el.shadowRoot!.querySelector('.device[data-device="2"] .trust.accepted svg[data-icon=shield]')).not.toBeNull();
        expect(el.shadowRoot!.querySelectorAll('.device.blind')).toHaveLength(1);
        el.remove();
    });

    it('copies a fingerprint with spaces, as Fingerprint.qml does', async () => {
        const { transport, el, store } = await mounted(PEER, false);
        transport.answer('omemo', 'trust_list', [ROWS[1]!]);
        await flush();
        await el.updateComplete;
        const copied: string[] = [];
        store.ui.copy = async (text: string) => void copied.push(text);
        const fp = el.shadowRoot!.querySelector('aim-fingerprint')!;
        await (fp as HTMLElement & { updateComplete: Promise<unknown> }).updateComplete;
        fp.shadowRoot!.querySelector('button')!.click();
        expect(copied).toEqual([fingerprintGroups(FP).join(' ')]);
        el.remove();
    });
});

describe('<aim-trust-list> device names', () => {
    async function mounted(jid: string, own: boolean) {
        const { transport, store } = await setup();
        const el = document.createElement('aim-trust-list') as AimTrustList;
        el.store = store;
        el.acc = ACC;
        el.jid = jid;
        el.own = own;
        document.body.appendChild(el);
        await el.updateComplete;
        return { transport, store, el };
    }

    it('names each device before its key, says "Unnamed device" for one without a label, and shows the id', async () => {
        const { transport, el } = await mounted(PEER, false);
        transport.answer('omemo', 'trust_list', [{ ...ROWS[1]!, label: 'Phone' }, { ...ROWS[2]!, active: true }]);
        await flush();
        await el.updateComplete;
        const names = [...el.shadowRoot!.querySelectorAll('.device .name .label')].map((n) => n.textContent?.trim());
        expect(names).toEqual(['Phone', 'Unnamed device']);
        const ids = [...el.shadowRoot!.querySelectorAll('.device .name .id')].map((n) => n.textContent?.trim());
        expect(ids).toEqual(['#11', '#12']);
    });

    it('offers this device a name field with Rename that calls omemo set_device_label', async () => {
        const { transport, el } = await mounted(ACC, true);
        transport.answer('omemo', 'trust_list', [{ ...ROWS[0]!, label: '' }, ROWS[1]!]);
        transport.answer('omemo', 'own_fingerprint', FP);
        transport.answer('omemo', 'device_id', 4242);
        await flush();
        await el.updateComplete;
        const input = el.shadowRoot!.querySelector('input.own-label') as HTMLInputElement;
        expect(input.value).toBe('another.im (Js)');
        input.value = 'Desk';
        (el.shadowRoot!.querySelector('form.own-name') as HTMLFormElement).requestSubmit();
        await el.updateComplete;
        expect(transport.calls('omemo', 'set_device_label')[0]).toEqual([{ acc: ACC, label: 'Desk' }, undefined]);
        expect((el.shadowRoot!.querySelector('input.own-label') as HTMLInputElement).value).toBe('Desk');
    });
});

describe('a device whose key has not arrived', () => {
    // A device on a list whose bundle never came shows no fingerprint. The
    // backend keeps a choice made for it ahead of its key in memory alone
    // (not saved, not in trust_list, applied only if the bundle comes) and
    // records a Trust as that key verified: a key nobody was shown (the
    // user, 2026-10-16: "Why I can mark last device ... as verified?", then
    // "I can't press Don't trust"). So it offers nothing until its key is in.
    const KEYLESS = [
        { device: 21, active: true, trust: 'trusted', fingerprint: FP },
        { device: 5, active: true, trust: 'undecided', fingerprint: '' },
        { device: 33, active: true, trust: 'trusted', fingerprint: FP },
    ];

    it('takes no choice, from its own row nor from Set all, and does not count for Set all', async () => {
        const { transport, store } = await setup();
        const d = new OmemoDevices(store, ACC, PEER);
        transport.answer('omemo', 'trust_list', KEYLESS);
        await flush();
        d.setTrust(5, 'trusted');
        d.setTrust(5, 'untrusted');
        d.setAllTrust('trusted');
        expect(transport.calls('omemo', 'trust')).toHaveLength(0);
        d.setAllTrust('untrusted');
        expect(transport.calls('omemo', 'trust').map((c) => (c[0] as { device: number }).device)).toEqual([21, 33]);
        expect(d.settableCount).toBe(2);
        expect(d.commonTrust).toBe('trusted');
    });

    it('is not a key to review until its key arrives, and is one then', async () => {
        const { transport, store } = await setup();
        const d = new OmemoDevices(store, ACC, PEER);
        transport.answer('omemo', 'trust_list', KEYLESS);
        await flush();
        // 21 and 33 trusted, 5 undecided without a key: nothing to review.
        expect(wantsReview(d.rows)).toBe(false);
        transport.event('omemo', 'TrustList', {
            acc: ACC,
            jid: PEER,
            trustList: KEYLESS.map((r) => (r.device === 5 ? { ...r, fingerprint: FP } : r)),
        });
        expect(wantsReview(d.rows)).toBe(true);
        expect(d.settableCount).toBe(3);
    });

    it('draws no picker, and says why in place of the fingerprint', async () => {
        const { transport, store } = await setup();
        const el = document.createElement('aim-trust-list') as AimTrustList;
        el.store = store;
        el.acc = ACC;
        el.jid = PEER;
        document.body.appendChild(el);
        await el.updateComplete;
        transport.answer('omemo', 'trust_list', KEYLESS);
        await flush();
        await el.updateComplete;
        const rows = [...el.shadowRoot!.querySelectorAll<HTMLElement>('.device')];
        const keyless = rows.find((r) => r.textContent!.includes('#5'))!;
        expect(keyless.querySelector('aim-fingerprint')).toBeNull();
        expect(keyless.querySelector('button.trust')).toBeNull();
        expect(keyless.querySelector('.trust.plain')).not.toBeNull();
        expect(keyless.querySelector('.no-key')?.textContent).toContain('Its key has not arrived yet');
        // A row with its key is drawn as ever.
        expect(rows.find((r) => r.textContent!.includes('#21'))!.querySelector('button.trust')).not.toBeNull();
        el.remove();
    });
});

describe('the order of the devices', () => {
    it('stays by device id whatever order the backend lists them in, so a row does not move as its trust is set', async () => {
        const { transport, store } = await setup();
        const d = new OmemoDevices(store, ACC, PEER);
        transport.answer('omemo', 'trust_list', [
            { device: 30, active: true, trust: 'trusted', fingerprint: FP },
            { device: 10, active: true, trust: 'undecided', fingerprint: FP },
            { device: 20, active: true, trust: 'undecided', fingerprint: FP },
        ]);
        await flush();
        expect(d.rows.map((r) => r.device)).toEqual([10, 20, 30]);
        // 20 trusted: the backend now lists it among the decided ones, first.
        transport.event('omemo', 'TrustList', {
            acc: ACC,
            jid: PEER,
            trustList: [
                { device: 20, active: true, trust: 'trusted', fingerprint: FP },
                { device: 30, active: true, trust: 'trusted', fingerprint: FP },
                { device: 10, active: true, trust: 'undecided', fingerprint: FP },
            ],
        });
        expect(d.rows.map((r) => r.device)).toEqual([10, 20, 30]);
        expect(d.rows[1]!.trust).toBe('trusted');
    });
});

describe('OmemoChat mode after a change on another device', () => {
    it('reads the mode again on <ChatState>, keeping what it showed until the answer', async () => {
        const { omemoChats } = await import('../src/state/omemo-chat.js');
        const { transport, store } = await setup();
        const oc = omemoChats(store);
        expect(oc.mode(ACC, PEER)).toBeNull();
        transport.answer('omemo', 'mode', 'legacy');
        await flush();
        expect(oc.mode(ACC, PEER)).toBe('legacy');
        expect(transport.calls('omemo', 'mode')).toHaveLength(1);
        // Another device chose modern: libtacky applies the list and says <ChatState>, which carries no mode.
        transport.event('omemo', 'ChatState', { acc: ACC, jid: PEER, state: { enabled: 1, reason: 'explicit' } });
        expect(transport.calls('omemo', 'mode')).toHaveLength(2);
        expect(oc.mode(ACC, PEER)).toBe('legacy');
        transport.answer('omemo', 'mode', 'modern');
        await flush();
        expect(oc.mode(ACC, PEER)).toBe('modern');
        // A chat whose mode was never asked for is not read for it.
        transport.event('omemo', 'ChatState', { acc: ACC, jid: 'nobody@another.im', state: { enabled: 1, reason: 'default' } });
        expect(transport.calls('omemo', 'mode')).toHaveLength(2);
    });
});
