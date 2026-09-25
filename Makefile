# another-im-js — the web client and the Tauri desktop shell.
#
# npm is not on PATH on every machine that has node (Debian ships npm's sources
# under /usr/share/nodejs without the wrapper), so it is addressed through node.
# Override NPM if yours is on PATH.
NPM    ?= node /usr/share/nodejs/npm/bin/npm-cli.js
CARGO  ?= cargo
PYTHON ?= python3
NODE   ?= node
CHROME ?= chromium

# The workspace's container runner (../docker/run.sh), which builds the pinned
# image a profile names and runs a command in it with the whole workspace
# mounted at /src. The whole workspace and not just this checkout: libtacky.a
# is assembled from several siblings.
DOCKER_RUN ?= cd .. && docker/run.sh
UI     := ui
TAURI  := src-tauri
WORKER := worker

# What a static server needs. The backend is copied in *after* vite has run,
# not staged under `ui/public` where vite would find it: `public/` is copied
# verbatim into every build, so the desktop bundle would carry a 15MB wasm
# backend it never loads.
WEBDIST  := dist/web
WEBPORT  ?= 8000

# Two products out of one tree, chosen by target -- another-im-qt's
# ANOTHER_QT_ESTONIAN, which its build.mk turns into `another-im-qt` and
# `another-im-eesti`. Every target below builds the plain client (a Jabber ID
# and a password); the same name with `-eesti` builds the Estonian edition
# (the state sign-in through the SSO broker as the only way in, the Eesti
# welcome screen, the profile screen and the contacts-first gate;
# docs/eesti-edition.md). Nothing builds the Estonian edition unless asked:
#
#     make build-eesti        make web-eesti         make dev-eesti
#     make app-eesti          make bundle-eesti      make bundle-macos-eesti
#     make webkit-smoke-eesti make web-tar-eesti
#
# The two editions keep apart on disk -- ui/dist and ui/dist-eesti, dist/web
# and dist/web-eesti -- so one can be built after the other without a clean.
# EDITION is the switch the -eesti targets set for the recursive make; the UI
# reads it as VITE_EDITION (ui/src/edition.ts). SSO_BROKER_URL, SSO_CLIENT_ID
# and SSO_WEBSOCKET_URL, when set, are passed on the same way (VITE_SSO_*), and
# AUTH_PASSWORD, AUTH_MODERN and AUTH_SSO choose the ways in (below).
# The desktop product is the base Tauri config with src-tauri/tauri.eesti.conf.json
# merged over it: its own name, identifier, binary, UI tree and D-Bus service,
# so the two install side by side.
EDITION ?= plain
ifeq ($(filter $(EDITION),plain eesti),)
$(error EDITION must be plain or eesti, not "$(EDITION)")
endif
UIENV := VITE_EDITION=$(EDITION)
ifneq ($(SSO_BROKER_URL),)
UIENV += VITE_SSO_BROKER_URL=$(SSO_BROKER_URL)
endif
ifneq ($(SSO_CLIENT_ID),)
UIENV += VITE_SSO_CLIENT_ID=$(SSO_CLIENT_ID)
endif
ifneq ($(SSO_WEBSOCKET_URL),)
UIENV += VITE_SSO_WEBSOCKET_URL=$(SSO_WEBSOCKET_URL)
endif
# Which ways in the build offers, each 1 or 0 and otherwise the edition's
# default (plain: a password and a device-link code; eesti: the state sign-in
# alone) -- ui/src/edition.ts, another-im-qt's ANOTHER_QT_AUTH_*:
#     make build AUTH_SSO=1                    # the plain client with the state sign-in beside the form
#     make build-eesti AUTH_PASSWORD=1         # the Estonian edition with the Jabber ID form folded back in
ifneq ($(AUTH_PASSWORD),)
UIENV += VITE_AUTH_PASSWORD=$(AUTH_PASSWORD)
endif
ifneq ($(AUTH_MODERN),)
UIENV += VITE_AUTH_MODERN=$(AUTH_MODERN)
endif
ifneq ($(AUTH_SSO),)
UIENV += VITE_AUTH_SSO=$(AUTH_SSO)
endif
# AUTH_SOURCES: the sign-in buttons of the welcome screen, a comma list of
# `xmpp` (Log in with Jabber, Create an account) and `sso` (Log in with SSO
# broker, the build's SSO_BROKER_URL by default and changeable on the
# screen); both when unset. MODULES: the optional feature areas, a comma
# list out of calls, wallet, transports, webxdc, threads, muc3, secret,
# stickers, backup, lock, eesti; all when unset. A module that is off is not
# in the bundle (ui/src/views/features.ts). Both reach vite as VITE_*
# (ui/src/edition.ts, ui/vite.config.ts), the same knobs another-im-qt's
# CMake takes as ANOTHER_QT_AUTH_SOURCES and ANOTHER_QT_MODULES:
#     make build AUTH_SOURCES=xmpp,sso MODULES=calls,muc3,backup
ifneq ($(AUTH_SOURCES),)
UIENV += VITE_AUTH_SOURCES=$(AUTH_SOURCES)
endif
ifneq ($(MODULES),)
UIENV += VITE_MODULES=$(MODULES)
endif
# Where each edition's UI lands, relative to ui/ (vite's --outDir) and to here.
UIDIST_NAME := dist
ifeq ($(EDITION),eesti)
UIDIST_NAME := dist-eesti
WEBDIST     := dist/web-eesti
TAURI_OVERLAY := tauri.eesti.conf.json
# `tauri build --config` for the bundles; TAURI_CONFIG for `cargo run`, which
# tauri-build reads the same way when it generates the app's context.
TAURI_CONFIG_ARG := --config $(TAURI_OVERLAY)
TAURI_CONFIG_ENV := TAURI_CONFIG="$$(cat $(TAURI)/$(TAURI_OVERLAY))"
endif
UIDIST := $(UI)/$(UIDIST_NAME)
# The recursive make behind every -eesti target: the Estonian product is a
# universal build with the state's broker and the broker sign-in as its one
# button (AUTH_SOURCES=sso unless the caller names the sources); nothing
# else depends on EDITION=eesti (the profile screen and the contacts-first
# gate read it).
EESTI_MAKE = $(MAKE) EDITION=eesti AUTH_SOURCES=$(or $(AUTH_SOURCES),sso)

# another-tacky, the backend: its script tree and crates are what the worker
# compiles to wasm, and its dist/libtacky.a is what the Tauri shell links.
# Three places, the first that fits wins -- the rule another-tacky's own
# Makefile has for another-rtc (its README.md, "From this clone"):
#
#   TACKY_ROOT=<dir>   a checkout anywhere: the Flatpak manifest's /app/lib/tacky
#                      (src-tauri/build.rs reads the same name); TACKY= on the
#                      command line says the same thing
#   ../another-tacky   beside this checkout -- the superproject's layout, and
#                      how the two other clients resolve it (ROBOTS.md §10.20)
#   ./another-tacky    the nested submodule of a clone of this repository alone.
#                      `update = none` in .gitmodules keeps a recursive clone
#                      from fetching a second copy under the superproject;
#                      `make deps` fetches it when nothing else resolves.
#
# The worker's Makefile resolves the same three from its own directory, and is
# told this one's answer besides (WORKER_MAKE), so the two never disagree.
ifneq ($(TACKY_ROOT),)
TACKY ?= $(TACKY_ROOT)
else ifneq ($(wildcard ../another-tacky/Makefile),)
TACKY ?= ../another-tacky
else
TACKY ?= another-tacky
endif
WORKER_MAKE = $(MAKE) -C $(WORKER) TACKY=$(abspath $(TACKY))

# The UI's node modules, as a file the targets that need them can depend on,
# so `make` from a fresh clone installs them once and a later `make` does not
# run npm at all. `ui-install` is the same thing by name.
UI_MODULES := $(UI)/node_modules/.installed

.PHONY: help all deps tacky-checkout ui-install dev build check i18n-extract i18n-check \
        test test-ui test-shell test-embed test-embed-if-built test-worker \
        worker worker-host worker-serve web web-serve web-smoke webkit-smoke web-clean web-tar \
        app app-release bundle bundle-appimage bundle-android bundle-windows bundle-macos clean distclean \
        dev-eesti build-eesti web-eesti web-serve-eesti webkit-smoke-eesti web-tar-eesti \
        app-eesti app-release-eesti bundle-eesti bundle-windows-eesti bundle-macos-eesti

# `make` alone is the browser client (README.md, "From this clone"); `make
# help` lists the rest.
.DEFAULT_GOAL := all

help:
	@grep -hE '^## ' $(MAKEFILE_LIST) | sed 's/^## //'

## all: the browser client, dist/web (the default)
all: web

## deps: what a build needs and the clone did not bring -- the nested
##   another-tacky when nothing else resolves it, the Tcl, tcllib and LibreSSL
##   source tarballs (fetched through another-tacky's own make, so the pins are
##   its), and the UI's node modules. The one target that touches the network;
##   it checks the toolchain first (emcc, node, a Rust with the wasm target).
deps: tacky-checkout $(UI_MODULES)
	$(WORKER_MAKE) deps

# The nested submodule, fetched only when nothing else resolves TACKY: under
# the superproject the same repository sits beside this one, and a checkout
# named by TACKY_ROOT or TACKY is the caller's. another-tacky's own nested
# another-rtc (the a/v stack, `update = none` there too) is not fetched: the
# wasm backend does not carry calls' media, and `make app` says how to get it
# when libtacky.a is wanted (another-tacky/README.md).
tacky-checkout:
	@if [ ! -f $(TACKY)/Makefile ]; then \
	    if [ "$(TACKY)" = another-tacky ]; then \
	        echo "==> fetching the nested another-tacky (nothing beside this checkout resolves it)"; \
	        git submodule update --init --checkout another-tacky && \
	        git -C another-tacky submodule update --init --recursive; \
	    else \
	        echo "$(TACKY) is not an another-tacky checkout (no Makefile there)."; exit 1; \
	    fi; \
	fi

## ui-install: install the UI's dependencies (once; `make` does it too)
ui-install: $(UI_MODULES)

$(UI_MODULES): $(UI)/package.json $(UI)/package-lock.json
	cd $(UI) && $(NPM) install --no-audit --no-fund
	touch $@

## dev: vite dev server against the in-page mock backend
dev: $(UI_MODULES)
	cd $(UI) && $(UIENV) $(NPM) run dev

## build: type-check and build the UI into ui/dist
build: $(UI_MODULES)
	cd $(UI) && $(UIENV) $(NPM) run build -- --outDir $(UIDIST_NAME)

## check: tsc --noEmit over the UI, then the language catalogues (i18n-check)
check: i18n-check $(UI_MODULES)
	cd $(UI) && $(NPM) run check

# The language packs (ui/src/i18n, docs/i18n.md). The extractor reads every
# t('...') and tn('...', '...', n) in ui/src and rewrites en.json from them;
# the check runs it read-only and fails when en.json is stale, a t() takes a
# non-literal argument or a translation names a placeholder the source has
# not. Missing translations are counted, not failed: `--strict` fails on
# them, for the day the catalogues are filled.
## i18n-extract: rewrite ui/src/i18n/en.json from the sources; report the other catalogues
i18n-extract:
	$(NODE) tools/i18n-extract.mjs

## i18n-check: the same, read-only; fails on a stale en.json or an untranslatable call (STRICT=1: on missing translations too)
i18n-check:
	$(NODE) tools/i18n-extract.mjs --check $(if $(STRICT),--strict)

## test: every test this clone can run -- the UI's, the Tauri shell's, the wasm
##   worker's, and the embed test when $(TACKY)/dist/libtacky.a has been built
test: test-ui test-shell test-worker test-embed-if-built

## test-ui: the UI's own tests (protocol, framing, components, a full boot)
test-ui: $(UI_MODULES)
	cd $(UI) && $(NPM) test

# The embed test wants the archive, which is another-tacky's whole build (its
# `make`; the a/v stack included). A clone that only builds the browser client
# has no reason to make it, so `test` runs the embed test when the archive is
# there and says so when it is not; `make test-embed` insists.
test-embed-if-built:
	@if [ -f $(TACKY)/dist/libtacky.a ]; then $(MAKE) test-embed; else \
	    echo "test-embed: skipped, $(TACKY)/dist/libtacky.a is not built (make -C $(TACKY), then make test-embed)"; fi

## test-shell: the shell's plain-std modules (the SSO loopback), no libtacky needed
# rustc rather than `cargo test --lib`, which runs the same tests: every cargo
# test binary of the crate links libtacky.a, and the shell's own logic should
# not wait on the backend archive being built to be tested.
test-shell:
	mkdir -p $(TAURI)/target
	rustc --edition 2024 --test $(TAURI)/src/loopback.rs -o $(TAURI)/target/loopback-test
	$(TAURI)/target/loopback-test

## test-embed: boot a real Tcl interpreter out of libtacky.a and speak to it
test-embed: $(TACKY)/dist/libtacky.a
	$(CARGO) test --manifest-path $(TAURI)/Cargo.toml --test embed -- --test-threads=1

## worker: the stage-5 spike, Tcl 9 under Emscripten alone (needs emcc; `web` builds the real worker)
worker:
	$(WORKER_MAKE) spike

## worker-host: the backend itself, as wasm — Tacky behind a postMessage pipe
worker-host:
	$(WORKER_MAKE) host

## test-worker: the five worker suites (spike, boot, omemo, connect, host), under node
test-worker:
	$(WORKER_MAKE) test

## worker-serve: the same spike in a real Web Worker, in a browser
worker-serve:
	$(WORKER_MAKE) serve

# ---------------------------------------------------------------------------
# The web client: the UI and the wasm backend, ready for any static server.

## web: build everything a static server needs, into dist/web
web: worker-host $(UI_MODULES)
	cd $(UI) && $(UIENV) VITE_BACKEND=worker $(NPM) run build -- --outDir ../$(WEBDIST) --emptyOutDir
	mkdir -p $(WEBDIST)/tacky
	cp $(WORKER)/web/tacky-worker.js $(WORKER)/build/tacky.mjs \
	   $(WORKER)/build/tacky.wasm $(WORKER)/build/tacky.data $(WEBDIST)/tacky/
	@echo
	@echo "$(WEBDIST) is ready. It is a plain static tree:"
	@echo "    make web-serve$(if $(filter eesti,$(EDITION)),-eesti)            # or point any static server at it"
	@echo "It runs the wasm backend; ?backend=mock falls back to the in-page one."

## web-serve: build dist/web and serve it on localhost (WEBPORT=8000)
web-serve: web
	$(PYTHON) tools/serve.py $(WEBDIST) $(WEBPORT)

## web-smoke: load dist/web in a headless browser and check the backend answers
web-smoke: web
	CHROME=$(CHROME) $(NODE) tools/smoke-web.mjs $(WEBDIST)

## webkit-smoke: render ui/dist in WebKitGTK (the Tauri engine) and check the layout (SMOKE_LANG=uk: in that language pack)
webkit-smoke: build
	$(PYTHON) tools/smoke-webkit.py $(if $(SHOTS),--shots $(SHOTS)) $(if $(SMOKE_LANG),--lang $(SMOKE_LANG)) --edition $(EDITION) $(UIDIST)

## web-clean: drop dist/web
web-clean:
	rm -rf $(WEBDIST)

# The web client as one file for a release page: dist/web under the product's
# versioned name, dated by the checkout's commit and owned by nobody, so one
# commit gives one archive (sw.js reads the same SOURCE_DATE_EPOCH). The
# version is the UI package's; the shell's tauri.conf.json carries the same.
WEB_VERSION = $(shell $(NODE) -p "require('./$(UI)/package.json').version")
WEB_SDE     = $(shell git log -1 --format=%ct)
WEBNAME     = another-im-web$(if $(filter eesti,$(EDITION)),-eesti)
WEBTAR      = dist/$(WEBNAME)-$(WEB_VERSION).tar.gz

## web-tar: dist/web as dist/another-im-web-<version>.tar.gz (builds it first)
web-tar:
	test -f $(WEBDIST)/index.html || SOURCE_DATE_EPOCH=$(WEB_SDE) $(MAKE) web
	rm -f $(WEBTAR)
	tar --sort=name --mtime="@$(WEB_SDE)" --owner=0 --group=0 --numeric-owner \
	    --transform 's,^$(notdir $(WEBDIST)),$(WEBNAME)-$(WEB_VERSION),' \
	    -C dist -cf - $(notdir $(WEBDIST)) | gzip -n > $(WEBTAR)
	sha256sum $(WEBTAR)

## app: build the UI, then run the desktop window (debug)
app: build
	$(TAURI_CONFIG_ENV) $(CARGO) run --manifest-path $(TAURI)/Cargo.toml --features desktop

## app-release: the same, optimised
app-release: build
	$(TAURI_CONFIG_ENV) $(CARGO) run --manifest-path $(TAURI)/Cargo.toml --features desktop --release

## bundle: a .deb and an AppImage on this machine (needs the tauri CLI)
bundle: build
	cd $(TAURI) && $(CARGO) tauri build $(TAURI_CONFIG_ARG)

# ---------------------------------------------------------------------------
# Containerised builds, in the workspace's own pinned images (../docker). They
# need nothing on this machine but docker or podman, and leave the host
# toolchain alone; ../DEPLOY.md says what each image is.

## bundle-appimage: the desktop app as a portable AppImage, built in a container
bundle-appimage:
	$(DOCKER_RUN) tauri docker/in-image-tauri-appimage.sh

## bundle-android: the same app as an Android apk (arm64-v8a, API 30), built in
## the tauri-android container over android.mk's libtacky-android.a. Signed
## with the project key when ANOTHER_QT_ANDROID_KEYSTORE / _KEY_ALIAS /
## _KEYSTORE_PASS are set (another-im-qt/release.env has them; the keystore
## is mounted read-only, as another-im-qt/docker/android.sh mounts it).
bundle-android:
	@if [ -n "$$ANOTHER_QT_ANDROID_KEYSTORE" ]; then \
	    ks=$$(cd "$$(dirname "$$ANOTHER_QT_ANDROID_KEYSTORE")" && pwd)/$$(basename "$$ANOTHER_QT_ANDROID_KEYSTORE"); \
	    export ANOTHER_IM_RUN_MOUNTS="$$ks:/keystore:ro" ANOTHER_QT_ANDROID_KEYSTORE=/keystore; \
	    $(DOCKER_RUN) tauri-android docker/in-image-tauri-android.sh; \
	else \
	    $(DOCKER_RUN) tauri-android docker/in-image-tauri-android.sh; \
	fi

# Windows, and why there is no container for it.
#
# The shell links another-tacky's libtacky.a, whose Windows build is MinGW --
# so the executable has to be Rust's `x86_64-pc-windows-gnu`, the only target
# with a matching ABI. `cargo-xwin`, the usual way to cross-build Windows from
# Linux, produces MSVC objects, which will not link against a MinGW archive:
# the two disagree about C++ runtimes, exception tables and the CRT.
#
# windows-gnu itself is not the blocker -- Rust builds it and ../docker/common
# already carries the MinGW toolchain and wine. Tauri is: upstream supports
# neither cross-compilation nor the gnu ABI, and its NSIS bundler expects a
# Windows host. Both could be worked through, and neither has been, so this
# target does the one honest thing available and builds on Windows.
#
# The web client has no such problem and runs on Windows today: `make web`
# produces a static tree that any browser opens.
## bundle-windows: the desktop app as a Windows exe — only ON Windows, see the Makefile
bundle-windows:
	@if [ "$$OS" != "Windows_NT" ]; then \
	    echo "bundle-windows must run on Windows."; \
	    echo "The shell links another-tacky's MinGW libtacky.a, so the binary needs"; \
	    echo "Rust's x86_64-pc-windows-gnu; cargo-xwin gives MSVC, which cannot link"; \
	    echo "against it, and Tauri supports neither cross-compiling nor the gnu ABI."; \
	    echo "See the comment above this target."; \
	    echo; \
	    echo "For Windows users today: 'make web' builds a static tree any browser opens."; \
	    exit 1; \
	fi
	$(MAKE) build
	cd $(TAURI) && $(CARGO) tauri build $(TAURI_CONFIG_ARG) --features desktop --bundles nsis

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
# * src/http.rs -- uploads and attachments from the shell, not the page, so
#   no upload server has to send CORS headers for tauri://localhost (the
#   other half of what did not work);
# * rtc-mv builds receive-only on Apple until an AVFoundation camera exists
#   (rtc-mv 7e6e2f1, pinned by another-rtc): it used to name a camera file
#   that was never written, which failed the whole a/v build there.
#
# MACOS_TARGET is aarch64-apple-darwin (Apple silicon) or x86_64-apple-darwin;
# a universal binary needs libtacky.a for both, which another-tacky does not
# build yet.
MACOS_TARGET ?= aarch64-apple-darwin

## bundle-macos: the desktop app as .app and .dmg — only ON macOS, see the Makefile
bundle-macos:
	@if [ "$$(uname -s)" != "Darwin" ]; then \
	    echo "bundle-macos must run on macOS (Xcode's SDK and codesign)."; \
	    echo "Everything else it needs is in the tree; see the comment above this target."; \
	    exit 1; \
	fi
	$(MAKE) build
	cd $(TAURI) && $(CARGO) tauri build $(TAURI_CONFIG_ARG) --features desktop --target $(MACOS_TARGET) --bundles app,dmg

# ---------------------------------------------------------------------------
# The Estonian edition: the same targets, EDITION=eesti set for a recursive
# make, so nothing above builds it unless one of these is named.

## build-eesti: the Estonian edition's UI into ui/dist-eesti
build-eesti:
	$(EESTI_MAKE) build

## dev-eesti: the vite dev server as the Estonian edition, with the stand-in SSO broker
dev-eesti:
	$(EESTI_MAKE) dev

## web-eesti: the Estonian web client, into dist/web-eesti
web-eesti:
	$(EESTI_MAKE) web

## web-serve-eesti: build dist/web-eesti and serve it on localhost (WEBPORT=8000)
web-serve-eesti:
	$(EESTI_MAKE) web-serve

## web-tar-eesti: dist/web-eesti as dist/another-im-web-eesti-<version>.tar.gz
web-tar-eesti:
	$(EESTI_MAKE) web-tar

## webkit-smoke-eesti: the Estonian edition's screens in WebKitGTK
webkit-smoke-eesti:
	$(EESTI_MAKE) webkit-smoke

## app-eesti: the Estonian desktop window (debug), product "another.im eesti"
app-eesti:
	$(EESTI_MAKE) app

## app-release-eesti: the same, optimised
app-release-eesti:
	$(EESTI_MAKE) app-release

## bundle-eesti: the Estonian desktop app as .deb and AppImage on this machine
bundle-eesti:
	$(EESTI_MAKE) bundle

## bundle-windows-eesti: the Estonian desktop app on Windows (see bundle-windows)
bundle-windows-eesti:
	$(EESTI_MAKE) bundle-windows

## bundle-macos-eesti: the Estonian desktop app on macOS (see bundle-macos)
bundle-macos-eesti:
	$(EESTI_MAKE) bundle-macos

# The window loads ui/dist and the shell links the archive, so say which is
# missing rather than failing later with something less obvious.
$(TACKY)/dist/libtacky.a:
	@echo "$@ is missing. Build the backend (another-tacky/README.md, \"From this clone\"):"; \
	 echo "    make -C $(TACKY)        # dist/libtacky.a; the a/v stack needs its nested another-rtc fetched first"; \
	 echo "A checkout elsewhere is named with \$$TACKY_ROOT (or TACKY=); this one resolved $(TACKY)."; \
	 exit 1

## clean: drop build output of both editions, keep dependencies
clean: web-clean
	rm -rf $(UI)/dist $(UI)/dist-eesti dist/web-eesti
	$(CARGO) clean --manifest-path $(TAURI)/Cargo.toml
	$(WORKER_MAKE) clean

## distclean: also drop node_modules and the wasm build tree
distclean: clean
	rm -rf $(UI)/node_modules
	$(WORKER_MAKE) distclean
