#!/usr/bin/env bash
# tools/e2e-web-megolm/run.sh -- megolm/0 between two real accounts, end to
# end: juliet and romeo, each the web build (dist/web: the UI and the wasm
# libtacky, its own Megolm device) in its own browser context of one
# headless Chromium, against libtacky's ejabberd rig
# (tests/servers/with_ejabberd.sh). two.mjs drives both pages through the
# app's own views where it can (the padlock's selector, the Encryption
# window, the emoji verification sheet) and the page's store and backend
# where no view is needed (sign-in, roster, room creation), and prints one
# line per step: passed, failed (with what it saw) or not exercised.
#
#   tools/e2e-web-megolm/run.sh            (after `make web`)
#
#   ME_LIBTACKY  the libtacky tree whose rig runs (default: the nested libtacky/)
#   ME_BASE      port base (default 56000): +222 c2s, +280 HTTP, +443 the
#                wss endpoint and uploads, +347 the component
#   ME_STATE     where the logs and screenshots go (default build/me-e2e)
#   ME_CORS=1    keep the browser's web security on (the rig's upload service
#                sends no CORS headers, so the files' PUT and GET then fail)
#   ME_UPLOAD_HOST  the host the upload slots name (default example.local, the
#                domain, which the browser maps to the loopback): the account's
#                own server, where an automatic download (a received picture's
#                preview) may go; 127.0.0.1 is none
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
js=$(cd "$here/../.." && pwd)
lt=$(cd "${ME_LIBTACKY:-$js/libtacky}" && pwd)
base="${ME_BASE:-56000}"
state="${ME_STATE:-$js/build/me-e2e}"
[ -f "$js/dist/web/index.html" ] || { echo "run.sh: no dist/web (make web)" >&2; exit 2; }
rm -rf "$state" && mkdir -p "$state"
export XMPP_PORT=$((base + 222)) XMPP_HTTP_PORT=$((base + 280)) XMPP_COMPONENT_PORT=$((base + 347))
export XMPP_UPLOAD_PORT=$((base + 443)) XMPP_USERS="juliet:julietpass romeo:romeopass test:testpass"
export XMPP_UPLOAD_HOST="${ME_UPLOAD_HOST:-example.local}"
(
  cd "$lt"
  tests/servers/with_ejabberd.sh bash -c ': > "$0/rig.up"; while [ ! -f "$0/done" ]; do sleep 1; done' "$state"
) > "$state/rig.out" 2>&1 &
rig=$!
trap ': > "$state/done"; wait $rig 2>/dev/null || true' EXIT
for _ in $(seq 1 600); do
  [ -f "$state/rig.up" ] && break
  kill -0 $rig 2>/dev/null || { echo "run.sh: the rig ended before it was up:"; tail -40 "$state/rig.out"; exit 1; }
  sleep 1
done
[ -f "$state/rig.up" ] || { echo "run.sh: the rig never came up"; exit 1; }
echo ">>> rig up on $base; the browsers"
rc=0
ANOTHER_IM_RUN_ARGS="--network host -e ME_CORS=${ME_CORS:-0} -e ME_UPLOAD_HOST=$XMPP_UPLOAD_HOST" "$js/docker/run.sh" \
    node --experimental-websocket tools/e2e-web-megolm/two.mjs dist/web "${state#$js/}" "wss://127.0.0.1:$XMPP_UPLOAD_PORT/ws" || rc=$?
echo ">>> two.mjs exit $rc; logs in $state"
exit $rc
