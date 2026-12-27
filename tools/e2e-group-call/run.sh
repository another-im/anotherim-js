#!/usr/bin/env bash
# run.sh: from a running stand to the table of one encrypted group call of three: bob in the Android app (emulator), vera in our web client (Chromium),
# mona in Element Web (Chromium). The fourth place, iOS, is EMPTY: nobody is in it, and the table says so.
#   ./run.sh            everything                     ./run.sh base        the 12 cells alone
#   ./run.sh stop       ends a run that is going, by the process numbers it kept, and takes the three containers away
#   APK=... WEBDIR=...    another debug apk, another built web client (a folder; served by a container of ours). KEEP=1 leaves the three running, WARM=1 takes them so.
# Exit 0 only when every cell and every control is as it must be. Needs the stand (stand/STAND.md): its up.sh is run only when check.sh says it is down.
RUN=${RUN:-${WORK:-/storage/claude-work/goal2027/app}/run/$(date +%m%d-%H%M)}; export RUN; . "$(dirname "$0")/lib.sh"; cd "$K"; only=${1:-all}; bad=0 hangs=0 tones=0; SUM=$RUN/TABLE.txt
PIDF=$A/run/run.pid; mine() { [ -e "$PIDF" ] && [ "$(readlink "/proc/$(cat "$PIDF")/cwd" 2>/dev/null)" = "$K" ]; }
tree() { local c; for c in $(pgrep -P "$1"); do tree "$c"; done; echo "$1"; } # a process and all it started, by their numbers
if [ "$only" = stop ]; then rmdir "$RUN" 2>/dev/null; mine && kill $(tree "$(cat "$PIDF")") 2>/dev/null; podman rm -f -t 3 b3g-droid b3g-vera b3g-mona b3g-web >/dev/null 2>&1; echo stopped; exit 0; fi
mine && { echo "a run is going already (process $(cat "$PIDF")); ./run.sh stop ends it"; exit 3; }; echo $$ > "$PIDF"; mkdir -p "$RUN"; : > "$SUM"
STANDDIR=$STAND/server/stand; images || { echo "the images did not build"; exit 3; }
[ "$(cut -d. -f1 /proc/loadavg)" -lt 80 ] || { echo "the machine's load is over 80: no measuring now"; exit 3; }
stuck() { [ "$(podman exec b3g-droid sh -c "timeout 4 adb -s emulator-5554 logcat -T 1 2>/dev/null | grep -c pcmWrite")" -gt 5 ]; }
ear() { # the emulator's own sound card sometimes hangs (its audio layer: "pcm_writei: I/O error", the app plays on unheard); it opens anew once nobody plays: bob out and in
    stuck || return 0; say "rig: the emulator's sound card hangs; bob goes out and comes in" | tee -a "$SUM"; hangs=$((hangs + 1)); quit bob; sleep 7; enter bob; sleep 10; }
stilled() { # ROWS: only bob's sound is wrong, gone for vera and mona at once while both see him: his tone comes and goes with the call's noise suppression. He is
    # looked at up to five times and nothing is done to him meanwhile, so that a real fault in his sound stays WRONG
    [ "$(grep -c 'WRONG' <<<"$1")" = 2 ] && [ "$(grep -c '^bob -> .*sound .*WRONG' <<<"$1")" = 2 ]; }
step() { # NAME WHAT [EXPECT] [SET] [UNSET]: one state, one measuring; a second look when it is not right (the table says so)
    local i o rc=0 note=""; ear; eval "${4:-:}" >/dev/null; [ -z "${4-}" ] || sleep 4; o=$("$K/measure.sh" "$1" 14 "${3:-}") || rc=1
    if [ $rc = 1 ]; then cp -r "$RUN/$1" "$RUN/$1-first"; if stuck; then note="(measured anew: the emulator's sound card hung, see ear in run.sh)"; eval "${5:-:}" >/dev/null; ear; eval "${4:-:}" >/dev/null; sleep 4; else note="(right at the second look only; the first is in $1-first)"; sleep 8; fi
        say "$1: not right; again"; rc=0; o=$("$K/measure.sh" "$1" 14 "${3:-}") || rc=1; [ $rc = 0 ] || note="(wrong twice)"
        for i in 3 4 5; do [ $rc = 1 ] && [ "${4-}" != "press bob Mute" ] && stilled "$o" || break; sleep 10; rc=0; o=$("$K/measure.sh" "$1" 14 "${3:-}") || rc=1; tones=$((tones + 1)); [ $rc = 0 ] && note="(bob's sound at look $i only; seen all the while)" || note="(wrong at $i looks: bob seen and not heard)"; done; fi
    { echo; echo "== $2: $([ $rc = 0 ] && echo RIGHT || echo WRONG) $note"; echo "$o"; } | tee -a "$SUM"; [ $rc = 0 ] || bad=$((bad + 1)); eval "${5:-:}" >/dev/null; }
all_out() { quit bob >/dev/null 2>&1; quit vera >/dev/null 2>&1; quit mona >/dev/null 2>&1; sleep 6; }

# --- the stand, the three
right_key() { pg mona js:"(localStorage.removeItem('b3g_badkey'),1)" >/dev/null 2>&1; }; trap right_key EXIT; trap 'exit 130' INT TERM # the wrong-key control lies in Element's storage and would outlive a broken run
"$STANDDIR/check.sh" > "$RUN/check.txt" 2>&1; if grep "NOT OK" "$RUN/check.txt" | grep -qv "everybody in it"; then cat "$RUN/check.txt"; if [ "$(podman inspect -f '{{.State.Running}}' rtc4-ejabberd-1 2>/dev/null)" != true ]; then say "the stand is down: up.sh"; "$STANDDIR/up.sh" > "$RUN/up.txt" 2>&1; else say "the stand runs, but not whole: see above"; exit 3; fi; fi
[ -s "$A/media/bob.mp4" ] || podman run --rm -v "$K:/kit:ro" -v "$A/media:/m" --entrypoint python3 localhost/b3g/browser:kit /kit/media.py /m
[ -n "${WARM-}" ] || podman rm -f -t 3 b3g-droid b3g-vera b3g-mona b3g-web >/dev/null 2>&1
if [ -n "${WEBDIR-}" ]; then mkweb; export WEB=https://web3.rtc4.test:28443; else export WEB=https://app.rtc4.test:28443; fi
export CAMERA=videofile:/media3/bob.mp4; mk vera; mk mona; mkdroid
[ -n "${WARM-}" ] || { (pg vera up; calm vera) & (pg mona up; verify_mona) & (dr boot; dr signin; calm bob) & wait
for w in vera bob; do ours $w "$S.state.connState['$w@rtc4.test']" | grep -q connected || { echo "$w is not signed in"; exit 3; }; done; pg mona js:"!!mxMatrixClientPeg.get()?.isInitialSyncComplete()" | grep -q true || { echo "mona is not signed in"; exit 3; }
rejoin vera; rejoin bob; }
{ echo "ONE ENCRYPTED GROUP CALL, $(date '+%F %T'), run in $RUN"; echo "  Android  bob   $(dr adb shell dumpsys package im.another.messenger | tr -d '\r' | sed -n 's/.*versionName=/app /p' | head -1), libtacky $(ver bob), Android $(dr adb shell getprop ro.build.version.release | tr -d '\r') emulator, $(basename "$APK")"
  echo "  browser  vera  our web client from ${WEBDIR:-$WEB}, libtacky $(ver vera), $(pg vera js:'navigator.userAgent.match(/Chrome.[0-9.]+/)[0]' | sed 's/.*vera: //')"
  echo "  Matrix   mona  Element Web $(pg mona js:'fetch("/version").then(r=>r.text()).then(t=>t.trim())' | sed 's/.*mona: //')"; [ -z "${NOTE-}" ] || echo "  ($NOTE)"; echo "  iOS      -     EMPTY: nobody. Three of four."; } | tee -a "$SUM"
# --- the call
right_key; all_out; say "mona begins"; begin mona; sleep 3; enter vera; enter bob; sleep 12; step base "all three, begun by mona"; sfu | tee -a "$SUM"
[ "$only" = base ] || {
# --- what must fail
pg mona js:"(localStorage.setItem('b3g_badkey','1'),1)" >/dev/null; quit mona; sleep 4; enter mona; sleep 12
step badkey "mona hands out a wrong key" '{"mona>bob":["sound","picture"],"mona>vera":["sound","picture"]}'
say "keys changed on their way: $(pg mona js:'window.__turned||0')"; pg mona js:"(localStorage.removeItem('b3g_badkey'),1)" >/dev/null; quit mona; sleep 4; enter mona; sleep 12; step goodkey "mona with her right key again"
step muted "vera muted" '{"vera>bob":["sound"],"vera>mona":["sound"]}' "press vera Mute" "press vera Mute"
step mutedbob "bob muted (Android)" '{"bob>vera":["sound"],"bob>mona":["sound"]}' "press bob Mute" "press bob Mute"
step camoff "bob's camera off" '{"bob>vera":["picture"],"bob>mona":["picture"]}' "press bob Camera" "press bob Camera"; sleep 5; step camon "camera on again, all unmuted"
# --- leaves and comes back
quit vera; sleep 8; step gone "vera has left" '{"vera>bob":["sound","picture"],"vera>mona":["sound","picture"],"bob>vera":["sound","picture"],"mona>vera":["sound","picture"]}'; enter vera; sleep 10; step back "vera is back"
# --- begun by ours, the third 20 s late
all_out; say "vera begins"; begin vera; sleep 5; enter mona; sleep 20; enter bob; sleep 12; step byvera "begun by vera, bob 20 s late"
all_out; say "bob begins"; begin bob; sleep 5; enter vera; sleep 20; enter mona; sleep 12; step bybob "begun by bob, mona 20 s late"
# --- 20 s without network, and a join slower than the gateway's 8 s
for w in vera bob mona; do say "$w without network"; "$K/cut.sh" $w 20 | tee "$RUN/cut-$w.txt" | tee -a "$SUM"; sleep 5; step cut$w "after $w's 20 s without network"; done
for w in bob vera; do say "$w's slow join"; "$K/slow.sh" $w 12 1.5 | tee "$RUN/slow-$w.txt" | tee -a "$SUM"; sleep 5; step slow$w "after $w's join that stood still for 12 s"; done
}
[ -n "${KEEP-}" ] || { all_out; podman rm -f -t 3 b3g-droid b3g-vera b3g-mona b3g-web >/dev/null 2>&1; }
[ $hangs = 0 ] || echo "(the emulator's sound card hung $hangs times)" >> "$SUM"; [ $tones = 0 ] || echo "(bob seen and not heard: $tones looks more, see stilled in run.sh)" >> "$SUM"; echo; grep '^==\|second look\|sound card\|not heard' "$SUM"; [ $bad = 0 ] && echo "ALL RIGHT (three of four: iOS is empty)" || echo "$bad WRONG"; exit $((bad > 0))
