#!/usr/bin/env bash
# inside.sh -- in libtacky's build image on the host's network (cwd /src: the
# libtacky tree): native.tcl, as libtacky's integration runner runs a suite.
set -uo pipefail
: > "${FP_STATE:?}/rig.up"
tclsh9.0 tests/run.tcl -v -integration "${FP_SUITE:?}"
