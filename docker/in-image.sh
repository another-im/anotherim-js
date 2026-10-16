#!/usr/bin/env bash
# The web image's half of `make docker-build`, inside docker/web.Dockerfile
# (run through docker/run.sh with the checkout at /src). In order:
#
#   1. the backend from the nested libtacky/: libtacky.a and the libwebrtc media
#      backend into build/backend/root/dist (`make backend`'s native half);
#   2. the browser client: the wasm backend and the UI into dist/web, and
#      dist/anotherim-js-<version>.tar.gz (`make web-tar`).
#
# The AppImage is docker-build's other half, `make bundle-appimage` in
# docker/appimage.Dockerfile (Rocky Linux 9, for its glibc floor), which the
# Makefile runs after this script; until 2026-10-15 it was this script's
# third step, in this image, and the bundle needed Debian's glibc.
#
# Every step is the Makefile's own target, so a run is incremental and a
# failed one resumes where it stopped. JOBS (every core by default) is handed
# to the backend's make and to the webrtc wrapper's; make runs -j where the
# Makefiles allow it.
set -euo pipefail
. "$(dirname "$0")/in-image-common.sh"

# A tree left by an earlier dist/web is rebuilt, not trusted: web-tar packs
# what is there.
rm -rf dist/web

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

step "done"
ls -l dist/*.tar.gz build/backend/root/dist/
du -sh dist/web
