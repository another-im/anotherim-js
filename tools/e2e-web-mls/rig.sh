#!/usr/bin/env bash
# rig.sh -- run.sh's rig half on the host, inside with_ejabberd.sh's chain
# (its env: the ports, the component secret): the MUX component as the
# released image (WM_MUX_IMAGE), then inside.sh in libtacky's build image
# (which starts mux from source itself when WM_MUX_SRC names a checkout).
set -euo pipefail
state="${WM_STATE:?}"
here="${WM_HERE:?}"
name=""
if [ -n "${WM_MUX_IMAGE-}" ]; then
  name="wm-mux-$$"
  data=$(mktemp -d /tmp/wm-mux.XXXXXX); chmod 777 "$data"
  podman run -d --rm --name "$name" --network host -e COMPONENT_SECRET="$XMPP_COMPONENT_SECRET" \
    -v "$data:/var/lib/mux:Z" "$WM_MUX_IMAGE" -data /var/lib/mux -domain "$XMPP_COMPONENT_DOMAIN" \
    -host "${XMPP_CONNECT_HOST:-127.0.0.1}" -port "$XMPP_COMPONENT_PORT" -server "${XMPP_DOMAIN:-example.local}" \
    -log debug -policy-create local >/dev/null
  trap 'podman logs "$name" > "$state/mux.log" 2>&1 || true; podman stop -t 5 "$name" >/dev/null 2>&1 || true' EXIT
  up() { local l; l=$(podman logs "$name" 2>&1 || true); [[ "$l" == *"connected as"* ]]; }
  for _ in $(seq 1 60); do up && break; sleep 1; done
  up || { echo "mux never connected"; podman logs "$name"; exit 1; }
  echo ">>> mux (image $WM_MUX_IMAGE) connected as $XMPP_COMPONENT_DOMAIN"
fi
mounts="-v $state:$state -v $here:$here:ro -e WM_STATE=$state -e WM_SUITE=$here/native.tcl -e MUX_E2E=1"
[ -n "${WM_MUX_SRC-}" ] && mounts="$mounts -v $WM_MUX_SRC:$WM_MUX_SRC:ro -e WM_MUX_SRC=$WM_MUX_SRC"
LIBTACKY_RUN_ARGS="$mounts" tests/servers/in_image.sh bash "$here/inside.sh"
