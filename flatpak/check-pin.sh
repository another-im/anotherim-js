#!/bin/sh
# The Flatpak builds the backend from the nested libtacky/ and the tarballs its
# make would download, which ../tools/flatpak-sources.py lists in this
# directory (another-im-sources.json, another-im-cargo-sources.json and
# node-modules.tar.gz, none committed; it also keeps the committed
# cargo-sources.json, the shell's crates, in step with src-tauri/Cargo.lock).
# flatpak-builder cannot fetch the backend itself -- it is private on the
# forge (dev.another.im) -- and builds from its own copy of the sources, so
# the lists have to be made from the checkout this repo was tested against.
#
# With no argument: regenerate in memory and compare, so a stale set fails
# the way a stale tacky pin would; a directory with no generated set yet
# passes. --sync writes the set, which is what to do before a build
# (flatpak/build.sh does).
set -eu

case "${1-}" in
    --sync) mode=sync ;;
    "") mode=check ;;
    *) echo "usage: check-pin.sh [--sync]" >&2; exit 2 ;;
esac

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
gen=$root/tools/flatpak-sources.py

if [ "$mode" = sync ]; then
    exec python3 "$gen" "$root"
fi
if python3 "$gen" --check "$root"; then
    exit 0
fi
echo "check-pin: run  ${CHECK_PIN_SYNC_HINT:-./flatpak/check-pin.sh --sync}" >&2
exit 1
