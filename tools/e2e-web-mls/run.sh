#!/usr/bin/env bash
# tools/e2e-web-mls/run.sh -- the web build making and using MLS channels in
# MUX rooms, end to end on real servers, the app's own flow: juliet in the
# web client (dist/web: the UI and the wasm libtacky) in a headless
# Chromium creates rooms and channels through the app's dialogs, opens them
# from the chat list, the lobby's Channels panel and the room page, and
# writes; romeo (and juliet's second device, when a scenario asks for it)
# on libtacky's native client read what she wrote. Every scenario asserts
# the creator can send in the new channel and sees her own line WITHOUT a
# reload, and records what the UI drew meanwhile (the MLS composer gate,
# the room gate, "not joined" dimming, the row's room_state) beside what
# libtacky's channel_status said.
#
# The rig is libtacky's ejabberd rig (tests/servers/with_ejabberd.sh, with
# the OMEMO bot as every chain has it) with the MUX component: the released
# image (WM_MUX=image, the default: dev.another.im/another-im/mux:0.1.2, or
# WM_MUX_IMAGE) or a mux checkout run from source on this libtacky
# (WM_MUX=/path/to/mux). inside.sh runs the native side in libtacky's build
# image; browser.mjs runs juliet in this client's web image (chromium). The
# halves meet through files in WM_STATE: browser.mjs asks native.tcl to do
# things (web.cmd.N -> native.res.N).
#
#   tools/e2e-web-mls/run.sh              (after `make web` and libtacky's `make floor`)
#
#   WM_LIBTACKY  the libtacky tree, built (default: the nested libtacky/)
#   WM_MUX       image (default) or a mux checkout
#   WM_BASE      port base (default: random 50000..58999): +222 c2s,
#                +280 HTTP, +347 the component, +443 the wss endpoint
#   WM_STATE     the hand-over directory (default build/wm-e2e/state);
#                browser.log, libtacky-web.log, mux.log, shots end up there
#   WM_ONLY      a space-separated list of scenario names to run (default all)
#   WM_DELAY     ms each chunk of the browser's XMPP link waits, both ways,
#                in the slow-link scenarios (default 400)
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
js=$(cd "$here/../.." && pwd)
lt=$(cd "${WM_LIBTACKY:-$js/libtacky}" && pwd)
muxsel="${WM_MUX:-image}"
base="${WM_BASE:-$((50000 + RANDOM % 9000))}"
state="${WM_STATE:-$js/build/wm-e2e/state}"
[ -f "$js/dist/web/index.html" ] || { echo "run.sh: no dist/web (make web)" >&2; exit 2; }
[ -d "$lt/_build/ext/mls" ] || { echo "run.sh: $lt is not built (libtacky's make floor)" >&2; exit 2; }
rm -rf "$state" && mkdir -p "$state"
web="$js/build/wm-e2e/web"
rm -rf "$web" && mkdir -p "$(dirname "$web")" && cp -a "$js/dist/web" "$web"
rm -f "$web/index.html.gz"
export XMPP_PORT=$((base + 222)) XMPP_HTTP_PORT=$((base + 280)) XMPP_COMPONENT_PORT=$((base + 347))
export XMPP_UPLOAD_PORT=$((base + 443)) XMPP_COMPONENT_DOMAIN=mux.example.local
export WM_STATE="$state" WM_HERE="$here" WM_LT="$lt"
if [ "$muxsel" = image ]; then
  export WM_MUX_IMAGE="${WM_MUX_IMAGE:-dev.another.im/another-im/mux:0.1.2}" WM_MUX_SRC=""
else
  WM_MUX_SRC=$(cd "$muxsel" && pwd)
  export WM_MUX_SRC WM_MUX_IMAGE=""
fi
echo ">>> rig on base $base, mux ${WM_MUX_IMAGE:-$WM_MUX_SRC}, state $state"
(
  cd "$lt"
  tests/servers/with_ejabberd.sh tests/servers/omemo-bot/with_bot.sh "$here/rig.sh"
) > "$state/rig.out" 2>&1 &
rig=$!
for _ in $(seq 1 900); do
  [ -f "$state/rig.up" ] && break
  kill -0 $rig 2>/dev/null || { echo "run.sh: the rig ended before it was up:"; tail -40 "$state/rig.out"; exit 1; }
  sleep 1
done
[ -f "$state/rig.up" ] || { echo "run.sh: the rig never came up"; kill $rig; exit 1; }
echo ">>> rig up; the browser"
brc=0
ANOTHER_IM_RUN_ARGS="--network host -e WM_ONLY -e WM_DELAY" "$js/docker/run.sh" node --experimental-websocket tools/e2e-web-mls/browser.mjs \
    "${web#$js/}" "${state#$js/}" "127.0.0.1:$XMPP_UPLOAD_PORT" || brc=$?
: > "$state/web.done"
wait $rig || rrc=$?
rrc=${rrc:-0}
grep -E "^(====|    (native|web)|native\.tcl|Tests ended|.*Total)" "$state/rig.out" || true
echo ">>> results:"
cat "$state/results.txt" 2>/dev/null || true
echo ">>> browser exit $brc, rig exit $rrc; logs in $state"
[ "$brc" = 0 ] && [ "$rrc" = 0 ]
