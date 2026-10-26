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
export TAURI_CONFIG='{"build":{"frontendDist":"tests/page"}}'
manifest=$here/src-tauri/Cargo.toml
cargo test --manifest-path "$manifest" --lib --features desktop,fake-tacky --no-run
bin=$(cargo test --manifest-path "$manifest" --lib --features desktop,fake-tacky --no-run --message-format=json 2>/dev/null \
    | sed -n 's/.*"executable":"\([^"]*\)".*/\1/p' | tail -1)
[ -x "$bin" ] || { echo "coverage-shell-all: no test binary" >&2; exit 1; }

# A home of its own.
home=$out/home
rm -rf "$home" && mkdir -p "$home/.config" "$home/.local/share" "$home/.cache" "$home/run"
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
unset WAYLAND_DISPLAY DISPLAY FLATPAK_ID APPIMAGE UNIFIEDPUSH_DISTRIBUTOR ANOTHERIM_DEBUG_LEVEL ANOTHERIM_DEBUG_FILE ANOTHER_IM_PROFILE || true

# The platform's opener (xdg-open) is a stub that notes what it was asked
# to open, in $HOME/opened.txt, where the tests read it back.
mkdir -p "$out/bin"
printf '#!/bin/sh\nprintf "%%s\\n" "$*" >> "$HOME/opened.txt"\n' > "$out/bin/xdg-open"
chmod +x "$out/bin/xdg-open"
export PATH="$out/bin:$PATH"

rm -f "$out"/*.profraw
LLVM_PROFILE_FILE="$out/test-%p.profraw" dbus-run-session -- "$bin" "$@" 2>"$out/stderr.txt" || { tail -50 "$out/stderr.txt" >&2; exit 1; }
tail -3 "$out/stderr.txt" >&2 || true

# The app again, as the UnifiedPush distributor starts it (--unifiedpush,
# and --background with it) under a profile of its own, the debug level from
# the environment, the media library beside the executable: the start that
# shows no window and leaves again when no notice is clicked. libtest takes
# the two flags after `--` as test filters that match nothing.
if [ $# -eq 0 ]; then
    # A fresh home but for the runtime directory, where broadwayd's socket is.
    rm -rf "$home/.config" "$home/.local" "$home/.cache" "$home/opened.txt" && mkdir -p "$home/.config" "$home/.local/share" "$home/.cache"
    start_broadway
    touch "$(dirname "$bin")/libtackymedia_webrtc.so"
    ANOTHER_IM_PROFILE=work ANOTHERIM_DEBUG_LEVEL=verbose LLVM_PROFILE_FILE="$out/push-%p.profraw" \
        dbus-run-session -- "$bin" app_tests::the_app_on_a_real_display -- --unifiedpush --background 2>"$out/stderr-push.txt" \
        || { tail -50 "$out/stderr-push.txt" >&2; rm -f "$(dirname "$bin")/libtackymedia_webrtc.so"; exit 1; }
    rm -f "$(dirname "$bin")/libtackymedia_webrtc.so"
fi
"$profdata" merge -sparse "$out"/*.profraw -o "$out/shell.profdata"
# The fake backend and the glue's test suite are the tests' own, not the
# shell's code.
ignore='/rustc/|/\.cargo/|/rustlib/|/registry/|src/fake_tacky\.rs|src/app_tests\.rs'
"$cov" report --instr-profile="$out/shell.profdata" "$bin" --ignore-filename-regex="$ignore" | tee "$out/report.txt"
"$cov" show --instr-profile="$out/shell.profdata" "$bin" --ignore-filename-regex="$ignore" --show-line-counts-or-regions --format=text > "$out/lines.txt"
