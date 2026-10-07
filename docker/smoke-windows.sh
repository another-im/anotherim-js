#!/usr/bin/env bash
# A smoke run of the Windows build under wine, headless, inside
# docker/windows.Dockerfile (`make windows-smoke`; `make docker-windows`
# runs it after the build). Three checks:
#
#   1. the installer: dist/another-im-tauri-<version>-x86_64-setup.exe
#      unpacked with 7-Zip (which reads NSIS), and the files
#      tauri-windows.sh puts in are there;
#   2. the backend: src-tauri/tests/embed.rs cross-built for
#      x86_64-pc-windows-gnu against TACKY_ROOT's libtacky-win.a and run
#      under wine beside the installer's DLLs -- a real Tcl interpreter
#      booted out of the Windows archive, answering requests;
#   3. the app: the unpacked anotherim.exe started on an Xvfb display,
#      passing when it is still running after SMOKE_SECONDS (default 15)
#      and has not panicked.
#
# What 3 cannot show is the window's content: there is no WebView2 under
# wine, so the webview never comes up, and tauri runs the app's setup --
# where the backend starts -- only after its windows exist; the exe gets as
# far as its window and waits there. 2 is what covers the backend. The
# installer itself is not run: its WebView2 check would fetch Microsoft's
# bootstrapper.
#
# Rust's std calls ProcessPrng from bcryptprimitives.dll, which wine 8
# lacks; when the prefix has none, a stub (ProcessPrng over advapi32's
# RtlGenRandom, built here with MinGW) goes beside the exes for this run
# only, never into the installer.
set -euo pipefail

app=$(cd "$(dirname "$0")/.." && pwd)
root=${TACKY_ROOT:?the backend root: make windows-smoke sets it}
export TACKY_ROOT=$root
. "$app/docker/windows-env.sh"
version=$(node -p "require('$app/src-tauri/tauri.conf.json').version")
setup=$app/dist/another-im-tauri-$version-x86_64-setup.exe
[ -f "$setup" ] || { echo "smoke-windows.sh: no $setup (make windows-setup)" >&2; exit 1; }
secs=${SMOKE_SECONDS:-15}

S=$W/smoke
rm -rf "$S"; mkdir -p "$S/app" "$S/embed"

echo "==> 1. the contents of $(basename "$setup")"
7z l "$setup" | tee "$S/contents.txt"
7z x -y -o"$S/app" "$setup" >/dev/null
for f in anotherim.exe WebView2Loader.dll libstdc++-6.dll libgcc_s_seh-1.dll \
         libwinpthread-1.dll libtackymedia_webrtc.dll; do
    [ -f "$S/app/$f" ] || { echo "smoke-windows.sh: the installer has no $f" >&2; exit 1; }
done
echo "==> the installer carries anotherim.exe, WebView2Loader.dll, the MinGW runtime and libtackymedia_webrtc.dll"

echo "==> the embed test, cross-built"
(cd "$app/src-tauri" && cargo test --locked --target $triple --test embed --no-run)
embed=$(ls -t "$CARGO_TARGET_DIR/$triple/debug/deps/"embed-*.exe | head -1)
cp -f "$embed" "$S/embed/embed.exe"
cp -f "$S/app/"*.dll "$S/embed/"

# One prefix, initialised and flushed (wineserver -w) before anything runs:
# without the wait the registry lacks the RpcSs service, OLE cannot start,
# and tao's RegisterDragDrop assertion panics the exe.
# mscoree and mshtml off: wine would otherwise offer to install Mono and
# Gecko in a dialog nobody answers.
export WINEPREFIX=$S/prefix WINEARCH=win64 WINEDEBUG=${WINEDEBUG:--all}
overrides="mscoree,mshtml="
export WINEDLLOVERRIDES=$overrides
timeout 300 xvfb-run -a sh -c 'wineboot -u >/dev/null 2>&1; wineserver -w'
if [ ! -e "$WINEPREFIX/drive_c/windows/system32/bcryptprimitives.dll" ]; then
    echo "==> $(wine --version 2>/dev/null) has no bcryptprimitives.dll: a ProcessPrng stub beside the exes"
    cat > "$S/bcryptprimitives.c" <<'EOF'
#include <windows.h>
/* advapi32's SystemFunction036, documented as RtlGenRandom. */
BOOLEAN WINAPI SystemFunction036(PVOID buffer, ULONG length);
__declspec(dllexport) BOOL WINAPI ProcessPrng(PBYTE data, SIZE_T len)
{
    while (len > 0) {
        ULONG n = len > 0x10000000 ? 0x10000000 : (ULONG)len;
        if (!SystemFunction036(data, n)) return FALSE;
        data += n; len -= n;
    }
    return TRUE;
}
EOF
    $mingw-gcc -O2 -shared -o "$S/bcryptprimitives.dll" "$S/bcryptprimitives.c" -ladvapi32
    cp "$S/bcryptprimitives.dll" "$S/app/"
    cp "$S/bcryptprimitives.dll" "$S/embed/"
    overrides="$overrides;bcryptprimitives=n"
fi
export WINEDLLOVERRIDES=$overrides

echo "==> 2. the backend: the embed test under wine"
(cd "$S/embed" && timeout 300 xvfb-run -a wine embed.exe --test-threads=1) 2>&1 | tee "$S/embed.log"
grep -q '^test result: ok\.' "$S/embed.log" || {
    echo "==> smoke: FAIL -- the embed test did not pass under wine ($S/embed.log)" >&2; exit 1; }

echo "==> 3. anotherim.exe under wine for ${secs}s (Xvfb)"
set +e
(cd "$S/app" && xvfb-run -a -s '-screen 0 1280x800x24' sh -c "timeout $secs wine anotherim.exe; echo \"exit \$?\"") \
    > "$S/run.log" 2>&1
set -e
cat "$S/run.log"
if grep -q '^exit 124$' "$S/run.log" && ! grep -q 'panicked' "$S/run.log"; then
    echo "==> smoke: PASS -- the installer's files, the backend's embed test, and anotherim.exe still running after ${secs}s"
else
    echo "==> smoke: FAIL -- anotherim.exe exited or panicked within ${secs}s (log above, $S/run.log)" >&2
    exit 1
fi
