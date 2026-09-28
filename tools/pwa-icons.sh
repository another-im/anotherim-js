#!/usr/bin/env bash
# The web app's icons, rasterised from the web favicon (2026-09-28, the
# user's https://web.another.im/images/favicon.svg, placed as is):
# ui/public/icons/icon.svg is the favicon and the PWA icon (the figure on a
# #222222 tile, rounded), tools/icons/
# maskable.svg the same full-bleed with the figure inside the 80% safe
# circle, tools/icons/badge.svg the figure in white on transparency (Android
# draws a notification badge from its alpha alone). Run by hand and commit
# the output (ui/public/icons/).
#
# Rasterised by `cargo tauri icon` (resvg inside; no librsvg or ImageMagick
# needed), which writes a platform set per source; the sizes the manifest
# names are picked out of it.
set -euo pipefail

here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
root=$(dirname "$here")
out=$root/ui/public/icons
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

pick() { # <set dir> <size> <destination>
    local found
    # Android's set has a round launcher icon beside the square one at the
    # same size; the manifest's icons are the square ones.
    found=$(find "$1" -name '*.png' -not -name '*_round*' -print0 | sort -z | xargs -0 file | grep -F ", $2 x $2," | head -1 | cut -d: -f1)
    [ -n "$found" ] || { echo "no $2 px icon in $1" >&2; exit 1; }
    cp "$found" "$3"
}

cargo tauri icon "$out/icon.svg" -o "$tmp/icon" >/dev/null
pick "$tmp/icon" 192 "$out/icon-192.png"
pick "$tmp/icon" 512 "$out/icon-512.png"

cargo tauri icon "$here/icons/maskable.svg" -o "$tmp/maskable" >/dev/null
pick "$tmp/maskable" 192 "$out/maskable-192.png"
pick "$tmp/maskable" 512 "$out/maskable-512.png"

cargo tauri icon "$here/icons/badge.svg" -o "$tmp/badge" >/dev/null
pick "$tmp/badge" 96 "$out/badge-96.png"

echo "icons written to $out"
