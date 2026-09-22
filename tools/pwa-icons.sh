#!/usr/bin/env bash
# The web app's icons, rasterised from another-im-qt's SVGs so the installed
# PWA and the desktop app wear the same figure. Run by hand and commit the
# output (ui/public/icons/), as another-im-qt/icons/generate.sh does.
#
# Needs rsvg-convert (librsvg) and magick (ImageMagick 7).
set -euo pipefail

here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
root=$(dirname "$here")
qt=${QT_ROOT:-$root/../another-im-qt}/icons
out=$root/ui/public/icons
mkdir -p "$out"

for size in 192 512; do
    rsvg-convert -w $size -h $size "$qt/another_qt.svg" -o "$out/icon-$size.png"
done

# Maskable: the platform crops to its own shape, so the figure sits inside
# the 80% safe circle (the SVG pads it there itself) on a full-bleed
# background of the icon's own green.
for size in 192 512; do
    inner=$((size * 96 / 100))
    rsvg-convert -w $inner -h $inner "$qt/another_qt-foreground.svg" -o "$out/.fg.png"
    magick -size ${size}x${size} gradient:'#66bb6a-#2e7d32' "$out/.fg.png" -gravity center -composite \
        "$out/maskable-$size.png"
done

# A notification badge is drawn from its alpha alone (Android's status bar):
# the figure in white on transparency.
rsvg-convert -w 96 -h 96 "$qt/another_qt-foreground.svg" -o "$out/.fg.png"
magick "$out/.fg.png" -fill white -colorize 100 "$out/badge-96.png"
rm -f "$out/.fg.png"

cp "$qt/another_qt.svg" "$out/icon.svg"
echo "icons written to $out"
