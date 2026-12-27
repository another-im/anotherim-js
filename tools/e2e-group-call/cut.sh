#!/bin/bash
# cut.sh WHO [SECONDS]: WHO's network is gone for SECONDS (every packet dropped, its interface stays up, as in a tunnel); what all three play is recorded from
# 10 s before to 70 s after: a mark a second for each voice. Then a whole measuring.
. "$(dirname "$0")/lib.sh"; w=$1; n=${2:-20}; c=$w; [ $w = bob ] && c=droid; T=$((n + 80)); pulse
for r in droid vera mona; do rec $r $T cut-$r & done; sleep 10; echo "$(date +%T) $w's network gone for $n s (mark 11 to $((10 + n)))"
podman exec b3g-$c sh -c "iptables -I INPUT ! -i lo -j DROP; iptables -I OUTPUT ! -o lo -j DROP; sleep $n; iptables -D INPUT ! -i lo -j DROP; iptables -D OUTPUT ! -o lo -j DROP"; echo "$(date +%T) back"; wait; hush
for r in droid vera mona; do echo "what $r played, a mark a second:"; podman exec b3g-vera python3 /kit/dark.py /run3/cut-$r.wav; done
