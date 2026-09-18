/*
 * The backend, in a Web Worker.
 *
 * This file is the thinnest part of the client and is meant to stay that way.
 * Everything it does is move bytes between `postMessage` and the three globals
 * that worker/src/tacky.c reaches through; it parses nothing, and it knows
 * nothing about the protocol it carries. Framing, dispatch and the event loop
 * are all on the other side of those globals.
 *
 * Plain JavaScript, copied into `dist/web/tacky/` by `make web` rather than
 * compiled by Vite. Two reasons, and the second is the one that decided where
 * this file lives. The Emscripten output beside it (`tacky.mjs` and its
 * `.wasm`/`.data`) is 15MB of generated code that locates its siblings through
 * `import.meta.url`, so all four have to land in one directory with their own
 * names. And staging them under `ui/public/` -- the obvious way to get that --
 * would put them in *every* Vite build, so the Tauri desktop bundle would
 * carry a wasm backend it never loads.
 *
 * The cost is that `npm run dev` cannot serve this; `make dev` is the mock
 * backend, and `make web-serve` is the real one.
 *
 * The contract with ui/src/protocol/worker-transport.ts:
 *
 *   to the page    {type: 'ready'}              once the backend is up
 *                  {type: 'frame', data}        one lenpipe frame
 *                  {type: 'fatal', message}     nothing follows
 *                  {type: 'stopped'}            a clean shutdown finished
 *   from the page  {type: 'frame', data}        one lenpipe frame
 *                  {type: 'stop'}               please shut down
 */
import createTacky from './tacky.mjs';

/*
 * Anything arriving before the module is up waits here. The page is told
 * `ready` before the backend is created, so that the events the constructor
 * emits are posted to a page that is already listening -- which means a
 * request can legitimately arrive while the interpreter is still starting.
 */
const inbox = [];
globalThis.tackyInbox = inbox;
globalThis.tackyStopRequested = false;

globalThis.tackyOutbox = (text) => {
    postMessage({ type: 'frame', data: text });
};

/*
 * The backend's out-of-band notes. `ok` lines are progress; a `FAIL` line is
 * the end of the road -- the interpreter could not start, or the framing was
 * lost, and neither is something the page can retry its way out of.
 */
globalThis.tackyReport = (line) => {
    if (line.startsWith('FAIL')) {
        postMessage({ type: 'fatal', message: line.slice(5) });
    } else {
        console.debug('[tacky]', line);
    }
};

self.addEventListener('message', (ev) => {
    const msg = ev.data;
    if (msg?.type === 'frame' && typeof msg.data === 'string') {
        inbox.push(msg.data);
    } else if (msg?.type === 'stop') {
        globalThis.tackyStopRequested = true;
    }
});

async function main() {
    const Module = await createTacky();
    if (Module.ccall('tacky_boot', 'number', [], []) !== 0) {
        return; // tackyReport has already said what went wrong
    }

    /*
     * Transient: the store never touches a file, so a reload starts empty.
     * A browser's durable answer is an IDBFS mount and an explicit
     * `FS.syncfs`, which is its own piece of work -- see PROJECT.md.
     */
    if (Module.ccall('tacky_start', 'number', ['string'], ['-transient 1']) !== 0) {
        return; // the `fatal` from tackyReport rejects the page's start()
    }

    /*
     * Ready last, so that it means the backend is up and a backend that could
     * not start rejects the page's `start()` instead of leaving it to time out.
     *
     * The events `taco`'s constructor emits -- an `account <Added>` for every
     * account it finds -- are posted from inside `tacky_start`, before this,
     * and are *not* lost: `WorkerTransport` attaches its frame listener before
     * anything can arrive rather than swapping one in on `ready`. It did the
     * latter once, and dropped exactly those.
     */
    postMessage({ type: 'ready' });

    /*
     * The event loop. Asyncify unwinds the C stack inside `vwait`, which is
     * what hands this thread back to JavaScript between events -- so this call
     * is asynchronous and everything above keeps running while it is on the
     * stack. It settles only when the page asks us to stop.
     */
    await Module.ccall('tacky_run', 'number', [], [], { async: true });
    postMessage({ type: 'stopped' });
}

main().catch((err) => {
    postMessage({ type: 'fatal', message: err instanceof Error ? err.message : String(err) });
});
