/*
 * tacky.c - the browser backend host.
 *
 * One more place Tacky's JSON protocol is spoken from, beside the Qt client's
 * linked `libtacky.a`, the GTK client's `tackyd-json` child process and the
 * Tauri shell. Here the backend is Tcl 9 compiled to wasm, running in a Web
 * Worker, and the "pipe" to the client is `postMessage`.
 *
 * Nothing new is invented on the Tcl side. `bin/tacky-embed.tcl`, which
 * libtacky's platforms/wasm.mk writes into the staged tree, is sourced verbatim -- it is already the entry point for a host that carries
 * whole JSON messages across a native callback rather than over stdio, which is
 * exactly this situation. So the Tcl half of the browser backend is a file this
 * repository does not own and does not patch, and everything specific to a
 * browser is here:
 *
 *   JS -> Tcl   the page posts lenpipe frames; they are queued on the JS side,
 *               drained by the pump (see tclemnotify.c for why it must be
 *               pulled and not pushed), reassembled here, and each complete
 *               message is handed to `::tacky::core::wire::dispatch` from a
 *               Tcl event.
 *   Tcl -> JS   `tacky_native_emit` is a C command; it frames its argument and
 *               hands it to JavaScript, which posts it to the page.
 *
 * The framing lives in C rather than in either script because C is where the
 * pipe is: the JS side stays a conduit that never parses anything, and the Tcl
 * side keeps the embed entry point's shape, which is one message in, one
 * message out.
 */

#include <emscripten.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <tcl.h>

#include "tclemnotify.h"

/*
 * The extensions this build has, linked in rather than loaded -- see
 * tclboot.c, which says why at length; libtacky's embed/extensions.h less
 * Tackymedia. `tacky::core` is the core: the stream core whose XMPP streams
 * run over the page's WebSocket, woken by its callbacks, the XML boundary,
 * JSON, and the keyring file's commands beside the store; `sqlite3` is the
 * store -- the sqlite3 Tcl package from the same amalgamation the desktop
 * builds, without the codec (LOCALSTORE.md §2).
 */
extern int Sqlite3_Init(Tcl_Interp *);
extern int Tackycore_Init(Tcl_Interp *);
extern int Tackyomemo_Init(Tcl_Interp *);
extern int Tackycrypto_Init(Tcl_Interp *);

/*
 * The protocols the backend's browser build carries (platforms/wasm.mk
 * writes tacky_build.h; an older backend has none and
 * carries no LiveKit).
 */
#if defined(__has_include)
#if __has_include("tacky_build.h")
#include "tacky_build.h"
#endif
#endif
#ifndef TACKY_BUILD_LIVEKIT
#define TACKY_BUILD_LIVEKIT 0
#endif
#if TACKY_BUILD_LIVEKIT
extern int Tackylivekit_Init(Tcl_Interp *);
#endif
/* MatrixRTC has no archive of its own: the LiveKit client's carries its Init. */
#ifndef TACKY_BUILD_MATRIXRTC
#define TACKY_BUILD_MATRIXRTC 0
#endif
#if TACKY_BUILD_LIVEKIT && TACKY_BUILD_MATRIXRTC
extern int Tackymatrixrtc_Init(Tcl_Interp *);
#endif
#ifndef TACKY_BUILD_OLM
#define TACKY_BUILD_OLM 0
#endif
#if TACKY_BUILD_OLM
extern int Tackyolm_Init(Tcl_Interp *);
#endif
#ifndef TACKY_BUILD_OTR
#define TACKY_BUILD_OTR 0
#endif
#if TACKY_BUILD_OTR
extern int Tackyotr_Init(Tcl_Interp *);
#endif
#ifndef TACKY_BUILD_MTPROTO
#define TACKY_BUILD_MTPROTO 0
#endif
#if TACKY_BUILD_MTPROTO
extern int Tackymtproto_Init(Tcl_Interp *);
#endif
#ifndef TACKY_BUILD_OPENPGP
#define TACKY_BUILD_OPENPGP 0
#endif
#if TACKY_BUILD_OPENPGP
extern int Tackyopenpgp_Init(Tcl_Interp *);
#endif

static const struct {
    const char *name;
    int (*init)(Tcl_Interp *);
} EXTENSIONS[] = {
    /*
     * The store: `package require sqlite3` is what tacky::core::storage and
     * the history SQL run on. Called rather than registered as a static
     * package (tclboot.c says why), so the image index's zipfs-only
     * `load {} Sqlite3` is never needed here.
     */
    { "sqlite3", Sqlite3_Init },
    /*
     * The core, the package tacky::core: the stream every XMPP session
     * (tacky::xmpp::session) runs on, over the page's WebSocket here; the XML
     * boundary (tacky::core::xml), JSON, and the keyring's commands, what
     * `package require tacky::core::keyring` sits on.
     */
    { "tacky::core", Tackycore_Init },
    /*
     * The ratchet. Compiled rather than stubbed, because a browser has an
     * answer for WebRTC and for HTTP and none at all for a double ratchet --
     * and because a client that cannot decrypt is a client half the network
     * is invisible to. The package tacky::omemo, over the Rust tacky-omemo.
     */
    { "tacky::omemo", Tackyomemo_Init },
    /*
     * The push envelope and the registration hashcash, the package
     * tacky::crypto over the Rust tacky-crypto (libtacky's ext/crypto).
     * Registering against a server that runs mod_registry_pow needs it: pure
     * Tcl SHA-256 under Emscripten is far too slow to find a difficulty-5
     * stamp.
     */
    { "tacky::crypto", Tackycrypto_Init },
#if TACKY_BUILD_OLM
    /*
     * Olm and Megolm, the package tacky::olm over the Rust tacky-olm
     * (vodozemac): the matrix module's device, without which it is inert
     * here, so a Matrix chat through the gateway is plain text only and a
     * MUX channel on Megolm cannot be read at all.
     */
    { "tacky::olm", Tackyolm_Init },
#endif
#if TACKY_BUILD_OTR
    /*
     * OTR, the package tacky::otr over the Rust tacky-otr: a contact's OTR
     * conversation, as on the desktop (the owner, 2026-12-01: the web does
     * what the desktop does).
     */
    { "tacky::otr", Tackyotr_Init },
#endif
#if TACKY_BUILD_MTPROTO
    /*
     * MTProto 2.0's end-to-end half, the package tacky::mtproto over the
     * Rust tacky-mtproto: a Telegram secret chat, as on the desktop.
     */
    { "tacky::mtproto", Tackymtproto_Init },
#endif
#if TACKY_BUILD_OPENPGP
    /*
     * OpenPGP, the package tacky::openpgp over the Rust tacky-openpgp: the
     * modules ox and chatmail (Delta Chat; its own package is provided
     * below), off until an account turns them on. Without it `library
     * version` names neither, and the web client has nothing of them.
     */
    { "tacky::openpgp", Tackyopenpgp_Init },
#endif
#if TACKY_BUILD_LIVEKIT
    /*
     * The LiveKit client, the package tacky::livekit over the Rust
     * tacky-livekit: a MUX voice channel's call (and a MatrixRTC one's)
     * signals to its SFU from here, over the page's WebSocket, and its
     * media is the page's RTCPeerConnections (`-media remote`, <MediaOpen>
     * -sfu). Without it the web client had no voice channels at all.
     */
    { "tacky::livekit", Tackylivekit_Init },
#endif
#if TACKY_BUILD_LIVEKIT && TACKY_BUILD_MATRIXRTC
    /*
     * The same commands as the package tacky::matrixrtc, for the MatrixRTC
     * module (an Element Call room's call): libtacky's libtacky_livekit.a
     * carries Tackymatrixrtc_Init. Unregistered, `package require
     * tacky::matrixrtc` failed and every MatrixRTC join was refused with
     * "this build has no MatrixRTC".
     */
    { "tacky::matrixrtc", Tackymatrixrtc_Init },
#endif
};

/* The embed entry point, staged into the interpreter's filesystem. */
#define EMBED_SCRIPT "/tcl/bin/tacky-embed.tcl"

static Tcl_Interp *interp = NULL;

/* -- the JavaScript side ------------------------------------------------- */

/*
 * One queued inbound chunk, or NULL when the queue is empty.
 *
 * Whatever the page posts is pushed onto `tackyInbox` by the worker glue and
 * collected from here, because JavaScript cannot call into the interpreter
 * while it is waiting (tclemnotify.c). A chunk is *not* assumed to be a whole
 * frame: the reassembly below makes no demands on how the page chose to split
 * its writes.
 *
 * `stringToNewUTF8` mallocs on the wasm heap; the caller frees.
 */
EM_JS(char *, tacky_take_chunk, (void), {
    const q = globalThis.tackyInbox;
    if (!q || q.length === 0) {
        return 0;
    }
    return stringToNewUTF8(q.shift());
});

/*
 * Has the page asked us to stop? Pulled, and cleared, for the same reason the
 * frames are: a `ccall` made while `vwait` is suspended does not run, so an
 * exported `tacky_stop` would look like it worked and do nothing.
 */
EM_JS(int, tacky_take_stop, (void), {
    if (!globalThis.tackyStopRequested) {
        return 0;
    }
    globalThis.tackyStopRequested = false;
    return 1;
});

/* Hand one framed message to the page. */
EM_JS(void, tacky_post, (const char *text), {
    globalThis.tackyOutbox(UTF8ToString(text));
});

/*
 * Make the store durable, and wait for it: `FS.syncfs`, which for the OPFS
 * store (worker/js/opfsfs.js, the store wherever the browser has sync access
 * handles) is a flush of the handles written since the last one -- each
 * commit's fsync has flushed its own already -- and for the IDBFS fallback
 * writes every changed file back to IndexedDB whole.
 *
 * `EM_ASYNC_JS` rather than a callback, and that is the whole point: Asyncify
 * unwinds the C stack for the duration, so the interpreter is *stopped* while
 * IndexedDB works and resumes when it is done. That is what makes the snapshot
 * safe to take -- this is called from a Tcl timer, so no SQLite operation is
 * part-way through, and none can start until it returns. IDBFS copies whole
 * files, so a snapshot taken mid-transaction could pair a database with the
 * wrong write-ahead log.
 *
 * Returns 0, or 1 if IndexedDB refused. A private window, or a browser with
 * site data blocked, is a refusal rather than a crash: the session keeps
 * working, in memory, for as long as the tab is open. With no mount at all
 * (tackyPersistent false) there is nothing to write and the answer is 0: see
 * tacky_persist_loop for what that means for the acks.
 */
EM_ASYNC_JS(int, tacky_syncfs, (void), {
    if (!globalThis.tackyPersistent) {
        return 0;
    }
    return await new Promise((resolve) => {
        FS.syncfs(false, (err) => {
            if (err) console.error('anotherim: could not persist the store:', err);
            resolve(err ? 1 : 0);
        });
    });
});

/*
 * Whether this host owns the durability receipt (tacky_persist_loop): only
 * where a commit is not yet on disk, the IDBFS fallback, whose files reach
 * IndexedDB on the loop's copy. On OPFS a commit's fsync flushes its file's
 * sync access handle, so the commit is the durable point and the client acks
 * after each batch as on the desktop -- where the 5 s receipt would hold
 * every ack of a catch-up until the next sync, and a tab killed meanwhile
 * would have the server resend all of it to the next start. A
 * memory store has nothing a later copy could keep either. The worker sets
 * `tackyHostReceipt` from the store it mounted; absent, the host owns it, as
 * before.
 */
EM_JS(int, tacky_host_receipt, (void), {
    return globalThis.tackyHostReceipt === false ? 0 : 1;
});

/* Out-of-band notes: boot progress, and anything fatal. */
EM_JS(void, tacky_report, (const char *text), {
    const s = UTF8ToString(text);
    if (typeof globalThis.tackyReport === 'function') {
        globalThis.tackyReport(s);
    } else {
        console.log(s);
    }
});

static void
report(const char *fmt, ...)
{
    char buf[2048];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof(buf), fmt, ap);
    va_end(ap);
    tacky_report(buf);
}

/* -- Tcl -> the page ----------------------------------------------------- */

/*
 * `tacky_native_emit {json}`, the sink bin/tacky-embed.tcl installs.
 *
 * The length is in bytes of UTF-8, not characters, which is the one thing
 * about lenpipe that is easy to get wrong -- the Tcl and TypeScript readers
 * both count bytes, and a body with one non-ASCII character in it is where a
 * character count starts silently truncating.
 *
 * And the bytes are real UTF-8, not Tcl's own form of it: a string can hold a
 * lone surrogate (a page's "\ud800", which the JSON parser turns into the
 * character), and Tcl keeps it as the three bytes ED A0 80, which no UTF-8
 * decoder accepts -- the page's TextDecoder reads them as three U+FFFD, nine
 * bytes where the header said three, and the frames after it are misread for
 * good. Converted with the replace profile, the
 * surrogate is one U+FFFD on both sides of the count.
 */
static int
EmitCmd(void *clientData, Tcl_Interp *ip, int objc, Tcl_Obj *const objv[])
{
    Tcl_Size len;
    const char *json;
    char header[24];
    int headerLen;
    char *frame;
    Tcl_DString utf8;
    static Tcl_Encoding encoding = NULL;

    (void)clientData;
    if (objc != 2) {
        Tcl_WrongNumArgs(ip, 1, objv, "json");
        return TCL_ERROR;
    }
    if (encoding == NULL) {
        encoding = Tcl_GetEncoding(NULL, "utf-8");
    }
    json = Tcl_GetStringFromObj(objv[1], &len);
    Tcl_DStringInit(&utf8);
    if (encoding != NULL) {
        (void)Tcl_UtfToExternalDStringEx(NULL, encoding, json, len,
                TCL_ENCODING_PROFILE_REPLACE, &utf8, NULL);
        json = Tcl_DStringValue(&utf8);
        len = Tcl_DStringLength(&utf8);
    }
    headerLen = snprintf(header, sizeof(header), "%" TCL_SIZE_MODIFIER "d\n", len);
    frame = (char *)Tcl_Alloc((size_t)headerLen + (size_t)len + 1);
    memcpy(frame, header, (size_t)headerLen);
    memcpy(frame + headerLen, json, (size_t)len);
    frame[(size_t)headerLen + (size_t)len] = '\0';
    tacky_post(frame);
    Tcl_Free(frame);
    Tcl_DStringFree(&utf8);
    return TCL_OK;
}

/*
 * `tacky_idbfs_sync`, for the persistence loop below. Not `tacky_sync`:
 * libtacky 1.3 names its sync store's type so (xmpp/modules/sync.tcl), and
 * the embed script could not create it beside a command of that name.
 *
 * Errors are reported, not raised: a browser that will not store anything is a
 * degraded session rather than a broken one, and a `bgerror` every few seconds
 * would bury everything else.
 */
static int
SyncCmd(void *clientData, Tcl_Interp *ip, int objc, Tcl_Obj *const objv[])
{
    (void)clientData;
    (void)objv;
    if (objc != 1) {
        Tcl_WrongNumArgs(ip, 1, objv, "");
        return TCL_ERROR;
    }
    Tcl_SetObjResult(ip, Tcl_NewBooleanObj(tacky_syncfs() == 0));
    return TCL_OK;
}

/* -- the page -> Tcl ----------------------------------------------------- */

/*
 * One reassembled message, delivered as a Tcl event.
 *
 * It has to be an event rather than a call: `Tcl_DoOneEvent` in blocking mode
 * does not return until it has processed something, and the pump runs from
 * inside it. Dispatching straight from the pump would re-enter the interpreter
 * from the notifier -- and `::tacky::core::wire::dispatch` can reach `vwait`, so that is not
 * a theoretical objection.
 */
typedef struct {
    Tcl_Event header;
    char *json;    /* Tcl_Alloc'd; NULL for a stop */
    Tcl_Size len;  /* its length, so the payload is never measured by strlen */
} DispatchEvent;

/*
 * What the worker asks for when the page is going away; see tacky_take_stop.
 * One last sync after the backend is destroyed -- its stores closed and
 * checkpointed -- so a clean stop does not lose the seconds since the loop's
 * last pass.
 */
static const char STOP_SCRIPT[] =
    "catch {::tacky::backend destroy}\n"
    "catch {tacky_idbfs_sync}\n"
    "set ::forever stopped";

static int
DispatchProc(Tcl_Event *evPtr, int flags)
{
    DispatchEvent *ev = (DispatchEvent *)evPtr;
    Tcl_Obj *objv[2];

    if (!(flags & TCL_ALL_EVENTS)) {
        return 0; /* not now; Tcl will offer it again */
    }
    if (ev->json == NULL) {
        if (Tcl_Eval(interp, STOP_SCRIPT) != TCL_OK) {
            Tcl_BackgroundException(interp, TCL_ERROR);
        }
        return 1;
    }
    objv[0] = Tcl_NewStringObj("::tacky::core::wire::dispatch", -1);
    objv[1] = Tcl_NewStringObj(ev->json, ev->len);
    Tcl_IncrRefCount(objv[0]);
    Tcl_IncrRefCount(objv[1]);
    /*
     * A request that throws must not kill the worker. ::tacky::core::wire::dispatch already
     * answers a token before it can throw, so anything arriving here is either
     * a malformed frame or a genuine bug; either way it belongs in bgerror,
     * which tacky::core::wire routes to jlog, and the next frame still gets served.
     */
    if (Tcl_EvalObjv(interp, 2, objv, TCL_EVAL_GLOBAL) != TCL_OK) {
        Tcl_BackgroundException(interp, TCL_ERROR);
    }
    Tcl_DecrRefCount(objv[0]);
    Tcl_DecrRefCount(objv[1]);
    Tcl_Free(ev->json);
    return 1; /* done with it; Tcl frees the event */
}

/* `json` NULL queues the stop instead of a request. */
static void
queueDispatch(const char *json, size_t len)
{
    DispatchEvent *ev = (DispatchEvent *)Tcl_Alloc(sizeof(*ev));

    ev->header.proc = DispatchProc;
    ev->header.nextPtr = NULL;
    ev->len = (Tcl_Size)len;
    if (json == NULL) {
        ev->json = NULL;
    } else {
        ev->json = Tcl_Alloc(len + 1);
        memcpy(ev->json, json, len);
        ev->json[len] = '\0';
    }
    Tcl_QueueEvent(&ev->header, TCL_QUEUE_TAIL);
}

/*
 * The inbound frame reader.
 *
 *     <decimal-byte-length>\n<utf8-json>
 *
 * Bytes, held as bytes: the length header counts UTF-8 bytes, so a reader that
 * worked in characters would cut a multi-byte one in half. Nothing here looks
 * inside the payload, so no decoding is needed -- Tcl reads the bytes back as
 * UTF-8 when the event runs.
 */
static char *inbuf = NULL;
static size_t inlen = 0, incap = 0;
static int inbufBroken = 0;

static void
inbufAppend(const char *bytes, size_t len)
{
    if (inlen + len > incap) {
        size_t want = incap ? incap : 4096;
        while (want < inlen + len) {
            want *= 2;
        }
        inbuf = (char *)Tcl_Realloc(inbuf, want);
        incap = want;
    }
    memcpy(inbuf + inlen, bytes, len);
    inlen += len;
}

/*
 * Pull every complete frame out of the buffer.
 *
 * A bad length header is not recoverable: the stream's own framing is what has
 * been lost, so there is no later point to resynchronise at. Say so once and
 * stop reading, rather than resyncing on the next plausible-looking newline and
 * dispatching whatever that turns out to be.
 */
static void
inbufDrain(void)
{
    size_t start = 0;

    while (!inbufBroken) {
        char *nl = (char *)memchr(inbuf + start, '\n', inlen - start);
        size_t headerLen, want, bodyAt;
        char *end;

        if (nl == NULL) {
            break;
        }
        headerLen = (size_t)(nl - (inbuf + start));
        if (headerLen == 0 || headerLen > 18) {
            inbufBroken = 1;
            break;
        }
        /*
         * Digits and nothing else. `strtoul` would otherwise accept a sign and
         * leading space, and "-1\n" becomes an enormous unsigned length that
         * is never satisfied -- a reader waiting for ever on a frame that will
         * not come, which is harder to recognise than a refusal.
         */
        for (size_t i = 0; i < headerLen; i++) {
            char c = inbuf[start + i];
            if (c < '0' || c > '9') {
                inbufBroken = 1;
                break;
            }
        }
        if (inbufBroken) {
            break;
        }
        want = (size_t)strtoul(inbuf + start, &end, 10);
        if (end != nl) {
            inbufBroken = 1;
            break;
        }
        bodyAt = start + headerLen + 1;
        if (inlen - bodyAt < want) {
            break; /* the rest is still on its way */
        }
        queueDispatch(inbuf + bodyAt, want);
        start = bodyAt + want;
    }
    if (inbufBroken) {
        report("FAIL lenpipe framing lost; the worker is deaf from here");
        inlen = 0;
        return;
    }
    memmove(inbuf, inbuf + start, inlen - start);
    inlen -= start;
}

/*
 * Drain JavaScript's queue into ours. Runs on the interpreter's own stack,
 * from the notifier, between waits -- the only place it can safely run.
 */
static void
Pump(void *clientData)
{
    char *chunk;

    (void)clientData;
    while ((chunk = tacky_take_chunk()) != NULL) {
        inbufAppend(chunk, strlen(chunk));
        free(chunk);
    }
    if (inlen > 0) {
        inbufDrain();
    }
    if (tacky_take_stop()) {
        queueDispatch(NULL, 0);
    }
}

/* -- the three entry points the worker calls ----------------------------- */

/*
 * Bring the interpreter up as far as the embed script: everything except
 * the backend itself (::tacky::backend), which tacky_start creates once the
 * page has said how.
 */
EMSCRIPTEN_KEEPALIVE
int
tacky_boot(void)
{
    int receipt;

    TclEm_InstallNotifier();
    setenv("TCL_LIBRARY", "/tcl/library", 1);

    Tcl_FindExecutable("/anotherim");
    interp = Tcl_CreateInterp();
    if (interp == NULL) {
        report("FAIL no interpreter");
        return 1;
    }
    if (Tcl_Init(interp) != TCL_OK) {
        report("FAIL Tcl_Init: %s", Tcl_GetString(Tcl_GetObjResult(interp)));
        return 1;
    }
    /* Where the receipt is this host's (tacky_persist_loop below, on IDBFS:
     * tacky_host_receipt), the client's own per-batch durable stands down:
     * client.tcl reads the flag. Before Tacky starts, so no batch is ever
     * acked ahead of a sync. */
    receipt = tacky_host_receipt();
    if (Tcl_Eval(interp, receipt
            ? "lappend auto_path /tcl/tcllib /tcl/tacky /tcl/wasm\n"
              "namespace eval ::tacky {variable durable_by_host 1}"
            : "lappend auto_path /tcl/tcllib /tcl/tacky /tcl/wasm\n"
              "namespace eval ::tacky {variable durable_by_host 0}") != TCL_OK) {
        report("FAIL auto_path: %s", Tcl_GetString(Tcl_GetObjResult(interp)));
        return 1;
    }
    report("ok receipt %s", receipt ? "host" : "commit");
    for (size_t i = 0; i < sizeof EXTENSIONS / sizeof EXTENSIONS[0]; i++) {
        if (EXTENSIONS[i].init(interp) != TCL_OK) {
            report("FAIL %s: %s", EXTENSIONS[i].name,
                Tcl_GetString(Tcl_GetObjResult(interp)));
            return 1;
        }
    }
#if TACKY_BUILD_OPENPGP && TACKY_BUILD_CHATMAIL
    /*
     * Delta Chat has no binding of its own: an empty package says the build
     * carries it (libtacky's tacky/core/build.tcl), as deps.mk makes one.
     * Without it `library version` names no chatmail, and the web client
     * had no switch for it.
     */
    if (Tcl_PkgProvide(interp, "tacky::chatmail", "0.1") != TCL_OK) {
        report("FAIL tacky::chatmail: %s", Tcl_GetString(Tcl_GetObjResult(interp)));
        return 1;
    }
#endif

    /*
     * Before the embed script, which installs it as the emit sink: the sink
     * has to exist by the time `tacky_type` is created, because the constructor
     * emits for every account it already knows about.
     */
    Tcl_CreateObjCommand(interp, "tacky_native_emit", EmitCmd, NULL, NULL);
    Tcl_CreateObjCommand(interp, "tacky_idbfs_sync", SyncCmd, NULL, NULL);

    if (Tcl_EvalFile(interp, EMBED_SCRIPT) != TCL_OK) {
        report("FAIL %s: %s", EMBED_SCRIPT,
            Tcl_GetString(Tcl_GetObjResult(interp)));
        return 1;
    }
    TclEm_SetPump(Pump, NULL);
    report("ok boot %s", Tcl_GetString(Tcl_GetVar2Ex(
        interp, "tcl_patchLevel", NULL, TCL_GLOBAL_ONLY)));
    return 0;
}

/*
 * Create the backend. `args` is a Tcl list of tacky_type options, e.g.
 * `-transient 1`, which is what a browser gets until the page has chosen a
 * directory to persist into.
 *
 * Events can start arriving during this call -- the constructor emits
 * `account <Added>` for everything it finds -- so the page must be listening
 * before it asks for this.
 */
EMSCRIPTEN_KEEPALIVE
int
tacky_start(const char *args)
{
    Tcl_Obj *script;
    int code;

    if (interp == NULL) {
        report("FAIL tacky_start before tacky_boot");
        return 1;
    }
    script = Tcl_ObjPrintf("tacky_embed_init %s", args);
    Tcl_IncrRefCount(script);
    code = Tcl_EvalObjEx(interp, script, TCL_EVAL_GLOBAL);
    Tcl_DecrRefCount(script);
    if (code != TCL_OK) {
        report("FAIL tacky_embed_init: %s",
            Tcl_GetString(Tcl_GetObjResult(interp)));
        return 1;
    }
    /*
     * The persistence loop, and the durability receipt (LOCALSTORE.md §4).
     *
     * Here rather than in `bin/tacky-embed.tcl`, which this build uses
     * unchanged: writing the filesystem back to IndexedDB is a browser's
     * problem and no other host has it. On Tcl's own timer, so it runs between
     * events with nothing in flight.
     *
     * Every few seconds rather than after every write: IDBFS (the fallback
     * now; OPFS needs no copy) copies whole files, so a sync there costs the
     * size of the store and not the size of the change, and one per message
     * would be absurd. The cost of the interval is
     * that a tab closed within it loses those seconds; the alternative -- an
     * `fd_sync` that synced -- is the trap in ROBOTS.md §9, and would be one
     * IndexedDB transaction per SQLite commit.
     *
     * The receipt: the core defers the <a/> for every inbound stanza until the
     * host says what it was handed is on disk, and here "on disk" means "in
     * IndexedDB". So after a sync that *succeeded* every session
     * (tacky::xmpp::session, one per account) is told it is durable
     * (`durable_all`), which releases the acks of every account. A sync that failed releases
     * nothing -- a receipt, not a window -- and the stanzas stay unacked
     * until one succeeds, which is the honest answer when the tab may not
     * have kept them.
     *
     * A memory-only session (no IDBFS mount: a private window, node, site
     * data blocked; the worker then starts the backend with -transient 1) has
     * nothing to sync, and `tacky_idbfs_sync` answers true at once, so the acks
     * are released on the same timer. That is the desktop's rule: there,
     * "on disk" is where the commit already put it and nothing later could
     * make the store safer; here nothing could either, since a reload loses
     * everything a sync could not have saved. Withholding acks would only
     * make the server resend what the next session cannot recognise as
     * seen. The client (client.tcl, Durable) says durable after each batch
     * it handles on hosts whose commit is the durable point; here it is
     * not, so ::tacky::durable_by_host tells it to stand down and this loop
     * is the only voice -- otherwise the ack would go out before the copy.
     */
    if (Tcl_Eval(interp,
            "proc tacky_durable {} {\n"
            "    if {[catch {::tacky::xmpp::session::durable_all} err]} {\n"
            "        catch {jlog warn \"durable: $err\"}\n"
            "    }\n"
            "}\n"
            "proc tacky_persist_loop {} {\n"
            "    if {[catch {tacky_idbfs_sync} synced]} {set synced 0}\n"
            "    if {$synced} {tacky_durable}\n"
            "    after 5000 tacky_persist_loop\n"
            "}\n"
            "after 5000 tacky_persist_loop") != TCL_OK) {
        report("FAIL persistence loop: %s",
            Tcl_GetString(Tcl_GetObjResult(interp)));
        return 1;
    }
    report("ok started");
    return 0;
}

/*
 * The main loop, and the whole reason src/tclemnotify.c exists: this is
 * the daemon's `main`'s `vwait forever` in a thread that is not allowed to block.
 * Asyncify unwinds the C stack inside it, so JavaScript keeps running and the
 * call must be made with `{async: true}`.
 *
 * It returns only when something writes ::forever: the page asking to stop, or
 * a fatal error on the Tcl side.
 */
EMSCRIPTEN_KEEPALIVE
int
tacky_run(void)
{
    if (interp == NULL) {
        report("FAIL tacky_run before tacky_boot");
        return 1;
    }
    report("ok running");
    if (Tcl_Eval(interp, "vwait ::forever") != TCL_OK) {
        report("FAIL vwait: %s", Tcl_GetString(Tcl_GetObjResult(interp)));
        return 1;
    }
    report("ok stopped");
    return 0;
}

int
main(void)
{
    return 0;
}
