import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TackyApi } from '../src/protocol/api.js';
import type { Transfer } from '../src/protocol/model.js';
import { Attachments, CACHE } from '../src/state/attachments.js';

/*
 * A card's file where the shells keep it: on the backend's disk, never in
 * the page (forge #112). The card's Download is `file download`, the card
 * shows it as here by `file describe`, and Save, Open and Share get the
 * file as a path in the transfer folder (`toFile`): the page's own copy
 * written a piece at a time, else the backend's written out by `file export`.
 */

function make(opts: { held?: boolean; download?: () => Promise<string> } = {}) {
    const api = {
        fileDownload: vi.fn(opts.download ?? (async () => '')),
        fileHeld: vi.fn(async () => opts.held ?? true),
        fileExport: vi.fn(async () => undefined),
        fileCancelUrl: vi.fn(),
        fileUncache: vi.fn(),
        fileRead: vi.fn(async () => {
            throw new Error('never read into the page');
        }),
    };
    const files = {
        put: vi.fn(async () => '/xfer/put'),
        write: vi.fn(async (_place: string, name: string, _b: Blob | ReadableStream<Uint8Array>) => `/xfer/w-${name}`),
        scratch: vi.fn(async (name: string) => `/xfer/s-${name}`),
    };
    const seen = new Map<string, Transfer>();
    const a = new Attachments(api as unknown as TackyApi, (url, t) => seen.set(url, t));
    a.useAccount(() => 'me@h');
    a.useBackendFiles(files);
    return { a, api, files, seen };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('a card\'s file on the backend\'s disk', () => {
    it('is downloaded by the backend and done with nothing in the page', async () => {
        const { a, api, seen } = make();
        const url = 'https://up.h/film.mkv';
        a.held(url, 750_000_000);
        a.want(url, { mime: 'video/x-matroska' });
        await settle();
        await settle();
        expect(api.fileDownload).toHaveBeenCalledWith('me@h', url);
        expect(api.fileRead).not.toHaveBeenCalled();
        expect(seen.get(url)).toMatchObject({ state: 'done', src: '', total: 750_000_000 });
    });

    it('takes an untyped file the row never registered by its type alone, never a picture', async () => {
        const { a, api } = make();
        a.want('https://up.h/a.zip', { mime: 'application/zip' });
        await settle();
        expect(api.fileDownload).toHaveBeenCalledWith('me@h', 'https://up.h/a.zip');
        const { a: b, api: api2 } = make();
        vi.stubGlobal('caches', undefined);
        b.want('https://up.h/p.png', { mime: 'image/png' });
        await settle();
        expect(api2.fileDownload).not.toHaveBeenCalled();
    });

    it('ends idle when cancelled, the backend told', async () => {
        let finish: (v: string) => void = () => undefined;
        const { a, api, seen } = make({ held: false, download: () => new Promise<string>((r) => (finish = r)) });
        const url = 'https://up.h/big.iso';
        a.held(url);
        await settle();
        a.want(url, { mime: 'application/octet-stream' });
        expect(seen.get(url)?.state).toBe('active');
        a.progress(url, 10, 100);
        a.cancel(url);
        expect(api.fileCancelUrl).toHaveBeenCalledWith('me@h', url);
        finish('');
        await settle();
        await settle();
        expect(seen.get(url)?.state).toBe('idle');
    });

    it('fails with the backend\'s words', async () => {
        const { a, seen } = make({ download: async () => Promise.reject(new Error('file.download: the server answered 404')) });
        a.want('https://up.h/gone.bin', { mime: 'application/octet-stream' });
        await settle();
        await settle();
        expect(seen.get('https://up.h/gone.bin')).toMatchObject({ state: 'failed' });
    });

    it('is shown as here after a restart when the backend holds it, a direct one too', async () => {
        vi.stubGlobal('caches', undefined);
        const { a, api, seen } = make();
        a.held('p2p:abc/film.mkv', 5);
        await settle();
        await settle();
        expect(api.fileHeld).toHaveBeenCalledWith('me@h', 'p2p:abc/film.mkv');
        expect(seen.get('p2p:abc/film.mkv')).toMatchObject({ state: 'done', src: '', total: 5 });
        // A direct file is not downloaded: it is on the disk or nowhere.
        const fresh = make({ held: false });
        fresh.a.want('p2p:def/x.bin', { mime: 'application/octet-stream' });
        await settle();
        await settle();
        expect(fresh.api.fileDownload).not.toHaveBeenCalled();
        expect(fresh.seen.get('p2p:def/x.bin')?.state).toBe('idle');
    });
});

describe('toFile', () => {
    it('has the backend write out what it holds, and fetch it first when it has not', async () => {
        vi.stubGlobal('caches', undefined);
        const { a, api, files } = make();
        await expect(a.toFile('https://up.h/film.mkv', 'film.mkv')).resolves.toBe('/xfer/s-film.mkv');
        expect(api.fileDownload).toHaveBeenCalledWith('me@h', 'https://up.h/film.mkv');
        expect(api.fileExport).toHaveBeenCalledWith('me@h', 'https://up.h/film.mkv', '/xfer/s-film.mkv', '');
        expect(files.write).not.toHaveBeenCalled();
        api.fileDownload.mockClear();
        await a.toFile('p2p:abc/f.bin', 'f.bin');
        expect(api.fileDownload).not.toHaveBeenCalled();
    });

    it('writes out our own file from its path', async () => {
        const { a, api } = make();
        a.notePath('https://up.h/mine.mp4', '/data/outbox/mine.mp4');
        await a.toFile('https://up.h/mine.mp4', 'mine.mp4');
        expect(api.fileExport).toHaveBeenCalledWith('me@h', 'https://up.h/mine.mp4', '/xfer/s-mine.mp4', '/data/outbox/mine.mp4');
        expect(api.fileDownload).not.toHaveBeenCalled();
    });

    it('streams the page\'s cached copy of a plain file a piece at a time', async () => {
        const body = new Uint8Array([1, 2, 3]);
        vi.stubGlobal('caches', {
            open: async (name: string) => ({
                match: async (url: string) => (name === CACHE && url === 'https://up.h/a.pdf' ? new Response(body) : undefined),
            }),
        });
        const { a, api, files } = make();
        await expect(a.toFile('https://up.h/a.pdf', 'a.pdf')).resolves.toBe('/xfer/w-a.pdf');
        expect(files.write.mock.calls[0]![2]).toBeInstanceOf(ReadableStream);
        expect(api.fileExport).not.toHaveBeenCalled();
    });

    it('is null where the host keeps no files for the backend', async () => {
        const { a } = make();
        a.useBackendFiles(null);
        await expect(a.toFile('https://up.h/a.pdf', 'a.pdf')).resolves.toBeNull();
    });
});
