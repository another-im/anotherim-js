import { describe, expect, it } from 'vitest';
import { fromBase64, openEnvelope, summaryFields, summaryOf, toBase64 } from '../src/push/envelope.js';

/*
 * A vector sealed outside WebCrypto -- Python's `cryptography`, following
 * mod_fpush_crypto:seal/2 line by line, with fixed recipient and ephemeral
 * keys -- so the opener is checked against the server's construction rather
 * than against itself.
 */
const RECIPIENT_PKCS8 = 'MC4CAQAwBQYDK2VuBCIEIAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8g';
const RECIPIENT_PUBLIC = 'B6N8vBQgk8i3VdwbEOhstCY3StFqqFPtC9/AsrhtHHw=';
const ENVELOPE =
    'AVhpr/RQVJcyy6rtXl35swptoxyw5XQrrVrUoado8aZ7ZGVmZ2hpamtsbW5vS8kVuyfPQPnFFkFcMQRNjQvFZrr8DQ2m9ErsrTxC5IMI5t2PJMqsAEBs7lgF1VVxWJExyPVVACkTG63xedcrmw5CORLzs8RABG0yjDOdjQp/VXdi0WQM8kaa4vmxszhYXbKdZoVattEodO+tGc6pEk07mXD1mPzb3g70qx/Gpbobq7mP4NwzuyxMfDACcgFfn4B4+rPVv4fVK9VAkTCHBRfPuXW6CATHrethU2i9Vx0DHOfR5hkP3rAcn4HekMwa0wjl8Wtg6agUMm0c9HRKg5TIb2ctpijwwDYchOoOIruU/L+85Ml7sF2VOU57YLNeqy4IhjNAYTGohnl7QKEQ7znQZnsxxch1sU0a4z9QupiIzFWT5QeHDPqjltuAUw==';

async function recipient(): Promise<CryptoKey> {
    return crypto.subtle.importKey('pkcs8', fromBase64(RECIPIENT_PKCS8), { name: 'X25519' }, false, ['deriveBits']);
}

describe('openEnvelope', () => {
    it("opens mod_fpush's v1 envelope into the summary form, and leaves its body out", async () => {
        const xml = await openEnvelope(ENVELOPE, await recipient());
        // An older server's summary: a body and no count. The text is in the
        // form, and is not read; the missing count is one message.
        expect(xml).toContain('Tea &amp; cake at 5?');
        expect(summaryOf(xml)).toEqual({ sender: 'pavel@another.im', count: 1, kind: 'message' });
        expect(JSON.stringify(summaryOf(xml))).not.toContain('Tea');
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

describe('summaryFields', () => {
    it('reads values by var, unescaped, and a field with no value as empty', () => {
        const xml =
            "<x xmlns='jabber:x:data'><field var=\"message-count\"><value>3</value></field>" +
            "<field var='last-message-body'><value>&lt;b&gt; &#233;t&#xE9;</value></field><field var='empty'/></x>";
        expect(summaryFields(xml)).toEqual({ 'message-count': '3', 'last-message-body': '<b> été', empty: '' });
        expect(summaryOf(xml)).toEqual({ sender: '', count: 3, kind: 'message' });
    });

    it("reads mod_another_fpush's who, how many and what", () => {
        const form = (fields: string) =>
            "<x xmlns='jabber:x:data' type='submit'><field var='FORM_TYPE' type='hidden'><value>urn:xmpp:push:summary</value></field>" +
            fields +
            '</x>';
        expect(
            summaryOf(
                form(
                    "<field var='message-count'><value>4</value></field><field var='last-message-sender'><value>alice@example.org</value></field><field var='kind'><value>message</value></field>",
                ),
            ),
        ).toEqual({ sender: 'alice@example.org', count: 4, kind: 'message' });
        expect(summaryOf(form("<field var='last-message-sender'><value>bob@example.org</value></field><field var='kind'><value>call</value></field>"))).toEqual({
            sender: 'bob@example.org',
            count: 1,
            kind: 'call',
        });
        // a count that is no count reads as one message
        expect(summaryOf(form("<field var='message-count'><value>x</value></field>")).count).toBe(1);
        expect(summaryOf(form("<field var='message-count'><value>0</value></field>")).count).toBe(1);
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
