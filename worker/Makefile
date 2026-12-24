# The browser backend: Tcl 9 under Emscripten.
#
# Stage 5 of the plan in ../README.md, and the one part of it that was a real
# unknown -- Tacky is event-loop driven and `tackyd-json.tcl` ends in
# `vwait forever`, but a browser thread cannot block. The answer is
# src/tacky.c's pump (Asyncify unwinding Tcl's notifier back to the browser's
# event loop), and `make test` proves it.
#
# Nothing here writes into libtacky: the backend for wasm is its own
# platforms/wasm.mk (BACKEND_MAKE below), told to build under build/.

EMCC     ?= emcc
NODE     ?= node
# The backend's browser driver reaches for a global WebSocket, which node
# turned on by default in 22; 20 (Debian stable's) has it behind a flag,
# since 20.10.
NODE_FLAGS ?= $(shell $(NODE) -e 'process.stdout.write(+process.versions.node.split(".")[0] < 22 ? "--experimental-websocket" : "")')
# The wasm cargo's fallback (WASM_CARGO below).
CARGO    ?= cargo

# libtacky: the Tcl C extensions, the C ABI (tacky-core's ffi module) and the ratchet live
# inside it (the crates tacky-core, tacky-keyring,
# tacky-crypto and tacky-omemo at its root, each its own Cargo workspace).
# Resolved as the root Makefile resolves it, from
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
# The backend for wasm is the backend's own make:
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
# A prebuilt libtacky's browser backend (the root Makefile's
# LIBTACKY_PREBUILT: the package's share/libtacky/wasm, platforms/wasm.mk's
# WASM_OUT as libtacky's `make release` ships it): linked as it is, and
# libtacky's make is never run, so neither its sources nor a Rust for wasm
# are needed here; emcc still links the three entry points.
PREBUILT_WASM ?=
ifneq ($(PREBUILT_WASM),)
override BACKEND_WASM := $(PREBUILT_WASM)
endif

# The Rust half may come from a Rust other than the host's: a distribution
# rustc has no wasm32-unknown-emscripten std, so the build images carry a
# rustup toolchain beside it and name it in the environment
# (ANOTHER_IM_WASM_CARGO, ANOTHER_IM_WASM_RUSTC; docker/linux.Dockerfile in
# the superproject says why both); WASM_TARGET_DIR is that compiler's own
# target tree. WASM_PROFILE=debug keeps debug assertions and overflow checks
# for development; what ships is release.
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
# The LiveKit client's archive, linked into the backend (tacky.mjs) where the
# backend's build carries it (tacky_build.h's TACKY_BUILD_LIVEKIT, src/tacky.c
# registers its Init then): asked when the link runs, after the backend's make.
BW_LIVEKIT = $(wildcard $(BACKEND_WASM)/lib/libtacky_livekit.a)
# Olm and Megolm (tacky-olm over vodozemac), the matrix module's device, the
# same way: where the backend's build carries it (TACKY_BUILD_OLM), linked
# into both binaries and registered by both entry points.
BW_OLM = $(wildcard $(BACKEND_WASM)/lib/libtacky_olm.a)
# OTR and MTProto's secret chats the same way (TACKY_BUILD_OTR,
# TACKY_BUILD_MTPROTO), linked into the backend (tacky.mjs) only.
BW_OTR = $(wildcard $(BACKEND_WASM)/lib/libtacky_otr.a)
BW_MTPROTO = $(wildcard $(BACKEND_WASM)/lib/libtacky_mtproto.a)
# OpenPGP (tacky-openpgp over rPGP, TACKY_BUILD_OPENPGP), what the modules ox
# and chatmail call, the same.
BW_OPENPGP = $(wildcard $(BACKEND_WASM)/lib/libtacky_openpgp.a)
BW_FS   := $(BACKEND_WASM)/fs/.stamp
BW_HDRS := $(BACKEND_WASM)/include/.stamp
BW_ALL  := $(BW_LIBS) $(BW_FS) $(BW_HDRS)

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
#   HEAPU8, TACKY_EXPORTS  the frame E2EE glue (web/frames.js) copies an
#                 encoded frame into the heap and calls libtacky's
#                 tacky_wasm_frame_transform there (tacky.mjs only: tclboot
#                 links no LiveKit)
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
#   ASYNCIFY_REMOVE  tacky-olm (vodozemac, curve25519-dalek, its
#                 AES, HMAC, HKDF, pickles and the rest) never yields, so
#                 Asyncify leaves its functions alone: +80 KB brotli for
#                 Olm rather than +114 KB (tacky.wasm, 2026-11-28). Nor do
#                 rPGP and tacky-openpgp over it.
#   MAXIMUM_MEMORY  1 GiB for the heap to grow to, against Emscripten's 2 GiB
#                 default. A heap past it is a leak, not a chat backend's
#                 working set, and on an iPhone the worker shares the tab's
#                 memory budget with the page: a heap allowed 2 GiB grows
#                 into a tab kill where 1 GiB is an out-of-memory in the worker
#                 that the page reports.
EMLDFLAGS := -sASYNCIFY -sASYNCIFY_STACK_SIZE=65536 -sSTACK_SIZE=1048576 \
           '-sASYNCIFY_REMOVE=["*hpke*","*serde_json*","*tls_codec*","*RustCrypto*","*ed25519*","*x25519*","*aes_gcm*","*sha2*","*p256*","*p384*","*k256*","*ml_kem*","*vodozemac*","*tacky_olm*","*curve25519*","*matrix_pickle*","*hkdf*","*hmac*","*prost*","*3pgp*","*tacky_openpgp*","*num_bigint*","*aes*","*cbc*","*chacha20*","*poly1305*","*zeroize*","*base64*","*rand_core*","*getrandom*"]' \
           -sEXIT_RUNTIME=0 -sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=1073741824 \
           -sMODULARIZE=1 -sEXPORT_ES6=1 \
           -sEXPORTED_RUNTIME_METHODS=ccall,cwrap,UTF8ToString,stringToNewUTF8,FS,IDBFS,OPFSFS,MEMFS,HEAPU8 \
           --js-library js/fsync.js --js-library js/pthread_stub.js --js-library js/opfsfs.js \
           -lwebsocket.js -lidbfs.js
INCLUDES := -I$(BACKEND_WASM)/include -Isrc
comma := ,
TACKY_EXPORTS = -sEXPORTED_FUNCTIONS=_malloc,_free$(if $(BW_LIVEKIT),$(comma)_tacky_wasm_frame_transform)
JS_LIBS  := js/fsync.js js/pthread_stub.js js/opfsfs.js

.PHONY: help all backend boot host rust deps toolchain test test-boot test-frames \
        test-omemo test-olm test-host test-store test-page clean distclean fs coverage

help:
	@grep -hE '^## ' $(MAKEFILE_LIST) | sed 's/^## //'

## all: everything below
all: boot host

## deps: the sources the backend compiles -- Tcl and tcllib into DEPS,
##   LibreSSL into LIBRESSL_DIR, the SQLCipher tree and its amalgamation into
##   SQLCIPHER_DIR -- fetched through libtacky's own make when they are
##   not there (platforms/wasm.mk's wasm-sources: tcl.mk's pins and deps.mk's,
##   with their checksums); the toolchain is checked first
deps: toolchain
	$(if $(PREBUILT_WASM),@echo "deps: nothing to fetch, the backend is the prebuilt $(PREBUILT_WASM)",+$(BACKEND_MAKE) wasm-sources)

## toolchain: say what is missing for a wasm build -- emcc, node, a Rust with the wasm32-unknown-emscripten std
toolchain:
	@command -v $(EMCC) >/dev/null 2>&1 || { \
	    echo "emcc not found: Tcl and the crates are compiled to wasm with Emscripten."; \
	    echo "    emsdk (https://emscripten.org/docs/getting_started/; 6.0.13 is what the build image carries),"; \
	    echo "    then EMCC=<path> if it is off PATH (Debian's 3.1.69 is too old for a Rust past 1.85)"; \
	    exit 1; }
	@command -v $(NODE) >/dev/null 2>&1 || { \
	    echo "node not found: the UI is built and the suites run under node (20.19 or newer)."; \
	    echo "    sudo apt install nodejs npm"; exit 1; }
	@$(if $(PREBUILT_WASM),exit 0;) rustc="$(if $(WASM_RUSTC),$(WASM_RUSTC),rustc)"; \
	 sysroot=$$("$$rustc" --print sysroot 2>/dev/null) && [ -d "$$sysroot/lib/rustlib/$(RUST_TGT)" ] || { \
	    echo "no Rust standard library for $(RUST_TGT) ($$rustc: $${sysroot:-not found})."; \
	    echo "    rustup target add $(RUST_TGT)      # for the Rust on PATH (a distribution rustc cannot; install rustup's beside it)"; \
	    echo "    or name a toolchain that has it: WASM_CARGO=<cargo> WASM_RUSTC=<rustc>, or the same in the environment"; \
	    echo "    as ANOTHER_IM_WASM_CARGO and ANOTHER_IM_WASM_RUSTC, which is how the build images say theirs"; \
	    exit 1; }
	@$(if $(PREBUILT_WASM),exit 0;) test -f $(TACKY)/platforms/wasm.mk || { \
	    echo "the backend at $(TACKY) has no platforms/wasm.mk (it is older than 2026-09-29, or not checked out)."; \
	    echo "    make -C .. deps                    # initialises the nested submodule (libtacky) when the clone was not recursive"; \
	    exit 1; }

## backend: the backend for wasm, BACKEND_WASM (build/backend), through
##   libtacky's platforms/wasm.mk: its lib/, include/ and fs/
# Run first by every target that links, as a make of its own, so that the
# link below sees what it wrote; the backend's make is incremental. The
# grouped rule is for a link target asked for by name when nothing is there.
ifneq ($(PREBUILT_WASM),)
backend: toolchain
	@for f in $(BW_LIBS) $(BW_FS) $(BW_HDRS); do test -e $$f || { echo "the prebuilt browser backend $(PREBUILT_WASM) has no $$f" >&2; exit 1; }; done

$(BW_ALL) &:
	@echo "the prebuilt browser backend $(PREBUILT_WASM) has no $@" >&2; exit 1
else
backend: toolchain
	+$(BACKEND_MAKE) wasm

$(BW_ALL) &:
	+$(BACKEND_MAKE) wasm
endif

## rust: only the backend's Rust core for wasm (BACKEND_WASM/lib/libtacky_core.a)
rust: toolchain
	+$(BACKEND_MAKE) $(BACKEND_WASM)/lib/libtacky_core.a

## boot: an interpreter with its script library, tcllib and Tacky's scripts
boot: backend
	+$(MAKE) $(BUILD)/tclboot.mjs

## host: the browser backend itself -- Tacky behind a postMessage pipe
host: backend
	+$(MAKE) $(BUILD)/tacky.mjs

## test: every exit test under node
test: backend
	+$(MAKE) test-boot test-omemo test-olm test-host test-store test-page test-frames

## test-frames: the frame E2EE glue (web/frames.js) over a stand-in module
test-frames:
	$(NODE) $(NODE_FLAGS) test/frames.mjs

## test-boot: the script library, tcllib and Tacky's own packages
test-boot: $(BUILD)/tclboot.mjs
	$(NODE) $(NODE_FLAGS) test/boot.mjs

## test-omemo: the ratchet -- the Rust tacky-omemo and tacky-crypto under wasm
test-omemo: $(BUILD)/tclboot.mjs
	$(NODE) $(NODE_FLAGS) test/omemo.mjs

## test-olm: Olm and Megolm -- the Rust tacky-olm (vodozemac) under wasm,
##   the matrix module's device
test-olm: $(BUILD)/tclboot.mjs
	$(NODE) $(NODE_FLAGS) test/olm.mjs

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

## coverage: the suites again under NODE_V8_COVERAGE, and the line
##   coverage of web/*.js and js/*.js from it (test/coverage.mjs);
##   COVERAGE_MIN=<percent> fails below that total, COVERAGE_LINES=1 lists
##   the lines not run
# Against a link of their own, in build/cov: the same objects linked with
# -g1, which keeps the generated JavaScript's whitespace and comments so
# that js/*.js can be found in it line by line (the shipped -O2 link puts
# it all on one line). TACKY_BUILD points the suites at it.
COV      := $(BUILD)/cov
COV_DATA := $(abspath $(COV))/v8
COVERAGE_MIN ?=
coverage: backend
	+$(MAKE) $(COV)/tacky.mjs $(COV)/tclboot.mjs
	rm -rf $(COV_DATA)
	status=0; for t in boot omemo olm host store page; do \
	    TACKY_BUILD=$(abspath $(COV))/ NODE_V8_COVERAGE=$(COV_DATA) $(NODE) $(NODE_FLAGS) test/$$t.mjs || status=1; \
	done; \
	$(NODE) test/coverage.mjs $(COV_DATA) $(if $(COVERAGE_MIN),--min $(COVERAGE_MIN)) $(if $(COVERAGE_LINES),--lines) || status=1; \
	exit $$status

$(COV)/tacky.mjs: src/tacky.c $(JS_LIBS) $(BW_LIBS) $(BW_HDRS) $(FS)/.stamp | $(EM_READY)
	mkdir -p $(COV)
	$(EMCC) $(EMFLAGS) $(EMLDFLAGS) -g1 -sEXPORT_NAME=createTacky $(TACKY_EXPORTS) $(INCLUDES) \
	    --preload-file $(FS)@/ \
	    src/tacky.c $(BW_LIBS) $(BW_LIVEKIT) $(BW_OLM) $(BW_OTR) $(BW_MTPROTO) $(BW_OPENPGP) -o $@

$(COV)/tclboot.mjs: src/tclboot.c $(JS_LIBS) $(BW_LIBS) $(BW_HDRS) $(FS)/.stamp | $(EM_READY)
	mkdir -p $(COV)
	$(EMCC) $(EMFLAGS) $(EMLDFLAGS) -g1 -sEXPORT_NAME=createBoot $(INCLUDES) \
	    --preload-file $(FS)@/ \
	    src/tclboot.c $(BW_LIBS) $(BW_OLM) -o $@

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
	$(EMCC) $(EMFLAGS) $(EMLDFLAGS) -sEXPORT_NAME=createTacky $(TACKY_EXPORTS) $(INCLUDES) \
	    --preload-file $(FS)@/ \
	    src/tacky.c $(BW_LIBS) $(BW_LIVEKIT) $(BW_OLM) $(BW_OTR) $(BW_MTPROTO) $(BW_OPENPGP) -o $@

$(BUILD)/tclboot.mjs: src/tclboot.c $(JS_LIBS) $(BW_LIBS) $(BW_HDRS) $(FS)/.stamp | $(EM_READY)
	$(EMCC) $(EMFLAGS) $(EMLDFLAGS) -sEXPORT_NAME=createBoot $(INCLUDES) \
	    --preload-file $(FS)@/ \
	    src/tclboot.c $(BW_LIBS) $(BW_OLM) -o $@

## clean: drop what we compile and link, keep the backend's wasm build
clean:
	rm -f $(BUILD)/tclboot.mjs $(BUILD)/tclboot.wasm $(BUILD)/tclboot.data
	rm -f $(BUILD)/tacky.mjs $(BUILD)/tacky.wasm $(BUILD)/tacky.data
	rm -rf $(FS) $(COV)

## distclean: drop the whole build tree, the backend's wasm build included
distclean:
	rm -rf $(BUILD)
