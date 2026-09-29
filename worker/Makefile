# The browser backend: Tcl 9 under Emscripten.
#
# Stage 5 of the plan in ../README.md, and the one part of it that was a real
# unknown -- Tacky is event-loop driven and `tackyd-json.tcl` ends in
# `vwait forever`, but a browser thread cannot block. `make spike` answers that
# question and `make test` proves the answer.
#
# Nothing here writes into another-tacky. Tcl's source is the tarball another-zippy
# already downloaded, extracted into build/ and built there.

EMCC     ?= emcc
EMCONF   ?= emconfigure
EMCMAKE  ?= emcmake
EMMAKE   ?= emmake
NODE     ?= node
# The connection suite needs a global WebSocket, which node turned on by
# default in 22; 20 (Debian stable's) has it behind a flag, since 20.10.
NODE_FLAGS ?= $(shell $(NODE) -e 'process.stdout.write(+process.versions.node.split(".")[0] < 22 ? "--experimental-websocket" : "")')
PYTHON   ?= python3
PORT     ?= 8099

# another-tacky: the Tcl C extensions, the Rust crates and the ratchet live
# inside it since 2026-09-24 (the crates in its Cargo workspace,
# another-tacky/Cargo.toml). Resolved as the root Makefile resolves it, from
# this directory: TACKY_ROOT, else the checkout beside this repository (the
# superproject's layout), else this repository's nested submodule, ../tacky.
# The root Makefile passes its own answer down, so the two agree. The sibling
# is tried before the nested submodule on purpose: the submodule is a pin,
# and in the superproject's layout it may lag the checkout beside us.
ifneq ($(TACKY_ROOT),)
TACKY    ?= $(TACKY_ROOT)
else ifneq ($(wildcard ../../another-tacky/Makefile),)
TACKY    ?= ../../another-tacky
else
TACKY    ?= ../tacky
endif
# The Tcl C extensions (another-tacky's README, "The Tcl extensions"): the
# bindings of its own crates in ext/ on the headers in ext/common, the OMEMO
# binding beside its library in tacky-omemo/tcl, and the standalone
# tclcrypto/, tclotr/ and tclemnotify/.
EXT      ?= $(TACKY)/ext
EXT_COMMON := $(EXT)/common
# The crates (another-tacky/Cargo.toml, renamed 2026-09-29): tacky-core is
# the one every host links and carries the C ABI (include/tacky_ffi.h,
# tacky_core.h), tacky-xmpp the session with its browser driver, tacky-keyring
# the keyring file and its primitives -- all of the Rust half this build has,
# since Tcl owns SQLite (docs/LOCALSTORE.md in the superproject).
FFI      ?= $(TACKY)/tacky-core
XMPP     ?= $(TACKY)/tacky-xmpp
KEYRING  ?= $(TACKY)/tacky-keyring
OMEMO    ?= $(TACKY)/tacky-omemo
OMEMO_TCL := $(OMEMO)/tcl
TCLCRYPTO := $(TACKY)/tclcrypto
TCLOTR   := $(TACKY)/tclotr
CARGO    ?= cargo
# Where the source tarballs are: another-zippy's DEPSDIR for Tcl and tcllib,
# which is under another-tacky/_build when the backend was built in-tree and
# somewhere the caller names (the container's build-linux/deps) when it was
# not; LIBRESSL_DIR is deps.mk's LIBRESSL_BUILD. What is not there is fetched
# through another-tacky's own make (`deps` below): its pins, its checksums,
# one copy of each.
DEPS     ?= $(TACKY)/_build/deps
LIBRESSL_DIR ?= $(TACKY)/_build/libressl
TCL_TAR  := $(DEPS)/tcl9.0.3-src.tar.gz
BUILD    := build
TCL_SRC  := $(BUILD)/tcl9.0.3
TCL_OBJ  := $(BUILD)/tclwasm
TCL_LIB  := $(TCL_OBJ)/libtcl9.0.a
TCLLIB_DIR := $(DEPS)/tcllib-2.0
TCLLIB   := $(TCLLIB_DIR)/modules

# The filesystem the interpreter sees, assembled here and preloaded into MEMFS.
FS       := $(BUILD)/fs

# The Rust half, as one static archive. `cargo rustc --crate-type staticlib`
# rather than `cargo build`, because the crate also declares a cdylib and a
# cdylib for wasm has to be position-independent -- a side module -- which the
# bundled SQLite is not built as. Nothing here wants a side module: everything
# links into one wasm binary.
#
# `--no-default-features --features browser` picks the other session driver:
# `net`'s owns a thread and a poll(2), `browser`'s is woken by the page's
# WebSocket and timer callbacks. What the archive holds is the core, that
# driver and the keyring (pure Rust, wasm-clean); there is no SQLite in it.
# The store is the sqlite3 Tcl package below, the same one the desktop has,
# which is what makes the browser's storage the desktop's rather than a
# second implementation (LOCALSTORE.md §1, §2).
#
# The wasm archive may come from a Rust other than the host's: a distribution
# rustc has no wasm32-unknown-emscripten std, so the build images carry a
# rustup toolchain beside it and name it in the environment --
# ANOTHER_IM_WASM_CARGO, and ANOTHER_IM_WASM_RUSTC for its rustc, since a
# proxy off PATH would otherwise run the distribution's (docker/linux.Dockerfile
# in the superproject says why both). Those are the defaults of WASM_CARGO and
# WASM_RUSTC here, so a `make` in such an image needs telling nothing; on a
# machine with one Rust that has the target (`rustup target add
# wasm32-unknown-emscripten`) they are that Rust. WASM_TARGET_DIR is a target
# tree of the wasm compiler's own, so two compilers never invalidate one cargo
# directory. Only this archive is built that way: the peer and the Tauri
# shell's embed test are host binaries and must come from the same Rust as
# libtacky.a, or two standard libraries meet in one link. Everything lands
# where cargo puts it -- under $CARGO_TARGET_DIR when the caller set one, else
# in the workspace's (another-tacky/target) and the peer's own target/.
RUST_TGT := wasm32-unknown-emscripten
WASM_CARGO      ?= $(if $(ANOTHER_IM_WASM_CARGO),$(ANOTHER_IM_WASM_CARGO),$(CARGO))
WASM_RUSTC      ?= $(ANOTHER_IM_WASM_RUSTC)
WASM_TARGET_DIR ?= $(if $(CARGO_TARGET_DIR),$(CARGO_TARGET_DIR),$(TACKY)/target)
RUST_OUT := $(WASM_TARGET_DIR)/$(RUST_TGT)/debug
FFI_A    := $(RUST_OUT)/libtacky_core.a
RUST_SRCS := $(shell find $(FFI)/src $(XMPP)/src $(KEYRING)/src -name '*.rs' 2>/dev/null) \
             $(FFI)/Cargo.toml $(XMPP)/Cargo.toml $(KEYRING)/Cargo.toml
# The fake peer's manifest names the session crate by a path, and there are
# two layouts to name it in (the checkout beside this repository, or its
# nested submodule), so the manifest cargo builds is written into build/peer
# from peer/Cargo.toml with the path resolved absolute (peer-manifest below).
# Not a symlink: cargo checks a path dependency's workspace membership by
# canonical path, so a crate reached through one is "not a member", and
# `edition.workspace = true` is then inherited from the wrong root.
PEER_DIR := $(BUILD)/peer
PEER_BIN := $(if $(CARGO_TARGET_DIR),$(CARGO_TARGET_DIR),$(PEER_DIR)/target)/debug/fakepeer

# ---------------------------------------------------------------------------
# OMEMO.
#
# The ratchet is the one extension that has to be compiled rather than replaced
# (tcl/stubs/pkgIndex.tcl says why: a browser has WebRTC and `fetch`, and
# nothing in it is a double ratchet). Four layers, bottom up:
#
#   libcrypto     LibreSSL, the tree's crypto library (ROBOTS.md 10.41), from
#                 the tarball build.mk pins, configured again for wasm through
#                 its cmake tree: only the crypto target, no apps, no tests,
#                 no assembly (there is no wasm assembly to choose).
#   libomemo-c    the ratchet itself (libsignal-protocol-c), which takes its
#                 crypto through a provider interface and so needs no OpenSSL
#                 of its own -- tacky-omemo supplies the provider.
#   tacky-omemo eight .c files, compiled straight rather than through their
#                 cmake tree: cmake's `find_package(OpenSSL)` would look for
#                 the *host's* libcrypto and find it, which is the one failure
#                 here that produces a binary rather than an error.
#   tackyomemo.c      the Tcl extension (tacky-omemo/tcl), linked in beside the others.
# The version is another-tacky/deps.mk's (LIBRESSL_VER), whose rule fetches
# the tarball, checksum and all; only the name is repeated here, for the paths.
SSL_VER  := 4.3.2
SSL_TAR  := $(LIBRESSL_DIR)/libressl-$(SSL_VER).tar.gz
SSL_SRC  := $(BUILD)/libressl-$(SSL_VER)
SSL_OBJ  := $(BUILD)/libressl
SSL_LIB  := $(SSL_OBJ)/crypto/libcrypto.a
LIBOMEMO_SRC := $(OMEMO)/third_party/libomemo-c
LIBOMEMO_OBJ := $(BUILD)/libomemo
LIBOMEMO_LIB := $(LIBOMEMO_OBJ)/src/libomemo-c.a
PBC_SRC  := $(OMEMO)/third_party/protobuf-c-runtime
OMEMO_OBJDIR := $(BUILD)/omemo
OMEMO_SRCS := $(wildcard $(OMEMO)/src/*.c)
OMEMO_OBJS := $(patsubst $(OMEMO)/src/%.c,$(OMEMO_OBJDIR)/%.o,$(OMEMO_SRCS)) \
              $(OMEMO_OBJDIR)/protobuf-c.o
OMEMO_INCLUDES := -I$(OMEMO)/include -I$(OMEMO)/src -I$(LIBOMEMO_SRC)/src \
                  -I$(PBC_SRC) -I$(SSL_SRC)/include

# ---------------------------------------------------------------------------
# The sqlite3 Tcl package (LOCALSTORE.md §2, the wasm paragraph).
#
# The same two files the desktop's package is built from -- SQLCipher's
# amalgamation and its src/tclsqlite.c, from the tarball another-tacky's
# deps.mk pins by version and checksum (SQLCIPHER_VER) and turns into
# sqlite3.c with the image's tclsh (its `sqlcipher-sources` target) --
# compiled here with emcc and *without* the codec: no SQLITE_HAS_CODEC, no
# EXTRA_INIT, no provider, no LibreSSL in the store. Plain SQLite, as the
# browser's storage always was; a `PRAGMA key` against it is an unknown
# pragma, which lib/tackystorage/tackystorage.tcl refuses up front (HasCodec)
# rather than letting a key look accepted. The other flags are deps.mk's SQLCIPHER_CFLAGS minus
# the codec's: TEMP_STORE=2 and FTS5 for the history, DQS=0, HAVE_STDINT_H
# because the amalgamation includes <stdint.h> only when told; THREADSAFE=0
# since there is one thread here and no pthreads; OMIT_LOAD_EXTENSION
# because a wasm module has nothing to dlopen. The version is the one the
# package reports (lib/sqlite3/pkgIndex.tcl repeats it for the zipfs build).
#
# The sources are the desktop build's when it left them (deps.mk's
# SQLCIPHER_BUILD, handed over as SQLCIPHER_DIR), and made through it when
# nothing did -- the same way the LibreSSL tarball is fetched (SSL_TAR).
SQLCIPHER_VER := 4.14.0
SQLCIPHER_DIR ?= $(TACKY)/_build/sqlcipher
SQLCIPHER_SRC := $(SQLCIPHER_DIR)/sqlcipher-$(SQLCIPHER_VER)
SQLCIPHER_AMALG := $(SQLCIPHER_SRC)/sqlite3.c
SQLCIPHER_TCLSRC := $(SQLCIPHER_SRC)/src/tclsqlite.c
SQLITE_CFLAGS := -DSQLITE_TEMP_STORE=2 -DSQLITE_THREADSAFE=0 -DSQLITE_DQS=0 -DSQLITE_ENABLE_FTS5 \
                 -DSQLITE_OMIT_LOAD_EXTENSION -DHAVE_STDINT_H=1
SQLITE_OBJS := $(BUILD)/sqlite3.o $(BUILD)/tclsqlite.o

# Only the tcllib modules the Tcl tree actually requires. All of tcllib is
# 56MB, which is not a download; these five are under 1.5MB.
# (`grep -rhoE 'package require +[A-Za-z0-9_:.-]+' lib/ bin/` in another-tacky
# is where the list comes from: snit, json, json::write, sha1, base64, control.)
TCLLIB_MODULES := snit json base64 sha1 control

# The Tcl half of the browser backend, used verbatim: it is already the entry
# point for a host that carries whole JSON messages across a native callback
# rather than over stdio. src/tacky.c supplies the callback.
EMBED_TCL := $(TACKY)/bin/tackyd-embed.tcl

# Everything staged into the interpreter's filesystem, so the stamp below
# rebuilds when the backend's scripts change rather than only when Tcl does.
# `:=` throughout, so EMBED_TCL has to be set by here.
STAGED_SRCS := $(shell find $(TACKY)/lib tcl -type f 2>/dev/null) $(EMBED_TCL)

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
# another-tacky's tclemnotify/tclemnotify.c. Without it `emscripten_sleep` is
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
#                 session driver in tacky-xmpp/src/browser binds
#   idbfs.js      the IndexedDB-backed filesystem, which is what makes an
#                 account survive a reload; FS and IDBFS are exported for the
#                 worker to mount it with
#   STACK_SIZE    1 MiB for the one thread's C stack, against Emscripten's
#                 64 KiB default. The keyring's Argon2id (tacky-keyring, in
#                 the debug-profile archive below) overran the default on
#                 its first block -- Emscripten puts the stack at the bottom
#                 of linear memory, so the overrun traps as "memory access
#                 out of bounds" rather than corrupting anything -- and a
#                 recursive Tcl evaluator deserves more than 64 KiB anyway.
#                 Not the Asyncify buffer (ASYNCIFY_STACK_SIZE), which holds
#                 the unwound frames and is a different number.
EMLDFLAGS := -sASYNCIFY -sASYNCIFY_STACK_SIZE=65536 -sSTACK_SIZE=1048576 \
           -sEXIT_RUNTIME=0 -sALLOW_MEMORY_GROWTH=1 \
           -sMODULARIZE=1 -sEXPORT_ES6=1 \
           -sEXPORTED_RUNTIME_METHODS=ccall,cwrap,UTF8ToString,stringToNewUTF8,FS,IDBFS \
           --js-library js/fsync.js --js-library js/pthread_stub.js \
           -lwebsocket.js -lidbfs.js
# The Emscripten notifier is ours but not this client's: it is Tcl's C API with
# nothing browser-client-specific in it, so it is a standalone extension of
# another-tacky's (tclemnotify/, with its own test) and is compiled in from
# there (README.md 3).
NOTIFY   := $(TACKY)/tclemnotify
NOTIFY_SRC := $(NOTIFY)/tclemnotify.c $(NOTIFY)/tclemnotify.h

INCLUDES := -I$(TCL_SRC)/generic -I$(TCL_SRC)/unix -I$(TCL_OBJ) -Isrc -I$(NOTIFY)

# The extensions, compiled straight into the binary rather than loaded. Note
# the absence of -DUSE_TCL_STUBS: the stubs mechanism exists so one shared
# object can load into any Tcl 9, and there is no loading here at all. Without
# it `Tcl_InitStubs` is `Tcl_PkgInitStubsCheck`, which libtcl9.0.a provides.
EXT_INCLUDES := -I$(EXT_COMMON) -I$(EXT)/tackykeyring -I$(EXT)/tackyxml -I$(EXT)/tackyhttp -I$(EXT)/tackycore
EXT_OBJS := $(BUILD)/tackykeyring.o $(BUILD)/tackyxml.o $(BUILD)/tackyhttp.o $(BUILD)/tackycore.o \
            $(BUILD)/tackyomemo.o $(BUILD)/tclcrypto.o $(BUILD)/tclotr.o $(BUILD)/otr.o
# Everything tackyomemo.o calls, in link order: its library, the ratchet under it,
# the protobuf runtime the ratchet's wire format needs, and libcrypto under all
# of them.
OMEMO_LIBS := $(OMEMO_OBJS) $(LIBOMEMO_LIB) $(SSL_LIB)

.PHONY: help all spike boot host rust peer peer-manifest deps toolchain test test-spike test-boot \
        test-omemo test-connect test-host serve clean distclean fs

help:
	@grep -hE '^## ' $(MAKEFILE_LIST) | sed 's/^## //'

## all: everything below
all: spike boot host

## deps: the sources the build compiles -- Tcl and tcllib into DEPS,
##   LibreSSL into LIBRESSL_DIR, the SQLCipher tree and its amalgamation into
##   SQLCIPHER_DIR -- fetched through another-tacky's own make when they are
##   not there (the pins and checksums are its: another-zippy's for Tcl and
##   tcllib, deps.mk's for LibreSSL and SQLCipher); the toolchain is checked first
deps: toolchain $(TCL_TAR) $(TCLLIB_DIR) $(SSL_TAR) $(SQLCIPHER_AMALG)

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
	@test -f $(TACKY)/bin/tackyd-embed.tcl || { \
	    echo "another-tacky is not checked out at $(TACKY) (no bin/tackyd-embed.tcl)."; \
	    echo "    make -C .. deps                    # initialises the nested submodule (tacky) when the clone was not recursive"; \
	    exit 1; }

## spike: the event-loop spike (build/spike.mjs + .wasm)
spike: toolchain $(BUILD)/spike.mjs

## boot: an interpreter with its script library, tcllib and Tacky's scripts
boot: toolchain $(BUILD)/tclboot.mjs

## host: the browser backend itself -- Tacky behind a postMessage pipe
host: toolchain $(BUILD)/tacky.mjs

## test: every exit test under node
test: test-spike test-boot test-omemo test-connect test-host

## test-spike: the event-loop spike
test-spike: $(BUILD)/spike.mjs
	$(NODE) $(NODE_FLAGS) test/spike.mjs

## test-boot: the script library, tcllib and Tacky's own packages
test-boot: $(BUILD)/tclboot.mjs
	$(NODE) $(NODE_FLAGS) test/boot.mjs

## test-omemo: the ratchet -- LibreSSL, libomemo-c and tacky-omemo under wasm
test-omemo: $(BUILD)/tclboot.mjs
	$(NODE) $(NODE_FLAGS) test/omemo.mjs

## test-connect: a real XMPP session against the in-process peer
test-connect: $(BUILD)/tclboot.mjs $(PEER_BIN)
	FAKEPEER=$(abspath $(PEER_BIN)) $(NODE) $(NODE_FLAGS) test/connect.mjs

## test-host: the JSON protocol over the worker's own pipe
test-host: $(BUILD)/tacky.mjs
	$(NODE) $(NODE_FLAGS) test/host.mjs

## peer: the fake XMPP server the connection test dials (a host binary)
peer: $(PEER_BIN)

# Built for the host, not for wasm: it is the other end of the connection.
# `tacky-xmpp`'s own `FakePeer`, which the desktop runner's tests use too --
# one peer, two drivers.
# The manifest under build/peer: peer/Cargo.toml with the session crate's
# path and the binary's source made absolute, and the lockfile beside it (its
# pins are the point, ROBOTS.md 9). Replaced only when it would differ, so a
# rerun does not hand cargo a "changed" manifest; phony, so a TACKY that
# moved is noticed. The cargo run it forces is a no-op when nothing changed.
peer-manifest:
	@mkdir -p $(PEER_DIR)
	@sed -e 's|path = "\.\./\.\./\.\./another-tacky/|path = "$(abspath $(TACKY))/|' \
	     -e 's|^path = "src/main.rs"|path = "$(abspath peer/src/main.rs)"|' peer/Cargo.toml > $(PEER_DIR)/Cargo.toml.tmp
	@if cmp -s $(PEER_DIR)/Cargo.toml.tmp $(PEER_DIR)/Cargo.toml; then rm $(PEER_DIR)/Cargo.toml.tmp; \
	 else mv $(PEER_DIR)/Cargo.toml.tmp $(PEER_DIR)/Cargo.toml; fi
	@cmp -s peer/Cargo.lock $(PEER_DIR)/Cargo.lock || cp peer/Cargo.lock $(PEER_DIR)/Cargo.lock

$(PEER_BIN): peer-manifest peer/src/main.rs $(RUST_SRCS)
	$(CARGO) build --manifest-path $(PEER_DIR)/Cargo.toml

## serve: the same spike in a real Web Worker -- open the printed URL
serve: $(BUILD)/spike.mjs
	@echo "open http://localhost:$(PORT)/web/"
	@$(PYTHON) -m http.server $(PORT) --bind 127.0.0.1

$(BUILD)/spike.mjs: src/spike.c $(NOTIFY_SRC) js/fsync.js js/pthread_stub.js $(TCL_LIB) | $(EM_READY)
	$(EMCC) $(EMFLAGS) $(EMLDFLAGS) -sEXPORT_NAME=createSpike $(INCLUDES) \
	    src/spike.c $(NOTIFY)/tclemnotify.c $(TCL_LIB) -o $@

## fs: assemble the interpreter's filesystem under build/fs
fs: $(FS)/.stamp

# Three trees, copied rather than symlinked: emcc's file packager follows what
# it is given, and another-tacky must stay read-only.
#
# Tcl's encodings are the bulk of its library (4MB of tables for scripts nobody
# in a browser will paste). They stay for now -- trimming them is a size
# decision to take with a profiler, not a guess.
#
# The stamp tracks another-tacky's scripts and our own stand-ins, not only
# Tcl's configure. It used to track only configure, which meant the staged
# tree went stale the moment the backend changed underneath it -- and it did:
# a boot report kept naming `xmpprw`, a package deleted upstream weeks
# earlier, because the copy under build/ still had it.
$(FS)/.stamp: $(TCL_SRC)/unix/configure $(TCLLIB_DIR) $(STAGED_SRCS)
	rm -rf $(FS)
	mkdir -p $(FS)/tcl/tcllib $(FS)/tcl/wasm $(FS)/tcl/bin
	cp -r $(TCL_SRC)/library $(FS)/tcl/library
	for m in $(TCLLIB_MODULES); do cp -r $(TCLLIB)/$$m $(FS)/tcl/tcllib/$$m; done
	cp -r $(TACKY)/lib $(FS)/tcl/tacky
	cp -r tcl/stubs $(FS)/tcl/wasm/stubs
	cp $(EMBED_TCL) $(FS)/tcl/bin/
	touch $@

# The source tarballs, through another-tacky's own make: Tcl and tcllib are
# another-zippy's (its DEPSDIR is told where DEPS is; it also unpacks and
# patches tcllib there, which is the tree TCLLIB names), LibreSSL is deps.mk's
# (LIBRESSL_BUILD likewise). The paths are handed over absolute, since the
# sub-make runs in another-tacky/ and names its targets by them.
# MAKEOVERRIDES is emptied for these so this Makefile's command-line
# variables stay here: DEPS above is another-zippy's list of packages, and
# a caller's DEPS=<dir> (build.mk's) would otherwise reach it through MAKEFLAGS.
$(TCL_TAR) $(TCLLIB_DIR) $(SSL_TAR) $(SQLCIPHER_AMALG): MAKEOVERRIDES :=
$(TCL_TAR) $(TCLLIB_DIR):
	$(MAKE) -C $(TACKY) DEPSDIR=$(abspath $(DEPS)) $(abspath $@)

$(SSL_TAR):
	$(MAKE) -C $(TACKY) LIBRESSL_BUILD=$(abspath $(LIBRESSL_DIR)) $(abspath $@)

# The SQLCipher tree with its amalgamation generated: deps.mk's rule, which
# fetches the tarball by checksum, runs its configure with the tclsh the
# image has (deps.mk's TCLSH9) and makes sqlite3.c. Named by file, as the
# tarballs above are, so a tree the desktop build already made is used as it
# is (SQLCIPHER_DIR is deps.mk's SQLCIPHER_BUILD).
$(SQLCIPHER_AMALG):
	$(MAKE) -C $(TACKY) SQLCIPHER_BUILD=$(abspath $(SQLCIPHER_DIR)) $(abspath $@)

# LibreSSL's libcrypto, for wasm.
#
# Its cmake tree knows Emscripten (it turns assembly off and skips what a page
# has no use for), so this is the same configure as the desktop build's minus
# apps and tests, and only the `crypto` target is built: tackyomemo needs no TLS.
# The tarball is the desktop build's when it left one (deps.mk's
# LIBRESSL_BUILD), and fetched through it -- pinned by checksum -- when
# nothing did.
$(SSL_LIB): $(SSL_TAR) | $(EM_READY)
	mkdir -p $(BUILD)
	rm -rf $(SSL_SRC) $(SSL_OBJ)
	tar -xzf $(SSL_TAR) -C $(BUILD)
	$(EMCMAKE) cmake -S $(SSL_SRC) -B $(SSL_OBJ) \
	    -DCMAKE_BUILD_TYPE=Release -DCMAKE_POLICY_VERSION_MINIMUM=3.5 \
	    -DBUILD_SHARED_LIBS=OFF -DLIBRESSL_APPS=OFF -DLIBRESSL_TESTS=OFF \
	    -DENABLE_ASM=OFF -DCMAKE_C_FLAGS="-O2 -fexceptions"
	cmake --build $(SSL_OBJ) --target crypto -j

# The ratchet. Its own cmake tree, which is portable as it stands -- the only
# thing it is told is where the vendored protobuf-c headers are, the same thing
# the root Makefile tells it for the desktop build.
$(LIBOMEMO_LIB): | $(EM_READY)
	$(EMCMAKE) cmake -S $(LIBOMEMO_SRC) -B $(LIBOMEMO_OBJ) \
	    -DCMAKE_BUILD_TYPE=Release -DCMAKE_POLICY_VERSION_MINIMUM=3.5 \
	    -DBUILD_SHARED_LIBS=OFF -DBUILD_TESTING=OFF \
	    -DCMAKE_C_FLAGS="-O2 -fexceptions -I$(abspath $(PBC_SRC))"
	cmake --build $(LIBOMEMO_OBJ) -j

$(OMEMO_OBJDIR)/protobuf-c.o: $(PBC_SRC)/protobuf-c/protobuf-c.c | $(EM_READY)
	mkdir -p $(OMEMO_OBJDIR)
	$(EMCC) $(EMFLAGS) -w -I$(PBC_SRC) -c $< -o $@

$(OMEMO_OBJDIR)/%.o: $(OMEMO)/src/%.c $(SSL_LIB) | $(EM_READY)
	mkdir -p $(OMEMO_OBJDIR)
	$(EMCC) $(EMFLAGS) $(OMEMO_INCLUDES) -c $< -o $@

$(BUILD)/tackyomemo.o: $(OMEMO_TCL)/tackyomemo.c $(OMEMO)/include/tacky_omemo.h $(TCL_LIB) | $(EM_READY)
	$(EMCC) $(EMFLAGS) $(INCLUDES) -I$(OMEMO)/include -c $< -o $@

# tclotr: the OTRv3 engine (otr.c, over the libcrypto already linked through
# OMEMO_LIBS) and its Tcl glue, for secret chats in the browser.
$(BUILD)/tclotr.o: $(TCLOTR)/tclotr.c $(TCLOTR)/otr.h $(TCL_LIB) | $(EM_READY)
	$(EMCC) $(EMFLAGS) $(INCLUDES) -I$(TCLOTR) -c $< -o $@

$(BUILD)/otr.o: $(TCLOTR)/otr.c $(TCLOTR)/otr.h $(SSL_LIB) | $(EM_READY)
	$(EMCC) $(EMFLAGS) -I$(TCLOTR) -I$(SSL_SRC)/include -c $< -o $@

# tclcrypto: the push envelope and the hashcash, C over the same libcrypto.
$(BUILD)/tclcrypto.o: $(TCLCRYPTO)/tclcrypto.c $(SSL_LIB) $(TCL_LIB) | $(EM_READY)
	$(EMCC) $(EMFLAGS) $(INCLUDES) -I$(SSL_SRC)/include -c $< -o $@

# The sqlite3 Tcl package, in two objects: the amalgamation (third-party
# code, compiled quietly) and the Tcl binding beside it. tclsqlite.c includes
# "sqlite3.h", which `make sqlite3.c` writes next to the amalgamation.
$(BUILD)/sqlite3.o: $(SQLCIPHER_AMALG) | $(EM_READY)
	mkdir -p $(BUILD)
	$(EMCC) $(EMFLAGS) $(SQLITE_CFLAGS) -w -c $< -o $@

$(BUILD)/tclsqlite.o: $(SQLCIPHER_AMALG) $(TCL_LIB) | $(EM_READY)
	$(EMCC) $(EMFLAGS) $(SQLITE_CFLAGS) $(INCLUDES) -I$(SQLCIPHER_SRC) -c $(SQLCIPHER_TCLSRC) -o $@

# tackykeyring: the Tcl binding of tacky_keyring_* (the keyring file, Argon2id,
# XChaCha20-Poly1305, random bytes), the storage side's one C extension since
# Tcl owns SQLite; lib/tackykeyring/tackykeyring.tcl is the typed layer over it.
$(BUILD)/tackykeyring.o: $(EXT)/tackykeyring/tackykeyring.c $(EXT)/tackykeyring/tackykeyring.h $(EXT_COMMON)/another_tcl.h \
                 $(FFI)/include/tacky_ffi.h $(TCL_LIB) | $(EM_READY)
	$(EMCC) $(EMFLAGS) $(INCLUDES) $(EXT_INCLUDES) -c $< -o $@

# tackyxml: the XML boundary (tacky::xml::parse / write).
$(BUILD)/tackyxml.o: $(EXT)/tackyxml/tackyxml.c $(EXT)/tackyxml/tackyxml.h $(EXT_COMMON)/atcl_json.h \
                     $(EXT_COMMON)/another_tcl.h $(FFI)/include/tacky_ffi.h $(TCL_LIB) | $(EM_READY)
	$(EMCC) $(EMFLAGS) $(INCLUDES) $(EXT_INCLUDES) -c $< -o $@

# tackyhttp: the builtin transfer backend's client (tacky::http::*), linked so
# `package require tackyhttp` resolves; the worker's taco runs `-transfer none`.
$(BUILD)/tackyhttp.o: $(EXT)/tackyhttp/tackyhttp.c $(EXT)/tackyhttp/tackyhttp.h $(EXT_COMMON)/atcl_json.h \
                      $(EXT_COMMON)/another_tcl.h $(FFI)/include/tacky_ffi.h $(TCL_LIB) | $(EM_READY)
	$(EMCC) $(EMFLAGS) $(INCLUDES) $(EXT_INCLUDES) -c $< -o $@

# tackycore: the core's frames (tacky::core), which connection.tcl drives.
$(BUILD)/tackycore.o: $(EXT)/tackycore/tackycore.c $(EXT)/tackycore/tackycore.h $(EXT_COMMON)/atcl_json.h \
                      $(EXT_COMMON)/another_tcl.h $(FFI)/include/tacky_core.h $(FFI)/include/tacky_ffi.h \
                      $(TCL_LIB) | $(EM_READY)
	$(EMCC) $(EMFLAGS) $(INCLUDES) $(EXT_INCLUDES) -c $< -o $@

## rust: tacky-core for wasm -- the core, the session's browser driver and the keyring
rust: $(FFI_A)

#
# `-C panic=abort` is not a size tweak. Rust's emscripten target unwinds with
# the wasm exception proposal, which leaves `__cpp_exception` undefined against
# the exception runtime emcc links -- the archive simply will not link
# otherwise. Aborting is also the only honest answer in a browser backend:
# there is no thread boundary for a panic to stop at, and a half-unwound
# interpreter is worse than a dead one.
# `--lib`: the crate has a [[bin]] as well (its fake engine, for tests), and
# a crate type can only be handed to rustc for one target.
$(FFI_A): $(RUST_SRCS) | $(EM_READY)
	cd $(FFI) && CARGO_TARGET_DIR=$(abspath $(WASM_TARGET_DIR)) \
	    $(if $(WASM_RUSTC),RUSTC=$(WASM_RUSTC)) RUSTFLAGS="-C panic=abort" \
	    $(WASM_CARGO) rustc --lib --target $(RUST_TGT) \
	    --no-default-features --features browser --crate-type staticlib

# The same ingredients as tclboot, a different entry point: that one exposes a
# bare interpreter for the tests to poke at, this one boots the backend and
# runs its event loop. Two binaries rather than one with both, because a test
# that can `eval` anything is the opposite of what should be shipped to a page.
$(BUILD)/tacky.mjs: src/tacky.c $(NOTIFY_SRC) js/fsync.js js/pthread_stub.js \
                    $(EXT_OBJS) $(SQLITE_OBJS) $(OMEMO_LIBS) $(FFI_A) $(TCL_LIB) $(FS)/.stamp | $(EM_READY)
	$(EMCC) $(EMFLAGS) $(EMLDFLAGS) -sEXPORT_NAME=createTacky $(INCLUDES) \
	    --preload-file $(FS)@/ \
	    src/tacky.c $(NOTIFY)/tclemnotify.c $(EXT_OBJS) $(SQLITE_OBJS) $(OMEMO_LIBS) \
	    $(TCL_LIB) $(FFI_A) -o $@

$(BUILD)/tclboot.mjs: src/tclboot.c $(NOTIFY_SRC) js/fsync.js js/pthread_stub.js \
                      $(EXT_OBJS) $(SQLITE_OBJS) $(OMEMO_LIBS) $(FFI_A) $(TCL_LIB) $(FS)/.stamp | $(EM_READY)
	$(EMCC) $(EMFLAGS) $(EMLDFLAGS) -sEXPORT_NAME=createBoot $(INCLUDES) \
	    --preload-file $(FS)@/ \
	    src/tclboot.c $(NOTIFY)/tclemnotify.c $(EXT_OBJS) $(SQLITE_OBJS) $(OMEMO_LIBS) \
	    $(TCL_LIB) $(FFI_A) -o $@

# Tcl's own source, from the tarball another-zippy downloaded (or fetches
# above). Extracted rather than used in place: that tree carries another-zippy's
# native .o files, and a second architecture's objects must not land beside
# them.
$(TCL_SRC)/unix/configure: $(TCL_TAR)
	mkdir -p $(BUILD)
	tar -xzf $(TCL_TAR) -C $(BUILD)
	touch $@

# Two things had to be told to configure, both found by running it:
#
#   USE_ZLIB - Tcl's bundled zlib is only put on tclZlib.c's include path, so
#     tclEvent.c fails with "zlib.h file not found" as soon as configure picks
#     the internal copy. Emscripten's zlib port gives a header configure can
#     find, so it takes the system path instead and the question goes away.
#
#   no sys/epoll.h - emscripten ships one, so configure chooses the epoll
#     notifier, which then wants sys/queue.h, which emscripten does not ship.
#     The select notifier compiles, and either way it is replaced at runtime by
#     $(NOTIFY)/tclemnotify.c.
$(TCL_OBJ)/Makefile: $(TCL_SRC)/unix/configure | $(EM_READY)
	mkdir -p $(TCL_OBJ)
	cd $(TCL_OBJ) && $(EMCONF) ../tcl9.0.3/unix/configure \
	    --host=wasm32-unknown-emscripten \
	    --disable-shared --disable-load --prefix=/tclwasm \
	    CFLAGS="-O2 -sUSE_ZLIB=1" LDFLAGS="-sUSE_ZLIB=1" \
	    ac_cv_header_sys_epoll_h=no

$(TCL_LIB): $(TCL_OBJ)/Makefile | $(EM_READY)
	cd $(TCL_OBJ) && $(EMMAKE) $(MAKE) libtcl9.0.a

## clean: drop what we compile, keep the configured Tcl
clean:
	rm -f $(BUILD)/spike.mjs $(BUILD)/spike.wasm
	rm -f $(BUILD)/tclboot.mjs $(BUILD)/tclboot.wasm $(BUILD)/tclboot.data
	rm -f $(BUILD)/tacky.mjs $(BUILD)/tacky.wasm $(BUILD)/tacky.data
	rm -f $(EXT_OBJS) $(SQLITE_OBJS)
	rm -rf $(FS) $(OMEMO_OBJDIR)

## distclean: drop the whole build tree, Tcl included
distclean:
	rm -rf $(BUILD) peer/target
