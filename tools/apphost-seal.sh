#!/usr/bin/env bash
# `make apphost-seal`: the app host's seal on WebKitGTK (src-tauri/src/apphost_tests.rs):
# the real app on the fake backend, under GTK's broadway display and a session
# bus of its own, opens a hostile webxdc app (src-tauri/tests/apphost/) in an
# app window and checks what it reached. HOME and the XDG directories are a
# fresh tree under OUT; nothing of the person's is read or written. The log,
# with what each attempt answered, is OUT/stderr.txt.
#
#   tools/apphost-seal.sh [OUT]
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
out=${1:-$here/build/apphost-seal}
mkdir -p "$out"
out=$(cd "$out" && pwd)
manifest=$here/src-tauri/Cargo.toml
export TAURI_CONFIG="{\"build\":{\"frontendDist\":\"$here/src-tauri/tests/page\"}}"
cargo test --manifest-path "$manifest" --lib --features desktop,fake-tacky --no-run
bin=$(cargo test --manifest-path "$manifest" --lib --features desktop,fake-tacky --no-run --message-format=json 2>/dev/null \
    | sed -n 's/.*"executable":"\([^"]*\)".*/\1/p' | tail -1)
[ -x "$bin" ] || { echo "apphost-seal: no test binary" >&2; exit 1; }

home=$out/home
rm -rf "$home" && mkdir -p "$home/.config" "$home/.cache" "$home/.local/share" "$home/run"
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
unset WAYLAND_DISPLAY DISPLAY FLATPAK_ID APPIMAGE UNIFIEDPUSH_DISTRIBUTOR ANOTHERIM_DEBUG_LEVEL ANOTHERIM_DEBUG_FILE ANOTHER_IM_PROFILE || true

if dbus-run-session -- "$bin" app_tests::the_app_on_a_real_display --exact --nocapture 2>"$out/stderr.txt"; then
    grep '^apphost_seal:' "$out/stderr.txt" || true
    echo "apphost-seal: passed (log: $out/stderr.txt)"
else
    tail -60 "$out/stderr.txt" >&2
    echo "apphost-seal: FAILED (log: $out/stderr.txt)" >&2
    exit 1
fi
