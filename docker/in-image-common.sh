# What every docker/in-image*.sh starts with, sourced: the checkout at /src,
# a fixed time zone and locale, SOURCE_DATE_EPOCH (0 unless the host's commit
# time was handed in) and JOBS (every core unless given), both exported for
# the makes below, and `step` for the log's headings.
cd /src

export TZ=UTC LC_ALL=C.UTF-8
: "${SOURCE_DATE_EPOCH:=0}"
export SOURCE_DATE_EPOCH
: "${JOBS:=$(nproc)}"
export JOBS
echo "==> SOURCE_DATE_EPOCH=$SOURCE_DATE_EPOCH JOBS=$JOBS"

step() { echo; echo "==> $*"; }
