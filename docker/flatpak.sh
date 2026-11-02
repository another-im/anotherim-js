#!/usr/bin/env bash
# The Flatpak, inside docker/flatpak.Dockerfile (`make bundle-flatpak`, which
# runs it with --privileged so flatpak-builder's bubblewrap has its user
# namespaces). It needs build/backend/root/dist/libtackymedia_webrtc.so and an
# installed ui/node_modules, which bundle-flatpak makes in the web image
# first.
#
# The GNOME sdk and platform, and the rust-stable and node22 extensions the
# manifest names, go into a user installation under build/.flatpak
# (FLATPAK_USER_DIR), kept between runs: the first one downloads about 2GB
# from flathub, a later one nothing. The sdk, the platform and the two
# extensions are then held to the commits flatpak/runtime.pin records -- an
# older commit than the branch's tip is installed by commit, the way
# check-runtime-pin.sh says -- so the bundle is built against the runtime and
# the Rust it was tested with.
#
# Leaves dist/another-im-tauri-<version>-x86_64.flatpak (flatpak/build.sh).
set -euo pipefail

app=$(cd "$(dirname "$0")/.." && pwd)
cd "$app"

export FLATPAK_USER_DIR=$app/build/.flatpak
mkdir -p "$FLATPAK_USER_DIR"
export TZ=UTC LC_ALL=C.UTF-8

manifest=flatpak/im.another.messenger.yml
branch=$(sed -n "s/^runtime-version: *'\{0,1\}\([^']*\)'\{0,1\}.*/\1/p" "$manifest")
# The extensions' branch is the freedesktop sdk's the GNOME one is built on.
ext_branch=${ANOTHER_IM_FLATPAK_EXT_BRANCH:-25.08}

flatpak --user remote-add --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
flatpak --user install -y --noninteractive --no-related flathub \
    "org.gnome.Sdk//$branch" "org.gnome.Platform//$branch" \
    "org.freedesktop.Sdk.Extension.rust-stable//$ext_branch" \
    "org.freedesktop.Sdk.Extension.node22//$ext_branch"

# Nothing the build runs wants the GL, VAAPI or codecs extensions, and the
# ones flatpak picks as related for this machine's GPU make every sandboxed
# build command fail: "Extension org.freedesktop.Platform.GL.default has
# invalid merge-dirs". --no-related above, and any an earlier run installed
# go.
for ref in $(flatpak --user list --runtime --columns=ref | grep -E '^org\.freedesktop\.Platform\.(GL|GL32|VAAPI|codecs)' || true); do
    flatpak --user uninstall -y --noninteractive "$ref"
done

pin=flatpak/runtime.pin
for refb in "org.gnome.Sdk//$branch" "org.gnome.Platform//$branch" \
    "org.freedesktop.Sdk.Extension.rust-stable//$ext_branch" "org.freedesktop.Sdk.Extension.node22//$ext_branch"; do
    ref=${refb%%//*}
    want=$(awk -v r="$ref" '$1 == r { print $2 }' "$pin")
    [ -n "$want" ] || continue
    have=$(flatpak --user info --show-commit "$refb")
    if [ "$have" != "$want" ]; then
        echo "==> $refb to the pinned $want (installed: $have)"
        flatpak --user update -y --noninteractive --commit="$want" "$refb"
    fi
done

exec flatpak/build.sh "$@"
