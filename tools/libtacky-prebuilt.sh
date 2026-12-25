#!/bin/sh
# A prebuilt libtacky for this build (the Makefile's LIBTACKY_PREBUILT, docs/packaging.md,
# "Building against a prebuilt libtacky"): find it, check it is the release
# this tree is written against (LIBTACKY_VERSION: version, abi, wire) and lay
# out the root the shell's build.rs links (embed/ and dist/, as links into it).
#
#   tools/libtacky-prebuilt.sh SPEC OUTDIR
#
# SPEC is a libtacky prefix -- an unpacked release package
# (libtacky-<version>-<platform>/) or an installed one (/usr) -- or the word
# pkg-config, which asks `$PKG_CONFIG --variable=manifest libtacky` where the
# installed one is. Either way its share/libtacky/manifest.json (libtacky's
# tools/release/stage.py) says what it is and where its parts lie.
#
# On success writes OUTDIR/root/{embed,dist/libtacky.a,dist/libtackymedia_webrtc.so}
# and OUTDIR/libtacky.mk (PREBUILT_VERSION, PREBUILT_COMMIT, PREBUILT_PREFIX,
# PREBUILT_ROOT, PREBUILT_WASM, PREBUILT_MEDIA, PREBUILT_MANIFEST) and prints
# nothing; on a mismatch or a missing part it says why on stderr and
# prints FAIL. A different commit than the submodule's pin is said, not
# refused: the pin is the version.
set -u
spec=${1:?usage: tools/libtacky-prebuilt.sh SPEC OUTDIR}
out=${2:?usage: tools/libtacky-prebuilt.sh SPEC OUTDIR}
here=$(cd "$(dirname "$0")/.." && pwd)
fail() { echo "LIBTACKY_PREBUILT: $*" >&2; echo FAIL; exit 1; }

if [ "$spec" = pkg-config ]; then
    pc=${PKG_CONFIG:-pkg-config}
    manifest=$($pc --variable=manifest libtacky 2>/dev/null) ||
        fail "$pc knows no libtacky (install it, or set PKG_CONFIG_PATH to its lib/pkgconfig)"
else
    [ -d "$spec" ] || fail "$spec is not a directory (unpack the release package first, or say pkg-config)"
    manifest=$(cd "$spec" && pwd)/share/libtacky/manifest.json
fi
[ -f "$manifest" ] || fail "no $manifest: not a libtacky package (libtacky's make release or make install writes one)"
prefix=$(cd "$(dirname "$manifest")/../.." && pwd)

# KEY=VALUE lines out of the manifest, the paths made absolute.
facts=$(python3 - "$manifest" "$prefix" <<'EOF'
import json, os, sys
m = json.load(open(sys.argv[1]))
p = sys.argv[2]
f = m.get("files", {})
def path(k):
    return os.path.join(p, f[k]) if k in f else ""
for k, v in (("version", m.get("version", "")), ("abi", m.get("abi", "")), ("wire", m.get("wire", "")),
             ("commit", m.get("commit", "")), ("platform", m.get("platform", "")),
             ("dirty", "-dirty" if m.get("dirty") else ""),
             ("rustc", m.get("build", {}).get("RUSTC", "")),
             ("archive", path("archive")), ("include", path("include")), ("media", path("media")),
             ("wasm", path("wasm"))):
    print(f"{k}={v}")
EOF
) || fail "cannot read $manifest"
get() { printf '%s\n' "$facts" | sed -n "s/^$1=//p"; }
version=$(get version) abi=$(get abi) wire=$(get wire) commit=$(get commit)
archive=$(get archive) include=$(get include) media=$(get media) wasm=$(get wasm) dirty=$(get dirty)

pin() { sed -n "s/^$1 *= *//p" "$here/LIBTACKY_VERSION"; }
want_version=$(pin LIBTACKY_VERSION) want_abi=$(pin LIBTACKY_ABI) want_wire=$(pin LIBTACKY_WIRE)
bad=
[ "$version" = "$want_version" ] || bad="$bad version"
[ "$abi" = "$want_abi" ] || bad="$bad abi"
[ "$wire" = "$want_wire" ] || bad="$bad wire"
if [ -n "$bad" ]; then
    {
        echo "LIBTACKY_PREBUILT: $prefix is not the libtacky this tree is written against (${bad# } differ):"
        echo "    the prebuilt:      version $version, abi $abi, wire $wire (commit $commit)"
        echo "    LIBTACKY_VERSION:  version $want_version, abi $want_abi, wire $want_wire"
        echo "  Build against libtacky $want_version, or move this tree to $version (LIBTACKY_VERSION and the libtacky/ pin, together)."
    } >&2
    echo FAIL
    exit 1
fi

[ -n "$archive" ] && [ -f "$archive" ] || fail "$prefix has no archive (manifest files.archive)"
[ -n "$include" ] && [ -f "$include/tacky.h" ] || fail "$prefix has no tacky.h (manifest files.include)"

# The submodule's pin, for the note below: docker/run.sh hands it in, or git here.
pinned=${ANOTHER_IM_TACKY_PIN:-$(git -C "$here" rev-parse HEAD:libtacky 2>/dev/null || true)}
if [ -n "$pinned" ] && [ -n "$commit" ] && [ "$commit" != unknown ] && [ "$commit" != "$pinned" ]; then
    echo "LIBTACKY_PREBUILT: note: libtacky $version at ${commit%"${commit#????????}"}, the submodule pins ${pinned%"${pinned#????????}"} (same version: built)" >&2
fi

# The shell's Rust std is linked beside the archive's, which holds only
# when one toolchain built both (src-tauri/build.rs, hide_rust): said, not
# refused, since cargo here may not be the Rust the build uses.
rustc_here=$(rustc --version 2>/dev/null || true)
rustc_pkg=$(get rustc)
if [ -n "$rustc_pkg" ] && [ -n "$rustc_here" ] && [ "$rustc_pkg" != "$rustc_here" ]; then
    echo "LIBTACKY_PREBUILT: note: the package's crates were built by $rustc_pkg, this build has $rustc_here; if the link fails on a duplicate rust_eh_personality, build libtacky with this Rust" >&2
fi

rm -rf "$out/root"
mkdir -p "$out/root/dist"
ln -sfn "$include" "$out/root/embed"
ln -sfn "$archive" "$out/root/dist/$(basename "$archive")"
[ -n "$media" ] && [ -f "$media" ] && ln -sfn "$media" "$out/root/dist/$(basename "$media")"
# What the About page says, as tools/tacky-version.sh says it of a checkout:
# "1.3.0-beta6 (1a2b3c4d)".
case $commit in *[!0-9a-f]*|'') short= ;; *) short=${commit%"${commit#????????}"}$dirty ;; esac
cat > "$out/libtacky.mk" <<EOF
# Written by tools/libtacky-prebuilt.sh from $manifest.
PREBUILT_MANIFEST := $manifest
PREBUILT_PREFIX   := $prefix
PREBUILT_ROOT     := $(cd "$out/root" && pwd)
PREBUILT_VERSION  := $version
PREBUILT_COMMIT   := $commit
PREBUILT_STAMP    := $version${short:+ ($short)}
PREBUILT_MEDIA    := $media
PREBUILT_WASM     := $wasm
EOF
