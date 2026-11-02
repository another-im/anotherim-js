#!/usr/bin/env bash
# Two mock builds timed turn about under the same catch-up modes in WebKitGTK
# (tools/bench-catchup-webkit.py), so a shared, loaded machine's swings fall
# on both alike; each build's median and range per mode at the end.
#
#   docker/run.sh bash tools/perf/ab-catchup.sh build/ui-mock-base build/ui-mock [rounds]
#   BENCH_MODES=archive,live,live+spread BENCH_CHATS=200 (the defaults here)
set -euo pipefail
a=$1 b=$2 rounds=${3:-5}
export BENCH_MODES=${BENCH_MODES:-archive,live,live+spread} BENCH_CHATS=${BENCH_CHATS:-200} BENCH_REPS=1 BENCH_TRACE=0
out=$(mktemp)
for ((i = 1; i <= rounds; i++)); do
    for root in "$a" "$b"; do
        python3 tools/bench-catchup-webkit.py "$root" 2>/dev/null | grep '^bench-catchup [^ ]*:' | sed "s|^|$root |" | tee -a "$out"
    done
done
python3 - "$out" <<'PY'
import re, sys, collections
runs = collections.defaultdict(list)
for line in open(sys.argv[1]):
    root, _, mode, rest = line.split(' ', 3)
    m = re.search(r'busy (\d+) ms during \+ (\d+) ms after.*longest task ([\d.]+) ms.*CPU (\d+) ms', rest)
    if m:
        runs[(mode.rstrip(':'), root)].append((int(m[1]) + int(m[2]), int(m[4]), float(m[3])))
med = lambda xs: sorted(xs)[len(xs) // 2]
for (mode, root), rs in sorted(runs.items()):
    cols = list(zip(*rs))
    f = lambda xs: f'{med(xs):.0f} ({min(xs):.0f}..{max(xs):.0f})'
    print(f'ab {mode} {root} x{len(rs)}: main thread busy {f(cols[0])} ms, web process CPU {f(cols[1])} ms, longest task {f(cols[2])} ms')
PY
rm -f "$out"
