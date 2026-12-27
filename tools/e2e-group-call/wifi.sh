#!/usr/bin/env bash
# wifi.sh off|on [AFTER]: bob's phone goes from Wi-Fi to mobile data (off) or back (on) in the call; what the others hear of him, a mark a second, for AFTER s (100), whether
# libtacky was told of it, and how the call's session came back
. "$(dirname "$0")/lib.sh"; m=$1 aft=${2:-100}; [ $m = off ] && v=disable || v=enable; T=$((5 + aft)); pulse; sleep 2; dr js "($S.api.logSetLevel('info'),1)" >/dev/null
since=$(date -u +%FT%TZ); for r in vera mona; do rec $r $T wifi-$r & done; sleep 5; dr adb logcat -c; at=$(date +%s); dr adb shell svc wifi $v; wait; hush
mkdir -p "$A/run/loss"; k="$A/run/loss/$(date -d @$at +%H%M%S)-wifi-$m"; dr adb logcat -d > "$k.logcat"
{ echo "== bob's Wi-Fi $m at $(date -d @$at +%T) (mark 6); default network now: $(dr adb shell dumpsys connectivity | tr -d '\r' | awk '/^Active default network:/{n=$4} $0 ~ "NetworkAgentInfo.network." n "}" && n && !d {match($0, /ni[{][A-Z]*/); print substr($0, RSTART + 3, RLENGTH - 3); d=1}')"
for r in vera mona; do echo "what $r played of bob: $(podman exec b3g-vera python3 /kit/dark.py /run3/wifi-$r.wav | sed -n 's/ *bob *//p')"; done
podman logs --since "$since" rtc4-livekit-1 2>&1 | grep "@bob:" | grep -E "resuming RTC|starting RTC|ice reconnected|participant closing" | sed -E 's/\{.*"transport": "([A-Z]*)".*/\1/; s/\{.*"reason": "([A-Z_]*)".*/\1/; s/\{.*//; s/^[0-9-]*T/livekit: /; s/livekit(.transport)?\t[a-z\/]*.go:[0-9]*//' | cut -c1-100
echo "told and done (UTC):"; grep -E "RustStdout|NetworkWatch|anotherim" "$k.logcat" | grep -i -E "network|online|resum|stream|connection:|did not come|SFU" | sed -E 's/![0-9a-f]*%%[a-z0-9.@]*/ROOM/g; s/^[0-9-]* ([0-9:.]*).*info\] (::[^ ]*)?/\1 /' | cut -c1-190 | head -24
echo "xmpp server: $(podman logs --since "$since" rtc4-ejabberd-1 2>&1 | grep bob@ | grep -E "Resumed|Opened|Closing" | cut -c12-20,30-150 | tr '\n' '|')"; } | tee "$k.txt"
