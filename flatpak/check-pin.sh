#!/bin/sh
# The Flatpak builds the backend from an archive of the another-im workspace's
# checkouts, which ../../tools/flatpak-sources.py writes into this directory
# (another-im-src.tar.gz, another-im-sources.json, another-im-cargo-sources.json;
# none committed). flatpak-builder cannot fetch those repositories itself --
# they are private on the forge (dev.narayana.im) -- and builds from its own copy of the sources,
# so the copy has to be made from the checkouts this repo was tested against.
#
# With no argument: regenerate into a scratch directory and compare, so a
# stale set fails the way a stale tacky pin used to; a directory with no
# generated set yet passes. --sync writes the set, which is what to do before
# a build (flatpak/build.sh does). This client is expected to sit in the
# workspace, or beside a checkout of it named by $ANOTHER_IM_ROOT; a
# $TACKY_ROOT (how the workspace Makefile and ctest name the backend) puts the
# workspace at its parent.
set -eu

case "${1-}" in
    --sync) mode=sync ;;
    "") mode=check ;;
    *) echo "usage: check-pin.sh [--sync]" >&2; exit 2 ;;
esac

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
if [ -n "${ANOTHER_IM_ROOT-}" ]; then
    workspace=$ANOTHER_IM_ROOT
elif [ -n "${TACKY_ROOT-}" ]; then
    workspace=$(CDPATH= cd -- "$TACKY_ROOT/.." && pwd)
else
    workspace=$(CDPATH= cd -- "$root/.." && pwd)
fi
gen=$workspace/tools/flatpak-sources.py

if [ ! -f "$gen" ]; then
    echo "check-pin: no another-im workspace at $workspace (no tools/flatpak-sources.py)" >&2
    echo "check-pin: this client builds inside the workspace; set \$ANOTHER_IM_ROOT" >&2
    exit 1
fi

if [ "$mode" = sync ]; then
    exec python3 "$gen" "$root"
fi
if python3 "$gen" --check "$root"; then
    exit 0
fi
echo "check-pin: run  ${CHECK_PIN_SYNC_HINT:-./flatpak/check-pin.sh --sync}" >&2
exit 1
