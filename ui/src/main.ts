import './styles/theme.css';
import './styles/app.css';
import { Backend } from './protocol/backend.js';
import { MockTransport } from './protocol/mock/mock-transport.js';
import { TauriTransport } from './protocol/tauri-transport.js';
import { WorkerTransport } from './protocol/worker-transport.js';
import type { Transport } from './protocol/transport.js';
import { Store } from './state/store.js';
import './views/app-shell.js';
import { useAvatars } from './views/avatar.js';
import { traceSink, traceTopics } from './trace.js';

/**
 * Boot.
 *
 * Which backend is behind the protocol is one decision, taken here and nowhere
 * else. Three hosts today, all speaking the same frames:
 *
 * - **tauri** -- `libtacky.a` linked into the desktop shell. Chosen on its own
 *   whenever the page is running in a Tauri window, because in that window
 *   there is no other sensible answer;
 * - **worker** -- Tacky under Emscripten in a Web Worker, which is what a
 *   plain browser gets once `make web` has put the wasm beside the page;
 * - **mock** -- an in-page stand-in, which is what a plain `npm run dev` gets.
 *
 * `?backend=` overrides, so the mock can be used inside the desktop app while
 * the UI is being worked on.
 */
function pickTransport(): Transport {
    const asked = new URLSearchParams(location.search).get('backend') ?? import.meta.env.VITE_BACKEND ?? '';
    const wanted = asked || (TauriTransport.available() ? 'tauri' : 'mock');
    switch (wanted) {
        case 'tauri':
            return new TauriTransport();
        case 'worker':
            // In public/, so the 15MB of Emscripten output beside it keeps
            // its own names and stays a sibling; see that file.
            return new WorkerTransport(new URL(`${import.meta.env.BASE_URL}tacky/tacky-worker.js`, location.href));
        default:
            // `?storage=locked` (or `pending-encrypt`, `pending-decrypt`)
            // starts the mock behind the storage gate, to work on it.
            return new MockTransport({
                storageStatus: new URLSearchParams(location.search).get('storage') ?? undefined,
            });
    }
}

/**
 * Follow the system's light/dark preference, as `Theme.qml` does with
 * `systemLight`/`systemDark`, until a palette is picked by hand.
 */
function applyTheme(): void {
    const stored = localStorage.getItem('anotherim.theme');
    const dark = matchMedia('(prefers-color-scheme: dark)').matches;
    document.documentElement.dataset.theme = stored ?? (dark ? 'midnight' : 'conversations');
}

async function main(): Promise<void> {
    applyTheme();
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);

    const backend = new Backend(pickTransport());
    const store = new Store(backend);
    useAvatars(store.avatars);
    const shell = document.createElement('aim-app-shell');
    shell.store = store;
    document.body.replaceChildren(shell);

    await backend.start();

    /*
     * Verbose output, because "it is doing nothing" and "it is doing something
     * that fails quietly" look identical from here.
     *
     * `?log=debug` turns the backend's own log up before anything connects, so
     * the session negotiation and every stanza in and out land in the page's
     * console -- Emscripten forwards the worker's stderr there. The levels are
     * `verbose`, `debug`, `info`, `warning` (the default), `error`, `fatal` and
     * `none`.
     *
     * `window.anotherim` is the same switch from the console, for a tab that is
     * already open and already misbehaving:
     *
     *     anotherim.log('debug')                 // everything
     *     anotherim.log('debug', 'taco.client')  // one subtree
     *     anotherim.log('warning')               // back to quiet
     */
    const asked = new URLSearchParams(location.search).get('log');
    if (asked) store.api.logSetLevel(asked);

    /*
     * The page's own traces (`trace.ts`), which the backend's log cannot cover:
     * attachments, uploads and the transport all run here.
     *
     * Pointed at `logWrite` so a line leaves by the same stderr as the
     * backend's, which is the only way to read one out of the desktop shell --
     * a release webview with no devtools and no query string to carry
     * `?trace=`. That is also why the level is asked for rather than assumed:
     * started as `anotherim --debug-level 3`, nothing in the page knows the
     * backend is verbose unless it enquires, and turning both halves up with
     * one flag is the whole point.
     */
    traceSink((level, text, obj) => store.api.logWrite(level, text, obj));
    const traceAsked = new URLSearchParams(location.search).get('trace');
    if (traceAsked !== null) {
        traceTopics(traceAsked);
    } else {
        try {
            if (/^(debug|verbose)$/.test(await store.api.logGetLevel())) traceTopics('all');
        } catch {
            // An old backend without `getlevel` is not a reason to fail to
            // start; it only means tracing waits to be asked for by name.
        }
    }

    Object.defineProperty(globalThis, 'anotherim', {
        value: {
            log: (level: string, obj?: string) => store.api.logSetLevel(level, obj),
            level: (obj?: string) => store.api.logGetLevel(obj),
            trace: (spec: string) => traceTopics(spec),
            store,
            backend,
        },
        writable: true,
        configurable: true,
    });

    await store.begin();
}

void main().catch((err: unknown) => {
    // Nothing above has a place to put a boot failure, so say it in the page.
    document.body.textContent = `another.im failed to start: ${err instanceof Error ? err.message : String(err)}`;
    console.error(err);
});
