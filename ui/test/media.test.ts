import { describe, expect, it } from 'vitest';
import {
    aesgcmUrl,
    decryptMedia,
    encryptMedia,
    isAesgcmUrl,
    IV_BYTES,
    KEY_BYTES,
    parseAesgcmUrl,
    TAG_BYTES,
} from '../src/protocol/media.js';

const bytes = (hex: string) => {
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    return out;
};

/*
 * The vectors are `another-tacky/tests/taco/test_file.tcl`'s, deliberately:
 * this is one wire format with two implementations, and the fragment below is
 * the string both of them have to produce. `file-aesgcm-url-roundtrip` pins
 * the same one from the Tcl side.
 */
const IV = bytes('000102030405060708090a0b');
const KEY = bytes('ab'.repeat(32));

describe('aesgcm:// urls', () => {
    it('builds the fragment taco builds', () => {
        const url = aesgcmUrl('https://up.example/abc/pic.png', { iv: IV, key: KEY });
        expect(url).toBe(`aesgcm://up.example/abc/pic.png#000102030405060708090a0b${'ab'.repeat(32)}`);
        expect(isAesgcmUrl(url)).toBe(true);
    });

    it('recovers what it built', () => {
        const parsed = parseAesgcmUrl(aesgcmUrl('https://up.example/abc/pic.png', { iv: IV, key: KEY }));
        expect(parsed?.url).toBe('https://up.example/abc/pic.png');
        expect([...(parsed?.iv ?? [])]).toEqual([...IV]);
        expect([...(parsed?.key ?? [])]).toEqual([...KEY]);
    });

    /*
     * Parsed from the back, because the key is the trailing 32 bytes and the
     * IV is whatever precedes it: 12 in every current client, 16 in some older
     * ones. A parser that took the first 12 would read an old sender's key as
     * an IV and decrypt nothing.
     */
    it('accepts a 16-byte iv from an older sender', () => {
        const parsed = parseAesgcmUrl(`aesgcm://h/x.png#${'11'.repeat(16)}${'22'.repeat(32)}`);
        expect(parsed?.iv.length).toBe(16);
        expect(parsed?.key.length).toBe(32);
    });

    it('refuses anything it cannot use', () => {
        expect(parseAesgcmUrl('https://h/x.png')).toBeNull();
        expect(parseAesgcmUrl('aesgcm://h/x.png')).toBeNull();
        // A fragment with no room for an IV once the key is taken out.
        expect(parseAesgcmUrl(`aesgcm://h/x.png#${'22'.repeat(32)}`)).toBeNull();
        expect(parseAesgcmUrl('aesgcm://h/x.png#deadbeef')).toBeNull();
        expect(parseAesgcmUrl(`aesgcm://h/x.png#zz${'22'.repeat(32)}`)).toBeNull();
    });
});

describe('media encryption', () => {
    const plain = new TextEncoder().encode('a picture, more or less');

    it('is a round trip through a url and back', async () => {
        const enc = await encryptMedia(plain);
        expect(enc.iv.length).toBe(IV_BYTES);
        expect(enc.key.length).toBe(KEY_BYTES);

        // Everything the recipient gets is the url and the ciphertext.
        const parsed = parseAesgcmUrl(aesgcmUrl('https://h/x.png', enc));
        const back = await decryptMedia(enc.bytes, parsed!);
        expect(new TextDecoder().decode(back)).toBe('a picture, more or less');
    });

    /*
     * The 16 bytes `message upload_slot` adds to the size it asks the server
     * for. If this ever stops being true the slot is asked for the wrong
     * number and the PUT is refused by a server that was told less.
     */
    it('grows the plaintext by exactly the tag', async () => {
        const enc = await encryptMedia(plain);
        expect(enc.bytes.byteLength).toBe(plain.byteLength + TAG_BYTES);
    });

    it('refuses a ciphertext that was tampered with', async () => {
        const enc = await encryptMedia(plain);
        const spoiled = new Uint8Array(enc.bytes);
        spoiled[0] ^= 0xff;
        await expect(decryptMedia(spoiled, enc)).rejects.toThrow();
    });
});
