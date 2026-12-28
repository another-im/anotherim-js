#!/usr/bin/env bash
# `make coverage-shell-all`: the shell's library tests, all of src-tauri/src
# with the desktop feature, against the fake backend (feature fake-tacky,
# src/fake_tacky.rs) and instrumented, then llvm-cov's line report.
#
# The Tauri glue's tests (src/app_tests.rs) run the real app -- WebKitGTK,
# GTK, the session bus -- so they get a display and a bus of their own:
# GTK's broadway backend (a display server with no screen, as the WebKit
# smoke uses) and dbus-run-session. HOME and the XDG directories are a
# fresh tree under the report's directory, so nothing of the person's is
# read or written.
#
#   tools/coverage-shell-all.sh OUT LLVM_PROFDATA LLVM_COV [test filter...]
set -eu
out=$1 profdata=$2 cov=$3
shift 3
here=$(cd "$(dirname "$0")/.." && pwd)
mkdir -p "$out"
out=$(cd "$out" && pwd)
target=$here/build/coverage-target

# Only this crate instrumented: cargo hands workspace members alone to the
# workspace wrapper, so the dependencies build as they always do; and not
# its build script, which would leave its profiles wherever it runs.
wrapper=$out/rustc-wrapper.sh
cat > "$wrapper" <<'WRAP'
#!/bin/sh
case " $* " in
    *" build_script_build "*) exec "$@" ;;
    *) exec "$@" -C instrument-coverage ;;
esac
WRAP
chmod +x "$wrapper"

export CARGO_TARGET_DIR="$target" RUSTC_WORKSPACE_WRAPPER="$wrapper"
# The test page, and beside it under ui/ the UI built on its mock backend
# (`make build-mock`, build/ui-mock) when there is one: app_tests'
# page_notices runs the page's notices on it (interop#88 bug 2).
page=$out/page
rm -rf "$page" && mkdir -p "$page"
cp -a "$here/src-tauri/tests/page/." "$page/"
[ ! -f "$here/build/ui-mock/index.html" ] || cp -a "$here/build/ui-mock" "$page/ui"
export TAURI_CONFIG="{\"build\":{\"frontendDist\":\"$page\"}}"
manifest=$here/src-tauri/Cargo.toml
cargo test --manifest-path "$manifest" --lib --features desktop,fake-tacky --no-run
bin=$(cargo test --manifest-path "$manifest" --lib --features desktop,fake-tacky --no-run --message-format=json 2>/dev/null \
    | sed -n 's/.*"executable":"\([^"]*\)".*/\1/p' | tail -1)
[ -x "$bin" ] || { echo "coverage-shell-all: no test binary" >&2; exit 1; }

# A home of its own.
home=$out/home
# $XDG_DATA_HOME is reached through a link, as a home may have it: the
# store's key names hash the directory resolved, 0.7.5-rc1's hashed it as
# spelled, and app_tests' keys() wants the two apart.
data_home() {
    mkdir -p "$home/.local" "$home/.data-real"
    ln -sfn "$home/.data-real" "$home/.local/share"
}
rm -rf "$home" && mkdir -p "$home/.config" "$home/.cache" "$home/run"
data_home
chmod 700 "$home/run"
export HOME="$home" XDG_CONFIG_HOME="$home/.config" XDG_DATA_HOME="$home/.local/share" XDG_CACHE_HOME="$home/.cache" XDG_RUNTIME_DIR="$home/run"

# A display for each run of the app: the first broadway display whose port
# is free (a run's app may leave its broadwayd unusable behind it).
broadway=
start_broadway() {
    [ -z "$broadway" ] || kill "$broadway" 2>/dev/null || true
    local n=40 i=0
    while [ $n -lt 99 ] && (exec 3<>/dev/tcp/127.0.0.1/$((8080 + n))) 2>/dev/null; do n=$((n + 1)); done
    broadwayd ":$n" >/dev/null 2>&1 &
    broadway=$!
    disown
    until (exec 3<>/dev/tcp/127.0.0.1/$((8080 + n))) 2>/dev/null; do
        i=$((i + 1)); [ $i -lt 100 ] || { echo "coverage-shell-all: broadwayd :$n did not come up" >&2; exit 1; }
        sleep 0.1
    done
    export BROADWAY_DISPLAY=":$n"
}
trap '[ -z "$broadway" ] || kill $broadway 2>/dev/null || true' EXIT
start_broadway
export GDK_BACKEND=broadway ANOTHERIM_TRACE=1
unset WAYLAND_DISPLAY DISPLAY FLATPAK_ID APPIMAGE APPDIR UNIFIEDPUSH_DISTRIBUTOR ANOTHERIM_DEBUG_LEVEL ANOTHERIM_DEBUG_FILE ANOTHER_IM_PROFILE || true

# The platform's opener (xdg-open) is a stub that notes what it was asked
# to open, in $HOME/opened.txt, where the tests read it back.
mkdir -p "$out/bin"
printf '#!/bin/sh\nprintf "%%s\\n" "$*" >> "$HOME/opened.txt"\n' > "$out/bin/xdg-open"
chmod +x "$out/bin/xdg-open"
export PATH="$out/bin:$PATH"

rm -f "$out"/*.profraw
LLVM_PROFILE_FILE="$out/test-%p.profraw" dbus-run-session -- "$bin" "$@" 2>"$out/stderr.txt" || { tail -50 "$out/stderr.txt" >&2; exit 1; }
tail -3 "$out/stderr.txt" >&2 || true

# Three more starts of the app, each a process with a home and a display of
# its own (libtest takes the flags after `--` as test filters that match
# nothing, while the app reads them off its command line):
#
# - as the UnifiedPush distributor starts it (--unifiedpush, and
#   --background with it), for an xmpp: link, under a profile, with a debug
#   level and a configuration directory on the command line and a debug file
#   in the environment, in the Flatpak (FLATPAK_ID) with a distributor named
#   ($UNIFIEDPUSH_DISTRIBUTOR) and a downloads folder of the user's, the
#   media library beside the executable: no window, no WebKit, no backend
#   for the push's notice, then all made by a click on it (linux-3);
# - for a push alone (--unifiedpush): its notice up, the app stays; the
#   notice dismissed, it leaves by itself;
# - with the session (--background alone) as an AppImage, $XDG_CONFIG_HOME
#   empty: the window shown with no tray, and closed with none.
fresh_home() {
    rm -rf "$home/.config" "$home/.local" "$home/.data-real" "$home/.cache" "$home/opened.txt" "$home/Dl" "$home/.flatpak-info"
    mkdir -p "$home/.config" "$home/.cache"
    data_home
    start_broadway
}
app_run() {
    local name=$1
    shift
    LLVM_PROFILE_FILE="$out/$name-%p.profraw" dbus-run-session -- "$bin" app_tests::the_app_on_a_real_display -- "$@" 2>"$out/stderr-$name.txt" \
        || { tail -50 "$out/stderr-$name.txt" >&2; exit 1; }
}
if [ $# -eq 0 ]; then
    fresh_home
    mkdir -p "$home/Dl"
    printf 'XDG_DOWNLOAD_DIR="$HOME/Dl"\n' > "$home/.config/user-dirs.dirs"
    lib=$(dirname "$bin")/libtackymedia_webrtc.so
    touch "$lib"
    ANOTHER_IM_PROFILE=work ANOTHERIM_DEBUG_LEVEL=verbose ANOTHERIM_DEBUG_FILE="$home/debug.log" \
        FLATPAK_ID=im.another.messenger UNIFIEDPUSH_DISTRIBUTOR=fake \
        app_run push --unifiedpush --background --debug-level info --config-dir "$home/by-hand" xmpp:carol@example.org \
        || { rm -f "$lib"; exit 1; }
    rm -f "$lib"
    fresh_home
    app_run push-leave --unifiedpush
    fresh_home
    XDG_CONFIG_HOME= APPIMAGE="$home/another.im.AppImage" APPDIR=$(dirname "$bin") app_run background --background
fi

# The app's own binary, for `run` itself and main.rs: a profile name that
# cannot be one is refused before anything opens (exit 2); and a second
# launch hands its command line to the instance already running and leaves,
# after moving the old app ID's directories (id_migrate.rs).
if [ $# -eq 0 ]; then
    cargo build --manifest-path "$manifest" --bin anotherim --features desktop,fake-tacky
    app=$target/debug/anotherim
    fresh_home
    set +e
    LLVM_PROFILE_FILE="$out/bin-%p.profraw" "$app" --profile ../up 2>"$out/stderr-bin.txt"
    code=$?
    set -e
    [ $code -eq 2 ] || { echo "coverage-shell-all: a bad profile exited $code, not 2" >&2; exit 1; }
    cat > "$out/second-launch.sh" <<'TWO'
#!/usr/bin/env bash
set -eu
app=$1 out=$2
# An app killed takes its broadwayd with it, or leaves it unusable: the next launch gets a display of its own.
shown=
trap '[ -z "$shown" ] || kill $shown 2>/dev/null || true' EXIT
fresh_display() {
    [ -z "$shown" ] || kill "$shown" 2>/dev/null || true
    local n=60 i=0
    while [ $n -lt 99 ] && (exec 3<>/dev/tcp/127.0.0.1/$((8080 + n))) 2>/dev/null; do n=$((n + 1)); done
    broadwayd ":$n" >/dev/null 2>&1 &
    shown=$!
    until (exec 3<>/dev/tcp/127.0.0.1/$((8080 + n))) 2>/dev/null; do
        i=$((i + 1)); [ $i -lt 100 ] || { echo "broadwayd :$n did not come up" >&2; exit 1; }
        sleep 0.1
    done
    export BROADWAY_DISPLAY=":$n"
}
# Autostart set off, so the first instance writes no entry of its own by
# default (background.rs at_start) where the old ID's is to be moved.
mkdir -p "$HOME/.config/im.another.messenger"
printf '{"autostart":false}' > "$HOME/.config/im.another.messenger/background.json"
LLVM_PROFILE_FILE="$out/bin-first-%p.profraw" "$app" --transient 1 2>>"$out/stderr-bin.txt" &
first=$!
for _ in $(seq 100); do
    dbus-send --session --print-reply --dest=org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus.NameHasOwner \
        string:im.another.messenger.SingleInstance 2>/dev/null | grep -q 'boolean true' && break
    sleep 0.1
done
# The old ID's autostart entry for the second launch to move; it starts a
# program that is there, or the first instance, whose start may not be over
# yet, points it at itself (background.rs at_start). And, as the
# Flatpak, the old sandbox's: a file it moves, and one whose new place
# cannot be made (the data directory a file).
mkdir -p "$HOME/.config/autostart"
printf '[Desktop Entry]\nIcon=im.another.desktop\nExec=/bin/true\n' > "$HOME/.config/autostart/im.another.desktop.desktop"
old=$HOME/.var/app/im.another.desktop
mkdir -p "$old/config" "$old/data"
echo kept > "$old/config/notes-im.another.desktop.txt"
echo lost > "$old/data/stuck"
touch "$HOME/not-a-dir"
LLVM_PROFILE_FILE="$out/bin-%p.profraw" XDG_DATA_HOME="$HOME/not-a-dir" timeout 30 "$app" xmpp:dave@example.org 2>>"$out/stderr-bin.txt"
code=$?
[ $code -eq 0 ] || exit $code
# With the desktop's startup token: handed over by the app itself, the
# token added to the arguments (activation.rs forward_second_launch).
LLVM_PROFILE_FILE="$out/bin-%p.profraw" XDG_ACTIVATION_TOKEN=dock-token timeout 30 "$app" xmpp:erin@example.org 2>>"$out/stderr-bin.txt"
code=$?
[ $code -eq 0 ] || exit $code
LLVM_PROFILE_FILE="$out/bin-%p.profraw" FLATPAK_ID=im.another.messenger XDG_DATA_HOME="$HOME/not-a-dir" timeout 30 "$app" 2>>"$out/stderr-bin.txt"
code=$?
kill -9 $first 2>/dev/null || true
rm -f "$out"/bin-first-*.profraw
[ $code -eq 0 ] || exit $code
# A profile launched twice: handed to the first on the session bus, and
# with no bus refused by the store's lock; once the first is killed, free.
fresh_display
LLVM_PROFILE_FILE="$out/bin-first-%p.profraw" "$app" --profile twin 2>>"$out/stderr-bin.txt" &
first=$!
for _ in $(seq 100); do
    dbus-send --session --print-reply --dest=org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus.ListNames 2>/dev/null \
        | grep -q 'im.another.messenger.store-.*SingleInstance' && ls "$HOME"/.config/im.another.messenger/store-*.lock >/dev/null 2>&1 && break
    sleep 0.1
done
LLVM_PROFILE_FILE="$out/bin-%p.profraw" timeout 30 "$app" --profile twin 2>>"$out/stderr-bin.txt" || { echo "the profile's second launch was not handed over: $?" >&2; exit 1; }
code=0
LLVM_PROFILE_FILE="$out/bin-%p.profraw" DBUS_SESSION_BUS_ADDRESS=unix:path=/nonexistent timeout 60 "$app" --profile twin 2>"$out/stderr-twin.txt" || code=$?
grep -q 'already running on this store' "$out/stderr-twin.txt" && [ $code -eq 1 ] || { echo "a second backend on a store in use: $code" >&2; cat "$out/stderr-twin.txt" >&2; exit 1; }
kill -0 $first || { echo "the first of the profile left" >&2; exit 1; }
kill -9 $first
wait $first 2>/dev/null || true
fresh_display
LLVM_PROFILE_FILE="$out/bin-first-%p.profraw" DBUS_SESSION_BUS_ADDRESS=unix:path=/nonexistent timeout 12 "$app" --profile twin 2>"$out/stderr-twin.txt" || code=$?
grep -q 'already running' "$out/stderr-twin.txt" && { echo "locked out after a crash" >&2; exit 1; }
rm -f "$out"/bin-first-*.profraw
code=0
exit $code
TWO
    chmod +x "$out/second-launch.sh"
    dbus-run-session -- "$out/second-launch.sh" "$app" "$out" || { echo "coverage-shell-all: the second launch did not hand over" >&2; tail -20 "$out/stderr-bin.txt" >&2; exit 1; }
    grep -q '^Icon=im.another.messenger$' "$home/.config/autostart/im.another.messenger.desktop" 2>/dev/null \
        && grep -q '^Exec=/bin/true$' "$home/.config/autostart/im.another.messenger.desktop" \
        || { echo "coverage-shell-all: the old ID's autostart entry was not moved" >&2; exit 1; }
    [ "$(cat "$home/.config/notes-im.another.messenger.txt" 2>/dev/null)" = kept ] \
        || { echo "coverage-shell-all: the old sandbox's file was not moved" >&2; exit 1; }
    grep -q 'could not move' "$out/stderr-bin.txt" || { echo "coverage-shell-all: a failed move was not said" >&2; exit 1; }
    objects="-object $app"
fi

"$profdata" merge -sparse "$out"/*.profraw -o "$out/shell.profdata"
# The fake backend and the glue's test suite are the tests' own, not the
# shell's code.
ignore='/rustc/|/\.cargo/|/rustlib/|/registry/|src/fake_tacky\.rs|src/app_tests\.rs'
"$cov" report --instr-profile="$out/shell.profdata" "$bin" ${objects-} --ignore-filename-regex="$ignore" | tee "$out/report.txt"
"$cov" export --instr-profile="$out/shell.profdata" "$bin" ${objects-} --ignore-filename-regex="$ignore" --format=lcov > "$out/lcov.info"
# llvm-cov's Lines above count a line once per function on it (a closure's
# line again, every copy of a generic function's); each source line once:
awk '/^DA:/ { split(substr($0, 4), a, ","); n++; if (a[2] == 0) z++ }
     END { printf "Source lines: %d, missed %d, %.2f%% covered (each line once; llvm-cov'"'"'s Lines count it per function)\n", n, z, 100 * (n - z) / n }' "$out/lcov.info" | tee -a "$out/report.txt"
