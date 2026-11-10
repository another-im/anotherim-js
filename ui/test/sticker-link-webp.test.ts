// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/state/store.js';
import { stickers } from '../src/state/stickers.js';
import { STICKER_MAX_INPUT } from '../src/state/sticker-webp.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * "Save sticker" and "Add sticker from link" (`Stickers.add`): a PNG or
 * JPEG at the link goes into the pack as a still WebP, added as a file
 * (`stickers add -path`); anything else, or no way to convert, by its link.
 */

const got = vi.hoisted(() => ({ bytes: new Uint8Array() as Uint8Array | Error }));
const httpGet = vi.hoisted(() => vi.fn());
vi.mock('../src/protocol/http.js', async (importOriginal) => {
    const real = await importOriginal<typeof import('../src/protocol/http.js')>();
    return { ...real, httpGet };
});

const ACC = 'ann@another.im';
const URL_ = 'https://up.another.im/abc/duck.png';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 2, 0, 0, 0, 2, 8, 6, 0, 0, 0]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c]);
const GIF = new TextEncoder().encode('GIF89a....');

afterEach(() => {
    httpGet.mockReset();
});

async function setup(withFiles = true) {
    httpGet.mockImplementation(async () => {
        if (got.bytes instanceof Error) throw got.bytes;
        return got.bytes.slice().buffer;
    });
    const { transport, backend } = await fakeBackend();
    const put = vi.fn(async (name: string, _bytes: Uint8Array) => `/tmp/${name}`);
    const drop = vi.fn(async () => undefined);
    const stickerWebp = vi.fn(async () => WEBP);
    if (withFiles) (transport as unknown as { files: unknown }).files = { put, drop, scratch: vi.fn(), take: vi.fn(), stickerWebp };
    const store = new Store(backend);
    return { transport, store, put, drop, stickerWebp };
}

async function settle() {
    for (let i = 0; i < 8; i++) await flush();
}

describe('a sticker added by its link', () => {
    it('a PNG goes as its WebP, uploaded from a file and named as the link names it, and the copy dropped', async () => {
        got.bytes = PNG;
        const { transport, store, put, drop, stickerWebp } = await setup();
        const adding = stickers(store).add(ACC, URL_);
        await settle();
        expect(httpGet).toHaveBeenCalledWith(URL_, { acc: ACC, maxBytes: STICKER_MAX_INPUT });
        expect(stickerWebp).toHaveBeenCalledWith(PNG);
        expect(put.mock.calls).toEqual([['duck.webp', WEBP]]);
        expect(transport.calls('stickers', 'add').map(([a]) => a)).toEqual([{ acc: ACC, path: '/tmp/duck.webp', name: 'duck' }]);
        expect(drop).not.toHaveBeenCalled();
        transport.answer('stickers', 'add', 'sha-x');
        await adding;
        expect(drop).toHaveBeenCalledWith('/tmp/duck.webp');
    });

    it('a refused add still drops the copy, and is the error', async () => {
        got.bytes = PNG;
        const { transport, store, drop } = await setup();
        const adding = stickers(store).add(ACC, URL_);
        const failed = adding.then(() => '', (e: unknown) => String(e));
        await settle();
        transport.fail('stickers', 'add', 'quota');
        expect(await failed).toContain('quota');
        expect(drop).toHaveBeenCalledWith('/tmp/duck.webp');
    });

    it('a GIF, a failed fetch, or a build with no files goes by its link as before', async () => {
        for (const [bytes, withFiles] of [
            [GIF, true],
            [new Error('404'), true],
            [PNG, false],
        ] as const) {
            got.bytes = bytes;
            const { transport, store, put } = await setup(withFiles);
            const adding = stickers(store).add(ACC, URL_);
            await settle();
            expect(put).not.toHaveBeenCalled();
            expect(transport.calls('stickers', 'add').map(([a]) => a)).toEqual([{ acc: ACC, url: URL_ }]);
            transport.answer('stickers', 'add', 'sha-x');
            await adding;
        }
        expect(httpGet).toHaveBeenCalledTimes(2);
    });
});
