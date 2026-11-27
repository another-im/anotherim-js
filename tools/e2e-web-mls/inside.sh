#!/usr/bin/env bash
# inside.sh -- in libtacky's build image on the host's network (cwd /src:
# the libtacky tree): the MUX component from a mux checkout (WM_MUX_SRC, on
# this libtacky) when one is named, then native.tcl.
set -uo pipefail
state="${WM_STATE:?}"
if [ -n "${WM_MUX_SRC-}" ]; then
  data=$(mktemp -d /tmp/wm-mux.XXXXXX)
  log="$state/mux.log"
  export COMPONENT_SECRET="$XMPP_COMPONENT_SECRET"
  tclsh9.0 "$WM_MUX_SRC/component/main.tcl" -domain "$XMPP_COMPONENT_DOMAIN" -host 127.0.0.1 -port "$XMPP_COMPONENT_PORT" \
      -server example.local -data "$data" -log debug -policy-create local -libtacky /src >"$log" 2>&1 &
  pid=$!
  trap 'kill $pid 2>/dev/null; wait $pid 2>/dev/null' EXIT
  for _ in $(seq 1 150); do
    grep -q 'connected as' "$log" && break
    kill -0 $pid 2>/dev/null || { echo "inside.sh: the component exited:"; cat "$log"; exit 1; }
    sleep 0.2
  done
  grep -q 'connected as' "$log" || { echo "inside.sh: the component never connected:"; cat "$log"; exit 1; }
  echo ">>> mux (source $WM_MUX_SRC) connected as $XMPP_COMPONENT_DOMAIN"
fi
: > "$state/rig.up"
tclsh9.0 tests/run.tcl -v -integration "$WM_SUITE"
