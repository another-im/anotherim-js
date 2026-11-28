#!/usr/bin/env bash
# tools/perf/first-picture/run.sh -- how long the first load of a picture
# takes on a real path: libtacky's ejabberd rig (XEP-0363 upload on its
# https listener, the OMEMO bot chain as every rig has it), two senders on
# libtacky's native client sending twenty pictures each (make-pictures.py:
# 12 MP JPEGs, large PNGs, phone shots, small ones; every other one under
# OMEMO, half with a thumbnail), juliet in the web build (dist/web, the wasm
# libtacky) in a headless Chromium. browser.mjs says what is measured.
#
#   tools/perf/first-picture/run.sh        (after `make web` and libtacky's `make floor`)
#
#   FP_LIBTACKY  the libtacky tree, built (default: the nested libtacky/);
#                its ejabberd rig must know XMPP_UPLOAD_HOST and
#                XMPP_UPLOAD_URL_PORT (libtacky dd211649, 2026-11-28)
#   FP_BASE      port base (default: random 50000..58999): +222 c2s, +280
#                HTTP, +347 the component, +443 upload and wss
#   FP_STATE     results and logs (default build/fp/state)
#   FP_PICS      the pictures (default build/fp-pics, made here with the
#                host's python3 + Pillow when missing)
#   FP_ONLY      scenarios to run (cold live restart; default all)
#   FP_DELAY     ms each chunk of the browser's XMPP link waits (default 0)
#   FP_RATE      the downlink the pictures come over, bytes a second
#                (default 2500000: 20 Mbit/s; 0: straight to the server)
#   FP_LATENCY   ms each way on that link (default 20)
#   FP_WEB       the web build to run (default dist/web)
#   FP_BIN       the desktop binaries' directory, under the checkout
#                (default src-tauri/target/release)
#   FP_CLIENT    web (default: browser.mjs) or desktop (desktop.py: the
#                release app, src-tauri/target/release/anotherim, and the
#                fp_account example beside it, both built first:
#                cargo build --release --features desktop --bin anotherim --example fp_account)
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
js=$(cd "$here/../../.." && pwd)
lt=$(cd "${FP_LIBTACKY:-$js/libtacky}" && pwd)
base="${FP_BASE:-$((50000 + RANDOM % 9000))}"
state="${FP_STATE:-$js/build/fp/state}"
pics="${FP_PICS:-$js/build/fp-pics}"
dist="${FP_WEB:-$js/dist/web}"
[ "${FP_CLIENT:-web}" = desktop ] || [ -f "$dist/index.html" ] || { echo "run.sh: no $dist (make web)" >&2; exit 2; }
[ -d "$lt/_build/ext" ] || { echo "run.sh: $lt is not built (libtacky's make floor)" >&2; exit 2; }
[ -f "$pics/manifest.tsv" ] || python3 "$here/make-pictures.py" "$pics"
pics=$(cd "$pics" && pwd)
rm -rf "$state" && mkdir -p "$state"
web="$js/build/fp/web"
if [ "${FP_CLIENT:-web}" != desktop ]; then
  rm -rf "$web" && mkdir -p "$(dirname "$web")" && cp -a "$dist" "$web"
  rm -f "$web/index.html.gz"
fi
export XMPP_PORT=$((base + 222)) XMPP_HTTP_PORT=$((base + 280)) XMPP_COMPONENT_PORT=$((base + 347))
export XMPP_UPLOAD_PORT=$((base + 443))
# The upload slots on the domain itself, as a real server's are (an
# automatic download beyond the account's server is public-only, and the
# loopback is no public address); every container resolves it to the loopback.
export XMPP_UPLOAD_HOST=example.local FP_HOSTS="--add-host example.local:127.0.0.1"
# The files come over a link of FP_RATE and FP_LATENCY (throttle.py), as
# from a server somewhere else: the slots name the relay's port.
rate="${FP_RATE-2500000}"
throttle=""
if [ "$rate" != 0 ]; then
  export XMPP_UPLOAD_URL_PORT=$((base + 444))
  throttle="fp-throttle-$base"
  ANOTHER_IM_RUN_ARGS="--network host --name $throttle" "$js/docker/run.sh" python3 tools/perf/first-picture/throttle.py \
      "$XMPP_UPLOAD_URL_PORT" "$XMPP_UPLOAD_PORT" "$rate" "${FP_LATENCY-20}" > "$state/throttle.out" 2>&1 &
  trap '[ -n "$throttle" ] && podman stop -t 2 "$throttle" >/dev/null 2>&1 || true' EXIT
fi
export FP_STATE="$state" FP_HERE="$here" FP_PICS="$pics"
echo ">>> rig on base $base, state $state, files at ${rate} B/s and ${FP_LATENCY-20} ms each way"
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
brc=0
if [ "${FP_CLIENT:-web}" = desktop ]; then
  echo ">>> rig up; the desktop app"
  rel="${FP_BIN:-src-tauri/target/release}"
  seed="$rel/fp_account"; [ -x "$js/$seed" ] || seed="$rel/examples/fp_account"
  ANOTHER_IM_RUN_ARGS="--network host $FP_HOSTS -e FP_ONLY -e FP_DEBUG_LEVEL -e FP_PICS=${pics#$js/}" "$js/docker/run.sh" python3 tools/perf/first-picture/desktop.py \
      "${state#$js/}" "$rel/anotherim" "$seed" "$XMPP_PORT" "/src/${state#$js/}/ca.crt" || brc=$?
else
  echo ">>> rig up; the browser"
  ANOTHER_IM_RUN_ARGS="--network host $FP_HOSTS -e FP_ONLY -e FP_DELAY" "$js/docker/run.sh" node --experimental-websocket tools/perf/first-picture/browser.mjs \
      "${web#$js/}" "${state#$js/}" "127.0.0.1:$XMPP_UPLOAD_PORT" || brc=$?
fi
: > "$state/web.done"
wait $rig || rrc=$?
rrc=${rrc:-0}
echo ">>> results:"
cat "$state/results.txt" 2>/dev/null || true
echo ">>> browser exit $brc, rig exit $rrc; logs in $state"
[ "$brc" = 0 ] && [ "$rrc" = 0 ]
