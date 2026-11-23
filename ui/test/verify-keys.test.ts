// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import type { AimVerifyKeys } from '../src/views/verify-keys.js';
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
        // An escaped ; or = belongs to its value, never splits the code (RFC 5122).
        expect([...parseOmemoQr('xmpp:romeo@montague.lit?name=a%3Bomemo-sid-9%3Dff;omemo-sid-1=aabb')!.keys]).toEqual([[1, 'aabb']]);
        expect(parseOmemoQr('https://example.com')).toBeNull();
    });

    it('is nothing, not an exception, for a code with a broken escape', () => {
        expect(parseOmemoQr('xmpp:romeo%zz@montague.lit?omemo-sid-1=aabb')).toBeNull();
        // A broken part is skipped; the good one still counts.
        expect([...parseOmemoQr('xmpp:romeo@montague.lit?omemo-sid-1=aa%;omemo-sid-2=ccdd')!.keys]).toEqual([[2, 'ccdd']]);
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
        expect(trustWord('trusted', false)).toBe('Accepted');
        expect(trustWord('compromised')).toContain('Compromised');
    });
});

describe('the camera', () => {
    afterEach(() => {
        delete (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector;
        document.body.replaceChildren();
    });

    it('drops a stream that opened after the sheet stopped and started again, and keeps the newer one', async () => {
        (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector = class {
            detect = async () => [];
        };
        const opens: Array<{ resolve: (s: MediaStream) => void; stop: ReturnType<typeof vi.fn> }> = [];
        const getUserMedia = vi.fn(
            () =>
                new Promise<MediaStream>((resolve) => {
                    opens.push({ resolve, stop: vi.fn() });
                }),
        );
        Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true });
        const stream = (stop: () => void) => Object.assign(new MediaStream(), { getTracks: () => [{ stop }] }) as unknown as MediaStream;
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        const el = document.createElement('aim-verify-keys') as AimVerifyKeys;
        el.store = store;
        el.acc = 'ann@another.im';
        el.jid = 'pavel@another.im';
        document.body.appendChild(el);
        el.remove();
        document.body.appendChild(el);
        expect(opens).toHaveLength(2);
        opens[0]!.resolve(stream(opens[0]!.stop));
        opens[1]!.resolve(stream(opens[1]!.stop));
        await new Promise((r) => setTimeout(r, 10));
        expect(opens[0]!.stop).toHaveBeenCalled();
        expect(opens[1]!.stop).not.toHaveBeenCalled();
        el.remove();
        expect(opens[1]!.stop).toHaveBeenCalled();
        await backend.stop();
    });
});
