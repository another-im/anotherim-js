// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { omemoDevices } from '../src/state/omemo.js';
import { omemoQrUri, type AimVerifyKeys } from '../src/views/verify-keys.js';
import '../src/views/verify-keys.js';
import { rig, until } from './views2-cov-helpers.js';

/*
 * Verify keys, the code pasted as text: someone else's code refused, a
 * code no key of theirs matches, and their own verifying the key; and the
 * camera that could not be opened sending the reader to the paste field.
 */

const PAVEL = 'pavel@another.im';

afterEach(() => {
    delete (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector;
    document.body.replaceChildren();
});

async function sheet() {
    const r = await rig();
    const d = omemoDevices(r.store, r.acc, PAVEL);
    await until(() => d.rows.length > 0);
    const el = document.createElement('aim-verify-keys') as AimVerifyKeys;
    el.store = r.store;
    el.acc = r.acc;
    el.jid = PAVEL;
    document.body.appendChild(el);
    await el.updateComplete;
    const root = el.shadowRoot!;
    const paste = async (code: string) => {
        const input = root.querySelector<HTMLInputElement>('form.paste input')!;
        input.value = code;
        root.querySelector('form.paste')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await el.updateComplete;
        return root.querySelector('.result');
    };
    return { r, d, el, root, paste };
}

describe('a code pasted', () => {
    it("refuses someone else's, says when none of their keys match, and verifies theirs", async () => {
        const { r, d, paste } = await sheet();
        // An empty paste is nothing.
        expect(await paste('  ')).toBeNull();
        const row = d.rows[0]!;
        const other = await paste(omemoQrUri('juliet@capulet.lit', row.device, row.fingerprint));
        expect([other!.textContent, other!.classList.contains('bad')]).toEqual(['That code belongs to someone else.', true]);
        const wrong = await paste(omemoQrUri(PAVEL, row.device, '00'.repeat(33)));
        expect(wrong!.textContent).toBe('No key of theirs matches that code.');
        const good = await paste(omemoQrUri(PAVEL, row.device, row.fingerprint));
        expect([good!.textContent, good!.classList.contains('good')]).toEqual(['1 key verified', true]);
        await until(() => d.rows.find((x) => x.device === row.device)?.trust === 'trusted');
        expect(d.rows.find((x) => x.device === row.device)!.trust).toBe('trusted');
        await r.stop();
    });
});

describe('a XEP-0434 Trust Message code pasted (interop #57)', () => {
    it("is applied through libtacky: theirs verifies the key, someone else's is refused, a key not listed yet is accepted", async () => {
        const { r, d, paste } = await sheet();
        const row = d.rows[0]!;
        const tm = (jid: string, ...keys: string[]) => `xmpp:${jid}?trust-message;encryption=urn:xmpp:omemo:2;${keys.map((k) => `trust=${k}`).join(';')}`;
        const other = await paste(tm('juliet@capulet.lit', row.fingerprint));
        expect([other!.textContent, other!.classList.contains('bad')]).toEqual(['That code belongs to someone else.', true]);
        const later = await paste(tm(PAVEL, 'ab'.repeat(32)));
        await until(() => later!.textContent === 'Code accepted');
        const good = await paste(tm(PAVEL.toUpperCase(), row.fingerprint));
        await until(() => good!.textContent === '1 key verified');
        expect(good!.classList.contains('good')).toBe(true);
        await until(() => d.rows.find((x) => x.device === row.device)?.trust === 'trusted');
        // One the backend refuses (no keys at all) says no key matches.
        const bad = await paste(`xmpp:${PAVEL}?trust-message`);
        await until(() => bad!.textContent === 'No key of theirs matches that code.');
        await r.stop();
    });
});

describe('the camera', () => {
    it('that cannot be opened sends the reader to the paste field', async () => {
        (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector = class {
            detect = async () => [];
        };
        Object.defineProperty(navigator, 'mediaDevices', {
            value: { getUserMedia: async () => Promise.reject(new DOMException('no', 'NotAllowedError')) },
            configurable: true,
        });
        const { r, el, root } = await sheet();
        await until(() => !!root.querySelector('.theirs .caption'));
        await el.updateComplete;
        expect(root.querySelector('.theirs .caption')!.textContent).toBe('The camera could not be opened. Paste the code instead.');
        await r.stop();
    });
});
