// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import type { OmemoDevice } from '../src/state/omemo.js';
import { senderDevice, type DeviceList } from '../src/views/shield.js';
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
    it('names a labelled device and its trust', () => {
        expect(senderDevice(row({ sender_fp: FP_PHONE }), theirs, null)).toBe('Reed phone · Verified');
    });

    it('names an unlabelled device by its id', () => {
        expect(senderDevice(row({ sender_fp: FP_BARE }), theirs, null)).toBe('Device 777 · Undecided');
    });

    it('says Unknown device and the fingerprint for a key no device holds, the fingerprint alone with no list read', () => {
        const groups = 'cccccccc 11111111 22222222 33333333 44444444 55555555 66666666 77777777';
        expect(senderDevice(row({ sender_fp: FP_OTHER }), theirs, null)).toBe(`Unknown device · ${groups}`);
        expect(senderDevice(row({ sender_fp: FP_OTHER }), list([]), null)).toBe(groups);
    });

    it('says This device for our own send from here, and our other device by its name', () => {
        const mine = list([device({ device: 9, fingerprint: FP_OTHER, label: 'Laptop' })]);
        expect(senderDevice(row({ is_outgoing: true }), theirs, mine)).toBe('This device');
        expect(senderDevice(row({ is_outgoing: true, sender_fp: FP_OTHER }), theirs, mine)).toBe('Laptop · Trusted, not verified');
        expect(senderDevice(row({ encryption: '' }), theirs, mine)).toBe('');
    });
});

describe('<aim-message-row> shield device line', () => {
    it('puts the device under the shield label in the title and in the tap', async () => {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = row({ sender_fp: FP_PHONE });
        el.senderTrust = 'verified';
        el.senderDevice = 'Reed phone · Verified';
        document.body.appendChild(el);
        await el.updateComplete;
        const button = el.shadowRoot!.querySelector<HTMLButtonElement>('button.omemo')!;
        expect(button.title).toBe('OMEMO 2 · keys verified\nReed phone · Verified');
        let told = '';
        el.addEventListener('explain', (e) => (told = (e as CustomEvent<{ text: string }>).detail.text));
        button.click();
        expect(told).toBe('OMEMO 2 · keys verified\nReed phone · Verified');
        el.remove();
    });
});
