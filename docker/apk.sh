#!/usr/bin/env bash
# The Tauri shell as an Android apk, inside docker/android.Dockerfile (`make
# apk`, which `make docker-android` runs). It assumes that image's NDK, SDK,
# JDK, Rust Android targets and Tauri CLI, and a backend root already built:
# TACKY_ROOT (the Makefile passes build/backend/root) with embed/ and
# dist/libtacky-android.a, dist/libtackymedia_webrtc-android.so and
# dist/webrtc-android.jar from `make libtacky-android webrtc-android`.
#
# Leaves dist/another-im-tauri-<version>.apk, aligned and signed with the
# project key when ANOTHER_QT_ANDROID_KEYSTORE names one (with
# ANOTHER_QT_ANDROID_KEY_ALIAS and ANOTHER_QT_ANDROID_KEYSTORE_PASS: the
# same key and variables as the Qt apk, anotherim-desktop's release.env;
# the Makefile mounts the file at /keystore), or
# dist/another-im-tauri-<version>-unsigned.apk otherwise, or with
# ANOTHER_IM_ANDROID_DEBUG=1 gradle's debug build, signed with its debug key,
# as dist/another-im-tauri-<version>-debug.apk.
#
# One build (app/build.gradle.kts): UnifiedPush, Google push where Play
# services are there, and staying connected. Google push needs the Firebase
# project's client file, google-services.json, named by
# ANOTHER_IM_GOOGLE_SERVICES (the Makefile mounts it at
# /google-services.json) and copied into gen/android/app; without it the
# apk builds all the same and offers no Google push. A release signed with
# a key is refused without it: installed over an app that pushes through
# Google it would end those pushes. ANOTHER_IM_NO_GOOGLE_PUSH=1 builds it so
# on purpose (a contributor's own build).
#
# The pieces, in order:
#   1. the UI, npm ci and vite, into ui/dist (tauri.conf.json's frontendDist);
#   2. the Android project under src-tauri/gen/android, generated once by
#      `cargo tauri android init` and committed, so a build here is a build
#      of what the repository holds, launcher icons and R8 keep rules
#      included (proguard-rules.pro keeps the org.webrtc classes the native
#      library reaches by name, and the page bridge);
#   3. libtackymedia_webrtc.so as a jniLib of the one ABI and webrtc.jar beside
#      build.gradle.kts, which names it;
#   4. `cargo tauri android build` for aarch64: cargo-mobile2 cross-compiles
#      the library crate as a cdylib with the NDK's clang (NDK_HOME), linking
#      libtacky-android.a (src-tauri/build.rs, TACKY_ROOT), and gradle packages
#      it; gradle's wrapper and the AndroidX dependencies come from the
#      network, into build/.gradle, each checked by sha256 (the wrapper's
#      distributionSha256Sum, gen/android/gradle/verification-metadata.xml;
#      after a dependency bump, regenerate it in this image with
#      `./gradlew --write-verification-metadata sha256 -x rustBuildUniversalRelease
#      -x rustBuildUniversalDebug :app:assembleUniversal{Release,Debug}
#      :app:createUniversalDebugUnitTestCoverageReport` and read the diff);
#   5. zipalign and apksigner when a key was named.
set -euo pipefail

if [ -n "${ANOTHER_QT_ANDROID_KEYSTORE-}" ] && [ -z "${ANOTHER_IM_ANDROID_DEBUG-}" ] &&
    [ -z "${ANOTHER_IM_GOOGLE_SERVICES-}" ] && [ -z "${ANOTHER_IM_NO_GOOGLE_PUSH-}" ]; then
    echo "apk.sh: a signed release needs ANOTHER_IM_GOOGLE_SERVICES (google-services.json): without it whoever updates loses Google push. ANOTHER_IM_NO_GOOGLE_PUSH=1 builds one without on purpose." >&2
    exit 1
fi

app=$(cd "$(dirname "$0")/.." && pwd)
root=${TACKY_ROOT:?the backend root: make apk sets it}
for f in embed/tacky.h dist/libtacky-android.a dist/libtackymedia_webrtc-android.so dist/webrtc-android.jar; do
    [ -e "$root/$f" ] || {
        echo "apk.sh: no $root/$f (make libtacky-android webrtc-android)" >&2
        exit 1
    }
done
export TACKY_ROOT=$root
: "${ANDROID_HOME:?the image sets this}" "${NDK_HOME:?the image sets this}" "${JAVA_HOME:?the image sets this}"

export TZ=UTC
export LC_ALL=C.UTF-8
: "${SOURCE_DATE_EPOCH:=$(git -C "$app" log -1 --format=%ct 2>/dev/null || echo 0)}"
export SOURCE_DATE_EPOCH

# Before the long build: an apk with a wrong code installs over nothing.
node "$app/tools/android-version-code.mjs" --check

echo "==> the UI"
cd "$app/ui"
npm ci --no-audit --no-fund
npm run build -- --outDir dist

cd "$app/src-tauri"
conf=$app/src-tauri/tauri.conf.json
version=$(node -p "require('$conf').version")
product=another-im-tauri

# Its own cargo target tree, apart from the host's src-tauri/target and the
# AppImage's target-container: another Rust, another target, and
# cargo-mobile2 puts the Android build under $CARGO_TARGET_DIR too.
export CARGO_TARGET_DIR=$app/src-tauri/target-android

[ -d gen/android ] || { echo "apk.sh: src-tauri/gen/android is missing (it is committed)" >&2; exit 1; }

echo "==> libtackymedia_webrtc.so + webrtc.jar into gen/android"
# jniLibs is ignored by git and outlives a build, so a library put there by
# an older build stays and gradle packages it: the libtacky_webrtc.so from
# before libtacky v1.0.0-alpha7 rode along in the apk beside its successor.
# Every plain file goes first; the Rust library is a symlink cargo-mobile2
# makes again.
find gen/android/app/src/main/jniLibs -type f -name '*.so' -delete 2>/dev/null || true
install -Dm755 "$root/dist/libtackymedia_webrtc-android.so" gen/android/app/src/main/jniLibs/arm64-v8a/libtackymedia_webrtc.so
install -Dm644 "$root/dist/webrtc-android.jar" gen/android/app/libs/webrtc.jar

gs=gen/android/app/google-services.json
if [ -n "${ANOTHER_IM_GOOGLE_SERVICES-}" ]; then
    install -m644 "$ANOTHER_IM_GOOGLE_SERVICES" "$gs"
else
    rm -f "$gs"
    echo "apk.sh: no ANOTHER_IM_GOOGLE_SERVICES: this apk offers no Google push" >&2
fi

mode=release
debug_args=()
if [ -n "${ANOTHER_IM_ANDROID_DEBUG-}" ]; then
    mode=debug
    debug_args=(--debug)
fi
echo "==> cargo tauri android build ($mode)"
# The previous run's apk would satisfy the glob below if this one left none;
# its mapping would be kept for an apk it does not decode.
rm -rf gen/android/app/build/outputs/apk gen/android/app/build/outputs/mapping
# --apk alone: since tauri-cli 2.12 --apk and --aab are plain flags (2.9 took
# true/false and refuses nothing else now), and naming one builds only that.
cargo tauri android build --ci --apk --target aarch64 --features desktop "${debug_args[@]}"

# One target, so gradle's "universal" apk is the arm64 one.
shopt -s nullglob
apks=(gen/android/app/build/outputs/apk/*/"$mode"/*.apk)
shopt -u nullglob
[ "${#apks[@]}" -ge 1 ] && [ -s "${apks[0]}" ] || {
    echo "apk.sh: gradle left no $mode apk under gen/android/app/build/outputs/apk" >&2
    exit 1
}
out=${apks[0]}
echo "==> $out"
mkdir -p "$app/dist"

# 16 KiB pages (Android 15+ devices that run with them, newer SoCs; the
# shell audit of 2026-11-02, android-11): every native library has to be
# stored uncompressed at a 16 KiB boundary in the apk and linked with
# 16 KiB-aligned LOAD segments, or the system loads it in page-size
# compatibility mode, and Android 16 says so in a dialog. NDK r29 links so
# and AGP stores so; this checks the apk as it leaves, signed or not,
# including the prebuilt libtackymedia_webrtc.so, whose link is not ours.
tools=$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)
check_16k() {
    local apk=$1 bad dir f align
    bad=$("$tools/zipalign" -c -P 16 -v 4 "$apk" | grep -E '\.so ' | grep -v '(OK' || true)
    if ! "$tools/zipalign" -c -P 16 4 "$apk" >/dev/null || [ -n "$bad" ]; then
        echo "apk.sh: $apk is not 16 KiB-aligned:" >&2
        [ -z "$bad" ] || echo "$bad" >&2
        exit 1
    fi
    dir=$(mktemp -d)
    unzip -q "$apk" 'lib/*' -d "$dir"
    for f in "$dir"/lib/*/*.so; do
        for align in $("$NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64/bin/llvm-readelf" -lW "$f" | awk '$1 == "LOAD" {print $NF}'); do
            if [ $((align)) -lt 16384 ]; then
                echo "apk.sh: ${f#"$dir"/} has a LOAD segment aligned to $align, under 16 KiB" >&2
                rm -rf "$dir"
                exit 1
            fi
        done
    done
    rm -rf "$dir"
    echo "==> 16 KiB-aligned: the zip entries and every library's LOAD segments"
}

if [ "$mode" = debug ]; then
    dest=$app/dist/$product-$version-debug.apk
    cp -f "$out" "$dest"
    check_16k "$dest"
    echo "==> done (debug, gradle's debug key):"
    sha256sum "$dest"; ls -l "$dest"
    exit 0
fi

# R8's mapping for this apk (the shell audit of 2026-11-02, android-12):
# beside it in dist, never in it, so a stack trace from the field can be
# turned back into class names and lines (retrace). The release builds
# keep it; whoever copies the apk to the release folder copies it too.
shopt -s nullglob
maps=(gen/android/app/build/outputs/mapping/*[Rr]elease/mapping.txt)
shopt -u nullglob
[ "${#maps[@]}" -ge 1 ] && [ -s "${maps[0]}" ] || {
    echo "apk.sh: R8 left no mapping.txt for the release apk" >&2
    exit 1
}
mapping=$app/dist/$product-$version-mapping.txt
cp -f "${maps[0]}" "$mapping"
echo "==> $mapping"

if [ -z "${ANOTHER_QT_ANDROID_KEYSTORE-}" ]; then
    dest=$app/dist/$product-$version-unsigned.apk
    cp -f "$out" "$dest"
    check_16k "$dest"
    echo "==> done (unsigned: name a keystore in ANOTHER_QT_ANDROID_KEYSTORE to sign):"
    sha256sum "$dest"; ls -l "$dest"
    exit 0
fi

[ -x "$tools/apksigner" ] || { echo "apk.sh: no apksigner under $ANDROID_HOME/build-tools" >&2; exit 1; }
: "${ANOTHER_QT_ANDROID_KEY_ALIAS:?ANOTHER_QT_ANDROID_KEYSTORE is set but ANOTHER_QT_ANDROID_KEY_ALIAS is not}"
echo "==> signing"
aligned=$CARGO_TARGET_DIR/$product-$version-aligned.apk
signed=$app/dist/$product-$version.apk
# -P 16: shared libraries on 16 KiB boundaries (build-tools 35+); -p
# promised only 4 KiB, which a rewrite of the archive could leave them at.
"$tools/zipalign" -P 16 -f 4 "$out" "$aligned"
pass_args=()
if [ -n "${ANOTHER_QT_ANDROID_KEYSTORE_PASS-}" ]; then
    pass_args=(--ks-pass env:ANOTHER_QT_ANDROID_KEYSTORE_PASS
               --key-pass env:ANOTHER_QT_ANDROID_KEYSTORE_PASS)
fi
rm -f "$signed"
"$tools/apksigner" sign \
    --ks "$ANOTHER_QT_ANDROID_KEYSTORE" --ks-key-alias "$ANOTHER_QT_ANDROID_KEY_ALIAS" \
    "${pass_args[@]}" \
    --out "$signed" "$aligned"
"$tools/apksigner" verify --print-certs "$signed"
check_16k "$signed"
# The same bytes under the name the build with Google push had before 0.11,
# for whoever updates by that name; gone in 0.12. Only with Google push in it.
if [ -f "$gs" ]; then
    cp -f "$signed" "$app/dist/$product-$version-gms.apk"
    if [ -f "$signed.idsig" ]; then cp -f "$signed.idsig" "$app/dist/$product-$version-gms.apk.idsig"; fi
fi
echo "==> done:"
sha256sum "$signed"; ls -l "$signed"
