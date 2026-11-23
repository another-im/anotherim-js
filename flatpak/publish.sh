#!/usr/bin/env bash
# Upload our Flatpak repository to the host that serves it (`make
# flatpak-publish`; docs/flatpak.md):
#
#   flatpak/publish.sh REPO DEST [URL]       e.g. DEST=flatpak-host:/srv/flatpak
#
# Two passes, so a client pulling while this runs never reads a summary that
# names objects not uploaded yet: first everything but the summary and the
# refs (new objects, deltas, the users' files), then the whole repository
# with them, deleting what the prune dropped only after that. Then the served
# copy is checked over URL: its config and a summary signature must be there.
set -euo pipefail

[ "$#" -ge 2 ] || { echo "usage: flatpak/publish.sh REPO DEST [URL]" >&2; exit 2; }
repo=${1%/} dest=${2%/} url=${3:-https://flatpak.another.im/}
case $url in */) ;; *) url=$url/ ;; esac
die() { printf 'flatpak/publish.sh: %s\n' "$*" >&2; exit 1; }
[ -f "$repo/summary" ] && [ -f "$repo/summary.sig" ] || die "$repo has no signed summary (make flatpak-repo first)"
[ -f "$repo/another-im.flatpakrepo" ] || die "$repo has no another-im.flatpakrepo (make flatpak-repo-files first)"

# Local working state of the repository, never served.
excl=(--exclude=/tmp/ --exclude=/.lock --exclude=/state/)
rsync -rlt --chmod=D755,F644 "${excl[@]}" \
    --exclude=/summary --exclude=/summary.sig --exclude=/summary.idx --exclude=/summary.idx.sig \
    --exclude=/summaries/ --exclude=/refs/ \
    "$repo/" "$dest/"
rsync -rlt --chmod=D755,F644 "${excl[@]}" --delete-after "$repo/" "$dest/"
printf '==> uploaded %s to %s\n' "$repo" "$dest" >&2

ok=1
for f in config summary.sig another-im.flatpakrepo; do
    if code=$(curl -sS -o /dev/null -w '%{http_code}' -m 20 "$url$f" 2>&1) && [ "$code" = 200 ]; then
        printf '==> %s%s: 200\n' "$url" "$f" >&2
    else
        printf '==> %s%s: %s\n' "$url" "$f" "$code" >&2
        ok=0
    fi
done
[ "$ok" -eq 1 ] || die "uploaded, but $url does not serve the repository yet (docs/flatpak.md, \"The host\")"
