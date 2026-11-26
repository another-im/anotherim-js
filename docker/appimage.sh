#!/usr/bin/env bash
# The Tauri shell's AppImage, inside docker/appimage.Dockerfile (`make
# appimage`, which `make bundle-appimage` runs there; that image, Rocky
# Linux 9, is what gives the bundle its glibc 2.34 floor) or inside
# docker/web.Dockerfile (the same `make appimage` by hand, a Debian-built
# bundle to compare against). It assumes the image's webkit2gtk-4.1, node,
# tauri CLI and pinned AppImage tools, and a backend root already built:
# TACKY_ROOT (the Makefile passes the lane's build/backend*/root) with
# embed/, and dist/libtacky.a and dist/libtackymedia_webrtc.so from `make
# libtacky webrtc`. The two images lay their libraries out differently
# (/usr/lib/x86_64-linux-gnu against /usr/lib64 and /usr/libexec), so every
# path below is asked of pkg-config or found, not written down.
#
# Leaves dist/another-im-tauri-<version>-x86_64.AppImage (the product name;
# the version is tauri.conf.json's). ANOTHER_IM_APPIMAGE_TARGET_DIR names the
# shell's cargo tree (the Makefile gives each image its own, so the two
# never share a build). The superproject's docker/in-image-tauri-appimage.sh
# is the same packaging over the workspace's backend checkout.
set -euo pipefail

app=$(cd "$(dirname "$0")/.." && pwd)
root=${TACKY_ROOT:?the backend root: make appimage sets it}
[ -f "$root/embed/tacky.h" ] && [ -f "$root/dist/libtacky.a" ] || {
    echo "appimage.sh: $root has no embed/tacky.h and dist/libtacky.a (make libtacky)" >&2
    exit 1
}
export TACKY_ROOT=$root

export TZ=UTC
export LC_ALL=C.UTF-8
: "${SOURCE_DATE_EPOCH:=$(git -C "$app" log -1 --format=%ct 2>/dev/null || echo 0)}"
export SOURCE_DATE_EPOCH
echo "==> SOURCE_DATE_EPOCH=$SOURCE_DATE_EPOCH"

# libtacky.a merges the backend's Rust staticlib, so it carries a Rust std,
# and the shell contributes a second. Two different ones do not link (the
# error is "duplicate symbol: rust_eh_personality", a long way from the
# cause), so the archive must come from this image's Rust -- which it does
# when `make libtacky` ran here. Compared rather than assumed.
want=$(basename "$(echo "$(rustc --print sysroot)"/lib/rustlib/*/lib/libstd-*.rlib)" .rlib)
want=${want#libstd-}
have=$(ar t "$root/dist/libtacky.a" 2>/dev/null | sed -n 's/^std-\([0-9a-f]*\)\..*/\1/p' | head -1)
if [ -n "$have" ] && [ "$have" != "$want" ]; then
    echo "appimage.sh: $root/dist/libtacky.a was built by another Rust ($have, this image's is $want)." >&2
    echo "    Rebuild it here: rm $root/dist/libtacky.a && make libtacky" >&2
    exit 1
fi

# The frontend, into ui/dist, which tauri.conf.json names as frontendDist.
# `npm ci` and not `install`: the lockfile is the input, and a bundle built
# from a resolution nobody recorded is not one you can rebuild.
binary=anotherim
echo "==> the UI"
cd "$app/ui"
npm ci --no-audit --no-fund
npm run build

# The bundle. Only the AppImage: the .deb in tauri.conf.json is built against
# this container's library versions and would claim dependencies that mean
# something only here, whereas the AppImage carries what it needs.
# Only the binary. --no-bundle, and the AppImage is assembled below by hand.
#
# Tauri's own AppImage bundler is not used, and the reason is that it downloads
# linuxdeploy, AppRun and three plugins at packaging time and runs them by
# absolute path. That has three consequences, all of which were live here:
#
#   * it reaches the network five times per build, two of those at a `master`
#     branch and one at a `continuous` tag, so the bundle's contents are
#     whatever those served that afternoon -- in a release path, and in an image
#     that already carries all of it pinned by sha256 (docker/web.Dockerfile);
#   * there is no way to pass linuxdeploy `--exclude-library`, so the AppDir
#     took the container's libwayland-client/egl/cursor/server with it. Those
#     must match the host's compositor and Mesa, and on a Wayland desktop the
#     bundled ones lose: "Could not create default EGL display:
#     EGL_BAD_PARAMETER. Aborting...", after which the process leaves before
#     GStreamer is ever initialised. They are on the AppImage excludelist for
#     exactly this reason. Verified by elimination: a host-built binary on the
#     same session is silent, this bundle was not, and removing those four
#     libraries from the AppDir silenced it;
#   * its GStreamer plugin deployed the libraries and none of the elements, so
#     the webview answered "GStreamer element appsink not found" and no sound,
#     video or call would play except on a host with matching plugins of its
#     own.
#
# Driving linuxdeploy and appimagetool directly, with the pinned tools the
# linux image carries.
#
# CARGO_TARGET_DIR is its own tree and that is not tidiness. The checkout is
# bind mounted, so `src-tauri/target` is the *host's* build tree, and this
# image's Rust is not the host's -- it is pinned at a version Tauri's dependency
# tree needs (docker/web.Dockerfile). Sharing the directory let cargo reuse a
# host-built `libanotherim_tacky.rlib`, and the link failed on a duplicate
# `rust_eh_personality`: two `std`s in one binary. The same rule as
# docker/in-image-windows.sh's separate tree, for the same reason.
echo "==> the binary"
export CARGO_TARGET_DIR=${ANOTHER_IM_APPIMAGE_TARGET_DIR:-$app/src-tauri/target-container}
cd "$app/src-tauri"
cargo tauri build --features "${TAURI_FEATURES:-desktop}" --no-bundle

# The AppDir. Its identity comes out of tauri.conf.json rather than being
# repeated here, because that file is what the app itself is built from; node is
# already a dependency of this script (the UI, above) and parses JSON properly.
conf=$app/src-tauri/tauri.conf.json
ident=$(node -p "require('$conf').identifier")
version=$(node -p "require('$conf').version")

# The webrtc media backend. The shell is built for it -- src-tauri/src/app.rs
# passes `-media-backend webrtc -webrtc-lib <beside the executable>` on every
# start and tacky refuses to start without the file (ROBOTS.md §10.82) -- so
# the AppImage carries it beside the binary, where linuxdeploy also finds it
# and deploys what it links. `make webrtc` builds it (the appimage goal asks
# for it first), so the file is required rather than made here.
webrtc_so=$root/dist/libtackymedia_webrtc.so
[ -f "$webrtc_so" ] || {
    echo "appimage.sh: no $webrtc_so; the shell runs calls on libwebrtc and" >&2
    echo "    nothing else. Build it first: make webrtc" >&2
    exit 1
}

echo "==> stage"
appdir=$CARGO_TARGET_DIR/AppDir
rm -rf "$appdir"
install -Dm755 "$CARGO_TARGET_DIR/release/$binary" "$appdir/usr/bin/$binary"
install -Dm755 "$webrtc_so" "$appdir/usr/bin/libtackymedia_webrtc.so"
# The binary carries the debug information of the archive and of this crate
# (`profile.release.debug = 1`): 251 MB, of which the program is a few
# dozen. Stripped here rather than in the profile, so a host build keeps
# its symbols for a debugger; with WebKitGTK inside, the unstripped
# AppImage was 176 MB and the forge's upload limit is below that.
strip --strip-all "$appdir/usr/bin/$binary"
ls -l "$appdir/usr/bin/$binary"
install -Dm644 "$app/src-tauri/icons/256x256.png" \
    "$appdir/usr/share/icons/hicolor/256x256/apps/$ident.png"
# The one desktop file the Flatpak, the AUR package and the .deb install too
# (flatpak/im.another.messenger.desktop): the xmpp: handler (%u, MimeType)
# and the ID the notices name (desktop-entry), less the Flatpak's own keys.
desktop=$app/flatpak/im.another.messenger.desktop
[ "$ident" = im.another.messenger ] && grep -q "^Exec=$binary %u\$" "$desktop" \
    || { echo "appimage.sh: $desktop does not start $binary as $ident" >&2; exit 1; }
mkdir -p "$appdir/usr/share/applications"
grep -v '^X-Flatpak\|^# The desktop file' "$desktop" > "$appdir/usr/share/applications/$ident.desktop"

# DEPLOY_GTK_VERSION is not optional: the plugin bundles GTK 3 by default, which
# happens to be right here (webkit2gtk-4.1 is a GTK 3 library), but saying so
# keeps a silent switch from deciding it later.
#
# The excluded libraries are the host's to provide. The wayland four are what
# broke EGL above; the GL, GBM and DRM families are the same class -- driver
# glue that has to match the running system -- and are excluded together so the
# next host does not find a new way to lose. libgstgl is GStreamer's own and is
# deliberately not matched by these patterns.
echo "==> deploy"
cd "$CARGO_TARGET_DIR"
# Where this image keeps its libraries (Debian: /usr/lib/x86_64-linux-gnu,
# EL: /usr/lib64), for the files named below, and where its GStreamer keeps
# the plugins and the scanner, told to linuxdeploy's gstreamer plugin, whose
# own guess is Debian's layout alone.
libdir=$(pkg-config --variable=libdir gtk+-3.0)
[ -d "$libdir" ] || { echo "appimage.sh: pkg-config gives no library directory ($libdir)" >&2; exit 1; }
export GSTREAMER_PLUGINS_DIR=$(pkg-config --variable=pluginsdir gstreamer-1.0)
export GSTREAMER_HELPERS_DIR=$(pkg-config --variable=pluginscannerdir gstreamer-1.0)
[ -x "$GSTREAMER_HELPERS_DIR/gst-plugin-scanner" ] || {
    echo "appimage.sh: no gst-plugin-scanner in $GSTREAMER_HELPERS_DIR" >&2; exit 1; }
# webkit2gtk is bundled -- library, JavaScriptCore and the helper processes
# of one build, see the webkit step below -- so that the AppImage runs on a
# host that has none of it. Until 2026-09-23 it was left to the host, because
# the library spawns WebKitWebProcess and friends from a compiled-in absolute
# path (WEBKIT_EXEC_PATH is developer-builds-only) and a bundled library over
# a host's helpers of another build dies on its own IPC; the answer is to
# carry the helpers too and point the compiled-in path at them.
host_libs=(
    'libwayland-*'
    'libEGL.so*'
    'libGL.so*'
    'libGLX*'
    'libGLdispatch*'
    'libgbm.so*'
    'libdrm.so*'
)
exclude=()
for pat in "${host_libs[@]}"; do exclude+=(--exclude-library "$pat"); done

# The opposite case: libraries linuxdeploy's built-in excludelist skips that
# the bundle needs anyway. Pango comes along with GTK (the gtk plugin deploys
# it), and this Pango was built against fribidi; the excludelist leaves fribidi
# to the host on the assumption that Pango is the host's too. A host with no
# GTK stack of its own -- which the bundled GTK exists to allow -- then fails
# at load: "libfribidi.so.0: cannot open shared object file". libgpg-error is
# the same case one step on: the bundled libgcrypt (via libsystemd and
# libxml2) was built against trixie's 1.51 and calls gpgrt_add_post_log_func,
# which Ubuntu 24.04's 1.47 does not have -- "symbol lookup error" at load.
# Both found by docker/smoke-test-appimage-tauri.sh. --library deploys
# regardless of the excludelist; neither library has anything that must match
# the host, which is what the excludelist is for.
#
# libayatana-appindicator3 is the tray's fallback (src-tauri/src/tray.rs;
# the icon is the app's own StatusNotifierItem over zbus, tray_sni.rs, and
# this one is built only when that cannot be put on the bus): tauri's
# tray-icon loads it with dlopen, so no NEEDED entry names it and
# linuxdeploy would never find it; named here, it comes with what it links
# (libayatana-indicator3, libayatana-ido3, libdbusmenu-glib and -gtk3).
# A missing one fails the build, so the fallback is always there.
appindicator=$libdir/libayatana-appindicator3.so.1
[ -f "$appindicator" ] || {
    echo "appimage.sh: no $appindicator for the tray (libayatana-appindicator3-1)" >&2
    exit 1
}
bundle_libs=(
    "$libdir/libfribidi.so.0"
    "$libdir/libgpg-error.so.0"
    "$appindicator"
)
include=()
for lib in "${bundle_libs[@]}"; do
    [ -f "$lib" ] || { echo "appimage.sh: no $lib to bundle" >&2; exit 1; }
    include+=(--library "$lib")
done

DEPLOY_GTK_VERSION=3 linuxdeploy --appdir "$appdir" \
    --desktop-file "$appdir/usr/share/applications/$ident.desktop" \
    --icon-file "$app/src-tauri/icons/256x256.png" \
    --plugin gtk --plugin gstreamer \
    "${exclude[@]}" "${include[@]}"

# The tray's indicator library and what it links, checked like the decoders
# below: a bundle without them starts with no tray icon and says nothing.
for f in libayatana-appindicator3.so.1 libayatana-indicator3.so.7 libayatana-ido3-0.4.so.0 \
        libdbusmenu-glib.so.4 libdbusmenu-gtk3.so.4; do
    [ -f "$appdir/usr/lib/$f" ] || { echo "appimage.sh: usr/lib/$f was not deployed (the tray)" >&2; exit 1; }
done

# The decoders for a phone's video and sound (docker/web.Dockerfile builds
# gst-libav over a decoders-only FFmpeg into the system's plugin directory,
# which the gstreamer plugin above copies whole): without them every H.264
# or AAC clip is "This file cannot be shown here." in the viewer, and that
# is a silent loss, so it is checked rather than assumed.
# By name and not soname, which is FFmpeg's and moves with the image's pin.
for f in usr/lib/gstreamer-1.0/libgstlibav.so 'usr/lib/libavcodec.so.*' 'usr/lib/libavutil.so.*'; do
    compgen -G "$appdir/$f" >/dev/null || { echo "appimage.sh: $f was not deployed (the H.264/AAC decoders)" >&2; exit 1; }
done

# The same for what docker/web.Dockerfile takes out of plugins-bad and
# gstreamer1.0-gl: the recorder's transcodebin (without it no voice message
# can be recorded, and nothing says so until the button is pressed), the
# parsers WebKit's player puts before a decoder, WebKit's WebVTT encoder and
# its GL video sink.
for f in transcode videoparsersbad subenc opengl; do
    [ -f "$appdir/usr/lib/gstreamer-1.0/libgst$f.so" ] || {
        echo "appimage.sh: usr/lib/gstreamer-1.0/libgst$f.so was not deployed" >&2; exit 1; }
done
[ -f "$appdir/usr/lib/libgstcodecparsers-1.0.so.0" ] || {
    echo "appimage.sh: libgstcodecparsers-1.0.so.0 (h264parse's) was not deployed" >&2; exit 1; }

# WebKitGTK, whole. The library and JavaScriptCore came in with the binary's
# NEEDED entries above; the helpers it spawns -- the network, web and GPU
# processes and the injected bundle the web process loads -- are copied
# beside them and their own dependencies deployed the same way.
#
# A release WebKitGTK spawns the helpers from PKGLIBEXECDIR, a path compiled
# into the library as a string (WEBKIT_EXEC_PATH is honoured only by a
# developer build), so the string is rewritten in the bundled copy to
# /proc/self/cwd/<the AppDir directory>, NUL-padded to its length, and the
# AppRun hook below makes $APPDIR the working directory, so the kernel
# resolves the spawn path to the bundled helpers whatever the host has. The
# injected bundle's directory is a second compiled-in string (the same
# directory on Debian, /usr/lib64/webkit2gtk-4.1 against the helpers'
# /usr/libexec/webkit2gtk-4.1 on EL) and is rewritten first, since on Debian
# the bare one is its prefix; the environment variable for it, which release
# builds do honour, is set too. Each replacement has to fit where it goes:
# the AppDir directory is usr/lib/webkit2gtk-4.1 when the image's path is
# long enough (Debian's 37 characters) and usr/lib/wk when it is not (EL's
# 27), the hook and the RUNPATHs following whichever it is.
#
# The helpers find the bundled libraries by RUNPATH, as linuxdeploy sets one
# on every executable it deploys; these are deployed by --deploy-deps-only,
# which leaves the files where they are, so patchelf sets it here.
echo "==> webkit"
wk_helpers=$(dirname "$(find /usr/libexec /usr/lib /usr/lib64 -maxdepth 3 -path '*webkit2gtk-4.1/WebKitWebProcess' -print -quit 2>/dev/null)")
[ -x "$wk_helpers/WebKitWebProcess" ] || { echo "appimage.sh: no WebKitWebProcess under /usr/libexec or the library directory" >&2; exit 1; }
wk_bundle_src=$libdir/webkit2gtk-4.1/injected-bundle
[ -f "$wk_bundle_src/libwebkit2gtkinjectedbundle.so" ] || { echo "appimage.sh: no injected bundle in $wk_bundle_src" >&2; exit 1; }
wk_rel=usr/lib/webkit2gtk-4.1
if [ ${#wk_helpers} -lt $(( ${#wk_rel} + 15 )) ]; then wk_rel=usr/lib/wk; fi   # 15: /proc/self/cwd/
wk=$appdir/$wk_rel
install -Dm755 "$wk_helpers/WebKitNetworkProcess" "$wk/WebKitNetworkProcess"
install -Dm755 "$wk_helpers/WebKitWebProcess" "$wk/WebKitWebProcess"
[ -e "$wk_helpers/WebKitGPUProcess" ] && install -Dm755 "$wk_helpers/WebKitGPUProcess" "$wk/WebKitGPUProcess"
install -Dm755 "$wk_bundle_src/libwebkit2gtkinjectedbundle.so" \
    "$wk/injected-bundle/libwebkit2gtkinjectedbundle.so"
linuxdeploy --appdir "$appdir" --deploy-deps-only "$wk" --deploy-deps-only "$wk/injected-bundle" \
    "${exclude[@]}"
for helper in "$wk"/WebKit*Process; do
    patchelf --set-rpath '$ORIGIN/..' "$helper"
done
patchelf --set-rpath '$ORIGIN/../..' "$wk/injected-bundle/libwebkit2gtkinjectedbundle.so"
wk_lib=$appdir/usr/lib/libwebkit2gtk-4.1.so.0
[ -f "$wk_lib" ] || { echo "appimage.sh: $wk_lib was not deployed" >&2; exit 1; }
# rewrite <old> <new> [<file>]: every NUL-terminated <old> in the library
# (WebKit's unless named) becomes <new>, padded; <old> must be there and
# must not survive.
rewrite() {
    local old=$1 new=$2 lib=${3:-$wk_lib} pad=$(( ${#1} - ${#2} ))
    [ "$pad" -ge 0 ] || { echo "appimage.sh: '$new' is longer than '$old', which it replaces in $lib" >&2; exit 1; }
    grep -c "$old" "$lib" >/dev/null || { echo "appimage.sh: '$old' is not in $lib" >&2; exit 1; }
    OLD=$old NEW=$new PAD=$pad perl -0777 -pi -e '
        my $nul = "\0" x $ENV{PAD};
        s/\Q$ENV{OLD}\E\0/$ENV{NEW}\0$nul/g;
    ' "$lib"
    grep -c "$new" "$lib" >/dev/null || { echo "appimage.sh: '$new' was not written into $lib" >&2; exit 1; }
    if grep -q "$old" "$lib"; then
        echo "appimage.sh: a compiled-in '$old' survives in $lib" >&2
        strings "$lib" | grep "$old" >&2
        exit 1
    fi
}
rewrite "$wk_bundle_src/" "/proc/self/cwd/$wk_rel/injected-bundle/"
rewrite "$wk_helpers" "/proc/self/cwd/$wk_rel"

# GIO's modules, the bundle's own. The bundled GLib (2.78, the image's)
# otherwise scans its compiled-in /usr/lib64/gio/modules, which on a
# Fedora or openSUSE host is the host's, built against a newer GLib:
# "libdconfsettings.so: undefined symbol: g_once_init_leave_pointer",
# the same for gvfs (2026-11-26), and GSettings fell back to a keyfile. So the
# hook below points GIO_MODULE_DIR here. The modules are EL9's, built
# against its GLib 2.68 and so running on 2.78: dconf (GSettings reads and
# writes the desktop's settings), GnuTLS (libsoup's TLS; the GnuTLS it
# links is already in usr/lib), the GNOME proxy settings, and GVfs's client
# (network places, Trash and mounts in the file chooser, through the
# host's gvfsd; the Dockerfile unpacks it). libproxy's module stays out:
# its own plug-ins load from the host's directory, the same trap again.
# The GVfs modules carry RPATH /usr/lib64/gvfs, which on the host is the
# host's libgvfscommon, so each module's path is set to usr/lib, where
# that library goes.
echo "==> gio modules"
giomoddir=$(pkg-config --variable=giomoduledir gio-2.0)
gio_rel=usr/lib/gio/modules
gio=$appdir/$gio_rel
for m in libdconfsettings.so libgiognutls.so libgiognomeproxy.so libgvfsdbus.so libgioremote-volume-monitor.so; do
    [ -f "$giomoddir/$m" ] || { echo "appimage.sh: no $giomoddir/$m (docker/appimage.Dockerfile)" >&2; exit 1; }
    install -Dm755 "$giomoddir/$m" "$gio/$m"
done
install -Dm755 "$libdir/gvfs/libgvfscommon.so" "$appdir/usr/lib/libgvfscommon.so"
linuxdeploy --appdir "$appdir" --deploy-deps-only "$gio" "${exclude[@]}"
for m in "$gio"/*.so; do
    patchelf --set-rpath '$ORIGIN/../..' "$m"
done
patchelf --set-rpath '$ORIGIN' "$appdir/usr/lib/libgvfscommon.so"
gio-querymodules "$gio"
for m in dconfsettings giognutls gvfsdbus; do
    grep -q "^lib$m.so:" "$gio/giomodule.cache" || { echo "appimage.sh: $gio_rel/giomodule.cache has no lib$m.so" >&2; exit 1; }
done
# EL9's GnuTLS takes its priorities from the system's crypto policy
# (/etc/crypto-policies, Fedora's and EL's), in allowlist mode: on a host
# without one (Arch, Debian, Ubuntu) it allows nothing, and glib-networking
# aborts the process at the first handshake ("Failed to set GnuTLS session
# priority ... assertion failed: (priority)"). The image's DEFAULT policy
# comes along, and the hook names it where the host has none.
install -Dm644 /usr/share/crypto-policies/DEFAULT/gnutls.txt "$appdir/usr/share/crypto-policies/gnutls.config"

# The trust store GIO's TLS (libsoup's, WebKit's) checks certificates
# against: EL9's GnuTLS takes the system trust from p11-kit ("pkcs11:"),
# and the bundled p11-kit read the host's module configs from
# /usr/share/p11-kit/modules, whose "module: p11-kit-trust.so" it looked
# for in EL9's /usr/lib64/pkcs11. On Debian and Ubuntu that directory does
# not exist, so there were no anchors and every certificate was rejected
# (2026-11-26); elsewhere the host's trust module ran against the bundle's
# libraries. Neither GnuTLS, glib-networking nor p11-kit takes a variable
# for it, so the compiled-in directory is rewritten to the AppDir's
# usr/p11-kit (by /proc/self/cwd, as for WebKit's helpers: same length), and
# the one module there is EL9's p11-kit-trust.so, told the host's anchors:
# the p11-kit sources of Fedora/EL, Arch and openSUSE, and the bundle of
# Debian, Ubuntu and their kin. A path the host lacks is skipped; an anchor
# in two of them (Arch's bundle is made from its sources) does no harm, and
# what a source distrusts GnuTLS drops even so. /etc/pkcs11/modules, the
# administrator's, is still read.
echo "==> tls trust"
p11=$appdir/usr/lib/libp11-kit.so.0
[ -f "$p11" ] || { echo "appimage.sh: $p11 was not deployed (GnuTLS's)" >&2; exit 1; }
rewrite /usr/share/p11-kit/modules /proc/self/cwd/usr/p11-kit "$p11"
install -Dm755 "$libdir/pkcs11/p11-kit-trust.so" "$appdir/usr/lib/pkcs11/p11-kit-trust.so"
patchelf --set-rpath '$ORIGIN/..' "$appdir/usr/lib/pkcs11/p11-kit-trust.so"
linuxdeploy --appdir "$appdir" --deploy-deps-only "$appdir/usr/lib/pkcs11" "${exclude[@]}"
trust_paths=/etc/pki/ca-trust/source:/usr/share/pki/ca-trust-source
trust_paths+=:/etc/ca-certificates/trust-source:/usr/share/ca-certificates/trust-source
trust_paths+=:/etc/pki/trust:/usr/share/pki/trust
trust_paths+=:/etc/ssl/certs/ca-certificates.crt
install -d "$appdir/usr/p11-kit"
cat > "$appdir/usr/p11-kit/p11-kit-trust.module" <<MODULE
# The bundle's trust module and the host's anchors (docker/appimage.sh).
module: /proc/self/cwd/usr/lib/pkcs11/p11-kit-trust.so
priority: 1
trust-policy: yes
x-trust-lookup: pkcs11:library-description=PKCS%2311%20Kit%20Trust%20Module
disable-in: p11-kit-proxy
x-init-reserved: paths=$trust_paths
MODULE

# PackageKit's GTK module, which GNOME's settings daemon names to every GTK
# 3 program (XSETTINGS Gtk/Modules, from its gtk-modules directory) and
# some sessions put in GTK_MODULES: the host's copy is built against the
# host's GTK and GLib and fails to load here ('Failed to load module
# "pk-gtk-module"'). The hook drops it from GTK_MODULES; the settings
# route is not an environment variable, so an empty module of that name in
# the bundle's GTK_PATH, searched before the host's directory, answers it.
# What it would do -- offer to install a missing font or codec through the
# host's package manager -- is not this bundle's to ask for.
mkdir -p "$appdir/usr/lib/gtk-3.0/modules"
gcc -shared -fPIC -O2 -Wl,-soname,libpk-gtk-module.so -x c - \
    -o "$appdir/usr/lib/gtk-3.0/modules/libpk-gtk-module.so" <<'C'
void gtk_module_init(int *argc, char ***argv) { (void)argc; (void)argv; }
C
# The session's environment before the bundle's hooks change it, for the
# programs the app starts (src-tauri/src/opener.rs, linux-7): a browser or
# a viewer must not get GDK_BACKEND=x11, the bundle's GTK_PATH, GIO and
# GStreamer modules or the injected bundle. Sourced first, before
# linuxdeploy's own hooks; the list is the opener's APPRUN_VARS (its test
# reads this line), each one saved as ANOTHERIM_APPRUN_SAVED_<NAME> when
# set and listed in ANOTHERIM_APPRUN_UNSET when not.
cat > "$appdir/apprun-hooks/anotherim-env.sh" <<'HOOK'
#! /usr/bin/env bash
ANOTHERIM_APPRUN_UNSET=
for v in GDK_BACKEND GTK_DATA_PREFIX GTK_THEME XDG_DATA_DIRS GSETTINGS_SCHEMA_DIR GI_TYPELIB_PATH GTK_EXE_PREFIX GTK_PATH GTK_IM_MODULE_FILE GDK_PIXBUF_MODULE_FILE GIO_EXTRA_MODULES GIO_MODULE_DIR GTK_MODULES GNUTLS_SYSTEM_PRIORITY_FILE GST_REGISTRY_REUSE_PLUGIN_SCANNER GST_PLUGIN_SYSTEM_PATH_1_0 GST_PLUGIN_PATH_1_0 GST_PLUGIN_SCANNER_1_0 GST_PTP_HELPER_1_0 WEBKIT_INJECTED_BUNDLE_PATH LD_LIBRARY_PATH LD_PRELOAD; do
    if [ -n "${!v+x}" ]; then
        export "ANOTHERIM_APPRUN_SAVED_$v=${!v}"
    else
        ANOTHERIM_APPRUN_UNSET="$ANOTHERIM_APPRUN_UNSET $v"
    fi
done
export ANOTHERIM_APPRUN_UNSET
HOOK
chmod 755 "$appdir/apprun-hooks/anotherim-env.sh"
grep -q 'apprun-hooks/"anotherim-env.sh"' "$appdir/AppRun" || \
    sed -i '0,/^source "\$this_dir"\/apprun-hooks\//s||source "$this_dir"/apprun-hooks/"anotherim-env.sh"\n&|' "$appdir/AppRun"
grep -q 'anotherim-env.sh' "$appdir/AppRun" || { echo "AppRun did not take the env hook" >&2; exit 1; }
[ "$(grep -m1 'apprun-hooks/' "$appdir/AppRun")" = 'source "$this_dir"/apprun-hooks/"anotherim-env.sh"' ] || \
    { echo "AppRun sources a hook before the env hook" >&2; exit 1; }

cat > "$appdir/apprun-hooks/webkit.sh" <<HOOK
#! /usr/bin/env bash
# The bundled WebKitGTK: its library spawns the helper processes from
# /proc/self/cwd/$wk_rel (docker/appimage.sh rewrote the compiled-in
# path to that), so the working directory is the AppDir. The application
# takes no relative paths on its command line.
cd "\$APPDIR"
export WEBKIT_INJECTED_BUNDLE_PATH="\$APPDIR/$wk_rel/injected-bundle"
# linuxdeploy's gtk hook, sourced before this one, forces GDK_BACKEND=x11
# ("Crash with Wayland backend on Wayland" -- the bundled libwayland/EGL,
# which this script now leaves to the host). Under XWayland the app was
# blurry at fractional scales, had one scale for every monitor and no
# xdg-activation (linux-9, 2026-11-02), so GDK gets its own fallback list
# back: Wayland where the session is Wayland, else X11. The session's own
# GDK_BACKEND, as the env hook saved it, wins over that, and
# ANOTHERIM_GDK_BACKEND over both: ANOTHERIM_GDK_BACKEND=x11 is the way
# back to XWayland should a machine need it.
export GDK_BACKEND="\${ANOTHERIM_GDK_BACKEND:-\${ANOTHERIM_APPRUN_SAVED_GDK_BACKEND:-wayland,x11}}"
HOOK
chmod 755 "$appdir/apprun-hooks/webkit.sh"
grep -q 'apprun-hooks/"webkit.sh"' "$appdir/AppRun" || \
    sed -i 's|^exec "\$this_dir"/AppRun.wrapped|source "$this_dir"/apprun-hooks/"webkit.sh"\n\nexec "$this_dir"/AppRun.wrapped|' "$appdir/AppRun"
grep -q 'webkit.sh' "$appdir/AppRun" || { echo "AppRun did not take the webkit hook" >&2; exit 1; }

cat > "$appdir/apprun-hooks/gio.sh" <<'HOOK'
#! /usr/bin/env bash
# GIO loads the bundle's modules and none of the host's (docker/appimage.sh,
# the gio step): the host's need the host's GLib. GIO_EXTRA_MODULES would
# add a directory of the session's back, so it goes too (the env hook saved
# both for the programs the app starts).
export GIO_MODULE_DIR="$APPDIR/usr/lib/gio/modules"
unset GIO_EXTRA_MODULES
# The bundled GnuTLS's crypto policy: the host's where it has one, else
# the bundle's copy of EL9's DEFAULT (docker/appimage.sh, the gio step).
if [ -z "${GNUTLS_SYSTEM_PRIORITY_FILE-}" ] && [ ! -r /etc/crypto-policies/back-ends/gnutls.config ]; then
    export GNUTLS_SYSTEM_PRIORITY_FILE="$APPDIR/usr/share/crypto-policies/gnutls.config"
fi
# PackageKit's GTK module out of the session's GTK_MODULES, every other one
# kept in its place.
if [ -n "${GTK_MODULES+x}" ]; then
    m=":$GTK_MODULES:"
    while [ "${m#*:pk-gtk-module:}" != "$m" ]; do m=${m//:pk-gtk-module:/:}; done
    m=${m#:}; m=${m%:}
    if [ -n "$m" ]; then export GTK_MODULES="$m"; else unset GTK_MODULES; fi
fi
HOOK
chmod 755 "$appdir/apprun-hooks/gio.sh"
grep -q 'apprun-hooks/"gio.sh"' "$appdir/AppRun" || \
    sed -i 's|^exec "\$this_dir"/AppRun.wrapped|source "$this_dir"/apprun-hooks/"gio.sh"\n\nexec "$this_dir"/AppRun.wrapped|' "$appdir/AppRun"
grep -q 'gio.sh' "$appdir/AppRun" || { echo "AppRun did not take the gio hook" >&2; exit 1; }

# --exclude-library does not reach the plugins. Each one invokes linuxdeploy
# again, and the nested run applies only linuxdeploy's own built-in blacklist,
# which happens to carry libwayland-client and not cursor, egl or server -- so
# the main pass skipped all four (and said so) and the gtk plugin then put three
# of them back. Pruning here rather than arguing with the plugins: this is the
# last point that sees everything every plugin deployed, and it uses the same
# list, so the two cannot drift.
echo "==> prune"
for pat in "${host_libs[@]}"; do
    find "$appdir" -type f -name "$pat" -print -delete
done
# The gtk plugin copies libgio-2.0.so* and libgobject-2.0.so* by pattern,
# and on EL9 that takes the system's GLib 2.68 files beside the image's own
# 2.78 ones. Nothing loads them (the sonames are 2.78's), so a file whose
# soname names another, different file in usr/lib goes.
for f in "$appdir"/usr/lib/lib*.so.*.*; do
    [ -f "$f" ] && [ ! -L "$f" ] || continue
    so=$(readelf -d "$f" 2>/dev/null | sed -n 's/.*(SONAME).*\[\(.*\)\]/\1/p')
    [ -n "$so" ] && [ "$so" != "$(basename "$f")" ] && [ -f "$appdir/usr/lib/$so" ] || continue
    cmp -s "$f" "$appdir/usr/lib/$so" || { echo "$f"; rm -f "$f"; }
done

# The squashfs records a timestamp and an owner for every entry, plus one for
# the filesystem itself; left alone they come from the checkout's mtimes and
# from whichever uid the container ran as. mksquashfs refuses to take
# SOURCE_DATE_EPOCH and the equivalent options at once, so `env -u` takes the
# variable out of the way for this one call -- the options are the half to keep,
# since the variable alone leaves every regular file's real mtime in place.
# The floors, when the image states them (docker/appimage.Dockerfile: its
# glibc, and the libstdc++ it compiles against, which linuxdeploy leaves to
# the host): no ELF in the bundle may ask for a GLIBC_ or GLIBCXX_ symbol
# version above them, or the AppImage fails on the very hosts the image
# exists for (issue #3). Read from each file's version-needs section; the
# highest of every file is printed, and one over the floor is an error.
echo "==> floors"
floor_check() {
    local prefix=$1 floor=$2 worst=0 over=0 f v
    while IFS= read -r -d '' f; do
        [ "$(head -c4 "$f" | tr -d '\0')" = $'\177ELF' ] || continue
        v=$(readelf -V "$f" 2>/dev/null | sed -n "s/.*Name: ${prefix}_\([0-9.]*\).*/\1/p" | sort -uV | tail -1)
        [ -n "$v" ] || continue
        worst=$(printf '%s\n%s\n' "$worst" "$v" | sort -V | tail -1)
        if [ "$(printf '%s\n%s\n' "$floor" "$v" | sort -V | tail -1)" != "$floor" ]; then
            echo "appimage.sh: ${f#$appdir/} needs ${prefix}_$v, above the ${prefix}_$floor floor" >&2
            over=1
        fi
    done < <(find "$appdir" -type f -print0)
    echo "    $prefix: highest ${prefix}_$worst in the bundle, floor ${prefix}_$floor"
    [ "$over" = 0 ]
}
if [ -n "${APPIMAGE_GLIBC_FLOOR-}" ]; then
    floor_check GLIBC "$APPIMAGE_GLIBC_FLOOR" || exit 1
    floor_check GLIBCXX "${APPIMAGE_GLIBCXX_FLOOR:-9}" || exit 1
else
    echo "    (no APPIMAGE_GLIBC_FLOOR in this image: not a release lane, floors not checked)"
fi

echo "==> package"
[ -s "${APPIMAGE_RUNTIME_FILE-}" ] || {
    echo "appimage.sh: no AppImage runtime at '${APPIMAGE_RUNTIME_FILE-}'." >&2
    echo "    docker/appimage.Dockerfile stages it; the image predates that step." >&2
    exit 1
}
out=another-im-tauri-$version-x86_64.AppImage
rm -f "$out"
# zstd at its highest level: the forge takes release files up to 128 MiB, and
# with WebKitGTK inside the default level left 0.10.0-alpha1 at 133.7 MiB.
env -u SOURCE_DATE_EPOCH ARCH=x86_64 appimagetool \
    --runtime-file "$APPIMAGE_RUNTIME_FILE" \
    --comp zstd --mksquashfs-opt -Xcompression-level --mksquashfs-opt 19 \
    --mksquashfs-opt -all-root \
    --mksquashfs-opt -all-time --mksquashfs-opt "$SOURCE_DATE_EPOCH" \
    --mksquashfs-opt -mkfs-time --mksquashfs-opt "$SOURCE_DATE_EPOCH" \
    "$appdir" "$out"

mkdir -p "$app/dist"
mv -f "$out" "$app/dist/"
echo "==> done:"
sha256sum "$app/dist/$out"
ls -l "$app/dist/$out"
