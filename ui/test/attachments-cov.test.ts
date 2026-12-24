import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TackyApi } from '../src/protocol/api.js';
import { Backend } from '../src/protocol/backend.js';
import type { InboundFrame, OutboundFrame } from '../src/protocol/frames.js';
import { aesgcmUrl, encryptMedia } from '../src/protocol/media.js';
import type { Transfer } from '../src/protocol/model.js';
import type { Transport } from '../src/protocol/transport.js';
import { Attachments, CACHE, localHost, UndecryptableAttachment } from '../src/state/attachments.js';
import { FakeXhr, installXhr, restoreXhr } from './state-cov-helpers-a.js';
import { fakeBackend } from './fake-transport.js';
import { AUTOFETCH, AUTOFETCH_FOREIGN, KEEP_DECRYPTED } from '../src/state/preferences.js';

/*
 * Attachments where the browser's cache storage is not what the page
 * hopes: refused outright (a private window), or holding the plaintext the
 * reader chose to keep, or a ciphertext that does not decrypt and a server
 * that sends the same again; our own upload whose bytes cannot be read
 * back; and a URL whose host cannot be parsed.
 */

class StubTransport implements Transport {
    sent: OutboundFrame[] = [];
    #onFrame: ((f: InboundFrame) => void) | null = null;
    async start(onFrame: (f: InboundFrame) => void) {
        this.#onFrame = onFrame;
    }
    async stop() {
        this.#onFrame = null;
    }
    send(frame: OutboundFrame) {
        this.sent.push(frame);
        const token = frame[3] as number | undefined;
        if (token === undefined) return;
        const key = `${frame[0]}.${frame[1]}`;
        const result = key === 'setting.get' ? '' : null;
        queueMicrotask(() => this.#onFrame?.(['result', token, result as never]));
    }
}

class FakeCache {
    map = new Map<string, ArrayBuffer>();
    async match(url: string) {
        const b = this.map.get(url);
        return b ? new Response(b.slice(0)) : undefined;
    }
    async put(url: string, r: Response) {
        this.map.set(url, await r.arrayBuffer());
    }
    async delete(url: string) {
        return this.map.delete(url);
    }
}

async function make() {
    const transport = new StubTransport();
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const seen = new Map<string, Transfer>();
    const a = new Attachments(new TackyApi(backend), (url, t) => seen.set(url, t));
    a.useOwnDomain(() => 'h');
    a.useAccount(() => 'me@h');
    return { a, seen, transport };
}

async function settled(seen: Map<string, Transfer>, url: string): Promise<Transfer> {
    for (let i = 0; i < 300; i++) {
        const t = seen.get(url);
        if (t && t.state !== 'active') return t;
        await new Promise((r) => setTimeout(r, 1));
    }
    throw new Error(`${url} never settled`);
}

const body = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;
const savedCreate = URL.createObjectURL;

beforeEach(() => {
    installXhr();
    URL.createObjectURL = () => 'blob:x';
});
afterEach(() => {
    restoreXhr();
    URL.createObjectURL = savedCreate;
    delete (globalThis as { caches?: unknown }).caches;
    vi.restoreAllMocks();
});

describe('a browser whose cache storage refuses', () => {
    beforeEach(() => {
        const refuse = async () => {
            throw new DOMException('no storage', 'SecurityError');
        };
        (globalThis as { caches?: unknown }).caches = { open: refuse, delete: refuse };
    });

    it('still fetches, shows and forgets an attachment, and turns the plaintext cache off', async () => {
        const { a, seen, transport } = await make();
        FakeXhr.answer = (x) => {
            x.response = body('a picture');
            x.finish(200);
        };
        a.want('https://h/pic.png', { mime: 'image/png' });
        expect((await settled(seen, 'https://h/pic.png')).state).toBe('done');
        expect(FakeXhr.calls.filter((c) => c.method === 'GET')).toHaveLength(1);

        a.applySetting('keep_attachments_decrypted', '1');
        expect(a.keepDecrypted).toBe(true);
        a.applySetting('keep_attachments_decrypted', '0');
        expect(a.keepDecrypted).toBe(false);

        await a.forget('https://h/pic.png');
        expect(transport.sent.some((f) => f[0] === 'file' && f[1] === 'uncache')).toBe(true);
        expect(a.get('https://h/pic.png')?.state ?? 'idle').toBe('idle');
    });
});

describe('a picture declaring more pixels than any camera makes (the audit of 2026-10-27, U10)', () => {
    it('is never decoded: the row fails with words that say so, and a small one is drawn', async () => {
        const { a, seen } = await make();
        const png = (w: number, h: number) => {
            const b = new Uint8Array(33);
            b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
            new DataView(b.buffer).setUint32(16, w);
            new DataView(b.buffer).setUint32(20, h);
            return b.buffer as ArrayBuffer;
        };
        FakeXhr.answer = (x) => {
            x.response = FakeXhr.calls.at(-1)!.url.includes('bomb') ? png(60_000, 60_000) : png(64, 64);
            x.finish(200);
        };
        a.want('https://h/bomb.png', { mime: 'image/png' });
        expect(await settled(seen, 'https://h/bomb.png')).toMatchObject({ state: 'failed', src: '', error: 'The picture is too large to show.' });
        a.want('https://h/small.png', { mime: 'image/png' });
        expect((await settled(seen, 'https://h/small.png')).state).toBe('done');
    });
});

describe('a browser with a cache', () => {
    let caches: Map<string, FakeCache>;
    beforeEach(() => {
        caches = new Map();
        const open = async (name: string) => {
            if (!caches.has(name)) caches.set(name, new FakeCache());
            return caches.get(name)!;
        };
        (globalThis as { caches?: unknown }).caches = { open, delete: async (n: string) => caches.delete(n) };
    });

    it("draws an encrypted share from the plaintext the reader chose to keep, with no request", async () => {
        const enc = await encryptMedia(new TextEncoder().encode('kept picture'));
        const url = aesgcmUrl('https://h/GET/kept.png', enc);
        const plain = new FakeCache();
        plain.map.set('https://h/GET/kept.png', body('kept picture'));
        caches.set('anotherim-attachments-plain', plain);
        const { a, seen } = await make();
        a.applySetting('keep_attachments_decrypted', '1');
        a.want(url, { mime: 'image/png' });
        expect((await settled(seen, url)).state).toBe('done');
        expect(FakeXhr.calls).toEqual([]);
    });

    it('says a share cannot be decrypted when the cached copy and the fetched one both fail, and keeps neither', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const enc = await encryptMedia(new TextEncoder().encode('the real thing'));
        const url = aesgcmUrl('https://h/GET/bad.png', enc);
        const cipher = new FakeCache();
        cipher.map.set('https://h/GET/bad.png', body('not the file at all, not even close'));
        caches.set(CACHE, cipher);
        FakeXhr.answer = (x) => {
            x.response = body('still not the file, nor anything like it');
            x.finish(200);
        };
        const { a } = await make();
        await expect(a.bytes(url)).rejects.toBeInstanceOf(UndecryptableAttachment);
        expect(FakeXhr.calls.filter((c) => c.method === 'GET')).toHaveLength(1);
        expect(cipher.map.has('https://h/GET/bad.png')).toBe(false);
        warn.mockRestore();
    });
});

describe('our own upload', () => {
    it('is fetched like anyone else\'s when what was sent cannot be read back', async () => {
        const { a, seen } = await make();
        FakeXhr.answer = (x) => {
            x.response = body('mine');
            x.finish(200);
        };
        const sent = new Blob(['x']);
        sent.arrayBuffer = () => Promise.reject(new Error('the blob is gone'));
        await a.adopt('me@h', 'https://h/mine.png', new Blob(['mine'], { type: 'image/png' }), sent);
        expect((await settled(seen, 'https://h/mine.png')).state).toBe('done');
        expect(FakeXhr.calls.map((c) => c.url)).toEqual(['https://h/mine.png']);
    });
});

describe('hosts', () => {
    it('takes a URL whose host cannot be read for a local one, which no sticker comes from by itself', () => {
        expect(localHost('https://bad host/x.png')).toBe(true);
        expect(localHost('https://media.example.org/x.png')).toBe(false);
    });
});

describe('the policy read at the start', () => {
    it('does not undo what was followed while its reads were out', async () => {
        const { transport, backend } = await fakeBackend();
        const a = new Attachments(new TackyApi(backend), () => undefined);
        const loaded = a.loadPolicy();
        // Storage holds attachments plain and the reader picks Never, both
        // before the six answers come back with what was there before.
        a.applySetting(KEEP_DECRYPTED, '1');
        a.applySetting(AUTOFETCH, 'never');
        // The six go out as one `setting get_many`.
        const gets = transport.calls('setting', 'get_many');
        expect(gets).toHaveLength(1);
        expect(gets[0]![0].keys).toHaveLength(6);
        transport.answerSettings((key) => (key === AUTOFETCH ? 'everyone' : ''));
        await loaded;
        expect(a.keepDecrypted).toBe(true);
        // No migration of the older `everyone`; the foreign-host gate follows Never.
        expect(transport.calls('setting', 'set').map(([args]) => args)).toEqual([{ key: AUTOFETCH_FOREIGN, value: '0' }]);
    });
});
