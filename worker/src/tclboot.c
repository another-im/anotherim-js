/*
 * tclboot.c - a Tcl that can `package require`, for the suites to poke at.
 *
 * It does nothing clever with the event loop and everything with the
 * filesystem, because the next thing Tacky needs from a browser is the ability
 * to load its own ~39,000 lines of Tcl and tcllib's snit, json, base64 and
 * sha1 underneath them.
 *
 * Everything is in Emscripten's MEMFS, preloaded at build time (see the
 * Makefile's `--preload-file`): Tcl's library at /tcl/library, the tcllib
 * subset at /tcl/tcllib, Tacky's own scripts at /tcl/tacky.
 */

#include <emscripten.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <tcl.h>

#include "tclemnotify.h"

/*
 * The extensions this build has, linked in rather than loaded.
 *
 * There is no `load` here and there never will be: the Makefile configures Tcl
 * with --disable-load, and a wasm binary is one module. So rather than
 * registering a static package and reaching it through `load {} Sqlite3`, the
 * init function is simply called -- it ends in `Tcl_PkgProvide`, which is all
 * `package require sqlite3` needs to be satisfied. One fewer moving part, and
 * the failure mode is a link error instead of a runtime one. (The zipfs-only
 * `load {} Sqlite3` in libtacky's tacky/ indexes is for the desktop's
 * bundled image and never fires here: the staged tree is MEMFS, not
 * //zipfs:.) The list is libtacky's embed/extensions.h less Tackymedia: the
 * browser's calls are the page's.
 */
extern int Sqlite3_Init(Tcl_Interp *);
extern int Tackycore_Init(Tcl_Interp *);
extern int Tackyomemo_Init(Tcl_Interp *);
extern int Tackycrypto_Init(Tcl_Interp *);

/* Olm where the backend's build carries it (tacky_build.h, as src/tacky.c). */
#if defined(__has_include)
#if __has_include("tacky_build.h")
#include "tacky_build.h"
#endif
#endif
#ifndef TACKY_BUILD_OLM
#define TACKY_BUILD_OLM 0
#endif
#if TACKY_BUILD_OLM
extern int Tackyolm_Init(Tcl_Interp *);
#endif

static const struct {
    const char *name;
    int (*init)(Tcl_Interp *);
} EXTENSIONS[] = {
    /*
     * The store: the sqlite3 Tcl package from SQLCipher's amalgamation
     * without the codec (the Makefile, "The sqlite3 Tcl package").
     */
    { "sqlite3", Sqlite3_Init },
    /*
     * The core, the package tacky::core: the stream core over the page's
     * WebSocket (tacky::core::stream, what tacky::xmpp::session runs on),
     * the XML boundary (tacky::core::xml), JSON and the keyring's commands
     * (tacky::core::keyring::native, under `package require
     * tacky::core::keyring`). No net or TLS here: the page has no sockets.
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
    /* Olm and Megolm (tacky::olm over vodozemac), what test/olm.mjs runs. */
    { "tacky::olm", Tackyolm_Init },
#endif
};

static Tcl_Interp *interp = NULL;

EM_JS(void, boot_report, (const char *text), {
    const s = UTF8ToString(text);
    if (typeof globalThis.bootReport === 'function') {
        globalThis.bootReport(s);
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
    boot_report(buf);
}

/*
 * Bring up an interpreter that can find its own library.
 *
 * `TCL_LIBRARY` is set before `Tcl_Init`, which is the whole trick: without it
 * Tcl hunts relative to the executable's path, and in wasm there is no
 * meaningful executable path to hunt from. With it, `Tcl_Init` sources
 * /tcl/library/init.tcl and everything else follows.
 */
EMSCRIPTEN_KEEPALIVE
int
boot_init(void)
{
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
    report("ok Tcl_Init, %s", Tcl_GetString(Tcl_GetVar2Ex(
        interp, "tcl_patchLevel", NULL, TCL_GLOBAL_ONLY)));

    /*
     * Tcl scans one level of subdirectories of every auto_path entry, so a
     * directory of module directories is all a package index needs. That is
     * the same rule that makes libtacky's ext-tcl9/ layout work, and the
     * same one that once broke a build by picking up a stray rtc.so in lib/.
     */
    if (Tcl_Eval(interp,
            "lappend auto_path /tcl/tcllib /tcl/tacky /tcl/wasm\n"
            "set auto_path") != TCL_OK) {
        report("FAIL auto_path: %s", Tcl_GetString(Tcl_GetObjResult(interp)));
        return 1;
    }
    report("ok auto_path %s", Tcl_GetString(Tcl_GetObjResult(interp)));

    for (size_t i = 0; i < sizeof EXTENSIONS / sizeof EXTENSIONS[0]; i++) {
        if (EXTENSIONS[i].init(interp) != TCL_OK) {
            report("FAIL %s: %s", EXTENSIONS[i].name,
                Tcl_GetString(Tcl_GetObjResult(interp)));
            return 1;
        }
    }
    report("ok extensions %zu", sizeof EXTENSIONS / sizeof EXTENSIONS[0]);
    return 0;
}

EMSCRIPTEN_KEEPALIVE
int
boot_eval(const char *script)
{
    if (interp == NULL) {
        report("FAIL boot_eval before boot_init");
        return 1;
    }
    if (Tcl_Eval(interp, script) != TCL_OK) {
        report("FAIL %s", Tcl_GetString(Tcl_GetObjResult(interp)));
        return 1;
    }
    report("ok %s", Tcl_GetString(Tcl_GetObjResult(interp)));
    return 0;
}

int
main(void)
{
    return 0;
}
