# anotherim-js — the web client and the Tauri desktop shell.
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

# Which product: `plain` (a Jabber ID and a password) or `eesti` (that, plus
# the state sign-in through the SSO broker, the Eesti welcome screen, the
# profile screen and the contacts-first gate) -- anotherim-qt's
# ANOTHER_QT_ESTONIAN, as one variable for every target that builds the UI or
# bundles the app. docs/eesti-edition.md has the rest.
#
#     make build EDITION=eesti       make web EDITION=eesti
#     make bundle EDITION=eesti      make bundle-macos EDITION=eesti
#
# The UI reads it as VITE_EDITION; SSO_BROKER_URL, SSO_CLIENT_ID and
# SSO_WEBSOCKET_URL, when set, are passed on the same way (VITE_SSO_*). The
# desktop product is the base Tauri config with src-tauri/tauri.eesti.conf.json
# merged over it: its own name, identifier, binary and D-Bus service, so the
# two install side by side.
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
ifeq ($(EDITION),eesti)
TAURI_OVERLAY := tauri.eesti.conf.json
# `tauri build --config` for the bundles; TAURI_CONFIG for `cargo run`, which
# tauri-build reads the same way when it generates the app's context.
TAURI_CONFIG_ARG := --config $(TAURI_OVERLAY)
TAURI_CONFIG_ENV := TAURI_CONFIG="$$(cat $(TAURI)/$(TAURI_OVERLAY))"
endif

# another-tacky, for libtacky.a. Beside this checkout by default, as both other
# clients resolve it (PROJECT.md §10.20); $TACKY_ROOT overrides.
TACKY ?= ../another-tacky

.PHONY: help ui-install dev build check test test-ui test-shell test-embed test-worker \
        worker worker-host worker-serve web web-serve web-smoke webkit-smoke web-clean \
        app app-release bundle bundle-appimage bundle-windows bundle-macos clean distclean

help:
	@grep -hE '^## ' $(MAKEFILE_LIST) | sed 's/^## //'

## ui-install: install the UI's dependencies (once)
ui-install:
	cd $(UI) && $(NPM) install --no-audit --no-fund

## dev: vite dev server against the in-page mock backend
dev:
	cd $(UI) && $(UIENV) $(NPM) run dev

## build: type-check and build the UI into ui/dist
build:
	cd $(UI) && $(UIENV) $(NPM) run build

## check: tsc --noEmit over the UI
check:
	cd $(UI) && $(NPM) run check

## test: every test — the UI's, the Tauri shell's, and the wasm spike's
test: test-ui test-shell test-embed test-worker

## test-ui: the UI's own tests (protocol, framing, components, a full boot)
test-ui:
	cd $(UI) && $(NPM) test

## test-shell: the shell's plain-std modules (the SSO loopback), no libtacky needed
# rustc rather than `cargo test --lib`: every test binary of the crate links
# libtacky.a, and the shell's own logic should not wait on the backend archive
# (or on its Rust std matching this toolchain's) to be tested.
test-shell:
	mkdir -p $(TAURI)/target
	rustc --edition 2024 --test $(TAURI)/src/loopback.rs -o $(TAURI)/target/loopback-test
	$(TAURI)/target/loopback-test

## test-embed: boot a real Tcl interpreter out of libtacky.a and speak to it
test-embed: $(TACKY)/dist/libtacky.a
	$(CARGO) test --manifest-path $(TAURI)/Cargo.toml --test embed -- --test-threads=1

## worker: build Tcl 9 under Emscripten (needs emcc)
worker:
	$(MAKE) -C $(WORKER) spike

## worker-host: the backend itself, as wasm — Tacky behind a postMessage pipe
worker-host:
	$(MAKE) -C $(WORKER) host

## test-worker: the stage-5 event-loop spike, under node
test-worker:
	$(MAKE) -C $(WORKER) test

## worker-serve: the same spike in a real Web Worker, in a browser
worker-serve:
	$(MAKE) -C $(WORKER) serve

# ---------------------------------------------------------------------------
# The web client: the UI and the wasm backend, ready for any static server.

## web: build everything a static server needs, into dist/web
web: worker-host
	cd $(UI) && $(UIENV) VITE_BACKEND=worker $(NPM) run build -- --outDir ../$(WEBDIST) --emptyOutDir
	mkdir -p $(WEBDIST)/tacky
	cp $(WORKER)/web/tacky-worker.js $(WORKER)/build/tacky.mjs \
	   $(WORKER)/build/tacky.wasm $(WORKER)/build/tacky.data $(WEBDIST)/tacky/
	@echo
	@echo "dist/web is ready. It is a plain static tree:"
	@echo "    make web-serve            # or point any static server at it"
	@echo "It runs the wasm backend; ?backend=mock falls back to the in-page one."

## web-serve: build dist/web and serve it on localhost (WEBPORT=8000)
web-serve: web
	$(PYTHON) tools/serve.py $(WEBDIST) $(WEBPORT)

## web-smoke: load dist/web in a headless browser and check the backend answers
web-smoke: web
	CHROME=$(CHROME) $(NODE) tools/smoke-web.mjs $(WEBDIST)

## webkit-smoke: render ui/dist in WebKitGTK (the Tauri engine) and check the layout
webkit-smoke: build
	$(PYTHON) tools/smoke-webkit.py $(if $(SHOTS),--shots $(SHOTS)) --edition $(EDITION) ui/dist

## web-clean: drop dist/web
web-clean:
	rm -rf $(WEBDIST)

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
# toolchain alone; ../docker/README.md says what each image is.

## bundle-appimage: the desktop app as a portable AppImage, built in a container
bundle-appimage:
	$(DOCKER_RUN) tauri docker/in-image-tauri-appimage.sh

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
# * rtc-mv builds receive-only on Apple until an AVFoundation camera exists:
#   the branch that says so (rtc-mv `macos-ninja-make`) is not on its master
#   yet, and until it is, `make -C ../another-tacky lib` fails at rtc-mv.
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

# The window loads ui/dist and the shell links the archive, so say which is
# missing rather than failing later with something less obvious.
$(TACKY)/dist/libtacky.a:
	@echo "$@ is missing. Build the backend beside this checkout:"; \
	 echo "    make -C $(TACKY) lib"; \
	 echo "A checkout elsewhere is named with \$$TACKY_ROOT."; \
	 exit 1

## clean: drop build output, keep dependencies
clean: web-clean
	rm -rf $(UI)/dist
	$(CARGO) clean --manifest-path $(TAURI)/Cargo.toml
	$(MAKE) -C $(WORKER) clean

## distclean: also drop node_modules and the wasm build tree
distclean: clean
	rm -rf $(UI)/node_modules
	$(MAKE) -C $(WORKER) distclean
