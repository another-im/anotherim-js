#!/bin/sh
# `make check-names`: the client names no gateway of ours. It knows a gateway
# by its XEP-0030 identity, so neither the name of our Telegram gateway nor
# its host belongs in the sources, tests or docs. Let off: CHANGELOG.md's
# released versions and the generated API types (libtacky's words).
# Plain grep, no git: the container cannot see a worktree's git directory.
set -u
cd "$(dirname "$0")/.." || exit 1
# Spelled so that this file does not match itself.
names='tacky[g]ram|(^|[^a-z0-9-])(telegram|tg)[.]another[.]im'

found=$(
    grep -rnIiE "$names" . --exclude=CHANGELOG.md \
        --exclude-dir=.git --exclude-dir=libtacky --exclude-dir=node_modules \
        --exclude-dir=generated --exclude-dir=build --exclude-dir='dist*' \
        --exclude-dir='target*' --exclude-dir='.[a-z]*' --exclude-dir=repo \
        --exclude-dir=build-dir --exclude-dir=jniLibs
    sed '/^## [0-9]/,$d' CHANGELOG.md | grep -niE "$names" | sed 's/^/.\/CHANGELOG.md:/'
)
[ -z "$found" ] && exit 0
echo "check-names: our own gateway is named; say what is meant (a gateway, telegram.example.org):" >&2
echo "$found" | cut -c1-200 >&2
exit 1
