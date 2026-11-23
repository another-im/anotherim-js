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

# Local working state of the repository, never served (and, excluded, never
# deleted there either).
excl=(--exclude=/tmp/ --exclude=/.lock --exclude=/state/)
# Deletions stay inside what this repository is: below the top level only
# under its own directories, and at the top level none at all, so whatever
# else the host keeps in DEST (certbot's .well-known/) survives.
scope=()
for d in objects deltas delta-indexes refs summaries extensions appstream; do
    scope+=(--filter="risk /$d/")
done
scope+=(--filter='protect /*')
rsync -rlt --chmod=D755,F644 "${excl[@]}" \
    --exclude=/summary --exclude=/summary.sig --exclude=/summary.idx --exclude=/summary.idx.sig \
    --exclude=/summaries/ --exclude=/refs/ \
    "$repo/" "$dest/"
# --delay-updates: the summary, its index and the refs land together at the
# end of the pass, not one by one while a client reads them.
rsync -rlt --chmod=D755,F644 "${excl[@]}" "${scope[@]}" --delay-updates --delete-after "$repo/" "$dest/"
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
# What is served is what was uploaded: the summary index, the first file a
# client reads, matches the local one byte for byte.
if [ "$ok" -eq 1 ]; then
    local_sum=$(sha256sum < "$repo/summary.idx" | cut -d' ' -f1)
    served_sum=$(curl -sS -m 20 "${url}summary.idx" | sha256sum | cut -d' ' -f1)
    if [ "$local_sum" = "$served_sum" ]; then
        printf '==> %ssummary.idx matches (%.12s)\n' "$url" "$local_sum" >&2
    else
        printf '==> %ssummary.idx is %.12s, the local one %.12s (a cache in front?)\n' "$url" "$served_sum" "$local_sum" >&2
        ok=0
    fi
fi
[ "$ok" -eq 1 ] || die "uploaded, but $url does not serve this repository yet (docs/flatpak.md, \"The host\")"
