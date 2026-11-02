import type { Backend } from './backend.js';
import { OFFLINE_ERROR, httpHalted } from './http.js';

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
 * timeout) withdraws one with `file <TransferCancel>`. A transfer of a file never comes
 * here: the worker refuses those, and the page keeps its own uploads and
 * downloads (`protocol/http.ts`).
 */
export function serveWorkerHttp(backend: Pick<Backend, 'on' | 'notify'>, doFetch: typeof fetch = (...a) => fetch(...a)): () => void {
    const running = new Map<string, AbortController>();
    const offTransfer = backend.on('file', 'Transfer', (args) => {
        const id = String(args.id ?? '');
        if (!id) return;
        const answer = (done: Record<string, string | number>) => {
            if (!running.delete(id)) return;
            backend.notify('file', 'transfer_done', { id, ...done });
        };
        if (args.path) {
            backend.notify('file', 'transfer_done', { id, status: 0, error: 'the page moves no files for the backend' });
            return;
        }
        // Offline mode: the backend asks for nothing then, and should it, nothing goes.
        if (httpHalted()) {
            backend.notify('file', 'transfer_done', { id, status: 0, error: OFFLINE_ERROR });
            return;
        }
        const abort = new AbortController();
        running.set(id, abort);
        const headers: Record<string, string> = {};
        const given = args.headers;
        if (given && typeof given === 'object' && !Array.isArray(given)) {
            for (const [k, v] of Object.entries(given)) headers[k] = String(v);
        }
        if (args.type && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['Content-Type'] = String(args.type);
        const method = String(args.method || 'GET');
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

/**
 * A response's text, or null once it is past `cap` bytes (0: no cap): a
 * Content-Length above the cap is refused before anything is read, and a
 * body is read as a stream with a running byte count, given up past the
 * cap (the audit of 2026-10-27, U6: the whole body was read first, and its
 * UTF-16 length compared).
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
