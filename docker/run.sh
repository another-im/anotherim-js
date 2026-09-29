#!/usr/bin/env bash
# Run a command inside this client's build image.
#
#   docker/run.sh <command...>          # e.g. docker/run.sh make test-ui
#   make docker-build                   # docker/run.sh docker/in-image.sh
#   make docker-shell                   # docker/run.sh bash
#
# The image is docker/web.Dockerfile, built as another-im-web-build:web and
# labelled with the Dockerfile's checksum, so it is rebuilt when (and only
# when) that file changes. The tag is this client's own: the workspace's
# another-im-build:* tags are shared by every tree on the machine and a
# different Dockerfile behind one of them rebuilds it on every call.
#
# THIS CHECKOUT ALONE is bind-mounted at /src. The backend is the nested
# submodule tacky/, and a clone's submodule git directories live inside its
# own .git/modules, so nothing outside the checkout is needed. (A checkout
# that is itself a submodule of a superproject has its git directory outside;
# git inside the container then cannot see it, which is why the host's commit
# time is handed in as SOURCE_DATE_EPOCH, and why the submodules are
# initialised on this side, `make tacky-media`, before the container runs.)
#
# The container runs as the invoking user (podman rootless: keep-id), with
# HOME=/tmp and the caches under build/ -- cargo's registry, npm's, ccache --
# so a second run is incremental. ANOTHER_IM_*, ANOTHER_QT_* and
# SOURCE_DATE_EPOCH, JOBS and WEBRTC_* are passed through; ANOTHER_IM_RUN_MOUNTS adds volumes
# (`src:dst[:opts]`, space-separated) and ANOTHER_IM_RUN_ARGS engine options.
# CONTAINER_ENGINE picks docker or podman (the first on PATH otherwise).
set -euo pipefail

if [ "$#" -lt 1 ]; then
    echo "usage: docker/run.sh <command...>" >&2
    exit 2
fi

here=$(cd "$(dirname "$0")" && pwd)
checkout=$(cd "$here/.." && pwd)
dockerfile=$here/web.Dockerfile
image=another-im-web-build:web

if [ ! -e "$checkout/tacky/embed/tacky.h" ]; then
    echo "docker/run.sh: the backend is not checked out at $checkout/tacky" >&2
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

want=$(sha256sum "$dockerfile" | cut -d' ' -f1)
have=$($engine image inspect -f '{{index .Config.Labels "another_im_web.dockerfile"}}' \
    "$image" 2>/dev/null || true)
if [ "$want" != "$have" ]; then
    DOCKER_BUILDKIT=1 $engine build -t "$image" \
        --label "another_im_web.dockerfile=$want" -f "$dockerfile" "$here" >&2
fi

: "${SOURCE_DATE_EPOCH:=$(git -C "$checkout" log -1 --format=%ct 2>/dev/null || echo 0)}"
export SOURCE_DATE_EPOCH

env_args=()
for name in $(compgen -e); do
    case $name in
        ANOTHER_IM_RUN_MOUNTS|ANOTHER_IM_RUN_ARGS) ;;
        SOURCE_DATE_EPOCH|JOBS|WEBRTC_*|ANOTHER_QT_*|ANOTHER_IM_*) env_args+=(-e "$name") ;;
    esac
done

mount_args=()
for m in ${ANOTHER_IM_RUN_MOUNTS-}; do mount_args+=(-v "$m"); done
run_args=()
for a in ${ANOTHER_IM_RUN_ARGS-}; do run_args+=("$a"); done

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
    "${env_args[@]}" \
    ${run_args[@]+"${run_args[@]}"} \
    -v "$checkout:/src" \
    ${mount_args[@]+"${mount_args[@]}"} \
    -w /src \
    "$image" "$@"
