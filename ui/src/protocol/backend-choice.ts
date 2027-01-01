/**
 * Which backend the page talks to, and the browser's worker started early.
 *
 * `boot.ts` picks the transport (its `pickTransport` says why there are
 * three); the choice is here so `main.ts` can make it too, before a single
 * view is imported: in a browser the backend is Tacky under Emscripten in a
 * worker, whose start (the wasm fetched and compiled, the interpreter
 * booted, the store opened) is what the page's first answer waits for, and
 * the page's own start -- the language pack, the views -- can run beside it
 * rather than before it (tools/perf/startup-webkit.py). Nothing here imports
 * anything, so the entry chunk stays small.
 */
import { pageTakesFrameTransforms } from './frame-e2ee.js';
import { TWO_VIDEOS } from '../state/call-video.js';

export type BackendKind = 'tauri' | 'mock' | 'worker';

/** `?backend=` (or VITE_BACKEND) if given; else the shell's, the mock where the build has one, the worker. */
export function chosenBackend(params: URLSearchParams, inTauri: boolean): BackendKind {
    const mockable = import.meta.env.DEV || import.meta.env.VITE_MOCK === '1';
    const asked = params.get('backend') ?? import.meta.env.VITE_BACKEND ?? '';
    const wanted = asked || (inTauri ? 'tauri' : mockable ? 'mock' : 'worker');
    if (wanted === 'tauri') return 'tauri';
    if (mockable && wanted !== 'worker') return 'mock';
    return 'worker';
}

/** Where the worker is: under dist/web/tacky/, beside the Emscripten output (worker/web/tacky-worker.js). */
export function workerUrl(): URL {
    const url = new URL(`${import.meta.env.BASE_URL}tacky/tacky-worker.js`, location.href);
    // The page can put an SFU call's frames through the worker's transform
    // (frame-e2ee.ts): the backend then says it runs encrypted calls.
    if (pageTakesFrameTransforms()) url.searchParams.set('fe', '1');
    // The page shows a peer's screen beside its camera (state/call-video.ts).
    if (TWO_VIDEOS) url.searchParams.set('tv', '1');
    // The page follows the peer's ICE restart, and makes one where libtacky asks (state/calls.ts #restartIce).
    url.searchParams.set('ir', '1');
    return url;
}

/** What a worker said before a transport took it: a message, or its error. */
export type HeldEvent = ['message', MessageEvent] | ['error', ErrorEvent];

interface Early {
    href: string;
    worker: Worker;
    /** In order. */
    events: HeldEvent[];
    message: (e: MessageEvent) => void;
    error: (e: ErrorEvent) => void;
}

let early: Early | null = null;

/**
 * Start the backend's worker now, for `WorkerTransport.start` to take over
 * (`takeEarlyWorker`). A worker's messages that find no listener are lost,
 * so what it says meanwhile is kept and handed over with it.
 */
export function startWorkerEarly(url: URL): void {
    if (early || typeof Worker === 'undefined') return;
    const worker = new Worker(url, { type: 'module', name: 'tacky' });
    const events: HeldEvent[] = [];
    const message = (e: MessageEvent) => events.push(['message', e]);
    const error = (e: ErrorEvent) => events.push(['error', e]);
    worker.addEventListener('message', message);
    worker.addEventListener('error', error);
    early = { href: url.href, worker, events, message, error };
}

/** The worker `startWorkerEarly` started for `url`, once, with what it said so far; null if none was. */
export function takeEarlyWorker(url: URL): { worker: Worker; events: HeldEvent[] } | null {
    const e = early;
    if (!e || e.href !== url.href) return null;
    early = null;
    e.worker.removeEventListener('message', e.message);
    e.worker.removeEventListener('error', e.error);
    return { worker: e.worker, events: e.events };
}
