# The browser backend: Tcl 9 under Emscripten.
#
# Stage 5 of the plan in ../README.md, and the one part of it that was a real
# unknown -- Tacky is event-loop driven and `tackyd-json.tcl` ends in
# `vwait forever`, but a browser thread cannot block. `make spike` answers that
# question and `make test` proves the answer.
#
# Nothing here writes into another-tacky. Tcl's source is the tarball zippy
# already downloaded, extracted into build/ and built there.

EMCC     ?= emcc
EMCONF   ?= emconfigure
EMMAKE   ?= emmake
NODE     ?= node
PYTHON   ?= python3
PORT     ?= 8099

TACKY    ?= ../../another-tacky
ATCL     ?= ../../another-tcl-libs
FFI      ?= ../../another-xmpp-ffi
CARGO    ?= cargo
TCL_TAR  := $(TACKY)/_build/deps/tcl9.0.3-src.tar.gz
BUILD    := build
TCL_SRC  := $(BUILD)/tcl9.0.3
TCL_OBJ  := $(BUILD)/tclwasm
TCL_LIB  := $(TCL_OBJ)/libtcl9.0.a
TCLLIB   := $(TACKY)/_build/deps/tcllib-2.0/modules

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
# WebSocket and timer callbacks. Dropping the default `sqlcipher` leaves plain
# bundled
# SQLite, which does compile under emcc and does run -- file-backed, WAL and
# all. That is the whole reason the browser gets the real storage layer rather
# than a second implementation of it.
RUST_TGT := wasm32-unknown-emscripten
RUST_OUT := ../../target/$(RUST_TGT)/debug
FFI_A    := $(RUST_OUT)/libanother_xmpp_ffi.a
RUST_SRCS := $(shell find $(FFI)/src ../../another-xmpp-storage/src \
                          ../../another-xmpp-session/src -name '*.rs' 2>/dev/null)
PEER_BIN := peer/target/debug/fakepeer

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

# Asyncify is what lets `vwait` hand the thread back to JavaScript; see
# another-tcl-libs/tclemnotify/tclemnotify.c. Without it `emscripten_sleep` is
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
#   websocket.js  the JavaScript half of Emscripten's WebSocket API, which the
#                 session driver in another-xmpp-session/src/browser binds
EMLDFLAGS := -sASYNCIFY -sASYNCIFY_STACK_SIZE=65536 \
           -sEXIT_RUNTIME=0 -sALLOW_MEMORY_GROWTH=1 \
           -sMODULARIZE=1 -sEXPORT_ES6=1 \
           -sEXPORTED_RUNTIME_METHODS=ccall,cwrap,UTF8ToString,stringToNewUTF8 \
           --js-library js/fsync.js -lwebsocket.js
# The Emscripten notifier is ours but not this client's: it is Tcl's C API with
# nothing browser-client-specific in it, so it lives with the other Tcl C code
# in another-tcl-libs and is compiled in from there (PROJECT.md 3).
NOTIFY   := $(ATCL)/tclemnotify
NOTIFY_SRC := $(NOTIFY)/tclemnotify.c $(NOTIFY)/tclemnotify.h

INCLUDES := -I$(TCL_SRC)/generic -I$(TCL_SRC)/unix -I$(TCL_OBJ) -Isrc -I$(NOTIFY)

# The extensions, compiled straight into the binary rather than loaded. Note
# the absence of -DUSE_TCL_STUBS: the stubs mechanism exists so one shared
# object can load into any Tcl 9, and there is no loading here at all. Without
# it `Tcl_InitStubs` is `Tcl_PkgInitStubsCheck`, which libtcl9.0.a provides.
EXT_INCLUDES := -I$(ATCL) -I$(ATCL)/axst -I$(ATCL)/axs
EXT_OBJS := $(BUILD)/axst.o $(BUILD)/axs.o

.PHONY: help all spike boot host rust peer test test-spike test-boot \
        test-connect test-host serve clean distclean fs

help:
	@grep -hE '^## ' $(MAKEFILE_LIST) | sed 's/^## //'

## all: everything below
all: spike boot host

## spike: the event-loop spike (build/spike.mjs + .wasm)
spike: $(BUILD)/spike.mjs

## boot: an interpreter with its script library, tcllib and Tacky's scripts
boot: $(BUILD)/tclboot.mjs

## host: the browser backend itself -- Tacky behind a postMessage pipe
host: $(BUILD)/tacky.mjs

## test: every exit test under node
test: test-spike test-boot test-connect test-host

## test-spike: the event-loop spike
test-spike: $(BUILD)/spike.mjs
	$(NODE) test/spike.mjs

## test-boot: the script library, tcllib and Tacky's own packages
test-boot: $(BUILD)/tclboot.mjs
	$(NODE) test/boot.mjs

## test-connect: a real XMPP session against the in-process peer
test-connect: $(BUILD)/tclboot.mjs $(PEER_BIN)
	$(NODE) test/connect.mjs

## test-host: the JSON protocol over the worker's own pipe
test-host: $(BUILD)/tacky.mjs
	$(NODE) test/host.mjs

## peer: the fake XMPP server the connection test dials (a host binary)
peer: $(PEER_BIN)

# Built for the host, not for wasm: it is the other end of the connection.
# `another-xmpp-session`'s own `FakePeer`, which the desktop runner's tests use
# too -- one peer, two drivers.
$(PEER_BIN): peer/src/main.rs peer/Cargo.toml $(RUST_SRCS)
	$(CARGO) build --manifest-path peer/Cargo.toml

## serve: the same spike in a real Web Worker -- open the printed URL
serve: $(BUILD)/spike.mjs
	@echo "open http://localhost:$(PORT)/web/"
	@$(PYTHON) -m http.server $(PORT) --bind 127.0.0.1

$(BUILD)/spike.mjs: src/spike.c $(NOTIFY_SRC) js/fsync.js $(TCL_LIB)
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
$(FS)/.stamp: $(TCL_SRC)/unix/configure $(STAGED_SRCS)
	rm -rf $(FS)
	mkdir -p $(FS)/tcl/tcllib $(FS)/tcl/wasm $(FS)/tcl/bin
	cp -r $(TCL_SRC)/library $(FS)/tcl/library
	for m in $(TCLLIB_MODULES); do cp -r $(TCLLIB)/$$m $(FS)/tcl/tcllib/$$m; done
	cp -r $(TACKY)/lib $(FS)/tcl/tacky
	cp -r tcl/stubs $(FS)/tcl/wasm/stubs
	cp $(EMBED_TCL) $(FS)/tcl/bin/
	touch $@

$(BUILD)/axst.o: $(ATCL)/axst/axst.c $(ATCL)/axst/axst.h $(ATCL)/another_tcl.h \
                 $(FFI)/include/another_xmpp_ffi.h $(TCL_LIB)
	$(EMCC) $(EMFLAGS) $(INCLUDES) $(EXT_INCLUDES) -c $< -o $@

$(BUILD)/axs.o: $(ATCL)/axs/axs.c $(ATCL)/axs/axs.h $(ATCL)/axst/axst.h $(ATCL)/another_tcl.h \
                $(FFI)/include/another_xmpp_ffi.h $(TCL_LIB)
	$(EMCC) $(EMFLAGS) $(INCLUDES) $(EXT_INCLUDES) -c $< -o $@

## rust: the FFI archive for wasm (storage half only, plain SQLite)
rust: $(FFI_A)

#
# `-C panic=abort` is not a size tweak. Rust's emscripten target unwinds with
# the wasm exception proposal, which leaves `__cpp_exception` undefined against
# the exception runtime emcc links -- the archive simply will not link
# otherwise. Aborting is also the only honest answer in a browser backend:
# there is no thread boundary for a panic to stop at, and a half-unwound
# interpreter is worse than a dead one.
$(FFI_A): $(RUST_SRCS) $(FFI)/Cargo.toml
	cd $(FFI) && RUSTFLAGS="-C panic=abort" $(CARGO) rustc --target $(RUST_TGT) \
	    --no-default-features --features browser --crate-type staticlib

# The same ingredients as tclboot, a different entry point: that one exposes a
# bare interpreter for the tests to poke at, this one boots the backend and
# runs its event loop. Two binaries rather than one with both, because a test
# that can `eval` anything is the opposite of what should be shipped to a page.
$(BUILD)/tacky.mjs: src/tacky.c $(NOTIFY_SRC) js/fsync.js \
                    $(EXT_OBJS) $(FFI_A) $(TCL_LIB) $(FS)/.stamp
	$(EMCC) $(EMFLAGS) $(EMLDFLAGS) -sEXPORT_NAME=createTacky $(INCLUDES) \
	    --preload-file $(FS)@/ \
	    src/tacky.c $(NOTIFY)/tclemnotify.c $(EXT_OBJS) $(TCL_LIB) $(FFI_A) -o $@

$(BUILD)/tclboot.mjs: src/tclboot.c $(NOTIFY_SRC) js/fsync.js \
                      $(EXT_OBJS) $(FFI_A) $(TCL_LIB) $(FS)/.stamp
	$(EMCC) $(EMFLAGS) $(EMLDFLAGS) -sEXPORT_NAME=createBoot $(INCLUDES) \
	    --preload-file $(FS)@/ \
	    src/tclboot.c $(NOTIFY)/tclemnotify.c $(EXT_OBJS) $(TCL_LIB) $(FFI_A) -o $@

# Tcl's own source, from the tarball zippy downloaded. Extracted rather than
# used in place: that tree carries zippy's native .o files, and a second
# architecture's objects must not land beside them.
$(TCL_SRC)/unix/configure: $(TCL_TAR)
	@test -f "$(TCL_TAR)" || { \
	    echo "$(TCL_TAR) is missing. Fetch it with the backend's own build:"; \
	    echo "    make -C $(TACKY) lib"; exit 1; }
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
$(TCL_OBJ)/Makefile: $(TCL_SRC)/unix/configure
	mkdir -p $(TCL_OBJ)
	cd $(TCL_OBJ) && $(EMCONF) ../tcl9.0.3/unix/configure \
	    --host=wasm32-unknown-emscripten \
	    --disable-shared --disable-load --prefix=/tclwasm \
	    CFLAGS="-O2 -sUSE_ZLIB=1" LDFLAGS="-sUSE_ZLIB=1" \
	    ac_cv_header_sys_epoll_h=no

$(TCL_LIB): $(TCL_OBJ)/Makefile
	cd $(TCL_OBJ) && $(EMMAKE) $(MAKE) libtcl9.0.a

## clean: drop what we compile, keep the configured Tcl
clean:
	rm -f $(BUILD)/spike.mjs $(BUILD)/spike.wasm
	rm -f $(BUILD)/tclboot.mjs $(BUILD)/tclboot.wasm $(BUILD)/tclboot.data
	rm -f $(BUILD)/tacky.mjs $(BUILD)/tacky.wasm $(BUILD)/tacky.data
	rm -f $(EXT_OBJS)
	rm -rf $(FS)

## distclean: drop the whole build tree, Tcl included
distclean:
	rm -rf $(BUILD) peer/target
