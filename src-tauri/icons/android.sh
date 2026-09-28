#!/bin/sh
# The Android launcher icon set, from the logo glyph.
#
#   src-tauri/icons/android.sh          # writes gen/android/app/src/main/res/mipmap-*
#
# A Material adaptive icon (the user, 2026-09-28: "the icon should be native
# android material variation of our logo"): the glyph of
# ui/src/views/anotherim-logo.svg as the foreground layer, centred in the
# 108 dp canvas at 50 dp wide so it stays inside the 66 dp safe zone whatever
# mask the launcher cuts (circle, squircle, rounded square), over a flat
# background in the logo's own dark (#222222, the ground of the web icon
# https://web.another.im/images/another-im-192.png); the same glyph as the
# monochrome layer for themed icons. The legacy ic_launcher.png /
# ic_launcher_round.png (48 dp, pre-API-26 launchers; the apk's minimum is
# 30, so they only stand in where something asks for a bitmap) are the
# glyph on a rounded square and on a disc of that dark.
#
# Needs rsvg-convert (librsvg) and magick (ImageMagick 7). The output is
# committed; the apk build does not run this (in-image-tauri-android.sh once
# regenerated the set from icons/icon.png with `tauri icon`, which scaled the
# whole rounded-square desktop icon into the foreground layer).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
svg=$here/../../ui/src/views/anotherim-logo.svg
res=$here/../gen/android/app/src/main/res
bg='#222222'
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

rsvg-convert -w 2048 "$svg" -o "$tmp/glyph.png"
magick "$tmp/glyph.png" -trim +repage "$tmp/glyph.png"

px() { awk "BEGIN { printf \"%d\", $1 * $2 + 0.5 }"; }

for d in mdpi:1 hdpi:1.5 xhdpi:2 xxhdpi:3 xxxhdpi:4; do
    name=${d%%:*}; scale=${d##*:}
    dir=$res/mipmap-$name
    mkdir -p "$dir"
    # The adaptive foreground: 108 dp, the glyph 50 dp wide, centred.
    fg=$(px 108 "$scale"); gw=$(px 50 "$scale")
    magick -size "${fg}x${fg}" xc:none \
        \( "$tmp/glyph.png" -resize "${gw}x" \) -gravity center -composite \
        "$dir/ic_launcher_foreground.png"
    # The legacy bitmaps: 48 dp.
    sz=$(px 48 "$scale"); lw=$(px 30 "$scale"); r=$(px 10 "$scale"); last=$((sz - 1))
    magick -size "${sz}x${sz}" xc:none -fill "$bg" \
        -draw "roundrectangle 0,0 $last,$last $r,$r" \
        \( "$tmp/glyph.png" -resize "${lw}x" \) -gravity center -composite \
        "$dir/ic_launcher.png"
    magick -size "${sz}x${sz}" xc:none -fill "$bg" \
        -draw "circle $((sz / 2)),$((sz / 2)) $((sz / 2)),0" \
        \( "$tmp/glyph.png" -resize "$(px 27 "$scale")x" \) -gravity center -composite \
        "$dir/ic_launcher_round.png"
done

mkdir -p "$res/mipmap-anydpi-v26" "$res/values"
cat > "$res/mipmap-anydpi-v26/ic_launcher.xml" <<XML
<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
  <background android:drawable="@color/ic_launcher_background"/>
  <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
  <monochrome android:drawable="@mipmap/ic_launcher_foreground"/>
</adaptive-icon>
XML
cat > "$res/values/ic_launcher_background.xml" <<XML
<?xml version="1.0" encoding="utf-8"?>
<resources>
  <color name="ic_launcher_background">$bg</color>
</resources>
XML
echo "launcher icons written under $res"
