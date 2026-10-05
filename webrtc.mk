# webrtc.mk -- the libwebrtc media backend of the Tauri shell, from this clone.
#
#   make webrtc                       # the root Makefile's way in (after libtacky)
#   make -f webrtc.mk linux-so        # the same, told where things are
#
# The shell is built for the `webrtc` media backend and nothing else: its
# app.rs passes `-media-backend webrtc -webrtc-lib <beside the executable>` on
# every start and the backend refuses to start without the file, so the
# AppImage carries libtacky_webrtc.so beside the binary (docker/appimage.sh).
# This is the Linux half of the superproject's webrtc.mk, pointed at the
# nested backend: the wrapper is the backend's native/tacky-media/webrtc, the frame
# stream its native/tacky-media/framestream, the interpreter the one
# tcl.mk built for libtacky.a, and everything fetched or built lands
# under build/.
#
# THE FOUR PIECES:
#
#   1. libwebrtc itself: the prebuilt static archive of
#      shiguredo-webrtc-build/webrtc-build (an unmodified upstream checkout,
#      WebRTC's BSD-3-Clause), pinned by release and checksum. A libwebrtc
#      build is a 30 GB depot_tools checkout and hours of compiling; nobody
#      outside Chromium does that for a client.
#   2. Chromium's clang and the libc++ sources at the commits the archive's
#      VERSIONS file names: the archive carries its own libc++ (std::__Cr,
#      ABI v2, its own __config_site), so the wrapper is compiled
#      -nostdinc++ against the same headers by the same compiler and linked
#      -nostdlib++. The image's gcc would not link, and another libc++ would
#      link and then disagree about object layout at run time.
#   3. rtc-mv, the frame stream the video path writes into (the pin the
#      backend's media library carries).
#   4. the wrapper, tacky-media/webrtc: the media API of the backend's
#      lib/tackymedia/media.tcl over libwebrtc's PeerConnection API, a Tcl
#      extension loaded by path.
#
# The release, checksums and clang package are the backend's
# platforms/webrtc.mk's (libtacky/platforms/webrtc.mk, which also builds the
# Android library for `make webrtc-android`), where a new pin is taken
# first, and the wrapper's README names the same release.

TACKY   ?= libtacky
BACKEND ?= build/backend

WEBRTC_RELEASE      ?= m154.8037.1.1
WEBRTC_LINUX_ASSET  ?= webrtc.ubuntu-22.04_x86_64.tar.gz
WEBRTC_LINUX_SHA256 ?= e750206be6eed2b8b3dd91bd497112eb104a77fa9fafde6fa8d1fb126b8b2201
WEBRTC_BASE_URL     ?= https://github.com/shiguredo-webrtc-build/webrtc-build/releases/download/$(WEBRTC_RELEASE)

WEBRTC_CLANG_PKG    ?= clang-llvmorg-24-init-3796-g20e97c4b-2.tar.xz
WEBRTC_CLANG_SHA256 ?= 86d53b33007a35695645e3867589a20f6f8aeedd146331e1a2ec8fd371e05ea2
WEBRTC_CLANG_URL    ?= https://commondatastorage.googleapis.com/chromium-browser-clang/Linux_x64/$(WEBRTC_CLANG_PKG)

# One directory per release, so bumping the pin cannot half-update a tree.
WEBRTC_PREBUILT ?= $(BACKEND)/webrtc/$(WEBRTC_RELEASE)
WEBRTC_DL       := $(WEBRTC_PREBUILT)/download
WEBRTC_CLANG_DIR     := $(WEBRTC_PREBUILT)/clang
WEBRTC_LINUX_DIR     := $(WEBRTC_PREBUILT)/linux-x86_64
WEBRTC_LINUX_LIB     := $(WEBRTC_LINUX_DIR)/lib/libwebrtc.a
WEBRTC_LIBCXX_DIR    := $(WEBRTC_PREBUILT)/libcxx
WEBRTC_LIBCXXABI_DIR := $(WEBRTC_PREBUILT)/libcxxabi
WEBRTC_BTLIBCXX_DIR  := $(WEBRTC_PREBUILT)/buildtools-libcxx
# The archive's VERSIONS, which names the libc++ commits: the Linux one's,
# or the Android one's when only that is unpacked (make webrtc-android in
# the android image, before any Linux build), as the backend's
# platforms/webrtc.mk picks it.
WEBRTC_VERSIONS      := $(firstword $(wildcard $(WEBRTC_LINUX_DIR)/VERSIONS \
                            $(WEBRTC_PREBUILT)/android/VERSIONS) $(WEBRTC_LINUX_DIR)/VERSIONS)

WEBRTC_SRC        ?= $(TACKY)/native/tacky-media/webrtc
# The frame stream the wrapper writes decoded video into: the backend's own
# copy of rtc-mv's writer (native/tacky-media/framestream), so the webrtc build
# needs no rtc-mv, which left the backend for another-rtc.
RTCMV_SRC         ?= $(TACKY)/native/tacky-media/framestream
WEBRTC_TCL_PREFIX ?= $(BACKEND)/tacky/local
WEBRTC_BUILD      ?= $(BACKEND)/webrtc-build
LINUX_SO          ?= $(BACKEND)/root/dist/libtacky_webrtc.so

CMAKE ?= cmake
JOBS  ?= $(shell nproc)

.PHONY: linux-so stage-linux fetch-linux libcxx check-wrapper clean-webrtc
.DEFAULT_GOAL := linux-so

# Download, check, unpack. --fail so an error page is not saved as a tarball,
# the checksum before the unpack so a truncated download cannot half-populate
# the tree.
$(WEBRTC_DL)/$(WEBRTC_LINUX_ASSET):
	mkdir -p $(@D)
	curl -fsSL --retry 5 --retry-delay 10 -o $@.part $(WEBRTC_BASE_URL)/$(WEBRTC_LINUX_ASSET)
	printf '%s  %s\n' "$(WEBRTC_LINUX_SHA256)" "$@.part" | sha256sum -c -
	mv -f $@.part $@

$(WEBRTC_LINUX_LIB): $(WEBRTC_DL)/$(WEBRTC_LINUX_ASSET)
	rm -rf $(WEBRTC_LINUX_DIR)
	mkdir -p $(WEBRTC_LINUX_DIR)
	tar xzf $< -C $(WEBRTC_LINUX_DIR) --strip-components=1
	@test -f $@ || { echo "webrtc.mk: $(WEBRTC_LINUX_ASSET) has no lib/libwebrtc.a"; exit 1; }
	@touch $@

$(WEBRTC_LINUX_DIR)/VERSIONS: $(WEBRTC_LINUX_LIB)

fetch-linux: $(WEBRTC_LINUX_LIB)

$(WEBRTC_DL)/$(WEBRTC_CLANG_PKG):
	mkdir -p $(@D)
	curl -fsSL --retry 5 --retry-delay 10 -o $@.part $(WEBRTC_CLANG_URL)
	printf '%s  %s\n' "$(WEBRTC_CLANG_SHA256)" "$@.part" | sha256sum -c -
	mv -f $@.part $@

$(WEBRTC_CLANG_DIR)/bin/clang++: $(WEBRTC_DL)/$(WEBRTC_CLANG_PKG)
	rm -rf $(WEBRTC_CLANG_DIR)
	mkdir -p $(WEBRTC_CLANG_DIR)
	tar xJf $< -C $(WEBRTC_CLANG_DIR)
	@test -f $@ || { echo "webrtc.mk: $(WEBRTC_CLANG_PKG) has no bin/clang++"; exit 1; }
	@touch $@

# The libc++ sources, from gitiles at the commits the archive's VERSIONS
# names -- so bumping WEBRTC_RELEASE moves them with it. gitiles generates
# the tarball on request, so there is no checksum (and it answers 503 when
# busy, hence the retries into a file rather than a pipe); the check is that the
# files the wrapper names came out. $(1) the VERSIONS key holding the URL,
# $(2) the one holding the commit, $(3) the directory, $(4) a path inside the
# repository or empty, $(5) a file that must exist afterwards.
#
# WEBRTC_LIBCXX_SEED=<dir> names a directory that already holds the three
# trees (libcxx/, libcxxabi/, buildtools-libcxx/ of this release -- the
# superproject's third_party/webrtc/<release>, or an earlier build/ of this
# clone): they are copied from there instead, for the days gitiles answers
# every request with 503.
WEBRTC_LIBCXX_SEED ?=
define fetch-gitiles
	@set -eu; v=$(WEBRTC_VERSIONS); \
	if [ -n "$(WEBRTC_LIBCXX_SEED)" ] && [ -e "$(WEBRTC_LIBCXX_SEED)/$(notdir $(3))" ]; then \
	  echo "  $(3) <- $(WEBRTC_LIBCXX_SEED)/$(notdir $(3))"; \
	  rm -rf $(3); cp -a "$(WEBRTC_LIBCXX_SEED)/$(notdir $(3))" $(3); \
	  test -e $(5) || { echo "webrtc.mk: $(5) is not in the seed"; exit 1; }; \
	  exit 0; \
	fi; \
	url=$$(sed -n "s/^$(1)=//p" $$v); commit=$$(sed -n "s/^$(2)=//p" $$v); \
	[ -n "$$url" ] && [ -n "$$commit" ] || { echo "webrtc.mk: $(1)/$(2) missing from $$v"; exit 1; }; \
	url=$${url%.git}; \
	echo "  $(3) <- $$url @ $$commit $(4)"; \
	rm -rf $(3); mkdir -p $(3); \
	curl -fsSL --retry 8 --retry-delay 15 --retry-all-errors -o $(3).tar.gz.part \
	    "$$url/+archive/$$commit$(4).tar.gz"; \
	tar xzf $(3).tar.gz.part -C $(3); rm -f $(3).tar.gz.part; \
	test -e $(5) || { echo "webrtc.mk: $(5) did not come out of that archive"; exit 1; }
endef

$(WEBRTC_LIBCXX_DIR)/include/__config: $(WEBRTC_VERSIONS)
	$(call fetch-gitiles,WEBRTC_SRC_THIRD_PARTY_LIBCXX_SRC_URL,WEBRTC_SRC_THIRD_PARTY_LIBCXX_SRC_COMMIT,$(WEBRTC_LIBCXX_DIR),,$@)

$(WEBRTC_LIBCXXABI_DIR)/include/cxxabi.h: $(WEBRTC_VERSIONS)
	$(call fetch-gitiles,WEBRTC_SRC_THIRD_PARTY_LIBCXXABI_SRC_URL,WEBRTC_SRC_THIRD_PARTY_LIBCXXABI_SRC_COMMIT,$(WEBRTC_LIBCXXABI_DIR),,$@)

$(WEBRTC_BTLIBCXX_DIR)/__config_site: $(WEBRTC_VERSIONS)
	$(call fetch-gitiles,WEBRTC_SRC_BUILDTOOLS_URL,WEBRTC_SRC_BUILDTOOLS_COMMIT,$(WEBRTC_BTLIBCXX_DIR),/third_party/libc%2B%2B,$@)

WEBRTC_LIBCXX_FILES := $(WEBRTC_LIBCXX_DIR)/include/__config \
                       $(WEBRTC_LIBCXXABI_DIR)/include/cxxabi.h \
                       $(WEBRTC_BTLIBCXX_DIR)/__config_site
# Left newer than VERSIONS (a seed is copied with its own mtimes), so a make
# that holds them to it -- the backend's platforms/webrtc.mk, which the
# android build runs over the same trees -- takes them as they are.
libcxx: $(WEBRTC_LIBCXX_FILES)
	@for f in $(WEBRTC_LIBCXX_FILES); do [ "$$f" -nt $(WEBRTC_VERSIONS) ] || touch "$$f"; done

check-wrapper:
	@test -f $(WEBRTC_SRC)/CMakeLists.txt || { \
	  echo "webrtc.mk: no wrapper sources at $(WEBRTC_SRC): the backend is not checked out."; \
	  echo "    make tacky-checkout"; exit 1; }
	@test -f $(RTCMV_SRC)/src/rtcmv_stream.c || { \
	  echo "webrtc.mk: no frame-stream writer at $(RTCMV_SRC) (the backend's native/tacky-media/framestream)"; \
	  echo "    make tacky-checkout"; exit 1; }

# The wrapper finds libwebrtc, clang and the libc++ sources under its own
# third_party/ (its CMakeLists names these paths; its .gitignore excludes
# them), so what was fetched is linked in there rather than copied: two
# copies of a 700 MB archive are not a saving of anything.
stage-linux: $(WEBRTC_LINUX_LIB) $(WEBRTC_CLANG_DIR)/bin/clang++ $(WEBRTC_LIBCXX_FILES) check-wrapper
	mkdir -p $(WEBRTC_SRC)/third_party
	ln -sfn $(abspath $(WEBRTC_CLANG_DIR)) $(WEBRTC_SRC)/third_party/clang
	ln -sfn $(abspath $(WEBRTC_LIBCXX_DIR)) $(WEBRTC_SRC)/third_party/libcxx
	ln -sfn $(abspath $(WEBRTC_LIBCXXABI_DIR)) $(WEBRTC_SRC)/third_party/libcxxabi
	ln -sfn $(abspath $(WEBRTC_BTLIBCXX_DIR)) $(WEBRTC_SRC)/third_party/buildtools-libcxx
	ln -sfn $(abspath $(WEBRTC_LINUX_DIR)) $(WEBRTC_SRC)/third_party/webrtc

# The library loads into the interpreter libtacky.a carries, so it is built
# against that one's headers and stubs: another Tcl's is a stubs-table
# mismatch that shows up as a crash on load.
linux-so: check-wrapper stage-linux
	@test -f $(WEBRTC_TCL_PREFIX)/include/tcl.h || { \
	  echo "webrtc.mk: no Tcl headers at $(WEBRTC_TCL_PREFIX): build libtacky.a first (make libtacky)"; exit 1; }
	$(CMAKE) -S $(WEBRTC_SRC) -B $(WEBRTC_BUILD) -G Ninja \
	    -DCMAKE_BUILD_TYPE=Release \
	    -DTCL_PREFIX=$(abspath $(WEBRTC_TCL_PREFIX)) \
	    -DRTCMV_SRC=$(abspath $(RTCMV_SRC))
	$(CMAKE) --build $(WEBRTC_BUILD) -j $(JOBS)
	mkdir -p $(dir $(LINUX_SO))
	cp -f $(WEBRTC_BUILD)/libtacky_webrtc.so $(LINUX_SO)
	@ls -l $(LINUX_SO)

clean-webrtc:
	rm -rf $(WEBRTC_BUILD)
