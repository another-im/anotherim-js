// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/state/store.js';
import { stickers } from '../src/state/stickers.js';
import { STICKER_MAX_INPUT, STICKER_TIMEOUT_MS, canvasWebp, isWebp, stickerFromUrl, stickerNameOfUrl, stickerPicture, stickerSource, stillSource, webpName } from '../src/state/sticker-webp.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * A picture added as a sticker goes up as lossless WebP (the user,
 * 2026-10-29): the shell's `sticker_webp` where there is one, a canvas in
 * the browser, and on any failure the file as it was picked.
 */

const ACC = 'ann@another.im';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 2, 0, 0, 0, 2, 8, 6, 0, 0, 0]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c]);
const ascii = (s: string) => new TextEncoder().encode(s);

afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('what may be converted', () => {
    it('takes PNG, JPEG, GIF and WebP by their magic bytes, and nothing else', () => {
        expect(stickerSource(PNG)).toBe(true);
        expect(stickerSource(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
        expect(stickerSource(ascii('GIF89a....'))).toBe(true);
        expect(stickerSource(ascii('GIF87a....'))).toBe(true);
        expect(stickerSource(WEBP)).toBe(true);
        expect(stickerSource(ascii("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBe(false);
        expect(stickerSource(ascii('RIFF\0\0\0\0WAVE'))).toBe(false);
        expect(stickerSource(new Uint8Array([0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66]))).toBe(false);
        expect(stickerSource(new Uint8Array([0x89, 0x50]))).toBe(false);
        expect(stickerSource(new Uint8Array())).toBe(false);
        expect(isWebp(WEBP.subarray(0, 11))).toBe(false);
    });

    it('names the WebP after the picture', () => {
        expect(webpName('duck.png')).toBe('duck.webp');
        expect(webpName('photo.final.JPG')).toBe('photo.final.webp');
        expect(webpName('noext')).toBe('noext.webp');
        expect(webpName('.png')).toBe('sticker.webp');
        expect(webpName('')).toBe('sticker.webp');
        expect(webpName('dir.d/file')).toBe('dir.d/file.webp');
    });
});

describe('the shell\'s conversion', () => {
    it('answers the WebP under a .webp name', async () => {
        const stickerWebp = vi.fn(async () => WEBP);
        const got = await stickerPicture(new File([PNG], 'duck.png'), { stickerWebp });
        expect(stickerWebp).toHaveBeenCalledWith(PNG);
        expect(got).toEqual({ name: 'duck.webp', bytes: WEBP });
    });

    it('keeps the original when the shell refuses, answers nothing, or answers something not WebP', async () => {
        for (const stickerWebp of [vi.fn(async () => Promise.reject(new Error('the conversion panicked'))), vi.fn(async () => new Uint8Array()), vi.fn(async () => PNG)]) {
            const got = await stickerPicture(new File([PNG], 'duck.png'), { stickerWebp });
            expect(stickerWebp).toHaveBeenCalledTimes(1);
            expect(got).toEqual({ name: 'duck.png', bytes: PNG });
        }
    });

    it('never asks for what is not a picture it takes, nor one past the size cap, nor an empty file', async () => {
        const stickerWebp = vi.fn(async () => WEBP);
        const svg = ascii('<svg/>');
        expect(await stickerPicture(new File([svg], 'a.svg'), { stickerWebp })).toEqual({ name: 'a.svg', bytes: svg });
        const big = new Uint8Array(STICKER_MAX_INPUT + 1);
        big.set(PNG);
        expect((await stickerPicture(new File([big], 'big.png'), { stickerWebp })).name).toBe('big.png');
        expect(await stickerPicture(new File([], ''), { stickerWebp })).toEqual({ name: 'sticker', bytes: new Uint8Array() });
        expect(stickerWebp).not.toHaveBeenCalled();
    });

    it('keeps the original when the shell takes too long', async () => {
        vi.useFakeTimers();
        const stickerWebp = vi.fn(() => new Promise<Uint8Array>(() => undefined));
        const got = stickerPicture(new File([PNG], 'slow.png'), { stickerWebp });
        await vi.advanceTimersByTimeAsync(STICKER_TIMEOUT_MS + 1);
        expect((await got).name).toBe('slow.png');
    });
});

describe('the browser\'s conversion', () => {
    function canvas(type: string) {
        const drawImage = vi.fn();
        const convertToBlob = vi.fn(async () => new Blob([type === 'image/webp' ? WEBP : PNG], { type }));
        const made: number[][] = [];
        class FakeOffscreen {
            constructor(w: number, h: number) {
                made.push([w, h]);
            }
            getContext() {
                return { drawImage, imageSmoothingEnabled: false, imageSmoothingQuality: 'low' };
            }
            convertToBlob = convertToBlob;
        }
        const close = vi.fn();
        const decode = vi.fn(async () => ({ width: 1024, height: 256, close }));
        vi.stubGlobal('OffscreenCanvas', FakeOffscreen);
        vi.stubGlobal('createImageBitmap', decode);
        return { drawImage, convertToBlob, made, close, decode };
    }

    it('keeps the original where there is no decoder (as in this test DOM)', async () => {
        vi.stubGlobal('createImageBitmap', undefined);
        expect(await canvasWebp(PNG)).toBeNull();
        expect((await stickerPicture(new File([PNG], 'duck.png'), {})).name).toBe('duck.png');
    });

    it('draws it fitted into 512 px and encodes WebP', async () => {
        const c = canvas('image/webp');
        const got = await stickerPicture(new File([PNG], 'wide.png'), {});
        expect(got).toEqual({ name: 'wide.webp', bytes: WEBP });
        expect(c.made).toEqual([[512, 128]]);
        expect(c.drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 512, 128);
        expect(c.convertToBlob).toHaveBeenCalledWith({ type: 'image/webp', quality: 1 });
        expect(c.close).toHaveBeenCalled();
    });

    it('keeps the original when the encoder answers another type (Safari\'s PNG)', async () => {
        canvas('image/png');
        expect((await stickerPicture(new File([PNG], 'duck.png'), {})).bytes).toEqual(PNG);
    });

    it('decodes nothing whose header says it is past 8192 a side', async () => {
        const c = canvas('image/webp');
        const huge = PNG.slice();
        huge.set([0, 0, 0x30, 0], 16); // 12288 wide
        expect(await canvasWebp(huge)).toBeNull();
        expect(c.decode).not.toHaveBeenCalled();
    });

    it('keeps the original when the browser cannot decode it', async () => {
        canvas('image/webp');
        vi.stubGlobal('createImageBitmap', vi.fn(async () => Promise.reject(new DOMException('bad', 'InvalidStateError'))));
        expect((await stickerPicture(new File([PNG], 'bad.png'), {})).name).toBe('bad.png');
    });
});

describe('adding pictures', () => {
    async function setup(stickerWebp?: (b: Uint8Array) => Promise<Uint8Array>) {
        const { transport, backend } = await fakeBackend();
        const put = vi.fn(async (name: string, _bytes: Uint8Array) => `/tmp/${name}`);
        const drop = vi.fn(async () => undefined);
        (transport as unknown as { files: unknown }).files = { put, drop, scratch: vi.fn(), take: vi.fn(), ...(stickerWebp ? { stickerWebp } : {}) };
        const store = new Store(backend);
        return { transport, store, put };
    }

    it('to a held pack puts each picture as its WebP, and a refused one as it was', async () => {
        const stickerWebp = vi.fn(async (b: Uint8Array) => (b[1] === 0x50 ? WEBP : Promise.reject(new Error('no'))));
        const { transport, store, put } = await setup(stickerWebp);
        const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1]);
        const adding = stickers(store).addFiles(ACC, 'mine', [new File([PNG], 'duck.png'), new File([jpeg], 'cat.jpg')]);
        for (let i = 0; i < 6; i++) await flush();
        expect(put.mock.calls).toEqual([
            ['duck.webp', WEBP],
            ['cat.jpg', jpeg],
        ]);
        expect(transport.calls('stickers', 'add_files').map(([a]) => a)).toEqual([{ acc: ACC, paths: ['/tmp/duck.webp', '/tmp/cat.jpg'], pack_id: 'mine' }]);
        transport.answer('stickers', 'add_files', { ids: ['a', 'b'], pack_id: 'mine-2' });
        await flush();
        transport.answer('stickers', 'packs', [] as never);
        await adding;
    });

    it('to a new pack likewise', async () => {
        const { transport, store, put } = await setup(async () => WEBP);
        const making = stickers(store).createPack(ACC, 'Ducks', '', [new File([PNG], 'duck.png')]);
        for (let i = 0; i < 6; i++) await flush();
        expect(put.mock.calls).toEqual([['duck.webp', WEBP]]);
        expect(transport.calls('stickers', 'create_pack').map(([a]) => a)).toEqual([{ acc: ACC, name: 'Ducks', files: [{ path: '/tmp/duck.webp' }] }]);
        transport.answer('stickers', 'create_pack', 'ducks');
        await making;
    });
});

describe('a sticker saved by its link', () => {
    const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1]);
    const GIF = ascii('GIF89a....');

    it('is converted only from a still PNG or JPEG', () => {
        expect(stillSource(PNG)).toBe(true);
        expect(stillSource(JPEG)).toBe(true);
        expect(stillSource(GIF)).toBe(false);
        expect(stillSource(WEBP)).toBe(false);
        expect(stillSource(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]))).toBe(false); // webm
        expect(stillSource(new Uint8Array([0x89, 0x50]))).toBe(false);
    });

    it('is named as libtacky names a fetched one', () => {
        expect(stickerNameOfUrl('https://up.another.im/abc/duck.png')).toBe('duck');
        expect(stickerNameOfUrl('https://up.another.im/abc/%D0%BA%D0%BE%D1%82.final.jpg?x=1#k')).toBe('кот.final');
        expect(stickerNameOfUrl('https://up.another.im/abc/a%E2%80%AEb.png')).toBe('ab');
        expect(stickerNameOfUrl('https://up.another.im/')).toBe('sticker');
        expect(stickerNameOfUrl('https://up.another.im')).toBe('sticker');
        expect(stickerNameOfUrl('https://up.another.im/%E0%A4%A.png')).toBe('%E0%A4%A');
    });

    it('a PNG or JPEG fetched, capped, and made WebP', async () => {
        const get = vi.fn(async () => PNG.slice().buffer);
        const stickerWebp = vi.fn(async () => WEBP);
        expect(await stickerFromUrl('https://up.another.im/x/duck.png', { stickerWebp }, get)).toEqual({ name: 'duck.webp', bytes: WEBP });
        expect(get).toHaveBeenCalledWith('https://up.another.im/x/duck.png', STICKER_MAX_INPUT);
        expect(await stickerFromUrl('https://up.another.im/x/cat.jpg', { stickerWebp }, async () => JPEG)).toEqual({ name: 'cat.webp', bytes: WEBP });
    });

    it('nothing for anything else, a failed fetch or a failed conversion: the link goes as before', async () => {
        const stickerWebp = vi.fn(async () => WEBP);
        expect(await stickerFromUrl('https://h/a.gif', { stickerWebp }, async () => GIF)).toBeNull();
        expect(await stickerFromUrl('https://h/a.webp', { stickerWebp }, async () => WEBP)).toBeNull();
        expect(await stickerFromUrl('https://h/a.png', { stickerWebp }, async () => new Uint8Array())).toBeNull();
        expect(await stickerFromUrl('https://h/a.png', { stickerWebp }, async () => Promise.reject(new Error('404')))).toBeNull();
        const big = new Uint8Array(STICKER_MAX_INPUT + 1);
        big.set(PNG);
        expect(await stickerFromUrl('https://h/a.png', { stickerWebp }, async () => big)).toBeNull();
        const get = vi.fn(async () => PNG);
        expect(await stickerFromUrl('xmpp:x@y', { stickerWebp }, get)).toBeNull();
        expect(get).not.toHaveBeenCalled();
        expect(stickerWebp).not.toHaveBeenCalled();
        expect(await stickerFromUrl('https://h/a.png', { stickerWebp: async () => PNG }, async () => PNG)).toBeNull();
        expect(await stickerFromUrl('https://h/a.png', { stickerWebp: async () => Promise.reject(new Error('no')) }, async () => PNG)).toBeNull();
    });
});
