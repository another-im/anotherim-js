// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { OmemoDevices, TrustChoice } from '../src/state/omemo.js';
import { omemoQrUri, parseOmemoQr, verifyScanned } from '../src/views/verify-keys.js';
import { shieldFor, trustWord } from '../src/views/trust-list.js';

/** The slice of OmemoDevices the verifier reads and writes. */
function devices(rows: Array<{ device: number; trust: string; fingerprint: string; active?: boolean }>) {
    const set: Array<[number, TrustChoice]> = [];
    const d = {
        rows: rows.map((r) => ({ label: '', active: true, ...r })),
        setTrust: (device: number, trust: TrustChoice) => set.push([device, trust]),
    } as unknown as OmemoDevices;
    return { d, set };
}

const FP = '05 1b2c3d4e 5f607182 93a4b5c6 d7e8f901 12233445 56677889 9aabbccd';

describe('the OMEMO code', () => {
    it("is an XMPP URI naming the account and this device's key, the way Conversations writes it", () => {
        expect(omemoQrUri('ann@another.im', 42, FP)).toBe(
            'xmpp:ann@another.im?omemo-sid-42=051b2c3d4e5f60718293a4b5c6d7e8f90112233445566778899aabbccd',
        );
    });

    it('reads a code with several keys, the JID lowercased and bare', () => {
        const p = parseOmemoQr('xmpp:Romeo@Montague.lit/phone?omemo-sid-1=AABB;omemo-sid-2=cc%20dd;name=Romeo')!;
        expect(p.jid).toBe('romeo@montague.lit');
        expect([...p.keys]).toEqual([
            [1, 'aabb'],
            [2, 'ccdd'],
        ]);
    });

    it('is nothing for a link without keys, or not an xmpp: link at all', () => {
        expect(parseOmemoQr('xmpp:romeo@montague.lit?join')).toBeNull();
        expect(parseOmemoQr('https://example.com')).toBeNull();
    });

    it('trusts the devices whose keys the code names, and only those', () => {
        const { d, set } = devices([
            { device: 1, trust: 'undecided', fingerprint: 'aa bb' },
            { device: 2, trust: 'untrusted', fingerprint: 'ccdd' },
            { device: 3, trust: 'undecided', fingerprint: 'eeff' },
            { device: 4, trust: 'trusted', fingerprint: '1122' },
        ]);
        const n = verifyScanned(d, 'romeo@montague.lit', 'xmpp:romeo@montague.lit?omemo-sid-1=AABB;omemo-sid-2=ccdd;omemo-sid-3=0000;omemo-sid-4=1122');
        expect(n).toBe(3); // 1, 2 and the already-trusted 4; 3's key differs
        expect(set).toEqual([
            [1, 'trusted'],
            [2, 'trusted'],
        ]);
    });

    it("refuses somebody else's code, and leaves a compromised device alone", () => {
        const { d, set } = devices([{ device: 1, trust: 'compromised', fingerprint: 'aabb' }]);
        expect(verifyScanned(d, 'romeo@montague.lit', 'xmpp:juliet@capulet.lit?omemo-sid-1=aabb')).toBe(-1);
        expect(verifyScanned(d, 'romeo@montague.lit', 'xmpp:romeo@montague.lit?omemo-sid-1=aabb')).toBe(0);
        expect(set).toEqual([]);
    });
});

describe('the trust shields', () => {
    it('are green, yellow and red, the broken one for a changed key', () => {
        expect(shieldFor('trusted')).toBe('shieldCheck');
        expect(shieldFor('undecided')).toBe('shieldQuestion');
        expect(shieldFor('untrusted')).toBe('shieldCross');
        expect(shieldFor('compromised')).toBe('shieldCross');
        expect(trustWord('trusted')).toBe('Verified');
        // A key trusted blindly: the plain shield, and says so.
        expect(shieldFor('trusted', false)).toBe('shield');
        expect(trustWord('trusted', false)).toBe('Trusted, not verified');
        expect(trustWord('compromised')).toContain('Compromised');
    });
});
