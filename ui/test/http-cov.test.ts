import { afterEach, describe, expect, it, vi } from 'vitest';
import { httpGet, httpPut, HttpError, IDLE_TIMEOUT_MS, routeHttpThroughBackend, type HttpRoute } from '../src/protocol/http.js';

/*
 * protocol/http.ts where the other suites leave it: the page's own
 * XMLHttpRequest path (a request cancelled before it starts, a header the
 * browser reserves, a content type CORS hides, a timeout), and the backend
 * route's upload of a buffer or a view of one.
 */

/** A stand-in XMLHttpRequest: records what was asked, and the test says how it ends. */
class FakeXhr {
    static last: FakeXhr;
    static reserved = new Set(['host']);
    method = '';
    url = '';
    headers: Record<string, string> = {};
    responseType = '';
    timeout = 0;
    status = 0;
    statusText = '';
    response: ArrayBuffer | null = null;
    sent: unknown = undefined;
    #on = new Map<string, Array<() => void>>();
    #up = new Map<string, Array<() => void>>();
    upload = {
        addEventListener: (type: string, fn: () => void) => {
            this.#up.set(type, [...(this.#up.get(type) ?? []), fn]);
        },
    };
    hideType = false;

    constructor() {
        FakeXhr.last = this;
    }
    open(method: string, url: string) {
        this.method = method;
        this.url = url;
    }
    setRequestHeader(name: string, value: string) {
        if (FakeXhr.reserved.has(name.toLowerCase())) throw new DOMException(`Refused to set unsafe header "${name}"`);
        this.headers[name] = value;
    }
    getResponseHeader(name: string) {
        if (this.hideType) throw new DOMException('not exposed');
        return name === 'content-type' ? 'image/png' : null;
    }
    addEventListener(type: string, fn: () => void) {
        this.#on.set(type, [...(this.#on.get(type) ?? []), fn]);
    }
    send(body: unknown) {
        this.sent = body;
    }
    abort() {
        this.fire('abort');
    }
    fire(type: string) {
        for (const fn of this.#on.get(type) ?? []) fn();
    }
    fireUpload(type: string) {
        for (const fn of this.#up.get(type) ?? []) fn();
    }
}

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    routeHttpThroughBackend(null);
});

describe('the page\'s own requests', () => {
    it('never opens one whose signal was already aborted', async () => {
        const made = vi.fn();
        vi.stubGlobal('XMLHttpRequest', class extends FakeXhr {
            constructor() {
                super();
                made();
            }
        });
        const ctl = new AbortController();
        ctl.abort();
        await expect(httpGet('https://x/a', { signal: ctl.signal })).rejects.toMatchObject({ name: 'AbortError', message: 'cancelled' });
        expect(made).not.toHaveBeenCalled();
    });

    it('goes ahead without a header the browser reserves, and reads the type it may see', async () => {
        vi.stubGlobal('XMLHttpRequest', FakeXhr);
        const seen: unknown[] = [];
        const got = httpGet('https://x/a.png', { headers: { Host: 'x', Authorization: 'Bearer t' }, onResponse: (r) => seen.push(r) });
        const x = FakeXhr.last;
        expect(x.headers).toEqual({ Authorization: 'Bearer t' });
        x.status = 200;
        x.response = new Uint8Array([1, 2, 3]).buffer;
        x.fire('load');
        await expect(got).resolves.toBe(x.response);
        expect(seen).toEqual([{ status: 200, type: 'image/png', bytes: 3, via: 'xhr' }]);
    });

    it('takes a content type CORS does not expose as none', async () => {
        vi.stubGlobal('XMLHttpRequest', FakeXhr);
        const seen: Array<{ type: string; bytes: number }> = [];
        const got = httpGet('https://x/a', { onResponse: (r) => seen.push(r) });
        const x = FakeXhr.last;
        x.hideType = true;
        x.status = 204;
        x.fire('load');
        await expect(got).resolves.toEqual(new ArrayBuffer(0));
        expect(seen).toEqual([{ status: 204, type: '', bytes: 0, via: 'xhr' }]);
    });

    it('gives up with the time it waited when the request times out', async () => {
        vi.stubGlobal('XMLHttpRequest', FakeXhr);
        const put = httpPut('https://up/x', 'body', { timeoutMs: 1500 });
        expect(FakeXhr.last.timeout).toBe(1500);
        FakeXhr.last.fire('timeout');
        const err = await put.catch((e: unknown) => e);
        expect(err).toBeInstanceOf(HttpError);
        expect(err).toMatchObject({ status: 0, message: 'no answer in 1500ms' });
    });

    it('sets no deadline for the whole transfer unless one is named', () => {
        vi.stubGlobal('XMLHttpRequest', FakeXhr);
        void httpGet('https://x/big').catch(() => undefined);
        expect(FakeXhr.last.timeout).toBe(0);
        FakeXhr.last.abort();
    });

    it('runs a long download for as long as its bytes move', async () => {
        vi.useFakeTimers();
        vi.stubGlobal('XMLHttpRequest', FakeXhr);
        const got = httpGet('https://x/big');
        const x = FakeXhr.last;
        // Five idle periods in all, never one of them without a byte.
        for (let i = 0; i < 10; i++) {
            vi.advanceTimersByTime(IDLE_TIMEOUT_MS / 2);
            x.fire('progress');
        }
        x.status = 200;
        x.response = new Uint8Array([7]).buffer;
        x.fire('load');
        await expect(got).resolves.toBe(x.response);
    });

    it('ends a download that went silent with stalled, not as a cancel', async () => {
        vi.useFakeTimers();
        vi.stubGlobal('XMLHttpRequest', FakeXhr);
        const got = httpGet('https://x/big').catch((e: unknown) => e);
        FakeXhr.last.fire('progress');
        vi.advanceTimersByTime(IDLE_TIMEOUT_MS - 1);
        FakeXhr.last.fire('progress');
        vi.advanceTimersByTime(IDLE_TIMEOUT_MS);
        const err = await got;
        expect(err).toBeInstanceOf(HttpError);
        expect(err).toMatchObject({ status: 0, message: 'stalled' });
    });

    it('counts an upload\'s progress as movement too', async () => {
        vi.useFakeTimers();
        vi.stubGlobal('XMLHttpRequest', FakeXhr);
        const put = httpPut('https://up/x', 'body');
        const x = FakeXhr.last;
        for (let i = 0; i < 4; i++) {
            vi.advanceTimersByTime(IDLE_TIMEOUT_MS - 1);
            x.fireUpload('progress');
        }
        x.status = 201;
        x.fire('load');
        await expect(put).resolves.toBeUndefined();
    });

    it('leaves the silence watch behind once the transfer ends', async () => {
        vi.useFakeTimers();
        vi.stubGlobal('XMLHttpRequest', FakeXhr);
        const aborted = vi.fn();
        const got = httpGet('https://x/a');
        const x = FakeXhr.last;
        x.addEventListener('abort', aborted);
        x.status = 200;
        x.response = new ArrayBuffer(0);
        x.fire('load');
        await got;
        vi.advanceTimersByTime(IDLE_TIMEOUT_MS * 2);
        expect(aborted).not.toHaveBeenCalled();
    });
});

describe('an upload through the backend', () => {
    function route() {
        const put = vi.fn(async (_name: string, _bytes: Uint8Array) => '/cache/upload-1');
        const r: HttpRoute = {
            api: {
                httpUpload: vi.fn(async () => ({ status: 201 })) as never,
                httpDownload: vi.fn() as never,
                httpCancel: vi.fn(),
                onHttpProgress: vi.fn(() => () => undefined),
            },
            files: { put, scratch: vi.fn(), take: vi.fn(), drop: vi.fn(async () => undefined) },
        };
        routeHttpThroughBackend(r);
        return { put, r };
    }

    it('hands over an ArrayBuffer\'s bytes', async () => {
        const { put, r } = route();
        await httpPut('https://up/a', new Uint8Array([5, 6, 7]).buffer);
        expect(put.mock.calls[0]![1]).toEqual(new Uint8Array([5, 6, 7]));
        expect(r.api.httpUpload).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://up/a', path: '/cache/upload-1' }));
        expect(r.files.drop).toHaveBeenCalledWith('/cache/upload-1');
    });

    it('hands over text as its UTF-8 bytes', async () => {
        const { put } = route();
        await httpPut('https://up/c', 'Tere, õde');
        expect(put.mock.calls[0]![1]).toEqual(new TextEncoder().encode('Tere, õde'));
    });

    it('hands over only the bytes a view looks at', async () => {
        const { put } = route();
        const whole = new Uint8Array([0, 1, 2, 3, 4, 5]);
        await httpPut('https://up/b', new DataView(whole.buffer, 2, 3));
        expect(put.mock.calls[0]![1]).toEqual(new Uint8Array([2, 3, 4]));
    });
});
