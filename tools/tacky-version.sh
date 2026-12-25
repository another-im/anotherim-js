#!/bin/sh
# What the About page says of the libtacky a build embeds (ui/vite.config.ts
# buildInfo, the Makefile, docker/run.sh, flatpak/build.sh): the release the
# tree says it is, its LibraryVersion (disco.tcl, the
# last release until the next release commit), and the commit, which tells
# builds apart, with -dirty when the tree has changes -- "1.2.14 (5b201e0b)". Without
# LibraryVersion, the tag git describe names; without git, the version alone;
# "unknown" when neither says.
#
#   tools/tacky-version.sh <libtacky tree>
dir=${1:-libtacky}
# xmpp/discovery/ since 1.5-rc3, xmpp/modules/ before.
version=$(sed -n 's/^namespace eval ::tacky { variable LibraryVersion \([^ }]*\) }.*/\1/p' \
    "$dir/tacky/xmpp/discovery/disco.tcl" "$dir/tacky/xmpp/modules/disco.tcl" 2>/dev/null | head -n 1)
describe=
# Only a tree with its own .git: git -C in one not checked out would
# describe the superproject.
if [ -e "$dir/.git" ]; then
    describe=$(git -C "$dir" describe --tags --long --always --dirty 2>/dev/null)
fi
hash=$(printf '%s' "$describe" | sed -n 's/^.*-[0-9][0-9]*-g\([0-9a-f]\{7,\}\(-dirty\)\{0,1\}\)$/\1/p')
if [ -z "$hash" ] && printf '%s' "$describe" | grep -Eq '^[0-9a-f]{7,}(-dirty)?$'; then hash=$describe; fi
if [ -z "$version" ]; then
    version=$(printf '%s' "$describe" | sed -n 's/^v\{0,1\}\(.*\)-[0-9][0-9]*-g[0-9a-f]\{7,\}\(-dirty\)\{0,1\}$/\1/p')
fi
if [ -n "$version" ] && [ -n "$hash" ]; then echo "$version ($hash)"
elif [ -n "$version" ]; then echo "$version"
elif [ -n "$hash" ]; then echo "($hash)"
else echo unknown
fi
