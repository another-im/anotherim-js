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
# --repo DIR --gpg-sign KEYRING [--branch NAME]... commit the build into a
# kept repository as well, the one the users' remote is (docs/flatpak.md).
# flatpak-builder still builds into the scratch flatpak/repo (cleared, on
# `master`, unsigned); the app's commit is then copied from there into DIR as
# app/im.another.messenger/x86_64/NAME with `flatpak build-commit-from`,
# signed, dated now, with the version in its subject and body. NAME is
# `beta` or `stable`; without --branch it is the version's: a version with a
# pre-release part (0.9.0-beta6, 1.0.0-rc1) goes to beta, a final one to
# stable *and* beta (a final is the newest beta too, so testers are not left
# on the last rc). A pre-release on stable is refused unless --force-branch.
# Each branch must move forward: the version must be newer than the one its
# head carries (read from the head's metainfo, so commits from before the
# version went into the subject count) and the head must not be dated after
# now, else flatpak would either downgrade users or refuse the update;
# --allow-older overrides both. All of that is checked before the build.
# KEYRING is an exported keyring holding the one secret key; it is imported,
# after the build, into a GNUPGHOME of this run's own that the exit trap
# removes. Then the summary, static deltas and appstream are brought up to
# date, signed, with each branch pruned to its last three commits. The Debug
# extension stays out unless --with-debug. The bundle in dist/ is exported
# from the kept repository (the first branch), carrying --repo-url and the
# public key, so a bundle install updates from the repository.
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
    echo "usage: flatpak/build.sh [--keep-repo]" >&2
    echo "       flatpak/build.sh --repo DIR --gpg-sign KEYRING [--branch stable|beta]... [--repo-url URL]" >&2
    echo "                        [--force-branch] [--allow-older] [--with-debug]" >&2
    exit 2
}
keep_repo=0
kept=
branches=()
keyring=
repo_url=https://flatpak.another.im/
force_branch=0
allow_older=0
with_debug=0
while [ "$#" -gt 0 ]; do
    case $1 in
        --keep-repo) keep_repo=1 ;;
        --repo) [ "$#" -ge 2 ] || usage; kept=$2; shift ;;
        --branch) [ "$#" -ge 2 ] || usage; branches+=("$2"); shift ;;
        --gpg-sign) [ "$#" -ge 2 ] || usage; keyring=$2; shift ;;
        --repo-url) [ "$#" -ge 2 ] || usage; repo_url=$2; shift ;;
        --force-branch) force_branch=1 ;;
        --allow-older) allow_older=1 ;;
        --with-debug) with_debug=1 ;;
        *) usage ;;
    esac
    shift
done

die() { printf 'flatpak/build.sh: %s\n' "$*" >&2; exit 1; }

command -v flatpak-builder >/dev/null || die "flatpak-builder is not on PATH"
command -v flatpak >/dev/null || die "flatpak is not on PATH"

version=$(sed -n 's/^ *"version": *"\([0-9][0-9A-Za-z.+-]*\)".*/\1/p' src-tauri/tauri.conf.json | head -1)
[ -n "$version" ] || die "no version in src-tauri/tauri.conf.json"

# vercmp A B: prints -1, 0 or 1. 1.2.3 < 1.2.4-beta1 < 1.2.4-rc1 < 1.2.4; the
# metainfo's 0.9.0~beta6 is read as 0.9.0-beta6.
vercmp() {
    python3 - "$1" "$2" <<'EOF'
import re, sys
def key(v):
    v = v.replace('~', '-')
    main, _, pre = v.partition('-')
    nums = [int(x) for x in re.findall(r'\d+', main)]
    if not pre:
        return (nums, 1, [])
    return (nums, 0, [(0, int(t)) if t.isdigit() else (1, t) for t in re.findall(r'\d+|[A-Za-z]+', pre)])
a, b = key(sys.argv[1]), key(sys.argv[2])
print((a > b) - (a < b))
EOF
}

# The kept repository: signed commits on named branches only (an unsigned
# commit there would fail every user's update), each branch moving forward.
if [ -n "$kept" ]; then
    [ -n "$keyring" ] || die "--repo needs --gpg-sign"
    [ -r "$keyring" ] || die "no keyring at $keyring"
    command -v gpg >/dev/null || die "gpg is not on PATH"
    case $version in
        *-*) prerelease=1 ;;
        *) prerelease=0 ;;
    esac
    if [ "${#branches[@]}" -eq 0 ]; then
        if [ "$prerelease" -eq 1 ]; then branches=(beta); else branches=(stable beta); fi
    fi
    for b in "${branches[@]}"; do
        case $b in
            stable|beta) ;;
            *) die "branch $b: the repository's branches are stable and beta" ;;
        esac
        if [ "$b" = stable ] && [ "$prerelease" -eq 1 ] && [ "$force_branch" -eq 0 ]; then
            die "$version is a pre-release: it goes to beta, not stable (--force-branch to insist)"
        fi
    done
    now=$(date +%s)
    for b in "${branches[@]}"; do
        ref=app/$app_id/x86_64/$b
        [ -d "$kept/objects" ] && head=$(ostree rev-parse --repo="$kept" "$ref" 2>/dev/null) || head=
        [ -n "$head" ] || { printf '==> %s: new branch\n' "$b" >&2; continue; }
        # The version: the subject's (`im.another.messenger <version>`), else,
        # for a commit made before the subject said it, the metainfo's newest
        # release.
        show=$(ostree show --repo="$kept" "$head")
        have=$(printf '%s\n' "$show" | awk -v p="    $app_id " 'index($0, p) == 1 { print substr($0, length(p) + 1); exit }')
        [ -n "$have" ] || have=$(ostree cat --repo="$kept" "$head" /files/share/metainfo/$app_id.metainfo.xml 2>/dev/null |
            sed -n 's/.*<release [^>]*version="\([^"]*\)".*/\1/p' | head -1)
        have_ts=$(date -d "$(printf '%s\n' "$show" | sed -n 's/^Date: *//p' | head -1)" +%s)
        printf '==> %s: head %.12s, version %s, dated %s\n' "$b" "$head" "${have:-unknown}" \
            "$(date -u -d "@$have_ts" '+%Y-%m-%d %H:%MZ')" >&2
        if [ "$allow_older" -eq 0 ]; then
            [ -n "$have" ] || die "$b: the head's version cannot be read (--allow-older to publish anyway)"
            [ "$(vercmp "$version" "$have")" = 1 ] ||
                die "$b already has $have: $version is not newer (--allow-older to publish anyway)"
            [ "$have_ts" -le "$now" ] ||
                die "$b's head is dated after now: an update to it would be refused (--allow-older to publish anyway)"
        fi
    done
    printf '==> %s goes to %s\n' "$version" "${branches[*]}" >&2
fi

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
# The manifest builds the backend itself: the same protocols as the Makefile's lanes.
protocols=$(sed -n 's/^BACKEND_PROTOCOLS ?= *//p' Makefile)
grep -q -- "^ *$protocols\$" flatpak/im.another.messenger.yml || die "the manifest does not build the backend with the Makefile's BACKEND_PROTOCOLS: $protocols"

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

repo=flatpak/repo
if [ "$keep_repo" -eq 0 ] || [ -n "$kept" ]; then
    rm -rf "$repo"
fi

# The repo refuses a write that would leave less than 3 % of the disk free,
# which on a large disk that is merely full of other builds is tens of
# gigabytes held back for an export of a few dozen megabytes (the 0.3.1
# build failed so with 42 GB free). Made here so its threshold can be
# lowered to what the export needs, a fixed 500 MB.
for r in "$repo" ${kept:+"$kept"}; do
    if [ ! -d "$r/objects" ]; then
        mkdir -p "$r"
        ostree init --repo="$r" --mode=archive-z2
    fi
    ostree config --repo="$r" set core.min-free-space-percent 0
    ostree config --repo="$r" set core.min-free-space-size 500MB
done

# No --disable-updates, whatever libtacky's own Makefile does: it stops
# flatpak-builder refreshing an already-mirrored git repo, so a stale mirror
# gets built while the right sources sit unread. --disable-rofiles-fuse: a
# container has no /dev/fuse (docker/flatpak.sh), and the build is a copy
# either way.
flatpak-builder --force-clean --ccache --disable-rofiles-fuse \
    --override-source-date-epoch="$SOURCE_DATE_EPOCH" \
    --repo="$repo" \
    flatpak/build-dir "$manifest"

# --runtime-repo is what lets `flatpak install` on the bundle go and fetch
# org.gnome.Platform; without it the install fails on a machine that has no
# GNOME runtime.
mkdir -p dist
out=dist/another-im-tauri-$version-x86_64.flatpak
rm -f "$out"

if [ -z "$kept" ]; then
    flatpak build-bundle "$repo" "$out" "$app_id" \
        --runtime-repo=https://dl.flathub.org/repo/flathub.flatpakrepo
else
    # The key, only now and only into this run's GNUPGHOME (the trap above
    # removes it).
    gnupghome=$(mktemp -d)
    chmod 700 "$gnupghome"
    gpg --homedir "$gnupghome" --batch --quiet --import "$keyring"
    key=$(gpg --homedir "$gnupghome" --list-secret-keys --with-colons | awk -F: '$1 == "fpr" { print $10; exit }')
    [ -n "$key" ] || die "no secret key in $keyring"
    gpg --homedir "$gnupghome" --export "$key" > "$gnupghome/public.gpg"
    sign=(--gpg-sign="$key" --gpg-homedir="$gnupghome")
    printf '==> signing with %s\n' "$key" >&2

    subject="$app_id $version"
    body="version: $version
build: $commit, libtacky $tacky, $built"
    refs=("app/$app_id/x86_64")
    [ "$with_debug" -eq 0 ] || refs+=("runtime/$app_id.Debug/x86_64")
    for b in "${branches[@]}"; do
        for r in "${refs[@]}"; do
            flatpak build-commit-from --src-repo="$repo" --src-ref="$r/master" \
                --subject="$subject" --body="$body" --timestamp=NOW --no-update-summary \
                "${sign[@]}" "$kept" "$r/$b"
        done
    done

    # The Debug extension is published only when asked for; when it is not,
    # an earlier one on these branches goes (the prune below drops its objects).
    if [ "$with_debug" -eq 0 ]; then
        for b in "${branches[@]}"; do
            ostree refs --repo="$kept" --delete "runtime/$app_id.Debug/x86_64/$b" 2>/dev/null || true
        done
    fi

    # The summary (what a client reads first, signed), the static deltas an
    # update downloads instead of single objects, and the appstream branch
    # software centres list the app from. --prune-depth=2: the head and two
    # parents, three commits a branch.
    flatpak build-update-repo --generate-static-deltas --prune --prune-depth=2 \
        --title="another.im" --homepage=https://another.im/ \
        "${sign[@]}" "$kept"
    for b in "${branches[@]}"; do
        printf '==> %s: app/%s/x86_64/%s = %s (%s)\n' "$kept" "$app_id" "$b" \
            "$(ostree rev-parse --repo="$kept" "app/$app_id/x86_64/$b")" "$version" >&2
    done

    # The release page's bundle, from the first branch of the kept repository:
    # installed, it adds the remote and updates from it like any repository
    # install.
    flatpak build-bundle "$kept" "$out" "$app_id" "${branches[0]}" \
        --runtime-repo=https://dl.flathub.org/repo/flathub.flatpakrepo \
        --repo-url="$repo_url" --gpg-keys="$gnupghome/public.gpg"
fi

sha256sum "$out"
ls -l "$out"
