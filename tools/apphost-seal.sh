#!/usr/bin/env bash
# `make apphost-seal`: the app host's seal on WebKitGTK (src-tauri/src/apphost_tests.rs):
# the real app on the fake backend, under GTK's broadway display and a session
# bus of its own, opens a hostile webxdc app (src-tauri/tests/apphost/) in an
# app window and checks what it reached. HOME and the XDG directories are a
# fresh tree under OUT; nothing of the person's is read or written. The log,
# with what each attempt answered, is OUT/stderr.txt.
#
#   tools/apphost-seal.sh [OUT]     (APPHOST_SEAL_ALL=1: all of app_tests, not the seal alone;
#                                    APPHOST_FEATURES=attached: the build with attached apps;
#                                    APPHOST_REAL=1: the UI's real chrome and a real app, then a
#                                    gateway's web app on https: tools/apphost-web-server.py;
#                                    APPHOST_PAGE=1: the UI on its mock (make build-mock) opening an
#                                    app from its card in a room, APPHOST_PAGE_APP=FILE another app's files)
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
out=${1:-$here/build/apphost-seal}
mkdir -p "$out"
out=$(cd "$out" && pwd)
manifest=$here/src-tauri/Cargo.toml
page=$here/src-tauri/tests/page
# APPHOST_REAL=1: the real chrome, the UI's built apphost.html and its
# scripts, beside the test page's index.html, and a real app (the mock's
# Counter with the UI's webxdc.js, tools/apphost-real-app.mjs).
if [ -n "${APPHOST_REAL-}" ]; then
    (cd "$here/ui" && npx vite build --outDir "$out/ui-dist" --emptyOutDir >/dev/null)
    page=$out/page
    rm -rf "$page" && mkdir -p "$page"
    cp -a "$out/ui-dist/." "$page/"
    cp "$here/src-tauri/tests/page/index.html" "$page/index.html"
    node "$here/tools/apphost-real-app.mjs" "$out/real-app.json"
    export APPHOST_REAL_APP=$out/real-app.json
fi
# APPHOST_PAGE=1: the page in the loop -- the UI on its mock backend
# (`make build-mock`, build/ui-mock) under ui/ beside the test page, its
# real chrome at the root, an app's card pressed Open as a reader would
# (app_tests' apphost_page).
if [ -n "${APPHOST_PAGE-}" ]; then
    [ -f "$here/build/ui-mock/index.html" ] || { echo "apphost-seal: APPHOST_PAGE needs make build-mock" >&2; exit 1; }
    page=$out/page
    rm -rf "$page" && mkdir -p "$page"
    cp -a "$here/build/ui-mock/." "$page/"
    cp -a "$here/build/ui-mock" "$page/ui"
    cp "$here/src-tauri/tests/page/index.html" "$page/index.html"
fi
# APPHOST_SEAL_ALL=1: the test page and its own chrome, which the seal needs,
# with the mock UI under ui/ for page_notices, as coverage-shell-all.sh has it.
# Not with APPHOST_PAGE, which puts the UI's chrome in the test's place.
if [ -n "${APPHOST_SEAL_ALL-}" ]; then
    [ -z "${APPHOST_PAGE-}${APPHOST_REAL-}" ] || { echo "apphost-seal: APPHOST_SEAL_ALL goes with neither APPHOST_PAGE nor APPHOST_REAL: run them apart" >&2; exit 1; }
    [ -f "$here/build/ui-mock/index.html" ] || { echo "apphost-seal: APPHOST_SEAL_ALL needs make build-mock" >&2; exit 1; }
    page=$out/page
    rm -rf "$page" && cp -a "$here/src-tauri/tests/page" "$page"
    cp -a "$here/build/ui-mock" "$page/ui"
fi
export TAURI_CONFIG="{\"build\":{\"frontendDist\":\"$page\"}}"
cargo test --manifest-path "$manifest" --lib --features desktop,fake-tacky${APPHOST_FEATURES:+,$APPHOST_FEATURES} --no-run
bin=$(cargo test --manifest-path "$manifest" --lib --features desktop,fake-tacky${APPHOST_FEATURES:+,$APPHOST_FEATURES} --no-run --message-format=json 2>/dev/null \
    | sed -n 's/.*"executable":"\([^"]*\)".*/\1/p' | tail -1)
[ -x "$bin" ] || { echo "apphost-seal: no test binary" >&2; exit 1; }

home=$out/home
rm -rf "$home" && mkdir -p "$home/.config" "$home/.cache" "$home/.local" "$home/.data-real" "$home/run"
# Reached through a link, as coverage-shell-all.sh has it (app_tests' keys()).
ln -sfn "$home/.data-real" "$home/.local/share"
chmod 700 "$home/run"
export HOME="$home" XDG_CONFIG_HOME="$home/.config" XDG_DATA_HOME="$home/.local/share" XDG_CACHE_HOME="$home/.cache" XDG_RUNTIME_DIR="$home/run"

n=40
while [ $n -lt 99 ] && (exec 3<>/dev/tcp/127.0.0.1/$((8080 + n))) 2>/dev/null; do n=$((n + 1)); done
broadwayd ":$n" >/dev/null 2>&1 &
broadway=$!
trap 'kill $broadway 2>/dev/null || true' EXIT
i=0
until (exec 3<>/dev/tcp/127.0.0.1/$((8080 + n))) 2>/dev/null; do
    i=$((i + 1)); [ $i -lt 100 ] || { echo "apphost-seal: broadwayd :$n did not come up" >&2; exit 1; }
    sleep 0.1
done
export BROADWAY_DISPLAY=":$n" GDK_BACKEND=broadway ANOTHERIM_TEST_STEPS=apphost_seal,quit
[ -z "${APPHOST_REAL-}" ] || export ANOTHERIM_TEST_STEPS=apphost_real,quit
[ -z "${APPHOST_PAGE-}" ] || export ANOTHERIM_TEST_STEPS=apphost_page,quit
# The web app pages (src-tauri/tests/apphost-web) over https on 127.0.0.1,
# under a certificate of this run's own, which only the test build trusts
# (apphost.rs seal_webkit, cfg(test)).
web=
if [ -n "${APPHOST_REAL-}" ]; then
    openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=127.0.0.1 -addext subjectAltName=IP:127.0.0.1 \
        -keyout "$out/web.key" -out "$out/web.pem" 2>/dev/null
    rm -f "$out/web-port.txt"
    python3 "$here/tools/apphost-web-server.py" "$here/src-tauri/tests/apphost-web" "$out/web.pem" "$out/web.key" > "$out/web-port.txt" &
    web=$!
    i=0
    until grep -q '^[0-9][0-9]*$' "$out/web-port.txt" 2>/dev/null; do
        i=$((i + 1)); [ $i -lt 100 ] || { echo "apphost-seal: the https server did not come up" >&2; exit 1; }
        sleep 0.1
    done
    export APPHOST_WEB_PORT=$(head -1 "$out/web-port.txt") APPHOST_TEST_TLS_CERT=$out/web.pem
fi
trap 'kill $broadway ${web:-} 2>/dev/null || true' EXIT
# APPHOST_SEAL_ALL=1: every step of the glue's tests, the seal among them.
[ -z "${APPHOST_SEAL_ALL-}" ] || unset ANOTHERIM_TEST_STEPS
# As coverage-shell-all.sh: the platform's opener a stub noting what it
# was asked to open, $HOME/opened.txt, for the steps that read it back.
mkdir -p "$out/bin"
printf '#!/bin/sh\nprintf "%%s\\n" "$*" >> "$HOME/opened.txt"\n' > "$out/bin/xdg-open"
chmod +x "$out/bin/xdg-open"
export PATH="$out/bin:$PATH" ANOTHERIM_TRACE=1
unset WAYLAND_DISPLAY DISPLAY FLATPAK_ID APPIMAGE UNIFIEDPUSH_DISTRIBUTOR ANOTHERIM_DEBUG_LEVEL ANOTHERIM_DEBUG_FILE ANOTHER_IM_PROFILE || true

if dbus-run-session -- "$bin" app_tests::the_app_on_a_real_display --exact --nocapture 2>"$out/stderr.txt"; then
    grep '^apphost_\(seal\|real\|web\|page\):' "$out/stderr.txt" || true
    echo "apphost-seal: passed (log: $out/stderr.txt)"
else
    tail -60 "$out/stderr.txt" >&2
    echo "apphost-seal: FAILED (log: $out/stderr.txt)" >&2
    exit 1
fi
