#!/usr/bin/env bash
# Every raster icon of the app, from the "Another.im Icons" design
# (tools/icons/design/, the user's, 2026-09-30): another-im.svg is the app
# icon (a round top-lit slate with the silver glyph, one file for light and
# dark), another-im-logo.svg the mark alone, the tray-white one the white
# glyph. Run by hand in an image with the tauri CLI and commit the output:
#
#   docker/run.sh tools/icons.sh
#
# Rasterised by `cargo tauri icon` (resvg inside; no librsvg or ImageMagick
# needed), each layout being an SVG of its own:
#
#   src-tauri/icons/          the desktop set (the AppImage's, the Flatpak's,
#                             the .ico and .icns of the Windows and macOS
#                             bundles) from another-im.svg
#   ui/public/favicon.ico     from another-im.svg
#   ui/public/icons/          icon.svg (another-im.svg as is) and its 192/512
#                             PNGs; maskable-*.png from icons/maskable.svg (the
#                             slate full bleed, the glyph in the safe circle);
#                             badge-96.png from the white glyph (Android draws
#                             a notification badge from its alpha alone)
#   src-tauri/icons/tray-template.png  the macOS menu bar's template image
#                             (drawn from its alpha alone, in the bar's own
#                             colour) from another-im-symbolic.svg; the tray
#                             elsewhere is the app icon (src/tray.rs)
#   ui/src/views/anotherim-logo.svg   the in-app logo, another-im-logo.svg
#   gen/android/.../res/      the launcher: an adaptive icon whose foreground
#                             (and monochrome) layer is icons/android-foreground.svg
#                             and whose background is the slate gradient
#                             (drawable/ic_launcher_background.xml, written
#                             below), and the legacy ic_launcher.png and
#                             ic_launcher_round.png, the round icon itself;
#                             and drawable/ic_stat_notify.xml, the status
#                             bar's notification icon (drawn from its alpha,
#                             24 dp), a vector of the symbolic glyph written
#                             by icons/stat-icon.py
set -euo pipefail

here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
root=$(dirname "$here")
design=$here/icons/design
pub=$root/ui/public
res=$root/src-tauri/gen/android/app/src/main/res
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# render <svg> <size> <destination>: one square PNG.
render() {
    rm -rf "$tmp/r"
    cargo tauri icon "$1" -o "$tmp/r" -p "$2" >/dev/null
    cp "$tmp/r/${2}x${2}.png" "$3"
}

# The desktop set, under the names tauri.conf.json, docker/appimage.sh and
# the Flatpak manifest read.
cargo tauri icon "$design/another-im.svg" -o "$tmp/desktop" >/dev/null
for f in 32x32.png 128x128.png 128x128@2x.png icon.png icon.ico icon.icns; do
    cp "$tmp/desktop/$f" "$root/src-tauri/icons/$f"
done
render "$design/another-im.svg" 256 "$root/src-tauri/icons/256x256.png"
render "$design/another-im-symbolic.svg" 64 "$root/src-tauri/icons/tray-template.png"

# The web app.
cp "$tmp/desktop/icon.ico" "$pub/favicon.ico"
cp "$design/another-im.svg" "$pub/icons/icon.svg"
render "$design/another-im.svg" 192 "$pub/icons/icon-192.png"
render "$design/another-im.svg" 512 "$pub/icons/icon-512.png"
render "$here/icons/maskable.svg" 192 "$pub/icons/maskable-192.png"
render "$here/icons/maskable.svg" 512 "$pub/icons/maskable-512.png"
render "$design/another-im-tray-white.svg" 96 "$pub/icons/badge-96.png"
cp "$design/another-im-logo.svg" "$root/ui/src/views/anotherim-logo.svg"

# Android: 108 dp foregrounds and 48 dp legacy bitmaps per density.
for d in mdpi:1 hdpi:1.5 xhdpi:2 xxhdpi:3 xxxhdpi:4; do
    name=${d%%:*}; scale=${d##*:}
    dir=$res/mipmap-$name
    mkdir -p "$dir"
    fg=$(awk "BEGIN { printf \"%d\", 108 * $scale + 0.5 }")
    sz=$(awk "BEGIN { printf \"%d\", 48 * $scale + 0.5 }")
    render "$here/icons/android-foreground.svg" "$fg" "$dir/ic_launcher_foreground.png"
    render "$design/another-im.svg" "$sz" "$dir/ic_launcher.png"
    cp "$dir/ic_launcher.png" "$dir/ic_launcher_round.png"
done

mkdir -p "$res/mipmap-anydpi-v26" "$res/drawable" "$res/values"
cat > "$res/mipmap-anydpi-v26/ic_launcher.xml" <<XML
<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
  <background android:drawable="@drawable/ic_launcher_background"/>
  <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
  <monochrome android:drawable="@mipmap/ic_launcher_foreground"/>
</adaptive-icon>
XML
# The slate of another-im.svg, top-lit: its two stops, top to bottom.
cat > "$res/drawable/ic_launcher_background.xml" <<XML
<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">
  <gradient android:type="linear" android:angle="270"
      android:startColor="#5d6b73" android:endColor="#2c353b"/>
</shape>
XML
cat > "$res/values/ic_launcher_background.xml" <<XML
<?xml version="1.0" encoding="utf-8"?>
<resources>
  <color name="ic_launcher_background">#2c353b</color>
</resources>
XML
python3 "$here/icons/stat-icon.py" "$design/another-im-symbolic.svg" "$res/drawable/ic_stat_notify.xml"
echo "icons written"
