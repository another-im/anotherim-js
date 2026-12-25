#!/bin/sh
# `make check-pins`, which every release target depends on: the nested libtacky/ must be the commit this tree pins
# (its gitlink, `git rev-parse HEAD:libtacky`), with no tracked file
# changed, or the release ships another backend than the one its notes and
# its About page name. Files the
# backend's own builds leave untracked do not count (`git describe --dirty`
# does not count them either).
#
#   tools/check-pins.sh [CHECKOUT]     (default: this script's checkout)
#
# In the container git cannot see a worktree's (or a superproject's
# submodule's) git directory, so docker/run.sh works the three out on the
# host and hands them in: ANOTHER_IM_TACKY_HEAD, ANOTHER_IM_TACKY_PIN and
# ANOTHER_IM_TACKY_DIRTY (1 or 0); a value given wins over git's. Exits 1,
# saying both commits, when they differ, the checkout is dirty, or either
# cannot be read. The Makefile skips it for TACKY_UNPINNED=1 and for a
# backend outside this checkout (TACKY_ROOT, TACKY, a sibling ../libtacky).
set -u
checkout=${1:-$(cd "$(dirname "$0")/.." && pwd)}
sub=$checkout/libtacky

# Git is asked about libtacky/ only when it has a .git of its own: in a
# tree not checked out, git -C would answer for the checkout around it.
own_git() { [ -e "$sub/.git" ] && git -C "$sub" "$@" 2>/dev/null; }
head=${ANOTHER_IM_TACKY_HEAD:-$(own_git rev-parse HEAD)}
pin=${ANOTHER_IM_TACKY_PIN:-$(git -C "$checkout" rev-parse HEAD:libtacky 2>/dev/null)}
# Spelled out rather than one ${...:-$(...)}: macOS's /bin/sh, bash 3.2,
# cannot parse a $( ) holding a group's closing } inside that expansion.
dirty=${ANOTHER_IM_TACKY_DIRTY:-}
if [ -z "$dirty" ] && s=$(own_git status --porcelain --untracked-files=no); then
    [ -n "$s" ] && dirty=1 || dirty=0
fi

fail() {
    echo "check-pins: $1" >&2
    echo "    libtacky/ is at:  ${head:-(unknown)}" >&2
    echo "    this tree pins:   ${pin:-(unknown)}" >&2
    echo "  Put it back with 'git submodule update libtacky' (or commit the new pin);" >&2
    echo "  TACKY_UNPINNED=1 builds whatever is there, for a build that is no release." >&2
    exit 1
}

[ -n "$head" ] && [ -n "$pin" ] || fail "cannot tell which libtacky this tree builds (no git for libtacky/ or no gitlink)"
[ "$head" = "$pin" ] || fail "libtacky/ is not the commit this tree pins"
[ "$dirty" = 0 ] || fail "libtacky/ has changed files$([ "$dirty" = 1 ] || echo ' (or git could not say)')"

# And the version this tree is written against (LIBTACKY_VERSION, which a
# build against a prebuilt libtacky holds the package to) is that commit's:
# its LibraryVersion, its C ABI (TACKY_ABI_VERSION, 1 before tacky.h named
# it) and its wire API (the schema's "version"). Read from the checked-out
# tree, which is the pinned commit with nothing changed by now.
pins=$checkout/LIBTACKY_VERSION
want() { sed -n "s/^$1 *= *//p" "$pins" 2>/dev/null; }
# disco.tcl: xmpp/discovery/ since 1.5-rc3, xmpp/modules/ before.
has_version=$(sed -n 's/^namespace eval ::tacky { variable LibraryVersion \([^ }]*\) }.*/\1/p' \
    "$sub/tacky/xmpp/discovery/disco.tcl" "$sub/tacky/xmpp/modules/disco.tcl" 2>/dev/null | head -n 1)
has_abi=$(sed -n 's/^#define TACKY_ABI_VERSION *\([0-9][0-9]*\).*/\1/p' "$sub/embed/tacky.h" 2>/dev/null)
[ -n "$has_abi" ] || has_abi=1
has_wire=$(sed -n 's/^  "version": *\([0-9][0-9]*\).*/\1/p' "$sub/schema/tacky.schema.json" 2>/dev/null | head -n 1)
[ -f "$pins" ] || fail "no LIBTACKY_VERSION"
if [ "$(want LIBTACKY_VERSION)" != "$has_version" ] || [ "$(want LIBTACKY_ABI)" != "$has_abi" ] || [ "$(want LIBTACKY_WIRE)" != "$has_wire" ]; then
    echo "check-pins: LIBTACKY_VERSION is not the pinned libtacky's" >&2
    echo "    LIBTACKY_VERSION:  version $(want LIBTACKY_VERSION), abi $(want LIBTACKY_ABI), wire $(want LIBTACKY_WIRE)" >&2
    echo "    libtacky/ ($pin): version ${has_version:-(none)}, abi $has_abi, wire ${has_wire:-(none)}" >&2
    echo "  Move the pin and LIBTACKY_VERSION together." >&2
    exit 1
fi
echo "check-pins: libtacky/ is ${pin}, the commit this tree pins, libtacky $has_version (abi $has_abi, wire $has_wire) as LIBTACKY_VERSION says"
