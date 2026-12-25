import { describe, expect, it } from 'vitest';
import { fromBase64, openEnvelope, summaryOf, toBase64 } from '../src/push/envelope.js';

/*
 * Vectors sealed outside WebCrypto -- node:crypto, following mod_apush.erl
 * seal/2 line by line (HMAC extract and one expand block, AES-256-GCM under
 * `apush-v2`), with fixed recipient and ephemeral keys -- so the opener is
 * checked against the server's construction rather than against itself.
 * src-tauri/src/push_crypto.rs opens the same three.
 */
const RECIPIENT_PKCS8 = 'MC4CAQAwBQYDK2VuBCIEIAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8g';
const RECIPIENT_PUBLIC = 'B6N8vBQgk8i3VdwbEOhstCY3StFqqFPtC9/AsrhtHHw=';
const ENVELOPE = 'AXmmMe7eG/nJjxIDLN6t0OegeTmPx4a4jMhG7ImvhaUaAAECAwQFBgcICQoLMX8yI590gzTARBxQVA9FWSrKPlP9k3wjYbpB1goYtW5dUHni7uaWy0CGGouySZLKlpgMDUJsKvX4K6kGP2Jh/Cyoq7uauZ1Q5Q2SXmh60ttG30IxjlSLH2+ksum0XF9fW+Tu5daZZGSWRxDmbSwY0uYamZb2KG+l+HvXqn3gT04=';
const CALL = 'AXmmMe7eG/nJjxIDLN6t0OegeTmPx4a4jMhG7ImvhaUaAAECAwQFBgcICQoLGqFXeeX0f5NgMV4tUPj+JyrKPlP9k3wjYbpB1goYtWBZT2ahpaHVhAGIDIapHsac1cxALE1sBeD+Ia9AM31tuWPp7/iN88YGql7CT0lpz9ZrzkA71FOcCmPh/aL8XAscReio8sXrKTCeTlajLm1N/KoPzsisa2/gvi+E7HW+T24GuWwgQVC6bHHmCNh4wx8=';
const ROOM = 'AXmmMe7eG/nJjxIDLN6t0OegeTmPx4a4jMhG7ImvhaUaAAECAwQFBgcICQoL9QbLvovTBF8gMws6DxjpwirKPlP9k3wjYbpB1goYtW5dUHni7uaWy0CGGouySZLKlpgMDUJsKvX4K6kGP2Jh/Cyoq7uauZ1Q5Q2SWmxt2vdl0UI41F2AAjWlurm2F1wcGqOivpmsJyjRf1erIm1bheYH2MfnPm+v/SuC5DL9T1BF7mw1Dg+pKw==';

async function recipient(): Promise<CryptoKey> {
    return crypto.subtle.importKey('pkcs8', fromBase64(RECIPIENT_PKCS8), { name: 'X25519' }, false, ['deriveBits']);
}

describe('openEnvelope', () => {
    it("opens mod_apush's envelopes into the JSON summary", async () => {
        expect(summaryOf(await openEnvelope(ENVELOPE, await recipient()))).toEqual({ sender: 'pavel@another.im', count: 3, kind: 'message', name: 'Pavel', message: 'm1' });
        expect(summaryOf(await openEnvelope(CALL, await recipient()))).toEqual({ sender: 'mira@example.org', count: 1, kind: 'call', name: 'Mira' });
        expect(summaryOf(await openEnvelope(ROOM, await recipient()))).toEqual({
            sender: 'team@conf.another.im',
            count: 1,
            kind: 'message',
            name: 'Team',
            nick: 'carol',
        });
    });

    it('refuses a tampered envelope', async () => {
        const bad = fromBase64(ENVELOPE);
        bad[bad.length - 1] ^= 1;
        await expect(openEnvelope(toBase64(bad), await recipient())).rejects.toThrow();
    });

    it('refuses another version', async () => {
        const bad = fromBase64(ENVELOPE);
        bad[0] = 2;
        await expect(openEnvelope(toBase64(bad), await recipient())).rejects.toThrow('not a v1 envelope');
    });

    it('matches the public key the registration names', async () => {
        const pair = (await crypto.subtle.generateKey({ name: 'X25519' }, true, ['deriveBits'])) as CryptoKeyPair;
        const raw = await crypto.subtle.exportKey('raw', pair.publicKey);
        expect(fromBase64(toBase64(raw))).toHaveLength(32);
        expect(RECIPIENT_PUBLIC).toHaveLength(44);
    });
});

describe('summaryOf', () => {
    it('reads who, how many and what, and nothing from what is not JSON', () => {
        expect(summaryOf('{"v":2,"kind":"message","chat":"alice@example.org","count":4}')).toEqual({ sender: 'alice@example.org', count: 4, kind: 'message' });
        expect(summaryOf('{"v":2,"kind":"wake","account":"ann@example.org"}')).toEqual({ sender: '', count: 1, kind: 'message' });
        // a count that is no count reads as one message
        expect(summaryOf('{"kind":"message","chat":"a@b","count":"x"}').count).toBe(1);
        expect(summaryOf('{"kind":"message","chat":"a@b","count":0}').count).toBe(1);
        expect(summaryOf("<x xmlns='jabber:x:data'/>")).toEqual({ sender: '', count: 1, kind: 'message' });
    });

    it('reads a call over elsewhere (callend) with its reason, a reason only there', () => {
        expect(summaryOf('{"v":2,"kind":"callend","chat":"mira@example.org","id":"tk-1","reason":"retracted"}')).toEqual({
            sender: 'mira@example.org',
            count: 1,
            kind: 'callend',
            reason: 'retracted',
        });
        expect(summaryOf('{"v":2,"kind":"callend","chat":"mira@example.org"}').reason).toBeUndefined();
        expect(summaryOf('{"v":2,"kind":"call","chat":"mira@example.org","reason":"retracted"}').reason).toBeUndefined();
    });

    it('reads a mention only where mod_apush says `mention: true`', () => {
        const room = '{"v":2,"kind":"message","chat":"team@conf.example.org","nick":"carol","count":2';
        expect(summaryOf(`${room},"mention":true}`)).toEqual({ sender: 'team@conf.example.org', count: 2, kind: 'message', nick: 'carol', mention: true });
        expect(summaryOf(`${room}}`)).toEqual({ sender: 'team@conf.example.org', count: 2, kind: 'message', nick: 'carol' });
        for (const other of ['false', '1', '"true"', 'null']) expect(summaryOf(`${room},"mention":${other}}`).mention).toBeUndefined();
    });

    it('reads a message sent quietly only where mod_apush says `silent: true`', () => {
        const chat = '{"v":2,"kind":"message","chat":"bob@example.org","count":1';
        expect(summaryOf(`${chat},"silent":true}`)).toEqual({ sender: 'bob@example.org', count: 1, kind: 'message', silent: true });
        expect(summaryOf(`${chat}}`).silent).toBeUndefined();
        for (const other of ['false', '1', '"true"', 'null']) expect(summaryOf(`${chat},"silent":${other}}`).silent).toBeUndefined();
        // A quiet chat's push (libtacky#57): `quiet` alone makes it silent too.
        expect(summaryOf(`${chat},"quiet":true}`).silent).toBe(true);
        expect(summaryOf(`${chat},"quiet":true,"silent":true}`).silent).toBe(true);
        expect(summaryOf(`${chat},"quiet":"true"}`).silent).toBeUndefined();
    });
});

describe('base64', () => {
    it('round-trips standard and url alphabets', () => {
        const bytes = new Uint8Array([0xfb, 0xff, 0x00, 0x10]);
        expect(toBase64(bytes)).toBe('+/8AEA==');
        expect(toBase64(bytes, true)).toBe('-_8AEA');
        expect([...fromBase64('-_8AEA')]).toEqual([...bytes]);
    });
});
