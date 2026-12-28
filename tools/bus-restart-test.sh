#!/usr/bin/env bash
# `make test-bus-restart`: the session bus ends under the running app
# (src-tauri/src/app_tests.rs bus_restart, issue #334): dropped by it once,
# then the bus stopped and started again. The real app on the fake backend,
# under GTK's broadway display. The bus is a dbus-daemon the test starts on a
# socket in a temporary directory; the session's own, if there is one, is never named.
# HOME and the XDG directories are a fresh tree under OUT.
#
#   tools/bus-restart-test.sh [OUT]
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
out=${1:-$here/build/bus-restart}
mkdir -p "$out"
out=$(cd "$out" && pwd)
manifest=$here/src-tauri/Cargo.toml
export TAURI_CONFIG="{\"build\":{\"frontendDist\":\"$here/src-tauri/tests/page\"}}"
cargo test --manifest-path "$manifest" --lib --features desktop,fake-tacky --no-run
bin=$(cargo test --manifest-path "$manifest" --lib --features desktop,fake-tacky --no-run --message-format=json 2>/dev/null \
    | sed -n 's/.*"executable":"\([^"]*\)".*/\1/p' | tail -1)
[ -x "$bin" ] || { echo "bus-restart-test: no test binary" >&2; exit 1; }

home=$out/home
rm -rf "$home" && mkdir -p "$home/.config" "$home/.cache" "$home/.local/share" "$home/run"
chmod 700 "$home/run"
export HOME="$home" XDG_CONFIG_HOME="$home/.config" XDG_DATA_HOME="$home/.local/share" XDG_CACHE_HOME="$home/.cache" XDG_RUNTIME_DIR="$home/run"
# Not under OUT: a socket's path may be 107 bytes long at most.
bus=$(mktemp -d)
export ANOTHERIM_TEST_BUS="$bus/bus" DBUS_SESSION_BUS_ADDRESS="unix:path=$bus/bus"

n=40
while [ $n -lt 99 ] && (exec 3<>/dev/tcp/127.0.0.1/$((8080 + n))) 2>/dev/null; do n=$((n + 1)); done
broadwayd ":$n" >/dev/null 2>&1 &
broadway=$!
trap 'kill $broadway 2>/dev/null || true; rm -rf "$bus"' EXIT
i=0
until (exec 3<>/dev/tcp/127.0.0.1/$((8080 + n))) 2>/dev/null; do
    i=$((i + 1)); [ $i -lt 100 ] || { echo "bus-restart-test: broadwayd :$n did not come up" >&2; exit 1; }
    sleep 0.1
done
export BROADWAY_DISPLAY=":$n" GDK_BACKEND=broadway
unset WAYLAND_DISPLAY DISPLAY FLATPAK_ID APPIMAGE APPDIR
timeout 180 "$bin" app_tests::the_app_on_a_real_display 2>"$out/stderr.txt" || { tail -60 "$out/stderr.txt" >&2; exit 1; }
grep -E 'session bus' "$out/stderr.txt"
