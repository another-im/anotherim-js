#!/usr/bin/env bash
# The whole build of this clone, inside docker/web.Dockerfile (`make
# docker-build`, which runs it through docker/run.sh with the checkout at
# /src). In order:
#
#   1. the backend from the nested libtacky/: libtacky.a and the libwebrtc media
#      backend into build/backend/root/dist (`make backend`'s native half);
#   2. the browser client: the wasm backend and the UI into dist/web, and
#      dist/anotherim-js-<version>.tar.gz (`make web-tar`);
#   3. the Tauri shell as dist/another-im-tauri-<version>-x86_64.AppImage
#      (`make appimage`, docker/appimage.sh).
#
# Every step is the Makefile's own target, so a run is incremental and a
# failed one resumes where it stopped. JOBS (every core by default) is handed
# to the backend's make and to the webrtc wrapper's; make runs -j where the
# Makefiles allow it.
set -euo pipefail
cd /src

export TZ=UTC LC_ALL=C.UTF-8
: "${SOURCE_DATE_EPOCH:=0}"
export SOURCE_DATE_EPOCH
: "${JOBS:=$(nproc)}"
export JOBS
echo "==> SOURCE_DATE_EPOCH=$SOURCE_DATE_EPOCH JOBS=$JOBS"

# A tree left by an earlier dist/web is rebuilt, not trusted: web-tar packs
# what is there.
rm -rf dist/web

step() { echo; echo "==> $*"; }

step "the backend: libtacky.a and libtackymedia_webrtc.so"
# Not -j: the backend's Makefile names librtcma.a, librtcmv.a and the vendored
# libopus.a/libvpx.a as inputs of the archive without a rule of their own
# (each comes out of its binding's ninja run), so a parallel make asks for
# them before that run and stops. JOBS still reaches every cmake, ninja and
# cargo run inside it.
make libtacky
make webrtc

step "the browser client: dist/web and its tarball"
# The node modules first and alone: web-tar's own make of `web` wants them
# too, and two npm installs into one tree race on esbuild's binary (ETXTBSY).
make ui-install
make -j"$JOBS" web-tar

step "the Tauri shell: the AppImage"
make appimage

step "done"
ls -l dist/*.tar.gz dist/*.AppImage build/backend/root/dist/
du -sh dist/web
