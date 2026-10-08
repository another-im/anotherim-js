# The browser backend: Tcl 9 under Emscripten.
#
# Stage 5 of the plan in ../README.md, and the one part of it that was a real
# unknown -- Tacky is event-loop driven and `tackyd-json.tcl` ends in
# `vwait forever`, but a browser thread cannot block. `make spike` answers that
# question and `make test` proves the answer.
#
# Nothing here writes into libtacky: the backend for wasm is its own
# platforms/wasm.mk (BACKEND_MAKE below), told to build under build/.

EMCC     ?= emcc
NODE     ?= node
# The connection suite needs a global WebSocket, which node turned on by
# default in 22; 20 (Debian stable's) has it behind a flag, since 20.10.
NODE_FLAGS ?= $(shell $(NODE) -e 'process.stdout.write(+process.versions.node.split(".")[0] < 22 ? "--experimental-websocket" : "")')
PYTHON   ?= python3
# The host cargo that builds the connection test's fake peer (and the wasm
# cargo's fallback, WASM_CARGO below).
CARGO    ?= cargo
PORT     ?= 8099

# libtacky: the Tcl C extensions, the C ABI (tacky-core's ffi module) and the ratchet live
# inside it since 2026-09-24 (the crates tacky-core, tacky-keyring,
# tacky-crypto and tacky-omemo at its root, each its own Cargo workspace since
# v1.0.0-alpha7). Resolved as the root Makefile resolves it, from
# this directory: TACKY_ROOT, else the checkout beside this repository
# (../libtacky, or ../another-tacky in the superproject's layout), else this
# repository's nested submodule, ../libtacky.
# The root Makefile passes its own answer down, so the two agree. The sibling
# is tried before the nested submodule on purpose: the submodule is a pin,
# and in the superproject's layout it may lag the checkout beside us.
ifneq ($(TACKY_ROOT),)
TACKY    ?= $(TACKY_ROOT)
else ifneq ($(wildcard ../../libtacky/Makefile),)
TACKY    ?= ../../libtacky
else ifneq ($(wildcard ../../another-tacky/Makefile),)
TACKY    ?= ../../another-tacky
else
TACKY    ?= ../libtacky
endif
# The backend for wasm is the backend's own make since 2026-09-29:
# libtacky/platforms/wasm.mk compiles Tcl 9, our packages (the core,
# omemo and crypto extensions and the sqlite3 package without the codec), the
# Rust tacky-omemo and tacky-crypto, the Emscripten notifier and the Rust core
# with its browser stream, and stages the interpreter's filesystem (Tcl's
# library, the tcllib modules, tacky/ and bin/tacky-embed.tcl), all into one directory,
# BACKEND_WASM (that file's WASM_OUT; its header lists the layout). This
# Makefile compiles only what is the client's -- the three entry points in
# src/, the stand-in packages in tcl/stubs, js/ -- and links. Before, it
# built every one of those from the backend's sources itself, with the pins,
# flags and source lists repeated here.
#
# Where the backend's make builds: BACKEND_WASM for what it hands over,
# BACKEND_BUILD for its objects, both under build/ so the checkout TACKY
# names is only read. The source tarballs are the ones the native build
# fetched when it did (DEPS is tcl.mk's DEPSDIR, LIBRESSL_DIR deps.mk's
# LIBRESSL_BUILD, SQLCIPHER_DIR its SQLCIPHER_BUILD), fetched through that
# make by checksum when nothing did.
DEPS          ?= $(TACKY)/_build/deps
LIBRESSL_DIR  ?= $(TACKY)/_build/libressl
SQLCIPHER_DIR ?= $(TACKY)/_build/sqlcipher
BUILD         := build
BACKEND_WASM  ?= $(abspath $(BUILD)/backend)
BACKEND_BUILD ?= $(abspath $(BUILD)/backend-build)

# The Rust half may come from a Rust other than the host's: a distribution
# rustc has no wasm32-unknown-emscripten std, so the build images carry a
# rustup toolchain beside it and name it in the environment
# (ANOTHER_IM_WASM_CARGO, ANOTHER_IM_WASM_RUSTC; docker/linux.Dockerfile in
# the superproject says why both); WASM_TARGET_DIR is that compiler's own
# target tree. WASM_PROFILE=debug keeps debug assertions and overflow checks
# for development; what ships is release (the 2026-09-29 review, M4: this
# archive used to be built debug).
RUST_TGT        := wasm32-unknown-emscripten
WASM_CARGO      ?= $(if $(ANOTHER_IM_WASM_CARGO),$(ANOTHER_IM_WASM_CARGO),$(CARGO))
WASM_RUSTC      ?= $(ANOTHER_IM_WASM_RUSTC)
WASM_TARGET_DIR ?= $(if $(CARGO_TARGET_DIR),$(CARGO_TARGET_DIR)-wasm,$(BACKEND_BUILD)/target)
WASM_PROFILE    ?= release

BACKEND_MAKE = $(MAKE) -C $(TACKY) -f platforms/wasm.mk TACKY_DIR=$(abspath $(TACKY)) \
    WASM_OUT=$(BACKEND_WASM) WASM_BUILD=$(BACKEND_BUILD) \
    DEPSDIR=$(abspath $(DEPS)) LIBRESSL_BUILD=$(abspath $(LIBRESSL_DIR)) \
    SQLCIPHER_BUILD=$(abspath $(SQLCIPHER_DIR)) \
    WASM_CARGO=$(WASM_CARGO) $(if $(WASM_RUSTC),WASM_RUSTC=$(WASM_RUSTC)) \
    WASM_TARGET_DIR=$(abspath $(WASM_TARGET_DIR)) WASM_PROFILE=$(WASM_PROFILE)

# What the backend hands over (platforms/wasm.mk's header). Link order does
# not matter to wasm-ld.
BW_LIBS := $(BACKEND_WASM)/lib/libtacky-wasm.a $(BACKEND_WASM)/lib/libtacky_omemo.a \
           $(BACKEND_WASM)/lib/libtacky_crypto.a $(BACKEND_WASM)/lib/libtcl9.0.a \
           $(BACKEND_WASM)/lib/libtacky_core.a
BW_SPIKE_LIBS := $(BACKEND_WASM)/lib/libtacky-wasm.a $(BACKEND_WASM)/lib/libtcl9.0.a
BW_FS   := $(BACKEND_WASM)/fs/.stamp
BW_HDRS := $(BACKEND_WASM)/include/.stamp
BW_ALL  := $(BW_LIBS) $(BW_FS) $(BW_HDRS)

# The fake peer's manifest names the session crate by a path, and there are
# two layouts to name it in (the checkout beside this repository, or its
# nested submodule), so the manifest cargo builds is written into build/peer
# from peer/Cargo.toml with the path resolved absolute (peer-manifest below).
# Not a symlink: cargo checks a path dependency's workspace membership by
# canonical path, so a crate reached through one is "not a member", and
# `edition.workspace = true` is then inherited from the wrong root.
PEER_DIR := $(BUILD)/peer
PEER_BIN := $(if $(CARGO_TARGET_DIR),$(CARGO_TARGET_DIR),$(PEER_DIR)/target)/debug/fakepeer
RUST_SRCS := $(shell find $(TACKY)/tacky-core/src $(TACKY)/tacky-keyring/src -name '*.rs' 2>/dev/null) \
             $(TACKY)/tacky-core/Cargo.toml $(TACKY)/tacky-keyring/Cargo.toml

# The filesystem the interpreter sees: the backend's staged tree plus this
# client's stand-in packages (tcl/stubs/pkgIndex.tcl says what they are),
# preloaded into MEMFS.
FS       := $(BUILD)/fs
STUB_SRCS := $(shell find tcl -type f 2>/dev/null)

# Emscripten's cache, where its sysroot and its ports live (zlib, for Tcl).
# Debian's emscripten keeps a prebuilt sysroot under /usr/share, read-only
# and frozen (FROZEN_CACHE in its config), so `-sUSE_ZLIB=1` dies fetching
# the port into it; and a user's own cache elsewhere starts empty, which is
# the whole sysroot compiled again. So, unless the caller has set them (the
# superproject's build images set EM_CONFIG, and docker/in-image-linux.sh
# EM_CACHE), a cache that is not writable, or empty where a seed exists, is
# replaced by a copy under build/ seeded from the distribution's, and a
# frozen config by the same config thawed. Every rule that runs emcc waits
# on EM_READY, the stamps of whichever of the two was needed.
EM_SEED     ?= /usr/share/emscripten/cache
EM_DEB_CONF ?= /usr/share/emscripten/.emscripten
EM_READY    :=
ifeq ($(EM_CACHE),)
EM_CACHE_DEFAULT := $(shell em-config CACHE 2>/dev/null)
ifeq ($(shell [ -n "$(EM_CACHE_DEFAULT)" ] && [ -w "$(EM_CACHE_DEFAULT)" ] && { [ -e "$(EM_CACHE_DEFAULT)/sysroot_install.stamp" ] || [ ! -e "$(EM_SEED)/sysroot_install.stamp" ]; } && echo ok),)
export EM_CACHE := $(abspath $(BUILD)/.emcache)
EM_READY += $(BUILD)/.emcache/.seeded
endif
endif
ifeq ($(EM_CONFIG),)
ifneq ($(shell grep -qs '^FROZEN_CACHE *= *True' $(EM_DEB_CONF) && echo frozen),)
export EM_CONFIG := $(abspath $(BUILD)/emscripten.config)
EM_READY += $(BUILD)/emscripten.config
endif
endif

$(BUILD)/.emcache/.seeded:
	mkdir -p $(@D)
	if [ -e $(EM_SEED)/sysroot_install.stamp ]; then cp -a $(EM_SEED)/. $(@D)/; fi
	touch $@

$(BUILD)/emscripten.config: $(EM_DEB_CONF)
	mkdir -p $(@D)
	sed 's/^FROZEN_CACHE *=.*/FROZEN_CACHE = False/' $< > $@

# Asyncify is what lets `vwait` hand the thread back to JavaScript; see
# libtacky's tclemnotify/tclemnotify.c. Without it `emscripten_sleep` is
# a link error, which is the right failure -- a build that busy-waited would
# freeze the tab.
EMFLAGS := -O2 -fexceptions -sUSE_ZLIB=1

# Link-only. Kept apart from EMFLAGS because `emcc -c` rejects `--js-library`
# outright and merely warns about the -s settings, so one list for both is a
# wall of warnings with a hard error hiding in it.
#
#   ASYNCIFY      hands the thread back to JavaScript inside `vwait`
#   js/fsync.js   makes fsync synchronous again; see that file, it is not
#                 optional -- SQLite commits unwind the stack without it
#   js/pthread_stub.js  pthread_kill for Emscripten 3.1, which has no stub of
#                 its own in a threadless build; Tcl's select notifier names it
#   websocket.js  the JavaScript half of Emscripten's WebSocket API, which the
#                 stream core's browser driver (tacky-core/src/stream/browser)
#                 binds
#   js/opfsfs.js  the store's filesystem: files in the Origin Private File
#                 System, read and written in place through sync access
#                 handles (that file says how); OPFSFS is exported for the
#                 worker to mount it with (web/store.js)
#   idbfs.js      the IndexedDB-backed filesystem, the store's before OPFS
#                 and still the fallback in a browser without sync access
#                 handles; FS and IDBFS are exported for the worker to mount
#                 it with
#   STACK_SIZE    1 MiB for the one thread's C stack, against Emscripten's
#                 64 KiB default. The keyring's Argon2id (tacky-keyring; it
#                 was a debug-profile archive then) overran the default on
#                 its first block -- Emscripten puts the stack at the bottom
#                 of linear memory, so the overrun traps as "memory access
#                 out of bounds" rather than corrupting anything -- and a
#                 recursive Tcl evaluator deserves more than 64 KiB anyway.
#                 Not the Asyncify buffer (ASYNCIFY_STACK_SIZE), which holds
#                 the unwound frames and is a different number.
EMLDFLAGS := -sASYNCIFY -sASYNCIFY_STACK_SIZE=65536 -sSTACK_SIZE=1048576 \
           -sEXIT_RUNTIME=0 -sALLOW_MEMORY_GROWTH=1 \
           -sMODULARIZE=1 -sEXPORT_ES6=1 \
           -sEXPORTED_RUNTIME_METHODS=ccall,cwrap,UTF8ToString,stringToNewUTF8,FS,IDBFS,OPFSFS \
           --js-library js/fsync.js --js-library js/pthread_stub.js --js-library js/opfsfs.js \
           -lwebsocket.js -lidbfs.js
INCLUDES := -I$(BACKEND_WASM)/include -Isrc
JS_LIBS  := js/fsync.js js/pthread_stub.js js/opfsfs.js

.PHONY: help all backend spike boot host rust peer peer-manifest deps toolchain test test-spike test-boot \
        test-omemo test-connect test-host test-store test-page serve clean distclean fs

help:
	@grep -hE '^## ' $(MAKEFILE_LIST) | sed 's/^## //'

## all: everything below
all: spike boot host

## deps: the sources the backend compiles -- Tcl and tcllib into DEPS,
##   LibreSSL into LIBRESSL_DIR, the SQLCipher tree and its amalgamation into
##   SQLCIPHER_DIR -- fetched through libtacky's own make when they are
##   not there (platforms/wasm.mk's wasm-sources: tcl.mk's pins and deps.mk's,
##   with their checksums); the toolchain is checked first
deps: toolchain
	+$(BACKEND_MAKE) wasm-sources

## toolchain: say what is missing for a wasm build -- emcc, node, a Rust with the wasm32-unknown-emscripten std
toolchain:
	@command -v $(EMCC) >/dev/null 2>&1 || { \
	    echo "emcc not found: Tcl and the crates are compiled to wasm with Emscripten."; \
	    echo "    sudo apt install emscripten        # Debian/Ubuntu (3.1.69 is what the build images carry)"; \
	    echo "    or emsdk (https://emscripten.org/docs/getting_started/), then EMCC=<path> if it is off PATH"; \
	    exit 1; }
	@command -v $(NODE) >/dev/null 2>&1 || { \
	    echo "node not found: the UI is built and the suites run under node (20.19 or newer)."; \
	    echo "    sudo apt install nodejs npm"; exit 1; }
	@rustc="$(if $(WASM_RUSTC),$(WASM_RUSTC),rustc)"; \
	 sysroot=$$("$$rustc" --print sysroot 2>/dev/null) && [ -d "$$sysroot/lib/rustlib/$(RUST_TGT)" ] || { \
	    echo "no Rust standard library for $(RUST_TGT) ($$rustc: $${sysroot:-not found})."; \
	    echo "    rustup target add $(RUST_TGT)      # for the Rust on PATH (a distribution rustc cannot; install rustup's beside it)"; \
	    echo "    or name a toolchain that has it: WASM_CARGO=<cargo> WASM_RUSTC=<rustc>, or the same in the environment"; \
	    echo "    as ANOTHER_IM_WASM_CARGO and ANOTHER_IM_WASM_RUSTC, which is how the build images say theirs"; \
	    exit 1; }
	@test -f $(TACKY)/platforms/wasm.mk || { \
	    echo "the backend at $(TACKY) has no platforms/wasm.mk (it is older than 2026-09-29, or not checked out)."; \
	    echo "    make -C .. deps                    # initialises the nested submodule (libtacky) when the clone was not recursive"; \
	    exit 1; }

## backend: the backend for wasm, BACKEND_WASM (build/backend), through
##   libtacky's platforms/wasm.mk: its lib/, include/ and fs/
# Run first by every target that links, as a make of its own, so that the
# link below sees what it wrote; the backend's make is incremental. The
# grouped rule is for a link target asked for by name when nothing is there.
backend: toolchain
	+$(BACKEND_MAKE) wasm

$(BW_ALL) &:
	+$(BACKEND_MAKE) wasm

## rust: only the backend's Rust core for wasm (BACKEND_WASM/lib/libtacky_core.a)
rust: toolchain
	+$(BACKEND_MAKE) $(BACKEND_WASM)/lib/libtacky_core.a

## spike: the event-loop spike (build/spike.mjs + .wasm)
spike: backend
	+$(MAKE) $(BUILD)/spike.mjs

## boot: an interpreter with its script library, tcllib and Tacky's scripts
boot: backend
	+$(MAKE) $(BUILD)/tclboot.mjs

## host: the browser backend itself -- Tacky behind a postMessage pipe
host: backend
	+$(MAKE) $(BUILD)/tacky.mjs

## test: every exit test under node
test: backend
	+$(MAKE) test-spike test-boot test-omemo test-connect test-host test-store test-page

## test-spike: the event-loop spike
test-spike: $(BUILD)/spike.mjs
	$(NODE) $(NODE_FLAGS) test/spike.mjs

## test-boot: the script library, tcllib and Tacky's own packages
test-boot: $(BUILD)/tclboot.mjs
	$(NODE) $(NODE_FLAGS) test/boot.mjs

## test-omemo: the ratchet -- the Rust tacky-omemo and tacky-crypto under wasm
test-omemo: $(BUILD)/tclboot.mjs
	$(NODE) $(NODE_FLAGS) test/omemo.mjs

## test-connect: a real XMPP session against the in-process peer
test-connect: $(BUILD)/tclboot.mjs $(PEER_BIN)
	FAKEPEER=$(abspath $(PEER_BIN)) $(NODE) $(NODE_FLAGS) test/connect.mjs

## test-store: the store's OPFS filesystem (js/opfsfs.js) and its mounting,
##   migration, fallback and one-tab rule (web/store.js), over a stand-in OPFS
test-store: $(BUILD)/tclboot.mjs
	$(NODE) $(NODE_FLAGS) test/store.mjs

## test-host: the JSON protocol over the worker's own pipe
test-host: $(BUILD)/tacky.mjs
	$(NODE) $(NODE_FLAGS) test/host.mjs

## test-page: the worker script (web/tacky-worker.js) as the page drives it --
##   ready/stopped, frames and errors, non-frames, file transfers, and a
##   reload onto its OPFS store (refused while another tab holds it)
test-page: $(BUILD)/tacky.mjs
	$(NODE) $(NODE_FLAGS) test/page.mjs

## peer: the fake XMPP server the connection test dials (a host binary)
peer: $(PEER_BIN)

# Built for the host, not for wasm: it is the other end of the connection.
# `tacky-xmpp`'s own `FakePeer`, which the desktop runner's tests use
# too -- one peer, two drivers.
# The manifest under build/peer: peer/Cargo.toml with the session crate's
# path and the binary's source made absolute, and the lockfile beside it (its
# pins are the point, ROBOTS.md 9; --locked holds cargo to it). Replaced only
# when it would differ, so a rerun does not hand cargo a "changed" manifest;
# phony, so a TACKY that moved is noticed. The cargo run it forces is a no-op
# when nothing changed.
peer-manifest:
	@mkdir -p $(PEER_DIR)
	@sed -e 's|path = "\.\./\.\./libtacky/|path = "$(abspath $(TACKY))/|' \
	     -e 's|^path = "src/main.rs"|path = "$(abspath peer/src/main.rs)"|' peer/Cargo.toml > $(PEER_DIR)/Cargo.toml.tmp
	@if cmp -s $(PEER_DIR)/Cargo.toml.tmp $(PEER_DIR)/Cargo.toml; then rm $(PEER_DIR)/Cargo.toml.tmp; \
	 else mv $(PEER_DIR)/Cargo.toml.tmp $(PEER_DIR)/Cargo.toml; fi
	@cmp -s peer/Cargo.lock $(PEER_DIR)/Cargo.lock || cp peer/Cargo.lock $(PEER_DIR)/Cargo.lock

$(PEER_BIN): peer-manifest peer/src/main.rs $(RUST_SRCS)
	$(CARGO) build --locked --manifest-path $(PEER_DIR)/Cargo.toml

## serve: the same spike in a real Web Worker -- open the printed URL
serve: spike
	@echo "open http://localhost:$(PORT)/web/"
	@$(PYTHON) -m http.server $(PORT) --bind $(if $(ANOTHERIM_IN_CONTAINER),0.0.0.0,127.0.0.1)

$(BUILD)/spike.mjs: src/spike.c $(JS_LIBS) $(BW_SPIKE_LIBS) $(BW_HDRS) | $(EM_READY)
	$(EMCC) $(EMFLAGS) $(EMLDFLAGS) -sEXPORT_NAME=createSpike $(INCLUDES) \
	    src/spike.c $(BW_SPIKE_LIBS) -o $@

## fs: assemble the interpreter's filesystem under build/fs
fs: backend
	+$(MAKE) $(FS)/.stamp

# The backend's staged tree and this client's stand-ins, copied rather than
# symlinked: emcc's file packager follows what it is given. The stamp tracks
# both, so the staged tree never goes stale under a change of either (it
# once did, and a boot report kept naming a package deleted upstream weeks
# earlier).
$(FS)/.stamp: $(BW_FS) $(STUB_SRCS)
	rm -rf $(FS)
	mkdir -p $(FS)
	cp -r $(BACKEND_WASM)/fs/. $(FS)/
	rm -f $(FS)/.stamp
	mkdir -p $(FS)/tcl/wasm
	cp -r tcl/stubs $(FS)/tcl/wasm/stubs
	touch $@

# The same ingredients as tclboot, a different entry point: that one exposes a
# bare interpreter for the tests to poke at, this one boots the backend and
# runs its event loop. Two binaries rather than one with both, because a test
# that can `eval` anything is the opposite of what should be shipped to a page.
$(BUILD)/tacky.mjs: src/tacky.c $(JS_LIBS) $(BW_LIBS) $(BW_HDRS) $(FS)/.stamp | $(EM_READY)
	$(EMCC) $(EMFLAGS) $(EMLDFLAGS) -sEXPORT_NAME=createTacky $(INCLUDES) \
	    --preload-file $(FS)@/ \
	    src/tacky.c $(BW_LIBS) -o $@

$(BUILD)/tclboot.mjs: src/tclboot.c $(JS_LIBS) $(BW_LIBS) $(BW_HDRS) $(FS)/.stamp | $(EM_READY)
	$(EMCC) $(EMFLAGS) $(EMLDFLAGS) -sEXPORT_NAME=createBoot $(INCLUDES) \
	    --preload-file $(FS)@/ \
	    src/tclboot.c $(BW_LIBS) -o $@

## clean: drop what we compile and link, keep the backend's wasm build
clean:
	rm -f $(BUILD)/spike.mjs $(BUILD)/spike.wasm
	rm -f $(BUILD)/tclboot.mjs $(BUILD)/tclboot.wasm $(BUILD)/tclboot.data
	rm -f $(BUILD)/tacky.mjs $(BUILD)/tacky.wasm $(BUILD)/tacky.data
	rm -rf $(FS)

## distclean: drop the whole build tree, the backend's wasm build included
distclean:
	rm -rf $(BUILD) peer/target
