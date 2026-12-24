#!/usr/bin/env bash
# The uninstaller's "Delete messages and keys too" (src-tauri/windows/hooks.nsh),
# under wine, inside docker/windows.Dockerfile. docker/smoke-windows.sh runs it
# after `make windows-setup`; by hand:
#
#   docker/run.sh windows docker/test-windows-uninstall.sh [<rendered nsis/x64 folder>]
#
# NSIS's installers are 32-bit programs and that image's wine (EPEL 9's) runs
# 64-bit ones alone: there the script is compiled, and the rest is said to be
# skipped. With UNINSTALL_TEST_DIR=<folder> what was built is left there, and
# `docker/test-windows-uninstall.sh --run <folder>` runs it wherever xvfb-run
# and a wine with 32-bit programs are (Debian's wine32 and wine64, say).
#
# The installer's own script, as the tauri CLI rendered it, is compiled with
# the hooks around a stand-in anotherim.exe that writes down how it was
# called, and each way an uninstaller runs is run: by the person, with the
# box as it comes and ticked; by an update (/UPDATE; in place, as a newer
# setup.exe runs it), silent and passive. A small program presses the
# buttons. Whether the real exe deletes the right things is
# src-tauri/src/uninstall.rs's own test.
set -euo pipefail

app=$(cd "$(dirname "$0")/.." && pwd)
fails=0
ok() { echo "ok   $*"; }
bad() { echo "FAIL $*"; fails=$((fails + 1)); }
mingw=x86_64-w64-mingw32
P=$(mktemp -d)
trap 'WINEPREFIX=$P/prefix wineserver -k 2>/dev/null || true; rm -rf "$P"' EXIT
if [ "${1:-}" = --run ]; then
    T=$(cd "$2" && pwd)
else
T=${UNINSTALL_TEST_DIR:-$P/built}
mkdir -p "$T"
nsi=${1:-$app/build/windows/target/x86_64-pc-windows-gnu/release/nsis/x64}
[ -f "$nsi/installer.nsi" ] || { echo "test-windows-uninstall.sh: no $nsi/installer.nsi (make windows-setup)" >&2; exit 1; }

# The stand-in: its arguments onto a line of C:\calls.txt; exits 1 while C:\fail is there.
cat > "$T/app.c" <<'C'
#include <stdio.h>
#include <windows.h>
int main(int argc, char **argv) {
    FILE *f = fopen("C:\\calls.txt", "a");
    for (int i = 1; i < argc; i++) fprintf(f, "%s%s", i > 1 ? " " : "", argv[i]);
    fputs("\n", f);
    fclose(f);
    return GetFileAttributesA("C:\\fail") != INVALID_FILE_ATTRIBUTES;
}
C
# Presses the uninstaller through: says the box's state on stdout, ticks it with
# `tick` (seen or not: a box nobody sees must count for nothing), then Uninstall and Close.
cat > "$T/press.c" <<'C'
#include <stdio.h>
#include <string.h>
#include <windows.h>
static HWND box;
static BOOL CALLBACK child(HWND w, LPARAM l) {
    char c[64];
    GetClassNameA(w, c, sizeof c);
    LONG s = GetWindowLongA(w, GWL_STYLE);
    if (!lstrcmpiA(c, "Button") && (s & BS_TYPEMASK) == BS_AUTOCHECKBOX) box = w;
    return TRUE;
}
static HWND win;
static BOOL CALLBACK top(HWND w, LPARAM l) {
    char c[64], t[200];
    GetClassNameA(w, c, sizeof c);
    GetWindowTextA(w, t, sizeof t);
    if (IsWindowVisible(w) && !lstrcmpA(c, "#32770") && strstr(t, "Uninstall")) win = w;
    return TRUE;
}
static HWND find(void) { win = 0; EnumWindows(top, 0); return win; }
int main(int argc, char **argv) {
    int tick = argc > 1 && !strcmp(argv[1], "tick");
    for (int i = 0; i < 300 && !find(); i++) Sleep(100);
    if (!win) { puts("no window"); return 1; }
    Sleep(500);
    EnumChildWindows(win, child, 0);
    if (!box) puts("no box");
    else {
        WCHAR t[200]; char u[800];
        SendMessageW(box, WM_GETTEXT, 200, (LPARAM)t);
        WideCharToMultiByte(CP_UTF8, 0, t, -1, u, sizeof u, 0, 0);
        printf("%s %s %s\n", IsWindowVisible(box) ? "seen" : "hidden", SendMessageA(box, BM_GETCHECK, 0, 0) ? "ticked" : "unticked", u);
        if (tick) SendMessageA(box, BM_SETCHECK, BST_CHECKED, 0);
    }
    fflush(stdout);
    /* Uninstall, then Close once it is done. */
    for (int i = 0; i < 300 && find(); i++) {
        HWND b = GetDlgItem(win, 1);
        if (b && IsWindowEnabled(b)) PostMessageA(win, WM_COMMAND, 1, (LPARAM)b);
        Sleep(300);
    }
    return find() != 0;
}
C
$mingw-gcc -O1 -o "$T/anotherim.exe" "$T/app.c"
$mingw-gcc -O1 -o "$T/press.exe" "$T/press.c" -luser32

# The rendered script around the stand-in: this tree's hooks, no WebView2 to fetch, and the
# box's hook where docker/tauri-windows.sh puts it (a render from before it has none).
grep -q 'ANOTHERIM_UNCONFIRM_SHOW' "$nsi/installer.nsi" && box= || box='s/^  SendMessage \$DeleteAppDataCheckbox \${WM_SETFONT} \$1 1$/&\n  !insertmacro ANOTHERIM_UNCONFIRM_SHOW/'
rm -rf "$T/nsi"; mkdir "$T/nsi"
cp "$nsi"/*.nsh "$nsi/license_file" "$T/nsi/"
plug=$(dirname "$(find /opt/tauri-nsis -name nsis_tauri_utils.dll | head -1)")
sed -e "$box" \
    -e "s|^!include \".*/hooks.nsh\"|!include \"$app/src-tauri/windows/hooks.nsh\"|" \
    -e "s|^!define LICENSE .*|!define LICENSE \"$T/nsi/license_file\"|" \
    -e "s|^!define MAINBINARYSRCPATH .*|!define MAINBINARYSRCPATH \"$T/anotherim.exe\"|" \
    -e "s|^!define ADDITIONALPLUGINSPATH .*|!define ADDITIONALPLUGINSPATH \"$plug\"|" \
    -e 's|^!define INSTALLWEBVIEW2MODE .*|!define INSTALLWEBVIEW2MODE "skip"|' \
    -e "s|^!define OUTFILE .*|!define OUTFILE \"$T/setup.exe\"|" \
    -e 's|lzma|zlib|; s|SetCompressor /SOLID|SetCompressor|' \
    -e "s|\"/src/.*/English.nsh\"|\"$T/nsi/English.nsh\"|" \
    -e '/^    File \/a "\/oname=/d' \
    "$nsi/installer.nsi" > "$T/nsi/installer.nsi"
(cd "$T/nsi" && makensis -V2 installer.nsi) || { bad "the installer's script compiles with the hooks"; exit 1; }
ok "the installer's script compiles with the hooks"
fi

export WINEPREFIX=$P/prefix WINEARCH=win64 WINEDEBUG=${WINEDEBUG:--all} WINEDLLOVERRIDES="mscoree,mshtml="
timeout 300 xvfb-run -a sh -c 'wineboot -u >/dev/null 2>&1; wineserver -w'
C=$WINEPREFIX/drive_c
if [ ! -e "$C/windows/syswow64/kernel32.dll" ]; then
    echo "SKIPPED the uninstaller's runs: this wine runs no 32-bit program"
    exit 0
fi
user=$(ls -d "$C"/users/*/AppData | grep -v /Public/ | head -1)
inst="$user/Local/another.im"
winst=$(xvfb-run -a wine winepath -w "$inst" 2>/dev/null | tr -d '\r')
DATA=(Roaming/im.another.messenger Local/im.another.messenger Roaming/libtacky/another-im-js Local/libtacky/another-im-js)

# way WHAT WANT-CALLS WANT-BOX -- PRESS|- ARGS...: one install, one uninstall.
way() {
    local what=$1 calls=$2 want=$3 press=$5 got box='' d
    shift 5
    rm -rf "$C/calls.txt" "$inst"
    for d in "${DATA[@]}"; do mkdir -p "$user/$d"; echo x > "$user/$d/f"; done
    timeout 120 xvfb-run -a sh -c "wine '$T/setup.exe' /S >/dev/null 2>&1; wineserver -w"
    [ -f "$inst/uninstall.exe" ] || { bad "$what: not installed"; return; }
    if [ "$press" = - ]; then
        timeout 120 xvfb-run -a sh -c 'cd "$1"; shift; wine uninstall.exe "$@" >/dev/null 2>&1; wineserver -w' _ "$inst" "$@"
    else
        box=$(timeout 180 xvfb-run -a sh -c 'cd "$1"; p=$2; press=$3; shift 3; wine uninstall.exe "$@" >/dev/null 2>&1 & wine "$p" "$press" 2>/dev/null; wineserver -w' _ "$inst" "$T/press.exe" "$press" "$@" | tr -d '\r')
    fi
    got=$(cat "$C/calls.txt" 2>/dev/null | tr -d '\r' || true)
    [ "$got" = "$calls" ] && ok "$what: called '$got'" || bad "$what: called '$got', not '$calls'"
    [[ "$box" == $want ]] && ok "$what: the box '$box'" || bad "$what: the box '$box', not '$want'"
    [ ! -f "$inst/anotherim.exe" ] && ok "$what: the app is gone" || bad "$what: the app is still there"
    for d in "${DATA[@]}"; do [ -f "$user/$d/f" ] || lost+=" $d"; done
}
stays() { [ -z "$lost" ] && ok "$1: every data folder is there" || bad "$1: gone:$lost"; lost=; }
lost=

way "by hand, as it comes" "" "seen unticked Delete messages and keys too" -- leave; stays "by hand, as it comes"
way "by hand, ticked" "--uninstall-data" "seen unticked *" -- tick; lost=
touch "$C/fail"
way "by hand, ticked, not all could go" "--uninstall-data" "seen unticked *" -- tick; stays "by hand, ticked, not all could go"
rm -f "$C/fail"
way "an update (/UPDATE), the box forced" "" "hidden unticked *" -- tick /UPDATE; stays "an update (/UPDATE)"
way "in place, by a newer setup.exe, the box forced" "" "hidden unticked *" -- tick "_?=$winst"; stays "in place"
way "silent" "" "" -- - /S; stays "silent"
way "passive" "" "" -- - /P; stays "passive"

[ "$fails" = 0 ] || { echo "test-windows-uninstall.sh: $fails failed" >&2; exit 1; }
