import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TackyApi } from '../src/protocol/api.js';
import { httpGet } from '../src/protocol/http.js';
import { thumbnail } from '../src/protocol/thumbs.js';
import { Attachments } from '../src/state/attachments.js';
import { WAIT } from './timing.js';

/*
 * The thumbnails a row draws are kept (the user, 2026-10-02: "previews
 * generated each time we load chat", and a picture loaded by hand fetched
 * again after a chat switch): in memory across chat switches, in the
 * account's store (`file set_thumbnail` / `get_thumbnail`) across runs,
 * and bytes already in the cache are drawn whatever the autofetch policy
 * says, since drawing them asks nobody for anything.
 */

vi.mock('../src/protocol/http.js', async (orig) => ({
    ...(await orig<typeof import('../src/protocol/http.js')>()),
    httpGet: vi.fn(async () => new Uint8Array([9, 9, 9]).buffer),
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
/** On the account's own server: fetched under the default policy. */
const OWN = 'https://upload.example.org/a/pic.png';
/** A contact: their files come by themselves (strangers' never, since 0.7.5). */
const FRIEND = 'friend@example.org';
/** Elsewhere, from a stranger: refused under the default policy. */
const FOREIGN = 'https://files.elsewhere.net/b/pic.png';

type Kept = { bytes: Uint8Array; mime: string; width: number; height: number };

function fakeApi(store: Map<string, Kept>, answer = true) {
    const log: string[] = [];
    const api = {
        settingGet: async () => '',
        fileThumbnail: (_acc: string, url: string) => {
            log.push(`get ${url}`);
            if (!answer) return new Promise(() => {});
            return Promise.resolve(store.get(url) ?? null);
        },
        fileKeepThumbnail: (_acc: string, url: string, bytes: Uint8Array, mime: string, width: number, height: number) => {
            log.push(`set ${url} ${mime} ${width}x${height} ${bytes.length}`);
            store.set(url, { bytes, mime, width, height });
        },
        fileUncache: (_acc: string, url: string) => {
            log.push(`uncache ${url}`);
            store.delete(url);
        },
        fileRead: async () => {
            throw new Error('not on disk');
        },
    } as unknown as TackyApi;
    return { api, log };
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

/** A Cache API holding what `put` is given. */
function fakeCaches() {
    const held = new Map<string, ArrayBuffer>();
    const cache = {
        match: async (u: string) => (held.has(u) ? new Response(held.get(u)!.slice(0)) : undefined),
        put: async (u: string, r: Response) => {
            held.set(u, await r.arrayBuffer());
        },
        delete: async (u: string) => held.delete(u),
    };
    (globalThis as { caches?: unknown }).caches = { open: async () => cache, delete: async () => true };
    return held;
}

beforeEach(() => {
    vi.mocked(httpGet).mockClear();
    vi.mocked(thumbnail).mockClear();
});

afterEach(() => {
    delete (globalThis as { caches?: unknown }).caches;
    vi.useRealTimers();
});

describe('a thumbnail once drawn', () => {
    it('is kept in the store and drawn again from memory after a chat switch, with nothing read or decoded', async () => {
        const store = new Map<string, Kept>();
        const { api, log } = fakeApi(store);
        const a = attachments(api);
        a.want(OWN, { auto: true, from: FRIEND, mime: 'image/png' });
        await until(() => a.get(OWN)?.state === 'done');
        await until(() => store.has(OWN));
        expect(log).toEqual([`get ${OWN}`, `set ${OWN} image/webp 4000x3000 3`]);
        expect(httpGet).toHaveBeenCalledTimes(1);

        a.release();
        expect(a.get(OWN)).toBeUndefined();
        a.want(OWN, { auto: true, from: FRIEND, mime: 'image/png' });
        // At once: memory, not the store, the cache or the network.
        expect(a.get(OWN)).toMatchObject({ state: 'done', width: 4000, height: 3000 });
        expect(httpGet).toHaveBeenCalledTimes(1);
        expect(thumbnail).toHaveBeenCalledTimes(1);
        expect(log).toHaveLength(2);
    });

    it("is kept in the store of the account it was fetched for, another in front once it is decoded", async () => {
        const kept: string[] = [];
        const { api } = fakeApi(new Map());
        (api as unknown as { fileKeepThumbnail: unknown }).fileKeepThumbnail = async (acc: string) => void kept.push(acc);
        const a = attachments(api);
        let front = ACC;
        a.useAccount(() => front);
        const scaled = await thumbnail(new Blob([]));
        let decoded!: () => void;
        vi.mocked(thumbnail).mockReturnValueOnce(new Promise((r) => (decoded = () => r(scaled))));
        vi.mocked(thumbnail).mockClear();
        a.want(OWN, { auto: true, from: FRIEND, mime: 'image/png' });
        await until(() => vi.mocked(thumbnail).mock.calls.length > 0);
        front = 'other@example.org';
        decoded();
        await until(() => kept.length > 0);
        expect(kept).toEqual([ACC]);
    });

    it('is drawn from the store in the next run, before any request', async () => {
        const store = new Map<string, Kept>([[OWN, { bytes: new Uint8Array([7, 7]), mime: 'image/webp', width: 640, height: 480 }]]);
        const { api, log } = fakeApi(store);
        const a = attachments(api);
        a.want(OWN, { auto: true, from: FRIEND, mime: 'image/png' });
        await until(() => a.get(OWN)?.state === 'done');
        expect(a.get(OWN)).toMatchObject({ width: 640, height: 480 });
        expect(httpGet).not.toHaveBeenCalled();
        expect(thumbnail).not.toHaveBeenCalled();
        expect(log).toEqual([`get ${OWN}`]);
    });

    it('is drawn even where the policy refuses the fetch, since drawing it asks nobody', async () => {
        const store = new Map<string, Kept>([[FOREIGN, { bytes: new Uint8Array([5]), mime: 'image/webp', width: 10, height: 20 }]]);
        const { api } = fakeApi(store);
        const a = attachments(api);
        a.want(FOREIGN, { auto: true, from: 'stranger@elsewhere.net', mime: 'image/jpeg' });
        expect(a.get(FOREIGN)?.state).toBe('idle');
        await until(() => a.get(FOREIGN)?.state === 'done');
        expect(httpGet).not.toHaveBeenCalled();
    });

    it('goes with the file when the reader drops it, from memory and from the store', async () => {
        const store = new Map<string, Kept>();
        const { api, log } = fakeApi(store);
        const a = attachments(api);
        a.want(OWN, { auto: true, from: FRIEND, mime: 'image/png' });
        await until(() => store.has(OWN));
        await a.forget(OWN);
        expect(log.at(-1)).toBe(`uncache ${OWN}`);
        expect(store.has(OWN)).toBe(false);
        a.release();
        a.want(OWN, { auto: true, from: FRIEND, mime: 'image/png' });
        await until(() => a.get(OWN)?.state === 'done');
        // Fetched and drawn again, since nothing was kept.
        expect(httpGet).toHaveBeenCalledTimes(2);
    });

    it('is not waited for when the store does not answer', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout'] });
        const { api } = fakeApi(new Map(), false);
        const a = attachments(api);
        a.want(OWN, { auto: true, from: FRIEND, mime: 'image/png' });
        await vi.advanceTimersByTimeAsync(1600);
        vi.useRealTimers();
        await until(() => a.get(OWN)?.state === 'done');
        expect(httpGet).toHaveBeenCalledTimes(1);
    });
});

describe('the wait for the store', () => {
    it('leaves no timer behind once the store has answered', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const store = new Map<string, Kept>([[OWN, { bytes: new Uint8Array([7, 7]), mime: 'image/webp', width: 640, height: 480 }]]);
        const { api } = fakeApi(store);
        const a = attachments(api);
        a.want(OWN, { auto: true, from: FRIEND, mime: 'image/png' });
        await vi.advanceTimersByTimeAsync(10);
        expect(a.get(OWN)?.state).toBe('done');
        expect(vi.getTimerCount()).toBe(0);
    });
});

describe('our own picture, sent by path', () => {
    /*
     * The user, 2026-10-25: "when open a chat (i tried chat with myself) -
     * the attachment previews are in place. but then it blinks with blue
     * for 0.5 sec and then shows again". Our own picture is not under the
     * policy, and was read from its path and decoded again on every open;
     * a row's own ask (`draw`) takes the kept thumbnail as `auto` does.
     */
    function reading(api: TackyApi) {
        const count = { reads: 0 };
        (api as unknown as { fileRead: () => Promise<Uint8Array> }).fileRead = async () => {
            count.reads++;
            return new Uint8Array([4, 4, 4]);
        };
        return count;
    }

    it('is drawn again from memory after a chat switch, with its original not read again', async () => {
        const { api } = fakeApi(new Map());
        const count = reading(api);
        const a = attachments(api);
        a.want(OWN, { draw: true, mime: 'image/png', path: '/outbox/pic.png' });
        await until(() => a.get(OWN)?.state === 'done');
        expect(count.reads).toBe(1);
        a.release();
        a.want(OWN, { draw: true, mime: 'image/png', path: '/outbox/pic.png' });
        expect(a.get(OWN)).toMatchObject({ state: 'done', width: 4000, height: 3000 });
        expect(count.reads).toBe(1);
        expect(thumbnail).toHaveBeenCalledTimes(1);
        expect(httpGet).not.toHaveBeenCalled();
    });

    it('is drawn from the store in the next run, before its path is read', async () => {
        const store = new Map<string, Kept>([[OWN, { bytes: new Uint8Array([7, 7]), mime: 'image/webp', width: 640, height: 480 }]]);
        const { api } = fakeApi(store);
        const count = reading(api);
        const a = attachments(api);
        a.want(OWN, { draw: true, mime: 'image/png', path: '/outbox/pic.png' });
        await until(() => a.get(OWN)?.state === 'done');
        expect(a.get(OWN)).toMatchObject({ width: 640, height: 480 });
        expect(count.reads).toBe(0);
        expect(thumbnail).not.toHaveBeenCalled();
    });

    it('is not stood in for by a kept thumbnail on a tap: that is the reader asking for the picture', async () => {
        const { api, log } = fakeApi(new Map());
        const a = attachments(api);
        a.want(OWN, { mime: 'image/png' });
        await until(() => a.get(OWN)?.state === 'done');
        expect(log.some((l) => l.startsWith('get '))).toBe(false);
    });
});

describe('a picture loaded by hand', () => {
    it('is drawn from the cache on the next visit, where the policy alone would leave it at "Tap to load"', async () => {
        const held = fakeCaches();
        const { api } = fakeApi(new Map());
        const a = attachments(api);
        // The reader's tap: fetched whatever the policy, and cached as served.
        a.want(FOREIGN, { mime: 'application/pdf' });
        await until(() => a.get(FOREIGN)?.state === 'done');
        expect(held.has(FOREIGN)).toBe(true);
        expect(httpGet).toHaveBeenCalledTimes(1);

        a.release();
        a.want(FOREIGN, { auto: true, from: 'stranger@elsewhere.net', mime: 'application/pdf' });
        // From the media cache, at once: drawing it asks nobody for anything.
        expect(a.get(FOREIGN)?.state).toBe('done');
        expect(httpGet).toHaveBeenCalledTimes(1);

        // Out of memory, the browser's cache still has it: idle, then drawn.
        a.release();
        a.useMediaQuota(0);
        a.want(FOREIGN, { auto: true, from: 'stranger@elsewhere.net', mime: 'application/pdf' });
        expect(a.get(FOREIGN)?.state).toBe('idle');
        await until(() => a.get(FOREIGN)?.state === 'done');
        expect(httpGet).toHaveBeenCalledTimes(1);
    });
});
