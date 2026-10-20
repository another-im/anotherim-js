#!/usr/bin/env bash
# The portable Windows build: the same files the NSIS installer carries,
# zipped, nothing installed -- unpack anywhere and start anotherim.exe.
# docker/tauri-windows.sh runs it after the installer (so `make
# bundle-windows` leaves both), from the cargo target directory the bundler
# filled: anotherim.exe, the WebView2Loader.dll the bundler adds, and the
# resources it staged beside the exe (the MinGW runtime and
# libtackymedia_webrtc.dll). The WebView2 runtime is not in the zip either:
# Windows 10 and 11 ship it; a machine without it gets the installer.
#
# The app's data still lives where the installed app keeps it (the user's
# profile), not beside the exe: this is a no-install build, not a
# take-your-data-along one.
#
#   docker/windows-portable.sh <release dir> <version> <out zip>
#
# Deterministic: file order fixed, every entry's time SOURCE_DATE_EPOCH (the
# commit's, as the installer's), so the same files give the same zip.
set -euo pipefail
rel=${1:?the cargo release dir}; version=${2:?the version}; out=${3:?the zip to write}
: "${SOURCE_DATE_EPOCH:=0}"
files="anotherim.exe WebView2Loader.dll libstdc++-6.dll libgcc_s_seh-1.dll libwinpthread-1.dll libtackymedia_webrtc.dll"
for f in $files; do
    [ -f "$rel/$f" ] || { echo "windows-portable.sh: $rel has no $f" >&2; exit 1; }
done
mkdir -p "$(dirname "$out")"
REL=$rel VERSION=$version OUT=$out FILES=$files python3 - <<'PY'
import os, time, zipfile
rel, version, out = os.environ["REL"], os.environ["VERSION"], os.environ["OUT"]
stamp = time.gmtime(max(int(os.environ.get("SOURCE_DATE_EPOCH", "0")), 315532800))[:6]  # zip time starts at 1980
top = f"another.im-{version}/"
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for name in os.environ["FILES"].split():
        info = zipfile.ZipInfo(top + name, date_time=stamp)
        info.compress_type = zipfile.ZIP_DEFLATED
        info.external_attr = (0o755 if name.endswith(".exe") else 0o644) << 16
        with open(os.path.join(rel, name), "rb") as f:
            z.writestr(info, f.read())
PY
echo "==> $out"
ls -l "$out"
sha256sum "$out"
