#!/usr/bin/env bash
# rig.sh -- run.sh's rig half on the host, inside with_ejabberd.sh's chain:
# inside.sh in libtacky's build image, the pictures and the state mounted.
set -euo pipefail
state="${FP_STATE:?}"
here="${FP_HERE:?}"
pics="${FP_PICS:?}"
# The rig's CA, for a client outside the chain (desktop.py's app).
[ -n "${SPOOF_SSL_CERT-}" ] && cp "$SPOOF_SSL_CERT" "$state/ca.crt"
LIBTACKY_RUN_ARGS="${FP_HOSTS-} -v $state:$state -v $here:$here:ro -v $pics:$pics:ro -e FP_STATE=$state -e FP_PICS=$pics -e FP_SUITE=$here/native.tcl" \
  tests/servers/in_image.sh bash "$here/inside.sh"
