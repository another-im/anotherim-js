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
 *                  {type: 'fatal', message}     nothing follows; `code:
 *                                               'store-busy'` when the store
 *                                               is another tab's
 *                  {type: 'stopped'}            a clean shutdown finished
 *   from the page  {type: 'frame', data}        one lenpipe frame
 *                  {type: 'stop'}               please shut down
 *                  {type: 'file', id, op, ...}  move a file in or out (below)
 *   to the page    {type: 'file', id, ...}      its answer
 */
import createTacky from './tacky.mjs';
import { openStore, STORE } from './store.js';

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
    } else if (msg?.type === 'file') {
        onFile(msg);
    }
});

/*
 * The page's way to a path. Emscripten's tree is this worker's alone, and a
 * `File` the page picked has bytes but no path the backend could open, so a
 * backup to restore is written here first and `storage import` is given the
 * result; a backup being made goes the other way, `storage export` writing
 * where `scratch` said and `take` carrying the bytes back out.
 *
 * `/xfer` is memory, deliberately outside the store's mount: what passes
 * through is copied in and out again and has no business being persisted --
 * a backup file left in the store would sit beside the very store it holds.
 */
const XFER = '/xfer';

/*
 * A path `put` or `scratch` handed out, and nothing else: one name of the
 * characters they keep, directly under /xfer. A prefix test let
 * `/xfer/../store/...` through, and Emscripten resolves the `..`, so `take`
 * would have read a store file and then unlinked it.
 */
function xferPath(raw) {
    const path = String(raw ?? '');
    const name = path.slice(XFER.length + 1);
    if (!path.startsWith(`${XFER}/`) || !/^[A-Za-z0-9._@-]+$/.test(name) || name === '.' || name === '..')
        throw new Error('not a transfer path');
    return path;
}

/** An Emscripten ErrnoError has no message of its own: its code says what went wrong. */
function errorText(err) {
    if (err instanceof Error && err.message) return err.message;
    if (err && typeof err === 'object' && ('code' in err || 'errno' in err)) return `file error ${err.code ?? 'errno ' + err.errno}`;
    return String(err);
}

let fs = null;
let fileSeq = 0;

function onFile(msg) {
    const reply = { type: 'file', id: msg.id };
    try {
        if (!fs) throw new Error('the backend is not up yet');
        const name = String(msg.name ?? 'file').replace(/[^A-Za-z0-9._@-]/g, '_');
        switch (msg.op) {
            case 'put': {
                reply.path = `${XFER}/${++fileSeq}-${name}`;
                fs.writeFile(reply.path, new Uint8Array(msg.data));
                break;
            }
            case 'scratch':
                reply.path = `${XFER}/${++fileSeq}-${name}`;
                break;
            case 'drop': {
                // What `put` left, once the backend is done with it: a
                // restore's copy is the whole backup, and MEMFS holds it
                // until a reload otherwise (review 2026-09-29, M7).
                const path = xferPath(msg.path);
                try {
                    fs.unlink(path);
                } catch {
                    // Already gone is what was asked for.
                }
                break;
            }
            case 'take': {
                const path = xferPath(msg.path);
                const data = fs.readFile(path);
                fs.unlink(path);
                reply.data = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
                postMessage(reply, [reply.data]);
                return;
            }
            default:
                throw new Error(`unknown file op ${msg.op}`);
        }
    } catch (err) {
        reply.error = errorText(err);
    }
    postMessage(reply);
}

/*
 * Give the backend somewhere durable to keep its store: store.js mounts it
 * at /store, in OPFS where the browser has sync access handles (files used
 * in place, worker/js/opfsfs.js), in IndexedDB through IDBFS where it has
 * not, moving an IndexedDB store into OPFS once when it finds one. Either way
 * the sqlite3 Tcl package goes on using ordinary file calls, and the timer
 * the interpreter drives (`tacky_persist_loop` in src/tacky.c) calls
 * `FS.syncfs`: for OPFS a flush of whatever is unflushed, for IDBFS the copy
 * back out. A sync that succeeded is also the receipt that lets the backend
 * acknowledge the server's stanzas as kept (the superproject's
 * LOCALSTORE.md §4); one that failed releases nothing.
 *
 * It may be neither: a private window or a browser with site data blocked
 * refuses both, and node -- where the tests run -- has none at all. Both
 * fall back to a session that works for as long as it is open, which is
 * what `-transient` gives us. And it may be another tab's, which is the end
 * of this one: a store has one backend at a time.
 */
async function main() {
    const Module = await createTacky();
    const t0 = performance.now();
    let store;
    try {
        store = await openStore(Module);
    } catch (err) {
        const code = err?.code;
        postMessage({
            type: 'fatal',
            code,
            message: code === 'store-busy' ? err.message : `the message store could not be opened: ${err?.message ?? err}`,
        });
        return;
    }
    console.debug('[tacky] store:', store.kind, `${Math.round(performance.now() - t0)} ms`, store.migrated ?? '');
    const persistent = store.kind !== 'memory';
    Module.FS.mkdir(XFER);
    fs = Module.FS;
    // Read by the `tacky_syncfs` in src/tacky.c, so that the timer does no
    // work when there is nothing behind the filesystem.
    globalThis.tackyPersistent = persistent;

    if (Module.ccall('tacky_boot', 'number', [], []) !== 0) {
        return; // tackyReport has already said what went wrong
    }

    /*
     * `-transient 0` and directories under the mount, so accounts.db and the
     * per-account stores are files that survive a reload. Without a mount
     * there is nothing to survive onto, and transient is the honest answer:
     * taco then keeps a temp-file store rather than writing to a filesystem
     * that evaporates, and the acks are released on the loop's timer with
     * nothing to wait for (src/tacky.c, the persistence loop).
     */
    const dirs = persistent
        ? `-transient 0 -config-dir ${STORE}/config -data-dir ${STORE}/data -cache-dir ${STORE}/cache`
        : '-transient 1';
    /*
     * `-media remote`: a call's peer connection is the page's, not this
     * heap's. The backend keeps the signalling and sends the SDP across as
     * `calls <MediaOpen>`/`<MediaRemote>`/`<MediaCandidate>`; without this the
     * calls module would reach for libdatachannel, which is a refusing stub
     * here, and fail the call at the first `::rtc::pc::new`.
     */
    /*
     * What this client is on the wire (another-tacky/README.md): the XMPP
     * resource and XEP-0388 software name "another.im (Js)", and the disco
     * identity type `web` -- a browser, whatever it runs on; the Tauri shell
     * says pc or phone for itself (src-tauri/src/app.rs).
     */
    /*
     * -transfer memory: the page moves a file's bytes itself (message
     * upload_slot, its own PUT and GET), so a transfer of a file fails here
     * with "no transfer backend" rather than wait for a host (docs/TRANSFER.md
     * §4); this worker has no sockets, and the browser tab is the one host
     * whose HTTP is the page's (XMLHttpRequest and fetch, under the
     * browser's TLS), which ui/src/protocol/http.ts routes to only there.
     * What Tacky itself asks and keeps in memory (OAuth's metadata,
     * registration and token, ejabberd's sign-in page) comes to the page as
     * `file <Transfer>`, and ui/src/protocol/worker-http.ts fetches it.
     */
    const args = `${dirs} -media remote -transfer memory -client-name {another.im (Js)} -client-form web`;
    if (Module.ccall('tacky_start', 'number', ['string'], [args]) !== 0) {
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
