import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BackendError } from '../src/protocol/backend.js';
import { HttpError, httpGet, httpPut, routeHttpThroughBackend, type HttpRoute } from '../src/protocol/http.js';
import type { TackyApi } from '../src/protocol/api.js';
import { Attachments } from '../src/state/attachments.js';
import { waitUntil } from './timing.js';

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
            from: 'friend@files.example',
            maxBytes: 5_242_880,
        });
        expect([...new Uint8Array(got)]).toEqual([9, 8]);
        const call = calls.find((c) => c.verb === 'download')!;
        expect(call.args).toMatchObject({
            url: 'https://files.example/a.png',
            path: expect.stringMatching(/^\/xfer\/download-h.+-scratch$/),
            acc: 'me@example.com',
            auto: true,
            from: 'friend@files.example',
            max_bytes: 5_242_880,
        });
        expect(disk.size).toBe(0);
    });

    /*
     * The bug behind "The operation failed for an operation-specific reason":
     * the shell answered every `download` scratch with one path until a file
     * was there, so the downloads of a chat's pictures, started together,
     * wrote into one file. Here the bridge is the old shell's -- a name it
     * was asked for is the path -- and the two transfers still land apart,
     * because the page names each scratch after its own transfer.
     */
    it('gives two downloads in flight two scratch paths, whatever the shell does with the name', async () => {
        const naive: HttpRoute = { ...route, files: { ...route.files, scratch: async (name) => `/xfer/${name}` } };
        routeHttpThroughBackend(naive);
        const bodies: Record<string, Uint8Array> = {
            'https://files.example/one.png': new Uint8Array([1, 1, 1]),
            'https://files.example/two.png': new Uint8Array([2, 2]),
        };
        let release!: () => void;
        const both = new Promise<void>((r) => (release = r));
        let started = 0;
        download = async (args) => {
            // Neither writes until both have been told where.
            if (++started === 2) release();
            await both;
            const body = bodies[String(args.url)]!;
            disk.set(String(args.path), body);
            return { status: 200, size: body.length, url: String(args.url), path: String(args.path), data: '' };
        };
        const [one, two] = await Promise.all([
            httpGet('https://files.example/one.png'),
            httpGet('https://files.example/two.png'),
        ]);
        expect([...new Uint8Array(one)]).toEqual([1, 1, 1]);
        expect([...new Uint8Array(two)]).toEqual([2, 2]);
        const paths = calls.filter((c) => c.verb === 'download').map((c) => c.args.path);
        expect(new Set(paths).size).toBe(2);
    });

    it('refuses bytes that are not as many as the backend says it received, and reports what answered', async () => {
        download = async (args) => {
            disk.set(String(args.path), new Uint8Array([9, 8, 7]));
            return { status: 200, size: 5, url: String(args.url), path: String(args.path), data: '' };
        };
        const err = await httpGet('https://files.example/a.png').catch((e: unknown) => e);
        expect(err).toBeInstanceOf(HttpError);
        expect((err as Error).message).toBe('the download came back as 3 bytes, not the 5 received');

        const seen: unknown[] = [];
        download = async (args) => {
            disk.set(String(args.path), new Uint8Array([9, 8]));
            return { status: 200, size: 2, url: String(args.url), path: String(args.path), data: '' };
        };
        await httpGet('https://files.example/a.png', { onResponse: (r) => seen.push(r) });
        expect(seen).toEqual([{ status: 200, type: '', bytes: 2, via: 'backend' }]);
    });

    it('asks for no automatic-fetch rule without an account, and no cap or deadline the page did not name', async () => {
        await httpGet('https://files.example/b.png', { auto: true, from: 'friend@files.example' });
        const call = calls.find((c) => c.verb === 'download')!;
        expect(call.args).not.toHaveProperty('auto');
        expect(call.args).not.toHaveProperty('from');
        expect(call.args).not.toHaveProperty('max_bytes');
        expect(call.args).not.toHaveProperty('timeout_ms');
        calls = [];
        await httpGet('https://files.example/c.png', { timeoutMs: 30_000 });
        expect(calls.find((c) => c.verb === 'download')!.args.timeout_ms).toBe(30_000);
    });

    it('names no sender for a fetch the reader asked for, even when given one', async () => {
        await httpGet('https://files.example/d.png', { acc: 'me@example.com', from: 'friend@files.example' });
        const call = calls.find((c) => c.verb === 'download')!;
        expect(call.args).not.toHaveProperty('auto');
        expect(call.args).not.toHaveProperty('from');
    });

    /*
     * libtacky's `http download -auto` applies the autofetch policy itself
     * and judges the sender it is given: without `from`, a foreign host is
     * refused under the default `contacts`. An automatic fetch of an
     * attachment hands on the sender the message names (bare in a 1:1,
     * `room/nick` for an occupant); one the reader asked for is no
     * automatic fetch and names none.
     */
    describe('an attachment fetched through the backend', () => {
        async function downloadFor(opts: { auto?: boolean; from?: string }): Promise<Record<string, unknown>> {
            const attachments = new Attachments({} as TackyApi, () => {});
            attachments.useOwnDomain(() => 'example.com');
            attachments.useAccount(() => 'me@example.com');
            attachments.useContactTest((jid) => jid === 'friend@other.example' || jid === 'room@muc.other.example/friend');
            attachments.applySetting('attachment_autofetch_foreign', '1');
            attachments.want('https://files.other.example/a.png', { ...opts, mime: 'image/png' });
            await waitUntil(() => calls.some((c) => c.verb === 'download'));
            const call = calls.find((c) => c.verb === 'download');
            if (!call) throw new Error('no http download was made');
            return call.args;
        }

        it('fetches under the account in front when it was asked for, and a cancel before the request stops it (the audit of 2026-10-27, U11)', async () => {
            const attachments = new Attachments({} as TackyApi, () => {});
            let front = 'me@example.com';
            attachments.useAccount(() => front);
            attachments.want('https://files.other.example/a.txt', { mime: 'text/plain' });
            front = 'two@example.com';
            await waitUntil(() => calls.some((c) => c.verb === 'download'));
            expect(calls.find((c) => c.verb === 'download')!.args.acc).toBe('me@example.com');
            await waitUntil(() => attachments.get('https://files.other.example/a.txt')?.state === 'done');

            calls = [];
            attachments.want('https://files.other.example/b.txt', { mime: 'text/plain' });
            attachments.cancel('https://files.other.example/b.txt');
            await waitUntil(() => attachments.get('https://files.other.example/b.txt')?.state === 'idle');
            expect(calls.filter((c) => c.verb === 'download')).toEqual([]);
        });

        it("passes a contact's bare JID as from", async () => {
            const args = await downloadFor({ auto: true, from: 'friend@other.example' });
            expect(args).toMatchObject({ acc: 'me@example.com', auto: true, from: 'friend@other.example' });
        });

        it("passes a room occupant's room/nick as from", async () => {
            const args = await downloadFor({ auto: true, from: 'room@muc.other.example/friend' });
            expect(args).toMatchObject({ auto: true, from: 'room@muc.other.example/friend' });
        });

        it('passes neither auto nor from for a fetch the reader asked for', async () => {
            const args = await downloadFor({ from: 'stranger@other.example' });
            expect(args).not.toHaveProperty('auto');
            expect(args).not.toHaveProperty('from');
        });

        it("passes auto, from and the cap for a contact's file on another server", async () => {
            const args = await downloadFor({ auto: true, from: 'friend@other.example' });
            expect(args).toMatchObject({ auto: true, from: 'friend@other.example', max_bytes: 5_242_880 });
            expect(args).not.toHaveProperty('sticker');
        });

        it("ends a contact's file the backend refuses to follow elsewhere as an untouched one, a tap away", async () => {
            download = async () => {
                throw new BackendError('http', 'download', 'redirect refused: https://elsewhere.example/a.png');
            };
            const states: string[] = [];
            const attachments = new Attachments({} as TackyApi, (_url, t) => states.push(t.state));
            attachments.useOwnDomain(() => 'example.com');
            attachments.useAccount(() => 'me@example.com');
            attachments.useContactTest((jid) => jid === 'friend@other.example');
            attachments.applySetting('attachment_autofetch_foreign', '1');
            attachments.want('https://files.other.example/a.png', { auto: true, from: 'friend@other.example', mime: 'image/png' });
            await waitUntil(() => states.at(-1) === 'idle' || states.at(-1) === 'failed');
            expect(calls.find((c) => c.verb === 'download')?.args).toMatchObject({ auto: true });
            expect(states.at(-1)).toBe('idle');
        });

        /*
         * A sticker that comes by itself (the user, 2026-10-27: stickers'
         * own auto-download; from contacts since 2026-11-08) goes as `sticker`: the
         * backend judges it by attachment_autofetch_stickers, keeps it to
         * the public internet and 512 KiB, and checks its hash.
         */
        it("passes sticker and the sticker cap for a contact's sticker on another server, and asks nothing for a stranger's", async () => {
            const states: string[] = [];
            const attachments = new Attachments({} as TackyApi, (_url, t) => states.push(t.state));
            attachments.useOwnDomain(() => 'example.com');
            attachments.useAccount(() => 'me@example.com');
            attachments.useContactTest((jid) => jid === 'friend@other.example');
            attachments.want('https://stickers.other.example/s.webp', { auto: true, sticker: true, from: 'stranger@other.example', mime: 'image/webp' });
            await waitUntil(() => states.at(-1) === 'idle');
            expect(calls.some((c) => c.verb === 'download')).toBe(false);
            attachments.want('https://stickers.other.example/a.webp', { auto: true, sticker: true, from: 'friend@other.example', mime: 'image/webp' });
            await waitUntil(() => calls.some((c) => c.verb === 'download'));
            expect(calls.find((c) => c.verb === 'download')!.args).toMatchObject({
                auto: true,
                sticker: true,
                from: 'friend@other.example',
                max_bytes: 524_288,
            });
        });

        it("a sticker the backend dials no public address for waits for a tap", async () => {
            download = async () => {
                throw new BackendError('http', 'download', 'cannot connect to stickers.lan:443: stickers.lan has no public address');
            };
            const states: string[] = [];
            const attachments = new Attachments({} as TackyApi, (_url, t) => states.push(t.state));
            attachments.useAccount(() => 'me@example.com');
            attachments.useContactTest((jid) => jid === 'friend@other.example');
            attachments.want('https://stickers.lan/a.webp', { auto: true, sticker: true, from: 'friend@other.example', mime: 'image/webp' });
            await waitUntil(() => states.at(-1) === 'idle' || states.at(-1) === 'failed');
            expect(states.at(-1)).toBe('idle');
        });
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
