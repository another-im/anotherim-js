#!/bin/sh
# `make check-pins`, which every release target depends on (the audit of
# 2026-10-27, S4): the nested libtacky/ must be the commit this tree pins
# (its gitlink, `git rev-parse HEAD:libtacky`), with no tracked file
# changed, or the release ships another backend than the one its notes and
# its About page name -- as 0.3.7's apk did with a stale libtacky. Files the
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
echo "check-pins: libtacky/ is ${pin}, the commit this tree pins"
