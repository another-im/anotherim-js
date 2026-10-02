import { describe, expect, it } from 'vitest';
import {
    aesgcmUrl,
    decryptMedia,
    encryptMedia,
    isAesgcmUrl,
    IV_BYTES,
    KEY_BYTES,
    MediaDecryptError,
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

/*
 * What another implementation sealed (Python's `cryptography`, AESGCM, key
 * 00..1f, the IV 00..0b or 00..0f), opened here: a 12-byte IV is what every
 * current client sends, and 16 what Conversations, Gajim and Monal sent
 * before. The same two lengths, from an empty file to 20 MB, decrypt in
 * WebKitGTK 2.52 -- the desktop shell's engine -- so the IV length is not
 * what makes a share fail there.
 */
describe('a share sealed by another client', () => {
    const run = (n: number) => bytes([...Array(n).keys()].map((i) => i.toString(16).padStart(2, '0')).join(''));
    const key = run(32);
    const sealed: Record<number, string> = {
        12: '2622a672a691b769e861f1f9de84580cedb9f35c95097f1f540e80eb69bbffc1cf3ca5f13bd406f1041757479b',
        16: '064cd01f5a903f5af8dfbd5b3ac90cd23adc1fc902fff320285728bbfaba3757711d5fb5d69b6a657edf4ac4ea',
    };

    for (const n of [12, 16]) {
        it(`opens with a ${n}-byte iv, read out of its url`, async () => {
            const parsed = parseAesgcmUrl(aesgcmUrl('https://h/x.png', { iv: run(n), key }))!;
            expect(parsed.iv.length).toBe(n);
            const back = await decryptMedia(bytes(sealed[n]!), parsed);
            expect(new TextDecoder().decode(back)).toBe('a picture from another client');
        });
    }
});

/*
 * `crypto.subtle` answers every AES-GCM failure with a bare OperationError
 * ("The operation failed for an operation-specific reason" in WebKit), which
 * is what a reader used to be shown. The error says what this side can tell.
 */
describe('a share that does not decrypt', () => {
    it('is a MediaDecryptError naming the engine error and the bytes it was given', async () => {
        const enc = await encryptMedia(new TextEncoder().encode('a picture'));
        const spoiled = new Uint8Array(enc.bytes);
        spoiled[spoiled.length - 1]! ^= 1;
        const err = await decryptMedia(spoiled, enc).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(MediaDecryptError);
        expect((err as MediaDecryptError).reason).toBe('tag');
        expect((err as MediaDecryptError).causeName).toBe('OperationError');
        expect((err as MediaDecryptError).received).toBe(spoiled.byteLength);
        expect((err as Error).message).not.toMatch(/operation-specific/);
    });

    it('tells a body shorter than the tag, and a key that is not one, from a tag that fails', async () => {
        const enc = await encryptMedia(new TextEncoder().encode('a picture'));
        const short = await decryptMedia(new Uint8Array(TAG_BYTES - 1), enc).catch((e: unknown) => e);
        expect((short as MediaDecryptError).reason).toBe('short');
        const noKey = await decryptMedia(enc.bytes, { iv: enc.iv, key: new Uint8Array(16) }).catch((e: unknown) => e);
        expect((noKey as MediaDecryptError).reason).toBe('secret');
        const noIv = await decryptMedia(enc.bytes, { iv: new Uint8Array(0), key: enc.key }).catch((e: unknown) => e);
        expect((noIv as MediaDecryptError).reason).toBe('secret');
    });
});
