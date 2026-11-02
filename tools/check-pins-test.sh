#!/bin/sh
# tools/check-pins.sh against a superproject of its own, in a scratch
# directory: a libtacky/ submodule at the pinned commit passes; moved to
# another commit, with a tracked file changed, or not readable it fails and
# names both commits; an untracked file is no change; the values
# docker/run.sh hands in win over git's.
#
#   docker/run.sh sh tools/check-pins-test.sh
set -eu
here=$(cd "$(dirname "$0")" && pwd)
check=$here/check-pins.sh
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
unset ANOTHER_IM_TACKY_HEAD ANOTHER_IM_TACKY_PIN ANOTHER_IM_TACKY_DIRTY || true
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
g() { git -c commit.gpgsign=false -c protocol.file.allow=always -c init.defaultBranch=main "$@"; }

g init -q "$tmp/backend"
echo one > "$tmp/backend/f" && g -C "$tmp/backend" add f && g -C "$tmp/backend" commit -qm one
first=$(g -C "$tmp/backend" rev-parse HEAD)
echo two > "$tmp/backend/f" && g -C "$tmp/backend" commit -qam two
second=$(g -C "$tmp/backend" rev-parse HEAD)
g init -q "$tmp/app"
g -C "$tmp/app" submodule -q add "$tmp/backend" libtacky
g -C "$tmp/app" -C libtacky checkout -q "$first"
g -C "$tmp/app" add libtacky && g -C "$tmp/app" commit -qm pin

pass=0
# expect ok|fail "words the output must hold" "VAR=value ... handed in" what
expect() {
    want=$1 need=$2 with=$3
    shift 3
    # shellcheck disable=SC2086 # $with is words on purpose
    if out=$(env $with "$check" "$tmp/app" 2>&1); then got=ok; else got=fail; fi
    if [ "$got" != "$want" ]; then echo "FAIL: $*: wanted $want, got $got:"; echo "$out"; exit 1; fi
    for s in $need; do
        case $out in *"$s"*) ;; *) echo "FAIL: $*: no $s in:"; echo "$out"; exit 1 ;; esac
    done
    pass=$((pass + 1))
}

expect ok "$first" "" "at the pin"
echo build-leftover > "$tmp/app/libtacky/untracked"
expect ok "" "" "an untracked file"
g -C "$tmp/app/libtacky" checkout -q "$second"
expect fail "$first $second" "" "moved to another commit"
g -C "$tmp/app/libtacky" checkout -q "$first"
echo changed > "$tmp/app/libtacky/f"
expect fail "changed $first" "" "a tracked file changed"
g -C "$tmp/app/libtacky" checkout -q -- f
expect ok "" "" "put back"
# What docker/run.sh hands in from the host wins over git's.
expect fail "$first $second" "ANOTHER_IM_TACKY_HEAD=$second" "a moved head handed in"
expect fail "changed" "ANOTHER_IM_TACKY_DIRTY=1" "dirty handed in"
expect ok "" "ANOTHER_IM_TACKY_HEAD=$first ANOTHER_IM_TACKY_PIN=$first ANOTHER_IM_TACKY_DIRTY=0" "all three handed in"
# No git to ask (a worktree's git directory the container cannot see).
mv "$tmp/app/libtacky/.git" "$tmp/app/libtacky/.git-away"
expect fail "cannot" "" "no git for libtacky/"
echo "check-pins-test: $pass passed"
