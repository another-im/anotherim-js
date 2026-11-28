import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TackyApi } from '../src/protocol/api.js';
import { httpGet } from '../src/protocol/http.js';
import { Attachments, FETCHES_AT_ONCE } from '../src/state/attachments.js';
import { clearMediaTimings, mediaTimings } from '../src/state/media-timing.js';
import { WAIT } from './timing.js';

/*
 * The first load of a chat's pictures (lane FL, 2026-11-28: "~5 s"): a
 * page of history asks for every picture at once, oldest first. The
 * pictures on screen are fetched before the others, at most
 * FETCHES_AT_ONCE run together, a picture a row says is in view goes
 * first, and the cache is written behind the picture rather than before it.
 */

const gets: Array<{ url: string; resolve: (b: ArrayBuffer) => void }> = [];
vi.mock('../src/protocol/http.js', async (orig) => ({
    ...(await orig<typeof import('../src/protocol/http.js')>()),
    // As the real one: a cancel ends it at once with an AbortError.
    httpGet: vi.fn(
        (url: string, o?: { signal?: AbortSignal }) =>
            new Promise<ArrayBuffer>((resolve, reject) => {
                gets.push({ url, resolve });
                o?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
            }),
    ),
}));

vi.mock('../src/protocol/thumbs.js', async (orig) => ({
    ...(await orig<typeof import('../src/protocol/thumbs.js')>()),
    thumbnail: vi.fn(async () => ({
        src: 'blob:scaled',
        blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/webp' }),
        width: 4000,
        height: 3000,
        original: false,
    })),
}));

const ACC = 'ann@example.org';
const FRIEND = 'friend@example.org';
const url = (n: number) => `https://upload.example.org/p/${n}.jpg`;

function attachments(kept: (url: string) => Promise<unknown> = async () => null): Attachments {
    const api = {
        settingGet: async () => '',
        fileThumbnail: (_acc: string, u: string) => kept(u),
        fileKeepThumbnail: async () => undefined,
        fileRead: async () => {
            throw new Error('not on disk');
        },
    } as unknown as TackyApi;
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

/** A Cache API whose writes wait until `release`d. */
function slowCaches() {
    const held = new Map<string, ArrayBuffer>();
    const waiting: Array<() => void> = [];
    const cache = {
        match: async (u: string) => (held.has(u) ? new Response(held.get(u)!.slice(0)) : undefined),
        put: async (u: string, r: Response) => {
            const bytes = await r.arrayBuffer();
            await new Promise<void>((go) => waiting.push(go));
            held.set(u, bytes);
        },
        delete: async (u: string) => held.delete(u),
    };
    (globalThis as { caches?: unknown }).caches = { open: async () => cache, delete: async () => true };
    return { held, release: () => waiting.splice(0).forEach((go) => go()), waiting };
}

const want = (a: Attachments, n: number) => a.want(url(n), { auto: true, draw: true, from: FRIEND, mime: 'image/jpeg' });

beforeEach(() => {
    gets.length = 0;
    vi.mocked(httpGet).mockClear();
    clearMediaTimings();
});

afterEach(() => {
    delete (globalThis as { caches?: unknown }).caches;
});

describe('a page of pictures asked at once', () => {
    it('starts at most FETCHES_AT_ONCE, the newest first, and the rest as those end', async () => {
        const a = attachments();
        for (let n = 0; n < 10; n++) want(a, n);
        await until(() => gets.length === FETCHES_AT_ONCE);
        await new Promise((r) => setTimeout(r, 20));
        expect(gets.map((g) => g.url)).toEqual([url(9), url(8), url(7), url(6)]);
        // Every one waits as `active`, its row's box showing it is coming.
        expect(a.get(url(0))?.state).toBe('active');
        gets[0]!.resolve(new Uint8Array([1]).buffer);
        await until(() => gets.length === FETCHES_AT_ONCE + 1);
        expect(gets[FETCHES_AT_ONCE]!.url).toBe(url(5));
    });

    it('fetches the pictures a row says are on screen first, and nothing else while they come', async () => {
        const a = attachments();
        for (let n = 0; n < 10; n++) want(a, n);
        a.inView(url(1));
        a.inView(url(0));
        await until(() => gets.length === 2);
        await new Promise((r) => setTimeout(r, 20));
        expect(gets.map((g) => g.url)).toEqual([url(0), url(1)]);
        gets[0]!.resolve(new Uint8Array([1]).buffer);
        await new Promise((r) => setTimeout(r, 20));
        expect(gets.length).toBe(2);
        // The last one on screen in: the rest, newest first, four at a time.
        gets[1]!.resolve(new Uint8Array([1]).buffer);
        await until(() => gets.length === 2 + FETCHES_AT_ONCE);
        expect(gets.slice(2).map((g) => g.url)).toEqual([url(9), url(8), url(7), url(6)]);
    });

    it('measures what is on screen when it orders them, with no observer to say so', async () => {
        const a = attachments();
        a.useOnScreen(() => [url(2), url(3)]);
        for (let n = 0; n < 10; n++) want(a, n);
        await until(() => gets.length === 2);
        await new Promise((r) => setTimeout(r, 20));
        expect(gets.map((g) => g.url).sort()).toEqual([url(2), url(3)]);
    });

    it('stops one off screen begun before the rows said what is on screen, and starts it again later', async () => {
        const a = attachments();
        for (let n = 0; n < 6; n++) want(a, n);
        await until(() => gets.length === FETCHES_AT_ONCE);
        const first = vi.mocked(httpGet).mock.calls.map((c) => c[1]!.signal!);
        // url(0) is on screen, and waiting: the four off screen make way.
        a.inView(url(0));
        await until(() => gets.length === FETCHES_AT_ONCE + 1);
        expect(first.every((sig) => sig.aborted)).toBe(true);
        expect(gets[FETCHES_AT_ONCE]!.url).toBe(url(0));
        // Stopped, not given up: still coming, never "Tap to load".
        for (const n of [5, 4, 3, 2]) expect(a.get(url(n))?.state).toBe('active');
        gets[FETCHES_AT_ONCE]!.resolve(new Uint8Array([1]).buffer);
        await until(() => a.get(url(0))?.state === 'done');
        // Then the others again, newest first.
        await until(() => gets.length === FETCHES_AT_ONCE * 2 + 1);
        expect(gets.slice(FETCHES_AT_ONCE + 1).map((g) => g.url)).toEqual([url(5), url(4), url(3), url(2)]);
    });

    it('stops one off screen running beside those on screen once the rows say which those are', async () => {
        const a = attachments();
        for (let n = 0; n < 6; n++) want(a, n);
        await until(() => gets.length === FETCHES_AT_ONCE);
        const signals = vi.mocked(httpGet).mock.calls.map((c) => c[1]!.signal!);
        // url(5), url(4), url(3) are on screen and running; url(2) is not.
        for (const n of [5, 4, 3]) a.inView(url(n));
        await new Promise((r) => setTimeout(r, 10));
        expect(signals.map((sig) => sig.aborted)).toEqual([false, false, false, true]);
        expect(a.get(url(2))?.state).toBe('active');
        expect(gets.length).toBe(FETCHES_AT_ONCE);
        for (const g of gets.slice(0, 3)) g.resolve(new Uint8Array([1]).buffer);
        await until(() => gets.length === FETCHES_AT_ONCE + 3);
        expect(gets.slice(FETCHES_AT_ONCE).map((g) => g.url)).toEqual([url(2), url(1), url(0)]);
    });

    it('lets the reader’s own tap through at once, and moves a waiting one ahead when tapped', async () => {
        const a = attachments();
        for (let n = 0; n < 10; n++) want(a, n);
        await until(() => gets.length === FETCHES_AT_ONCE);
        // url(0) is still waiting its turn; the reader taps it.
        a.want(url(0), { mime: 'image/jpeg' });
        gets[0]!.resolve(new Uint8Array([1]).buffer);
        await until(() => gets.length === FETCHES_AT_ONCE + 1);
        expect(gets[FETCHES_AT_ONCE]!.url).toBe(url(0));
        // A tap on one nobody asked for yet is not queued at all.
        a.want('https://upload.example.org/p/tapped.jpg', { mime: 'image/jpeg' });
        await until(() => gets.some((g) => g.url.endsWith('tapped.jpg')));
    });

    it('never starts one let go while it waited (a chat switch, a cancel)', async () => {
        const a = attachments();
        for (let n = 0; n < 8; n++) want(a, n);
        await until(() => gets.length === FETCHES_AT_ONCE);
        a.cancel(url(0));
        expect(a.get(url(0))?.state).toBe('idle');
        a.release();
        for (const g of gets.splice(0)) g.resolve(new Uint8Array([1]).buffer);
        await new Promise((r) => setTimeout(r, 30));
        expect(gets).toEqual([]);
    });
});

describe('the cache write', () => {
    it('does not hold the picture: drawn while the write is still under way, and read after it lands', async () => {
        const c = slowCaches();
        const a = attachments();
        want(a, 1);
        await until(() => gets.length === 1);
        gets[0]!.resolve(new Uint8Array([7, 7]).buffer);
        await until(() => a.get(url(1))?.state === 'done');
        // Drawn, and the write still waiting.
        expect(c.waiting.length).toBe(1);
        expect(c.held.size).toBe(0);
        const t = mediaTimings().find((m) => m.url === url(1))!;
        expect(t.at['download-done']).toBeDefined();
        expect(t.at.done).toBeDefined();
        expect(t.at.paint).toBeUndefined();
        // A reader of the same bytes meanwhile waits for the write, not the network.
        const full = a.full(url(1), 'image/jpeg');
        await new Promise((r) => setTimeout(r, 10));
        c.release();
        expect(await full).toMatch(/^blob:/);
        expect(httpGet).toHaveBeenCalledTimes(1);
        expect(c.held.size).toBe(1);
    });
});

describe('the kept thumbnail of a busy backend', () => {
    const thumb = { bytes: new Uint8Array([5, 5]), mime: 'image/webp', width: 40, height: 30 };

    it('is waited for briefly: the fetch starts without it, and a late one still draws the row and stops the fetch', async () => {
        let answer: (v: unknown) => void = () => {};
        const a = attachments(() => new Promise((r) => (answer = r)));
        const t0 = Date.now();
        want(a, 1);
        await until(() => gets.length === 1);
        const waited = Date.now() - t0;
        expect(waited).toBeGreaterThanOrEqual(100);
        expect(waited).toBeLessThan(1000);
        let aborted = false;
        const signal = vi.mocked(httpGet).mock.calls[0]![1]!.signal!;
        signal.addEventListener('abort', () => (aborted = true));
        answer(thumb);
        await until(() => a.get(url(1))?.state === 'done');
        expect(a.get(url(1))?.width).toBe(40);
        expect(aborted).toBe(true);
        // The aborted fetch does not take the drawn row back to "Tap to load".
        await new Promise((r) => setTimeout(r, 20));
        expect(a.get(url(1))?.state).toBe('done');
    });

    it('draws the row with no fetch at all when it answers in time', async () => {
        const a = attachments(async () => thumb);
        want(a, 2);
        await until(() => a.get(url(2))?.state === 'done');
        expect(httpGet).not.toHaveBeenCalled();
    });
});
