#!/bin/sh
# `make check-macos` (macos-12, 2026-11-02): the shell's macOS code type-checked
# on Linux, `cargo check --target aarch64-apple-darwin --features desktop`,
# so the ~100 `target_os = "macos"` arms are compiled by a gate here and not
# only by a build on the Mac.
#
#   tools/check-macos.sh
#
# A check, not a build: nothing is linked and no Apple SDK is needed (the
# objc2 family, security-framework and keyring declare their externs and
# compile without one). Two things stand in for what a Mac build has:
#
#   - Rust's standard library for the target. The build image's toolchain
#     has its own target and wasm32-unknown-emscripten only, and its
#     RUSTUP_HOME is read-only in the container, so the rust-std component
#     of the image's own Rust release is fetched once from
#     static.rust-lang.org, checked against the checksum pinned below, and
#     unpacked under build/rust-std-darwin/ as a sysroot that only the
#     target's crates are given (CARGO_TARGET_<T>_RUSTFLAGS: build scripts
#     and proc macros stay on the image's own std). A Rust bump in
#     docker/web.Dockerfile needs DARWIN_STD_SHA256 here bumped with it; the
#     script says so rather than fetching an unchecked file.
#   - The backend and the page: build.rs wants a libtacky root with
#     embed/tacky.h and dist/libtacky.a, and tauri's context macro the
#     frontend's files. A check links nothing and embeds them for no one, so
#     an empty root and a one-page frontend under build/check-macos do.
#   - A C compiler for the target. A few crates' build scripts compile a
#     file of C or Objective-C through cc-rs (objc2-exception-helper's
#     try/catch); its object would only matter to a link, so CC for the
#     target is a stand-in that writes an empty object where it is told to.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
target=aarch64-apple-darwin
# The image's Rust (docker/web.Dockerfile RUST_VERSION) and the checksum
# static.rust-lang.org publishes for its rust-std of the target.
DARWIN_STD_VERSION=1.99.1
DARWIN_STD_SHA256=fe79d6ab5a0321de26463999d8c112b8ad3eafbcbcf822d66a2300b45dde1031

die() { echo "check-macos: $*" >&2; exit 1; }

have=$(rustc -V | cut -d' ' -f2)
[ "$have" = "$DARWIN_STD_VERSION" ] || \
    die "rustc is $have, the pinned rust-std is $DARWIN_STD_VERSION: bump DARWIN_STD_VERSION and DARWIN_STD_SHA256 in tools/check-macos.sh"

sysroot=$root/build/rust-std-darwin/$DARWIN_STD_VERSION
if [ ! -d "$sysroot/lib/rustlib/$target/lib" ]; then
    name=rust-std-$DARWIN_STD_VERSION-$target
    tmp=$root/build/rust-std-darwin/.fetch
    rm -rf "$tmp" && mkdir -p "$tmp"
    echo "check-macos: fetching $name"
    curl -fsSL -o "$tmp/$name.tar.xz" "https://static.rust-lang.org/dist/$name.tar.xz" || \
        die "could not fetch $name.tar.xz (the first run needs the network)"
    printf '%s  %s\n' "$DARWIN_STD_SHA256" "$tmp/$name.tar.xz" | sha256sum -c - >/dev/null || \
        die "$name.tar.xz does not match DARWIN_STD_SHA256"
    tar -xJf "$tmp/$name.tar.xz" -C "$tmp"
    mkdir -p "$sysroot/lib/rustlib"
    mv "$tmp/$name/rust-std-$target/lib/rustlib/$target" "$sysroot/lib/rustlib/$target"
    rm -rf "$tmp"
fi

stub=$root/build/check-macos
mkdir -p "$stub/root/embed" "$stub/root/dist" "$stub/dist"
[ -f "$stub/root/embed/tacky.h" ] || : > "$stub/root/embed/tacky.h"
[ -f "$stub/root/dist/libtacky.a" ] || : > "$stub/root/dist/libtacky.a"
cat > "$stub/cc" <<'CC'
#!/bin/sh
# check-macos's stand-in compiler: an empty file where -o says, nothing else.
out=
while [ "$#" -gt 0 ]; do [ "$1" = -o ] && { out=$2; shift; }; shift; done
[ -n "$out" ] && : > "$out"
CC
chmod +x "$stub/cc"
[ -f "$stub/dist/index.html" ] || echo '<!doctype html><title>check</title>' > "$stub/dist/index.html"

cd "$root/src-tauri"
TACKY_ROOT=$stub/root \
TAURI_CONFIG="{\"build\":{\"frontendDist\":\"$stub/dist\"}}" \
CC_aarch64_apple_darwin=$stub/cc AR_aarch64_apple_darwin=ar \
CARGO_TARGET_AARCH64_APPLE_DARWIN_RUSTFLAGS="--sysroot=$sysroot" \
CARGO_TARGET_DIR=$root/src-tauri/target/check-macos \
    cargo check --locked --target $target --features desktop --lib --bins "$@"
echo "check-macos: the shell's macOS code type-checks"
