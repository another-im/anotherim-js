// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import type { AimVerifyKeys } from '../src/views/verify-keys.js';
import type { OmemoDevices, TrustChoice } from '../src/state/omemo.js';
import { omemoQrUri, parseOmemoQr, verifyScanned } from '../src/views/verify-keys.js';
import { x25519Of } from '../src/state/identity-key.js';
import { shieldFor, trustWord } from '../src/views/trust-list.js';

/** The slice of OmemoDevices the verifier reads and writes. */
function devices(rows: Array<{ device: number; trust: string; fingerprint: string; active?: boolean; profiles?: string[] }>) {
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

/**
 * One key pair each, the public key in its Ed25519 and its X25519 form,
 * both made by OpenSSL from the seed SHA-256("v0") and on; the second and
 * the third have the sign bit set.
 */
const KEYS = [
    ['d25db34737a982abb5268525683a3953da5fe5db4e9c10ece577f2af7885f82a', '352bb91e0d7f2e6b16cf0ffe52acad98fc8d0f7aada653f0b3ea80c468365224'],
    ['c2c67f5d278405ab172f92fdb2769823f5be11b7e37e36e6c17bc824400bfaef', 'e82cccbd6ca1db4eacb0914886a9e952164772965371631588306cf0e1afe709'],
    ['343c09357db3cbba0340e0d8366a24e31304bd5a70d2e7f259dd3a53d9b23b91', '5fae39d5506020d9f5e79052307e3f2971467a079eb7531d1f69726964fcb554'],
    ['dfb0eb876d03bc9774775b0ffe8dfe4c43905f029ff608c1b31c703f0d0988c4', 'c53f02c64ea16a7974f4698979023886cd1fdf41bb4185cba28af92749b9d813'],
] as const;

describe("an OMEMO 2 client's code, its key in the Ed25519 form (issue #315)", () => {
    const scan = (code: string, profiles?: string[], trust = 'undecided') => {
        const { d, set } = devices([{ device: 7, trust, fingerprint: KEYS[0][1], ...(profiles ? { profiles } : {}) }]);
        return { n: verifyScanned(d, 'romeo@montague.lit', `xmpp:romeo@montague.lit?omemo-sid-7=${code}`), set };
    };

    it('turns into the X25519 form, as OpenSSL has it', () => {
        for (const [ed, x] of KEYS) expect(x25519Of(ed), ed).toBe(x);
        expect(x25519Of(KEYS[0][0].toUpperCase())).toBe(KEYS[0][1]);
    });

    it('is nothing for what is no key: a wrong length, no point of the curve, a second way to write one', () => {
        for (const no of [
            '',
            'zz'.repeat(32),
            KEYS[0][0].slice(2),
            `05${KEYS[0][0]}`,
            // y = 2 is no point; y = 1 and y = -1 are, of no use as keys.
            `02${'00'.repeat(31)}`,
            `01${'00'.repeat(31)}`,
            `ec${'ff'.repeat(30)}7f`,
            // y = p + 3, which reads as 3 where it is not checked.
            `f0${'ff'.repeat(30)}7f`,
        ])
            expect(x25519Of(no), no).toBeNull();
    });

    it("verifies the device whose key it is, in either form", () => {
        for (const code of KEYS[0]) expect(scan(code, ['v2'])).toEqual({ n: 1, set: [[7, 'trusted']] });
        expect(scan(KEYS[0][0], ['v2', 'legacy']).n).toBe(1);
    });

    it('is refused for any other key, one digit off, and for a device that does not speak OMEMO 2', () => {
        const off = KEYS[0][0].replace(/^d/, 'c');
        for (const code of [KEYS[1][0], KEYS[1][1], off, KEYS[0][0].slice(0, 62)]) expect(scan(code, ['v2']), code).toEqual({ n: 0, set: [] });
        // The device's fingerprint taken for an Ed25519 key, or the other way about, is another key.
        expect(x25519Of(KEYS[0][1])).not.toBe(KEYS[0][1]);
        expect(scan(KEYS[0][0], ['legacy'])).toEqual({ n: 0, set: [] });
        expect(scan(KEYS[0][0])).toEqual({ n: 0, set: [] });
        expect(scan(KEYS[0][0], ['v2'], 'compromised')).toEqual({ n: 0, set: [] });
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
        expect(trustWord('compromised')).toBe('Key changed');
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
