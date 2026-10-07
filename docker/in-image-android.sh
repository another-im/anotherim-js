#!/usr/bin/env bash
# The apk from this clone, inside docker/android.Dockerfile (`make
# docker-android`, which runs it through docker/run.sh with the checkout at
# /src). In order:
#
#   1. the backend cross-built for bionic from the nested libtacky/:
#      build/backend/root/dist/libtacky-android.a (`make libtacky-android`,
#      the backend's platforms/android.mk);
#   2. its libwebrtc media backend for arm64: libtackymedia_webrtc-android.so and
#      webrtc-android.jar beside it (`make webrtc-android`, the backend's
#      platforms/webrtc.mk);
#   3. the UI and the Tauri shell as dist/another-im-tauri-<version>.apk,
#      signed when ANOTHER_QT_ANDROID_KEYSTORE names a key, -unsigned.apk
#      otherwise (`make apk`, docker/apk.sh).
#
# Every step is the Makefile's own target, so a run is incremental and a
# failed one resumes where it stopped; every build tree is under build/.
# JOBS (every core by default) reaches every cmake, ninja and cargo run.
set -euo pipefail
cd /src

export TZ=UTC LC_ALL=C.UTF-8
: "${SOURCE_DATE_EPOCH:=0}"
export SOURCE_DATE_EPOCH
: "${JOBS:=$(nproc)}"
export JOBS
: "${ANDROID_NDK:?the android image sets this}" "${ANDROID_HOME:?the android image sets this}"
echo "==> SOURCE_DATE_EPOCH=$SOURCE_DATE_EPOCH JOBS=$JOBS"

step() { echo; echo "==> $*"; }

# Not -j, for the reason docker/in-image.sh gives for `make libtacky`: the
# backend's merge names archives that come out of other rules' ninja runs.
step "the backend for bionic: libtacky-android.a"
make libtacky-android

step "the webrtc media backend for arm64: libtackymedia_webrtc-android.so, webrtc-android.jar"
make webrtc-android

step "the Tauri shell: the apk"
make apk

step "done"
ls -l build/backend/root/dist/ dist/*.apk
