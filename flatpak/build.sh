#!/usr/bin/env bash
# Build the Flatpak bundle into dist/.
#
#   flatpak/build.sh [--keep-repo]
#   flatpak/build.sh --repo DIR --branch NAME --gpg-sign KEYRING
#
# `make bundle-flatpak` runs it in this clone's flatpak image
# (docker/flatpak.sh, which installs the pinned GNOME runtime first).
#
# Settled here rather than left to the caller, so that anyone building from a
# clean clone gets the same bundle: the backend sources are written from the
# checkout and the runtime pin is checked first, and
# SOURCE_DATE_EPOCH is taken from the commit date and handed to
# flatpak-builder. Left to itself flatpak-builder dates the build by the
# manifest's *file mtime*, which is whenever the tree happened to be checked
# out - so the same commit gives a different bundle on every machine.
#
# --keep-repo leaves flatpak/repo alone. By default it is rebuilt from scratch,
# because an ostree repo that already holds a commit for this ref is a second
# input nobody records.
#
# --repo DIR --branch NAME --gpg-sign KEYRING commit the build into a kept
# repository instead, the one the users' remote is (docs/flatpak.md): DIR is
# never cleared, the app goes in as app/im.another.messenger/x86_64/NAME
# (`stable` or `beta`), the commit and the summary are signed with the one
# secret key in KEYRING (an exported keyring file; it is imported into a
# GNUPGHOME of this run's own and that is removed again), and the summary,
# static deltas and appstream are brought up to date, with the branches'
# history pruned to its last three commits. The bundle is exported from that
# commit as before, so one build serves the repository and the release page.
#
# Companion to ../docker/appimage.sh. The Qt client's flatpak/build.sh is
# this file's original.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
project=$(cd "$here/.." && pwd)
cd "$project"

manifest=flatpak/im.another.messenger.yml
app_id=im.another.messenger

usage() {
    echo "usage: flatpak/build.sh [--keep-repo] | --repo DIR --branch NAME --gpg-sign KEYRING" >&2
    exit 2
}
keep_repo=0
repo=flatpak/repo
branch=
keyring=
while [ "$#" -gt 0 ]; do
    case $1 in
        --keep-repo) keep_repo=1 ;;
        --repo) [ "$#" -ge 2 ] || usage; repo=$2; keep_repo=1; shift ;;
        --branch) [ "$#" -ge 2 ] || usage; branch=$2; shift ;;
        --gpg-sign) [ "$#" -ge 2 ] || usage; keyring=$2; shift ;;
        *) usage ;;
    esac
    shift
done

die() { printf 'flatpak/build.sh: %s\n' "$*" >&2; exit 1; }

# A kept repository takes signed commits on a named branch only: an unsigned
# commit there would make every user's update fail its signature check.
if [ "$repo" != flatpak/repo ]; then
    [ -n "$branch" ] && [ -n "$keyring" ] || die "--repo needs --branch and --gpg-sign"
fi
case $branch in
    ''|stable|beta) ;;
    *) die "branch $branch: the repository's branches are stable and beta" ;;
esac
gpg_args=()
if [ -n "$keyring" ]; then
    [ -r "$keyring" ] || die "no keyring at $keyring"
    command -v gpg >/dev/null || die "gpg is not on PATH"
    gnupghome=$(mktemp -d)
    chmod 700 "$gnupghome"
    gpg --homedir "$gnupghome" --batch --quiet --import "$keyring"
    key=$(gpg --homedir "$gnupghome" --list-secret-keys --with-colons | awk -F: '$1 == "fpr" { print $10; exit }')
    [ -n "$key" ] || die "no secret key in $keyring"
    gpg_args=(--gpg-sign="$key" --gpg-homedir="$gnupghome")
    printf '==> signing with %s\n' "$key" >&2
fi

command -v flatpak-builder >/dev/null || die "flatpak-builder is not on PATH"
command -v flatpak >/dev/null || die "flatpak is not on PATH"

version=$(sed -n 's/^ *"version": *"\([0-9][0-9A-Za-z.+-]*\)".*/\1/p' src-tauri/tauri.conf.json | head -1)
[ -n "$version" ] || die "no version in src-tauri/tauri.conf.json"

# The backend sources the manifest reads are written here, from the nested
# libtacky/ (check-pin.sh; ../tools/flatpak-sources.py), and so are the shell's vendored crates and the UI's node_modules tarball:
# flatpak-builder cannot fetch any of them itself. The GNOME sdk, which the
# manifest can only name by branch, is checked before the long build rather
# than after.
./flatpak/check-pin.sh --sync
# And removed again when this script ends, built or not: the set is an input
# of this one build, made from the checkouts as they are now. Left behind, it
# is stale the moment anything under libtacky/ is committed, and a check
# against it (check-pin.sh with no argument, `make check-pins`) then fails on
# every tree that has ever built a Flatpak -- which is what it did until
# 2026-09-27, when the Qt client's ctest case for it was dropped. With no set
# present that check passes, and the next build writes a fresh one anyway.
cleanup() {
    rm -f flatpak/another-im-sources.json flatpak/another-im-cargo-sources.json flatpak/node-modules.tar.gz ui/build-info.json flatpak/im.another.messenger.features.yml
    if [ -n "${gnupghome-}" ]; then
        gpgconf --homedir "$gnupghome" --kill all 2>/dev/null || true
        rm -rf "$gnupghome"
    fi
}
trap cleanup EXIT
# Other cargo features than the manifest's `desktop` (`make bundle-flatpak
# XML_LOG=1` hands TAURI_FEATURES in): a copy of the manifest beside it
# that builds with them, removed with the rest.
features=${TAURI_FEATURES:-desktop}
if [ "$features" != desktop ]; then
    grep -q -- '--features desktop$' "$manifest" || die "no --features desktop in $manifest"
    sed "s/--features desktop\$/--features $features/" "$manifest" > flatpak/im.another.messenger.features.yml
    manifest=flatpak/im.another.messenger.features.yml
    printf '==> cargo features: %s\n' "$features" >&2
fi
./flatpak/check-runtime-pin.sh

# The commit date, matching ../docker/appimage-qt.sh. An explicit value in the
# environment wins, which is what tools/repro-check.sh uses to hold two builds to one
# value.
if [ -z "${SOURCE_DATE_EPOCH-}" ]; then
    SOURCE_DATE_EPOCH=$(git -C "$project" log -1 --format=%ct 2>/dev/null || true)
    [ -n "$SOURCE_DATE_EPOCH" ] || die "no git commit to date the build by; set SOURCE_DATE_EPOCH"
fi
export SOURCE_DATE_EPOCH
printf '==> SOURCE_DATE_EPOCH=%s (%s)\n' \
    "$SOURCE_DATE_EPOCH" "$(date -u -d "@$SOURCE_DATE_EPOCH")" >&2

# What the About page says the build is (ui/vite.config.ts, buildInfo): the
# sandbox copies the tree without .git, so the commit, the nested libtacky's
# version and the date go in as ui/build-info.json, removed again on exit.
# docker/run.sh's values when it started this (git in the container cannot
# always see the git directories), else git here.
commit=${ANOTHER_IM_COMMIT:-$(git -C "$project" describe --long --always --dirty 2>/dev/null || echo unknown)}
tacky=${ANOTHER_IM_TACKY_VERSION:-$("$project/tools/tacky-version.sh" "$project/libtacky")}
built=$(date -u -d "@$SOURCE_DATE_EPOCH" '+%Y-%m-%d %H:%MZ')
printf '{"commit": "%s", "tacky": "%s", "date": "%s"}\n' "$commit" "$tacky" "$built" > ui/build-info.json
printf '==> build info: %s, libtacky %s, %s\n' "$commit" "$tacky" "$built" >&2

if [ "$keep_repo" -eq 0 ]; then
    rm -rf "$repo"
fi

# The repo refuses a write that would leave less than 3 % of the disk free,
# which on a large disk that is merely full of other builds is tens of
# gigabytes held back for an export of a few dozen megabytes (the 0.3.1
# build failed so with 42 GB free). Made here so its threshold can be
# lowered to what the export needs, a fixed 500 MB.
if [ ! -d "$repo/objects" ]; then
    mkdir -p "$repo"
    ostree init --repo="$repo" --mode=archive-z2
fi
ostree config --repo="$repo" set core.min-free-space-percent 0
ostree config --repo="$repo" set core.min-free-space-size 500MB

branch_args=()
[ -z "$branch" ] || branch_args=(--default-branch="$branch")

# No --disable-updates, whatever libtacky's own Makefile does: it stops
# flatpak-builder refreshing an already-mirrored git repo, so a stale mirror
# gets built while the right sources sit unread. --disable-rofiles-fuse: a
# container has no /dev/fuse (docker/flatpak.sh), and the build is a copy
# either way.
flatpak-builder --force-clean --ccache --disable-rofiles-fuse \
    --override-source-date-epoch="$SOURCE_DATE_EPOCH" \
    --repo="$repo" ${branch_args[@]+"${branch_args[@]}"} ${gpg_args[@]+"${gpg_args[@]}"} \
    flatpak/build-dir "$manifest"

# The kept repository's summary (what a client reads first, signed), the
# static deltas an update downloads instead of single objects, and the
# appstream branch software centres list the app from.
if [ -n "$branch" ]; then
    flatpak build-update-repo --generate-static-deltas --prune --prune-depth=3 \
        --title="another.im" --homepage=https://another.im/ \
        ${gpg_args[@]+"${gpg_args[@]}"} "$repo"
    printf '==> %s: app/%s/x86_64/%s = %s\n' "$repo" "$app_id" "$branch" \
        "$(ostree rev-parse --repo="$repo" "app/$app_id/x86_64/$branch")" >&2
fi

# --runtime-repo is what lets `flatpak install` on the bundle go and fetch
# org.gnome.Platform; without it the install fails on a machine that has no
# GNOME runtime.
mkdir -p dist
out=dist/another-im-tauri-$version-x86_64.flatpak
rm -f "$out"
flatpak build-bundle "$repo" "$out" "$app_id" ${branch:+"$branch"} \
    --runtime-repo=https://dl.flathub.org/repo/flathub.flatpakrepo

sha256sum "$out"
ls -l "$out"
