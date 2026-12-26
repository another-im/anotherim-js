/**
 * The two HTTP requests an XMPP client makes: the PUT of XEP-0363 and the GET
 * of whatever a message points at.
 *
 * Two transports, and the page picks by where it runs:
 *
 * - **the backend** (the Tauri shell, desktop and Android): Tacky makes the
 *   request with its own client, lib/tackyhttp over rustls (`http upload`,
 *   `http download`, `http cancel`, `http <Progress>`; TRANSFER.md §10), so
 *   the account's certificate answers, https-only and the redirect rules
 *   hold here as they do for every other host, and no server needs CORS for
 *   the window's `tauri://` origin. The bytes cross through the shell's file
 *   bridge (`TransportFiles`): an upload is put where the backend opens it,
 *   a download written where the page takes it back from. `boot.ts` turns
 *   this on with `routeHttpThroughBackend`.
 * - **`XMLHttpRequest`** (a browser tab): the worker has no sockets, so the
 *   page keeps its own fetch -- the one host whose HTTP is not Tacky's, under
 *   the browser's TLS and trust. `XMLHttpRequest`, not `fetch`, for the
 *   progress bar: `fetch` cannot report **upload** progress at all -- that
 *   needs request streaming, which wants HTTP/2 and a `duplex` option no
 *   browser has shipped for this. It also aborts. Its own `timeout` is
 *   one deadline for the whole transfer, which cut a large file on a slow
 *   link off at a fixed minute while its bytes still flowed, so the page
 *   watches for silence instead (`IDLE_TIMEOUT_MS`), as the backend's
 *   stall watch does; a caller's `timeoutMs` is still a whole deadline.
 *   A failed or stalled transfer starts again from 0 here: see `viaXhr`
 *   for why the page does not resume one.
 *
 * Nothing here knows about XMPP, encryption or attachments: `state/uploads.ts`
 * and `state/attachments.ts` own those. This is the transport and only that.
 */

import type { TackyApi } from './api.js';
import { t } from '../i18n/index.js';
import { trace } from '../trace.js';
import { RouteWaits } from './backend.js';
import { accountIsOff, offToDownload, reason, waitsForRoute } from '../state/reason.js';
import { writeFile, type TransportFiles } from './transport.js';

export interface Progress {
    loaded: number;
    /** 0 until the other end says, which for an upload is immediately. */
    total: number;
}

export interface HttpOptions {
    headers?: Record<string, string>;
    onProgress?: (p: Progress) => void;
    signal?: AbortSignal;
    /**
     * A deadline for the whole transfer, in ms. Absent or 0, a transfer
     * runs as long as its bytes move and ends `stalled` after
     * `IDLE_TIMEOUT_MS` without any (the backend's stall watch, the page's
     * own watch in a browser).
     */
    timeoutMs?: number;
    /**
     * The most a GET may bring back, in bytes; `0` or absent is the
     * transport's own default. In the browser the caller enforces its cap
     * from progress events, which is as early as an XHR lets it; the shell
     * is told outright, so it refuses a Content-Length above this before
     * anything is allocated for it.
     */
    maxBytes?: number;
    /**
     * The account the request is for. Through the backend its certificate
     * answers apply (a pin or an exception the user gave it) and a refused
     * certificate is asked about as that account's; a browser ignores it.
     */
    acc?: string;
    /**
     * An automatic fetch (needs `acc`): through the backend the URL and
     * every redirect must stay within the account's domain unless the
     * reader allowed foreign hosts, and a refusal is an `HttpError` whose
     * message starts `redirect refused` or `autofetch refused`. The page's
     * own check came first; this one also sees the redirects.
     */
    auto?: boolean;
    /**
     * Who sent the URL of an automatic fetch (`auto`): bare in a 1:1,
     * `room/nick` for a room occupant. The backend judges it under the
     * `attachment_autofetch` policy, so without it a foreign host is refused
     * under the default `contacts`.
     */
    from?: string;
    /**
     * With `from` a room's `room/nick`: the message's occupant id, by which
     * the backend tells who the occupant is (the real JID the room showed
     * with it, or a trust of that id). Ignored by a
     * browser.
     */
    occupantId?: string;
    /**
     * An automatic sticker fetch (with `auto`): through the backend it is
     * judged by `attachment_autofetch_stickers` rather than the media
     * policy, capped at 512 KiB, https only and dialled to the public
     * internet only (no address of this device or the user's own network,
     * a redirect's neither), and a body that does not hash to what the
     * sender's share advertised is refused (`hash mismatch`). A browser
     * ignores it; the page's own checks (`state/attachments.ts`) came first.
     */
    sticker?: boolean;
    /**
     * Told what answered a GET that succeeded, before its bytes are handed
     * back: for a caller whose next step can fail on bytes that are not
     * what it expected (a decryption), and has to say in the log what came.
     */
    onResponse?: (r: ResponseInfo) => void;
}

/** What answered a GET: the status, the type as served ('' when the transport does not say), the bytes. */
export interface ResponseInfo {
    status: number;
    type: string;
    bytes: number;
    /** `backend` (the shell's, through Tacky) or `xhr` (the page's own). */
    via: 'backend' | 'xhr';
}

/**
 * What a transfer failed with. `status` is 0 when no response line was read,
 * which in a page usually means CORS rather than a host that is down -- an
 * upload service that does not answer the preflight, or serves attachments
 * without `Access-Control-Allow-Origin`, looks exactly like one that is
 * unreachable, so the message says both.
 */
/** Whether an account is held back, a promise where that has to be read first. */
type Held = (acc: string) => boolean | Promise<boolean>;

/**
 * The page's own transfers' gate (a browser tab): `w` the accounts that wait
 * for their route, as `Backend.routeGate` is the backend's; `o` those turned
 * off, for which nothing is downloaded, as libtacky refuses it in the apps.
 */
let waits: Held | null = null;
let off: Held | null = null;

export function gateHttp(w: Held | null, o: Held | null = null): void {
    waits = w;
    off = o;
}

export class HttpError extends Error {
    constructor(
        readonly status: number,
        message: string,
        /** A 429's or 503's Retry-After, in ms, where it named one the page may read. */
        readonly retryAfterMs = 0,
    ) {
        super(message);
        this.name = 'HttpError';
    }
}

/** A transfer not made: its account waits for its route (state/route-hold.ts), or is turned off. */
export class HttpWaits extends HttpError {
    constructor(text: string) {
        super(0, text);
    }
}

/**
 * How long the page's own transfer (a browser tab's XMLHttpRequest) may go
 * without a byte moving, either way, before it ends `stalled`: libtacky's
 * stall watch (`http download`'s STALL_MS) for the backend's.
 */
export const IDLE_TIMEOUT_MS = 60_000;

/** Upload a body, to a whole address alone. Resolves on any 2xx; the response body is discarded. */
export function httpPut(url: string, body: XMLHttpRequestBodyInit, options: HttpOptions = {}): Promise<void> {
    if (!/^https?:\/\/[^/]/i.test(url)) return Promise.reject(new Error(t('Upload failed')));
    return send('PUT', url, body, options).then(() => undefined);
}

/** Download into memory. */
export async function httpGet(url: string, options: HttpOptions = {}): Promise<ArrayBuffer> {
    // Through the backend, `http download` asks a 429 or 503 again itself.
    if (route) return (await send('GET', url, null, options)) ?? new ArrayBuffer(0);
    for (let tries = 0; ; tries++) {
        try {
            return (await send('GET', url, null, options)) ?? new ArrayBuffer(0);
        } catch (err) {
            if (!(err instanceof HttpError) || (err.status !== 429 && err.status !== 503) || tries >= RETRIES) throw err;
            const ms = err.retryAfterMs || RETRY_BASE_MS * 2 ** tries;
            trace('http', 'GET: asked again later', { url, status: err.status, ms });
            await later(ms, options.signal);
        }
    }
}

/**
 * The page's own GET (a browser tab) asks a 429 or 503 again as libtacky's
 * `http download` does: twice at most, after the answer's Retry-After (1 to
 * 60 s) where CORS lets the page read it, else 3 s doubling; a cancel while
 * it waits ends it.
 */
const RETRIES = 2;
const RETRY_BASE_MS = 3_000;
const RETRY_MAX_MS = 60_000;

/** Retry-After in ms, 1 to 60 s; 0 when it is absent or says nothing usable. */
export function retryAfterMs(value: string | null | undefined): number {
    const v = (value ?? '').trim();
    if (!v) return 0;
    const secs = /^\d+$/.test(v) ? Number(v) : (Date.parse(v) - Date.now()) / 1000;
    if (!Number.isFinite(secs)) return 0;
    return Math.min(RETRY_MAX_MS, Math.max(1_000, Math.round(secs * 1000)));
}

function later(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(abortError());
        const stop = () => {
            clearTimeout(timer);
            reject(abortError());
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', stop);
            resolve();
        }, ms);
        signal?.addEventListener('abort', stop, { once: true });
    });
}

function send(
    method: 'GET' | 'PUT',
    url: string,
    body: XMLHttpRequestBodyInit | null,
    options: HttpOptions,
): Promise<ArrayBuffer | null> {
    if (route) return viaBackend(route, method, url, body, options);
    const { acc } = options;
    const w = waits && acc ? waits(acc) : false;
    const o = off && acc && method === 'GET' ? off(acc) : false;
    if (w === false && o === false) return viaXhr(method, url, body, options);
    return Promise.all([w, o]).then(([held, isOff]) => {
        if (held) throw new HttpWaits(waitsForRoute());
        if (isOff) throw new HttpWaits(offToDownload());
        return viaXhr(method, url, body, options);
    });
}

/** What the backend route needs: the wire, and the shell's file bridge. */
export interface HttpRoute {
    api: Pick<TackyApi, 'httpUpload' | 'httpDownload' | 'httpCancel' | 'onHttpProgress'>;
    files: Pick<TransportFiles, 'put' | 'scratch' | 'take' | 'drop' | 'write'>;
}

let route: HttpRoute | null = null;

/**
 * Send every `httpPut` and `httpGet` through the backend from now on, or
 * back to `XMLHttpRequest` with null. The Tauri shell's boot does this: its
 * backend has sockets and a disk the shell can hand bytes across.
 */
export function routeHttpThroughBackend(r: HttpRoute | null): void {
    route = r;
}

let transferSeq = 0;

/**
 * The same request made by Tacky (`http upload` / `http download`). The
 * page's timeout, when it names one, is the backend's `timeout_ms`; without
 * one the backend's stall watch ends a transfer that stopped moving, so a
 * large file is not cut off at a fixed minute. A cancel is `http cancel`,
 * which the backend answers as the error `cancelled`.
 */
async function viaBackend(
    { api, files }: HttpRoute,
    method: 'GET' | 'PUT',
    url: string,
    body: XMLHttpRequestBodyInit | null,
    { headers = {}, onProgress, signal, timeoutMs, maxBytes = 0, acc, auto, from, occupantId, sticker, onResponse }: HttpOptions,
): Promise<ArrayBuffer | null> {
    if (signal?.aborted) throw abortError();
    const id = `h${Date.now().toString(36)}-${++transferSeq}`;
    const unlisten = onProgress ? api.onHttpProgress(id, onProgress) : undefined;
    const cancel = () => api.httpCancel(id);
    signal?.addEventListener('abort', cancel, { once: true });
    const common = {
        id,
        url,
        headers,
        ...(acc ? { acc } : {}),
        ...(timeoutMs && timeoutMs > 0 ? { timeout_ms: Math.floor(timeoutMs) } : {}),
    };
    let put = '';
    try {
        if (method === 'PUT') {
            // A file goes a slice at a time where the shell takes it so,
            // never read whole into the page.
            let size: number;
            if (body instanceof Blob) {
                size = body.size;
                put = await writeFile(files, 'xfer', 'upload', body);
            } else {
                const bytes = await toBytes(body);
                size = bytes.byteLength;
                put = await files.put('upload', bytes);
            }
            if (signal?.aborted) throw abortError();
            trace('http', 'PUT: start (backend)', { url, bytes: size });
            const r = await api.httpUpload({ ...common, path: put });
            if (r.status < 200 || r.status >= 300) throw new HttpError(r.status, `the server answered ${r.status}`);
            return null;
        }
        /*
         * A scratch path of this transfer's own. The shell's `file_scratch`
         * once answered every `download` with one path until a file was
         * there, so two downloads started together wrote into one file and
         * each took back a mix of both -- an encrypted one then failed its
         * tag check. The shell now never repeats a path (`open.rs`'s
         * `scratch_path`); the id in the name keeps the two apart as well.
         */
        const path = await files.scratch(`download-${id}`);
        if (signal?.aborted) throw abortError();
        trace('http', 'GET: start (backend)', { url, maxBytes });
        const r = await api.httpDownload({
            ...common,
            path,
            ...(maxBytes > 0 ? { max_bytes: Math.floor(maxBytes) } : {}),
            ...(auto && acc
                ? {
                      auto: true,
                      ...(from ? { from } : {}),
                      ...(from && occupantId ? { occupant_id: occupantId } : {}),
                      ...(sticker ? { sticker: true } : {}),
                  }
                : {}),
        });
        if (r.status < 200 || r.status >= 300) throw new HttpError(r.status, `the server answered ${r.status}`);
        const got = await files.take(r.path);
        trace('http', 'GET: answered (backend)', { url, status: r.status, size: r.size, bytes: got.byteLength });
        // What the backend wrote is what it says it wrote, or the file was
        // touched by something else between its answer and this read.
        if (typeof r.size === 'number' && r.size !== got.byteLength) {
            throw new HttpError(r.status, `the download came back as ${got.byteLength} bytes, not the ${r.size} received`);
        }
        onResponse?.({ status: r.status, type: '', bytes: got.byteLength, via: 'backend' });
        return got.buffer.slice(got.byteOffset, got.byteOffset + got.byteLength) as ArrayBuffer;
    } catch (err) {
        if (err instanceof HttpError) throw err;
        if (signal?.aborted) throw abortError();
        if (err instanceof RouteWaits || accountIsOff(err)) throw new HttpWaits(reason(err));
        // The backend's reason, without `BackendError`'s `http.download: `.
        const text = (err instanceof Error ? err.message : String(err)).replace(/^http\.\w+: /, '');
        trace('http', `${method}: failed (backend)`, { url, error: text });
        if (text === 'timeout') throw new HttpError(0, `no answer in ${timeoutMs}ms`);
        throw new HttpError(0, text);
    } finally {
        signal?.removeEventListener('abort', cancel);
        unlisten?.();
        if (put) void files.drop?.(put).catch(() => undefined);
    }
}

async function toBytes(body: XMLHttpRequestBodyInit | null): Promise<Uint8Array> {
    if (body === null) return new Uint8Array(0);
    if (body instanceof Blob) return new Uint8Array(await body.arrayBuffer());
    if (body instanceof ArrayBuffer) return new Uint8Array(body);
    if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    return new TextEncoder().encode(String(body));
}

/*
 * The page's own transfer. No deadline for the whole of it unless the
 * caller names one: a watch for silence (`IDLE_TIMEOUT_MS`), re-armed by
 * every progress event either way, ends one that stopped moving with
 * `stalled`, the backend's word.
 *
 * It does not resume. A failed XMLHttpRequest hands back none of the bytes
 * it had (its response is null), so there is nothing to continue from; the
 * bytes could be kept with fetch and a stream reader, but a resume must
 * also know it continues the same file, and the page mostly cannot:
 * If-Range is not a CORS-safelisted request header, so it needs a preflight
 * the store allows, and neither ETag nor Content-Range is a header a page
 * may read unless the store exposes it. Measured on 2026-11-30: ejabberd
 * 26.09's mod_http_upload answers every Range with the whole file (and no
 * CORS headers of its own); Prosody's http_file_share answers a Range with
 * a 206 but allows only Authorization and Content-Type and exposes nothing;
 * an S3 store (anotherim-server's mod_s3_upload) does ranges, and what a
 * page may send and read is its bucket's CORS rule. A Range without a
 * validator could append another file's bytes to this one's. Through the
 * backend libtacky resumes (`http download -keep_partial -resume`).
 */
function viaXhr(
    method: 'GET' | 'PUT',
    url: string,
    body: XMLHttpRequestBodyInit | null,
    { headers = {}, onProgress, signal, timeoutMs = 0, onResponse }: HttpOptions,
): Promise<ArrayBuffer | null> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(abortError());
            return;
        }
        trace('http', `${method}: start`, { url, timeoutMs });
        const started = Date.now();
        const xhr = new XMLHttpRequest();
        xhr.open(method, url, true);
        xhr.responseType = 'arraybuffer';
        if (timeoutMs > 0) xhr.timeout = timeoutMs;
        // The silence watch: armed at send, re-armed by any progress.
        let stalled = false;
        let idle: ReturnType<typeof setTimeout> | undefined;
        const moved = () => {
            clearTimeout(idle);
            idle = setTimeout(() => {
                stalled = true;
                xhr.abort();
            }, IDLE_TIMEOUT_MS);
        };
        xhr.addEventListener('progress', moved);
        xhr.upload?.addEventListener('progress', moved);
        for (const [name, value] of Object.entries(headers)) {
            try {
                xhr.setRequestHeader(name, value);
            } catch {
                // A header the browser reserves (Host, Content-Length, ...) is
                // not a reason to abandon the transfer: it sets those itself.
            }
        }

        if (onProgress) {
            const report = (e: ProgressEvent) =>
                onProgress({ loaded: e.loaded, total: e.lengthComputable ? e.total : 0 });
            // Two different objects, and only one of them fires per direction.
            xhr.addEventListener('progress', report);
            xhr.upload?.addEventListener('progress', report);
        }

        const onAbort = () => xhr.abort();
        signal?.addEventListener('abort', onAbort, { once: true });
        const done = () => {
            clearTimeout(idle);
            signal?.removeEventListener('abort', onAbort);
        };

        xhr.addEventListener('load', () => {
            done();
            trace('http', `${method}: answered`, {
                url,
                status: xhr.status,
                bytes: (xhr.response as ArrayBuffer | null)?.byteLength,
                ms: Date.now() - started,
            });
            if (xhr.status >= 200 && xhr.status < 300) {
                if (method === 'GET' && onResponse) {
                    let type = '';
                    try {
                        type = xhr.getResponseHeader?.('content-type') ?? '';
                    } catch {
                        // A header CORS does not expose is no header.
                    }
                    const bytes = (xhr.response as ArrayBuffer | null)?.byteLength ?? 0;
                    onResponse({ status: xhr.status, type, bytes, via: 'xhr' });
                }
                resolve(method === 'GET' ? ((xhr.response as ArrayBuffer | null) ?? null) : null);
                return;
            }
            let after = 0;
            if (xhr.status === 429 || xhr.status === 503) {
                try {
                    after = retryAfterMs(xhr.getResponseHeader?.('retry-after'));
                } catch {
                    // A header CORS does not expose is no header.
                }
            }
            reject(new HttpError(xhr.status, `the server answered ${xhr.status} ${xhr.statusText}`.trim(), after));
        });
        xhr.addEventListener('error', () => {
            done();
            /*
             * Status 0 means no response line was read, and the three causes
             * are worth telling apart because the request looks identical in
             * all of them: a host that is down, a host that serves the file
             * without `Access-Control-Allow-Origin`, and -- in the desktop
             * shell only -- a Content-Security-Policy whose `connect-src` does
             * not list the scheme being asked for. The last one is invisible
             * without devtools, which a release webview does not have, so the
             * trace names it rather than leaving it to be guessed.
             */
            trace('http', `${method}: transport error`, {
                url,
                status: xhr.status,
                ms: Date.now() - started,
                hint: xhr.status === 0 ? 'host down, CORS, or CSP connect-src' : undefined,
            });
            reject(
                new HttpError(
                    xhr.status || 0,
                    'the request failed -- the host may be unreachable, or may not allow this origin',
                ),
            );
        });
        xhr.addEventListener('timeout', () => {
            done();
            trace('http', `${method}: timed out`, { url, timeoutMs });
            reject(new HttpError(0, `no answer in ${timeoutMs}ms`));
        });
        xhr.addEventListener('abort', () => {
            done();
            if (stalled) {
                trace('http', `${method}: stalled`, { url, idleMs: IDLE_TIMEOUT_MS, ms: Date.now() - started });
                reject(new HttpError(0, 'stalled'));
                return;
            }
            trace('http', `${method}: aborted`, { url, ms: Date.now() - started });
            reject(abortError());
        });

        xhr.send(body);
        moved();
    });
}

function abortError(): Error {
    const err = new Error('cancelled');
    err.name = 'AbortError';
    return err;
}
