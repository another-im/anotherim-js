#!/usr/bin/env bash
# `make test-bus-restart`: the session bus ends under the running app
# (src-tauri/src/app_tests.rs bus_restart, issue #334): dropped by it once,
# then the bus stopped and started again, then gone for good, with SIGTERM
# and with the display gone as well. The real app on the fake backend,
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

broadway=
trap '[ -z "$broadway" ] || kill $broadway 2>/dev/null || true; rm -rf "$bus"' EXIT
start_broadway() {
    [ -z "$broadway" ] || kill "$broadway" 2>/dev/null || true
    local n=40 i=0
    while [ $n -lt 99 ] && (exec 3<>/dev/tcp/127.0.0.1/$((8080 + n))) 2>/dev/null; do n=$((n + 1)); done
    broadwayd ":$n" >/dev/null 2>&1 &
    broadway=$!
    disown
    until (exec 3<>/dev/tcp/127.0.0.1/$((8080 + n))) 2>/dev/null; do
        i=$((i + 1)); [ $i -lt 100 ] || { echo "bus-restart-test: broadwayd :$n did not come up" >&2; exit 1; }
        sleep 0.1
    done
    export BROADWAY_DISPLAY=":$n"
}
start_broadway
export GDK_BACKEND=broadway
unset WAYLAND_DISPLAY DISPLAY FLATPAK_ID APPIMAGE APPDIR
timeout 180 "$bin" app_tests::the_app_on_a_real_display 2>"$out/stderr.txt" || { tail -60 "$out/stderr.txt" >&2; exit 1; }
grep -E 'session bus|SIGTERM' "$out/stderr.txt"

# The session's end: the bus goes, then the display. The app and WebKit's
# processes are gone soon after, with nothing sent to them.
start_broadway
export ANOTHERIM_TEST_BUS_END="$bus/ready"
"$bin" app_tests::the_app_on_a_real_display >"$out/end.txt" 2>&1 &
app=$!
i=0
until [ -s "$bus/ready" ]; do
    i=$((i + 1)); [ $i -lt 600 ] && kill -0 $app 2>/dev/null || { tail -40 "$out/end.txt" >&2; echo "bus-restart-test: the app did not come up" >&2; exit 1; }
    sleep 0.1
done
kill -9 $broadway && broadway=
pids="$app $(tr '\n' ' ' < "$bus/ready")"
i=0
# A process that ended counts, reaped or not.
while left=$(ps -o pid=,stat=,comm= -p "$(echo $pids | tr ' ' ,)" | awk '$2 !~ /^Z/'); [ -n "$left" ]; do
    i=$((i + 1)); [ $i -lt 50 ] || { echo "bus-restart-test: left behind 5 s after the display: $left" >&2; kill -9 $pids 2>/dev/null || true; exit 1; }
    sleep 0.1
done
echo "bus-restart-test: bus and display gone, the app and its $(($(echo $pids | wc -w) - 1)) WebKit processes ended within $((i * 100 + 100)) ms"
