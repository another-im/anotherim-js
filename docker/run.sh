#!/usr/bin/env bash
# Run a command inside one of this client's build images.
#
#   docker/run.sh [web|android|windows|flatpak|appimage] <command...>   # e.g. docker/run.sh make test-ui
#   make docker-build                   # docker/run.sh docker/in-image.sh, then bundle-appimage
#   make bundle-appimage                # docker/run.sh appimage make appimage ...
#   make docker-android                 # docker/run.sh android docker/in-image-android.sh
#   make docker-windows                 # docker/run.sh windows docker/in-image-windows.sh
#   make bundle-flatpak                 # docker/run.sh flatpak docker/flatpak.sh
#   make docker-shell                   # docker/run.sh bash (PROFILE=android|windows|appimage likewise)
#   make test-android-device            # docker/run.sh emulator docker/android-emulator.sh
#
# Three profiles, one Dockerfile each: `web` (the default: docker/web.Dockerfile,
# the backend and the browser client), `android`
# (docker/android.Dockerfile, derived from the web image: the NDK, the SDK,
# a JDK and Rust's Android targets, for the apk) and `windows`
# (docker/windows.Dockerfile, derived from the backend's own
# docker/windows.Dockerfile, built here first as windows-base: MinGW-w64,
# Rust's windows-gnu std, node, makensis and the tauri CLI, for the
# installer). A fourth, `flatpak` (docker/flatpak.Dockerfile, on its own:
# flatpak and flatpak-builder, the GNOME sdk installed at run time under
# build/.flatpak by docker/flatpak.sh), builds the Flatpak. A fifth,
# `appimage` (docker/appimage.Dockerfile, on its own: Rocky Linux 9, glibc
# 2.34, with the WebKitGTK stack built from source), builds the AppImage,
# whose glibc floor is the image's. The first argument names the profile
# when it is one of the five. Each image is built as anotherim-js-build:<profile> and labelled
# with its Dockerfile's checksum (a derived one with both), so it is
# rebuilt when (and only when) those files change. The tags are this
# client's own: the workspace's another-im-build:* tags are shared by every
# tree on the machine and a different Dockerfile behind one of them rebuilds
# it on every call. ANOTHER_IM_IMAGE_SUFFIX=<s> appends <s> to every one of
# them (anotherim-js-build:web<s>, ...): a branch that changes a Dockerfile
# builds its images beside the ones other worktrees are using, rather than
# having each tree rebuild the shared tag back to its own file on every call.
#
# THIS CHECKOUT ALONE is bind-mounted at /src. The backend is the nested
# submodule libtacky/, and a clone's submodule git directories live inside its
# own .git/modules, so nothing outside the checkout is needed. (A checkout
# that is itself a submodule of a superproject has its git directory outside;
# git inside the container then cannot see it, which is why the host's commit
# time is handed in as SOURCE_DATE_EPOCH, and why the submodules are
# initialised on this side, `make tacky-checkout`, before the container runs.)
# ANOTHER_IM_TACKY=<dir> names a backend checkout outside this one instead --
# a sibling ../libtacky, as the Makefile's Windows targets pass it -- which
# is mounted at /libtacky with TACKY_ROOT=/libtacky, the nested libtacky/ then
# neither needed nor read.
#
# The container runs as the invoking user (podman rootless: keep-id), with
# HOME=/tmp and the caches under build/ -- cargo's registry, npm's, ccache --
# and gradle's (GRADLE_USER_HOME: the wrapper's distribution and the
# AndroidX dependencies), so a second run is incremental. ANOTHER_IM_*,
# ANOTHER_QT_*, SOURCE_DATE_EPOCH, JOBS, WEBRTC_*, the smokes' SMOKE_* and
# the benchmarks' BENCH_* are passed through, and the Windows signing's
# AZURE_TRUSTED_SIGNING_*, AZURE_ACCESS_TOKEN, AZURE_TENANT_ID/CLIENT_ID/
# CLIENT_SECRET and SIGNPATH_* (docker/windows-sign.sh); ANOTHER_IM_RUN_MOUNTS adds volumes
# (`src:dst[:opts]`, space-separated) and ANOTHER_IM_RUN_ARGS engine options.
# CONTAINER_ENGINE picks the engine (podman, else docker, otherwise).
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
checkout=$(cd "$here/.." && pwd)

profile=web
case ${1-} in
    web|android|emulator|windows|flatpak|appimage) profile=$1; shift ;;
esac
if [ "$#" -lt 1 ]; then
    echo "usage: docker/run.sh [web|android|emulator|windows|flatpak|appimage] <command...>" >&2
    exit 2
fi

tacky=$checkout/libtacky
tacky_args=()
if [ -n "${ANOTHER_IM_TACKY-}" ]; then
    tacky=$(cd "$ANOTHER_IM_TACKY" && pwd)
    tacky_args=(-v "$tacky:/libtacky" -e TACKY_ROOT=/libtacky)
fi
if [ ! -e "$tacky/embed/tacky.h" ]; then
    [ -n "${ANOTHER_IM_TACKY-}" ] && { echo "docker/run.sh: $tacky is not a backend checkout" >&2; exit 1; }
    # Not checked out yet: the web and android images build without it, and
    # the targets that need it fetch it in there (tacky-checkout). The
    # windows image's base is the backend's own Dockerfile, so for that one
    # the web image fetches it first.
    if [ "$profile" = windows ]; then
        "$0" web make --no-print-directory tacky-checkout
    fi
fi

# The engine: $CONTAINER_ENGINE (a name or a path), else podman, else docker
# -- the choice libtacky's docker/run.sh and its server launchers make too,
# so a machine with both keeps one image store. What it is comes from the
# engine itself rather than its name, so docker as a shim over podman
# (podman-docker) counts as podman. Its path on this machine goes in as
# ANOTHERIM_HOST_ENGINE, for what a target writes for the host to run
# (`make systemd-unit`).
engine=${CONTAINER_ENGINE-}
if [ -z "$engine" ]; then
    for e in podman docker; do
        if command -v "$e" >/dev/null 2>&1; then engine=$e; break; fi
    done
fi
[ -n "$engine" ] && command -v "$engine" >/dev/null 2>&1 || {
    echo "docker/run.sh: no container engine (podman or docker) on PATH; CONTAINER_ENGINE names one" >&2
    exit 1
}
engine_path=$(command -v "$engine")
case $("$engine" --version 2>/dev/null) in
    *[Pp]odman*) engine_kind=podman ;;
    *)           engine_kind=docker ;;
esac
# The images are x86_64 throughout (rustup-init's triple, the AppImage tools,
# /usr/lib/x86_64-linux-gnu, the Linux_x64 libwebrtc). On an arm64 host
# (Apple silicon's podman machine, an arm64 Linux box) the engine would pull
# the arm64 Debian base and hand the first x86_64 binary to qemu-user with no
# x86_64 loader in the image: "qemu-x86_64-static: Could not open
# '/lib64/ld-linux-x86-64.so.2'". Pinned, the whole image is amd64 and is
# emulated as one (slowly) there, and nothing changes on an x86_64 host.
platform=linux/amd64
suffix=${ANOTHER_IM_IMAGE_SUFFIX-}

# ensure_image <profile> <checksum> [build args...]: build anotherim-js-build:<profile>
# from docker/<profile>.Dockerfile unless the label says it already is.
# DOCKERFILE=<path> builds from another file (the windows base: the backend's).
ensure_image() {
    local p=$1 sum=$2; shift 2
    local img=anotherim-js-build:$p$suffix have file=${DOCKERFILE:-$here/$p.Dockerfile}
    have=$("$engine" image inspect -f '{{index .Config.Labels "another_im_web.dockerfile"}}' \
        "$img" 2>/dev/null || true)
    if [ "$sum" != "$have" ]; then
        DOCKER_BUILDKIT=1 "$engine" build --platform "$platform" -t "$img" "$@" \
            --label "another_im_web.dockerfile=$sum" -f "$file" "$(dirname "$file")" >&2
    fi
}
if [ "$profile" = windows ]; then
    base_file=$tacky/docker/windows.Dockerfile
    [ -f "$base_file" ] || { echo "docker/run.sh: $base_file is missing (the backend is older than its Windows image)" >&2; exit 1; }
    base_sum=$(sha256sum "$base_file" | cut -d' ' -f1)
    DOCKERFILE=$base_file ensure_image windows-base "$base_sum"
    windows_sum=$(cat "$base_file" "$here/windows.Dockerfile" | sha256sum | cut -d' ' -f1)
    ensure_image windows "$windows_sum" --build-arg BASE=anotherim-js-build:windows-base$suffix
    image=anotherim-js-build:windows$suffix
elif [ "$profile" = flatpak ]; then
    ensure_image flatpak "$(sha256sum "$here/flatpak.Dockerfile" | cut -d' ' -f1)"
    image=anotherim-js-build:flatpak$suffix
elif [ "$profile" = appimage ]; then
    ensure_image appimage "$(sha256sum "$here/appimage.Dockerfile" | cut -d' ' -f1)"
    image=anotherim-js-build:appimage$suffix
else
    web_sum=$(sha256sum "$here/web.Dockerfile" | cut -d' ' -f1)
    ensure_image web "$web_sum"
    image=anotherim-js-build:web$suffix
fi
if [ "$profile" = android ] || [ "$profile" = emulator ]; then
    android_sum=$(cat "$here/web.Dockerfile" "$here/android.Dockerfile" | sha256sum | cut -d' ' -f1)
    ensure_image android "$android_sum" --build-arg BASE=anotherim-js-build:web$suffix
    image=anotherim-js-build:android$suffix
fi
# `emulator`: the android image plus the Android emulator and a system image
# (docker/android-emulator.Dockerfile), for the device lane
# (docker/android-emulator.sh, `make test-android-device`), with the host's
# /dev/kvm handed in when there is one; the lane says so and skips when not.
if [ "$profile" = emulator ]; then
    emulator_sum=$(cat "$here/web.Dockerfile" "$here/android.Dockerfile" "$here/android-emulator.Dockerfile" | sha256sum | cut -d' ' -f1)
    DOCKERFILE=$here/android-emulator.Dockerfile ensure_image emulator "$emulator_sum" --build-arg BASE=anotherim-js-build:android
    image=anotherim-js-build:emulator
fi

: "${SOURCE_DATE_EPOCH:=$(git -C "$checkout" log -1 --format=%ct 2>/dev/null || echo 0)}"
export SOURCE_DATE_EPOCH
# And what the About page says the build is (ui/vite.config.ts, buildInfo):
# this checkout's commit and the libtacky the container builds -- the nested
# one, or ANOTHER_IM_TACKY's -- worked out here for the same reason. A value
# already in the environment wins.
: "${ANOTHER_IM_COMMIT:=$(git -C "$checkout" describe --long --always --dirty 2>/dev/null || echo unknown)}"
# (Its own .git or none: git -C in a tree not checked out would describe
# the superproject instead.)
if [ -e "$tacky/.git" ]; then
    : "${ANOTHER_IM_TACKY_VERSION:=$(git -C "$tacky" describe --tags --long --always --dirty 2>/dev/null || echo unknown)}"
fi
: "${ANOTHER_IM_TACKY_VERSION:=unknown}"
export ANOTHER_IM_COMMIT ANOTHER_IM_TACKY_VERSION
# And for the Makefile's check-pins (tools/check-pins.sh), for the same
# reason: the nested libtacky's commit, the one this checkout pins, and
# whether a tracked file of it changed. Not for a backend from outside
# (ANOTHER_IM_TACKY), which check-pins leaves to its caller.
if [ -z "${ANOTHER_IM_TACKY-}" ] && [ -e "$tacky/.git" ]; then
    : "${ANOTHER_IM_TACKY_HEAD:=$(git -C "$tacky" rev-parse HEAD 2>/dev/null || true)}"
    : "${ANOTHER_IM_TACKY_PIN:=$(git -C "$checkout" rev-parse HEAD:libtacky 2>/dev/null || true)}"
    if [ -z "${ANOTHER_IM_TACKY_DIRTY-}" ] && changed=$(git -C "$tacky" status --porcelain --untracked-files=no 2>/dev/null); then
        ANOTHER_IM_TACKY_DIRTY=$([ -n "$changed" ] && echo 1 || echo 0)
    fi
    export ANOTHER_IM_TACKY_HEAD ANOTHER_IM_TACKY_PIN
    [ -z "${ANOTHER_IM_TACKY_DIRTY-}" ] || export ANOTHER_IM_TACKY_DIRTY
fi

env_args=()
for name in $(compgen -e); do
    case $name in
        ANOTHER_IM_RUN_MOUNTS|ANOTHER_IM_RUN_ARGS|ANOTHER_IM_TACKY) ;;
        SOURCE_DATE_EPOCH|JOBS|WEBRTC_*|ANOTHER_QT_*|ANOTHER_IM_*|SMOKE_*|BENCH_*) env_args+=(-e "$name") ;;
        # The Windows build's signing (docker/windows-sign.sh), by name: the
        # values stay out of the engine's command line.
        AZURE_TRUSTED_SIGNING_*|AZURE_ACCESS_TOKEN|AZURE_TENANT_ID|AZURE_CLIENT_ID|AZURE_CLIENT_SECRET|SIGNPATH_*) env_args+=(-e "$name") ;;
    esac
done

mount_args=()
for m in ${ANOTHER_IM_RUN_MOUNTS-}; do mount_args+=(-v "$m"); done
run_args=()
for a in ${ANOTHER_IM_RUN_ARGS-}; do run_args+=("$a"); done
if [ "$profile" = emulator ] && [ -e /dev/kvm ]; then
    run_args+=(--device /dev/kvm)
fi

# `make web-serve` in here listens inside the container, where the host
# cannot reach it: publish its port on the host's loopback only (reach it
# from elsewhere through an ssh tunnel; a browser treats only localhost and
# https as a secure context anyway) and have the server bind every interface
# in here. SERVE_PORT=<n> on the make line or in the environment picks the port.
# ANOTHER_IM_PUBLISH_BIND is the host address they are published on
# (127.0.0.1, the loopback, unless set).
publish_bind=${ANOTHER_IM_PUBLISH_BIND:-127.0.0.1}
serve_port=
for a in "$@"; do
    case $a in
        web-serve|serve) serve_port=${serve_port:-${SERVE_PORT:-8000}} ;;
        SERVE_PORT=*) serve_port=${a#SERVE_PORT=} ;;
    esac
done
if [ -n "$serve_port" ] && printf '%s\n' "$@" | grep -qx 'web-serve\|serve'; then
    run_args+=(-p "$publish_bind:$serve_port:$serve_port" -e SERVE_HOST=0.0.0.0)
fi
# The same for `make dev` (vite, DEVPORT, 5173): the Makefile binds every
# interface when ANOTHERIM_IN_CONTAINER says it is in here.
dev_port=
for a in "$@"; do
    case $a in
        dev) dev_port=${dev_port:-${DEVPORT:-5173}} ;;
        DEVPORT=*) dev_port=${a#DEVPORT=} ;;
    esac
done
if [ -n "$dev_port" ] && printf '%s\n' "$@" | grep -qx dev; then
    run_args+=(-p "$publish_bind:$dev_port:$dev_port")
fi
# `make app` and `make app-release` open the desktop shell's window: the
# host's display (Wayland, else X11), its session bus (notifications, the
# tray) and its GPU are handed in, and the app keeps its data under
# build/app-home rather than in the container's throwaway HOME, apart from
# an installed copy's.
gui=
for a in "$@"; do
    case $a in app|app-release) gui=1 ;; esac
done
if [ -n "$gui" ]; then
    # The runtime directory is the container's own, empty, with only the
    # sockets the window needs bound into it (the display, the session bus,
    # the sound server): the host's has every other service's socket too,
    # podman's and the keyring's among them.
    rt=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}
    if [ "$engine_kind" = podman ]; then
        run_args+=(--tmpfs "$rt:rw,mode=0700,U")
    else
        run_args+=(--tmpfs "$rt:rw,mode=1777")
    fi
    run_args+=(-e "XDG_RUNTIME_DIR=$rt")
    for sock in "${WAYLAND_DISPLAY:-}" bus pipewire-0 pulse/native; do
        [ -n "$sock" ] || continue
        case $sock in /*) src=$sock ;; *) src=$rt/$sock ;; esac
        [ -S "$src" ] && run_args+=(-v "$src:$src")
    done
    [ -n "${WAYLAND_DISPLAY-}" ] && run_args+=(-e WAYLAND_DISPLAY)
    if [ -n "${DISPLAY-}" ]; then
        run_args+=(-e DISPLAY -v /tmp/.X11-unix:/tmp/.X11-unix:ro)
        if [ -n "${XAUTHORITY-}" ] && [ -f "$XAUTHORITY" ]; then
            run_args+=(-v "$XAUTHORITY:/tmp/.Xauthority:ro" -e XAUTHORITY=/tmp/.Xauthority)
        fi
    fi
    [ -n "${DBUS_SESSION_BUS_ADDRESS-}" ] && run_args+=(-e DBUS_SESSION_BUS_ADDRESS)
    [ -e /dev/dri ] && run_args+=(--device /dev/dri)
    run_args+=(-e XDG_DATA_HOME=/src/build/app-home/data \
               -e XDG_CONFIG_HOME=/src/build/app-home/config \
               -e XDG_CACHE_HOME=/src/build/app-home/cache)
fi

tty_flags=()
if [ -t 0 ] && [ -t 1 ]; then tty_flags=(-t -i); fi

# As the invoking user, so nothing lands owned by anyone else: rootless
# podman maps that user in (keep-id); rootful docker or podman runs as the
# uid outright; rootless docker already maps its container root to the
# invoking user, where a --user would land files on a subordinate uid.
user_args=(--user "$(id -u):$(id -g)")
if [ "$engine_kind" = podman ]; then
    if [ "$("$engine" info --format '{{.Host.Security.Rootless}}' 2>/dev/null)" = true ]; then
        user_args=(--userns=keep-id "${user_args[@]}")
    fi
elif "$engine" info --format '{{println .SecurityOptions}}' 2>/dev/null | grep -q rootless; then
    user_args=()
fi

# --init: an interrupted make as PID 1 ignores the signal it re-raises and
# never exits; tini as PID 1 forwards it and reaps. --pids-limit=-1: the
# engine's default cap (2048 tasks under podman) is a dozen WebKitGTK
# windows' threads, and the WebKit smoke runs one per core
# (tools/smoke-webkit.py, SMOKE_JOBS); a cargo build at full -j comes near it too.
# --shm-size: broadway's and WebKit's window buffers live in /dev/shm, and
# the default 64 MB holds a few windows: past it a worker dies of SIGBUS.
exec "$engine" run --rm --init --pids-limit=-1 --shm-size=4g --platform "$platform" "${tty_flags[@]}" \
    "${user_args[@]}" \
    -e HOME=/tmp \
    -e ANOTHERIM_IN_CONTAINER=1 \
    -e "ANOTHERIM_HOST_ENGINE=$engine_path" \
    -e "ANOTHERIM_HOST_ENGINE_KIND=$engine_kind" \
    -e CARGO_HOME=/src/build/.cargo \
    -e CCACHE_DIR=/src/build/.ccache \
    -e npm_config_cache=/src/build/.npm \
    -e GRADLE_USER_HOME=/src/build/.gradle \
    "${env_args[@]}" \
    ${tacky_args[@]+"${tacky_args[@]}"} \
    ${run_args[@]+"${run_args[@]}"} \
    -v "$checkout:/src" \
    ${mount_args[@]+"${mount_args[@]}"} \
    -w /src \
    "$image" "$@"
