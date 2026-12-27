#!/bin/bash
# slow.sh WHO [SECONDS] [AFTER]: WHO joins, and AFTER s later the app (bob) or the whole browser (vera) stands still for SECONDS, as a phone busy starting its media: longer than the delayed leave's 8 s.
. "$(dirname "$0")/lib.sh"; w=$1; n=${2:-12}; at=${3:-1.5}; T=$((n + 60)); gleave $w >/dev/null; sleep 5; since=$(date -u +%FT%TZ)
pulse; for r in droid vera mona; do rec $r $T slow-$r & done; sleep 3; echo "$(date +%T) join: $(gjoin $w)"
if [ $w = vera ]; then sleep $at; date -u +%T; podman exec b3g-vera pkill -STOP -f remote-debugging-port; podman exec b3g-vera pkill -STOP chrome; sleep $n; podman exec b3g-vera pkill -CONT chrome; date -u +%T; else dr adb shell "sleep $at; p=\$(pidof im.another.messenger); run-as im.another.messenger kill -STOP \$p; date +%T; sleep $n; run-as im.another.messenger kill -CONT \$p; date +%T"; fi; wait; hush
for r in droid vera mona; do echo "what $r played, a mark a second (the join near mark 4):"; podman exec b3g-vera python3 /kit/dark.py /run3/slow-$r.wav; done
podman logs --since "$since" rtc4-ejabberd-1 2>&1 | grep -E "RTC (fired|sent|delayed)" | grep -E "bob|vera" | cut -c1-90
