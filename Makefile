# anotherim-js — the web client and the Tauri desktop shell.
#
# npm is not on PATH on every machine that has node (Debian ships npm's sources
# under /usr/share/nodejs without the wrapper), so it is addressed through node
# there, and is plain npm where that tree is absent (a Mac, Homebrew's node).
NPM    ?= $(if $(wildcard /usr/share/nodejs/npm/bin/npm-cli.js),node /usr/share/nodejs/npm/bin/npm-cli.js,npm)
CARGO  ?= cargo
PYTHON ?= python3
NODE   ?= node
# The tools that open a WebSocket (web-smoke, bench-store, scale-smoke, reopen-bench, webapp-viewport-smoke) need
# node's global one: built in from 22, behind --experimental-websocket on 20
# (Debian trixie's, the container's). Added only when node lacks it.
NODE_WS = $(NODE)$(if $(shell $(NODE) -e 'process.exit(typeof WebSocket === "function" ? 0 : 1)' 2>/dev/null && echo y),, --experimental-websocket)

# ---------------------------------------------------------------------------
# Where make runs. Every target runs in this clone's build image, through
# docker/run.sh: `make <goals>` on the host starts the container and runs the
# same goals with the same command-line variables there, in the image they
# need -- android for the apk's, windows for the installer's, web for the
# rest. docker/run.sh sets ANOTHERIM_IN_CONTAINER, so the make in there runs
# the recipes themselves.
#
# Not wrapped a second time: the targets whose recipe already is a container
# launch -- docker-*, bundle-* and web-image/up/down, each one docker/run.sh
# (or the engine) line, all their work in the image; inside the build image
# there is no engine to run it. Really on the host: help, and on macOS
# everything (below). HOST=1 runs everything here on any machine, for one set
# up to build without containers.
#
# The submodules are fetched in the image too, over the forge's and
# GitHub's public https, by the targets that need them (tacky-checkout)
# and only when one is missing.
HOST_GOALS    := help docker-build docker-shell docker-image \
                 bundle-appimage bundle-flatpak flatpak-repo flatpak-repo-files flatpak-publish docker-android bundle-android bundle-android-gms \
                 test-android-device \
                 docker-windows bundle-windows bundle-macos icon-macos \
                 web-image web-up web-down test-web-redirects test-secret-service
ANDROID_GOALS := libtacky-android webrtc-android apk apk-gms coverage-android
WINDOWS_GOALS := libtacky-win webrtc-win windows-setup windows-smoke
GOALS         := $(or $(MAKECMDGOALS),all)
# macOS has no build image (a container engine there runs Linux), so a Mac
# builds everything here, as HOST=1 says, and starts no container unless a
# target's own recipe is one (docker-*, bundle-appimage, ...).
UNAME_S       := $(shell uname -s)
ifeq ($(UNAME_S),Darwin)
HOST          ?= 1
endif
DELEGATE      := $(if $(ANOTHERIM_IN_CONTAINER)$(HOST),,$(filter-out $(HOST_GOALS),$(GOALS)))

# The android image with the release keystore, when one is named, mounted
# read-only at /keystore, as the workspace's docker/android.sh mounts it for
# the Qt apk; the variable is renamed to it. The Firebase client
# file (ANOTHER_IM_GOOGLE_SERVICES) the same way, at /google-services.json.
ANDROID_RUN = if [ -n "$$ANOTHER_QT_ANDROID_KEYSTORE" ]; then \
	    ks=$$(cd "$$(dirname "$$ANOTHER_QT_ANDROID_KEYSTORE")" && pwd)/$$(basename "$$ANOTHER_QT_ANDROID_KEYSTORE"); \
	    export ANOTHER_IM_RUN_MOUNTS="$${ANOTHER_IM_RUN_MOUNTS-} $$ks:/keystore:ro" ANOTHER_QT_ANDROID_KEYSTORE=/keystore; \
	fi; \
	if [ -n "$$ANOTHER_IM_GOOGLE_SERVICES" ]; then \
	    gs=$$(cd "$$(dirname "$$ANOTHER_IM_GOOGLE_SERVICES")" && pwd)/$$(basename "$$ANOTHER_IM_GOOGLE_SERVICES"); \
	    export ANOTHER_IM_RUN_MOUNTS="$${ANOTHER_IM_RUN_MOUNTS-} $$gs:/google-services.json:ro" ANOTHER_IM_GOOGLE_SERVICES=/google-services.json; \
	fi; docker/run.sh android

ifneq ($(DELEGATE),)
ifneq ($(filter $(HOST_GOALS),$(GOALS)),)
$(error $(filter $(HOST_GOALS),$(GOALS)) run on the host and $(DELEGATE) in the container: ask for them in two makes)
endif
ifneq ($(and $(filter $(ANDROID_GOALS),$(GOALS)),$(filter-out $(ANDROID_GOALS),$(GOALS))),)
$(error the android goals ($(ANDROID_GOALS)) run in their own image: ask for them alone)
endif
ifneq ($(and $(filter $(WINDOWS_GOALS),$(GOALS)),$(filter-out $(WINDOWS_GOALS),$(GOALS))),)
$(error the windows goals ($(WINDOWS_GOALS)) run in their own image: ask for them alone)
endif
# A prebuilt libtacky outside this checkout (LIBTACKY_PREBUILT, below) is
# mounted read-only at its own path, so the links the container makes to it
# hold on the host too; named absolute for the make in there.
PREBUILT_HOST := $(if $(filter-out pkg-config,$(LIBTACKY_PREBUILT)),$(abspath $(LIBTACKY_PREBUILT)))
ifneq ($(PREBUILT_HOST),)
export ANOTHER_IM_RUN_MOUNTS := $(ANOTHER_IM_RUN_MOUNTS) $(PREBUILT_HOST):$(PREBUILT_HOST):ro
endif
# The command line's variables, each as one quoted word.
DELEGATE_VARS := $(strip $(foreach v,$(.VARIABLES),$(if $(filter command line,$(origin $v)),'$v=$(subst ','\'',$(value $v))')))
ifneq ($(PREBUILT_HOST),)
DELEGATE_VARS := $(filter-out 'LIBTACKY_PREBUILT=%,$(DELEGATE_VARS)) 'LIBTACKY_PREBUILT=$(PREBUILT_HOST)'
endif
DELEGATE_RUN  := $(if $(filter $(ANDROID_GOALS),$(GOALS)),$(ANDROID_RUN),$(if $(filter $(WINDOWS_GOALS),$(GOALS)),docker/run.sh windows,docker/run.sh))

.PHONY: $(GOALS) in-container
$(GOALS): in-container ; @:
in-container:
	@$(DELEGATE_RUN) make $(GOALS) $(DELEGATE_VARS)

else
CHROME ?= chromium

# Everything builds from this clone in its own images (docker/run.sh here:
# `make docker-build` for the backend, dist/web and the AppImage, `make
# bundle-appimage` for the AppImage alone, `make docker-android` for the
# apk, `make docker-windows` for the Windows installer, `make bundle-flatpak`
# for the Flatpak; README.md, "Building from a clean clone").
UI     := ui
TAURI  := src-tauri
WORKER := worker

# What a static server needs. The backend is copied in *after* vite has run,
# not staged under `ui/public` where vite would find it: `public/` is copied
# verbatim into every build, so the desktop bundle would carry a 15MB wasm
# backend it never loads.
WEBDIST  := dist/web
SERVE_PORT  ?= 8000
SERVE_HOST  ?=

# Build knobs (ui/src/build-config.ts): SSO_BROKER_URL, SSO_CLIENT_ID and
# SSO_WEBSOCKET_URL reach vite as VITE_SSO_*; AUTH_SOURCES and MODULES below.
UIENV :=
ifneq ($(SSO_BROKER_URL),)
UIENV += VITE_SSO_BROKER_URL=$(SSO_BROKER_URL)
endif
ifneq ($(SSO_CLIENT_ID),)
UIENV += VITE_SSO_CLIENT_ID=$(SSO_CLIENT_ID)
endif
ifneq ($(SSO_WEBSOCKET_URL),)
UIENV += VITE_SSO_WEBSOCKET_URL=$(SSO_WEBSOCKET_URL)
endif
# GUEST_SERVER: the XMPP server the web app's guest page signs guests in on
# (ui/src/state/guest-link.ts guestServer), for a deployment of its own;
# unset, web.another.im's is another.im and any other page's another.im.
ifneq ($(GUEST_SERVER),)
UIENV += VITE_GUEST_SERVER=$(GUEST_SERVER)
endif
# AUTH_SOURCES: the welcome screen's ways in, a comma list of `xmpp` and
# `sso`; both when unset. MODULES: the optional feature areas, a comma list
# out of calls, transports, threads, backup; unset or `all` is every module,
# and one that is off is not in the bundle. Both reach vite as VITE_*:
#     make build AUTH_SOURCES=xmpp,sso MODULES=calls,backup
ifneq ($(AUTH_SOURCES),)
UIENV += VITE_AUTH_SOURCES=$(AUTH_SOURCES)
endif
ifneq ($(MODULES),)
UIENV += VITE_MODULES=$(MODULES)
endif
TAURI_FEATURES := desktop
# XML_LOG=1: a test build whose desktop shell has the XML log, every
# account's XML console written to the file ANOTHERIM_XML_LOG names (the
# cargo feature xml-log, src-tauri/src/xml_log.rs, docs/building.md). The
# packaging goals hand TAURI_FEATURES to their scripts and the bundle-* ones
# XML_LOG to the make in the image; a release is built without it.
XML_LOG ?=
ifeq ($(XML_LOG),1)
TAURI_FEATURES := desktop,xml-log
endif
# For the bundle-* goals' make in an image.
XML_LOG_VAR := $(if $(XML_LOG),XML_LOG=$(XML_LOG))
# Where the UI lands, relative to ui/ (vite's --outDir) and to here.
UIDIST_NAME := dist
UIDIST := $(UI)/$(UIDIST_NAME)
# The backend: its script tree and crates are what the worker compiles to
# wasm, and its libtacky.a is what the Tauri shell links. Three places, the
# first that fits wins:
#
#   TACKY_ROOT=<dir>   a checkout anywhere: the Flatpak manifest's /app/lib/tacky
#                      (src-tauri/build.rs reads the same name); TACKY= on the
#                      command line says the same thing
#   ../libtacky        beside this checkout -- libtacky and this repository
#                      cloned side by side
#   ../another-tacky   the same under the old name -- the superproject's
#                      layout, whose build.mk builds that checkout and drives
#                      this Makefile from its root (README.md, "From the
#                      superproject")
#   libtacky           the nested submodule (.gitmodules): the backend pinned
#                      by this repository, and what a clone of it alone builds
#                      (README.md, "Building from a clone")
#
# The worker's Makefile resolves the same four from its own directory, and is
# told this one's answer besides (WORKER_MAKE), so the two never disagree.
ifneq ($(TACKY_ROOT),)
TACKY ?= $(TACKY_ROOT)
else ifneq ($(wildcard ../libtacky/Makefile),)
TACKY ?= ../libtacky
else ifneq ($(wildcard ../another-tacky/Makefile),)
TACKY ?= ../another-tacky
else
TACKY ?= libtacky
endif

# What the About page says the build is (ui/vite.config.ts, buildInfo): the
# commit, and the libtacky of the TACKY above, the tree that is built. Inside
# the container docker/run.sh has set both from the host, where git can see
# a worktree's or a submodule's git directory. A make on the host that hands
# its goals to a container leaves them to docker/run.sh, since its TACKY can
# resolve to another tree than the container's (../libtacky beside the clone
# is not mounted there); only a build on the host itself (HOST=1) works
# them out here.
ifneq ($(ANOTHERIM_IN_CONTAINER)$(HOST),)
ANOTHER_IM_COMMIT ?= $(shell git describe --long --always --dirty 2>/dev/null || echo unknown)
# libtacky's own LibraryVersion and the commit, "1.2.14 (5b201e0b)".
ANOTHER_IM_TACKY_VERSION ?= $(shell tools/tacky-version.sh $(TACKY))
export ANOTHER_IM_COMMIT ANOTHER_IM_TACKY_VERSION
endif

# Where this clone builds the backend (`make backend`): every build tree of
# the backend's own make moved under build/backend -- tcl.mk's
# BUILDDIR and DEPSDIR, deps.mk's LibreSSL, SQLCipher and cargo trees -- so
# the nested checkout is only read, and a root the shell links,
# build/backend/root: embed/ (a link to the checkout's) and dist/, which holds
# libtacky.a and the libwebrtc media backend beside it (webrtc.mk). The wasm
# half is the backend's platforms/wasm.mk, which the worker runs into
# worker/build/backend, from the source tarballs the native half fetched
# (DEPS, LIBRESSL_DIR below) and with a cargo tree of its own.
BACKEND   ?= build/backend
BACKEND_ABS := $(abspath $(BACKEND))
TACKY_ABS   := $(abspath $(TACKY))
# What `make libtacky` and `make webrtc` write, whichever TACKY resolved: the
# backend checkout is only read.
BACKEND_ROOT := $(BACKEND_ABS)/root
ROOT_LIBTACKY := $(BACKEND_ROOT)/dist/libtacky.a
WEBRTC_SO     := $(BACKEND_ROOT)/dist/libtackymedia_webrtc.so
# The root build.rs links (TACKY_ROOT for cargo: make app, test-embed,
# bundle): this clone's own for the nested backend, the checkout itself for
# one beside or named, whose own make left a dist/ (build.mk's libtacky).
LINK_ROOT ?= $(if $(filter libtacky,$(TACKY)),$(BACKEND_ROOT),$(TACKY_ABS))

# The libtacky this tree is written against, by version (LIBTACKY_VERSION:
# the release, its C ABI and its wire API; check-pins holds the submodule to
# it). LIBTACKY_PREBUILT=<dir> builds against a libtacky built apart -- an
# unpacked release package (libtacky's `make release`:
# libtacky-<version>-<platform>/) or an installed prefix (its `make install`,
# /usr) -- and LIBTACKY_PREBUILT=pkg-config against the one pkg-config
# finds (libtacky.pc). Then nothing of libtacky is fetched or built here:
# no submodule, no `make libtacky`, `make webrtc` or wasm backend; the
# shell links the package's archive and ships its media library, the
# worker links its share/libtacky/wasm, and the About page names the
# package's version and commit. One whose version, abi or wire is not
# LIBTACKY_VERSION's is refused (tools/libtacky-prebuilt.sh, which lays out
# PREBUILT_DIR/root for build.rs). docs/packaging.md, "Building against a prebuilt
# libtacky".
include LIBTACKY_VERSION
LIBTACKY_PREBUILT ?=
PREBUILT_DIR := $(abspath build/prebuilt)
ifneq ($(LIBTACKY_PREBUILT),)
ifneq ($(shell tools/libtacky-prebuilt.sh '$(LIBTACKY_PREBUILT)' $(PREBUILT_DIR)),)
$(error LIBTACKY_PREBUILT=$(LIBTACKY_PREBUILT) refused (above))
endif
include $(PREBUILT_DIR)/libtacky.mk
override LINK_ROOT := $(PREBUILT_ROOT)
WEBRTC_SO := $(PREBUILT_ROOT)/dist/libtackymedia_webrtc.so
# The About page's libtacky line is the package's, whatever docker/run.sh
# worked out from the submodule.
override ANOTHER_IM_TACKY_VERSION := $(PREBUILT_STAMP)
export ANOTHER_IM_TACKY_VERSION
endif
LIBTACKY  := $(LINK_ROOT)/dist/libtacky.a

# The Rust profile of the backend's own crate (tacky-core: the stream, the
# XML and JSON, the keyring). libtacky's deps.mk defaults it to debug, for
# iterating on libtacky itself; an app links the release one, as the Android,
# Windows, iOS and wasm lanes already do through their own makefiles; a
# debug tacky-core's XML parse is about six times slower, and a day's
# archive catch-up takes twice as long. BACKEND_PROFILE=debug asks for it.
BACKEND_PROFILE ?= release

# The end-to-end encryption protocols the app's backend carries, on every
# lane (native, Android, Windows, the browser's): libtacky's protocols.mk
# knobs, on the command line of each backend make. All of them, by name:
# libtacky's own default is OMEMO alone. MatrixRTC follows Olm and LiveKit,
# Delta Chat follows OpenPGP.
BACKEND_PROTOCOLS ?= WITH_OLM=1 WITH_OTR=1 WITH_MTPROTO=1 WITH_LIVEKIT=1 WITH_OPENPGP=1

# What the backend's make is told. On the command line, because tcl.mk
# assigns BUILDDIR with := and a command-line value is the one it cannot undo.
BACKEND_VARS = BUILDDIR=$(BACKEND_ABS)/tacky DEPSDIR=$(BACKEND_ABS)/deps \
    LIBRESSL_BUILD=$(BACKEND_ABS)/libressl SQLCIPHER_BUILD=$(BACKEND_ABS)/sqlcipher \
    TACKY_MEDIA_BUILD=$(BACKEND_ABS)/media TACKY_MEDIA_DL=$(BACKEND_ABS)/dl \
    CARGO_TARGET_DIR=$(BACKEND_ABS)/target CARGO_PROFILE=$(BACKEND_PROFILE) \
    LIBOUT=$(ROOT_LIBTACKY) $(BACKEND_PROTOCOLS) \
    $(if $(JOBS),JOBS=$(JOBS))

# The worker's tarballs and wasm cargo tree follow the nested backend's
# build trees; under the superproject build.mk names all three on the command
# line (JS_MAKE_VARS), which wins over these.
ifeq ($(TACKY),libtacky)
DEPS            ?= $(BACKEND_ABS)/deps
LIBRESSL_DIR    ?= $(BACKEND_ABS)/libressl
SQLCIPHER_DIR   ?= $(BACKEND_ABS)/sqlcipher
WASM_TARGET_DIR ?= $(BACKEND_ABS)/target-wasm
endif
PREBUILT_NO_WASM = the prebuilt libtacky at $(PREBUILT_PREFIX) has no browser backend, share/libtacky/wasm (libtacky's make release builds it where emcc is, WASM=1)
WORKER_MAKE = $(MAKE) -C $(WORKER) TACKY=$(TACKY_ABS) $(BACKEND_PROTOCOLS) \
    $(if $(LIBTACKY_PREBUILT),PREBUILT_WASM=$(or $(PREBUILT_WASM),$(error $(PREBUILT_NO_WASM)))) \
    $(if $(DEPS),DEPS=$(abspath $(DEPS))) \
    $(if $(LIBRESSL_DIR),LIBRESSL_DIR=$(abspath $(LIBRESSL_DIR))) \
    $(if $(SQLCIPHER_DIR),SQLCIPHER_DIR=$(abspath $(SQLCIPHER_DIR))) \
    $(if $(WASM_TARGET_DIR),WASM_TARGET_DIR=$(abspath $(WASM_TARGET_DIR)))

# The UI's node modules, as a file the targets that need them can depend on,
# so `make` from a fresh clone installs them once and a later `make` does not
# run npm at all. `ui-install` is the same thing by name.
UI_MODULES := $(UI)/node_modules/.installed

.PHONY: help all deps tacky-checkout check-pins backend libtacky webrtc backend-wasm apphost-seal test-bus-restart \
        appimage docker-build docker-shell docker-image docker-android \
        libtacky-android webrtc-android apk apk-gms ui-install dev build build-mock check check-names check-version-code check-macos audit release-check i18n-extract i18n-check log-words log-words-check licenses css-vars \
        test test-ui test-shell test-embed test-embed-if-built test-worker coverage-worker \
        worker-host web web-serve serve web-image web-up web-down test-web-redirects systemd-unit web-smoke bench-store bench-catchup bench-lists bench-typing reopen-bench perf-lists-profile webkit-smoke screenshots media-smoke scale-smoke webapp-viewport-smoke xdc-seal web-clean web-tar \
        app app-release bundle bundle-appimage bundle-flatpak flatpak-repo flatpak-repo-files flatpak-publish bundle-android bundle-android-gms bundle-windows bundle-macos icon-macos clean distclean \
        libtacky-win webrtc-win windows-setup windows-smoke docker-windows \
        coverage coverage-ui coverage-shell coverage-shell-all coverage-android


# `make` alone is the browser client (docs/building.md, "In containers"); `make
# help` lists the rest.
.DEFAULT_GOAL := all

help:
	@grep -hE '^## ' $(MAKEFILE_LIST) | sed 's/^## //'

## all: the browser client, dist/web (the default)
all: web

## deps: what a build needs and the clone did not bring -- the nested backend
##   and its a/v stack when a clone was not recursive, the Tcl, tcllib and
##   LibreSSL source tarballs (fetched through the backend's own make, so the
##   pins are its), and the UI's node modules. The one target that touches
##   the network; it checks the toolchain first (emcc, node, a Rust with the
##   wasm target).
deps: tacky-checkout $(UI_MODULES)
	$(WORKER_MAKE) deps

# The nested backend, fetched when a clone was not recursive. None of its own
# submodules: OMEMO is the Rust tacky-omemo since libtacky v1.0.0-alpha7 (no
# libomemo-c), and its one other submodule, tacky-media's libdatachannel, is
# for builds that ask MEDIA_BACKEND=datachannel, while this client's media is
# the webrtc backend. Only for the nested checkout: one beside this
# repository or named by TACKY_ROOT/TACKY is the caller's.
tacky-checkout:
	@if [ -n "$(LIBTACKY_PREBUILT)" ]; then exit 0; fi; \
	if [ ! -f $(TACKY)/Makefile ]; then \
	    if [ "$(TACKY)" = libtacky ]; then \
	        echo "==> fetching the nested backend (libtacky)"; \
	        git submodule update --init libtacky; \
	    else \
	        echo "$(TACKY) is not a backend checkout (no Makefile there)."; exit 1; \
	    fi; \
	fi

# Every release target first checks that the nested backend is the one this
# tree pins: tools/check-pins.sh fails, naming
# both commits, when libtacky/ is at another commit than the gitlink
# (`git rev-parse HEAD:libtacky`) or a tracked file of it changed -- a
# release built so ships another backend than its notes and its About page
# say. In the container docker/run.sh hands in what git
# says on the host (ANOTHER_IM_TACKY_HEAD/_PIN/_DIRTY).
#
# Skipped for a backend from outside this checkout, the caller's to pin:
# where make builds itself (the container, HOST=1) a TACKY that resolved to
# another tree (TACKY_ROOT, TACKY, a sibling ../libtacky); on the host, which
# hands the build to an image that sees this checkout alone, TACKY_ROOT, and
# for the Windows targets the sibling they mount (WIN_TACKY_HOST). And for
# TACKY_UNPINNED=1, a build that is no release; the override reaches the
# makes the bundle-* targets start in an image as ANOTHER_IM_TACKY_UNPINNED.
ifeq ($(TACKY_UNPINNED),1)
export ANOTHER_IM_TACKY_UNPINNED := 1
endif
PIN_OUTSIDE = $(if $(ANOTHERIM_IN_CONTAINER)$(HOST),$(filter-out libtacky,$(TACKY)),$(TACKY_ROOT))
PIN_SKIP = $(if $(filter 1,$(TACKY_UNPINNED) $(ANOTHER_IM_TACKY_UNPINNED)),TACKY_UNPINNED=1,$(if $(LIBTACKY_PREBUILT),the prebuilt libtacky $(PREBUILT_VERSION) at $(PREBUILT_PREFIX) is LIBTACKY_VERSION's,$(if $(PIN_OUTSIDE),the backend is $(PIN_OUTSIDE))))

## check-pins: fail unless libtacky/ is the commit this tree pins, unchanged
##   (every release target runs it; TACKY_UNPINNED=1 skips it)
check-pins:
	@if [ -n "$(PIN_SKIP)" ]; then echo "check-pins: skipped, $(PIN_SKIP)"; exit 0; fi; \
	if [ ! -f libtacky/Makefile ]; then \
	    echo "==> fetching the nested backend (libtacky)"; git submodule update --init libtacky || exit 1; \
	fi; \
	tools/check-pins.sh

# ---------------------------------------------------------------------------
# The backend, from the nested checkout (or whichever TACKY resolved).

## backend: libtacky.a and the libwebrtc media backend (what the Tauri shell
##   links and ships), and the wasm backend the browser runs
backend: libtacky webrtc backend-wasm

## libtacky: build/backend/root/dist/libtacky.a, through the backend's own make
##   (its `lib`: LibreSSL, SQLCipher, the Rust crates tacky-core, tacky-crypto
##   and tacky-omemo, the Tcl extensions, tcl.mk's static Tcl), every build
##   tree under build/backend
# MAKEOVERRIDES emptied, so this Makefile's command-line variables stay here:
# a caller's DEPS=<dir> (build.mk's, the worker's tarball directory) would
# reach the backend's make, where the name means nothing of the kind.
# The backend's embed/ beside the tree under build/backend, as a relative
# link, for libtacky, libtacky-android and libtacky-win alike.
EMBED_LINK = ln -sfn $$(python3 -c 'import os,sys; print(os.path.relpath(sys.argv[1], sys.argv[2]))' $(TACKY_ABS)/embed $(BACKEND_ROOT)) $(BACKEND_ROOT)/embed
libtacky webrtc: MAKEOVERRIDES :=
ifneq ($(LIBTACKY_PREBUILT),)
libtacky webrtc:
	@echo "$@: the prebuilt libtacky $(PREBUILT_STAMP), $(PREBUILT_PREFIX) (LIBTACKY_PREBUILT)"
	@test -f $(LINK_ROOT)/dist/libtacky.a
	@$(if $(filter webrtc,$@),test -f $(WEBRTC_SO) || { echo "webrtc: the prebuilt has no media library (a MEDIA_BACKEND=webrtc package has lib/libtacky/libtackymedia_webrtc.so)" >&2; exit 1; })
else
libtacky: tacky-checkout
	mkdir -p $(BACKEND_ROOT)/dist
	$(EMBED_LINK)
	$(MAKE) -C $(TACKY) $(BACKEND_VARS) lib

## webrtc: build/backend/root/dist/libtackymedia_webrtc.so (webrtc.mk: the
##   prebuilt libwebrtc, Chromium's clang and libc++, the backend's
##   tacky-media/webrtc), a C library with no Tcl in it since libtacky
##   v1.0.0-alpha7 (the binding is libtacky.a's), so it needs no libtacky first
webrtc: tacky-checkout
	$(MAKE) -f webrtc.mk linux-so TACKY=$(TACKY_ABS) BACKEND=$(BACKEND_ABS) \
	    LINUX_SO=$(WEBRTC_SO) \
	    $(if $(JOBS),JOBS=$(JOBS)) $(if $(WEBRTC_LIBCXX_SEED),WEBRTC_LIBCXX_SEED=$(WEBRTC_LIBCXX_SEED))
endif

## backend-wasm: the browser backend, worker/build/tacky.{mjs,wasm,data}
backend-wasm: worker-host

## ui-install: install the UI's dependencies (once; `make` does it too)
ui-install: $(UI_MODULES)

# `npm ci`, not `npm install`: the lockfile is what is installed, exactly,
# and a package.json it no longer matches is an error rather than a lockfile
# rewritten in the middle of a build.
$(UI_MODULES): $(UI)/package.json $(UI)/package-lock.json
	cd $(UI) && $(NPM) ci --no-audit --no-fund
	touch $@

## dev: local web development on http://localhost:$(DEVPORT) (5173; docker/run.sh
##   publishes it on the host's loopback): vite with the wasm backend, both
##   watched -- the UI hot-reloads, a backend change rebuilds the worker and
##   reloads the page (DEV_BACKEND=mock: the in-page mock, nothing built)
#   The real backend by default: the wasm worker built first, served beside
#   the page from where it is built, and rebuilt (`make worker-host`,
#   incremental) and the page reloaded whenever its sources change -- the
#   watch and the reload are vite's own (ui/vite.config.ts, devBackend), so
#   nothing else is needed. DEV_BACKEND=mock is the in-page mock instead, no
#   backend built; DEV_POLL=1 polls for changes where a bind mount drops
#   inotify events (an engine in a VM). The UI itself is hot-reloaded either way.
DEVPORT     ?= 5173
DEV_BACKEND ?= worker
DEV_WATCH    = $(TACKY_ABS)/tacky $(TACKY_ABS)/ext $(TACKY_ABS)/tacky-core/src \
               $(TACKY_ABS)/tacky-omemo/src $(abspath $(WORKER))/src $(abspath $(WORKER))/tcl
dev: $(UI_MODULES) $(if $(filter worker,$(DEV_BACKEND)),worker-host)
	cd $(UI) && $(UIENV) VITE_BACKEND=$(DEV_BACKEND) $(if $(DEV_POLL),DEV_POLL=1) \
	    $(if $(filter worker,$(DEV_BACKEND)),DEV_WORKER_DIRS='$(abspath $(WORKER))/web $(abspath $(WORKER))/build' \
	    DEV_WATCH='$(DEV_WATCH)' DEV_REBUILD='$(MAKE) --no-print-directory -C $(CURDIR) worker-host') \
	    $(NPM) run dev -- --port $(DEVPORT) --strictPort $(if $(ANOTHERIM_IN_CONTAINER),--host 0.0.0.0)

## build: type-check and build the UI into ui/dist
build: $(UI_MODULES)
	cd $(UI) && $(UIENV) $(NPM) run build -- --outDir $(UIDIST_NAME)

# The same UI with the in-page mock backend in it (VITE_MOCK=1, ui/src/boot.ts),
# for the smoke checks that drive screens with no backend behind them. Never
# ui/dist: that is what the shells bundle, and a release carries no mock.
MOCKDIST := build/ui-mock

## build-mock: the UI with the mock backend in it, into build/ui-mock (what the smokes load)
build-mock: $(UI_MODULES)
	cd $(UI) && $(UIENV) VITE_MOCK=1 $(NPM) run build -- --outDir $(abspath $(MOCKDIST)) --emptyOutDir

## check: tsc --noEmit over the UI, then the language catalogues (i18n-check),
##   the anonymous report's word list (log-words-check), the names (check-names)
##   and the apk's version code (check-version-code),
##   then the shell's macOS code type-checked (check-macos).
##   No audit: a new advisory blocks a release (release-check),
##   not everyday coding (the user, 2026-10-27)
check: i18n-check log-words-check check-names check-version-code $(UI_MODULES) check-macos
	cd $(UI) && $(NPM) run check

## check-names: fails where the sources, tests or docs name our own Telegram
##   gateway or its host (tools/check-names.sh)
check-names:
	tools/check-names.sh

## check-version-code: fails unless src-tauri/tauri.conf.json names the Android
##   version code of its version (tools/android-version-code.mjs, docs/building.md)
check-version-code:
	$(NODE) tools/android-version-code.mjs --check

## check-macos: `cargo check --target aarch64-apple-darwin --features desktop`
##   over the shell, nothing linked and no SDK (tools/check-macos.sh says how);
##   the first run fetches the image's Rust's rust-std for the target, checked
##   against a pinned checksum, into build/rust-std-darwin. On a Mac the real
##   build compiles that code, so there it is skipped
check-macos:
ifeq ($(UNAME_S),Darwin)
	@echo "check-macos: skipped on a Mac, where make app builds the same code"
else
	tools/check-macos.sh
endif

## release-check: what a release needs beyond check: the nested libtacky is the
##   pinned commit (check-pins) and the RustSec audit passes (audit, online)
release-check: check-pins audit
	@echo "release-check: pins and audit passed"

## audit: src-tauri/Cargo.lock against the RustSec advisory database, fetched
##   afresh into build/advisory-db (tools/cargo-audit.sh; cargo-audit pinned in
##   the web image). A vulnerability fails, unmaintained, unsound and yanked
##   warn; audit.toml is the allow-list, each entry with a reason and a date. A
##   database that cannot be fetched fails; AUDIT_OFFLINE=1 uses the cached one.
##   The nested libtacky's crates are its own gate's (its make audit)
audit:
	tools/cargo-audit.sh $(TAURI)/Cargo.lock

# The language packs (ui/src/i18n, docs/i18n.md). The extractor reads every
# t('...') and tn('...', '...', n) in ui/src and rewrites en.json from them;
# the check runs it read-only and fails when en.json is stale, a t() takes a
# non-literal argument or a translation names a placeholder the source has
# not. Missing translations are counted, not failed: `--strict` fails on
# them, for the day the catalogues are filled.
## i18n-extract: rewrite ui/src/i18n/en.json from the sources; report the other catalogues
i18n-extract:
	$(NODE) tools/i18n-extract.mjs

## licenses: rewrite ui/public/licenses (Settings, Licenses: components.json, each licence's text, NOTICES.txt)
##   from the shell's and libtacky's Cargo manifests, ui/package.json and the pinned native parts (tools/licenses.py;
##   cargo and the network); run it when a dependency changes
licenses:
	$(PYTHON) tools/licenses.py

## css-vars: rewrite docs/customization.md's table of CSS custom properties from ui/src (tools/css-vars.mjs; --check read-only)
css-vars:
	$(NODE) tools/css-vars.mjs

## emoji-data: regenerate the reaction picker's emoji and search words (ui/src/vendor/emoji) from Unicode's
##   emoji-test.txt and CLDR's annotations, fetched into build/emoji-src against pinned sha256s (tools/emoji-data.mjs)
emoji-data:
	$(NODE) tools/emoji-data.mjs

## log-words: the words the log calls are written with, for the anonymous report (ui/src/state/report-words.ts, tools/log-words.mjs); after the libtacky pin moves
log-words:
	$(NODE) tools/log-words.mjs

## log-words-check: the same, read-only; fails when the list keeps a word no log call has any more (run make log-words)
log-words-check:
	$(NODE) tools/log-words.mjs --check

## i18n-check: the same, read-only; fails on a stale en.json or an untranslatable call (STRICT=1: on missing translations too)
i18n-check:
	$(NODE) tools/i18n-extract.mjs --check $(if $(STRICT),--strict)

## test: every test this clone can run -- the UI's, the Tauri shell's, the wasm
##   worker's, and the embed test when libtacky.a has been built (make backend)
test: test-ui test-shell test-worker test-embed-if-built

## test-ui: the UI's own tests (protocol, framing, components, a full boot)
test-ui: $(UI_MODULES)
	cd $(UI) && $(NPM) test

# Coverage, for the README's table: the UI's tests under V8's coverage
# (@vitest/coverage-v8) over every ui/src file but the generated wire API,
# and the shell's plain-std modules (test-shell's) built with LLVM's
# instrumentation, merged and reported by the image's llvm-profdata and
# llvm-cov. Each prints its summary and leaves its report under
# build/coverage/.
COV_DIR := build/coverage
LLVM_PROFDATA ?= $(shell command -v llvm-profdata || command -v llvm-profdata-19)
LLVM_COV ?= $(shell command -v llvm-cov || command -v llvm-cov-19)
SHELL_TEST_MODULES := loopback opener activation_logic aumid toast device_key presence_key kept_cache lock_log device_lock args open dropped navigation links deep_link shell_frames call_events outbox push_notice notify_icon push_mutes push_told ipc_body media_permission context_menu file_chooser tray_logic overlay_badge console_windows launcher clipboard_pick frame_logic id_migrate frame_batch config_file page_windows call_windows profile video_frames nvidia_wayland webkit_damage login_item autostart_run url_scheme log_file log_mask startup_text attention main_place autostart_entry inhibit_logic call_notice_logic portal_logic clock_logic touch_reuse notice_mac notice_ids notice_signals bus_logic push_linger xml_log_logic build_info apphost_logic log_days backend_handover private_files xfer_runs account_files store_lock uninstall webapp_log web_process

# A changed network and what of it counts (net_change.rs).
SHELL_TEST_MODULES += net_change

## coverage: coverage-ui and coverage-shell
coverage: coverage-ui coverage-shell

## coverage-ui: test-ui under V8's coverage: $(COV_DIR)/ui/coverage-summary.json
coverage-ui: $(UI_MODULES)
	cd $(UI) && $(NPM) exec -- vitest run --coverage.enabled --coverage.provider=v8 \
	    --coverage.include='src/**/*.ts' --coverage.exclude='src/protocol/generated/**' \
	    --coverage.reporter=text-summary --coverage.reporter=json-summary \
	    --coverage.reportsDirectory=$(abspath $(COV_DIR))/ui

## coverage-shell: test-shell's modules instrumented: the line coverage of src-tauri/src/<module>.rs
coverage-shell:
	@test -n "$(LLVM_PROFDATA)" -a -n "$(LLVM_COV)" || { echo "coverage-shell: no llvm-profdata/llvm-cov on PATH" >&2; exit 1; }
	rm -rf $(COV_DIR)/shell && mkdir -p $(COV_DIR)/shell
	for m in $(SHELL_TEST_MODULES); do \
	    rustc --edition 2024 --test -C instrument-coverage $(TAURI)/src/$$m.rs -o $(COV_DIR)/shell/$$m-test && \
	    LLVM_PROFILE_FILE=$(COV_DIR)/shell/$$m.profraw $(COV_DIR)/shell/$$m-test >/dev/null || exit 1; \
	done
	$(LLVM_PROFDATA) merge -sparse $(COV_DIR)/shell/*.profraw -o $(COV_DIR)/shell/shell.profdata
	$(LLVM_COV) report --instr-profile=$(COV_DIR)/shell/shell.profdata \
	    $(foreach m,$(SHELL_TEST_MODULES),$(if $(filter $(firstword $(SHELL_TEST_MODULES)),$(m)),,-object) $(COV_DIR)/shell/$(m)-test) \
	    --ignore-filename-regex='/rustc/|/\.cargo/|/rustlib/' | tee $(COV_DIR)/shell/report.txt

## coverage-android: the Kotlin's JVM tests (plain JUnit and Robolectric) under JaCoCo,
##   in the android image: $(COV_DIR)/android/report.txt. Needs what `make apk` left in
##   gen/android (Tauri's generated activity, tauri.build.gradle.kts, libs/webrtc.jar)
ANDROID_PROJECT := $(TAURI)/gen/android
ANDROID_APP     := $(ANDROID_PROJECT)/app
coverage-android:
	@for f in $(ANDROID_APP)/tauri.build.gradle.kts $(ANDROID_PROJECT)/tauri.settings.gradle $(ANDROID_APP)/libs/webrtc.jar \
	    $(ANDROID_APP)/src/main/java/im/another/messenger/generated/WryActivity.kt; do \
	    test -e $$f || { echo "coverage-android: $$f is missing; it is what \`make apk\` generates and stages" >&2; exit 1; }; done
	cd $(ANDROID_PROJECT) && ./gradlew --no-daemon -q :app:createUniversalDebugUnitTestCoverageReport
	rm -rf $(COV_DIR)/android && mkdir -p $(COV_DIR)
	cp -r $(ANDROID_APP)/build/reports/coverage/test/universal/debug $(COV_DIR)/android
	$(PYTHON) tools/jacoco-summary.py $(COV_DIR)/android/report.xml:$(ANDROID_APP)/src/main | tee $(COV_DIR)/android/report.txt

## coverage-shell-all: every module of src-tauri/src, the libtacky binding
##   and the Tauri glue too, its library tests against a fake backend
##   (feature fake-tacky) and the glue's on the real app under GTK's broadway
##   display and a session bus of their own: $(COV_DIR)/shell-all/report.txt
##   (tools/coverage-shell-all.sh). Linux's build: the macOS, Windows and
##   Android modules are not compiled here and so not counted. The UI on
##   its mock (build-mock) is embedded beside the test page, for the page's
##   own notices on the real window (app_tests page_notices).
coverage-shell-all: build-mock
	@test -n "$(LLVM_PROFDATA)" -a -n "$(LLVM_COV)" || { echo "coverage-shell-all: no llvm-profdata/llvm-cov on PATH" >&2; exit 1; }
	tools/coverage-shell-all.sh $(COV_DIR)/shell-all $(LLVM_PROFDATA) $(LLVM_COV)

# The embed test wants the archive, which is libtacky's whole build (its
# `make`; the a/v stack included). A clone that only builds the browser client
# has no reason to make it, so `test` runs the embed test when the archive is
# there and says so when it is not; `make test-embed` insists.
test-embed-if-built:
	@if [ -f $(LIBTACKY) ]; then $(MAKE) test-embed; else \
	    echo "test-embed: skipped, $(LIBTACKY) is not built (make libtacky, then make test-embed)"; fi

## test-shell: the shell's plain-std modules (the SSO loopback, the opener's check, the files dropped on a window and what a window may load, the link opener's check, an xmpp: URI the system opened the app with, the outbox bound, a push's notice words and its muted chats, a notice's picture, a sent file's IPC body, which pages may record, where an XML console event goes, the tray's badge, close and menu, the launcher badge's desktop IDs, the Windows toasts' AppUserModelID and its registry key, their XML, tag, group and quiet-state rule, the Windows autostart's Run value, xmpp: scheme, log file and start-up message boxes, the taskbar flash for a message, the main window's kept place on Windows, the session's lock on macOS and Windows and what it asks of libtacky, a pasted picture's clipboard target, the window frame's defaults and macOS's title-bar double-click, the backend's frames gathered into runs for the page, and shared out among the page windows, the call window's places, tile corners and kept size, the Linux autostart entry's program and file, the call's idle inhibition, how long a push start stays up, the system's 12- or 24-hour clock, Android's headless backend gone before the next one starts, a hosted app's log lines redacted and bounded), no libtacky needed
# rustc rather than `cargo test --lib`, which runs the same tests: every cargo
# test binary of the crate links libtacky.a, and the shell's own logic should
# not wait on the backend archive being built to be tested.
test-shell:
	mkdir -p $(TAURI)/target
	for m in $(SHELL_TEST_MODULES); do \
	    rustc --edition 2024 --test $(TAURI)/src/$$m.rs -o $(TAURI)/target/$$m-test && $(TAURI)/target/$$m-test || exit 1; \
	done

## apphost-seal: the app host's seal on WebKitGTK: a hostile webxdc app in a real app window on the fake
##   backend under broadway, every way out tried and nothing let through, in a window and laid over the page;
##   then the UI's real chrome hosting the mock's Counter and the hostile probe; then the page in the loop: the UI on its mock opening a packed app sent into a room
##   from its card, as a reader would (tools/apphost-seal.sh, docs/webxdc-host.md)
apphost-seal: build-mock
	tools/apphost-seal.sh
	APPHOST_REAL=1 tools/apphost-seal.sh build/apphost-seal-real
	APPHOST_PAGE=1 tools/apphost-seal.sh build/apphost-page

## test-bus-restart: the session bus ends under the running app and comes back: the tray icon, the notices,
##   the second launch's name (tools/bus-restart-test.sh; a dbus-daemon of its own, never the session's)
test-bus-restart:
	tools/bus-restart-test.sh

## test-secret-service: the shell's keys written to real Secret Service daemons,
##   KWallet's ksecretd and gnome-keyring, each on a session bus of its own in
##   docker/secret-service.Dockerfile's image (tools/secret-service-test.sh;
##   the test binary built in the web image); issue #198
test-secret-service:
	tools/secret-service-test.sh

## test-embed: boot a real Tcl interpreter out of libtacky.a and speak to it (and the binding's own unit tests, which link it too)
test-embed: $(LIBTACKY)
	TACKY_ROOT=$(LINK_ROOT) $(CARGO) test --manifest-path $(TAURI)/Cargo.toml --lib --test embed -- --test-threads=1

## worker-host: the backend itself, as wasm — Tacky behind a postMessage pipe
worker-host: tacky-checkout
	$(WORKER_MAKE) host

## test-worker: the worker suites (boot, omemo, olm, host, store, page, frames), under node
test-worker: tacky-checkout
	$(WORKER_MAKE) test

## coverage-worker: the worker suites under V8 coverage, and the line coverage
##   of the worker's own JavaScript (web/*.js, js/*.js) per file;
##   COVERAGE_MIN=<percent> fails below it, COVERAGE_LINES=1 lists the misses
coverage-worker: tacky-checkout
	$(WORKER_MAKE) coverage $(if $(COVERAGE_MIN),COVERAGE_MIN=$(COVERAGE_MIN)) $(if $(COVERAGE_LINES),COVERAGE_LINES=$(COVERAGE_LINES))

# ---------------------------------------------------------------------------
# The web client: the UI and the wasm backend, ready for any static server.

## web: build everything a static server needs, into dist/web
# Each text or wasm file over 1 KiB gets a gzip -9 copy beside it (x.gz), which
# the web image's nginx sends as it is (gzip_static) instead of compressing
# at level 1 on every request, or not at all: the backend's tacky.data,
# 9.3 MiB of Tcl scripts, would go out uncompressed, as nginx gzips no
# application/octet-stream. A first visit's download is 5.4 MB, not 13.3
# (tools/perf/web-transfer.sh). -n: no
# name or time in them, so one commit gives one tree.
WEB_PRECOMPRESS = find $(WEBDIST) -type f -size +1k \( -name '*.js' -o -name '*.mjs' -o -name '*.css' -o -name '*.html' \
	-o -name '*.wasm' -o -name '*.data' -o -name '*.json' -o -name '*.webmanifest' -o -name '*.svg' -o -name '*.ico' \) \
	-exec gzip -9 -n -k -f {} +
web: worker-host $(UI_MODULES)
	cd $(UI) && $(UIENV) VITE_BACKEND=worker $(NPM) run build -- --outDir ../$(WEBDIST) --emptyOutDir
	mkdir -p $(WEBDIST)/tacky
	cp $(WORKER)/web/tacky-worker.js $(WORKER)/web/store.js $(WORKER)/web/frames.js $(WORKER)/build/tacky.mjs \
	   $(WORKER)/build/tacky.wasm $(WORKER)/build/tacky.data $(WEBDIST)/tacky/
	$(WEB_PRECOMPRESS)
	@echo
	@echo "$(WEBDIST) is ready. It is a plain static tree:"
	@echo "    make serve                # or point any static server at it"
	@echo "It runs the wasm backend; ?backend=mock falls back to the in-page one."

## web-serve (or serve): build dist/web and serve it on localhost
##   (SERVE_PORT=8000; SERVE_HOST=0.0.0.0 to listen beyond loopback). On a machine
##   without the wasm toolchain (no emcc, and not in this clone's image) the
##   build runs in the image through docker/run.sh and the serving here, so a
##   plain `make serve` on a server with only git, podman and python3 works.
WEB_BUILD_HERE := $(or $(ANOTHER_IM_WASM_CARGO),$(shell command -v emcc 2>/dev/null))
ifneq ($(WEB_BUILD_HERE),)
web-serve: web
	$(PYTHON) tools/serve.py $(WEBDIST) $(SERVE_PORT) $(SERVE_HOST)
else
web-serve:
	docker/run.sh make web
	$(PYTHON) tools/serve.py $(WEBDIST) $(SERVE_PORT) $(SERVE_HOST)
endif
serve: web-serve

# ---------------------------------------------------------------------------
# web.another.im as a container: nginx with dist/web baked in, on port 8080 of
# the host's loopback; the host's front proxy (TLS, the public name) forwards
# to it. Needs only git and podman (or docker) on the machine.
# The engine, as docker/run.sh picks it (CONTAINER_ENGINE, else podman, else
# docker), by its absolute path, since a systemd unit wants one; in the
# build image, the host's, which docker/run.sh passes in. ENGINE_KIND is
# what it is, asked of the engine rather than read off its name.
ENGINE      ?= $(or $(ANOTHERIM_HOST_ENGINE),$(shell command -v $(or $(CONTAINER_ENGINE),podman) 2>/dev/null || command -v docker 2>/dev/null))
ENGINE_KIND ?= $(or $(ANOTHERIM_HOST_ENGINE_KIND),$(if $(findstring odman,$(shell $(ENGINE) --version 2>/dev/null)),podman,docker))
WEB_IMAGE ?= anotherim-js-web
WEB_NAME  ?= anotherim-js
# Where the host listens, and the port nginx listens on in the image
# (docker/web-image.Dockerfile).
WEB_BIND  ?= 127.0.0.1
WEB_PORT  ?= 8080
WEB_CONTAINER_PORT ?= 8080

## web-image: the deployable web client: dist/web, built in this clone's
##   image (HOST=1: here), wrapped in nginx as $(WEB_IMAGE):latest (docker/web-image.Dockerfile)
web-image:
ifneq ($(ANOTHERIM_IN_CONTAINER)$(HOST),)
	$(MAKE) web
else
	docker/run.sh make web
endif
	$(ENGINE) build $(if $(filter podman,$(ENGINE_KIND)),--format docker) -f docker/web-image.Dockerfile -t $(WEB_IMAGE):latest .

## web-up: (re)start that image detached as $(WEB_NAME), on
##   $(WEB_BIND):$(WEB_PORT), restarting unless stopped
web-up: web-image
	-$(ENGINE) rm -f $(WEB_NAME) >/dev/null 2>&1
	$(ENGINE) run -d --name $(WEB_NAME) --restart=unless-stopped \
	    --read-only --tmpfs /tmp --cap-drop=ALL --security-opt=no-new-privileges \
	    -p $(WEB_BIND):$(WEB_PORT):$(WEB_CONTAINER_PORT) $(WEB_IMAGE):latest
	@echo "web client on http://$(WEB_BIND):$(WEB_PORT)/ (proxy web.another.im here)"

## test-web-redirects: the conference links' redirects of the web image's nginx (and tools/serve.py),
##   probed with curl, CR/LF in the path included (tools/test-web-redirects.sh; needs podman or docker)
test-web-redirects:
	tools/test-web-redirects.sh

## web-down: stop and remove it
web-down:
	-$(ENGINE) rm -f $(WEB_NAME)

## systemd-unit: print, to stdout, the unit that has systemd run the
##   web-image image with the engine docker/run.sh uses -- for podman a
##   Quadlet unit (docker/anotherim-js.container: into
##   ~/.config/containers/systemd/anotherim-js.container, or
##   /etc/containers/systemd/ as root), for docker a service
##   (docker/anotherim-js.service: into ~/.config/systemd/user/ for rootless
##   docker, /etc/systemd/system/ otherwise) -- with the engine's path,
##   WEB_NAME, WEB_IMAGE, WEB_BIND, WEB_PORT and WEB_CONTAINER_PORT
##   filled in; then `systemctl [--user] daemon-reload` and start
##   $(WEB_NAME). Writes nothing.
SYSTEMD_TEMPLATE = docker/anotherim-js.$(if $(filter podman,$(ENGINE_KIND)),container,service)
systemd-unit:
	@sed -e 's|@ENGINE@|$(ENGINE)|g' -e 's|@NAME@|$(WEB_NAME)|g' \
	     -e 's|@IMAGE@|$(WEB_IMAGE)|g' -e 's|@BIND@|$(WEB_BIND)|g' \
	     -e 's|@PORT@|$(WEB_PORT)|g' -e 's|@CONTAINER_PORT@|$(WEB_CONTAINER_PORT)|g' \
	     -e '/^#/d' $(SYSTEMD_TEMPLATE)

## web-smoke: load dist/web in a headless browser and check the backend answers; then xdc-seal
web-smoke: web xdc-seal
	CHROME=$(CHROME) $(NODE_WS) tools/smoke-web.mjs $(WEBDIST)

## bench-store: time dist/web's store in Chromium -- start-up to storage.status,
##   stalls and bytes written under load -- over a 50 MB seeded store
##   (tools/bench-store.mjs; CHROME=...; the seed is made once, in build/bench-seed)
bench-store: web
	@test -f build/bench-seed/manifest.json || { $(WORKER_MAKE) boot && $(NODE) tools/bench-store-seed.mjs build/bench-seed; }
	CHROME=$(CHROME) $(NODE_WS) tools/bench-store.mjs $(WEBDIST) build/bench-seed --boots 3 --load 60 --rate 20

## bench-catchup: time the page in WebKitGTK under an account catch-up's frames, played by the mock
##   (tools/bench-catchup-webkit.py; BENCH_MODES=archive,archive+console,live BENCH_PAGES=10 BENCH_GAP=1450 BENCH_CHATS=40);
##   the steady-state scenarios are modes too (BENCH_MODES=list40,chat200,typing,... BENCH_SPAN=20000, the list in the tool)
bench-catchup: build-mock
	$(PYTHON) tools/bench-catchup-webkit.py $(MOCKDIST)

## bench-lists: time the chat list of 2000 chats and a chat of 20000 rows in WebKitGTK, the mock under ?big
##   (tools/perf/bench-lists-webkit.py; BENCH_MODES=boot,search,tags,update,open,scroll,page,jump BENCH_REPS=5 BENCH_BIG=2000,5000,20000)
bench-lists: build-mock
	$(PYTHON) tools/perf/bench-lists-webkit.py $(MOCKDIST)

## bench-typing: time a keystroke in the composer in WebKitGTK and the CPU of the web, UI and display processes over it
##   (tools/perf/bench-typing-webkit.py; BENCH_MODES=type,caret,blur BENCH_REPS=3 BENCH_SIZE=1400x800 BENCH_DAMAGE=default|all|keep
##   BENCH_DISPLAY=broadway|wayland BENCH_TARGET=composer|filter|plain... BENCH_PATCH=nowall,... BENCH_TRACE=1, the rest in the tool)
bench-typing: build-mock
	$(PYTHON) tools/perf/bench-typing-webkit.py $(MOCKDIST)

## perf-lists-profile: where bench-lists' JavaScript goes -- the same world in happy-dom under V8's profiler, the top
##   functions by self time per step, the profiles in build/perf/*.cpuprofile (ui/test/perf/lists.perf.ts; PERF_BIG=2000,5000,20000)
perf-lists-profile: $(UI_MODULES)
	cd $(UI) && $(UIENV) npx vitest run --config test/perf/vitest.config.ts

## webkit-smoke: render the UI in WebKitGTK (the Tauri engine) on the mock and check the layout (SMOKE_LANG=uk: in that language pack;
##   SMOKE_ONLY="chat list,room": those screens alone; SMOKE_JOBS=n: n WebKit processes, the machine's threads by default;
##   SMOKE_ARGS="--fit --text 1.5 --phone 320": the geometry alone, with bigger words, on a phone that wide)
webkit-smoke: build-mock
	$(PYTHON) tools/smoke-webkit.py $(if $(SHOTS),--shots $(SHOTS)) $(if $(SMOKE_LANG),--lang $(SMOKE_LANG)) $(SMOKE_ARGS) $(MOCKDIST)

## screenshots: the README's pictures, the mock's showcase world in WebKitGTK, into docs/screenshots (SHOTS_ONLY=file.png,...)
screenshots: build-mock
	$(PYTHON) tools/screenshots.py $(MOCKDIST)

## webapp-viewport-smoke: a gateway's web app in the UI's real chrome, Chromium on a phone's window as the
##   Android shell runs it, laid out from Telegram's --tg-viewport-height; the window shrunk too (#245,
##   tools/smoke-webapp-viewport.mjs; CHROME=..., chromium in the image)
webapp-viewport-smoke: $(UI_MODULES)
	CHROME=$(CHROME) $(NODE_WS) tools/smoke-webapp-viewport.mjs

## xdc-seal: a webxdc app in a browser tab, in Chromium and, where FIREFOX names one, Firefox: each of its
##   windows as its page should be (tools/xdc-seal.py)
xdc-seal: $(UI_MODULES)
	node tools/xdc-seal-page.mjs build/xdc-seal
	CHROME=$(CHROME) $(PYTHON) tools/xdc-seal.py build/xdc-seal

## media-smoke: record a voice message and play tools/media-samples in WebKitGTK
##   (GST_PLUGINS=<dir>: only that plugin set, e.g. an extracted AppImage's usr/lib/gstreamer-1.0)
media-smoke:
	$(PYTHON) tools/smoke-media-webkit.py $(if $(GST_PLUGINS),--plugins $(GST_PLUGINS)) --play tools/media-samples

## reopen-bench: a phone's reopen in Chromium on the mock, after the lock's reload and back from the background: layout
##   shifts, pictures drawn, Loading shown, requests (tools/perf/reopen-chromium.mjs; REOPEN_RUNS=reload-chat,reload-list,
##   resume-chat,resume-list REOPEN_LATENCY=8 REOPEN_JSON=out.json)
reopen-bench: build-mock
	CHROME=$(CHROME) $(NODE_WS) tools/perf/reopen-chromium.mjs $(MOCKDIST)

## scale-smoke: the interface scale's 75-150% in Chromium on the mock (CHROME=..., chromium in the image)
scale-smoke: build-mock
	CHROME=$(CHROME) $(NODE_WS) tools/smoke-scale.mjs $(MOCKDIST)

## web-clean: drop dist/web
web-clean:
	rm -rf $(WEBDIST)

# The web client as one file for a release page: dist/web under the product's
# versioned name, dated by the checkout's commit and owned by nobody, so one
# commit gives one archive (sw.js reads the same SOURCE_DATE_EPOCH). The
# version is the UI package's; the shell's tauri.conf.json carries the same.
WEB_VERSION = $(shell $(NODE) -p "require('./$(UI)/package.json').version")
# SOURCE_DATE_EPOCH when the caller set one: docker/run.sh passes the host's,
# since a container that mounts this checkout alone cannot always reach its
# git directory (under the superproject it is the superproject's).
WEB_SDE     = $(or $(SOURCE_DATE_EPOCH),$(shell git log -1 --format=%ct))
WEBNAME     = anotherim-js
WEBTAR      = dist/$(WEBNAME)-$(WEB_VERSION).tar.gz

## web-tar: dist/web as dist/anotherim-js-<version>.tar.gz (builds it first)
web-tar:
	test -f $(WEBDIST)/index.html || SOURCE_DATE_EPOCH=$(WEB_SDE) $(MAKE) web
	rm -f $(WEBTAR)
	tar --sort=name --mtime="@$(WEB_SDE)" --owner=0 --group=0 --numeric-owner \
	    --transform 's,^$(notdir $(WEBDIST)),$(WEBNAME)-$(WEB_VERSION),' \
	    -C dist -cf - $(notdir $(WEBDIST)) | gzip -n > $(WEBTAR)
	sha256sum $(WEBTAR)

## app: build the UI, then run the desktop window (debug)
app: build
	TACKY_ROOT=$(LINK_ROOT) $(CARGO) run --manifest-path $(TAURI)/Cargo.toml --features $(TAURI_FEATURES)

## app-release: the same, optimised
app-release: check-pins build
	TACKY_ROOT=$(LINK_ROOT) $(CARGO) run --manifest-path $(TAURI)/Cargo.toml --features $(TAURI_FEATURES) --release

## bundle: a .deb and an AppImage on this machine (needs the tauri CLI)
bundle: check-pins build
	cd $(TAURI) && TACKY_ROOT=$(LINK_ROOT) $(CARGO) tauri build --features $(TAURI_FEATURES)

# ---------------------------------------------------------------------------
# Containerised builds. This clone's own images (docker/web.Dockerfile,
# docker/appimage.Dockerfile and docker/android.Dockerfile, run by
# docker/run.sh with this checkout alone at /src) build everything from the
# nested backend: `make docker-build` is the backend, dist/web and the web
# tarball in the web image and then the AppImage in the appimage image,
# `make docker-android` the backend cross-built for bionic and the apk, each
# needing nothing on this machine but docker or podman and git.

# No step before the container: the targets that need the backend fetch it
# in there (tacky-checkout, over https), and the container sees
# this checkout alone, so the backend it builds is always the nested
# libtacky/. docker/run.sh fetches it first for the windows image alone,
# whose base is the backend's own Dockerfile.

## docker-build: in this clone's images -- the backend, dist/web and the web
##   tarball (docker/in-image.sh, the web image), then the Tauri AppImage
##   (bundle-appimage, the appimage image)
docker-build: check-pins
	docker/run.sh docker/in-image.sh
	$(MAKE) --no-print-directory bundle-appimage

## docker-shell: a shell in this clone's image, the checkout at /src
##   (PROFILE=android, windows, flatpak or appimage for those)
PROFILE ?= web
docker-shell:
	docker/run.sh $(PROFILE) bash

## docker-image: build (or confirm) the image alone (PROFILE=android|windows|flatpak|appimage likewise)
docker-image:
	docker/run.sh $(PROFILE) true

## appimage: the Tauri shell as dist/another-im-tauri-<version>-x86_64.AppImage
##   over this clone's backend (in an image: docker/appimage.sh)
appimage: check-pins libtacky webrtc
	TACKY_ROOT=$(if $(LIBTACKY_PREBUILT),$(LINK_ROOT),$(BACKEND_ROOT)) TAURI_FEATURES=$(TAURI_FEATURES) docker/appimage.sh

# The release AppImage: `make appimage` in docker/appimage.Dockerfile (Rocky
# Linux 9, glibc 2.34; it says why that and not the web image's Debian, whose
# bundle asked for glibc 2.39 and failed on every current LTS),
# with build trees of its own so neither image links the other's objects --
# build/backend-appimage for libtacky.a and the webrtc wrapper,
# src-tauri/target-appimage for the shell. The libwebrtc download and
# Chromium's clang are shared with the web image's build/backend: they are
# prebuilt and the same bytes either way (and the backend checkout's
# tacky-media/webrtc/third_party links keep pointing where they always do).
# `make appimage` in the web image still works, for a Debian-built bundle to
# compare against; it is not the release.
APPIMAGE_WEBRTC_RELEASE = $(shell sed -n 's/^WEBRTC_RELEASE *?= *//p' webrtc.mk)

## bundle-appimage: the same, from outside: `make appimage` in this clone's
##   appimage image (docker/appimage.Dockerfile, Rocky Linux 9: a bundle that
##   runs on glibc 2.35 and later, and on EL9's 2.34)
bundle-appimage: check-pins
	WEBRTC_PREBUILT=/src/build/backend/webrtc/$(APPIMAGE_WEBRTC_RELEASE) \
	ANOTHER_IM_APPIMAGE_TARGET_DIR=/src/src-tauri/target-appimage \
	    docker/run.sh appimage make appimage BACKEND=build/backend-appimage $(XML_LOG_VAR)

# The Flatpak: flatpak/build.sh in this clone's flatpak image
# (docker/flatpak.Dockerfile: flatpak and flatpak-builder; docker/flatpak.sh
# installs the GNOME sdk the manifest names, at the commits
# flatpak/runtime.pin records, into build/.flatpak and keeps it there).
# flatpak-builder builds the backend from the nested libtacky/ and the shell
# inside the GNOME sdk itself, offline, from the sources
# tools/flatpak-sources.py lists; two inputs come from the web image first:
# the libwebrtc media backend (`make webrtc`: Chromium's clang and libc++,
# which the sdk cannot fetch) and ui/node_modules (`npm ci`), which the
# manifest unpacks for vite. --privileged for flatpak-builder's bubblewrap,
# which needs user namespaces inside the container (rootless podman:
# privileged within the user's own namespace only); this target alone.

## bundle-flatpak: the Tauri shell as dist/another-im-tauri-<version>-x86_64.flatpak
##   (flatpak/build.sh in this clone's flatpak image, docker/flatpak.sh; the
##   webrtc backend and ui/node_modules from the web image first)
bundle-flatpak: check-pins
	docker/run.sh sh -c 'make webrtc && cd ui && npm ci --no-audit --no-fund'
	ANOTHER_IM_RUN_ARGS="$${ANOTHER_IM_RUN_ARGS-} --privileged" docker/run.sh flatpak env TAURI_FEATURES=$(TAURI_FEATURES) docker/flatpak.sh

# Our Flatpak repository (docs/flatpak.md): a signed OSTree repository kept on
# the release machine at FLATPAK_REPO, with the app on two branches, `stable`
# for the releases and `beta` for the betas, release candidates and releases,
# uploaded to the host behind FLATPAK_URL. The signing key is KEYCHAIN's
# flatpak-repo.gpg (never in git), its public half flatpak-repo.pub.asc. The
# repository and the key are mounted into the flatpak image, so the repository
# outlives every run; the build is bundle-flatpak's. Which branches a version
# goes to, and that each one moves forward, flatpak/build.sh decides.
FLATPAK_REPO ?= /data/another-releases/flatpak
KEYCHAIN     ?= /data/another-im/keychain
FLATPAK_DEST ?= flatpak-host:/srv/flatpak
FLATPAK_URL  ?= https://flatpak.another.im/
FLATPAK_REPO_ARGS = $(foreach b,$(BRANCH),--branch $(b)) \
    $(if $(FORCE_BRANCH),--force-branch) $(if $(ALLOW_OLDER),--allow-older) $(if $(WITH_DEBUG),--with-debug)

## flatpak-repo: build the Flatpak into our repository, signed with KEYCHAIN's
##   flatpak-repo.gpg: a -beta/-rc version to the beta branch, a final one to
##   stable and beta (BRANCH="..." names them; FORCE_BRANCH=1 a pre-release on
##   stable, ALLOW_OLDER=1 a version not newer than the branch's, WITH_DEBUG=1
##   the Debug extension too); also leaves the bundle in dist/ (docs/flatpak.md)
flatpak-repo: check-pins
	@test -r "$(KEYCHAIN)/flatpak-repo.gpg" || { echo "flatpak-repo: no signing key at $(KEYCHAIN)/flatpak-repo.gpg"; exit 1; }
	mkdir -p "$(FLATPAK_REPO)"
	docker/run.sh sh -c 'make webrtc && cd ui && npm ci --no-audit --no-fund'
	ANOTHER_IM_RUN_ARGS="$${ANOTHER_IM_RUN_ARGS-} --privileged" \
	ANOTHER_IM_RUN_MOUNTS="$${ANOTHER_IM_RUN_MOUNTS-} $(FLATPAK_REPO):/flatpak-repo $(KEYCHAIN)/flatpak-repo.gpg:/flatpak-repo.gpg:ro" \
	    docker/run.sh flatpak env TAURI_FEATURES=$(TAURI_FEATURES) docker/flatpak.sh \
	        --repo /flatpak-repo --gpg-sign /flatpak-repo.gpg --repo-url $(FLATPAK_URL) $(FLATPAK_REPO_ARGS)
	$(MAKE) --no-print-directory flatpak-repo-files

## flatpak-repo-files: the remote and install files and index.html in FLATPAK_REPO's root
flatpak-repo-files:
	flatpak/repo-files.sh "$(FLATPAK_REPO)" "$(KEYCHAIN)/flatpak-repo.pub.asc" "$(FLATPAK_URL)"

## flatpak-publish: upload FLATPAK_REPO to FLATPAK_DEST (rsync) and check FLATPAK_URL serves it
flatpak-publish:
	flatpak/publish.sh "$(FLATPAK_REPO)" "$(FLATPAK_DEST)" "$(FLATPAK_URL)"

# The source tarballs the Android and Windows passes share with the native
# build's downloads; the $$ is expanded in the backend's make, against its pins.
DEP_TARS = 'LIBRESSL_TAR=$(BACKEND_ABS)/libressl/libressl-$$(LIBRESSL_VER).tar.gz' \
    'OPUS_TAR=$(BACKEND_ABS)/dl/opus-$$(OPUS_VER).tar.gz' \
    'VPX_TAR=$(BACKEND_ABS)/dl/libvpx-$$(VPX_VER).tar.gz'

# ---------------------------------------------------------------------------
# Android: the same app as an apk, arm64-v8a, API 30, in the android image
# (docker/android.Dockerfile: the NDK r29, the SDK, a JDK, Rust's Android
# targets). The backend's own cross builds make its two halves, driven with
# every build tree under build/backend as `make libtacky` drives its native
# one:
#
#   libtacky/platforms/android.mk   LibreSSL, tacky-omemo and the tacky-core
#                                staticlib for bionic, then the backend's
#                                android-lib (the bionic Tcl, the extensions,
#                                the merge; no media natives, Android's media
#                                is the webrtc library) -> libtacky-android.a
#   libtacky/tacky-media            `webrtc-android` (its webrtc.mk): the
#                                library over the prebuilt arm64 libwebrtc,
#                                no Tcl in it -> libtackymedia_webrtc.so,
#                                copied as libtackymedia_webrtc-android.so,
#                                and webrtc.jar as webrtc-android.jar
#
# All three land in build/backend/root/dist beside the native archive, where
# src-tauri/build.rs finds libtacky-android.a (TACKY_ROOT) and docker/apk.sh
# the other two. The backend's android-lib also copies its archive into the
# checkout's own dist/ (gitignored; it has no output variable for that one
# file), the one thing the cross build writes there besides the wrapper's
# third_party/ links, which the Linux webrtc build makes as well.
ANDROID_BACKEND := $(BACKEND_ABS)/android
ANDROID_LIBTACKY := $(BACKEND_ROOT)/dist/libtacky-android.a
# On the command line, so the backend's := paths under its own _build/ give
# way; the $$ ones are expanded there, against the backend's own pins.
# No DEPSDIR: tcl.mk builds Tcl inside its unpacked source tree, so the
# bionic pass keeps its own (under ANDROID_BUILD, tcl.mk's default for a
# cross pass) rather than configuring over the native build's in
# build/backend/deps.
# PKG_CONFIG_LIBDIR names an empty directory for the cross build: this image
# has the distribution's openssl.pc (npm's libnode-dev depends on libssl-dev),
# and FindOpenSSL would otherwise add its static link line -- the host's
# -L and -lzstd -- to every bionic link in tacky-omemo.
# The backend's android.mk names the LibreSSL it built outright and points
# cargo at it with PKG_CONFIG_PATH, which is still searched.
# The build machine's tclsh for tcl.mk's cross pass (its android default is
# /usr/local/bin/tclsh9.0, where the workspace's EL9 image has one; this
# image's is the distribution's, ANOTHER_IM_TCLSH9). It is also handed to
# tcllib's configure as its autoconf cache answer, ac_cv_path_tclsh: tcl.mk
# runs that configure with no --with-tclsh, and it searches <prefix>/bin
# first, finds the bionic tclsh9.0 the pass has just installed, cannot run
# it, and installs every module flat under lib/ instead of lib/tcllib2.0,
# where the zipfs image looks.
ANDROID_HOST_TCLSH ?= $(or $(ANOTHER_IM_TCLSH9),$(shell command -v tclsh9.0))
ANDROID_VARS = TACKY_DIR=$(TACKY_ABS) \
    ANDROID_OUT=$(ANDROID_BACKEND)/deps ANDROID_BUILD=$(ANDROID_BACKEND)/tacky \
    ANDROID_LIB_OUT=$(BACKEND_ROOT)/dist \
    MEDIA_DL=$(BACKEND_ABS)/dl \
    HOST_TCLSH=$(ANDROID_HOST_TCLSH) $(BACKEND_PROTOCOLS) \
    $(DEP_TARS) \
    $(if $(JOBS),JOBS=$(JOBS))
# The backend's tacky-media make, which builds the webrtc library for Android
# and Windows (its webrtc.mk), with its trees under build/backend: BUILD_DIR
# (webrtc-android/ in it; webrtc-win names its own WIN_BUILD_DIR under
# build/backend/windows), its downloads, and the
# libwebrtc prebuilt shared with this clone's webrtc.mk
# (build/backend/webrtc/<release>, one release in both files). The release
# is read from its webrtc.mk to name the Android archive as a goal.
TACKY_MEDIA_MAKE = $(MAKE) -C $(TACKY_ABS)/tacky-media BUILD_DIR=$(BACKEND_ABS)/media \
    DL_DIR=$(BACKEND_ABS)/dl 'WEBRTC_PREBUILT=$(BACKEND_ABS)/webrtc/$$(WEBRTC_RELEASE)' \
    $(if $(JOBS),JOBS=$(JOBS))
TACKY_MEDIA_WEBRTC_RELEASE = $(shell sed -n 's/^WEBRTC_RELEASE *?= *//p' $(TACKY_ABS)/tacky-media/webrtc.mk)

libtacky-android webrtc-android apk apk-gms coverage-android: MAKEOVERRIDES :=

## libtacky-android: build/backend/root/dist/libtacky-android.a through the
##   backend's platforms/android.mk (in the android image)
libtacky-android: tacky-checkout
	mkdir -p $(BACKEND_ROOT)/dist
	$(EMBED_LINK)
	mkdir -p $(ANDROID_BACKEND)/pkgconfig-none
	PKG_CONFIG_LIBDIR=$(ANDROID_BACKEND)/pkgconfig-none ac_cv_path_tclsh=$(ANDROID_HOST_TCLSH) \
	    $(MAKE) -f $(TACKY_ABS)/platforms/android.mk $(ANDROID_VARS) libtacky-android
	@ls -l $(ANDROID_LIBTACKY)

## webrtc-android: libtackymedia_webrtc-android.so and webrtc-android.jar
##   beside it, through the backend's tacky-media webrtc-android (in the
##   android image)
# The Android archive first, then the libc++ trees through this clone's
# webrtc.mk, which retries gitiles and takes WEBRTC_LIBCXX_SEED (the
# backend's fetches once, with neither), and leaves them newer than the
# archive's VERSIONS, so the backend's make takes them as they are. Both read
# the Linux archive's VERSIONS when it is unpacked (make docker-build ran)
# and the Android one's otherwise: one release, one set of commits.
webrtc-android: tacky-checkout
	$(TACKY_MEDIA_MAKE) $(BACKEND_ABS)/webrtc/$(TACKY_MEDIA_WEBRTC_RELEASE)/android/lib/arm64-v8a/libwebrtc.a
	$(MAKE) -f webrtc.mk libcxx TACKY=$(TACKY_ABS) BACKEND=$(BACKEND_ABS) \
	    $(if $(WEBRTC_LIBCXX_SEED),WEBRTC_LIBCXX_SEED=$(WEBRTC_LIBCXX_SEED))
	$(TACKY_MEDIA_MAKE) ANDROID_NDK=$(ANDROID_NDK) webrtc-android
	mkdir -p $(BACKEND_ROOT)/dist
	cp -f $(BACKEND_ABS)/media/webrtc-android/out/libtackymedia_webrtc.so $(BACKEND_ROOT)/dist/libtackymedia_webrtc-android.so
	cp -f $(BACKEND_ABS)/media/webrtc-android/out/webrtc.jar $(BACKEND_ROOT)/dist/webrtc-android.jar

## apk: the Tauri shell as dist/another-im-tauri-<version>[-unsigned].apk over
##   this clone's Android backend (in the android image: docker/apk.sh), the
##   one build. ANOTHER_IM_GOOGLE_SERVICES, the Firebase project's
##   google-services.json, puts Google push in it (a release needs it). Signed
##   when ANOTHER_QT_ANDROID_KEYSTORE / _KEY_ALIAS / _KEYSTORE_PASS are set
##   (anotherim-desktop's release.env has them), unsigned otherwise;
##   ANOTHER_IM_ANDROID_DEBUG=1 is gradle's debug apk (its debug key) instead
apk: check-pins libtacky-android webrtc-android
	TACKY_ROOT=$(BACKEND_ROOT) docker/apk.sh

## apk-gms: apk, its name before 0.11 (gone in 0.12)
apk-gms: apk

# ANDROID_RUN, the android image with the keystore: "Where make runs" above.

## docker-android: in this clone's android image -- the backend for bionic,
##   its webrtc media backend and the apk (docker/in-image-android.sh)
docker-android: check-pins
	@$(ANDROID_RUN) docker/in-image-android.sh

## bundle-android: the same, from outside: `make apk` in the android image,
##   with the file ANOTHER_IM_GOOGLE_SERVICES names mounted there
bundle-android: check-pins
	@$(ANDROID_RUN) make apk

## bundle-android-gms: bundle-android, its name before 0.11 (gone in 0.12)
bundle-android-gms: bundle-android

## test-android-device: the device lane (docker/android-emulator.sh,
##   docs/android.md): the debug apk on a headless
##   Android 15 emulator in the emulator image (KVM; skipped where the host
##   has no /dev/kvm) -- cold start and the page's bridge, Reply from the
##   shade, a push through a fake distributor under deep Doze, "Stay
##   connected" back after an update. Results in build/android-device. Build
##   the apk first: `ANOTHER_IM_ANDROID_DEBUG=1 make bundle-android`. Not
##   beside another Android build or emulator run on the machine.
test-android-device:
	@docker/run.sh emulator docker/android-emulator.sh

# ---------------------------------------------------------------------------
# Windows: the same app as an NSIS installer, x86_64, cross-built in the
# windows image (docker/windows.Dockerfile, FROM the backend's own
# docker/windows.Dockerfile: MinGW-w64, Rust's x86_64-pc-windows-gnu std, a
# native Tcl 9 and xwin, plus node, makensis and the tauri CLI).
#
# The shell links the backend's MinGW archive, so the exe is Rust's
# x86_64-pc-windows-gnu (cargo-xwin's MSVC objects do not link against it:
# the two disagree about C++ runtimes, exception tables and the CRT), and the
# tauri CLI builds that target and runs makensis on a Linux host when told
# to bundle NSIS alone (docker/tauri-windows.sh). The backend's own cross
# builds make its two halves, with every build tree under build/backend/windows:
#
#   libtacky/platforms/windows.mk   LibreSSL, tacky-omemo and the tacky-core
#                                staticlib for MinGW, then the backend's
#                                win-lib (the MinGW Tcl, the extensions, the
#                                merge; no media natives, the webrtc DLL is
#                                the media) -> libtacky-win.a
#   libtacky/tacky-media            `win-webrtc` (its webrtc.mk): the library
#                                over the prebuilt libwebrtc, clang-cl over
#                                the MSVC CRT and SDK xwin lays down
#                                (Microsoft's licence, fetched into
#                                build/backend/webrtc at build time), no Tcl
#                                in it -> libtackymedia_webrtc.dll, copied as
#                                libtackymedia_webrtc-win.dll
#
# Both land in build/backend/root/dist, where src-tauri/build.rs finds
# libtacky-win.a (TACKY_ROOT) and docker/tauri-windows.sh the DLL. As on
# Android, the backend's win-lib also copies its archive into the checkout's
# own dist/ (gitignored). A sibling ../libtacky (or TACKY_ROOT) is used
# instead when there is one: it is mounted into the container, and its own
# `make docker-windows` must have left dist/libtacky-win.a and
# dist/libtackymedia_webrtc-win.dll there -- the same image, so the same Rust.
WIN_BACKEND    := $(BACKEND_ABS)/windows
WIN_LIBTACKY   := $(LINK_ROOT)/dist/libtacky-win.a
WIN_WEBRTC_DLL := $(LINK_ROOT)/dist/libtackymedia_webrtc-win.dll
WIN_VERSION     = $(shell $(NODE) -p "require('./$(TAURI)/tauri.conf.json').version")
WIN_SETUP       = dist/another-im-tauri-$(WIN_VERSION)-x86_64-setup.exe
WIN_PORTABLE    = dist/another-im-tauri-$(WIN_VERSION)-x86_64-portable.zip
# On the command line, so the backend's := paths under its own _build/ give
# way; the $$ ones are expanded there, against the backend's own pins. The
# downloads and the SQLCipher amalgamation are platform-neutral and shared
# with the native build's trees. WIN_TCLSH is the image's native tclsh9.0.
WIN_VARS = TACKY_DIR=$(TACKY_ABS) \
    WIN_OUT=$(WIN_BACKEND)/deps WIN_BUILD=$(WIN_BACKEND)/tacky \
    WIN_DEPS_DIR=$(WIN_BACKEND)/deps-src WIN_TCLSH=/usr/local/bin/tclsh9.0 \
    SQLCIPHER_BUILD=$(BACKEND_ABS)/sqlcipher MEDIA_DL=$(BACKEND_ABS)/dl $(BACKEND_PROTOCOLS) \
    $(DEP_TARS) \
    $(if $(JOBS),JOBS=$(JOBS))

libtacky-win webrtc-win windows-setup windows-smoke: MAKEOVERRIDES :=

## libtacky-win: build/backend/root/dist/libtacky-win.a through the backend's
##   platforms/windows.mk (in the windows image)
libtacky-win: tacky-checkout
	@test "$(TACKY)" = libtacky || { echo "libtacky-win builds the nested libtacky/; $(TACKY) builds its own (make -C $(TACKY) docker-windows)"; exit 1; }
	mkdir -p $(BACKEND_ROOT)/dist
	$(EMBED_LINK)
	$(MAKE) -f $(TACKY_ABS)/platforms/windows.mk $(WIN_VARS) libtacky-win
	cp -f $(TACKY_ABS)/dist/libtacky-win.a $(BACKEND_ROOT)/dist/libtacky-win.a
	@ls -l $(BACKEND_ROOT)/dist/libtacky-win.a

## webrtc-win: build/backend/root/dist/libtackymedia_webrtc-win.dll through
##   the backend's tacky-media win-webrtc (in the windows image)
# TACKY_MEDIA_MAKE is the Android section's; its Windows tree under
# build/backend/windows.
webrtc-win: tacky-checkout
	$(TACKY_MEDIA_MAKE) WIN_BUILD_DIR=$(WIN_BACKEND)/media win-webrtc
	mkdir -p $(BACKEND_ROOT)/dist
	cp -f $(WIN_BACKEND)/media/webrtc/libtackymedia_webrtc.dll $(BACKEND_ROOT)/dist/libtackymedia_webrtc-win.dll

## windows-setup: the Tauri shell as dist/another-im-tauri-<version>-x86_64-setup.exe
##   and the same files as the portable (no-install) zip beside it, over this
##   clone's backend, or a sibling libtacky's (in the windows image:
##   docker/tauri-windows.sh, docker/windows-portable.sh)
windows-setup: check-pins $(WIN_LIBTACKY) $(WIN_WEBRTC_DLL)
	TACKY_ROOT=$(LINK_ROOT) TAURI_FEATURES=$(TAURI_FEATURES) docker/tauri-windows.sh

## windows-smoke: under wine, headless (in the windows image:
##   docker/smoke-windows.sh) -- the installer unpacked and its files checked,
##   the embed test cross-built and run against libtacky-win.a, and
##   anotherim.exe started and still running after a few seconds
windows-smoke: $(WIN_LIBTACKY)
	TACKY_ROOT=$(LINK_ROOT) docker/smoke-windows.sh

ifeq ($(TACKY),libtacky)
$(WIN_LIBTACKY): libtacky-win
$(WIN_WEBRTC_DLL): webrtc-win
else
$(WIN_LIBTACKY) $(WIN_WEBRTC_DLL):
	@echo "$@ is missing. The backend at $(TACKY) builds its Windows half itself:"; \
	 echo "    make -C $(TACKY) docker-windows"; \
	 exit 1
endif

# From outside. The backend the container sees is the nested libtacky/ unless
# a sibling ../libtacky (or TACKY_ROOT) exists, which is then mounted in
# (docker/run.sh, ANOTHER_IM_TACKY) and must have built its dist/ already.
# (../another-tacky, the superproject's name, is not taken here: under the
# superproject the container builds the nested backend, as docker-build does.)
WIN_TACKY_HOST := $(if $(TACKY_ROOT),$(abspath $(TACKY_ROOT)),$(if $(wildcard ../libtacky/Makefile),$(abspath ../libtacky)))
WIN_RUN = $(if $(WIN_TACKY_HOST),ANOTHER_IM_TACKY=$(WIN_TACKY_HOST) )docker/run.sh windows
# The sibling they mount is the caller's to pin (check-pins, above).
docker-windows bundle-windows: PIN_OUTSIDE = $(WIN_TACKY_HOST)

## docker-windows: in the windows image -- the backend for Windows (unless a
##   sibling libtacky built it), the installer, and the smoke run under wine
##   (docker/in-image-windows.sh; ANOTHER_IM_WIN_SMOKE=0 skips the smoke)
docker-windows: check-pins
	$(WIN_RUN) env $(XML_LOG_VAR) docker/in-image-windows.sh

## bundle-windows: the same without the smoke run: `make windows-setup` in the
##   windows image, dist/another-im-tauri-<version>-x86_64-setup.exe
bundle-windows: check-pins
	$(WIN_RUN) make windows-setup JOBS=$${JOBS:-$$(nproc)} $(XML_LOG_VAR)

# macOS, which has to be built on a Mac: Xcode's SDK and codesign are not
# something to cross-compile around. What is here is what that build needs and
# the Linux one does not, so a Mac with Xcode runs it with nothing to edit:
#
# * tauri.macos.conf.json -- Tauri merges it over tauri.conf.json on macOS
#   only: app and dmg bundles, the .icns, macOS 11 at least, and the
#   entitlements;
# * Info.plist -- the microphone, camera and local-network usage strings.
#   Without the first, macOS kills the app the moment a call opens the
#   microphone, which is what "calls do not work" was;
# * Entitlements.plist -- audio-input and camera for the hardened runtime a
#   signed, notarised build runs under;
# * build.rs -- libc++ and the frameworks the archive reaches for;
# * uploads and attachments are the backend's (`http upload` / `http
#   download`, TRANSFER.md §10), not the page's, so no upload server has to
#   send CORS headers for tauri://localhost;
# * rtc-mv builds receive-only on Apple until an AVFoundation camera exists
#   (rtc-mv 7e6e2f1, pinned by another-rtc), not naming a camera file that
#   is never written, which would fail the whole a/v build there.
#
# MACOS_TARGET is aarch64-apple-darwin (Apple silicon) or x86_64-apple-darwin;
# a universal binary needs libtacky.a for both, which libtacky does not
# build yet.
MACOS_TARGET ?= aarch64-apple-darwin
#
# The shell runs the backend with -media-backend webrtc and looks for
# libtackymedia_webrtc.dylib beside the executable or in Contents/Resources,
# so the bundle carries it (--config below: an absolute path, which
# tauri.macos.conf.json cannot hold). It is the backend's `webrtc-macos`
# (tacky-media's, into the checkout's dist/; no Tcl in it). CI=true makes
# tauri's create-dmg skip the Finder styling, which fails (-10810) outside a
# logged-in GUI session.
MACOS_WEBRTC ?= $(LINK_ROOT)/dist/libtackymedia_webrtc.dylib
#
# Tauri leaves the bundle with the linker's ad hoc signature, which the
# keychain knows by the code's hash: each new build is a new app to it, and
# "another.im wants to access key ... in your keychain" comes back after
# every update, "Always Allow" or not (docs/macos.md, "A stable signature
# without a Developer ID"). Where the build Mac has its own identity
# (tools/macos-local-identity.sh, MACOS_SIGNING_DIR), the bundle is signed
# with it too, into bundle/signed/ beside Tauri's: the .app and a .dmg.
MACOS_SIGNING_DIR ?= $(HOME)/.another-im-signing
MACOS_SIGNING_NAME ?= another.im local
MACOS_BUNDLE = $(TAURI)/target/$(MACOS_TARGET)/release/bundle

ifeq ($(UNAME_S),Darwin)
## bundle-macos: the desktop app as .app and .dmg, with the webrtc dylib (on macOS); signed with the build Mac's own identity too, where it has one
bundle-macos: check-pins build $(LIBTACKY) $(MACOS_WEBRTC)
	cd $(TAURI) && CI=true $(CARGO) tauri build --features $(TAURI_FEATURES) --target $(MACOS_TARGET) --bundles app,dmg \
	    --config '{"bundle":{"resources":{"$(MACOS_WEBRTC)":"libtackymedia_webrtc.dylib"}}}'
	@if [ -f "$(MACOS_SIGNING_DIR)/signing.keychain-db" ]; then \
	    tools/sign-macos.sh -n -k "$(MACOS_SIGNING_DIR)/signing.keychain-db" -i "$(MACOS_SIGNING_NAME)" \
	        -e $(TAURI)/Entitlements.plist -o $(MACOS_BUNDLE)/signed $(MACOS_BUNDLE)/macos/another.im.app; \
	else \
	    echo "bundle-macos: no $(MACOS_SIGNING_DIR)/signing.keychain-db, so the bundle keeps its ad hoc signature (tools/macos-local-identity.sh makes one)"; \
	fi

ifeq ($(LINK_ROOT),$(TACKY_ABS))
$(MACOS_WEBRTC):
	$(MAKE) -C $(TACKY_ABS) webrtc-macos
else
$(MACOS_WEBRTC):
	@echo "$@ is missing. bundle-macos links a libtacky checkout beside this one"; \
	 echo "(../libtacky, or TACKY_ROOT=): make dist there, and it builds the dylib itself."; \
	 exit 1
endif

# The Dock's icon. macOS 26 draws an app
# without an asset-catalog icon shrunk on a grey tile, and the round
# icons/icon.png is not one; anotherim-swift's square AppIcon is. So the Mac
# bundle carries an Icon Composer icon, icons/AppIcon.icon (the slate fill
# and the figure, cut from anotherim-swift's art by tools/macos-icon-glyph.py),
# compiled by actool into icons/macos/Assets.car (CFBundleIconName, in
# Info.plist) and AppIcon.icns (older macOS); tauri.macos.conf.json copies
# both. The output is committed, since actool needs a full Xcode (26 or
# later), not the Command Line Tools; this goal remakes it after the icon
# changes.
## icon-macos: recompile icons/AppIcon.icon into icons/macos/ (Xcode's actool, on macOS)
# Absolute paths: actool's daemon (ibtoold) reads relative ones against its
# own working directory, which is whichever one first started it.
MACOS_ICON_OUT = $(abspath $(TAURI)/icons/macos)
icon-macos:
	rm -rf $(MACOS_ICON_OUT)/.actool && mkdir -p $(MACOS_ICON_OUT)/.actool
	xcrun actool $(abspath $(TAURI)/icons/AppIcon.icon) --compile $(MACOS_ICON_OUT)/.actool --platform macosx \
	    --minimum-deployment-target 11.0 --app-icon AppIcon \
	    --output-partial-info-plist $(MACOS_ICON_OUT)/.actool/partial.plist --output-format human-readable-text
	mv $(MACOS_ICON_OUT)/.actool/Assets.car $(MACOS_ICON_OUT)/.actool/AppIcon.icns $(MACOS_ICON_OUT)/
	rm -rf $(MACOS_ICON_OUT)/.actool
else
bundle-macos icon-macos:
	@echo "$@ runs on macOS only (the macOS SDK and codesign, Xcode's actool)."; exit 1
endif

# The window loads ui/dist and the shell links the archive, so say which is
# missing rather than failing later with something less obvious.
ifneq ($(filter libtacky,$(TACKY)),libtacky)
$(LIBTACKY):
	@echo "$@ is missing. Build the backend (its docs/building.md, \"Building\"):"; \
	 echo "    make -C $(TACKY)        # dist/libtacky.a"; \
	 echo "A checkout elsewhere is named with \$$TACKY_ROOT (or TACKY=); this one resolved $(TACKY)."; \
	 exit 1
else
$(LIBTACKY): libtacky
endif
# (the nested case: $(LIBTACKY) is $(ROOT_LIBTACKY), which `libtacky` makes)

## clean: drop build output, keep dependencies
clean: web-clean
	rm -rf $(UI)/dist
	$(CARGO) clean --manifest-path $(TAURI)/Cargo.toml
	$(WORKER_MAKE) clean

## distclean: also drop node_modules and the wasm build tree
distclean: clean
	rm -rf $(UI)/node_modules build
	$(WORKER_MAKE) distclean

endif # DELEGATE: the rules above run in the container (or with HOST=1)
