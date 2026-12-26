import { describe, expect, it } from 'vitest';
import { fromBase64, toBase64 } from '../src/push/envelope.js';
import { pushNotice, type Mirror } from '../src/push/handle.js';
import { REPEAT_WINDOW_MS, ringsAgain } from '../src/push/notice.js';
import type { PushRecord } from '../src/push/keystore.js';

/*
 * The service worker's push handling (push/handle.ts, which sw.ts calls):
 * a summary sealed here as mod_apush.erl seal/2 does, opened with the
 * account's key and worded. The notice carries who and how many, never a
 * message's text.
 */
const INFO = new TextEncoder().encode('apush-v2');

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

/** mod_apush's summary for the account ann@another.im. */
function summary(fields: Record<string, string | number | boolean>): string {
    return JSON.stringify({ v: 2, kind: 'message', account: 'ann@another.im', ...fields });
}

async function account(): Promise<{ rec: PushRecord; pub: ArrayBuffer }> {
    const pair = (await crypto.subtle.generateKey({ name: 'X25519' }, true, ['deriveBits'])) as CryptoKeyPair;
    const pub = await crypto.subtle.exportKey('raw', pair.publicKey);
    return { rec: { acc: 'ann@another.im', tag: 'T', privateKey: pair.privateKey, publicKey: toBase64(pub), node: 'n', service: 'push.another.im' }, pub };
}

/** `muted`: muted outright; `mentionsOnly`: muted with mentions getting through. */
function mirror(names: Record<string, string> = {}, muted: string[] = [], mentionsOnly: string[] = []): Mirror {
    return {
        names: { get: async (_acc, jid) => (names[jid] ? { name: names[jid] } : undefined) },
        mutes: {
            get: async (_acc, jid) => (muted.includes(jid) ? { until: 'never' } : mentionsOnly.includes(jid) ? { until: 'never', mentions: true } : undefined),
        },
    };
}

describe('the service worker on a push', () => {
    it('says how many came from whom, by the mirrored name', async () => {
        const { rec, pub } = await account();
        const enc = await seal(pub, summary({ count: 3, chat: 'alice@example.org' }));
        const n = await pushNotice({ v: 2, kind: 'message', t: 'T', enc }, rec, mirror({ 'alice@example.org': 'Alice' }));
        expect(n.title).toBe('Alice');
        expect(n.options.body).toBe('3 new messages');
        expect(n.options.tag).toBe('ann@another.im\u001falice@example.org');
        const one = await pushNotice({ kind: 'message', t: 'T', enc: await seal(pub, summary({ count: 1, chat: 'bob@example.org' })) }, rec, mirror());
        expect([one.title, one.options.body]).toEqual(['bob@example.org', '1 new message']);
    });

    it('opens a summary with a key kept as a JWK, where IndexedDB would not take the key object (iOS)', async () => {
        const { rec, pub } = await account();
        const jwk = await crypto.subtle.exportKey('jwk', rec.privateKey!);
        const kept: PushRecord = { ...rec, privateKey: null, privateJwk: jwk };
        const n = await pushNotice({ kind: 'message', t: 'T', enc: await seal(pub, summary({ count: 2, chat: 'alice@example.org' })) }, kept, mirror({ 'alice@example.org': 'Alice' }));
        expect([n.title, n.options.body]).toEqual(['Alice', '2 new messages']);
        // A JWK that will not import is no key: the generic notice.
        const broken = await pushNotice({ kind: 'message', t: 'T', enc: await seal(pub, summary({ chat: 'alice@example.org' })) }, { ...kept, privateJwk: { kty: 'OKP' } }, mirror());
        expect(broken.title).not.toBe('alice');
    });

    it("names by the server's name and the address when the page mirrored none, a room's writer first, and reads a missing count as one", async () => {
        const { rec, pub } = await account();
        const n = await pushNotice({ kind: 'message', t: 'T', enc: await seal(pub, summary({ chat: 'alice@example.org', name: 'Alice A.' })) }, rec, mirror());
        expect([n.title, n.options.body]).toEqual(['Alice A. (alice@example.org)', '1 new message']);
        const room = await pushNotice({ kind: 'message', t: 'T', enc: await seal(pub, summary({ chat: 'team@conf.example.org', name: 'Team', nick: 'carol', count: 2 })) }, rec, mirror());
        expect([room.title, room.options.body]).toEqual(['carol · Team', '2 new messages']);
    });

    it('keeps a room muted for a time silent until its end, by the mirror alone', async () => {
        // Our module's lists have no end for it: the server pushes meanwhile.
        const { rec, pub } = await account();
        const enc = await seal(pub, summary({ chat: 'team@conf.example.org', nick: 'carol' }));
        const at = async (ms: number) => {
            const m = { ...mirror(), mutes: { get: async () => ({ until: new Date(Date.now() + ms).toISOString(), mentions: true }) } };
            return (await pushNotice({ kind: 'message', t: 'T', enc }, rec, m)).options.silent;
        };
        expect(await at(8 * 3600_000)).toBe(true);
        expect(await at(-1000)).toBeFalsy();
    });

    it("rings for a call, by the summary kind or apushd's", async () => {
        const { rec, pub } = await account();
        const enc = await seal(pub, summary({ kind: 'call', chat: 'mira@example.org', id: 'sid-1' }));
        for (const kind of ['call', 'message'] as const) {
            const n = await pushNotice({ kind, t: 'T', enc }, rec, mirror());
            expect(n.title).toBe('Call from mira@example.org');
            expect(n.options.requireInteraction).toBe(true);
        }
    });

    it('says only that something came when the envelope does not open, and keeps a muted chat silent', async () => {
        const { rec, pub } = await account();
        const other = await account();
        const enc = await seal(other.pub, summary({ count: 2, chat: 'alice@example.org' }));
        const n = await pushNotice({ kind: 'message', t: 'T', enc }, rec, mirror());
        expect([n.title, n.options.body]).toEqual(['another.im', 'New message (ann@another.im)']);
        const bare = await pushNotice({ kind: 'message', t: 'T' }, rec, mirror());
        expect(bare.options.body).toBe('New message (ann@another.im)');
        const m = await pushNotice({ kind: 'message', t: 'T', enc: await seal(pub, summary({ count: 2, chat: 'alice@example.org' })) }, rec, mirror({}, ['alice@example.org']));
        expect(m.options.silent).toBe(true);
        expect(m.options.body).toBe('2 new messages');
        expect(fromBase64(enc)[0]).toBe(1);
    });
});

describe('a push that is a mention', () => {
    const ROOM = 'team@conf.another.im';
    const push = async (fields: Record<string, string | number | boolean>, m: Mirror) => {
        const { rec, pub } = await account();
        const enc = await seal(pub, summary({ chat: ROOM, nick: 'carol', name: 'Team', count: 1, ...fields }));
        return pushNotice({ v: 2, kind: 'message', t: 'T', enc }, rec, m);
    };

    it('rings in a room on mentions only and says so under the same title', async () => {
        const n = await push({ mention: true }, mirror({}, [], [ROOM]));
        expect(n.title).toBe('carol · Team');
        expect(n.options.body).toBe('Mentioned you');
        expect(n.options.silent).toBe(false);
        expect(n.options.renotify).toBe(true);
        expect((await push({ mention: true, count: 3 }, mirror({}, [], [ROOM]))).options.body).toBe('Mentioned you · 3 new messages');
    });

    it('stays silent there without the flag, as before', async () => {
        const n = await push({}, mirror({}, [], [ROOM]));
        expect(n.options.silent).toBe(true);
        expect(n.options.body).toBe('1 new message');
    });

    it('stays silent in a room muted outright (a mention does not get past a mute; the browser must show something)', async () => {
        const n = await push({ mention: true }, mirror({}, [ROOM]));
        expect(n.options.silent).toBe(true);
    });

    it('rings in a room on every message, flag or not', async () => {
        expect((await push({ mention: true }, mirror())).options.silent).toBe(false);
        expect((await push({}, mirror())).options.silent).toBe(false);
    });
});

describe('a push for a message sent quietly', () => {
    const push = async (fields: Record<string, string | number | boolean>, m: Mirror = mirror()) => {
        const { rec, pub } = await account();
        const enc = await seal(pub, summary({ chat: 'bob@example.org', count: 1, ...fields }));
        return pushNotice({ v: 2, kind: 'message', t: 'T', enc }, rec, m);
    };

    it('is shown, worded as any, but silent and without renotify', async () => {
        const n = await push({ silent: true, count: 2 });
        expect([n.title, n.options.body]).toEqual(['bob@example.org', '2 new messages']);
        expect(n.options.silent).toBe(true);
        expect(n.options.renotify).toBe(false);
        expect(n.options.tag).toBe('ann@another.im\u001fbob@example.org');
    });

    it('takes only a JSON true, as mod_apush writes it', async () => {
        for (const other of [false, 1, 'true']) expect((await push({ silent: other })).options.silent).toBe(false);
    });

    it("keeps a room's mention sent quietly quiet, and still says it is a mention", async () => {
        const n = await push({ chat: 'team@conf.another.im', nick: 'carol', name: 'Team', mention: true, silent: true }, mirror({}, [], ['team@conf.another.im']));
        expect(n.options.body).toBe('Mentioned you');
        expect(n.options.silent).toBe(true);
    });

    it('never quiets a call', async () => {
        const n = await push({ kind: 'call', chat: 'mira@example.org', silent: true });
        expect(n.title).toBe('Call from mira@example.org');
        expect(n.options.silent).toBe(false);
        expect(n.options.requireInteraction).toBe(true);
    });
});

describe('what a push told of (push/told.ts)', () => {
    async function told(fields: Record<string, string | number | boolean>, with_ = mirror(), kind: 'message' | 'call' = 'message') {
        const { rec, pub } = await account();
        const { told: row } = await pushNotice({ kind, t: 'T', enc: await seal(pub, summary({ chat: 'bob@example.org', id: 'm1', archive_id: 'A1', t: 5, ...fields })) }, rec, with_);
        return row && { acc: row.acc, chat: row.chat, id: row.id, t: row.t, count: row.count };
    }

    it('is the message by its archive id, else its own, in its chat and account', async () => {
        expect(await told({ count: 3 })).toEqual({ acc: 'ann@another.im', chat: 'bob@example.org', id: 'A1', t: 5, count: 3 });
        expect(await told({ archive_id: '' })).toMatchObject({ id: 'm1', count: 1 });
        expect(await told({ archive_id: '', id: '' })).toMatchObject({ id: '', t: 5 });
        expect(await told({ chat: 'team@conf.another.im', nick: 'carol', mention: true }, mirror({}, [], ['team@conf.another.im']))).toMatchObject({ chat: 'team@conf.another.im', id: 'A1' });
        expect(await told({ silent: true })).toMatchObject({ id: 'A1' });
    });

    it('is nothing for a call, a muted chat\u2019s, one that names no message, or one that does not open', async () => {
        expect(await told({ kind: 'call' }, mirror(), 'call')).toBeUndefined();
        expect(await told({ kind: 'callend' })).toBeUndefined();
        expect(await told({ kind: 'subscribe' })).toBeUndefined();
        expect(await told({}, mirror({}, ['bob@example.org']))).toBeUndefined();
        expect(await told({ chat: 'team@conf.another.im' }, mirror({}, [], ['team@conf.another.im']))).toBeUndefined();
        expect(await told({ archive_id: '', id: '', t: 0 })).toBeUndefined();
        expect(await told({ chat: '' })).toBeUndefined();
        const { rec } = await account();
        expect((await pushNotice({ kind: 'message', t: 'T', enc: 'AAAA' }, rec, mirror())).told).toBeUndefined();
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
