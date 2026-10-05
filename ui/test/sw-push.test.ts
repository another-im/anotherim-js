import { describe, expect, it } from 'vitest';
import { fromBase64, toBase64 } from '../src/push/envelope.js';
import { pushNotice, type Mirror } from '../src/push/handle.js';
import { REPEAT_WINDOW_MS, ringsAgain } from '../src/push/notice.js';
import type { PushRecord } from '../src/push/keystore.js';

/*
 * The service worker's push handling (push/handle.ts, which sw.ts calls):
 * a summary sealed here as mod_another_fpush_crypto:seal/2 does, opened with
 * the account's key and worded. Whatever the summary holds, the notice
 * carries who and how many, never a message's text.
 */
const INFO = new TextEncoder().encode('anotherim-fpush-encrypted-v1');

async function seal(recipientRaw: ArrayBuffer, plain: string): Promise<string> {
    const eph = (await crypto.subtle.generateKey({ name: 'X25519' }, true, ['deriveBits'])) as CryptoKeyPair;
    const peer = await crypto.subtle.importKey('raw', recipientRaw, { name: 'X25519' }, false, []);
    const shared = await crypto.subtle.deriveBits({ name: 'X25519', public: peer }, eph.privateKey, 256);
    const ikm = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: INFO }, ikm, { name: 'AES-GCM', length: 256 }, false, [
        'encrypt',
    ]);
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: INFO, tagLength: 128 }, key, new TextEncoder().encode(plain)));
    const ct = sealed.slice(0, sealed.length - 16);
    const tag = sealed.slice(sealed.length - 16);
    const ephRaw = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey));
    const env = new Uint8Array(1 + 32 + 12 + 16 + ct.length);
    env[0] = 1;
    env.set(ephRaw, 1);
    env.set(nonce, 33);
    env.set(tag, 45);
    env.set(ct, 61);
    return toBase64(env);
}

function form(fields: Record<string, string>): string {
    const f = Object.entries(fields)
        .map(([k, v]) => `<field var='${k}'><value>${v}</value></field>`)
        .join('');
    return `<x xmlns='jabber:x:data' type='submit'><field var='FORM_TYPE' type='hidden'><value>urn:xmpp:push:summary</value></field>${f}</x>`;
}

async function account(): Promise<{ rec: PushRecord; pub: ArrayBuffer }> {
    const pair = (await crypto.subtle.generateKey({ name: 'X25519' }, true, ['deriveBits'])) as CryptoKeyPair;
    const pub = await crypto.subtle.exportKey('raw', pair.publicKey);
    return { rec: { acc: 'ann@another.im', tag: 'T', privateKey: pair.privateKey, publicKey: toBase64(pub), node: 'n', service: 'push.another.im' }, pub };
}

function mirror(names: Record<string, string> = {}, muted: string[] = []): Mirror {
    return {
        names: { get: async (_acc, jid) => (names[jid] ? { name: names[jid] } : undefined) },
        mutes: { get: async (_acc, jid) => (muted.includes(jid) ? { until: 'never' } : undefined) },
    };
}

describe('the service worker on a push', () => {
    it('says how many came from whom, by the mirrored name', async () => {
        const { rec, pub } = await account();
        const enc = await seal(pub, form({ 'message-count': '3', 'last-message-sender': 'alice@example.org', kind: 'message' }));
        const n = await pushNotice({ v: 1, kind: 'alert', t: 'T', enc }, rec, mirror({ 'alice@example.org': 'Alice' }));
        expect(n.title).toBe('Alice');
        expect(n.options.body).toBe('3 new messages');
        expect(n.options.tag).toBe('ann@another.im\u001falice@example.org');
        const one = await pushNotice({ kind: 'alert', t: 'T', enc: await seal(pub, form({ 'message-count': '1', 'last-message-sender': 'bob@example.org', kind: 'message' })) }, rec, mirror());
        expect([one.title, one.options.body]).toEqual(['bob', '1 new message']);
    });

    it("never shows an older server's body, and reads its missing count as one", async () => {
        const { rec, pub } = await account();
        const enc = await seal(pub, form({ 'last-message-sender': 'alice@example.org', 'last-message-body': 'the secret plan' }));
        const n = await pushNotice({ kind: 'alert', t: 'T', enc }, rec, mirror());
        expect([n.title, n.options.body]).toEqual(['alice', '1 new message']);
        expect(JSON.stringify(n)).not.toContain('secret');
    });

    it('rings for a call, by the summary kind or the outer voip', async () => {
        const { rec, pub } = await account();
        const enc = await seal(pub, form({ 'last-message-sender': 'mira@example.org', kind: 'call' }));
        for (const kind of ['voip', 'alert'] as const) {
            const n = await pushNotice({ kind, t: 'T', enc }, rec, mirror());
            expect(n.title).toBe('Call from mira');
            expect(n.options.requireInteraction).toBe(true);
        }
    });

    it('says only that something came when the envelope does not open, and keeps a muted chat silent', async () => {
        const { rec, pub } = await account();
        const other = await account();
        const enc = await seal(other.pub, form({ 'message-count': '2', 'last-message-sender': 'alice@example.org' }));
        const n = await pushNotice({ kind: 'alert', t: 'T', enc }, rec, mirror());
        expect([n.title, n.options.body]).toEqual(['another.im', 'New message (ann@another.im)']);
        const bare = await pushNotice({ kind: 'alert', t: 'T' }, rec, mirror());
        expect(bare.options.body).toBe('New message (ann@another.im)');
        const m = await pushNotice({ kind: 'alert', t: 'T', enc: await seal(pub, form({ 'message-count': '2', 'last-message-sender': 'alice@example.org' })) }, rec, mirror({}, ['alice@example.org']));
        expect(m.options.silent).toBe(true);
        expect(m.options.body).toBe('2 new messages');
        expect(fromBase64(enc)[0]).toBe(1);
    });
});

describe('a burst of pushes for one chat', () => {
    it('rings once while the notice is up, and again after the window or once it was read', () => {
        const t0 = 1_000_000;
        expect(ringsAgain(undefined, false, t0)).toBe(true);
        // the same message pushed again and again: replaced, not rung
        expect(ringsAgain(t0, true, t0 + 200)).toBe(false);
        expect(ringsAgain(t0, true, t0 + REPEAT_WINDOW_MS - 1)).toBe(false);
        // after the window, a new push rings again
        expect(ringsAgain(t0, true, t0 + REPEAT_WINDOW_MS)).toBe(true);
        // read (the notice withdrawn): the next push rings at once
        expect(ringsAgain(t0, false, t0 + 1)).toBe(true);
        // a clock that went back is no reason to stay quiet
        expect(ringsAgain(t0, true, t0 - 5)).toBe(true);
    });
});
