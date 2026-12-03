import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mockRig, type MockRig } from './mock-cov-helpers.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';

/*
 * OMEMO trust on the mock (protocol/mock/omemo.ts) as the device lists,
 * the key pages and the new-device prompt drive it: renaming this device,
 * verdicts, wiping another device, clearing inactive ones, the prompt's
 * pull, and the chat's OMEMO mode.
 */

const acc = ACCOUNT;
const PAVEL = 'pavel@another.im';
const OWN = 4242;

let rig: MockRig;
beforeEach(async () => {
    rig = await mockRig();
});
afterEach(async () => {
    await rig.stop();
});

type Row = { device: number; trust: string; verified?: boolean; label?: string; active: boolean };
const lastList = () => rig.seen('omemo', 'TrustList').at(-1) as { acc: string; jid: string; trustList: Row[] } | undefined;

describe('this device and the account\'s others', () => {
    it('renames this device, the account\'s list sent back with the new label', async () => {
        await expect(rig.call('omemo', 'set_device_label', { acc, label: 'Desk' })).resolves.toBeNull();
        const list = lastList()!;
        expect(list.jid).toBe(acc);
        expect(list.trustList.find((r) => r.device === OWN)!.label).toBe('Desk');
        await rig.call('omemo', 'set_device_label', { acc });
        expect(lastList()!.trustList.find((r) => r.device === OWN)!.label).toBe('');
    });

    it('wipes another device of ours, and refuses this one or one it does not know', async () => {
        await expect(rig.call('omemo', 'wipe_own_device', { acc, device: 771001 })).resolves.toEqual({
            ok: true,
            renewed: false,
            device: OWN,
            results: [{ device: 771001, profile: 'legacy', list: 'removed', bundle: 'deleted' }],
        });
        expect(lastList()!.trustList.map((r) => r.device)).toEqual([OWN, 771003, 771002]);
        await expect(rig.refused('omemo', 'wipe_own_device', { acc, device: OWN })).resolves.toBe('this device is renewed, not wiped, from here');
        await expect(rig.refused('omemo', 'wipe_own_device', { acc, device: 1 })).resolves.toBe('no device 1 on our lists');
    });

    it('clears the account\'s inactive devices, keeping this one, and a contact\'s', async () => {
        await expect(rig.call('omemo', 'forget_inactive', { acc, jid: acc })).resolves.toBe(1);
        expect(lastList()!.trustList.map((r) => r.device)).toEqual([OWN, 771001, 771003]);
        await expect(rig.call('omemo', 'forget_inactive', { acc, jid: PAVEL })).resolves.toBe(1);
        expect(lastList()).toMatchObject({ jid: PAVEL });
        expect(lastList()!.trustList.every((r) => r.active)).toBe(true);
        await expect(rig.call('omemo', 'forget_inactive', { acc, jid: PAVEL })).resolves.toBe(0);
    });
});

describe('verdicts', () => {
    it('trusts a key as verified, blind as not, and undoes verification with any other verdict', async () => {
        await rig.tell('omemo', 'trust', { acc, jid: PAVEL, device: 993311, state: 'trusted' });
        expect(lastList()!.trustList.find((r) => r.device === 993311)).toMatchObject({ trust: 'trusted', verified: true });
        await rig.tell('omemo', 'trust', { acc, jid: PAVEL, device: 993311, state: 'untrusted' });
        expect(lastList()!.trustList.find((r) => r.device === 993311)).toMatchObject({ trust: 'untrusted', verified: false });
        await rig.tell('omemo', 'trust', { acc, jid: PAVEL, device: 993311, state: 'trusted', blind: '1' });
        expect(lastList()!.trustList.find((r) => r.device === 993311)).toMatchObject({ trust: 'trusted', verified: false });
    });

    it('leaves a compromised key and an unknown device as they are, telling nothing', async () => {
        await rig.call('omemo', 'trust', { acc, jid: PAVEL, device: 550033, state: 'trusted' });
        await rig.call('omemo', 'trust', { acc, jid: PAVEL, device: 1, state: 'trusted' });
        expect(rig.seen('omemo', 'TrustList')).toEqual([]);
        const list = await rig.call<Row[]>('omemo', 'trust_list', { acc, jid: PAVEL });
        expect(list.find((r) => r.device === 550033)!.trust).toBe('compromised');
    });

    it('refuses a verdict it does not know, and blind with anything but trusted', async () => {
        await expect(rig.refused('omemo', 'trust', { acc, jid: PAVEL, device: 993311, state: 'maybe' })).resolves.toBe('bad trust state "maybe"');
        await expect(rig.refused('omemo', 'trust', { acc, jid: PAVEL, device: 993311, state: 'untrusted', blind: true })).resolves.toBe(
            '-blind 1 goes with -state trusted alone',
        );
    });
});

describe('the new-device prompt\'s pull', () => {
    type New = { jid: string; device: number; own: boolean; profiles: string[] };
    const news = () => rig.seen('omemo', 'NewDevice') as unknown as New[];

    it('tells nothing under blind trust for a JID none of whose keys is verified', async () => {
        await expect(rig.call('omemo', 'pull', { acc, event: 'NewDevice' })).resolves.toBe('');
        expect(news()).toEqual([]);
    });

    it('tells the undecided active devices of every list read once blind trust is off, our own included', async () => {
        await rig.call('omemo', 'set_blind_trust', { acc, value: 0 });
        await rig.call('omemo', 'trust_list', { acc, jid: PAVEL });
        await rig.call('omemo', 'pull', { acc, event: 'NewDevice' });
        expect(news().map((n) => [n.jid, n.device, n.own])).toEqual([
            [PAVEL, 993311, false],
            [acc, 771001, true],
        ]);
        expect(news()[1]!.profiles).toEqual(['v2', 'legacy']);
    });

    it('tells a verified JID\'s undecided devices under blind trust too, and only the JID asked for', async () => {
        await rig.call('omemo', 'trust_list', { acc, jid: PAVEL });
        await rig.call('omemo', 'trust_list', { acc, jid: 'mira@example.org' });
        await rig.call('omemo', 'pull', { acc, event: 'NewDevice', jid: PAVEL });
        expect(news().map((n) => [n.jid, n.device])).toEqual([[PAVEL, 993311]]);
    });

    it('answers other pulls with nothing', async () => {
        await rig.call('omemo', 'set_blind_trust', { acc, value: false });
        await expect(rig.call('omemo', 'pull', { acc, event: 'TrustList' })).resolves.toBe('');
        expect(news()).toEqual([]);
    });
});

describe('the chat\'s OMEMO mode', () => {
    it('is auto until chosen, kept per chat and per room under its bare JID, and refuses other modes', async () => {
        await expect(rig.call('omemo', 'mode', { acc, jid: PAVEL })).resolves.toBe('auto');
        await expect(rig.call('omemo', 'set_mode', { acc, jid: 'tacky@conference.another.im?join', mode: 'legacy' })).resolves.toBe('');
        await expect(rig.call('omemo', 'mode', { acc, jid: 'tacky@conference.another.im' })).resolves.toBe('legacy');
        await rig.call('omemo', 'set_mode', { acc, jid: PAVEL, mode: 'modern' });
        await expect(rig.call('omemo', 'mode', { acc, jid: PAVEL })).resolves.toBe('modern');
        await expect(rig.refused('omemo', 'set_mode', { acc, jid: PAVEL, mode: 'v3' })).resolves.toBe('-mode must be legacy, modern, pq or auto, not "v3"');
    });
});
