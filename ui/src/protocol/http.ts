/**
 * The two HTTP requests an XMPP client makes: the PUT of XEP-0363 and the GET
 * of whatever a message points at.
 *
 * `XMLHttpRequest`, not `fetch`, and the reason is the progress bar. `fetch`
 * reports download progress well enough through a body reader and cannot
 * report **upload** progress at all -- that needs request streaming, which
 * wants HTTP/2 and a `duplex` option no browser has shipped for this. A file
 * going up with no indication of how far is exactly the case this code exists
 * for, so the older API is the right one. It also aborts, and has a `timeout`
 * that fires on its own.
 *
 * Nothing here knows about XMPP, encryption or attachments: `state/uploads.ts`
 * and `state/attachments.ts` own those. This is the transport and only that.
 */

import { trace } from '../trace.js';
import { TauriTransport } from './tauri-transport.js';

export interface Progress {
    loaded: number;
    /** 0 until the other end says, which for an upload is immediately. */
    total: number;
}

export interface HttpOptions {
    headers?: Record<string, string>;
    onProgress?: (p: Progress) => void;
    signal?: AbortSignal;
    timeoutMs?: number;
    /**
     * The most a GET may bring back, in bytes; `0` or absent is the
     * transport's own default. In the browser the caller enforces its cap
     * from progress events, which is as early as an XHR lets it; the shell
     * is told outright, so it refuses a Content-Length above this before
     * anything is allocated for it.
     */
    maxBytes?: number;
}

/**
 * What a transfer failed with. `status` is 0 when no response line was read,
 * which in a page usually means CORS rather than a host that is down -- an
 * upload service that does not answer the preflight, or serves attachments
 * without `Access-Control-Allow-Origin`, looks exactly like one that is
 * unreachable, so the message says both.
 */
export class HttpError extends Error {
    constructor(
        readonly status: number,
        message: string,
    ) {
        super(message);
        this.name = 'HttpError';
    }
}

/** How long a transfer may take before it is abandoned. */
export const DEFAULT_TIMEOUT_MS = 60_000;

/** Upload a body. Resolves on any 2xx; the response body is discarded. */
export function httpPut(url: string, body: XMLHttpRequestBodyInit, options: HttpOptions = {}): Promise<void> {
    return send('PUT', url, body, options).then(() => undefined);
}

/** Download into memory. */
export function httpGet(url: string, options: HttpOptions = {}): Promise<ArrayBuffer> {
    return send('GET', url, null, options).then((b) => b ?? new ArrayBuffer(0));
}

function send(
    method: 'GET' | 'PUT',
    url: string,
    body: XMLHttpRequestBodyInit | null,
    options: HttpOptions,
): Promise<ArrayBuffer | null> {
    return TauriTransport.available() ? viaShell(method, url, body, options) : viaXhr(method, url, body, options);
}

let transferSeq = 0;

/**
 * The same request made by the desktop shell (src-tauri/src/http.rs), so it
 * carries no origin and needs no CORS from the upload server -- which from
 * the window's `tauri://localhost` it otherwise would, and which WKWebView
 * on macOS enforces most strictly. The body goes over as raw IPC bytes,
 * progress comes back as `http://progress` events for this transfer's id.
 */
async function viaShell(
    method: 'GET' | 'PUT',
    url: string,
    body: XMLHttpRequestBodyInit | null,
    { headers = {}, onProgress, signal, timeoutMs = DEFAULT_TIMEOUT_MS, maxBytes = 0 }: HttpOptions,
): Promise<ArrayBuffer | null> {
    if (signal?.aborted) throw abortError();
    const id = `t${Date.now().toString(36)}-${++transferSeq}`;
    const [{ invoke }, { listen }] = await Promise.all([import('@tauri-apps/api/core'), import('@tauri-apps/api/event')]);
    const bytes = await toBytes(body);
    trace('http', `${method}: start (shell)`, { url, bytes: bytes.byteLength });
    const unlisten = onProgress
        ? await listen<{ id: string; loaded: number; total: number }>('http://progress', (e) => {
              if (e.payload.id === id) onProgress({ loaded: e.payload.loaded, total: e.payload.total });
          })
        : undefined;
    let timedOut = false;
    const cancel = () => void invoke('http_cancel', { id });
    const timer = setTimeout(() => {
        timedOut = true;
        cancel();
    }, timeoutMs);
    signal?.addEventListener('abort', cancel, { once: true });
    try {
        const out = await invoke<ArrayBuffer>('http_request', bytes, {
            headers: {
                'x-method': method,
                'x-url': url,
                'x-id': id,
                'x-headers': JSON.stringify(headers),
                // The shell's own limits, so a stalled or oversized transfer
                // ends there even if this page's timer or cap never gets to
                // say so.
                'x-max-bytes': String(maxBytes > 0 ? Math.floor(maxBytes) : 0),
                'x-timeout-ms': String(timeoutMs),
            },
        });
        return method === 'GET' ? out : null;
    } catch (err) {
        const text = err instanceof Error ? err.message : String(err);
        if (signal?.aborted) throw abortError();
        if (timedOut) throw new HttpError(0, `no answer in ${timeoutMs}ms`);
        const status = /^HTTP (\d{3})/.exec(text);
        throw new HttpError(status ? Number(status[1]) : 0, status ? `the server answered ${text.slice(5)}` : text);
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        unlisten?.();
    }
}

async function toBytes(body: XMLHttpRequestBodyInit | null): Promise<Uint8Array> {
    if (body === null) return new Uint8Array(0);
    if (body instanceof Blob) return new Uint8Array(await body.arrayBuffer());
    if (body instanceof ArrayBuffer) return new Uint8Array(body);
    if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    return new TextEncoder().encode(String(body));
}

function viaXhr(
    method: 'GET' | 'PUT',
    url: string,
    body: XMLHttpRequestBodyInit | null,
    { headers = {}, onProgress, signal, timeoutMs = DEFAULT_TIMEOUT_MS }: HttpOptions,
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
        xhr.timeout = timeoutMs;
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
        const done = () => signal?.removeEventListener('abort', onAbort);

        xhr.addEventListener('load', () => {
            done();
            trace('http', `${method}: answered`, {
                url,
                status: xhr.status,
                bytes: (xhr.response as ArrayBuffer | null)?.byteLength,
                ms: Date.now() - started,
            });
            if (xhr.status >= 200 && xhr.status < 300) {
                resolve(method === 'GET' ? ((xhr.response as ArrayBuffer | null) ?? null) : null);
                return;
            }
            reject(new HttpError(xhr.status, `the server answered ${xhr.status} ${xhr.statusText}`.trim()));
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
            trace('http', `${method}: aborted`, { url, ms: Date.now() - started });
            reject(abortError());
        });

        xhr.send(body);
    });
}

function abortError(): Error {
    const err = new Error('cancelled');
    err.name = 'AbortError';
    return err;
}
