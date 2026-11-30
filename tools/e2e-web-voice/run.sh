#!/usr/bin/env bash
# tools/e2e-web-voice/run.sh -- the web build in a MUX voice channel, end
# to end on real servers: juliet in the web client (dist/web, the wasm
# libtacky's LiveKit client driving the page's RTCPeerConnections) in a
# headless Chromium shares her screen with its sound; romeo on libtacky's
# native client (the webrtc backend, the desktop app's engine) hears her,
# watches the screen, hears its sound, and sees the stop and the leave.
# The channel is pairwise (frame E2EE): romeo's native sender records a
# 440 Hz tone, which juliet's page must decode; then, romeo muted, a second
# user in a second browser (peer.mjs, a 660 Hz microphone) joins and each
# browser must decode the other's (juliet's microphone is 880 Hz). Decoded
# means: the tone found in the received track's sound (its dominant
# frequency, its share of the power, its level) and the track's frames
# decrypted by that page's worker (its frame counts); probe.mjs.
#
# Negative controls, WS_NEG (the same checks must then FAIL for the
# affected senders, and the run passes only if they do):
#   WS_NEG=clear     romeo's frames and the second browser's microphone
#                    sent in the clear (their senders' transform off)
#   WS_NEG=wrongkey  romeo encrypts under a fresh key nobody was given
#
# The early-packets window (lane FX-D): both browsers handle each received
# audio track's ontrack WS_RACE ms late (default 2500, 0 off), so its
# packets flow before the app has seen the receiver (Chromium then ran no
# script transform set afterwards and played the frames undecrypted).
# Every listen, positive or negative, also fails on a leak: a track a sink
# hears (enabled, decoded, a level) with no frame of it decrypted
# (probe.mjs leaks); under WS_NEG=clear that is a clear sender heard in
# that window. WS_PATH=script: both browsers without Chromium's encoded
# streams (the RTCRtpScriptTransform path of Firefox and Safari).
#
# The chat mode, WS_CHAT=1 (lane VCJ, mux-voice-0 §12): the voice
# channel's chat instead of its media. romeo (native-chat.tcl) makes the
# room and is in the chat, never in the call; juliet (chat.mjs) joins the
# room as the room page does (the chat joined by itself), opens the chat
# from the lobby's button, reads and writes it out of the call (OMEMO both
# ways), sees its unread follow mentions, joins the call from the chat's
# header, puts the call's screen aside with Chat and chats on. No second
# browser, no tones.
#
# The rig is libtacky's ejabberd rig (tests/servers/with_ejabberd.sh, with
# the OMEMO bot as every chain has it) with the MUX component and its own
# livekit-server (mux's "in a box", the box's binary), all on the host's
# network; inside.sh runs there in libtacky's build image, native.tcl is
# romeo. browser.mjs runs juliet in this client's web image (chromium).
# The two meet through files in WS_STATE.
#
#   tools/e2e-web-voice/run.sh            (after `make web`)
#
#   WS_LIBTACKY  the libtacky tree, built (make libtacky with webrtc), whose
#                rig, client and image run the native side and the component
#                (default: the nested libtacky/); romeo's media is its
#                libtackymedia_webrtc.so (dist/, else _build/tacky-media/webrtc/)
#   WS_MUX      the MUX service's checkout (default ../mux); its
#                _build/e2e/box/livekit-server is used (mux's `make e2e`
#                makes it), else WS_BOX names one
#   WS_BASE      port base (default 55000): +222 c2s, +280 HTTP, +443 the
#                wss endpoint, +347 the component, +570.. LiveKit
#   WS_STATE     the hand-over directory (default build/ws-e2e/state);
#                browser.log, mux.log and the screenshots end up there
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
js=$(cd "$here/../.." && pwd)
lt=$(cd "${WS_LIBTACKY:-$js/libtacky}" && pwd)
mux=$(cd "${WS_MUX:-$js/../mux}" && pwd)
box=$(cd "${WS_BOX:-$mux/_build/e2e/box}" && pwd)
base="${WS_BASE:-55000}"
state="${WS_STATE:-$js/build/ws-e2e/state}"
[ -x "$box/livekit-server" ] || { echo "run.sh: no livekit-server in $box (mux's make e2e makes it, or WS_BOX)" >&2; exit 2; }
[ -f "$js/dist/web/index.html" ] || { echo "run.sh: no dist/web (make web)" >&2; exit 2; }
rm -rf "$state" && mkdir -p "$state"
# The page as built, but for its CSP's connect-src, which takes wss: only:
# the rig's SFU is plain ws: on the loopback (a deployment's is wss:).
web="$js/build/ws-e2e/web"
rm -rf "$web" && mkdir -p "$(dirname "$web")" && cp -a "$js/dist/web" "$web"
rm -f "$web/index.html.gz"
sed -i 's|connect-src '"'"'self'"'"' https: wss:|connect-src '"'"'self'"'"' https: wss: ws://127.0.0.1:*|' "$web/index.html"
grep -q "wss: ws://127.0.0.1:\*" "$web/index.html" || { echo "run.sh: the page's CSP was not widened for the rig" >&2; exit 2; }
# romeo's media: the build's webrtc backend (dist/, else where the build left it).
webrtc=/src/dist/libtackymedia_webrtc.so
[ -f "$lt/dist/libtackymedia_webrtc.so" ] || webrtc=/src/_build/tacky-media/webrtc/libtackymedia_webrtc.so
chat="${WS_CHAT:-}"
suite="$here/native.tcl"
[ "$chat" = 1 ] && suite="$here/native-chat.tcl"
export XMPP_PORT=$((base + 222)) XMPP_HTTP_PORT=$((base + 280)) XMPP_COMPONENT_PORT=$((base + 347))
export XMPP_UPLOAD_PORT=$((base + 443)) XMPP_COMPONENT_DOMAIN=mux.example.local
(
  cd "$lt"
  LIBTACKY_RUN_ARGS="-v $mux:$mux:ro -v $box:$box:ro -v $state:$state -v $here:$here:ro -e WS_MUX=$mux -e WS_BOX=$box -e WS_STATE=$state -e WS_BASE=$base -e WS_SUITE=$suite -e TACKY_WEBRTC_LIB=$webrtc -e TACKY_MEDIA_WEBRTC_TONE_AUDIO=440 -e WS_NEG=${WS_NEG:-}" \
    tests/servers/with_ejabberd.sh tests/servers/omemo-bot/with_bot.sh \
    tests/servers/in_image.sh bash "$here/inside.sh"
) > "$state/rig.out" 2>&1 &
rig=$!
for _ in $(seq 1 900); do
  [ -f "$state/rig.up" ] && break
  kill -0 $rig 2>/dev/null || { echo "run.sh: the rig ended before it was up:"; tail -40 "$state/rig.out"; exit 1; }
  sleep 1
done
[ -f "$state/rig.up" ] || { echo "run.sh: the rig never came up"; kill $rig; exit 1; }
echo ">>> rig up on $base; the browser"
brc=0
prc=0
if [ "$chat" = 1 ]; then
  ANOTHER_IM_SERVE_CONNECT='ws://127.0.0.1:*' ANOTHER_IM_RUN_ARGS="--network host" "$js/docker/run.sh" node --experimental-websocket tools/e2e-web-voice/chat.mjs \
      "${web#$js/}" "${state#$js/}" "wss://127.0.0.1:$XMPP_UPLOAD_PORT/ws" || brc=$?
  rrc=0
  wait $rig || rrc=$?
  grep -E "^(====|ws-chat|    (native|web)|native-chat\.tcl|Tests ended|.*Total)" "$state/rig.out" || true
  echo ">>> browser exit $brc, rig exit $rrc; logs in $state"
  [ "$brc" = 0 ] && [ "$rrc" = 0 ]
  exit
fi
# The second browser (peer.mjs, test@example.local) beside juliet's, in a
# container of its own: it joins when native.tcl says ready-for-peer.
ANOTHER_IM_SERVE_CONNECT='ws://127.0.0.1:*' ANOTHER_IM_RUN_ARGS="--network host" "$js/docker/run.sh" node --experimental-websocket tools/e2e-web-voice/peer.mjs \
    "${web#$js/}" "${state#$js/}" "wss://127.0.0.1:$XMPP_UPLOAD_PORT/ws" "${WS_NEG:-}" "${WS_RACE:-2500}" "${WS_PATH:-}" > "$state/peer.out" 2>&1 &
peer=$!
ANOTHER_IM_SERVE_CONNECT='ws://127.0.0.1:*' ANOTHER_IM_RUN_ARGS="--network host" "$js/docker/run.sh" node --experimental-websocket tools/e2e-web-voice/browser.mjs \
    "${web#$js/}" "${state#$js/}" "wss://127.0.0.1:$XMPP_UPLOAD_PORT/ws" "${WS_NEG:-}" "${WS_RACE:-2500}" "${WS_PATH:-}" || brc=$?
wait $peer || prc=$?
rrc=0
wait $rig || rrc=$?
grep -E "^(====|ws-web|    (native|web|juliet|romeo)|native\.tcl|Tests ended|.*Total)" "$state/rig.out" || true
echo ">>> browser exit $brc, second browser exit $prc, rig exit $rrc; logs in $state"
[ "$brc" = 0 ] && [ "$prc" = 0 ] && [ "$rrc" = 0 ]
