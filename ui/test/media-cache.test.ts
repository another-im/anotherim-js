import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TackyApi } from '../src/protocol/api.js';
import { httpGet } from '../src/protocol/http.js';
import { thumbnail } from '../src/protocol/thumbs.js';
import { Attachments } from '../src/state/attachments.js';
import { DESKTOP_QUOTA, defaultMediaQuota, MediaCache, PHONE_QUOTA } from '../src/state/media-cache.js';
import { WAIT } from './timing.js';

/*
 * The media cache (the user, 2026-11-28: "open an image, switch chat, come
 * back -- it loads again. Implement a media cache: a RAM cache for media
 * with a quota; when over the quota, drop entries"): what was drawn stays in
 * memory with its object URL, byte-accounted, least recently used dropped
 * first, never while shown.
 */

function fakeUrls() {
    let n = 0;
    const revoked: string[] = [];
    return {
        revoked,
        urls: {
            create: () => `blob:fake-${++n}`,
            revoke: (src: string) => void revoked.push(src),
        },
    };
}

const bytes = (n: number) => new Blob([new Uint8Array(n)]);

describe('MediaCache', () => {
    it('accounts every byte it holds, blob and poster', () => {
        const { urls } = fakeUrls();
        const c = new MediaCache(1000, urls);
        c.put('a', { blob: bytes(100) });
        c.put('b', { blob: bytes(50), posterBlob: bytes(20) });
        expect(c.bytes).toBe(170);
        expect(c.size).toBe(2);
        c.delete('b');
        expect(c.bytes).toBe(100);
    });

    it('drops the least recently used first when over the quota, revoking only then', () => {
        const { urls, revoked } = fakeUrls();
        const c = new MediaCache(250, urls);
        const a = c.put('a', { blob: bytes(60) })!;
        const b = c.put('b', { blob: bytes(60) })!;
        c.put('c', { blob: bytes(60) });
        expect(revoked).toEqual([]);
        // `a` used again: `b` is now the one looked at longest ago.
        expect(c.get('a')?.src).toBe(a.src);
        c.put('d', { blob: bytes(60) });
        c.put('e', { blob: bytes(60) });
        expect(c.has('b')).toBe(false);
        expect(revoked).toEqual([b.src]);
        expect(c.has('a')).toBe(true);
        expect(c.bytes).toBeLessThanOrEqual(250);
        expect(c.evictions).toBe(1);
    });

    it('never evicts a pinned entry, and evicts it once unpinned when still over', () => {
        const { urls, revoked } = fakeUrls();
        const c = new MediaCache(200, urls);
        const a = c.put('a', { blob: bytes(50) })!;
        c.pin(a.src);
        c.pin(a.src);
        c.put('b', { blob: bytes(50) });
        c.put('c', { blob: bytes(50) });
        c.put('d', { blob: bytes(50) });
        c.put('e', { blob: bytes(50) });
        expect(c.has('a')).toBe(true);
        expect(revoked).not.toContain(a.src);
        // Every other entry goes; the pinned one stays, over the quota.
        c.setQuota(40);
        expect(c.size).toBe(1);
        expect(c.has('a')).toBe(true);
        c.unpin(a.src);
        expect(c.has('a')).toBe(true); // one holder still shows it
        c.unpin(a.src);
        expect(c.has('a')).toBe(false);
        expect(revoked).toContain(a.src);
        expect(c.bytes).toBe(0);
    });

    it('keeps a shown entry rather than replacing it under its row', () => {
        const { urls, revoked } = fakeUrls();
        const c = new MediaCache(1000, urls);
        const a = c.put('a', { blob: bytes(10) })!;
        c.pin(a.src);
        expect(c.put('a', { blob: bytes(20) })?.src).toBe(a.src);
        c.unpin(a.src);
        const again = c.put('a', { blob: bytes(20) })!;
        expect(again.src).not.toBe(a.src);
        expect(revoked).toEqual([a.src]);
        expect(c.bytes).toBe(20);
    });

    it('does not keep one entry over a quarter of the quota', () => {
        const { urls } = fakeUrls();
        const c = new MediaCache(1000, urls);
        expect(c.put('big', { blob: bytes(251) })).toBeNull();
        expect(c.size).toBe(0);
        expect(c.put('ok', { blob: bytes(250) })).not.toBeNull();
    });

    it('knows the object URLs it owns, and forgets them with their entry', () => {
        const { urls } = fakeUrls();
        const c = new MediaCache(1000, urls);
        const a = c.put('a', { blob: bytes(10), posterBlob: bytes(5) })!;
        expect(c.owns(a.src) && c.owns(a.poster)).toBe(true);
        expect(c.keyOf(a.poster)).toBe('a');
        c.clear();
        expect(c.owns(a.src) || c.owns(a.poster)).toBe(false);
        expect(c.bytes).toBe(0);
    });

    it('takes a phone quota on a phone, a desktop one elsewhere', () => {
        expect(defaultMediaQuota('Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Mobile Safari/537.36')).toBe(PHONE_QUOTA);
        expect(defaultMediaQuota('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe(PHONE_QUOTA);
        expect(defaultMediaQuota('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)')).toBe(DESKTOP_QUOTA);
        expect(PHONE_QUOTA).toBe(48 * 1024 * 1024);
        expect(DESKTOP_QUOTA).toBe(128 * 1024 * 1024);
    });
});

// -- Attachments over the cache ------------------------------------------------

vi.mock('../src/protocol/http.js', async (orig) => ({
    ...(await orig<typeof import('../src/protocol/http.js')>()),
    httpGet: vi.fn(async () => new Uint8Array([9, 9, 9]).buffer),
}));

vi.mock('../src/protocol/thumbs.js', async (orig) => ({
    ...(await orig<typeof import('../src/protocol/thumbs.js')>()),
    tooManyPixels: vi.fn(async () => false),
    // A small picture: drawn as itself, the original (no scaled copy is kept in the store).
    thumbnail: vi.fn(async (blob: Blob) => ({ src: URL.createObjectURL(blob), blob, width: 200, height: 100, original: true })),
}));

const ACC = 'ann@example.org';
const FRIEND = 'friend@example.org';
const PIC = 'https://upload.example.org/a/small.png';

function counters() {
    return { thumbAsks: 0, matches: 0, reads: 0 };
}

function fakeApi(n: ReturnType<typeof counters>) {
    return {
        settingGet: async () => '',
        fileThumbnail: async () => {
            n.thumbAsks++;
            return null;
        },
        fileKeepThumbnail: () => {},
        fileUncache: () => {},
        fileRead: async () => {
            n.reads++;
            throw new Error('not on disk');
        },
    } as unknown as TackyApi;
}

function fakeCaches(n: ReturnType<typeof counters>) {
    const held = new Map<string, ArrayBuffer>();
    const cache = {
        match: async (u: string) => {
            n.matches++;
            return held.has(u) ? new Response(held.get(u)!.slice(0)) : undefined;
        },
        put: async (u: string, r: Response) => void held.set(u, await r.arrayBuffer()),
        delete: async (u: string) => held.delete(u),
    };
    (globalThis as { caches?: unknown }).caches = { open: async () => cache, delete: async () => true };
}

function attachments(api: TackyApi): Attachments {
    const a = new Attachments(api, () => {});
    a.useAccount(() => ACC);
    a.useOwnDomain(() => 'example.org');
    a.useContactTest((jid) => jid === FRIEND);
    return a;
}

async function until(done: () => boolean, ms = WAIT.timeout): Promise<void> {
    const deadline = Date.now() + ms;
    while (!done()) {
        if (Date.now() > deadline) throw new Error('it never settled');
        await new Promise((r) => setTimeout(r, 2));
    }
}

beforeEach(() => {
    vi.mocked(httpGet).mockClear();
    vi.mocked(thumbnail).mockClear();
});

afterEach(() => {
    delete (globalThis as { caches?: unknown }).caches;
    vi.restoreAllMocks();
});

describe('Attachments with the media cache', () => {
    it('draws a picture again from memory after a chat switch, in under 50 ms, with no request, read, store ask or decode', async () => {
        const n = counters();
        fakeCaches(n);
        const a = attachments(fakeApi(n));
        a.want(PIC, { auto: true, from: FRIEND, mime: 'image/png' });
        await until(() => a.get(PIC)?.state === 'done');
        const first = a.get(PIC)!.src;
        const before = { ...n };
        expect(httpGet).toHaveBeenCalledTimes(1);

        const revoke = vi.spyOn(URL, 'revokeObjectURL');
        a.release();
        // Let go of, not revoked: the cache still holds it.
        expect(revoke).not.toHaveBeenCalledWith(first);
        expect(a.get(PIC)).toBeUndefined();

        const t0 = performance.now();
        a.want(PIC, { auto: true, from: FRIEND, mime: 'image/png' });
        const took = performance.now() - t0;
        expect(a.get(PIC)).toMatchObject({ state: 'done', src: first, width: 200, height: 100 });
        expect(took).toBeLessThan(50);
        expect(n).toEqual(before);
        expect(httpGet).toHaveBeenCalledTimes(1);
        expect(thumbnail).toHaveBeenCalledTimes(1);
        expect(a.cacheStats()).toMatchObject({ entries: 1, bytes: 3 });
    });

    it('opens the original again from memory: the same url, nothing read twice', async () => {
        const n = counters();
        fakeCaches(n);
        const a = attachments(fakeApi(n));
        a.want(PIC, { auto: true, from: FRIEND, mime: 'image/png' });
        await until(() => a.get(PIC)?.state === 'done');
        const src = await a.full(PIC, 'image/png');
        const reads = n.matches;
        a.revoke(src);
        a.release();
        const t0 = performance.now();
        expect(await a.full(PIC, 'image/png')).toBe(src);
        expect(performance.now() - t0).toBeLessThan(50);
        expect(n.matches).toBe(reads);
        expect(httpGet).toHaveBeenCalledTimes(1);
    });

    it('revokes an object URL only when its entry is evicted, never while it is shown', async () => {
        const n = counters();
        fakeCaches(n);
        const a = attachments(fakeApi(n));
        // Room for one 3-byte picture per quarter: the quota is 12 bytes.
        a.useMediaQuota(12);
        const urls = ['https://upload.example.org/1.png', 'https://upload.example.org/2.png', 'https://upload.example.org/3.png',
            'https://upload.example.org/4.png', 'https://upload.example.org/5.png'];
        for (const u of urls) a.want(u, { auto: true, from: FRIEND, mime: 'image/png' });
        await until(() => urls.every((u) => a.get(u)?.state === 'done'));
        const shown = urls.map((u) => a.get(u)!.src);
        const revoke = vi.spyOn(URL, 'revokeObjectURL');
        // All five on screen: over the quota (15 > 12), and none evicted.
        expect(a.cacheStats()).toMatchObject({ entries: 5, bytes: 15, evictions: 0 });
        a.release();
        // Unpinned: the least recently used goes, just enough to be under.
        expect(revoke).toHaveBeenCalledTimes(1);
        expect(revoke).toHaveBeenCalledWith(shown[0]);
        expect(a.cacheStats()).toMatchObject({ entries: 4, bytes: 12, evictions: 1 });
        // The four left are drawn from memory; the first is read again.
        a.want(urls[4]!, { auto: true, from: FRIEND, mime: 'image/png' });
        expect(a.get(urls[4]!)?.src).toBe(shown[4]);
    });

    it('forgets a file from memory too', async () => {
        const n = counters();
        fakeCaches(n);
        const a = attachments(fakeApi(n));
        a.want(PIC, { auto: true, from: FRIEND, mime: 'image/png' });
        await until(() => a.get(PIC)?.state === 'done');
        await a.forget(PIC);
        expect(a.cacheStats().entries).toBe(0);
    });
});
