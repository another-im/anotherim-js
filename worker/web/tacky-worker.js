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
 *                  {type: 'file', id, op, ...}  move a file in or out (below);
 *                                               `read`/`write` a sealed file
 *                                               a `file <Transfer>` named
 *                  {type: 'frame-counts'}       how many frames frame E2EE
 *                                               passed and dropped (frames.js)
 *                  {type: 'frame-streams', readable, writable, options}
 *                                               one sender's or receiver's
 *                                               encoded streams (Chromium)
 *   to the page    {type: 'file', id, ...}      its answer
 *                  {type: 'frame-counts', counts}
 *                  {type: 'frame-decrypted', track}  a received track's first
 *                                               decrypted frame (frames.js)
 */
import createTacky from './tacky.mjs';
import { openStore, STORE } from './store.js';
import { frameCounts, onTrackDecrypted, runTransformer, workerTakesTransforms } from './frames.js';

/*
 * Frame E2EE (frames.js): the page's RTCRtpScriptTransforms run here, where
 * the keys are, when the page has RTCRtpScriptTransform (it says so with
 * `fe` in this script's URL, ui/src/protocol/backend-choice.ts) and this
 * worker takes their `rtctransform` events; the backend is then started
 * with `-media-frame-e2ee transform`, and an encrypted SFU call (a MUX
 * voice channel's, a MatrixRTC one) runs here. Without both, the backend
 * says it cannot, and such a call is refused (never joined in the clear).
 */
let tackyModule = null;
const FRAME_E2EE = /[?&]fe(=|&|$)/.test(String(self.location?.search ?? '')) && workerTakesTransforms(self);
if (FRAME_E2EE) {
    self.addEventListener('rtctransform', (ev) => runTransformer(() => tackyModule, ev.transformer));
    onTrackDecrypted((track) => postMessage({ type: 'frame-decrypted', track }));
}

/*
 * The backend's stderr is this tab's console, a line at a time: a backup
 * code in it (six groups of four, XEP-0373 5.4) masked. The page's own
 * texts pass ui/src/log-mask.ts, which looks for more.
 */
const CODE = /[a-z\d]{4}(?:(?:\\+[nrt]|%20|\s)*(?:[-\u2010-\u2015\u2212]|\\+u002d|%2D)(?:\\+[nrt]|%20|\s)*[a-z\d]{4}){5}/gi;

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
    } else if (msg?.type === 'frame-counts') {
        postMessage({ type: 'frame-counts', counts: frameCounts });
    } else if (msg?.type === 'frame-streams' && FRAME_E2EE && msg.readable && msg.writable) {
        // Chromium's encoded streams of one sender or receiver of an
        // encrypted call's pc (ui/src/protocol/frame-e2ee.ts): through the
        // transform as an rtctransform's are.
        runTransformer(() => tackyModule, { readable: msg.readable, writable: msg.writable, options: msg.options });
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
 * A path `put` or `scratch` handed out, and nothing else: `N-name`, the
 * name one `cleanName` leaves as it is, directly under /xfer. A prefix test let
 * `/xfer/../store/...` through, and Emscripten resolves the `..`, so `take`
 * would have read a store file and then unlinked it.
 */
function xferPath(raw) {
    const path = String(raw ?? '');
    const name = path.slice(XFER.length + 1);
    const kept = /^\d+-(.+)$/.exec(name);
    if (!path.startsWith(`${XFER}/`) || !kept || kept[1] !== cleanName(kept[1]))
        throw new Error('not a transfer path');
    return path;
}

/** The longest name `cleanName` gives, in bytes of UTF-8 (the shell's NAME_MAX, src-tauri/src/open.rs). */
const NAME_MAX = 200;

/*
 * A sender's or picker's file name as the shell's `clean` makes it
 * (src-tauri/src/open.rs), its letters kept in any script (a Cyrillic
 * name never becomes one `_` a letter): the last path segment,
 * without control and bidi characters or `: * ? " < > |`, no leading dot,
 * no trailing dot or space, no Windows device name, at most NAME_MAX bytes
 * cut on a character from the stem so the extension stays; "file" when
 * nothing is left.
 */
function cleanName(raw) {
    const last = String(raw).split(/[/\\]/).pop() ?? '';
    // eslint-disable-next-line no-control-regex
    const kept = last.replace(/[\u0000-\u001f\u007f-\u009f:*?"<>|\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');
    let out = kept.trim().replace(/^\.+/, '').replace(/[. ]+$/, '').trim() || 'file';
    const device = out.split('.')[0].trimEnd().toLowerCase();
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(device)) out = `_${out}`;
    const enc = new TextEncoder();
    if (enc.encode(out).length > NAME_MAX) {
        const dot = out.lastIndexOf('.');
        const ext = dot > 0 && enc.encode(out.slice(dot)).length <= 16 ? out.slice(dot) : '';
        const room = NAME_MAX - enc.encode(ext).length;
        const chars = Array.from(out.slice(0, out.length - ext.length));
        let stem = '';
        for (const c of chars) {
            if (enc.encode(stem + c).length > room) break;
            stem += c;
        }
        out = stem.replace(/[. ]+$/, '') + ext;
    }
    return out;
}

/** An Emscripten ErrnoError has no message of its own: its code says what went wrong. */
function errorText(err) {
    if (err instanceof Error && err.message) return err.message;
    if (err && typeof err === 'object' && ('code' in err || 'errno' in err)) return `file error ${err.code ?? 'errno ' + err.errno}`;
    return String(err);
}

let fs = null;
let fileSeq = 0;
/* The persistent backend's cache and data directories (`main`), for `sealedPath`; null when transient. */
let backendDirs = null;

/*
 * A path a sealed `file <Transfer>` named (libtacky transfer.tcl
 * `-transfer-sealed`: the ciphertext of a Megolm or Matrix file, or of a
 * Delta Chat mail that travels by link, never its key), and nothing else:
 * absolute, no `.` or `..` segment, and for `read` under the backend's
 * cache's `attachments/` (where libtacky stages the ciphertext it uploads),
 * for `write` a `.part` under its data's `attachments/` or a mail, a `.pgp`
 * under its cache's `attachments/chatmail-in/` (where a download lands before
 * it is checked and decrypted). The store's databases are beside them and
 * never reachable.
 */
function sealedPath(raw, op) {
    const path = String(raw ?? '');
    const segs = path.split('/');
    if (!path.startsWith('/') || segs.slice(1).some((s) => s === '' || s === '.' || s === '..'))
        throw new Error('not a sealed transfer path');
    const ok = (backendDirs ?? transientDirs()).some(({ cache, data }) =>
        op === 'read'
            ? path.startsWith(`${cache}/attachments/`)
            : (path.startsWith(`${data}/attachments/`) && path.endsWith('.part')) ||
              (path.startsWith(`${cache}/attachments/chatmail-in/`) && path.endsWith('.pgp')));
    if (!ok) throw new Error('not a sealed transfer path');
    return path;
}

function onFile(msg) {
    const reply = { type: 'file', id: msg.id };
    try {
        if (!fs) throw new Error('the backend is not up yet');
        const name = cleanName(String(msg.name ?? 'file'));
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
                // until a reload otherwise.
                const path = xferPath(msg.path);
                try {
                    fs.unlink(path);
                } catch {
                    // Already gone is what was asked for.
                }
                break;
            }
            case 'read': {
                const data = fs.readFile(sealedPath(msg.path, 'read'));
                reply.data = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
                postMessage(reply, [reply.data]);
                return;
            }
            case 'write':
                fs.writeFile(sealedPath(msg.path, 'write'), new Uint8Array(msg.data));
                break;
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
 * A transient backend's directories: Tcl's `file tempdir tacky-transient`
 * (libtacky client.tcl) under the temporary directory, made at start, so
 * matched by prefix rather than known.
 */
function transientDirs() {
    try {
        return fs
            .readdir('/tmp')
            .filter((n) => n.startsWith('tacky-transient'))
            .map((n) => ({ cache: `/tmp/${n}/cache`, data: `/tmp/${n}/data` }));
    } catch {
        return []; // no temporary directory: nothing is reachable
    }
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
    const Module = await createTacky({ printErr: (line) => console.error(String(line).replace(CODE, '[code]')) });
    tackyModule = Module;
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
    // Read by tacky_boot (src/tacky.c, tacky_host_receipt): only IDBFS needs
    // the persistence loop's sync before a stanza is acked; on OPFS, and in
    // memory, the commit is as durable as the store gets.
    globalThis.tackyHostReceipt = store.kind === 'idbfs';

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
    // Where the backend keeps a sealed transfer's file (`sealedPath`); a
    // transient backend's are under the temporary directory it makes,
    // whatever its name.
    backendDirs = persistent ? [{ cache: `${STORE}/cache`, data: `${STORE}/data` }] : null;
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
     * with "no transfer backend" rather than wait for a host (libtacky
     * transfer.tcl); this worker has no sockets, and the browser tab is the one host
     * whose HTTP is the page's (XMLHttpRequest and fetch, under the
     * browser's TLS), which ui/src/protocol/http.ts routes to only there.
     * What Tacky itself asks and keeps in memory (OAuth's metadata,
     * registration and token, ejabberd's sign-in page) comes to the page as
     * `file <Transfer>`, and ui/src/protocol/worker-http.ts fetches it.
     * -transfer-sealed 1: so do a Megolm chat's file and a Delta Chat mail
     * too large to go inline, which only Tacky can encrypt and open -- its ciphertext, by its path here, which the
     * page reads (`read`) to PUT or fills (`write`) from its GET.
     * -error-detail 1: a refused call brings its code as a fourth element
     * (ui/src/protocol/frames.ts); libtacky before 1.5.0-rc1 does not start
     * with it.
     */
    const frameE2ee = FRAME_E2EE ? ' -media-frame-e2ee transform' : '';
    // What the page's calls do, said in this script's URL: it shows a peer's
    // shared screen beside its camera and shares its own so (`tv`); it
    // follows the peer's ICE restart, and makes one when asked (`ir`).
    const asked = new URLSearchParams(String(self.location?.search ?? ''));
    const callCaps = [asked.has('tv') && 'twoVideos', asked.has('ir') && 'iceRestart'].filter(Boolean);
    const caps = callCaps.length ? ` -media-sfu-caps {${callCaps.join(' ')}}` : '';
    const args = `${dirs} -media remote${frameE2ee}${caps} -transfer memory -transfer-sealed 1 -client-name {another.im (Js)} -client-form web -error-detail 1`;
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
