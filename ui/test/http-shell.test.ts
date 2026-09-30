import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BackendError } from '../src/protocol/backend.js';
import { HttpError, httpGet, httpPut, routeHttpThroughBackend, type HttpRoute } from '../src/protocol/http.js';

/*
 * The Tauri shell's path through protocol/http.ts: the backend makes the
 * request (`http upload` / `http download`, TRANSFER.md §10), the bytes
 * cross through the shell's file bridge, progress comes from `http
 * <Progress>` for this transfer only, a cancel is `http cancel`, and the
 * backend's reasons become HttpErrors.
 */
type Call = { verb: string; args: Record<string, unknown> };
let calls: Call[] = [];
let disk: Map<string, Uint8Array>;
let progress: Map<string, (p: { loaded: number; total: number }) => void>;
let upload: (args: Record<string, unknown>) => Promise<{ status: number; body: string; url: string }>;
let download: (
    args: Record<string, unknown>,
) => Promise<{ status: number; size: number; url: string; path: string; data: string }>;

const route: HttpRoute = {
    api: {
        httpUpload: (args) => {
            calls.push({ verb: 'upload', args: { ...args } });
            return upload(args as Record<string, unknown>);
        },
        httpDownload: (args) => {
            calls.push({ verb: 'download', args: { ...args } });
            return download(args as Record<string, unknown>);
        },
        httpCancel: (id) => {
            calls.push({ verb: 'cancel', args: { id } });
        },
        onHttpProgress: (id, fn) => {
            progress.set(id, fn);
            return () => progress.delete(id);
        },
    },
    files: {
        put: async (name, bytes) => {
            const path = `/xfer/${name}-${disk.size}`;
            disk.set(path, bytes);
            return path;
        },
        scratch: async (name) => `/xfer/${name}-scratch`,
        take: async (path) => {
            const b = disk.get(path);
            if (!b) throw new Error(`nothing at ${path}`);
            disk.delete(path);
            return b;
        },
        drop: async (path) => {
            disk.delete(path);
        },
    },
};

beforeEach(() => {
    calls = [];
    disk = new Map();
    progress = new Map();
    upload = async (args) => ({ status: 201, body: '', url: String(args.url) });
    download = async (args) => {
        disk.set(String(args.path), new Uint8Array([9, 8]));
        return { status: 200, size: 2, url: String(args.url), path: String(args.path), data: '' };
    };
    routeHttpThroughBackend(route);
});

afterEach(() => routeHttpThroughBackend(null));

describe('http through the backend (the Tauri shell)', () => {
    it('puts the bytes where the backend opens them, uploads that path with the headers and account, and drops it after', async () => {
        const seen: Array<[number, number]> = [];
        upload = async (args) => {
            // The backend reports progress for this id, and for another one.
            progress.get('someone-else')?.({ loaded: 1, total: 1 });
            progress.get(String(args.id))?.({ loaded: 3, total: 3 });
            expect([...disk.get(String(args.path))!]).toEqual([1, 2, 3]);
            return { status: 201, body: '', url: String(args.url) };
        };
        await httpPut('https://upload.example/slot/abc', new Blob([new Uint8Array([1, 2, 3])]), {
            headers: { 'Content-Type': 'image/png' },
            onProgress: (p) => seen.push([p.loaded, p.total]),
            acc: 'me@example.com',
        });
        const call = calls.find((c) => c.verb === 'upload')!;
        expect(call.args.url).toBe('https://upload.example/slot/abc');
        expect(call.args.headers).toEqual({ 'Content-Type': 'image/png' });
        expect(call.args.acc).toBe('me@example.com');
        expect(call.args).not.toHaveProperty('timeout_ms');
        expect(seen).toEqual([[3, 3]]);
        // The upload's copy is dropped once the backend answered.
        await Promise.resolve();
        expect(disk.size).toBe(0);
        expect(progress.size).toBe(0);
    });

    it('downloads to a scratch path and hands the bytes the backend wrote back', async () => {
        const got = await httpGet('https://files.example/a.png', {
            acc: 'me@example.com',
            auto: true,
            maxBytes: 5_242_880,
        });
        expect([...new Uint8Array(got)]).toEqual([9, 8]);
        const call = calls.find((c) => c.verb === 'download')!;
        expect(call.args).toMatchObject({
            url: 'https://files.example/a.png',
            path: '/xfer/download-scratch',
            acc: 'me@example.com',
            auto: true,
            max_bytes: 5_242_880,
        });
        expect(disk.size).toBe(0);
    });

    it('asks for no automatic-fetch rule without an account, and no cap or deadline the page did not name', async () => {
        await httpGet('https://files.example/b.png', { auto: true });
        const call = calls.find((c) => c.verb === 'download')!;
        expect(call.args).not.toHaveProperty('auto');
        expect(call.args).not.toHaveProperty('max_bytes');
        expect(call.args).not.toHaveProperty('timeout_ms');
        calls = [];
        await httpGet('https://files.example/c.png', { timeoutMs: 30_000 });
        expect(calls.find((c) => c.verb === 'download')!.args.timeout_ms).toBe(30_000);
    });

    it("turns the server's status outside 2xx into an HttpError with that status", async () => {
        upload = async (args) => ({ status: 413, body: '', url: String(args.url) });
        const err = await httpPut('https://upload.example/x', new Uint8Array(1)).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(HttpError);
        expect((err as HttpError).status).toBe(413);
        download = async (args) => ({ status: 404, size: 0, url: String(args.url), path: '', data: '' });
        const err2 = await httpGet('https://files.example/gone').catch((e: unknown) => e);
        expect((err2 as HttpError).status).toBe(404);
    });

    it("hands the backend's reasons on as HttpErrors: the cap, a refused redirect, the deadline", async () => {
        download = async () => {
            throw new BackendError('http', 'download', 'too large');
        };
        const big = await httpGet('https://files.example/huge', { maxBytes: 10 }).catch((e: unknown) => e);
        expect(big).toBeInstanceOf(HttpError);
        expect((big as HttpError).status).toBe(0);
        expect((big as Error).message).toBe('too large');
        download = async () => {
            throw new BackendError('http', 'download', 'redirect refused: https://elsewhere.example/x');
        };
        const moved = await httpGet('https://files.example/moved', { acc: 'me@example.com', auto: true }).catch(
            (e: unknown) => e,
        );
        expect((moved as Error).message).toMatch(/^redirect refused/);
        download = async () => {
            throw new BackendError('http', 'download', 'timeout');
        };
        const slow = await httpGet('https://files.example/slow', { timeoutMs: 500 }).catch((e: unknown) => e);
        expect((slow as Error).message).toBe('no answer in 500ms');
    });

    it('cancels the transfer in the backend when aborted', async () => {
        const abort = new AbortController();
        download = async () => {
            abort.abort();
            throw new BackendError('http', 'download', 'cancelled');
        };
        const err = await httpGet('https://files.example/big', { signal: abort.signal }).catch((e: unknown) => e);
        expect((err as Error).name).toBe('AbortError');
        const cancel = calls.find((c) => c.verb === 'cancel')!;
        expect(cancel.args.id).toBe(calls.find((c) => c.verb === 'download')!.args.id);
    });

    it('never starts a transfer that was aborted before it began', async () => {
        const abort = new AbortController();
        abort.abort();
        const err = await httpPut('https://upload.example/x', new Uint8Array(1), { signal: abort.signal }).catch(
            (e: unknown) => e,
        );
        expect((err as Error).name).toBe('AbortError');
        expect(calls).toEqual([]);
    });
});
