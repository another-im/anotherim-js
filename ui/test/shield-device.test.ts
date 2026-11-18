// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import type { OmemoDevice } from '../src/state/omemo.js';
import { changedOnly, dangerWords, deviceTrust, incomingTrust, keyDanger, outgoingTrust, senderDevice, sentTo, shieldLabel, shieldTitle, shieldTrustWord, type DeviceList } from '../src/views/shield.js';
import '../src/views/message-row.js';
import '../src/views/chat-list.js';
import type { AimChatList } from '../src/views/chat-list.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { CHATS } from '../src/protocol/mock/fixtures.js';
import type { AimMessageRow } from '../src/views/message-row.js';

const FP_PHONE = 'aaaaaaaa11111111222222223333333344444444555555556666666677777777';
const FP_BARE = 'bbbbbbbb11111111222222223333333344444444555555556666666677777777';
const FP_OTHER = 'cccccccc11111111222222223333333344444444555555556666666677777777';

function device(over: Partial<OmemoDevice>): OmemoDevice {
    return { device: 1, trust: 'trusted', fingerprint: '', active: true, label: '', profiles: ['v2'], lastActive: 0, verified: false, newFingerprint: '', ...over };
}

function list(rows: OmemoDevice[]): DeviceList {
    return { rows, byFingerprint: (fp) => rows.find((d) => d.fingerprint === fp) };
}

function row(over: Partial<Message>): Message {
    return {
        timestamp: 1,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: 'hello' },
        encryption: 'omemo',
        omemo_profiles: ['v2'],
        ...over,
    };
}

const theirs = list([
    device({ device: 4242, fingerprint: FP_PHONE, label: 'Reed phone', verified: true }),
    device({ device: 777, fingerprint: FP_BARE, trust: 'undecided' }),
]);

describe('senderDevice', () => {
    it('names a labelled device', () => {
        expect(senderDevice(row({ sender_fp: FP_PHONE }), theirs, null)).toBe('Reed phone');
    });

    it('names an unlabelled device by its id', () => {
        expect(senderDevice(row({ sender_fp: FP_BARE }), theirs, null)).toBe('Device 777');
    });

    it('names a key no device holds, or any with no list read, by its short fingerprint', () => {
        expect(senderDevice(row({ sender_fp: FP_OTHER }), theirs, null)).toBe('cccccccc');
        expect(senderDevice(row({ sender_fp: FP_OTHER }), list([]), null)).toBe('cccccccc');
    });

    it('says This device for our own send from here, and our other device by its name', () => {
        const mine = list([device({ device: 9, fingerprint: FP_OTHER, label: 'Laptop' })]);
        expect(senderDevice(row({ is_outgoing: true }), theirs, mine)).toBe('This device');
        expect(senderDevice(row({ is_outgoing: true, sender_fp: FP_OTHER }), theirs, mine)).toBe('Laptop');
        expect(senderDevice(row({ encryption: '' }), theirs, mine)).toBe('');
    });
});

describe('incomingTrust', () => {
    it('refuses only a key the user refused or one whose identity changed; trusted is trusted; undecided is unchecked', () => {
        expect(incomingTrust('verified')).toBe('verified');
        expect(incomingTrust('untrusted')).toBe('refused');
        expect(incomingTrust('compromised')).toBe('refused');
        expect(incomingTrust('undecided')).toBe('unchecked');
        expect(incomingTrust('trusted')).toBe('trusted');
        expect(incomingTrust('')).toBe('unchecked');
    });
});

// Issue #69 (bmt, 0.7.18): "Changed key is labeled 'Sent from a key you refused'": a contact who reset OMEMO or
// reinstalled has a device libtacky marks compromised (its key changed), which nobody refused. The row stays red,
// but its line says the key changed, as the key list's "Compromised - key changed" does; "refused" is for untrusted.
describe('keyDanger', () => {
    it('says a changed key changed and a refused key was refused; nothing for any other', () => {
        expect(keyDanger('compromised')).toBe('changed');
        expect(keyDanger('untrusted')).toBe('refused');
        for (const d of ['verified', 'trusted', 'undecided', '']) expect(keyDanger(d)).toBe('');
        expect(dangerWords(keyDanger('compromised') as 'changed')).toBe('Sent from a device whose key changed');
        expect(dangerWords('refused')).toBe('Sent from a key you refused');
        expect(dangerWords('plain')).toBe('Not encrypted');
    });

    it("words the header's refused shield as a changed key only when no active device was refused", () => {
        const changed = device({ trust: 'compromised' });
        const refused = device({ device: 2, trust: 'untrusted' });
        expect(changedOnly([changed, device({ device: 3 })])).toBe(true);
        expect(changedOnly([changed, refused])).toBe(false);
        expect(changedOnly([refused])).toBe(false);
        expect(changedOnly([changed, { ...refused, active: false }])).toBe(true);
        expect(changedOnly([{ ...changed, active: false }])).toBe(false);
        expect(changedOnly([])).toBe(false);
        expect(shieldLabel('refused', ['v2'], true)).toBe('OMEMO 2 · a key that changed');
        expect(shieldLabel('refused', ['v2'])).toBe('OMEMO 2 · a key you refused');
    });
});

describe('deviceTrust', () => {
    it('is the one rule: verified, trusted by the user, no one decided, refused', () => {
        expect(deviceTrust(device({ trust: 'trusted', verified: true }))).toBe('verified');
        expect(deviceTrust(device({ trust: 'trusted', verified: false }))).toBe('trusted');
        expect(deviceTrust(device({ trust: 'undecided' }))).toBe('unchecked');
        expect(deviceTrust(device({ trust: 'untrusted' }))).toBe('refused');
        expect(deviceTrust(device({ trust: 'compromised' }))).toBe('refused');
    });
});

// The user, 2026-10-25: "mine shield is with warning... all theirs device trusted. all my devices are trusted".
describe('outgoingTrust', () => {
    const v = (dev: number, over: Partial<OmemoDevice> = {}) => device({ device: dev, fingerprint: `05${dev}`, trust: 'trusted', verified: true, ...over });

    it('picks the devices a send goes to as libtacky does: trusted, or undecided while blind trust decides for that JID', () => {
        const rows = [v(1), v(2, { trust: 'undecided', verified: false }), v(3, { trust: 'untrusted', verified: false }), v(4, { active: false }), v(5, { fingerprint: '' })];
        // A verified device of the JID ends blind trust for its undecided ones.
        expect(sentTo(rows, true).map((d) => d.device)).toEqual([1]);
        const blindOnly = [v(1, { verified: false, trust: 'undecided' }), v(2, { verified: false })];
        expect(sentTo(blindOnly, true).map((d) => d.device)).toEqual([1, 2]);
        expect(sentTo(blindOnly, false).map((d) => d.device)).toEqual([2]);
        // Per JID in a room's list; our own JID left to our own list.
        const room = [v(1, { jid: 'a@x' }), v(2, { jid: 'b@x', trust: 'undecided', verified: false }), v(3, { jid: 'me@x' })];
        expect(sentTo(room, true, 'me@x').map((d) => d.device)).toEqual([1, 2]);
    });

    it('is verified when every device it went to is, theirs and ours', () => {
        expect(outgoingTrust([v(1), v(2)], [v(3)], true)).toEqual({ trust: 'verified', weak: [] });
    });

    it('is trusted, never the "!", when the user trusted a device without verifying it', () => {
        expect(outgoingTrust([v(1), v(2, { verified: false })], [v(3)], true)).toEqual({ trust: 'trusted', weak: [] });
        expect(outgoingTrust([v(1)], [v(3, { verified: false })], true).trust).toBe('trusted');
    });

    it('is unchecked only for a device no one decided about that it went to, and names it, ours included', () => {
        const qt = v(3, { trust: 'undecided', verified: false });
        expect(outgoingTrust([v(1)], [qt], true)).toEqual({ trust: 'unchecked', weak: [qt] });
        // Blind trust off: the undecided device got nothing, so it is no warning.
        expect(outgoingTrust([v(1)], [qt], false)).toEqual({ trust: 'verified', weak: [] });
        // The device of ours that sent it is not one it went to.
        expect(outgoingTrust([v(1)], [qt], true, '', qt.fingerprint)).toEqual({ trust: 'verified', weak: [] });
        expect(outgoingTrust([], [], true)).toEqual({ trust: 'unchecked', weak: [] });
    });
});

describe('shieldTitle', () => {
    // The user, 2026-10-25: "maybe better 'another.im (Js) · Verified (OMEMO 2)' or 'key fprint/id · Blind trusted (Legacy OMEMO)'".
    it('says device, trust and version in one line', () => {
        expect(shieldTitle('another.im (Js)', shieldTrustWord('verified'), ['v2'])).toBe('another.im (Js) · Verified (OMEMO 2)');
        expect(shieldTitle('a1b2c3d4', shieldTrustWord('unchecked'), ['legacy'])).toBe('a1b2c3d4 · Trusted without checking (legacy OMEMO)');
        expect(shieldTitle('a1b2c3d4', shieldTrustWord('trusted', 'trusted'), ['legacy'])).toBe('a1b2c3d4 · Trusted, not verified (legacy OMEMO)');
        expect(shieldTitle('x', shieldTrustWord('unchecked', 'undecided'), ['v2', 'legacy'])).toBe('x · Undecided (OMEMO 2)');
        expect(shieldTitle('x', shieldTrustWord('refused', 'untrusted'), ['v2'])).toBe('x · Refused (OMEMO 2)');
        expect(shieldTitle('x', shieldTrustWord('refused', 'compromised'), [])).toBe('x · Compromised');
        expect(shieldTitle('', shieldTrustWord('verified'), ['v2'])).toBe('Verified (OMEMO 2)');
    });
});

describe('<aim-message-row> shield device line', () => {
    it('puts the device first in the title, and the key under it in the tap', async () => {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = row({ sender_fp: FP_PHONE });
        el.senderTrust = 'verified';
        el.senderDevice = 'Reed phone';
        document.body.appendChild(el);
        await el.updateComplete;
        const button = el.shadowRoot!.querySelector<HTMLButtonElement>('button.omemo')!;
        expect(button.getAttribute('aria-label')).toBe('Reed phone · Verified (OMEMO 2)');
        let told: { title: string; subtitle: string } | null = null;
        el.addEventListener('shield-menu', (e) => (told = (e as CustomEvent<{ title: string; subtitle: string }>).detail));
        button.click();
        expect(told).toMatchObject({
            title: 'Reed phone · Verified (OMEMO 2)',
            subtitle: 'aaaaaaaa 11111111 22222222 33333333 44444444 55555555 66666666 77777777 · OMEMO 2',
        });
        el.remove();
    });

    it('says for our own row the devices it went to, and the device it was sent from in the tap', async () => {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = row({ is_outgoing: true });
        el.senderTrust = 'verified';
        el.senderDevice = 'This device';
        document.body.appendChild(el);
        await el.updateComplete;
        const button = el.shadowRoot!.querySelector<HTMLButtonElement>('button.omemo')!;
        expect(button.getAttribute('aria-label')).toBe('Their devices · Verified (OMEMO 2)');
        let told: { title: string; subtitle: string } | null = null;
        el.addEventListener('shield-menu', (e) => (told = (e as CustomEvent<{ title: string; subtitle: string }>).detail));
        button.click();
        expect(told).toMatchObject({ title: 'Their devices · Verified (OMEMO 2)', subtitle: 'Sent from: This device · OMEMO 2' });
        el.remove();
    });
});

// R13 review APP-1: a row another device of the account handed over (history transfer, the relay) arrives as omemo with no
// sender_fp; this device read no key of it, so it wears the handed-over mark, never "Trusted without checking" nor "This device".
describe('a handed-over row', () => {
    it('has no device of its own', () => {
        const mine = list([device({ device: 9, fingerprint: FP_OTHER, label: 'Laptop' })]);
        expect(senderDevice(row({ transferred_from: 4242 }), theirs, mine)).toBe('');
        expect(senderDevice(row({ is_outgoing: true, transferred_from: 4242 }), theirs, mine)).toBe('');
    });

    for (const outgoing of [false, true]) {
        it(`wears the handed-over mark, no trust shield (${outgoing ? 'ours' : 'theirs'})`, async () => {
            const el = document.createElement('aim-message-row') as AimMessageRow;
            el.message = row({ is_outgoing: outgoing, sender_fp: '', transferred_from: 4242 });
            document.body.appendChild(el);
            await el.updateComplete;
            const root = el.shadowRoot!;
            expect(root.querySelector('button.omemo')).toBeNull();
            const mark = root.querySelector('.meta .handed')!;
            expect(mark.getAttribute('aria-label')).toBe('Handed over by your other device');
            expect(mark.querySelector('svg')!.getAttribute('data-trust')).toBe('handed');
            expect(root.querySelector('.shield--unchecked, .shield--trusted, .shield--verified')).toBeNull();
            expect(root.textContent).not.toContain('This device');
            // r13 AP-2: no shield menu either (a tap, a right click): its title is all there is to say.
            const menus: Event[] = [];
            el.addEventListener('shield-menu', (e) => menus.push(e));
            for (const type of ['click', 'contextmenu']) mark.dispatchEvent(new MouseEvent(type, { bubbles: true, composed: true }));
            expect(menus).toEqual([]);
            expect(mark.getAttribute('title')).toBe('Handed over by your other device');
            el.remove();
        });
    }

    // r13 AP-2: the chat list's preview of a handed-over row is its words alone: no shield, no "unverified".
    for (const encryption of ['omemo', 'mls'] as const) {
        it(`is previewed in the chat list as its text, with no trust word (${encryption})`, async () => {
            const el = document.createElement('aim-chat-list') as AimChatList;
            const peer = CHATS[2]!;
            el.chats = [{ ...peer, last_message: { ...row({ encryption, sender_fp: '', transferred_from: 4242 }), jid: peer.jid, from_jid: peer.jid, body: 'hello' } } as ChatEntry];
            document.body.appendChild(el);
            await el.updateComplete;
            const p = el.shadowRoot!.querySelector('.preview')!;
            expect(p.textContent!.replace(/\s+/g, ' ').trim()).toBe('hello');
            expect(p.querySelector('svg.shield')).toBeNull();
            expect(el.shadowRoot!.textContent).not.toMatch(/unverified|not verified|trusted/i);
            el.remove();
        });
    }
});
