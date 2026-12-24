#!/usr/bin/env bash
# The Tauri shell for Windows x64 as an NSIS installer, inside
# docker/windows.Dockerfile (`make windows-setup`, which `make
# docker-windows` and `make bundle-windows` run). It assumes that image's
# MinGW-w64, Rust with the x86_64-pc-windows-gnu std, node, makensis and
# tauri CLI, and a backend root already built: TACKY_ROOT (the Makefile
# passes build/backend/root, or a sibling libtacky's checkout) with embed/,
# dist/libtacky-win.a and dist/libtackymedia_webrtc-win.dll.
#
# Signed when a signing service is configured (docker/windows-sign.sh,
# docs/windows.md), unsigned and announced as such otherwise.
#
# Leaves dist/another-im-tauri-<version>-x86_64-setup.exe (the version is
# tauri.conf.json's) and, through docker/windows-portable.sh, the same files
# as dist/another-im-tauri-<version>-x86_64-portable.zip, the no-install
# build. The installer carries anotherim.exe, the
# WebView2Loader.dll the bundler adds, the MinGW runtime the exe and the
# archive's C++ import (libstdc++-6, libgcc_s_seh-1, libwinpthread-1: the
# image's own, the toolchain the archive was compiled with) and the webrtc
# media backend under the name src-tauri/src/app.rs loads,
# libtackymedia_webrtc.dll. The WebView2 runtime is not bundled: the installer
# fetches Microsoft's bootstrapper when the machine lacks it (tauri's
# default webviewInstallMode).
#
# Why the gnu ABI and a cross build at all: the archive is MinGW, so the exe
# has to be Rust's x86_64-pc-windows-gnu (cargo-xwin's MSVC objects will
# not link against it), and the tauri CLI builds that target and runs
# makensis on a Linux host once told to (the NSIS target below).
set -euo pipefail

app=$(cd "$(dirname "$0")/.." && pwd)
root=${TACKY_ROOT:?the backend root: make windows-setup sets it}
for f in embed/tacky.h dist/libtacky-win.a dist/libtackymedia_webrtc-win.dll; do
    [ -f "$root/$f" ] || {
        echo "tauri-windows.sh: $root has no $f (make libtacky-win webrtc-win, or the sibling's make docker-windows)" >&2
        exit 1
    }
done
export TACKY_ROOT=$root

export TZ=UTC LC_ALL=C.UTF-8
: "${SOURCE_DATE_EPOCH:=$(git -C "$app" log -1 --format=%ct 2>/dev/null || echo 0)}"
export SOURCE_DATE_EPOCH
echo "==> SOURCE_DATE_EPOCH=$SOURCE_DATE_EPOCH"

. "$app/docker/windows-env.sh"

# libtacky-win.a carries tacky-core's Rust std and the shell brings its own;
# two different ones do not link (appimage.sh has the story). Both come from
# the one image when the archive was built here or by the sibling's own
# docker/windows.Dockerfile; compared rather than assumed.
want=$(basename "$(echo "$(rustc --print sysroot)"/lib/rustlib/$triple/lib/libstd-*.rlib)" .rlib)
want=${want#libstd-}
have=$(ar t "$root/dist/libtacky-win.a" 2>/dev/null | sed -n 's/^std-\([0-9a-f]*\)\..*/\1/p' | head -1)
if [ -n "$have" ] && [ "$have" != "$want" ]; then
    echo "tauri-windows.sh: $root/dist/libtacky-win.a was built by another Rust ($have, this image's is $want)." >&2
    echo "    Rebuild it in this image: make libtacky-win (or the sibling's make docker-windows)" >&2
    exit 1
fi

# The UI into ui/dist, tauri.conf.json's frontendDist; `npm ci`, the
# lockfile is the input.
echo "==> the UI"
(cd "$app/ui" && npm ci --no-audit --no-fund && npm run build -- --outDir dist)

# makensis. The tauri CLI runs `makensis` from PATH with NSISDIR removed from
# its environment, and the image's makensis (NSIS_CONFIG_CONST_DATA_PATH=no)
# then looks for its data beside its own directory, where there is none: a
# wrapper first on PATH names the data directory again. NSIS_PATH is where
# the bundler looks for the system plugins when it signs.
nsis=$W/nsis-bin
mkdir -p "$nsis"
printf '#!/bin/sh\nNSISDIR=%s exec /usr/local/bin/makensis "$@"\n' "${NSISDIR:-/usr/local/share/nsis}" > "$nsis/makensis"
chmod +x "$nsis/makensis"
export PATH=$nsis:$PATH NSIS_PATH=${NSISDIR:-/usr/local/share/nsis}

# The bundler's tools cache ($XDG_CACHE_HOME/tauri): the nsis_tauri_utils
# plugin it would download at packaging time, staged by the image at the
# version and hash tauri-bundler checks, so the packaging step is offline.
export XDG_CACHE_HOME=$W/cache
plug=$XDG_CACHE_HOME/tauri/NSIS/Plugins/x86-unicode/additional
mkdir -p "$plug"
cp -f /opt/tauri-nsis/nsis_tauri_utils.dll "$plug/"

# What goes beside anotherim.exe (tauri's resources land in the install
# directory on Windows): the MinGW runtime and the webrtc DLL, renamed to
# what app.rs asks for.
stage=$W/stage
rm -rf "$stage"; mkdir -p "$stage"
for dll in libstdc++-6.dll libgcc_s_seh-1.dll libwinpthread-1.dll; do
    cp -f "$sysroot/bin/$dll" "$stage/"
done
cp -f "$root/dist/libtackymedia_webrtc-win.dll" "$stage/libtackymedia_webrtc.dll"
res=$(cd "$stage" && for f in *.dll; do printf '"%s/%s":"%s",' "$stage" "$f" "$f"; done)
res="{${res%,}}"

# The NSIS target alone, over tauri.conf.json's app/dmg (a JSON merge patch
# replaces the array), and the staged resources.
# The tray (src-tauri/src/tray.rs) turns on tauri's tray-icon feature, and
# tauri-cli on a Linux host then asks pkg-config where the Ayatana
# libappindicator is, whatever the target, and panics when it cannot say
# ("Can't detect any appindicator library"). The answer only feeds the
# Linux bundles' settings and a Windows installer carries no such library,
# so a stub .pc that names a libdir is enough; this image has no package.
mkdir -p "$W/pkgconfig"
cat > "$W/pkgconfig/ayatana-appindicator3-0.1.pc" <<'PC'
libdir=/usr/lib64
Name: ayatana-appindicator3-0.1
Description: stub for tauri-cli's tray probe; nothing links it
Version: 0.5.94
Libs: -L${libdir} -layatana-appindicator3
PC
export TAURI_LINUX_AYATANA_APPINDICATOR=1
export PKG_CONFIG_PATH="$W/pkgconfig${PKG_CONFIG_PATH:+:$PKG_CONFIG_PATH}"

# tauri's own NSIS template (the image's copy, from the bundler crate the
# CLI locks) with the finish page's "Start with Windows" box: the hooks'
# ANOTHERIM_FINISH_PAGE just before the page and ANOTHERIM_FINISH_FUNCTIONS
# after it (src-tauri/windows/hooks.nsh says what they do). The one line
# they go around must be there exactly once, or the template has changed
# under us and the build stops.
template=$W/installer.nsi
n=$(grep -cx '!insertmacro MUI_PAGE_FINISH' /opt/tauri-nsis/installer.nsi || true)
[ "$n" = 1 ] || {
    echo "tauri-windows.sh: tauri-bundler $(cat /opt/tauri-nsis/installer.nsi.version)'s template has $n finish pages, not 1; look at src-tauri/windows/hooks.nsh again" >&2
    exit 1
}
# The uninstaller's box for the messages and keys (ANOTHERIM_UNCONFIRM_SHOW),
# after the line that gives the template's own box its font.
n=$(grep -cxF '  SendMessage $DeleteAppDataCheckbox ${WM_SETFONT} $1 1' /opt/tauri-nsis/installer.nsi || true)
[ "$n" = 1 ] || {
    echo "tauri-windows.sh: tauri-bundler $(cat /opt/tauri-nsis/installer.nsi.version)'s template has $n boxes for the app's data, not 1; look at src-tauri/windows/hooks.nsh again" >&2
    exit 1
}
sed -e 's/^!insertmacro MUI_PAGE_FINISH$/!insertmacro ANOTHERIM_FINISH_PAGE\n!insertmacro MUI_PAGE_FINISH\n!insertmacro ANOTHERIM_FINISH_FUNCTIONS/' \
    -e 's/^  SendMessage \$DeleteAppDataCheckbox \${WM_SETFONT} \$1 1$/&\n  !insertmacro ANOTHERIM_UNCONFIRM_SHOW/' \
    /opt/tauri-nsis/installer.nsi > "$template"

# Signing (windows-9, docker/windows-sign.sh, docs/windows.md): when Azure
# Trusted Signing's or SignPath's variables are set, tauri calls the script
# for every file it signs (the exe, the DLLs beside it, the NSIS plugins,
# the uninstaller, the setup.exe), and the build fails unless the exe and
# the setup.exe come out signed. Otherwise the build is unsigned, and says
# so loudly: Windows' SmartScreen then warns at every download.
sign=$("$app/docker/windows-sign.sh" --provider)
sign_conf=
if [ "$sign" = none ]; then
    echo "==> NOT SIGNED: no signing service is configured (AZURE_TRUSTED_SIGNING_* or SIGNPATH_*, docs/windows.md);" >&2
    echo "    SmartScreen will warn on every download of this build" >&2
else
    echo "==> signing with $sign (docker/windows-sign.sh)"
    export ANOTHERIM_SIGN_CACHE=$W
    sign_conf=',"signCommand":{"cmd":"'"$app/docker/windows-sign.sh"'","args":["%1"]}'
fi

echo "==> the shell and the installer (cargo tauri build --target $triple)"
cd "$app/src-tauri"
# The xmpp: scheme the installer registers (its template's deep links), the
# hooks that add the Default apps entry, the finish page's autostart box
# and clean the autostart up at uninstall (src-tauri/windows/hooks.nsh,
# src-tauri/src/url_scheme.rs), the template above, and the signing.
cargo tauri build --ci --target $triple --features "${TAURI_FEATURES:-desktop}" \
    --config '{"bundle":{"targets":["nsis"],"resources":'"$res"',"windows":{"nsis":{"installerHooks":"'"$app/src-tauri/windows/hooks.nsh"'","template":"'"$template"'"}'"$sign_conf"'}},"plugins":{"deep-link":{"desktop":{"schemes":["xmpp"]}}}}' -- --locked

version=$(node -p "require('$app/src-tauri/tauri.conf.json').version")
built=$(ls "$CARGO_TARGET_DIR/$triple/release/bundle/nsis/"*"_${version}_x64-setup.exe")
out=$app/dist/another-im-tauri-$version-x86_64-setup.exe
mkdir -p "$app/dist"
cp -f "$built" "$out"
echo "==> $out"
ls -l "$out"
sha256sum "$out"
if [ "$sign" != none ]; then
    for f in "$CARGO_TARGET_DIR/$triple/release/anotherim.exe" "$out"; do
        "$app/docker/windows-sign.sh" --signed "$f" || { echo "tauri-windows.sh: $f is not signed although $sign is configured" >&2; exit 1; }
    done
    echo "==> signed ($sign): anotherim.exe and $(basename "$out")"
else
    echo "==> NOT SIGNED: $(basename "$out") and the portable zip's anotherim.exe" >&2
fi

# The portable zip: the files the installer carries, from where the bundler
# left them beside the exe.
"$app/docker/windows-portable.sh" "$CARGO_TARGET_DIR/$triple/release" "$version" \
    "$app/dist/another-im-tauri-$version-x86_64-portable.zip"
