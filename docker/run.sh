#!/usr/bin/env bash
# Run a command inside one of this client's build images.
#
#   docker/run.sh [web|android|windows|flatpak] <command...>   # e.g. docker/run.sh make test-ui
#   make docker-build                   # docker/run.sh docker/in-image.sh
#   make docker-android                 # docker/run.sh android docker/in-image-android.sh
#   make docker-windows                 # docker/run.sh windows docker/in-image-windows.sh
#   make bundle-flatpak                 # docker/run.sh flatpak docker/flatpak.sh
#   make docker-shell                   # docker/run.sh bash (PROFILE=android|windows likewise)
#
# Three profiles, one Dockerfile each: `web` (the default: docker/web.Dockerfile,
# the backend, the browser client and the AppImage), `android`
# (docker/android.Dockerfile, derived from the web image: the NDK, the SDK,
# a JDK and Rust's Android targets, for the apk) and `windows`
# (docker/windows.Dockerfile, derived from the backend's own
# docker/windows.Dockerfile, built here first as windows-base: MinGW-w64,
# Rust's windows-gnu std, node, makensis and the tauri CLI, for the
# installer). A fourth, `flatpak` (docker/flatpak.Dockerfile, on its own:
# flatpak and flatpak-builder, the GNOME sdk installed at run time under
# build/.flatpak by docker/flatpak.sh), builds the Flatpak. The first
# argument names the profile when it is one of the four. Each image is built as anotherim-web-build:<profile> and labelled
# with its Dockerfile's checksum (a derived one with both), so it is
# rebuilt when (and only when) those files change. The tags are this
# client's own: the workspace's another-im-build:* tags are shared by every
# tree on the machine and a different Dockerfile behind one of them rebuilds
# it on every call.
#
# THIS CHECKOUT ALONE is bind-mounted at /src. The backend is the nested
# submodule libtacky/, and a clone's submodule git directories live inside its
# own .git/modules, so nothing outside the checkout is needed. (A checkout
# that is itself a submodule of a superproject has its git directory outside;
# git inside the container then cannot see it, which is why the host's commit
# time is handed in as SOURCE_DATE_EPOCH, and why the submodules are
# initialised on this side, `make tacky-media`, before the container runs.)
# ANOTHER_IM_TACKY=<dir> names a backend checkout outside this one instead --
# a sibling ../libtacky, as the Makefile's Windows targets pass it -- which
# is mounted at /libtacky with TACKY_ROOT=/libtacky, the nested libtacky/ then
# neither needed nor read.
#
# The container runs as the invoking user (podman rootless: keep-id), with
# HOME=/tmp and the caches under build/ -- cargo's registry, npm's, ccache --
# and gradle's (GRADLE_USER_HOME: the wrapper's distribution and the
# AndroidX dependencies), so a second run is incremental. ANOTHER_IM_*, ANOTHER_QT_* and
# SOURCE_DATE_EPOCH, JOBS and WEBRTC_* are passed through; ANOTHER_IM_RUN_MOUNTS adds volumes
# (`src:dst[:opts]`, space-separated) and ANOTHER_IM_RUN_ARGS engine options.
# CONTAINER_ENGINE picks docker or podman (the first on PATH otherwise).
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
checkout=$(cd "$here/.." && pwd)

profile=web
case ${1-} in
    web|android|windows|flatpak) profile=$1; shift ;;
esac
if [ "$#" -lt 1 ]; then
    echo "usage: docker/run.sh [web|android|windows|flatpak] <command...>" >&2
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
    echo "docker/run.sh: the backend is not checked out at $checkout/libtacky" >&2
    echo "    git -C $checkout submodule update --init --recursive" >&2
    exit 1
fi

engine=${CONTAINER_ENGINE-}
if [ -z "$engine" ]; then
    for e in docker podman; do
        if command -v "$e" >/dev/null 2>&1; then engine=$e; break; fi
    done
fi
[ -n "$engine" ] && command -v "$engine" >/dev/null 2>&1 || {
    echo "docker/run.sh: no container engine (docker or podman) on PATH" >&2
    exit 1
}

# ensure_image <profile> <checksum> [build args...]: build anotherim-web-build:<profile>
# from docker/<profile>.Dockerfile unless the label says it already is.
# DOCKERFILE=<path> builds from another file (the windows base: the backend's).
ensure_image() {
    local p=$1 sum=$2; shift 2
    local img=anotherim-web-build:$p have file=${DOCKERFILE:-$here/$p.Dockerfile}
    have=$($engine image inspect -f '{{index .Config.Labels "another_im_web.dockerfile"}}' \
        "$img" 2>/dev/null || true)
    if [ "$sum" != "$have" ]; then
        DOCKER_BUILDKIT=1 $engine build -t "$img" "$@" \
            --label "another_im_web.dockerfile=$sum" -f "$file" "$(dirname "$file")" >&2
    fi
}
if [ "$profile" = windows ]; then
    base_file=$tacky/docker/windows.Dockerfile
    [ -f "$base_file" ] || { echo "docker/run.sh: $base_file is missing (the backend is older than its Windows image)" >&2; exit 1; }
    base_sum=$(sha256sum "$base_file" | cut -d' ' -f1)
    DOCKERFILE=$base_file ensure_image windows-base "$base_sum"
    windows_sum=$(cat "$base_file" "$here/windows.Dockerfile" | sha256sum | cut -d' ' -f1)
    ensure_image windows "$windows_sum" --build-arg BASE=anotherim-web-build:windows-base
    image=anotherim-web-build:windows
elif [ "$profile" = flatpak ]; then
    ensure_image flatpak "$(sha256sum "$here/flatpak.Dockerfile" | cut -d' ' -f1)"
    image=anotherim-web-build:flatpak
else
    web_sum=$(sha256sum "$here/web.Dockerfile" | cut -d' ' -f1)
    ensure_image web "$web_sum"
    image=anotherim-web-build:web
fi
if [ "$profile" = android ]; then
    android_sum=$(cat "$here/web.Dockerfile" "$here/android.Dockerfile" | sha256sum | cut -d' ' -f1)
    ensure_image android "$android_sum" --build-arg BASE=anotherim-web-build:web
    image=anotherim-web-build:android
fi

: "${SOURCE_DATE_EPOCH:=$(git -C "$checkout" log -1 --format=%ct 2>/dev/null || echo 0)}"
export SOURCE_DATE_EPOCH

env_args=()
for name in $(compgen -e); do
    case $name in
        ANOTHER_IM_RUN_MOUNTS|ANOTHER_IM_RUN_ARGS|ANOTHER_IM_TACKY) ;;
        SOURCE_DATE_EPOCH|JOBS|WEBRTC_*|ANOTHER_QT_*|ANOTHER_IM_*) env_args+=(-e "$name") ;;
    esac
done

mount_args=()
for m in ${ANOTHER_IM_RUN_MOUNTS-}; do mount_args+=(-v "$m"); done
run_args=()
for a in ${ANOTHER_IM_RUN_ARGS-}; do run_args+=("$a"); done

# `make web-serve` in here listens inside the container, where the host
# cannot reach it: publish its port on the host's loopback only (reach it
# from elsewhere through an ssh tunnel; a browser treats only localhost and
# https as a secure context anyway) and have the server bind every interface
# in here. WEBPORT=<n> on the make line or in the environment picks the port.
serve_port=
for a in "$@"; do
    case $a in
        web-serve) serve_port=${serve_port:-${WEBPORT:-8000}} ;;
        WEBPORT=*) serve_port=${a#WEBPORT=} ;;
    esac
done
if [ -n "$serve_port" ] && printf '%s\n' "$@" | grep -qx web-serve; then
    run_args+=(-p "127.0.0.1:$serve_port:$serve_port" -e WEBHOST=0.0.0.0)
fi

tty_flags=()
if [ -t 0 ] && [ -t 1 ]; then tty_flags=(-t -i); fi

user_args=(--user "$(id -u):$(id -g)")
if [ "$engine" = podman ] && \
   [ "$($engine info --format '{{.Host.Security.Rootless}}' 2>/dev/null)" = true ]; then
    user_args=(--userns=keep-id "${user_args[@]}")
fi

# --init: an interrupted make as PID 1 ignores the signal it re-raises and
# never exits; tini as PID 1 forwards it and reaps.
exec $engine run --rm --init "${tty_flags[@]}" \
    "${user_args[@]}" \
    -e HOME=/tmp \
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
