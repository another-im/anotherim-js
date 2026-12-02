import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn<(cmd: string, args?: unknown, options?: { headers?: Record<string, string> }) => Promise<unknown>>();
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined }));

const { TauriTransport, filePiece, pieces } = await import('../src/protocol/tauri-transport.js');
const { writeFile } = await import('../src/protocol/transport.js');
const { readDropped, HOLD_OVER } = await import('../src/state/file-drop.js');
const { heldOf } = await import('../src/state/held-file.js');
const { byPath } = await import('../src/state/android-files.js');

/*
 * Large files never whole in the page (forge #112, #113): a file to send
 * goes to the shell a piece at a time (`files.write`, files.rs
 * `file_begin`/`file_append`), a file to save goes by its path
 * (`files.saveFrom`, `file_save_from`), a large dropped file is held by the
 * shell (`file_dropped_hold`), and the Android app hands one out by path
 * (`fileAdopt`).
 */

beforeEach(() => {
    invoke.mockReset();
});

async function collect(source: Blob | ReadableStream<Uint8Array>, size: number): Promise<number[][]> {
    const out: number[][] = [];
    for await (const p of pieces(source, size)) out.push([...p]);
    return out;
}

describe('pieces', () => {
    it('slices a blob into pieces of the size, the last one shorter', async () => {
        expect(await collect(new Blob([new Uint8Array([1, 2, 3, 4, 5])]), 2)).toEqual([[1, 2], [3, 4], [5]]);
        expect(await collect(new Blob([]), 2)).toEqual([]);
    });

    it('gathers a stream into whole pieces whatever its chunks', async () => {
        const stream = new ReadableStream<Uint8Array>({
            start(c) {
                c.enqueue(new Uint8Array([1]));
                c.enqueue(new Uint8Array([2, 3, 4, 5, 6]));
                c.enqueue(new Uint8Array([]));
                c.enqueue(new Uint8Array([7]));
                c.close();
            },
        });
        expect(await collect(stream, 3)).toEqual([[1, 2, 3], [4, 5, 6], [7]]);
    });

    it('is 8 MiB a piece on the desktops and 1 MiB on Android', () => {
        expect(filePiece('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit')).toBe(8 * 1024 * 1024);
        expect(filePiece('Mozilla/5.0 (Linux; Android 14) AppleWebKit')).toBe(1024 * 1024);
    });
});

describe('the shell\'s piecewise write', () => {
    it('begins a file and appends each piece where the last ended', async () => {
        invoke.mockImplementation(async (cmd) => (cmd === 'file_begin' ? '/data/outbox/clip ü.mp4' : null));
        const t = new TauriTransport();
        const blob = new Blob([new Uint8Array(9 * 1024 * 1024)]);
        await expect(t.files.write!('outbox', 'clip ü.mp4', blob)).resolves.toBe('/data/outbox/clip ü.mp4');
        expect(invoke.mock.calls[0]).toEqual(['file_begin', { place: 'outbox', name: 'clip ü.mp4' }, undefined]);
        const appends = invoke.mock.calls.slice(1, 3);
        expect(invoke.mock.calls.map((c) => c[0])).toEqual(['file_begin', 'file_append', 'file_append', 'file_end']);
        expect(invoke.mock.calls[3]).toEqual(['file_end', { path: '/data/outbox/clip ü.mp4' }, undefined]);
        expect(appends.map((c) => c[2]?.headers)).toEqual([
            { 'x-path': encodeURIComponent('/data/outbox/clip ü.mp4'), 'x-offset': '0', 'x-size': String(8 * 1024 * 1024) },
            { 'x-path': encodeURIComponent('/data/outbox/clip ü.mp4'), 'x-offset': String(8 * 1024 * 1024), 'x-size': String(1024 * 1024) },
        ]);
    });

    it('drops what it began when a piece is refused, and says why', async () => {
        invoke.mockImplementation(async (cmd) => {
            if (cmd === 'file_begin') return '/cache/xfer/a.bin';
            if (cmd === 'file_append') throw 'disk full';
            return null;
        });
        const t = new TauriTransport();
        await expect(t.files.write!('xfer', 'a.bin', new Blob([new Uint8Array(3)]))).rejects.toBe('disk full');
        expect(invoke).toHaveBeenLastCalledWith('file_drop', { path: '/cache/xfer/a.bin' }, undefined);
    });

    it('never hands on a copy shorter than the blob: a read that came out empty is refused and dropped (issue #193)', async () => {
        invoke.mockImplementation(async (cmd) => (cmd === 'file_begin' ? '/data/outbox/image-497.png' : null));
        const t = new TauriTransport();
        // A reference whose bytes went: it still says 8 bytes, its reads give none.
        const blob = Object.assign(new Blob([new Uint8Array(8)]), { slice: () => new Blob([]) });
        await expect(t.files.write!('outbox', 'image.png', blob)).rejects.toMatchObject({ name: 'NotReadableError' });
        expect(invoke.mock.calls.map((c) => c[0])).toEqual(['file_begin', 'file_append', 'file_drop']);
    });

    it('saves a file on disk by its path, quietly when asked', async () => {
        invoke.mockResolvedValue('/home/ann/Downloads/film.mkv');
        const t = new TauriTransport();
        await expect(t.files.saveFrom!('/cache/xfer/film-3.mkv', 'film.mkv')).resolves.toBe('/home/ann/Downloads/film.mkv');
        await t.files.saveFrom!('/cache/xfer/film-4.mkv', 'film.mkv', { quiet: true });
        expect(invoke.mock.calls.map((c) => c.slice(0, 2))).toEqual([
            ['file_save_from', { path: '/cache/xfer/film-3.mkv', name: 'film.mkv', title: 'Save', quiet: false }],
            ['file_save_from', { path: '/cache/xfer/film-4.mkv', name: 'film.mkv', title: 'Save', quiet: true }],
        ]);
    });
});

describe('writeFile', () => {
    it('goes by pieces where the host writes so', async () => {
        const write = vi.fn(async () => '/p');
        const put = vi.fn(async () => '/x');
        const blob = new Blob(['ab']);
        await expect(writeFile({ put, write }, 'outbox', 'a', blob)).resolves.toBe('/p');
        expect(write).toHaveBeenCalledWith('outbox', 'a', blob);
        expect(put).not.toHaveBeenCalled();
    });

    it('falls back to keep, or put, with the bytes where it does not', async () => {
        const put = vi.fn(async (_n: string, b: Uint8Array) => `put:${b.byteLength}`);
        const keep = vi.fn(async (_n: string, b: Uint8Array) => `keep:${b.byteLength}`);
        await expect(writeFile({ put, keep }, 'outbox', 'a', new Blob(['abc']))).resolves.toBe('keep:3');
        await expect(writeFile({ put, keep }, 'xfer', 'a', new Blob(['abcd']))).resolves.toBe('put:4');
        const stream = new Response('hello').body!;
        await expect(writeFile({ put }, 'outbox', 'a', stream)).resolves.toBe('put:5');
    });
});

describe('a large dropped file', () => {
    it('is held by the shell, never read; a small one is read', async () => {
        const read = vi.fn(async () => new Uint8Array([1, 2]));
        const hold = vi.fn(async (path: string) => ({ path: `/cache/incoming/drop-1/0#${path}`, size: HOLD_OVER + 1 }));
        const { files, failed } = await readDropped({ read, hold }, ['/home/a/film.mkv', '/home/a/p.png'], [HOLD_OVER + 1, 2]);
        expect(failed).toEqual([]);
        expect(hold).toHaveBeenCalledWith('/home/a/film.mkv');
        expect(read).toHaveBeenCalledTimes(1);
        expect(files[0]!.name).toBe('film.mkv');
        expect(files[0]!.type).toBe('video/x-matroska');
        expect(files[0]!.size).toBe(HOLD_OVER + 1);
        expect(heldOf(files[0]!)).toMatchObject({ path: '/cache/incoming/drop-1/0#/home/a/film.mkv', size: HOLD_OVER + 1 });
        expect(heldOf(files[1]!)).toBeUndefined();
        expect(files[1]!.size).toBe(2);
    });

    it('is read as before by a shell that cannot hold one, or with no sizes', async () => {
        const read = vi.fn(async () => new Uint8Array([1]));
        const { files } = await readDropped({ read }, ['/a/big.bin'], [HOLD_OVER * 2]);
        expect(heldOf(files[0]!)).toBeUndefined();
        const hold = vi.fn();
        await readDropped({ read, hold }, ['/a/big.bin']);
        expect(hold).not.toHaveBeenCalled();
    });
});

describe('the Android app\'s hand-out by path', () => {
    const shell = () => ({
        fileBegin: vi.fn(() => 'id'),
        fileAppend: vi.fn(() => ''),
        fileAbort: vi.fn(),
        fileAdopt: vi.fn((path: string) => (path.includes('bad') ? 'error:not a transfer file' : 'h1')),
        saveFile: vi.fn(() => 'saved:film (1).mkv'),
        shareFile: vi.fn(() => 'share'),
        openFile: vi.fn(() => 'view'),
    });

    it('stages the file by its path and saves, shares or opens it, no bytes over the bridge', () => {
        const s = shell();
        const out = byPath(s)!;
        expect(out.save('/cache/xfer/f.mkv', 'film.mkv', 'video/x-matroska', 'Saved')).toBe('film (1).mkv');
        out.share('/cache/xfer/f.mkv', 'film.mkv', 'video/x-matroska', 'Share');
        out.open('/cache/xfer/f.mkv', 'film.mkv', 'video/x-matroska', 'Open with');
        expect(s.fileAdopt).toHaveBeenCalledWith('/cache/xfer/f.mkv', 'film.mkv', 'video/x-matroska');
        expect(s.saveFile).toHaveBeenCalledWith('h1', 'Saved');
        expect(s.shareFile).toHaveBeenCalledWith('h1', 'Share');
        expect(s.openFile).toHaveBeenCalledWith('h1', 'Open with');
        expect(s.fileAppend).not.toHaveBeenCalled();
        expect(() => out.save('/cache/bad', 'x', '', 'Saved')).toThrow('not a transfer file');
        s.saveFile.mockReturnValueOnce('error:no room');
        expect(() => out.save('/cache/xfer/f.mkv', 'x', '', 'Saved')).toThrow('no room');
    });

    it('is not there in a shell from before it', () => {
        const { fileAdopt: _gone, ...old } = shell();
        expect(byPath(old)).toBeNull();
    });
});

/*
 * The memory a send takes in the page, for the lane's figures: a 750 MB
 * file handed over the old way (read whole, one body) against the
 * piecewise write. Measured as the most `arrayBuffers` the page held at
 * once while the shell took the pieces. Only with LF_MEASURE=1: it moves
 * 750 MB.
 */
describe.runIf(process.env.LF_MEASURE === '1')('memory of a 750 MB send', () => {
    it('stays at a piece, not the file', async () => {
        const size = 750 * 1024 * 1024;
        const blob = new Blob([new Uint8Array(size)]);
        const gc = (globalThis as { gc?: () => void }).gc ?? (() => undefined);
        let peak = 0;
        const sample = () => (peak = Math.max(peak, process.memoryUsage().arrayBuffers));
        // New way: a piece at a time (the mock keeps no call, so no piece is held by it).
        invoke.mockImplementation(async (cmd) => {
            sample();
            invoke.mock.calls.splice(0);
            return cmd === 'file_begin' ? '/x' : null;
        });
        gc();
        const base = process.memoryUsage().arrayBuffers;
        peak = base;
        await new TauriTransport().files.write!('outbox', 'big.bin', blob);
        const piecePeak = peak - base;
        // Old way: the whole file read into the page, to be handed over as one body.
        gc();
        const before = process.memoryUsage().arrayBuffers;
        peak = before;
        let whole: Uint8Array | null = new Uint8Array(await blob.arrayBuffer());
        sample();
        const wholePeak = peak - before;
        expect(whole.byteLength).toBe(size);
        whole = null;
        console.log(`LF memory: whole ${(wholePeak / 2 ** 20).toFixed(0)} MiB, piecewise ${(piecePeak / 2 ** 20).toFixed(0)} MiB`);
        expect(piecePeak).toBeLessThan(wholePeak / 4);
    }, 120_000);
});
