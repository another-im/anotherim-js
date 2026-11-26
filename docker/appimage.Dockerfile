# This client's AppImage image: Rocky Linux 9 (glibc 2.34), on which `make
# bundle-appimage` builds libtacky.a, the libwebrtc media backend and the
# Tauri shell and packages them with docker/appimage.sh. Driven by
# docker/run.sh appimage, which builds it as anotherim-js-build:appimage.
# Everything else -- the tests, dist/web, the Flatpak, Windows and Android --
# stays in docker/web.Dockerfile, Debian.
#
# Why a second image: an AppImage runs on no host older than the glibc it
# was linked against, and everything inside it -- the shell with libtacky.a
# in it, WebKitGTK and its helpers, GTK, GStreamer, libtackymedia_webrtc.so
# -- takes its floor from the image that built it. Built on Debian trixie the
# bundle needed glibc 2.39 and failed on Ubuntu 22.04, Debian 12, AlmaLinux 9
# and openSUSE Leap (forge issue #3). The ruling (2026-10-07): build the
# AppImage and every native library in it in a Rocky Linux image, aiming at
# a glibc 2.35 floor; Rocky 9 gives 2.34, under every current LTS (the one
# symbol that asks for 2.35 is explained at the floor, near the end).
#
# What Rocky 9 cannot give and this file builds from source, pinned by
# version and sha256: Tauri v2 links webkit2gtk-4.1 over libsoup3, and EL9
# (AppStream, CRB, EPEL; 2026-10-15) carries webkit2gtk3 2.54.0 in the 4.0
# API over libsoup2 only, no libsoup3 at all. So WebKitGTK 2.54.3 -- the
# 2.54 series Debian trixie and the web image ship -- is compiled here
# over a libsoup 3.6.6 built first, and under both the
# GLib 2.78 they need (EL9's is 2.68; WebKit wants 2.70, libsoup 3.6 too),
# ICU 76 (WebKit wants 70; EL9 has 67; Debian's is 76) with a HarfBuzz and
# a GTK 3 rebuilt clear of the old one so a single ICU goes into the
# bundle, and GStreamer 1.26 (EL9's 1.22 is below the 1.24.9 under which WebKitGTK's
# MediaRecorder offers no WebM, so no voice or video message could be
# recorded; the web image's is 1.26 too). Each is installed over the
# distribution's files under /usr, the way a package upgrade would land
# (the same sonames, forward-compatible ABIs), so GTK 3 and every other
# library EL9 provides run on them unchanged; no dnf install runs after
# the first layer, so nothing can put the old files back.
#
# What the floor costs: the C++ runtime. linuxdeploy leaves libstdc++ to
# the host, so what WebKitGTK asks of it is a floor too; built with EL9's
# clang against its GCC 11 headers the bundle needs GLIBCXX 3.4.29 at most
# (Ubuntu 22.04 has 3.4.30). docker/appimage.sh checks both floors.
#
# Only the AppImage lane: no emscripten, no wasm Rust, no chromium, and no
# system Tcl 9 (EL9 has 8.6; libtacky's `make lib` builds and uses its own
# interpreter when the machine has none, as the Flatpak's offline build
# does). The WebKit smokes (`make webkit-smoke`, `make media-smoke`) stay in
# the web image.
#
# Pinned by digest; take a new one from
# `skopeo inspect --raw docker://quay.io/rockylinux/rockylinux:9` (the
# amd64 manifest's). quay.io's image follows the point releases;
# docker.io's library image lags by years.
FROM quay.io/rockylinux/rockylinux:9@sha256:ed654c694190a670bb5c33f68995b862214fc96ffbdca95e07a8935ba0a3717d

# Every package in one layer, and the only one that installs any: the source
# builds below overwrite files of glib2, libicu and harfbuzz, and a later
# dnf could reinstall them. CRB holds the -devel halves EL9 keeps out of
# AppStream (ninja, nasm, meson's python, opus, vorbis, vpx, speexdsp,
# nghttp2, woff2, enchant2, unifdef), EPEL the appindicator, patchelf and
# mpg123.
#
#   gcc, clang, lld     the backend and the shell are built by GCC 11, the
#                       system compiler; WebKitGTK by clang (what EL9's own
#                       webkit2gtk3 is built with; Skia prefers it) and
#                       linked by lld, which takes a fraction of ld.bfd's
#                       time and memory on a library this size
#   no curl             the base image's curl-minimal is the same binary
#   libatomic           WebKit links -latomic; EL9 ships the runtime without
#                       the unversioned link clang resolves, made below
#   no openssl-devel    the backend's crypto library is LibreSSL, built from
#                       its pinned tarball by deps.mk, and nothing here
#                       reaches for the distribution's (WebKitGTK's is
#                       libgcrypt, libsoup's GnuTLS through GIO)
#   no gstreamer1       the 1.26 built below goes into /usr/lib64 and
#                       /usr/libexec; EL9's 1.22 plugins must not sit beside
#                       it, since the bundle copies the plugin directory
#                       whole -- and dnf brings its gstreamer1-plugins-base
#                       in as a weak dependency all the same (three of its
#                       plugins rode along into the first bundle), so the
#                       two are removed again at the end; nothing requires them
#   libX11-devel & co.  another-zippy's Tk, for the backend's reference client
#   libspeexdsp-devel   rtc-ma includes <speex/speex_jitter.h>
#   nasm                libvpx's x86 assembly (rtc-mv)
#   librsvg2, adwaita-icon-theme, desktop-file-utils, patchelf
#                       what linuxdeploy's GTK plugin and docker/appimage.sh
#                       reach for while bundling
#   libayatana-appindicator-gtk3
#                       the tray's, loaded by dlopen (appimage.sh bundles it)
RUN dnf -y install dnf-plugins-core epel-release \
    && dnf config-manager --set-enabled crb \
    && dnf -y install \
        gcc gcc-c++ clang lld cmake ninja-build ccache make pkgconf-pkg-config \
        git tar zip unzip xz bzip2 file patch perl diffutils nasm which \
        python3 python3-packaging bison flex gettext gperf ruby rubygems rubygem-json \
        unifdef libatomic \
        zlib-devel speexdsp-devel dbus-devel glib2-devel \
        libX11-devel libXext-devel libXScrnSaver-devel libXft-devel fontconfig-devel freetype-devel \
        libffi-devel libmount-devel libselinux-devel pcre2-devel \
        libpsl-devel libnghttp2-devel brotli-devel krb5-devel sqlite-devel libxml2-devel glib-networking \
        graphite2-devel \
        alsa-lib-devel pulseaudio-libs-devel libvpx-devel libvorbis-devel libogg-devel opus-devel \
        flac-devel wavpack-devel mpg123-devel lame-devel speex-devel libtheora-devel orc-devel \
        graphene-devel gdk-pixbuf2-devel libv4l-devel libgudev-devel libjpeg-turbo-devel libpng-devel \
        mesa-libEGL-devel mesa-libGL-devel mesa-libgbm-devel libdrm-devel \
        wayland-devel wayland-protocols-devel libxkbcommon-devel \
        gtk3-devel at-spi2-core-devel cairo-devel cairo-gobject-devel \
        enchant2-devel libepoxy-devel expat-devel libgcrypt-devel libnotify-devel \
        libseccomp-devel libsecret-devel systemd-devel libtasn1-devel libwebp-devel \
        woff2-devel libxslt-devel sysprof-capture-devel upower-devel libXt-devel \
        lcms2-devel hyphen-devel bubblewrap xdg-dbus-proxy \
        librsvg2-devel librsvg2 libayatana-appindicator-gtk3-devel \
        adwaita-icon-theme desktop-file-utils patchelf \
    && dnf -y remove gstreamer1-plugins-base gstreamer1 \
    && dnf clean all && rm -rf /var/cache/dnf \
    && ! ls /usr/lib64/gstreamer-1.0 2>/dev/null | grep -q . \
    && ln -s libatomic.so.1 /usr/lib64/libatomic.so

# meson, from its release tarball: GStreamer 1.26 wants 1.4 or later and
# CRB's is 0.63. It is pure Python and runs from where it is unpacked. Every
# build below runs it with --wrap-mode=nodownload: a dependency the image
# lacks fails the layer, rather than meson cloning an unpinned subproject
# for it (plugins-base cloned its gl-headers on the first build: Khronos
# headers to stand in for any the system lacks, none here, so it is not
# missed).
ARG MESON_VERSION=1.5.2
ARG MESON_SHA256=f955e09ab0d71ef180ae85df65991d58ed8430323de7d77a37e11c9ea630910b
RUN curl -fsSL --retry 5 --retry-delay 10 -o /tmp/meson.tar.gz \
        https://github.com/mesonbuild/meson/releases/download/${MESON_VERSION}/meson-${MESON_VERSION}.tar.gz \
    && printf '%s  %s\n' "${MESON_SHA256}" /tmp/meson.tar.gz | sha256sum -c - \
    && mkdir -p /opt/meson && tar xzf /tmp/meson.tar.gz -C /opt/meson --strip-components=1 \
    && rm -f /tmp/meson.tar.gz \
    && printf '#!/bin/sh\nexec python3 /opt/meson/meson.py "$@"\n' > /usr/local/bin/meson \
    && chmod +x /usr/local/bin/meson && meson --version

# GLib 2.78, over EL9's 2.68 (the header says why). Into /usr with lib64,
# so its tools, schemas directory and GIO module directory are the ones
# every other library and glib-networking already use.
ARG GLIB_VERSION=2.78.6
ARG GLIB_SHA256=244854654dd82c7ebcb2f8e246156d2a05eb9cd1ad07ed7a779659b4602c9fae
RUN cd /tmp \
    && curl -fsSL --retry 5 --retry-delay 10 -o glib.tar.xz \
        https://download.gnome.org/sources/glib/${GLIB_VERSION%.*}/glib-${GLIB_VERSION}.tar.xz \
    && printf '%s  %s\n' "${GLIB_SHA256}" glib.tar.xz | sha256sum -c - \
    && tar xf glib.tar.xz && cd glib-${GLIB_VERSION} \
    && meson setup build --prefix=/usr --libdir=lib64 --buildtype=release --wrap-mode=nodownload \
        -Dtests=false -Dman=false -Dgtk_doc=false -Dsysprof=disabled -Dinstalled_tests=false \
    && ninja -C build -j"$(nproc)" && ninja -C build install \
    && cd / && rm -rf /tmp/glib* \
    && pkg-config --modversion glib-2.0 | grep -q "^${GLIB_VERSION}$"

# ICU 76, the one Debian's WebKitGTK uses (WebKit wants 70 or later, EL9 has
# 67). Its sonames carry the major, so EL9's 67 stays beside it for the
# system packages that link it; the headers and pkg-config files become 76's.
ARG ICU_VERSION=76.1
ARG ICU_SHA256=dfacb46bfe4747410472ce3e1144bf28a102feeaa4e3875bac9b4c6cf30f4f3e
RUN cd /tmp \
    && curl -fsSL --retry 5 --retry-delay 10 -o icu.tgz \
        https://github.com/unicode-org/icu/releases/download/release-${ICU_VERSION/./-}/icu4c-${ICU_VERSION/./_}-src.tgz \
    && printf '%s  %s\n' "${ICU_SHA256}" icu.tgz | sha256sum -c - \
    && tar xzf icu.tgz && cd icu/source \
    && ./configure --prefix=/usr --libdir=/usr/lib64 --disable-samples --disable-tests \
    && make -j"$(nproc)" && make install \
    && cd / && rm -rf /tmp/icu* \
    && pkg-config --modversion icu-uc | grep -q "^${ICU_VERSION}$"

# HarfBuzz over that ICU: WebKitGTK links libharfbuzz-icu, and EL9's is
# built over ICU 67, which would have put a second 30 MB ICU into the
# bundle. 10.2.0 is Debian trixie's. Replaces EL9's 2.7.4 under the same
# soname, which Pango, GTK and cairo load as before.
ARG HARFBUZZ_VERSION=10.2.0
ARG HARFBUZZ_SHA256=620e3468faec2ea8685d32c46a58469b850ef63040b3565cde05959825b48227
RUN cd /tmp \
    && curl -fsSL --retry 5 --retry-delay 10 -o harfbuzz.tar.xz \
        https://github.com/harfbuzz/harfbuzz/releases/download/${HARFBUZZ_VERSION}/harfbuzz-${HARFBUZZ_VERSION}.tar.xz \
    && printf '%s  %s\n' "${HARFBUZZ_SHA256}" harfbuzz.tar.xz | sha256sum -c - \
    && tar xf harfbuzz.tar.xz && cd harfbuzz-${HARFBUZZ_VERSION} \
    && meson setup build --prefix=/usr --libdir=lib64 --buildtype=release --wrap-mode=nodownload \
        -Dglib=enabled -Dgobject=enabled -Dfreetype=enabled -Dcairo=enabled -Dicu=enabled \
        -Dgraphite2=enabled -Dintrospection=disabled -Ddocs=disabled -Dtests=disabled -Dbenchmark=disabled \
    && ninja -C build -j"$(nproc)" && ninja -C build install \
    && cd / && rm -rf /tmp/harfbuzz* \
    && pkg-config --modversion harfbuzz-icu | grep -q "^${HARFBUZZ_VERSION}$"

# GTK 3 at Debian trixie's generation (EL9's is 3.24.31 of 2021), without
# the tracker3 search backend EL9's build links: libtracker-sparql is built
# over ICU 67 and would have carried that second ICU into the bundle after
# all. No print backends but the file one, no colord, no cloud providers,
# no introspection; the EL9 package's immodules and theme stay as they are,
# 3.24 being one ABI. Replaces EL9's under the same soname.
ARG GTK_VERSION=3.24.52
ARG GTK_SHA256=80931fa472a77b9a164f6740e3c0b444fac6770054632d35a7ff9d679e5e7b9f
RUN cd /tmp \
    && curl -fsSL --retry 5 --retry-delay 10 -o gtk.tar.xz \
        https://download.gnome.org/sources/gtk/${GTK_VERSION%.*}/gtk-${GTK_VERSION}.tar.xz \
    && printf '%s  %s\n' "${GTK_SHA256}" gtk.tar.xz | sha256sum -c - \
    && tar xf gtk.tar.xz && cd gtk-${GTK_VERSION} \
    && meson setup build --prefix=/usr --libdir=lib64 --buildtype=release --wrap-mode=nodownload \
        -Dx11_backend=true -Dwayland_backend=true -Dbroadway_backend=false \
        -Dtracker3=false -Dcolord=no -Dcloudproviders=false -Dprint_backends=file \
        -Dintrospection=false -Dgtk_doc=false -Dman=false -Ddemos=false -Dexamples=false -Dtests=false \
    && ninja -C build -j"$(nproc)" && ninja -C build install \
    && cd / && rm -rf /tmp/gtk* \
    && pkg-config --modversion gtk+-3.0 | grep -q "^${GTK_VERSION}$" \
    && ! ldd /usr/lib64/libgtk-3.so.0 | grep -q 'libicu.*\.so\.67'

# libsoup 3, which EL9 has no version of. 3.6.6 is the 3.6 series Debian
# trixie ships. TLS is GIO's, so glib-networking (EL9's) serves it; no
# introspection, no vapi, no tests.
ARG LIBSOUP_VERSION=3.6.6
ARG LIBSOUP_SHA256=51ed0ae06f9d5a40f401ff459e2e5f652f9a510b7730e1359ee66d14d4872740
RUN cd /tmp \
    && curl -fsSL --retry 5 --retry-delay 10 -o libsoup.tar.xz \
        https://download.gnome.org/sources/libsoup/${LIBSOUP_VERSION%.*}/libsoup-${LIBSOUP_VERSION}.tar.xz \
    && printf '%s  %s\n' "${LIBSOUP_SHA256}" libsoup.tar.xz | sha256sum -c - \
    && tar xf libsoup.tar.xz && cd libsoup-${LIBSOUP_VERSION} \
    && meson setup build --prefix=/usr --libdir=lib64 --buildtype=release --wrap-mode=nodownload \
        -Dtests=false -Dvapi=disabled -Dintrospection=disabled -Ddocs=disabled \
        -Dsysprof=disabled -Dntlm=disabled -Dautobahn=disabled -Dpkcs11_tests=disabled \
    && ninja -C build -j"$(nproc)" && ninja -C build install \
    && cd / && rm -rf /tmp/libsoup* \
    && pkg-config --modversion libsoup-3.0 | grep -q "^${LIBSOUP_VERSION}$"

# GStreamer 1.26: the core, plugins-base and plugins-good whole (what the
# -devel packages above let meson find: the playback stack, Opus, Ogg,
# Vorbis, Theora, VP8/VP9, FLAC, WavPack, MP3, PulseAudio, ALSA, V4L2, the
# GL elements), and out of plugins-bad only what WebKitGTK's player and
# recorder want (docker/web.Dockerfile says what for): transcodebin,
# h264parse and the other parsers with libgstcodecparsers, and webvttenc.
# The X11 sinks of plugins-base are off as Debian leaves them out of its
# bundle; the plugin scanner and the helpers go to /usr/libexec/gstreamer-1.0,
# which docker/appimage.sh names to linuxdeploy's GStreamer plugin.
#
# The tarballs come from gstreamer.freedesktop.org, which answers 503 and
# cuts transfers short when busy: docker/gst-fetch.sh resumes each one
# until its checksum is the pinned one, or takes the same bytes from
# Fedora's source cache (filed by sha512, hence the second pin); one layer
# per module, so a fix to one does not fetch and build the others again.
ARG GST_VERSION=1.26.11
ARG GST_CORE_SHA256=2e0bd192d0438ea606a6f76a95c8e16542167656ffec2c2bc3aaf6ee0837fbf6
ARG GST_CORE_SHA512=46b801aa96a76005ee4cc3016d7d0c45b05641d1b1195c22b8cc6ca6cd7ad77a61c554e251bf37c13e02a8e83e26df0cc60759a6483cece146a25a6c708c6ccc
ARG GST_BASE_SHA256=fc50f885d41f5d0407ce0876ec7235d9e7b82d48db2f4bc72c5f244a4ac79263
ARG GST_BASE_SHA512=7cac1bcd3f7af056062026aafcbcd43ed9a2f7cf828ee2e8ed2112816f95e770c27065dfbbf83d90831111f17e4550652ccc849a68e71334b24cd86845183d8d
ARG GST_GOOD_SHA256=001deb0876d5d743cd3448abf74a27adec3fd850012fcb1b00994861bd6c1145
ARG GST_GOOD_SHA512=e13030821881b11abbb699513f1a459dab90d33778b3886191a23def3bc1a8967009942ae113b397c4b2080722c7365f1bf6ddeeb40d8e9de5c4b2b13fc3e7ec
ARG GST_BAD_SHA256=110fb82795f0e569b1e27b12ab9699d35c7762e1ff4db95335d6ac8d1442af3d
ARG GST_BAD_SHA512=6a105d1b9f0d51c7c157b259e408b2f23aa44b74f3c60708c8024d7790e2fb2ee65884ae709a9dbb31a84d6b16447b127bc85153a3fe33082c0cc9a73eb950ef
COPY gst-fetch.sh /usr/local/bin/gst-fetch
ENV GST_VERSION=${GST_VERSION}
RUN gst-fetch gstreamer ${GST_CORE_SHA256} ${GST_CORE_SHA512} && cd /tmp/gstreamer \
    && meson setup build --prefix=/usr --libdir=lib64 --buildtype=release --wrap-mode=nodownload \
        -Dintrospection=disabled -Ddoc=disabled -Dtests=disabled -Dexamples=disabled -Dnls=disabled \
        -Dbenchmarks=disabled -Dtools=enabled -Dbash-completion=disabled \
    && ninja -C build -j"$(nproc)" && ninja -C build install \
    && cd / && rm -rf /tmp/gstreamer && ldconfig \
    && gst-inspect-1.0 --version | head -1
RUN gst-fetch gst-plugins-base ${GST_BASE_SHA256} ${GST_BASE_SHA512} && cd /tmp/gst-plugins-base \
    && meson setup build --prefix=/usr --libdir=lib64 --buildtype=release --wrap-mode=nodownload \
        -Dintrospection=disabled -Ddoc=disabled -Dtests=disabled -Dexamples=disabled -Dnls=disabled \
        -Dtools=disabled -Dx11=disabled -Dxvideo=disabled -Dxshm=disabled \
        -Dgl=enabled -Dopus=enabled -Dogg=enabled -Dvorbis=enabled -Dtheora=enabled \
        -Dalsa=enabled -Dorc=enabled -Dpango=disabled \
    && ninja -C build -j"$(nproc)" && ninja -C build install \
    && cd / && rm -rf /tmp/gst-plugins-base && ldconfig \
    && for e in playbin appsink opusenc oggmux glsinkbin; do \
        gst-inspect-1.0 $e >/dev/null || { echo "no $e" >&2; exit 1; }; done
RUN gst-fetch gst-plugins-good ${GST_GOOD_SHA256} ${GST_GOOD_SHA512} && cd /tmp/gst-plugins-good \
    && meson setup build --prefix=/usr --libdir=lib64 --buildtype=release --wrap-mode=nodownload \
        -Ddoc=disabled -Dtests=disabled -Dexamples=disabled -Dnls=disabled \
        -Dvpx=enabled -Dpulse=enabled -Dflac=enabled -Dwavpack=enabled \
        -Dmpg123=enabled -Dlame=enabled -Dspeex=enabled -Dpng=enabled -Djpeg=enabled \
        -Dsoup=enabled -Dsoup-lookup-dep=true -Dsoup-version=3 -Dgdk-pixbuf=enabled -Dcairo=enabled \
        -Dv4l2=enabled -Dv4l2-libv4l2=enabled -Dv4l2-gudev=enabled \
        -Dqt5=disabled -Dqt6=disabled -Dximagesrc=disabled -Dgtk3=disabled \
    && ninja -C build -j"$(nproc)" && ninja -C build install \
    && cd / && rm -rf /tmp/gst-plugins-good \
    && for e in webmmux vp8enc qtdemux matroskademux pulsesink; do \
        gst-inspect-1.0 $e >/dev/null || { echo "no $e" >&2; exit 1; }; done
RUN gst-fetch gst-plugins-bad ${GST_BAD_SHA256} ${GST_BAD_SHA512} && cd /tmp/gst-plugins-bad \
    && meson setup build --prefix=/usr --libdir=lib64 --buildtype=release --wrap-mode=nodownload \
        -Dintrospection=disabled -Ddoc=disabled -Dtests=disabled -Dexamples=disabled -Dnls=disabled \
        -Dtools=disabled -Dauto_features=disabled \
        -Dvideoparsers=enabled -Dtranscode=enabled -Dsubenc=enabled \
    && ninja -C build -j"$(nproc)" && ninja -C build install \
    && cd / && rm -rf /tmp/gst-plugins-bad && ldconfig \
    && for e in transcodebin h264parse h265parse vp9parse webvttenc; do \
        gst-inspect-1.0 $e >/dev/null || { echo "no $e" >&2; exit 1; }; done

# The decoders for a phone's video and sound, as docker/web.Dockerfile builds
# them (which says why: gst-libav over a decoders-only FFmpeg, LGPL-2.1+,
# rather than a distribution's whole FFmpeg -- and EL9 has none in any case).
# gst-libav at the GStreamer above; FFmpeg 7.1 as the web image's. Into
# /usr/lib64 beside the rest, the headers and pkg-config files removed once
# the plugin is built so nothing else links them.
ARG FFMPEG_VERSION=7.1.2
ARG FFMPEG_SHA256=089bc60fb59d6aecc5d994ff530fd0dcb3ee39aa55867849a2bbc4e555f9c304
ARG GST_LIBAV_SHA256=9bb3d2681ef0de92d1b1a9d955186236ee22e64f372db9bfc0d22e2d0df19865
RUN cd /tmp \
    && curl -fsSL --retry 5 --retry-delay 10 -o ffmpeg.tar.xz https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz \
    && printf '%s  %s\n' "${FFMPEG_SHA256}" ffmpeg.tar.xz | sha256sum -c - \
    && tar xf ffmpeg.tar.xz \
    && gst-fetch gst-libav ${GST_LIBAV_SHA256} \
    && cd /tmp/ffmpeg-${FFMPEG_VERSION} \
    && ./configure --prefix=/usr --libdir=/usr/lib64 --enable-shared --disable-static --enable-pic \
        --disable-programs --disable-doc --disable-debug --disable-autodetect \
        --disable-everything --disable-network \
        --disable-avdevice --disable-swscale --disable-postproc \
        --enable-decoder=h264,hevc,aac,aac_latm \
        --enable-parser=h264,hevc,aac,aac_latm \
    && make -j"$(nproc)" && make install && ldconfig \
    && cd /tmp/gst-libav \
    && meson setup build --prefix=/usr --libdir=lib64 --buildtype=release --wrap-mode=nodownload \
        -Ddoc=disabled -Dtests=disabled \
        -Dpackage-origin=https://gstreamer.freedesktop.org \
    && ninja -C build -j"$(nproc)" && ninja -C build install \
    && cd / && rm -rf /tmp/ffmpeg* /tmp/gst-libav \
    && rm -rf /usr/include/libav* /usr/include/libswresample /usr/lib64/pkgconfig/libav*.pc /usr/lib64/pkgconfig/libswresample.pc \
    && gst-inspect-1.0 avdec_h264 >/dev/null && gst-inspect-1.0 avdec_aac >/dev/null \
    && gst-inspect-1.0 avdec_h265 >/dev/null

# WebKitGTK 2.54.3 (the security release WSA-2026-0007), the GTK 3 port in
# the 4.1 API (2.54 knows no other: EL9's 4.0 build is its own libsoup2
# patch), from the release tarball Debian's and EL9's packages are built
# from, configured the way EL9's own webkit2gtk3 spec configures it: clang, no documentation, no speech
# synthesis (flite), no gamepad (manette), no AVIF or JPEG XL, no
# libbacktrace. Beyond the spec: no introspection
# (a Rust shell needs no typelib, and EL9's gobject-introspection predates
# this GLib), no MiniBrowser, no WebDriver, and no WebRTC in the page -- the
# calls are libwebrtc's through the media backend, and the WebRTC bits of
# plugins-bad are not built above. Linked by lld; the mimalloc line is
# upstream's pull 74262 (EL9's mimalloc.patch), without which the install
# step installs mimalloc's own files beside WebKit's.
#
# The second sed is upstream's one-line build fix for 2.54.3, webkitglib/2.54
# commit b3aa62a29415 (317695.778@webkitglib/2.54, landed after the
# release; https://bugs.webkit.org/show_bug.cgi?id=332157): "auto&" to
# "auto" for the sk_sp that platformImage() hands the cursor code, which
# otherwise fails with "no viable overloaded '='". The failing line sits
# in the GTK 4 branch (GTK 4 before 4.22), which this GTK 3 build does
# not compile, so the fix is taken only to build the tree upstream's
# branch has; drop it with the next 2.54 tarball. The tarball's sha256 is
# the one in webkitgtk.org's .sums file, and its .asc verifies with the
# release key 013A0127AC9C65B34FFA62526C1009B693975393.
#
# The helpers go to /usr/libexec/webkit2gtk-4.1 (the EL layout, under
# CMAKE_INSTALL_LIBEXECDIR) and the injected bundle beside the library in
# /usr/lib64/webkit2gtk-4.1; docker/appimage.sh rewrites both compiled-in
# paths in the bundled copy, and names the AppDir directory short enough to
# fit (its "webkit" step).
ARG WEBKITGTK_VERSION=2.54.3
ARG WEBKITGTK_SHA256=2779c1b46f88762e8400650271ba14452dc4e30b37059981552d8b562b7d0862
RUN cd /tmp \
    && curl -fsSL --retry 5 --retry-delay 10 -o webkitgtk.tar.xz \
        https://webkitgtk.org/releases/webkitgtk-${WEBKITGTK_VERSION}.tar.xz \
    && printf '%s  %s\n' "${WEBKITGTK_SHA256}" webkitgtk.tar.xz | sha256sum -c - \
    && tar xf webkitgtk.tar.xz && cd webkitgtk-${WEBKITGTK_VERSION} \
    && sed -i 's/^add_subdirectory(mimalloc)$/add_subdirectory(mimalloc EXCLUDE_FROM_ALL)/' \
        Source/bmalloc/mimalloc/CMakeLists.txt \
    && grep -q 'mimalloc EXCLUDE_FROM_ALL' Source/bmalloc/mimalloc/CMakeLists.txt \
    && sed -i 's/^    auto& platformImage = nativeImage->platformImage();$/    auto platformImage = nativeImage->platformImage();/' \
        Source/WebKit/UIProcess/API/gtk/WebKitWebViewBase.cpp \
    && grep -q '^    auto platformImage = nativeImage->platformImage();$' \
        Source/WebKit/UIProcess/API/gtk/WebKitWebViewBase.cpp \
    && cmake -S . -B build -G Ninja \
        -DCMAKE_C_COMPILER=clang -DCMAKE_CXX_COMPILER=clang++ \
        -DCMAKE_BUILD_TYPE=Release \
        -DCMAKE_INSTALL_PREFIX=/usr -DCMAKE_INSTALL_LIBDIR=lib64 -DLIB_INSTALL_DIR=/usr/lib64 \
        -DCMAKE_INSTALL_LIBEXECDIR=libexec \
        -DCMAKE_EXE_LINKER_FLAGS=-fuse-ld=lld -DCMAKE_SHARED_LINKER_FLAGS=-fuse-ld=lld \
        -DCMAKE_MODULE_LINKER_FLAGS=-fuse-ld=lld \
        -DPORT=GTK -DUSE_GTK4=OFF \
        -DENABLE_DOCUMENTATION=OFF -DENABLE_INTROSPECTION=OFF \
        -DENABLE_MINIBROWSER=OFF -DENABLE_WEBDRIVER=OFF \
        -DENABLE_SPEECH_SYNTHESIS=OFF -DENABLE_GAMEPAD=OFF -DENABLE_WEB_RTC=OFF \
        -DUSE_AVIF=OFF -DUSE_JPEGXL=OFF -DUSE_LIBBACKTRACE=OFF \
    && ninja -C build -j"$(nproc)" \
    && ninja -C build install \
    && cd / && rm -rf /tmp/webkitgtk* \
    && ldconfig \
    && pkg-config --modversion webkit2gtk-4.1 | grep -q "^${WEBKITGTK_VERSION}$" \
    && test -x /usr/libexec/webkit2gtk-4.1/WebKitWebProcess \
    && test -f /usr/lib64/webkit2gtk-4.1/injected-bundle/libwebkit2gtkinjectedbundle.so

# node and npm for the UI, from nodejs.org's release tarball at the web
# image's major (Debian trixie's node is 20); EL9's AppStream carries 20 as
# a module stream too, but the tarball is pinned by checksum like the rest.
ARG NODE_VERSION=20.20.2
ARG NODE_SHA256=df770b2a6f130ed8627c9782c988fda9669fa23898329a61a871e32f965e007d
RUN curl -fsSL --retry 5 --retry-delay 10 -o /tmp/node.tar.xz \
        https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz \
    && printf '%s  %s\n' "${NODE_SHA256}" /tmp/node.tar.xz | sha256sum -c - \
    && mkdir -p /opt/node \
    && tar xJf /tmp/node.tar.xz -C /opt/node --strip-components=1 \
    && rm -f /tmp/node.tar.xz \
    && /opt/node/bin/node --version
ENV PATH=/opt/node/bin:$PATH

# Rust from rustup, the one toolchain docker/web.Dockerfile puts on PATH
# (1.99.1: Tauri's dependency tree is above the backend's 1.85 floor). It
# builds both libtacky.a's crates and the shell, so one std meets itself in
# the link (appimage.sh checks it). CARGO_HOME is set for these RUNs only;
# docker/run.sh points it under build/ at run time. rustup-init pinned by
# version and checksum as the web image pins it.
ARG RUST_VERSION=1.99.1
ENV RUSTUP_HOME=/opt/rustup
ENV PATH=/opt/cargo/bin:$PATH
ARG RUSTUP_VERSION=1.29.2
ARG RUSTUP_SHA256=5be191e8c70a5007074254cb74d78dbfdd25cd5a61c27de7b8e5410122ec24f4
RUN curl -fsSL --retry 5 --retry-delay 10 -o /tmp/rustup-init \
        https://static.rust-lang.org/rustup/archive/${RUSTUP_VERSION}/x86_64-unknown-linux-gnu/rustup-init \
    && printf '%s  %s\n' "${RUSTUP_SHA256}" /tmp/rustup-init | sha256sum -c - \
    && chmod +x /tmp/rustup-init \
    && CARGO_HOME=/opt/cargo /tmp/rustup-init -y --no-modify-path \
        --profile minimal --default-toolchain ${RUST_VERSION} \
    && rm -f /tmp/rustup-init \
    && chmod -R a+rX /opt/rustup /opt/cargo

# The Tauri CLI, pinned, `--locked` so its own dependency tree is the one its
# authors tested.
ARG TAURI_CLI_VERSION=2.12.4
RUN CARGO_HOME=/opt/cargo cargo install --locked tauri-cli --version ${TAURI_CLI_VERSION} \
    && rm -rf /opt/cargo/registry /opt/cargo/git \
    && chmod -R a+rX /opt/cargo \
    && cargo tauri --version

# The AppImage tools and runtime, the same pins as docker/web.Dockerfile
# (which says why they are driven by hand rather than by Tauri's bundler).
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
    && curl -sSLf --retry 5 --retry-delay 10 -o /usr/local/bin/linuxdeploy \
        $base/linuxdeploy/releases/download/${LINUXDEPLOY_RELEASE}/linuxdeploy-x86_64.AppImage \
    && curl -sSLf --retry 5 --retry-delay 10 -o /usr/local/bin/linuxdeploy-plugin-gtk \
        https://raw.githubusercontent.com/linuxdeploy/linuxdeploy-plugin-gtk/${LINUXDEPLOY_GTK_COMMIT}/linuxdeploy-plugin-gtk.sh \
    && curl -sSLf --retry 5 --retry-delay 10 -o /usr/local/bin/linuxdeploy-plugin-gstreamer \
        https://raw.githubusercontent.com/linuxdeploy/linuxdeploy-plugin-gstreamer/${LINUXDEPLOY_GST_COMMIT}/linuxdeploy-plugin-gstreamer.sh \
    && curl -sSLf --retry 5 --retry-delay 10 -o /usr/local/bin/appimagetool \
        https://github.com/AppImage/appimagetool/releases/download/${APPIMAGETOOL_RELEASE}/appimagetool-x86_64.AppImage \
    && printf '%s  %s\n' \
        "${LINUXDEPLOY_SHA256}"     /usr/local/bin/linuxdeploy \
        "${LINUXDEPLOY_GTK_SHA256}" /usr/local/bin/linuxdeploy-plugin-gtk \
        "${LINUXDEPLOY_GST_SHA256}" /usr/local/bin/linuxdeploy-plugin-gstreamer \
        "${APPIMAGETOOL_SHA256}"    /usr/local/bin/appimagetool \
        | sha256sum -c - \
    && chmod +x /usr/local/bin/linuxdeploy /usr/local/bin/linuxdeploy-plugin-gtk \
        /usr/local/bin/linuxdeploy-plugin-gstreamer /usr/local/bin/appimagetool

ARG APPIMAGE_RUNTIME_RELEASE=20251108
ARG APPIMAGE_RUNTIME_SHA256=2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d
ENV APPIMAGE_RUNTIME_FILE=/usr/local/share/appimage/runtime-x86_64
RUN mkdir -p "$(dirname "${APPIMAGE_RUNTIME_FILE}")" \
    && curl -sSLf --retry 5 --retry-delay 10 -o "${APPIMAGE_RUNTIME_FILE}" \
        https://github.com/AppImage/type2-runtime/releases/download/${APPIMAGE_RUNTIME_RELEASE}/runtime-x86_64 \
    && printf '%s  %s\n' "${APPIMAGE_RUNTIME_SHA256}" "${APPIMAGE_RUNTIME_FILE}" \
        | sha256sum -c -

# What docker/appimage.sh holds the finished bundle to: no ELF in it may ask
# for a GLIBC_ version above the floor, nor a GLIBCXX_ above the libstdc++
# the image compiles against (the host provides that one). The glibc floor
# is 2.35 and not this image's 2.34 for one symbol: libtacky's webrtc
# wrapper links the static libgcc_eh.a, whose unwinder calls
# _dl_find_object, which glibc added in 2.35 and EL9 carries backported in
# its 2.34 under that same version name -- so the bundle runs on EL9 as it
# does on Ubuntu 22.04, and 2.35 is the floor the user asked for. Linking
# the shared libgcc_s there instead (a libtacky change) would make it 2.34.
ENV APPIMAGE_GLIBC_FLOOR=2.35
ENV APPIMAGE_GLIBCXX_FLOOR=3.4.29

# EL9's GCC is not built with --enable-default-pie, Debian's is, and
# libtacky's C -- the shim, the bundled Tcl, LibreSSL, the a/v stack --
# compiles with no PIC flag of its own, relying on the compiler's default:
# built here as it was, the shell's link refused every object of
# libtacky.a ("relocation R_X86_64_32 cannot be used against local symbol;
# recompile with -fPIC"). A specs file beside libgcc gives this GCC Debian's
# defaults, -fPIE for a compile and -pie for a link, each only where the
# caller chose nothing (-fPIC, -fno-pie, -shared, -static, -r and -no-pie
# all win), so what is built in this image links into a PIE executable as
# it does in the web image. Last, as it is for what the image builds at run
# time, not for the layers above. ccache hashes the compiler and the
# arguments, not its specs file, so the file is named to it as an extra
# input: an object compiled before this layer existed is not served again.
ENV CCACHE_EXTRAFILES=/usr/lib/gcc/x86_64-redhat-linux/11/specs
RUN d=$(dirname "$(gcc -print-libgcc-file-name)") \
    && [ "$d/specs" = "$CCACHE_EXTRAFILES" ] \
    && gcc -dumpspecs > "$d/specs" \
    && sed -i \
        -e '/^\*cc1_options:$/{n;s/^/%{!fno-pie:%{!fno-PIE:%{!fpie:%{!fPIE:%{!fpic:%{!fPIC:-fPIE}}}}}} /}' \
        -e '/^\*self_spec:$/{n;s/^/%{!no-pie:%{!shared:%{!static:%{!static-pie:%{!r:%{!pie:%{!c:%{!S:%{!E:-pie}}}}}}}}} /}' \
        "$d/specs" \
    && printf 'int x; int f(void) { return x; } int main(void) { return f(); }\n' > /tmp/pie.c \
    && gcc -c /tmp/pie.c -o /tmp/pie.o && ! readelf -r /tmp/pie.o | grep -q 'R_X86_64_32\b' \
    && gcc /tmp/pie.c -o /tmp/pie && file /tmp/pie | grep -q 'pie executable' \
    && gcc -shared -fPIC /tmp/pie.c -o /tmp/pie.so \
    && rm -f /tmp/pie /tmp/pie.o /tmp/pie.c /tmp/pie.so

ENV PATH=/usr/lib64/ccache:$PATH

# GVfs's client half for the bundle's GIO modules (docker/appimage.sh):
# libgvfsdbus (smb:, sftp:, trash: and the rest through the host's gvfsd),
# the remote volume monitor (mounts and drives in the file chooser) and the
# libgvfscommon both link. Unpacked from EL9's gvfs-client rather than
# installed: a dnf install after the first layer could take glib2 back from
# the 2.78 built above, and the package's other files (its translations,
# the daemons' D-Bus names) are the host's business. Built against EL9's
# GLib 2.68, which is the floor here, so they call nothing the bundled 2.78
# lacks; the dconf and TLS modules already here (dconf, glib-networking)
# are the same case. Their D-Bus interface to the host's gvfsd is the one
# every Flatpak runtime's gvfs client speaks to a newer host. Last, so the
# WebKit layers above stay cached.
RUN mkdir /tmp/gvfs && cd /tmp/gvfs \
    && dnf download --quiet gvfs-client.x86_64 \
    && rpm2archive gvfs-client-*.rpm \
    && tar xzf gvfs-client-*.rpm.tgz \
        ./usr/lib64/gio/modules/libgvfsdbus.so \
        ./usr/lib64/gio/modules/libgioremote-volume-monitor.so \
        ./usr/lib64/gvfs/libgvfscommon.so \
    && install -Dm755 -t /usr/lib64/gio/modules usr/lib64/gio/modules/*.so \
    && install -Dm755 -t /usr/lib64/gvfs usr/lib64/gvfs/libgvfscommon.so \
    && cd / && rm -rf /tmp/gvfs /var/cache/dnf \
    && gio-querymodules /usr/lib64/gio/modules \
    && grep -q gvfsdbus /usr/lib64/gio/modules/giomodule.cache \
    && grep -q dconfsettings /usr/lib64/gio/modules/giomodule.cache \
    && grep -q giognutls /usr/lib64/gio/modules/giomodule.cache

WORKDIR /src
