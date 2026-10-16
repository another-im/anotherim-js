#!/bin/sh
# gst-fetch <module> <sha256> [<sha512>]: one GStreamer module's release
# tarball, <module>-$GST_VERSION.tar.xz, unpacked into /tmp/<module>. For
# docker/appimage.Dockerfile, which copies this to /usr/local/bin/gst-fetch.
#
# gstreamer.freedesktop.org answers 503 and closes transfers a megabyte in
# when it is busy (2026-10-15: every fetch of 1.26.11 needed several tries),
# so the download resumes where it stopped (-C -) until the checksum is
# the pinned one, and after three rounds of that the same bytes are taken
# from Fedora's source cache instead, which files its tarballs by sha512
# (the third argument; gst-libav has none there, Fedora leaving that module
# to RPM Fusion). A tarball that never arrives whole fails the layer.
set -eu
cd /tmp
module=$1 sha256=$2 sha512=${3-}
f=$module-$GST_VERSION.tar.xz
whole() { printf '%s  %s\n' "$sha256" "$f" | sha256sum -c - >/dev/null 2>&1; }
case $module in
    gstreamer)        fedora=gstreamer1 ;;
    gst-plugins-bad)  fedora=gstreamer1-plugins-bad-free ;;
    *)                fedora=gstreamer1-${module#gst-} ;;
esac
n=0
until whole; do
    n=$((n + 1))
    if [ "$n" -gt 30 ]; then
        echo "gst-fetch: $f did not arrive whole in $n attempts" >&2
        exit 1
    fi
    if [ -n "$sha512" ] && [ "$n" -gt 3 ]; then
        rm -f "$f"
        curl -fsSL --retry 3 --retry-delay 10 -o "$f" \
            "https://src.fedoraproject.org/repo/pkgs/$fedora/$f/sha512/$sha512/$f" || sleep 10
    else
        curl -fsSL --http1.1 -C - -o "$f" \
            "https://gstreamer.freedesktop.org/src/$module/$f" || sleep 10
    fi
done
rm -rf "/tmp/$module"
mkdir "/tmp/$module"
tar xf "$f" -C "/tmp/$module" --strip-components=1
rm -f "$f"
