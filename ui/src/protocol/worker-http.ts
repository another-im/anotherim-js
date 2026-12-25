import type { Backend } from './backend.js';
import type { TransportFiles } from './transport.js';
import { retryAfterMs } from './http.js';

/**
 * The wasm worker's own HTTP, made by the page. The worker has no sockets
 * and runs with `-transfer memory` (worker/web/tacky-worker.js, libtacky
 * transfer.tcl): what Tacky itself must ask and keeps in memory -- OAuth's
 * metadata, client registration and token on Prosody, ejabberd's sign-in
 * page -- comes as `file <Transfer>`, and the page makes it with fetch,
 * under the browser's TLS and CORS, answering `file transfer_done` with the
 * status, the text and the URL that answered. A fetch that fails (no route,
 * a server that does not allow this origin) is the transfer's error, which
 * Tacky reports as it would any other; its own clock (the request's
 * timeout) withdraws one with `file <TransferCancel>`.
 *
 * A transfer of a file comes here only sealed (the worker runs with
 * `-transfer-sealed 1`): the ciphertext of a Megolm or Matrix file, or of a
 * Delta Chat mail over what goes inline (at its gateway's upload host), which
 * only the backend can encrypt and open, named by its path in the worker's tree.
 * A PUT reads it from there (`readSealed`) and sends it with
 * `XMLHttpRequest`, for the upload's progress; a GET is fetched, its body
 * streamed under `max_bytes`, and written there (`writeSealed`) before
 * `transfer_done`. The URL that answered goes back, by which the backend
 * fails a PUT redirected to another origin, as for any host. Every other
 * file the page still moves itself (`protocol/http.ts`).
 */
export function serveWorkerHttp(
    backend: Pick<Backend, 'on' | 'notify'>,
    doFetch: typeof fetch = (...a) => fetch(...a),
    files?: Pick<TransportFiles, 'readSealed' | 'writeSealed'>,
    makeXhr: () => XMLHttpRequest = () => new XMLHttpRequest(),
): () => void {
    const running = new Map<string, AbortController>();
    const offTransfer = backend.on('file', 'Transfer', (args) => {
        const id = String(args.id ?? '');
        if (!id) return;
        const answer = (done: Record<string, string | number>) => {
            if (!running.delete(id)) return;
            backend.notify('file', 'transfer_done', { id, ...done });
        };
        const headers: Record<string, string> = {};
        const given = args.headers;
        if (given && typeof given === 'object' && !Array.isArray(given)) {
            for (const [k, v] of Object.entries(given)) headers[k] = String(v);
        }
        if (args.type && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['Content-Type'] = String(args.type);
        const method = String(args.method || 'GET');
        if (args.path) {
            if (!files?.readSealed || !files.writeSealed || (method !== 'PUT' && method !== 'GET')) {
                backend.notify('file', 'transfer_done', { id, status: 0, error: 'the page moves no files for the backend' });
                return;
            }
            const abort = new AbortController();
            running.set(id, abort);
            let last = 0;
            const progress = (received: number, total: number) => {
                const now = Date.now();
                if (now - last < PROGRESS_MS || !running.has(id)) return;
                last = now;
                backend.notify('file', 'transfer_progress', { id, received, total });
            };
            const path = String(args.path);
            const url = String(args.url);
            const moved =
                method === 'PUT'
                    ? files.readSealed(path).then((bytes) => putSealed(makeXhr, url, bytes, headers, progress, abort.signal))
                    : getSealed(doFetch, url, headers, Number(args.max_bytes) || 0, progress, abort.signal, (bytes) =>
                          files.writeSealed!(path, bytes),
                      );
            moved.then(answer).catch((err: unknown) => {
                const why = abort.signal.aborted ? 'cancelled' : err instanceof Error && err.message ? err.message : String(err);
                answer({ status: 0, error: why });
            });
            return;
        }
        const abort = new AbortController();
        running.set(id, abort);
        doFetch(String(args.url), {
            method,
            headers,
            body: method === 'GET' ? undefined : String(args.body ?? ''),
            credentials: 'omit',
            referrerPolicy: 'no-referrer',
            signal: abort.signal,
        })
            .then(async (res) => {
                const text = await readCapped(res, Number(args.max_bytes) || 0);
                if (text === null) {
                    abort.abort();
                    answer({ status: 0, error: 'too large' });
                    return;
                }
                answer({ status: res.status, error: '', body: text, url: res.url || String(args.url) });
            })
            .catch((err: unknown) => {
                const why = abort.signal.aborted ? 'cancelled' : err instanceof Error && err.message ? err.message : String(err);
                answer({ status: 0, error: why });
            });
    });
    const offCancel = backend.on('file', 'TransferCancel', (args) => {
        const id = String(args.id ?? '');
        running.get(id)?.abort();
        running.delete(id);
    });
    return () => {
        offTransfer();
        offCancel();
        for (const a of running.values()) a.abort();
        running.clear();
    };
}

/** Progress of a sealed file goes to the backend this often at most. */
const PROGRESS_MS = 250;

/** What a finished exchange answers in `transfer_done`. */
type Done = Record<string, string | number>;

/** A 429's or 503's Retry-After in whole seconds, where it says one the page may read. */
function retryAfter(status: number, header: string | null | undefined): Done {
    if (status !== 429 && status !== 503) return {};
    const ms = retryAfterMs(header);
    return ms > 0 ? { retry_after: Math.ceil(ms / 1000) } : {};
}

/**
 * A sealed PUT: the ciphertext sent with its type and the slot's headers,
 * by `XMLHttpRequest` (fetch reports no upload progress). The browser
 * follows a redirect as for any request; the URL that answered goes back
 * and the backend judges it.
 */
function putSealed(
    makeXhr: () => XMLHttpRequest,
    url: string,
    bytes: Uint8Array,
    headers: Record<string, string>,
    progress: (received: number, total: number) => void,
    signal: AbortSignal,
): Promise<Done> {
    return new Promise((resolve, reject) => {
        if (signal.aborted) {
            reject(new Error('cancelled'));
            return;
        }
        const xhr = makeXhr();
        xhr.open('PUT', url, true);
        for (const [name, value] of Object.entries(headers)) {
            try {
                xhr.setRequestHeader(name, value);
            } catch {
                // A header the browser reserves is set by the browser.
            }
        }
        xhr.upload?.addEventListener('progress', (e: ProgressEvent) => progress(e.loaded, e.lengthComputable ? e.total : bytes.byteLength));
        const onAbort = () => xhr.abort();
        signal.addEventListener('abort', onAbort, { once: true });
        const settle = () => signal.removeEventListener('abort', onAbort);
        xhr.addEventListener('load', () => {
            settle();
            let after: string | null = null;
            try {
                after = xhr.getResponseHeader('retry-after');
            } catch {
                // A header CORS does not expose is no header.
            }
            resolve({ status: xhr.status, error: '', url: xhr.responseURL || url, ...retryAfter(xhr.status, after) });
        });
        xhr.addEventListener('error', () => {
            settle();
            reject(new Error('the request failed -- the host may be unreachable, or may not allow this origin'));
        });
        xhr.addEventListener('abort', () => {
            settle();
            reject(new Error('cancelled'));
        });
        xhr.send(bytes as unknown as XMLHttpRequestBodyInit);
    });
}

/**
 * A sealed GET: fetched, its body read as a stream under `cap` bytes (0
 * none) with progress, and on a 2xx handed to `write` (the worker's tree)
 * before it is answered; any other status is answered as it came, nothing
 * written.
 */
async function getSealed(
    doFetch: typeof fetch,
    url: string,
    headers: Record<string, string>,
    cap: number,
    progress: (received: number, total: number) => void,
    signal: AbortSignal,
    write: (bytes: Uint8Array) => Promise<void>,
): Promise<Done> {
    const res = await doFetch(url, { method: 'GET', headers, credentials: 'omit', referrerPolicy: 'no-referrer', signal });
    const answered = res.url || url;
    if (res.status < 200 || res.status >= 300) {
        void res.body?.cancel().catch(() => undefined);
        return { status: res.status, error: '', url: answered, ...retryAfter(res.status, res.headers?.get?.('retry-after')) };
    }
    const declared = Number(res.headers?.get?.('content-length') ?? '');
    const total = Number.isFinite(declared) && declared > 0 ? declared : 0;
    if (cap > 0 && total > cap) {
        void res.body?.cancel().catch(() => undefined);
        return { status: 0, error: 'too large' };
    }
    const chunks: Uint8Array[] = [];
    let seen = 0;
    const reader = res.body?.getReader?.();
    if (reader) {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            seen += value.byteLength;
            if (cap > 0 && seen > cap) {
                void reader.cancel().catch(() => undefined);
                return { status: 0, error: 'too large' };
            }
            chunks.push(value);
            progress(seen, total);
        }
    } else {
        const whole = new Uint8Array(await res.arrayBuffer());
        if (cap > 0 && whole.byteLength > cap) return { status: 0, error: 'too large' };
        chunks.push(whole);
        seen = whole.byteLength;
    }
    const bytes = new Uint8Array(seen);
    let at = 0;
    for (const c of chunks) {
        bytes.set(c, at);
        at += c.byteLength;
    }
    await write(bytes);
    return { status: res.status, error: '', url: answered };
}

/**
 * A response's text, or null once it is past `cap` bytes (0: no cap): a
 * Content-Length above the cap is refused before anything is read, and a
 * body is read as a stream with a running byte count, given up past the
 * cap, never read whole first.
 */
export async function readCapped(res: Response, cap: number): Promise<string | null> {
    if (cap <= 0) return res.text();
    const declared = Number(res.headers?.get?.('content-length') ?? '');
    if (Number.isFinite(declared) && declared > cap) {
        void res.body?.cancel().catch(() => undefined);
        return null;
    }
    const reader = res.body?.getReader?.();
    if (!reader) {
        const text = await res.text();
        return new TextEncoder().encode(text).byteLength > cap ? null : text;
    }
    const decoder = new TextDecoder();
    let seen = 0;
    let text = '';
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        seen += value.byteLength;
        if (seen > cap) {
            void reader.cancel().catch(() => undefined);
            return null;
        }
        text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
}
