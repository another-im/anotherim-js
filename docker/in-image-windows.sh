#!/usr/bin/env bash
# The Windows build of this clone, inside docker/windows.Dockerfile (`make
# docker-windows`, which runs it through docker/run.sh windows with the
# checkout at /src). In order:
#
#   1. the backend for Windows x64 from the nested libtacky/ -- libtacky-win.a
#      (its platforms/windows.mk, MinGW-w64) and libtacky_webrtc-win.dll (its
#      platforms/webrtc.mk win-dll) into build/backend/root/dist -- or, with
#      a sibling libtacky mounted at /libtacky (TACKY_ROOT), that checkout's
#      own dist/, which its `make docker-windows` built;
#   2. the UI and the Tauri shell as
#      dist/another-im-tauri-<version>-x86_64-setup.exe (docker/tauri-windows.sh);
#   3. the smoke run: the installer unpacked and its exe started under wine,
#      headless (docker/smoke-windows.sh). ANOTHER_IM_WIN_SMOKE=0 skips it.
#
# Every step is the Makefile's own target, so a run is incremental.
set -euo pipefail
cd /src

export TZ=UTC LC_ALL=C.UTF-8
: "${SOURCE_DATE_EPOCH:=0}"
export SOURCE_DATE_EPOCH
: "${JOBS:=$(nproc)}"
export JOBS
echo "==> SOURCE_DATE_EPOCH=$SOURCE_DATE_EPOCH JOBS=$JOBS"

step() { echo; echo "==> $*"; }

# Not -j at this level, for the reason docker/in-image.sh gives; JOBS
# reaches every cmake, ninja and cargo run inside.
step "the installer (make windows-setup)"
make windows-setup

if [ "${ANOTHER_IM_WIN_SMOKE:-1}" != 0 ]; then
    step "the smoke run (make windows-smoke)"
    make windows-smoke
fi

step "done"
ls -l dist/*-setup.exe
