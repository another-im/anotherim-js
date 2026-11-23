#!/usr/bin/env bash
# inside.sh -- run.sh's rig half, in libtacky's build image on the host's
# network (cwd /src: the libtacky tree whose client romeo runs): the MUX
# component (from the mux checkout, its source on this libtacky) against
# the rig's component listener, with its own livekit-server ("MUX in a
# box", the box's binary), then native.tcl. As mux's tests/e2e/inside.sh
# does for its voice suites.
set -uo pipefail
mux="${WS_MUX:?}"
state="${WS_STATE:?}"
b="${WS_BASE:-55000}"
data=$(mktemp -d /tmp/ws-e2e-mux.XXXXXX)
log="$state/mux.log"
# The SFU's public address: the host's own, not the loopback (libwebrtc
# sends no media there).
taddr="$(ip -4 route get 192.0.2.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p')"
taddr="${taddr:-127.0.0.1}"
export COMPONENT_SECRET="$XMPP_COMPONENT_SECRET" MUX_LIVEKIT_BIN="$WS_BOX/livekit-server"
tclsh9.0 "$mux/component/main.tcl" -domain "$XMPP_COMPONENT_DOMAIN" -host 127.0.0.1 -port "$XMPP_COMPONENT_PORT" \
    -server example.local -data "$data" -log info -policy-create local -libtacky /src \
    -voice builtin -livekit-url "ws://127.0.0.1:$((b + 570))" -livekit-api "http://127.0.0.1:$((b + 570))" \
    -voice-tcp $((b + 571)) -voice-udp $((b + 572))-$((b + 590)) -voice-turn-udp $((b + 591)) \
    -turn off -public-ip "$taddr" >"$log" 2>&1 &
pid=$!
trap 'kill $pid 2>/dev/null; wait $pid 2>/dev/null' EXIT
for _ in $(seq 1 150); do
  grep -q 'connected as' "$log" && break
  kill -0 $pid 2>/dev/null || { echo "inside.sh: the component exited:"; cat "$log"; exit 1; }
  sleep 0.2
done
grep -q 'connected as' "$log" || { echo "inside.sh: the component never connected:"; cat "$log"; exit 1; }
lines=$(tclsh9.0 "$mux/component/main.tcl" export-secrets -data "$data" -out - -libtacky /src 2>/dev/null)
secret() { printf '%s\n' "$lines" | sed -n "s/.*\"name\":\"$1\",\"value\":\"\([^\"]*\)\".*/\1/p"; }
export E2E_LIVEKIT_API="http://127.0.0.1:$((b + 570))" E2E_LIVEKIT_KEY="$(secret livekit-key)" E2E_LIVEKIT_SECRET="$(secret livekit-secret)"
for _ in $(seq 1 50); do curl -fs "$E2E_LIVEKIT_API/" >/dev/null 2>&1 && break; sleep 0.2; done
echo ">>> mux connected as $XMPP_COMPONENT_DOMAIN, its livekit-server on $E2E_LIVEKIT_API (public $taddr)"
: > "$state/rig.up"
tclsh9.0 tests/run.tcl -v -integration "$WS_SUITE"
