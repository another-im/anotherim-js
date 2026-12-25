import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import { serveWorkerHttp } from '../src/protocol/worker-http.js';

/*
 * A sealed `file <Transfer>` (libtacky's -transfer-sealed: a Megolm or
 * Matrix file's ciphertext, named by its path in the worker's tree): the
 * page reads it from the worker and PUTs it with XMLHttpRequest, or GETs a
 * body and writes it there, then answers `transfer_done`; progress, the cap,
 * a cancel, a refused request and a page without the worker's file doors.
 */

type Handler = (args: Record<string, JsonValue>) => void;

function fakeBackend() {
    const handlers = new Map<string, Handler>();
    const notified: Array<[string, string, Record<string, unknown>]> = [];
    return {
        notified,
        done: () => notified.filter((n) => n[1] === 'transfer_done').map((n) => n[2]),
        progress: () => notified.filter((n) => n[1] === 'transfer_progress').map((n) => n[2]),
        emit: (name: string, args: Record<string, JsonValue>) => handlers.get(name)?.(args),
        on: (_module: string | null, name: string | null, fn: Handler) => {
            handlers.set(String(name), fn);
            return () => handlers.delete(String(name));
        },
        notify: (module: string, method: string, args: Record<string, unknown> = {}) => void notified.push([module, method, args]),
    };
}

type Listener = (e: never) => void;

class FakeXhr {
    static made: FakeXhr[] = [];
    method = '';
    url = '';
    headers: Record<string, string> = {};
    body: unknown = null;
    status = 0;
    responseURL = '';
    answerHeaders: Record<string, string> = {};
    aborted = false;
    #on = new Map<string, Listener[]>();
    #up = new Map<string, Listener[]>();
    upload = { addEventListener: (t: string, fn: Listener) => this.#up.set(t, [...(this.#up.get(t) ?? []), fn]) };
    constructor() {
        FakeXhr.made.push(this);
    }
    open(method: string, url: string) {
        this.method = method;
        this.url = url;
    }
    setRequestHeader(n: string, v: string) {
        if (n.toLowerCase() === 'content-length') throw new Error('refused');
        this.headers[n] = v;
    }
    getResponseHeader(n: string) {
        return this.answerHeaders[n.toLowerCase()] ?? null;
    }
    addEventListener(t: string, fn: Listener) {
        this.#on.set(t, [...(this.#on.get(t) ?? []), fn]);
    }
    send(body: unknown) {
        this.body = body;
    }
    abort() {
        this.aborted = true;
        this.fire('abort');
    }
    fire(t: string, e: unknown = {}) {
        for (const fn of this.#on.get(t) ?? []) fn(e as never);
    }
    fireUpload(t: string, e: unknown) {
        for (const fn of this.#up.get(t) ?? []) fn(e as never);
    }
}

function files() {
    const written = new Map<string, Uint8Array>();
    return {
        written,
        readSealed: vi.fn(async (path: string) => new TextEncoder().encode(`cipher of ${path}`)),
        writeSealed: vi.fn(async (path: string, bytes: Uint8Array) => void written.set(path, bytes)),
    };
}

function body(parts: string[], headers: Record<string, string> = {}, status = 200, url = '') {
    const enc = new TextEncoder();
    let i = 0;
    let cancelled = false;
    return {
        status,
        url,
        headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
        body: {
            cancel: async () => void (cancelled = true),
            getReader: () => ({
                read: async () => (i < parts.length ? { done: false, value: enc.encode(parts[i++]!) } : { done: true, value: undefined }),
                cancel: async () => void (cancelled = true),
            }),
        },
        get cancelled() {
            return cancelled;
        },
    };
}

const flush = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

describe('a sealed file, moved by the page for the worker', () => {
    it('PUTs the ciphertext read from the worker with its type and headers, and answers the status and the URL that answered', async () => {
        const b = fakeBackend();
        const f = files();
        FakeXhr.made = [];
        serveWorkerHttp(b as never, vi.fn() as never, f, () => new FakeXhr() as never);
        b.emit('Transfer', { id: 't1', method: 'PUT', url: 'https://up.example/put/a', path: '/store/cache/attachments/upload/1.mxc', type: 'application/octet-stream', headers: { 'X-Slot': 's', 'Content-Length': '9' }, max_bytes: 0 });
        await flush();
        expect(f.readSealed).toHaveBeenCalledWith('/store/cache/attachments/upload/1.mxc');
        const x = FakeXhr.made[0]!;
        expect([x.method, x.url, x.headers]).toEqual(['PUT', 'https://up.example/put/a', { 'X-Slot': 's', 'Content-Type': 'application/octet-stream' }]);
        expect(new TextDecoder().decode(x.body as Uint8Array)).toBe('cipher of /store/cache/attachments/upload/1.mxc');
        x.fireUpload('progress', { loaded: 4, total: 47, lengthComputable: true });
        x.status = 201;
        x.responseURL = 'https://up.example/put/a';
        x.fire('load');
        await flush();
        expect(b.progress()).toEqual([{ id: 't1', received: 4, total: 47 }]);
        expect(b.done()).toEqual([{ id: 't1', status: 201, error: '', url: 'https://up.example/put/a' }]);
        expect(f.writeSealed).not.toHaveBeenCalled();
    });

    it('a PUT that fails to reach the host, a 503 with its Retry-After, and a cancel each answer once', async () => {
        const b = fakeBackend();
        FakeXhr.made = [];
        serveWorkerHttp(b as never, vi.fn() as never, files(), () => new FakeXhr() as never);
        for (const id of ['a', 'b', 'c']) b.emit('Transfer', { id, method: 'PUT', url: `https://up.example/${id}`, path: `/store/cache/attachments/upload/${id}.mxc` });
        await flush();
        const [a, bb] = FakeXhr.made;
        a!.fire('error');
        bb!.status = 503;
        bb!.answerHeaders['retry-after'] = '7';
        bb!.fire('load');
        b.emit('TransferCancel', { id: 'c' });
        await flush();
        expect(FakeXhr.made[2]!.aborted).toBe(true);
        expect([...b.done()].sort((x, y) => String(x.id).localeCompare(String(y.id)))).toEqual([
            { id: 'a', status: 0, error: 'the request failed -- the host may be unreachable, or may not allow this origin' },
            { id: 'b', status: 503, error: '', url: 'https://up.example/b', retry_after: 7 },
        ]);
    });

    it('GETs a body under the cap with progress, writes it where the event said, then answers', async () => {
        const b = fakeBackend();
        const f = files();
        const res = body(['ciph', 'ertext'], { 'content-length': '10' }, 200, 'https://up.example/get/a');
        const doFetch = vi.fn(async () => res as unknown as Response);
        serveWorkerHttp(b as never, doFetch as never, f);
        b.emit('Transfer', { id: 't2', method: 'GET', url: 'https://up.example/get/a', path: '/store/data/attachments/h.txt.part', max_bytes: 100, headers: {} });
        await flush();
        const init = (doFetch.mock.calls[0] as unknown as [string, RequestInit])[1];
        expect(init).toMatchObject({ method: 'GET', credentials: 'omit', referrerPolicy: 'no-referrer' });
        expect(new TextDecoder().decode(f.written.get('/store/data/attachments/h.txt.part'))).toBe('ciphertext');
        expect(b.progress()[0]).toEqual({ id: 't2', received: 4, total: 10 });
        expect(b.done()).toEqual([{ id: 't2', status: 200, error: '', url: 'https://up.example/get/a' }]);
    });

    it('a GET over the cap is "too large" with nothing written; a 404 is answered as it came, nothing written', async () => {
        const b = fakeBackend();
        const f = files();
        const answers: Record<string, ReturnType<typeof body>> = {
            'https://h/big': body(['x'], { 'content-length': '500' }),
            'https://h/grows': body(['12345', '67890']),
            'https://h/gone': body([], {}, 404, 'https://h/gone'),
        };
        serveWorkerHttp(b as never, (async (url: string) => answers[url]) as never, f);
        b.emit('Transfer', { id: 'big', method: 'GET', url: 'https://h/big', path: '/store/data/attachments/1.part', max_bytes: 100 });
        b.emit('Transfer', { id: 'grows', method: 'GET', url: 'https://h/grows', path: '/store/data/attachments/2.part', max_bytes: 8 });
        b.emit('Transfer', { id: 'gone', method: 'GET', url: 'https://h/gone', path: '/store/data/attachments/3.part', max_bytes: 0 });
        await flush();
        expect([...b.done()].sort((x, y) => String(x.id).localeCompare(String(y.id)))).toEqual([
            { id: 'big', status: 0, error: 'too large' },
            { id: 'gone', status: 404, error: '', url: 'https://h/gone' },
            { id: 'grows', status: 0, error: 'too large' },
        ]);
        expect(f.writeSealed).not.toHaveBeenCalled();
        expect(answers['https://h/big']!.cancelled).toBe(true);
    });

    it('a worker that refuses the path, or a page without the worker’s file doors, fails the transfer', async () => {
        const b = fakeBackend();
        const f = files();
        f.writeSealed.mockRejectedValueOnce(new Error('not a sealed transfer path'));
        serveWorkerHttp(b as never, (async () => body(['x'])) as never, f);
        b.emit('Transfer', { id: 'w', method: 'GET', url: 'https://h/x', path: '/store/data/accounts.db' });
        await flush();
        const plain = fakeBackend();
        serveWorkerHttp(plain as never, vi.fn() as never);
        plain.emit('Transfer', { id: 'p', method: 'PUT', url: 'https://h/x', path: '/store/cache/attachments/upload/1.mxc' });
        const post = fakeBackend();
        serveWorkerHttp(post as never, vi.fn() as never, files());
        post.emit('Transfer', { id: 'q', method: 'POST', url: 'https://h/x', path: '/store/cache/attachments/upload/1.mxc' });
        expect(b.done()).toEqual([{ id: 'w', status: 0, error: 'not a sealed transfer path' }]);
        expect(plain.done()).toEqual([{ id: 'p', status: 0, error: 'the page moves no files for the backend' }]);
        expect(post.done()).toEqual([{ id: 'q', status: 0, error: 'the page moves no files for the backend' }]);
    });
});

describe('the paths of the worker a sealed transfer may name (worker/web/tacky-worker.js sealedPath)', () => {
    const src = readFileSync('../worker/web/tacky-worker.js', 'utf8');
    const fn = /\nfunction sealedPath\(raw, op\) \{[\s\S]*?\n\}\n/.exec(src)![0];
    const sealedPath = new Function('backendDirs', 'transientDirs', `${fn}; return sealedPath;`)([{ cache: '/store/cache', data: '/store/data' }], () => []) as (raw: string, op: 'read' | 'write') => string;
    const may = (path: string, op: 'read' | 'write') => {
        try {
            return sealedPath(path, op) === path;
        } catch {
            return false;
        }
    };

    it('are the staged ciphertext, a download of a file, and a Delta Chat mail by link, both ways', () => {
        expect(may('/store/cache/attachments/upload/1.mxc', 'read')).toBe(true);
        expect(may('/store/data/attachments/9/x.part', 'write')).toBe(true);
        // chatmail.tcl: Scratch for ours, FetchNext for a contact's.
        expect(may('/store/cache/attachments/chatmail-out/1766620000-1/mail.pgp', 'read')).toBe(true);
        expect(may('/store/cache/attachments/chatmail-in/chatmail-1-1.pgp', 'write')).toBe(true);
    });

    it('are no database and nothing else of the cache', () => {
        for (const path of ['/store/config/accounts.db', '/store/cache/attachments/chatmail-in/x.db', '/store/cache/attachments/upload/1.pgp', '/store/cache/attachments/chatmail-in/../../../config/a.pgp', '/store/data/attachments/x.db'])
            expect(may(path, 'write'), path).toBe(false);
        expect(may('/store/config/accounts.db', 'read')).toBe(false);
    });
});
