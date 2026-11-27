#!/bin/sh
# What a first visit to the browser client downloads, as the web image serves
# it: dist/web under docker/web-image.nginx.conf in the image's nginx, each
# file the main window and the backend worker fetch before the sign-in or
# the chat list asked for with the encodings a browser offers, and the bytes
# that came over the wire. The performance pass of 2026-11-02.
#
#     tools/perf/web-transfer.sh [dist/web]     (podman or docker, curl)
#
# NGINX_IMAGE= another nginx (the Dockerfile's pin by default, a local
# 1.28-alpine where that is not pulled). Nothing is asserted.
set -eu
web=$(cd "${1:-dist/web}" && pwd)
here=$(cd "$(dirname "$0")/../.." && pwd)
engine=$(command -v podman || command -v docker)
image=${NGINX_IMAGE:-$(sed -n 's/^FROM //p' "$here/docker/web-image.Dockerfile" | head -1)}
"$engine" image exists "$image" 2>/dev/null || image=docker.io/library/nginx:1.28-alpine
name=perf-web-$$
port=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
"$engine" run -d --rm --name "$name" -p "127.0.0.1:$port:8080" \
    -v "$here/docker/web-image.nginx.conf:/etc/nginx/nginx.conf:ro" \
    -v "$here/docker/web-image.headers.conf:/etc/nginx/web-headers.conf:ro" \
    -v "$web:/usr/share/nginx/web:ro" "$image" >/dev/null
trap '"$engine" rm -f "$name" >/dev/null 2>&1' EXIT
for _ in $(seq 50); do curl -fs "http://127.0.0.1:$port/healthz" >/dev/null && break; sleep 0.1; done
# The page, what it names, the entry's static and preloaded imports and boot's
# (the main window's start-up set), the classic scripts, the worker's files.
entry=$(sed -n 's/.*type="module"[^>]*src="\.\/\(assets\/[^"]*\)".*/\1/p' "$web/index.html")
set -- index.html $entry $(sed -n 's/.*href="\.\/\(assets\/[^"]*\.css\)".*/\1/p' "$web/index.html") \
    boot-probe.js boot-guard.js manifest.webmanifest sw.js
boot=$(cd "$web" && ls assets/boot-*.js)
seen=" $* "
queue="$boot"
while [ -n "$queue" ]; do
    queue=${queue# }
    f=${queue%% *}; queue=${queue#"$f"}
    [ -n "$f" ] || continue
    case "$seen" in *" $f "*) continue ;; esac
    seen="$seen$f "; set -- "$@" "$f"
    for d in $(grep -o 'from"\./[^"]*\.js"\|import"\./[^"]*\.js"' "$web/$f" | sed 's/.*"\.\/\(.*\)"/assets\/\1/' | sort -u); do
        queue="$queue $d"
    done
done
set -- "$@" tacky/tacky-worker.js tacky/store.js tacky/frames.js tacky/tacky.mjs tacky/tacky.wasm tacky/tacky.data
total=0; ui=0
printf '%10s %10s %-8s %s\n' bytes wire encoding file
for f in "$@"; do
    raw=$(stat -c %s "$web/$f")
    out=$(curl -s -o /dev/null -H 'Accept-Encoding: gzip, deflate, br, zstd' \
        -w '%{size_download} %header{content-encoding} %header{content-type}' "http://127.0.0.1:$port/$f")
    wire=${out%% *}; rest=${out#* }; enc=${rest%% *}
    printf '%10s %10s %-8s %s\n' "$raw" "$wire" "${enc:--}" "$f"
    total=$((total + wire))
    case "$f" in tacky/*) ;; *) ui=$((ui + wire)) ;; esac
done
echo "over the wire: $total bytes ($((total / 1024)) KiB), the page's $ui ($((ui / 1024)) KiB), the worker's $((total - ui)) ($(((total - ui) / 1024)) KiB)"
