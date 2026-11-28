# This client's build image: everything `make docker-build` needs to turn a
# clone of this repository -- the UI, the wasm worker, the Tauri shell and the
# backend nested at libtacky/ -- into dist/web, the web tarball and the Tauri
# AppImage, with nothing else on disk. Driven by docker/run.sh, which builds
# it as anotherim-js-build:web (this client's own tag: a workspace image of
# the same name would be rebuilt by every tree that shares it).
#
# The layers are the superproject's docker/linux.Dockerfile and
# docker/tauri.Dockerfile folded into one, minus what only the workspace
# builds (the Qt kit, Go, PostgreSQL): the backend's toolchain (Tcl 9, cmake,
# ninja, LibreSSL's build dependencies, the a/v stack's), the wasm toolchain
# (emsdk's emscripten and a Rust with the wasm32-unknown-emscripten std), node for
# the UI, and WebKitGTK with the AppImage tooling for the shell.
#
# The AppImage's glibc floor is this distribution's: Tauri needs
# webkit2gtk-4.1 and libsoup3, which no older enterprise distribution
# carries. WebKitGTK itself travels inside the bundle (docker/appimage.sh).
#
# Pinned by digest; take a new one from
# `docker buildx imagetools inspect debian:trixie-slim`.
FROM docker.io/library/debian:trixie-slim@sha256:d7e12182ce18b85b93007c1dedf31f2d29e01ccf3182cc4017c709b6259bc132

ENV DEBIAN_FRONTEND=noninteractive

# The backend. The ones that are not obvious:
#
#   tcl9.0, tcl9.0-dev, tcllib  the backend's own suites and the system Tcl its
#                        shared extensions build against; libtacky.a carries
#                        another-zippy's static Tcl, built from its tarball
#   no libssl-dev: the tree's crypto library is LibreSSL, which the backend's
#                        deps.mk builds from its pinned tarball; leaving the
#                        distribution's out is what proves nothing reaches for it
#   libspeexdsp-dev      rtc-ma vendors speexdsp's jitter.c but includes
#                        <speex/speex_jitter.h> from the system
#   nasm                 libvpx's x86 assembly (rtc-mv)
#   libx11-dev & co.     another-zippy's Tk, for the backend's reference client
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        build-essential pkg-config cmake ninja-build ccache \
        git curl ca-certificates zip unzip xz-utils bzip2 file patch perl \
        diffutils nasm python3 \
        tcl9.0 tcl9.0-dev tcllib \
        zlib1g-dev libspeexdsp-dev libdbus-1-dev libglib2.0-dev \
        libx11-dev libxext-dev libxss-dev libxft-dev libfontconfig-dev libfreetype-dev \
    && rm -rf /var/lib/apt/lists/*

# The browser client: node and npm for the UI (emscripten, which compiles
# Tcl, the extensions and the crates to wasm for worker/, is emsdk's, below).
#
# The shell: webkit2gtk-4.1 and libsoup-3.0 are what Tauri v2 links on Linux;
# librsvg2-dev and libayatana-appindicator3-dev are what its build script
# looks for. The rest is what linuxdeploy's GTK plugin reaches for while it
# bundles (the schema compiler, the pixbuf loader query, the SVG loader, an
# icon theme), and patchelf for the WebKit helpers docker/appimage.sh deploys.
#
# python3-gi and the typelibs are the WebKit smoke's (tools/smoke-webkit.py,
# `make webkit-smoke`), which renders ui/dist in this same engine; chromium
# is the browser smokes' (`make web-smoke`, `scale-smoke`, `bench-store`),
# which ran on the host until every target moved in here.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        nodejs npm \
        libwebkit2gtk-4.1-dev libjavascriptcoregtk-4.1-dev \
        libsoup-3.0-dev librsvg2-dev libayatana-appindicator3-dev libgtk-3-dev \
        libglib2.0-bin libgdk-pixbuf2.0-bin librsvg2-common adwaita-icon-theme \
        desktop-file-utils patchelf \
        python3-gi python3-gi-cairo gir1.2-webkit2-4.1 gir1.2-gtk-3.0 libgtk-3-bin \
        fonts-dejavu-core fonts-noto-color-emoji \
        chromium \
    && rm -rf /var/lib/apt/lists/*

# Rust, from rustup, one toolchain for everything: the backend's crates
# inside libtacky.a, the Tauri shell, the fake peer, the embed test, and,
# with its wasm32-unknown-emscripten std, the worker's wasm archive, so one
# standard library meets itself in every link. Tauri's dependency tree does
# not keep to the backend's 1.85 floor (yoke-derive 0.8.3 calls an inherent
# stabilised in 1.87), which is why it is rustup's and not the
# distribution's 1.85.
#
# Until 2026-11 the wasm archive had a second toolchain, 1.85.1, the newest
# whose emscripten target still linked against Debian's emscripten 3.1.69
# and its binaryen 120; emsdk's (below) is what lets the one toolchain build
# it. ANOTHER_IM_WASM_CARGO / ANOTHER_IM_WASM_RUSTC (the names worker/Makefile
# reads) still name it, by path: rustup's cargo proxy is what they replace,
# and the build's toolchain check reads the rustc's sysroot.
#
# CARGO_HOME is set for these RUNs and not kept: docker/run.sh runs as the
# invoking user, who cannot write a root-owned registry; run.sh points
# CARGO_HOME under build/ instead. Only the binaries go on PATH.
ARG RUST_VERSION=1.99.1
ENV RUSTUP_HOME=/opt/rustup
ENV PATH=/opt/cargo/bin:$PATH
# rustup-init pinned by version and checksum, as common.Dockerfile pins it
# (the 2026-09-29 review, M5: this piped whatever the installer URL served).
ARG RUSTUP_VERSION=1.29.2
ARG RUSTUP_SHA256=5be191e8c70a5007074254cb74d78dbfdd25cd5a61c27de7b8e5410122ec24f4
RUN curl -fsSL -o /tmp/rustup-init.sh \
        https://static.rust-lang.org/rustup/archive/${RUSTUP_VERSION}/x86_64-unknown-linux-gnu/rustup-init \
    && printf '%s  %s\n' "${RUSTUP_SHA256}" /tmp/rustup-init.sh | sha256sum -c - \
    && chmod +x /tmp/rustup-init.sh \
    && CARGO_HOME=/opt/cargo /tmp/rustup-init.sh -y --no-modify-path \
        --profile minimal --default-toolchain ${RUST_VERSION} \
        --target wasm32-unknown-emscripten \
    && rm -f /tmp/rustup-init.sh \
    && chmod -R a+rX /opt/rustup /opt/cargo
ENV ANOTHER_IM_WASM_CARGO=/opt/rustup/toolchains/${RUST_VERSION}-x86_64-unknown-linux-gnu/bin/cargo
ENV ANOTHER_IM_WASM_RUSTC=/opt/rustup/toolchains/${RUST_VERSION}-x86_64-unknown-linux-gnu/bin/rustc

# The Tauri CLI, pinned, `--locked` so its own dependency tree is the one its
# authors tested.
ARG TAURI_CLI_VERSION=2.12.4
RUN CARGO_HOME=/opt/cargo cargo install --locked tauri-cli --version ${TAURI_CLI_VERSION} \
    && rm -rf /opt/cargo/registry /opt/cargo/git \
    && chmod -R a+rX /opt/cargo

# Emscripten from emsdk, pinned by its release tag and the commit that tag
# names: emsdk then installs that release's LLVM, binaryen and emscripten
# (and the node it runs them on), whose hashes the tag's
# emscripten-releases-tags.json fixes. Debian's emscripten 3.1.69 (binaryen
# 120) was what held the worker's Rust at 1.85.1: a newer Rust's emscripten
# target emits what that binaryen and that libc no longer accept. 6.0.13 is
# the release libtacky's 1.2 line proved with Rust 1.99.1 (L10, 2026-11-02).
#
# The cache is complete for this tree's builds: emsdk's prebuilt sysroot and
# the zlib port Tcl links with -sUSE_ZLIB=1, built here (its build tree
# dropped), so no build fetches or compiles a library at run time. It is left
# world-writable because emcc keeps memo files there (symbol lists, compiled
# JS libraries) as the invoking user; those last only as long as the
# container. With the cache usable as it is, worker/Makefile no longer keeps
# a copy of it under worker/build/ (that was for Debian's read-only, frozen
# one), and EM_CONFIG is emsdk's own.
ARG EMSDK_VERSION=6.0.13
ARG EMSDK_COMMIT=35659964bc2762fffec0d257997fb61475f765b7
RUN git clone --depth 1 --branch ${EMSDK_VERSION} https://github.com/emscripten-core/emsdk /opt/emsdk \
    && test "$(git -C /opt/emsdk rev-parse HEAD)" = "${EMSDK_COMMIT}" \
    && cd /opt/emsdk && ./emsdk install ${EMSDK_VERSION} && ./emsdk activate ${EMSDK_VERSION} \
    && rm -rf /opt/emsdk/.git /opt/emsdk/downloads/* \
    && EM_CONFIG=/opt/emsdk/.emscripten /opt/emsdk/upstream/emscripten/embuilder build zlib \
    && rm -rf /opt/emsdk/upstream/emscripten/cache/build \
    && chmod -R a+rX /opt/emsdk && chmod -R a+rwX /opt/emsdk/upstream/emscripten/cache
ENV EMSDK=/opt/emsdk
ENV EM_CONFIG=/opt/emsdk/.emscripten
ENV PATH=/opt/emsdk/upstream/emscripten:$PATH

# The AppImage tools, pinned by release (or commit) and checksum. They are
# AppImages themselves; extract-and-run spares them /dev/fuse. Tauri's own
# AppImage bundler is not used: it downloads linuxdeploy and three plugins at
# packaging time from moving branches and cannot be told --exclude-library
# (docker/appimage.sh says what that broke).
ENV APPIMAGE_EXTRACT_AND_RUN=1
ARG LINUXDEPLOY_RELEASE=1-alpha-20251107-1
ARG LINUXDEPLOY_SHA256=c20cd71e3a4e3b80c3483cef793cda3f4e990aca14014d23c544ca3ce1270b4d
ARG LINUXDEPLOY_GTK_COMMIT=7a3fbc31a9e5075073ff8790f26effbac5f84453
ARG LINUXDEPLOY_GTK_SHA256=b0f4cbc684a0103a9651f0955b635eaea0096b3a66c0f5a2c2aa337960375171
ARG LINUXDEPLOY_GST_COMMIT=2a2e67491c32995a3f279ad0ecbe77abd512b42a
ARG LINUXDEPLOY_GST_SHA256=c107b49d84edbffc6ab226ed1007e0626a4f7aa2c3a36b7782bef62351d49e94
ARG APPIMAGETOOL_RELEASE=1.9.1
ARG APPIMAGETOOL_SHA256=ed4ce84f0d9caff66f50bcca6ff6f35aae54ce8135408b3fa33abfc3cb384eb0
RUN base=https://github.com/linuxdeploy \
    && curl -sSLf -o /usr/local/bin/linuxdeploy \
        $base/linuxdeploy/releases/download/${LINUXDEPLOY_RELEASE}/linuxdeploy-x86_64.AppImage \
    && curl -sSLf -o /usr/local/bin/linuxdeploy-plugin-gtk \
        https://raw.githubusercontent.com/linuxdeploy/linuxdeploy-plugin-gtk/${LINUXDEPLOY_GTK_COMMIT}/linuxdeploy-plugin-gtk.sh \
    && curl -sSLf -o /usr/local/bin/linuxdeploy-plugin-gstreamer \
        https://raw.githubusercontent.com/linuxdeploy/linuxdeploy-plugin-gstreamer/${LINUXDEPLOY_GST_COMMIT}/linuxdeploy-plugin-gstreamer.sh \
    && curl -sSLf -o /usr/local/bin/appimagetool \
        https://github.com/AppImage/appimagetool/releases/download/${APPIMAGETOOL_RELEASE}/appimagetool-x86_64.AppImage \
    && printf '%s  %s\n' \
        "${LINUXDEPLOY_SHA256}"     /usr/local/bin/linuxdeploy \
        "${LINUXDEPLOY_GTK_SHA256}" /usr/local/bin/linuxdeploy-plugin-gtk \
        "${LINUXDEPLOY_GST_SHA256}" /usr/local/bin/linuxdeploy-plugin-gstreamer \
        "${APPIMAGETOOL_SHA256}"    /usr/local/bin/appimagetool \
        | sha256sum -c - \
    && chmod +x /usr/local/bin/linuxdeploy /usr/local/bin/linuxdeploy-plugin-gtk \
        /usr/local/bin/linuxdeploy-plugin-gstreamer /usr/local/bin/appimagetool

# The type-2 runtime prepended to the finished AppImage, staged from a dated
# release rather than fetched by appimagetool from `continuous` at packaging.
ARG APPIMAGE_RUNTIME_RELEASE=20251108
ARG APPIMAGE_RUNTIME_SHA256=2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d
ENV APPIMAGE_RUNTIME_FILE=/usr/local/share/appimage/runtime-x86_64
RUN mkdir -p "$(dirname "${APPIMAGE_RUNTIME_FILE}")" \
    && curl -sSLf -o "${APPIMAGE_RUNTIME_FILE}" \
        https://github.com/AppImage/type2-runtime/releases/download/${APPIMAGE_RUNTIME_RELEASE}/runtime-x86_64 \
    && printf '%s  %s\n' "${APPIMAGE_RUNTIME_SHA256}" "${APPIMAGE_RUNTIME_FILE}" \
        | sha256sum -c -

# The backend's Makefile reads these for the system interpreter its shared
# extensions and suites use (Debian's stub library carries the version).
ENV ANOTHER_IM_TCLSH9=/usr/bin/tclsh9.0
ENV ANOTHER_IM_TCL9_INCLUDE=/usr/include/tcl9.0
ENV ANOTHER_IM_TCL9_STUB=/usr/lib/x86_64-linux-gnu/libtclstub9.0.a
ENV PATH=/usr/lib/ccache:$PATH

# The decoders for the video and sound most phones send: H.264 and AAC in
# MP4, and HEVC in an iPhone's .mov. WebKitGTK plays
# media through GStreamer, and the base and good plugins demux an MP4 or a
# .mov (qtdemux) and parse AAC (aacparse) but decode neither, so the media
# viewer said "This file cannot be shown here." for nearly every clip from
# a phone (the user: "h264 - why not?").
#
# gst-libav is FFmpeg's libavcodec as GStreamer elements (avdec_h264,
# avdec_h265, avdec_aac), built here over an FFmpeg of
# decoders only rather than taken from Debian's gstreamer1.0-libav: that
# one is the whole of Debian's FFmpeg, whose libavcodec, libavformat and
# libavfilter link some sixty libraries -- every encoder (x264 and x265,
# which are GPL), DVD and Blu-ray readers, network protocols, speech
# recognition, LAPACK and Fortran's runtime -- and among them libva,
# libvdpau, libvulkan and libOpenCL, driver glue of the kind
# docker/appimage.sh keeps out of the bundle. It added 109 MB to the
# AppDir and 43 MB to the AppImage; this adds about 2.5 MB. h264parse and
# h265parse are plugins-bad's, taken further down with the recorder's
# transcodebin (qtdemux alone hands avdec_h264 access units it takes, but
# WebKit's player autoplugs a parser where one exists). No AV1:
# gst-libav leaves FFmpeg's dav1d wrapper out in favour of plugins-bad's
# own dav1d element, and phones do not send it yet. The build's packages
# are purged once it is done, so their typelibs and helpers do not ride
# along into the AppImage; gstreamer1.0-tools stays.
#
# linuxdeploy-plugin-gstreamer copies every plugin of the system's plugin
# directory, so installing libgstlibav.so there is what puts it in the
# AppImage, with the FFmpeg libraries it links (docker/appimage.sh checks
# that it did); the WebKit smoke (tools/smoke-webkit.py) gets it the same
# way. gstreamer1.0-tools is the check's gst-inspect-1.0 and gst-launch-1.0.
#
# FFmpeg is LGPL-2.1+ in this configuration (no --enable-gpl, no
# --enable-nonfree); H.264, HEVC and AAC decoding are subject to patents in
# some jurisdictions. Pinned by version and checksum, gst-libav at the
# version of Debian's GStreamer it loads into.
ARG FFMPEG_VERSION=7.1.2
ARG FFMPEG_SHA256=089bc60fb59d6aecc5d994ff530fd0dcb3ee39aa55867849a2bbc4e555f9c304
ARG GST_LIBAV_VERSION=1.26.2
ARG GST_LIBAV_SHA256=2eceba9cae4c495bb4ea134c27f010356036f1fa1972db5f54833f5f6c9f8db0
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        meson libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev gstreamer1.0-tools \
    && rm -rf /var/lib/apt/lists/* \
    && cd /tmp \
    && curl -sSLf -o ffmpeg.tar.xz https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz \
    && curl -sSLf -o gst-libav.tar.xz \
        https://gstreamer.freedesktop.org/src/gst-libav/gst-libav-${GST_LIBAV_VERSION}.tar.xz \
    && printf '%s  %s\n' "${FFMPEG_SHA256}" ffmpeg.tar.xz "${GST_LIBAV_SHA256}" gst-libav.tar.xz \
        | sha256sum -c - \
    && tar xf ffmpeg.tar.xz && tar xf gst-libav.tar.xz \
    && cd /tmp/ffmpeg-${FFMPEG_VERSION} \
    && ./configure --prefix=/usr/local --enable-shared --disable-static --enable-pic \
        --disable-programs --disable-doc --disable-debug --disable-autodetect \
        --disable-everything --disable-network \
        --disable-avdevice --disable-swscale --disable-postproc \
        --enable-decoder=h264,hevc,aac,aac_latm \
        --enable-parser=h264,hevc,aac,aac_latm \
    && make -j"$(nproc)" && make install && ldconfig \
    && cd /tmp/gst-libav-${GST_LIBAV_VERSION} \
    && PKG_CONFIG_PATH=/usr/local/lib/pkgconfig meson setup build \
        --prefix=/usr --libdir=lib/x86_64-linux-gnu --buildtype=release \
        -Ddoc=disabled -Dtests=disabled \
        -Dpackage-origin=https://gstreamer.freedesktop.org \
    && ninja -C build install \
    && cd / && rm -rf /tmp/ffmpeg* /tmp/gst-libav* \
    && apt-get purge -y --auto-remove meson libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev \
    && rm -rf /usr/local/include/lib* /usr/local/lib/pkgconfig \
    && gst-inspect-1.0 avdec_h264 >/dev/null && gst-inspect-1.0 avdec_aac >/dev/null \
    && gst-inspect-1.0 avdec_h265 >/dev/null

WORKDIR /src

# What WebKitGTK's media player and recorder want from beyond plugins-base,
# -good and gst-libav, without which a voice message could not be recorded
# and a phone's video would not play in the AppImage:
#
#   transcode        (plugins-bad) transcodebin, which WebKitGTK's
#                    MediaRecorder hands the stream to; without it
#                    isTypeSupported still says yes and start() throws
#                    NotSupportedError. The encoders it drives are already
#                    here: opusenc and oggmux (plugins-base, libopus),
#                    matroskamux/webmmux and vp8enc (plugins-good, libvpx).
#   videoparsersbad  (plugins-bad) h264parse, h265parse, vp9parse and the
#                    rest, which WebKit's player autoplugs between the
#                    demuxer and the decoder; it links plugins-bad's
#                    libgstcodecparsers, taken with it.
#   subenc           (plugins-bad) webvttenc, WebKit's text-track path ("WebKit
#                    wasn't able to find a WebVTT encoder" at every start).
#   opengl           (gstreamer1.0-gl, plugins-base's GL elements) glsinkbin
#                    and its upload/colour-convert, WebKit's zero-copy video
#                    sink ("WebKit wasn't able to find the GL video sink
#                    dependencies"). libgstgl itself was already bundled, as
#                    WebKitGTK links it; the GL, EGL, GBM, DRM and wayland
#                    libraries it reaches stay the host's (appimage.sh).
#
# No AAC, H.264 or HEVC encoder: every one is patent-encumbered and x264 and
# x265 are GPL. WebKitGTK's recorder writes WebM and MP4 only (it offers Ogg
# and then refuses it), so the voice recorder, which tries what is offered in
# turn (ui/src/state/voice-recorder.ts), lands on WebM Opus here.
#
# tools/smoke-media-webkit.py (make media-smoke GST_PLUGINS=<an extracted
# AppImage's usr/lib/gstreamer-1.0>) records with exactly the bundled set and
# plays tools/media-samples through it. Under an Xvfb with Mesa, before this
# step: no type recorded, and both warnings above at every <video>; after it,
# WebM Opus records and decodes, H.264+AAC MP4, HEVC+AAC .mov, VP8 and VP9
# WebM, Ogg Opus and AAC M4A play through the GL sink, and WebKit warns of
# nothing. It added 0.66 MiB to the AppImage (2.0 MB to the AppDir; the GL
# plugin with libgraphene and libgstcontroller 0.18 MiB of it).
#
# Only those plugins out of Debian's gstreamer1.0-plugins-bad, of the same
# GStreamer as the rest: installing the package would put all of plugins-bad
# in the system's plugin directory, which linuxdeploy-plugin-gstreamer copies
# whole into the AppImage, with some seventy libraries behind it (fdk-aac
# among them). The three plugins and libgstcodecparsers are LGPL-2.1+ like the
# rest of GStreamer; their copyright file goes beside them. Taken with
# apt-get download, so the archives are the ones apt verified against the
# release's signed index, and checked to be the GStreamer the others are.
RUN apt-get update \
    && apt-get install -y --no-install-recommends gstreamer1.0-gl \
    && cd /tmp \
    && apt-get download gstreamer1.0-plugins-bad libgstreamer-plugins-bad1.0-0 \
    && rm -rf /var/lib/apt/lists/* \
    && want=$(dpkg-query -W -f '${Version}' gstreamer1.0-plugins-base | cut -d- -f1) \
    && for deb in gstreamer1.0-plugins-bad_*.deb libgstreamer-plugins-bad1.0-0_*.deb; do \
        have=$(dpkg-deb -f "$deb" Version | cut -d- -f1); \
        [ "$want" = "$have" ] || { echo "$deb is GStreamer $have, plugins-base $want" >&2; exit 1; }; \
        dpkg-deb -x "$deb" bad || exit 1; \
    done \
    && lib=/usr/lib/x86_64-linux-gnu \
    && for p in transcode videoparsersbad subenc; do \
        install -m644 bad$lib/gstreamer-1.0/libgst$p.so $lib/gstreamer-1.0/libgst$p.so || exit 1; \
    done \
    && cp -a bad$lib/libgstcodecparsers-1.0.so.0* $lib/ \
    && ldconfig \
    && install -Dm644 bad/usr/share/doc/gstreamer1.0-plugins-bad/copyright \
        /usr/share/doc/gstreamer1.0-plugins-bad-subset/copyright \
    && rm -rf /tmp/bad /tmp/*.deb \
    && for p in transcode videoparsersbad subenc opengl; do \
        ! ldd $lib/gstreamer-1.0/libgst$p.so | grep 'not found' || exit 1; \
    done \
    && for e in transcodebin h264parse h265parse vp9parse webvttenc glsinkbin opusenc oggmux webmmux; do \
        gst-inspect-1.0 $e >/dev/null || { echo "no $e" >&2; exit 1; }; \
    done

# cargo-audit for `make audit` (tools/cargo-audit.sh, the user's 2026-10-27
# ruling): src-tauri/Cargo.lock against the RustSec advisory database, which
# the audit fetches at run time. The project's static musl release, pinned by
# version and checksum like the tools above. Last, so the layers above stay
# cached.
ARG CARGO_AUDIT_VERSION=0.22.2
ARG CARGO_AUDIT_SHA256=7fb9497f8594b389e5fce5ef9b92db08432996895b2e0c5a0167a69ed445c428
RUN cd /tmp \
    && name=cargo-audit-x86_64-unknown-linux-musl-v${CARGO_AUDIT_VERSION} \
    && curl -fsSL -o $name.tgz \
        https://github.com/rustsec/rustsec/releases/download/cargo-audit%2Fv${CARGO_AUDIT_VERSION}/$name.tgz \
    && printf '%s  %s\n' "${CARGO_AUDIT_SHA256}" $name.tgz | sha256sum -c - \
    && tar xzf $name.tgz \
    && install -m755 $name/cargo-audit /usr/local/bin/cargo-audit \
    && rm -rf /tmp/$name /tmp/$name.tgz \
    && cargo-audit --version

# llvm-profdata and llvm-cov for `make coverage-shell` and
# `make coverage-shell-all`: rustup's llvm-tools component of the same
# toolchain, so the profile format is the one this rustc's
# -C instrument-coverage writes (a distribution LLVM of another version
# reads it wrongly or not at all). Linked onto PATH under their plain
# names, which the Makefile's LLVM_PROFDATA and LLVM_COV look for. Until
# 2026-11 the image had neither and the report ran on the host's LLVM.
RUN CARGO_HOME=/opt/cargo rustup component add llvm-tools --toolchain ${RUST_VERSION} \
    && bin=/opt/rustup/toolchains/${RUST_VERSION}-x86_64-unknown-linux-gnu/lib/rustlib/x86_64-unknown-linux-gnu/bin \
    && ln -s $bin/llvm-profdata /usr/local/bin/llvm-profdata \
    && ln -s $bin/llvm-cov /usr/local/bin/llvm-cov \
    && chmod -R a+rX /opt/rustup \
    && llvm-profdata --version && llvm-cov --version
