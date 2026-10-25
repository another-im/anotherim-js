// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import type { OmemoDevice } from '../src/state/omemo.js';
import { incomingTrust, senderDevice, shieldTitle, shieldTrustWord, type DeviceList } from '../src/views/shield.js';
import '../src/views/message-row.js';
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
    it('refuses only a key the user refused or one whose identity changed; undecided is unchecked', () => {
        expect(incomingTrust('verified')).toBe('verified');
        expect(incomingTrust('untrusted')).toBe('refused');
        expect(incomingTrust('compromised')).toBe('refused');
        expect(incomingTrust('undecided')).toBe('unchecked');
        expect(incomingTrust('trusted')).toBe('unchecked');
        expect(incomingTrust('')).toBe('unchecked');
    });
});

describe('shieldTitle', () => {
    // The user, 2026-10-25: "maybe better 'another.im (Js) · Verified (OMEMO 2)' or 'key fprint/id · Blind trusted (Legacy OMEMO)'".
    it('says device, trust and version in one line', () => {
        expect(shieldTitle('another.im (Js)', shieldTrustWord('verified'), ['v2'])).toBe('another.im (Js) · Verified (OMEMO 2)');
        expect(shieldTitle('a1b2c3d4', shieldTrustWord('unchecked', 'trusted'), ['legacy'])).toBe('a1b2c3d4 · Trusted without checking (legacy OMEMO)');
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
