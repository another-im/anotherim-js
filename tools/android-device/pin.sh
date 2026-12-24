#!/usr/bin/env bash
# The app PIN on a real Android Keystore (docs/android-pin.md): the debug
# apk on the headless emulator of the device lane, driven through the
# page's bridge (AndroidShell.pin over DevTools) and adb. Run it in the
# emulator image, not beside another emulator or Android build:
#
#   ANOTHER_IM_ANDROID_DEBUG=1 make bundle-android
#   docker/run.sh emulator tools/android-device/pin.sh
#
#   1. create   a PIN on a first start's plaintext store; the wrap's file
#   2. kill     the app killed and started: the right PIN opens the messages
#   3. wrong    five wrong PINs: the wait; it survives a kill and a changed
#               date, the right PIN is refused during it and opens after it
#   4. reboot   the whole wait starts again after a reboot
#   5. dump     the app's files copied off the phone and tried offline with
#               the right PIN (tools/android-device/pin-dump.mjs)
#   6. finger   a screen lock and a fingerprint enrolled (adb emu finger),
#               the fingerprint turned on by the PIN, the messages opened
#               by it; the prompt left by its button, then the PIN
#   7. enrol    a second fingerprint enrolled: the fingerprint wrap is
#               invalidated by the Keystore and said so, the PIN opens
#   8. change   the PIN changed; the old one no longer opens
#
# Results in build/android-pin/results.txt, PASS or FAIL a line; exit 1 if
# one failed. ANOTHER_IM_LANE_KEEP=1 leaves the emulator up. The emulator's
# Keystore is software (KeyMint in the guest), not a TEE or StrongBox: the
# run shows the Keystore's API contract, not a phone's hardware.
set -uo pipefail
app=$(cd "$(dirname "$0")/../.." && pwd)
cd "$app"
out=$app/build/android-pin
rm -rf "$out"; mkdir -p "$out"
results=$out/results.txt
: > "$results"
pkg=im.another.messenger
cdp_port=9333
fails=0
PIN=314159
PIN2=271828
say() { printf '==> %s\n' "$*"; }
result() { printf '%s %s %s\n' "$1" "$2" "$3" | tee -a "$results"; [ "$1" = FAIL ] && fails=$((fails + 1)); return 0; }
now_ms() { date +%s%3N; }

if [ ! -r /dev/kvm ] || [ ! -w /dev/kvm ]; then result SKIP lane "no usable /dev/kvm"; exit 0; fi
apk=${ANOTHER_IM_DEVICE_APK:-$(ls -t dist/another-im-tauri-*-debug.apk 2>/dev/null | head -1 || true)}
[ -s "$apk" ] || { echo "pin.sh: no debug apk" >&2; exit 1; }
say "apk: $apk ($(sha256sum "$apk" | cut -c1-16))"
image=${ANOTHER_IM_EMULATOR_IMAGE:?the emulator image sets this}

export ANDROID_USER_HOME=$out/android-home
export ANDROID_AVD_HOME=$ANDROID_USER_HOME/avd
export ANDROID_EMULATOR_HOME=$ANDROID_USER_HOME
mkdir -p "$ANDROID_AVD_HOME"
echo no | avdmanager -s create avd -n pin -k "$image" -d pixel_6 --force >/dev/null
cat >> "$ANDROID_AVD_HOME/pin.avd/config.ini" <<CFG
hw.ramSize=4096
hw.cpu.ncore=4
disk.dataPartition.size=6G
hw.keyboard=yes
hw.audioInput=no
hw.camera.back=none
hw.camera.front=none
CFG
emu_pid=
cleanup() {
    [ -n "${logcat_pid-}" ] && kill "$logcat_pid" 2>/dev/null
    if [ -z "${ANOTHER_IM_LANE_KEEP-}" ] && [ -n "$emu_pid" ]; then
        adb -s emulator-5554 emu kill >/dev/null 2>&1 || true
        sleep 2
        kill "$emu_pid" 2>/dev/null || true
    fi
    adb kill-server >/dev/null 2>&1 || true
}
trap cleanup EXIT
emulator -avd pin -no-window -no-audio -no-boot-anim -no-snapshot -wipe-data \
    -gpu swiftshader_indirect -accel on -no-metrics -port 5554 > "$out/emulator.log" 2>&1 &
emu_pid=$!
export ANDROID_SERIAL=emulator-5554
adb start-server >/dev/null 2>&1
booted() {
    local _
    for _ in $(seq 1 300); do
        [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] && return 0
        sleep 1
    done
    return 1
}
booted || { result FAIL boot "the emulator did not boot"; exit 1; }
say "Android $(adb shell getprop ro.build.version.release | tr -d '\r') (API $(adb shell getprop ro.build.version.sdk | tr -d '\r'))"
quiet() {
    adb shell settings put global window_animation_scale 0
    adb shell settings put global transition_animation_scale 0
    adb shell settings put global animator_duration_scale 0
    adb shell svc power stayon true
    adb shell input keyevent KEYCODE_WAKEUP
    adb shell wm dismiss-keyguard >/dev/null 2>&1 || true
}
quiet
adb install -r -g "$apk" > "$out/install.txt" 2>&1 || { result FAIL install "$(tail -1 "$out/install.txt")"; exit 1; }
adb shell pm grant "$pkg" android.permission.POST_NOTIFICATIONS 2>/dev/null || true
adb logcat -c
adb logcat -v threadtime > "$out/logcat.txt" 2>&1 &
logcat_pid=$!

js() { node --experimental-websocket --no-warnings "$app/tools/android-device/cdp.mjs" "$cdp_port" "$1"; }
page_up() {
    local pid _
    for _ in $(seq 1 $(( $1 * 2 ))); do
        pid=$(adb shell pidof "$pkg" 2>/dev/null | tr -d '\r' | awk '{print $1}')
        if [ -n "$pid" ]; then
            adb forward --remove "tcp:$cdp_port" >/dev/null 2>&1 || true
            if adb forward "tcp:$cdp_port" "localabstract:webview_devtools_remote_$pid" >/dev/null 2>&1 \
                && [ "$(js "typeof window.AndroidShell === 'object' && typeof AndroidShell.pin === 'function' && document.readyState === 'complete'" 2>/dev/null)" = true ]; then
                return 0
            fi
        fi
        sleep 0.5
    done
    return 1
}
start_app() { adb shell am start -W -n "$pkg/.MainActivity" > "$out/am-start.txt" 2>&1; page_up 120; sleep 3; }
kill_app() { adb shell am force-stop "$pkg"; sleep 1; }
# pin <action> [a] [b]: the action sent over the bridge, and the answer the
# shell logged for it ("" is done). Read from the log, not from the page's
# callback: the page may reload under a call (it does as the messages open),
# and the callback of a reloaded page is gone.
pin() {
    local before n _
    before=$(grep -cE "anotherim-pingate: pin $1: " "$out/logcat.txt")
    js "AndroidShell.pin('$1','${2-}','${3-}')" >/dev/null 2>&1 || { sleep 2; page_up 30; js "AndroidShell.pin('$1','${2-}','${3-}')" >/dev/null 2>&1; }
    for _ in $(seq 1 480); do
        n=$(grep -cE "anotherim-pingate: pin $1: " "$out/logcat.txt")
        [ "$n" -gt "$before" ] && break
        sleep 0.25
    done
    [ "$n" -gt "$before" ] || { echo "no answer"; return; }
    grep -E "anotherim-pingate: pin $1: " "$out/logcat.txt" | sed -n "$((before + 1))p" | sed 's/.*anotherim-pingate: pin [a-z-]*: //' | tr -d '\r' | sed 's/^done$//'
}
state() { js "AndroidShell.pinState()" | python3 -c 'import json,sys; s=json.loads(json.loads(sys.stdin.read())); print(s.get(sys.argv[1]))' "$1"; }
files() { adb shell run-as "$pkg" ls no_backup 2>/dev/null | tr -d '\r' | tr '\n' ' '; }
# The last answer the shell logged for an action (PinGate's tag; never an argument).
logged() { grep -E "anotherim-pingate: pin $1: " "$out/logcat.txt" | tail -1 | sed 's/.*anotherim-pingate: pin [a-z-]*: //' | tr -d '\r'; }
finger() { adb emu finger touch "${1:-1}" >/dev/null 2>&1; sleep 0.3; adb emu finger touch "${1:-1}" >/dev/null 2>&1 || true; }

# --- 1. create ------------------------------------------------------------------------
say "1. create"
start_app || { result FAIL create "no page with AndroidShell.pin over DevTools (an apk without the PIN?)"; exit 1; }
before="set=$(state set) files=[$(files)]"
t=$(now_ms); r=$(pin create $PIN ""); ms=$(( $(now_ms) - t ))
after="set=$(state set) biometrics=$(state biometrics) files=[$(files)]"
adb exec-out run-as "$pkg" cat no_backup/pin-key.sealed > "$out/pin-key.sealed" 2>/dev/null
size=$(stat -c %s "$out/pin-key.sealed" 2>/dev/null || echo 0)
rounds=$(python3 -c 'import struct,sys; b=open(sys.argv[1],"rb").read(); print(struct.unpack(">BHI", b[:7])[1])' "$out/pin-key.sealed" 2>/dev/null || echo "?")
if [ -z "$r" ] && [ "$(state set)" = True ] && [ "$size" = 83 ]; then
    result PASS create "before: $before; create answered done in ${ms} ms; after: $after; the wrap is $size bytes with $rounds Keystore rounds a try"
else
    result FAIL create "create answered '$r' (before: $before; after: $after; wrap $size bytes)"
fi

# --- 2. kill, unlock by PIN -----------------------------------------------------------
say "2. kill, unlock"
kill_app; start_app
t=$(now_ms); r=$(pin open $PIN); ms=$(( $(now_ms) - t ))
again=$(pin open $PIN)
if [ -z "$r" ] && [ "$again" = "storage is not locked" ]; then
    result PASS kill "after a kill the right PIN opened the messages in ${ms} ms (a second open answers 'storage is not locked')"
else
    result FAIL kill "open answered '$r', then '$again'"
fi

# --- 3. wrong entries, the wait, a kill, a changed date -------------------------------
say "3. wrong entries"
kill_app; start_app
answers=; t=$(now_ms)
for i in 1 2 3 4 5; do answers="$answers$(pin open 000000) "; done
per=$(( ($(now_ms) - t) / 5 ))
w1=$(state wait); f1=$(state fails)
early=$(pin open $PIN)
kill_app; start_app
w2=$(state wait)
adb root >/dev/null 2>&1; sleep 2; adb wait-for-device
# adbd restarted as root: the log's reader went with it.
kill "$logcat_pid" 2>/dev/null; adb logcat -T 1 -v threadtime >> "$out/logcat.txt" 2>&1 &
logcat_pid=$!
d0=$(adb shell date +%s | tr -d '\r')
adb shell settings put global auto_time 0
adb shell "date @$(( d0 + 3 * 86400 ))" >/dev/null 2>&1 || adb shell "su 0 date @$(( d0 + 3 * 86400 ))" >/dev/null 2>&1
d1=$(adb shell date +%s | tr -d '\r')
page_up 30
w3=$(state wait); early2=$(pin open $PIN)
if [ "$answers" = "pin:wrong pin:wrong pin:wrong pin:wrong pin:wrong " ] && [ "$f1" = 5 ] && [ "$w1" -gt 20000 ] && [ "$w1" -le 30000 ] \
    && [ "$early" = pin:wait ] && [ "$w2" -gt 0 ] && [ "$w2" -le "$w1" ] && [ $(( d1 - d0 )) -gt 200000 ] && [ "$w3" -gt 0 ] && [ "$early2" = pin:wait ]; then
    result PASS wrong "five wrong PINs (about ${per} ms each): wait ${w1} ms, the right PIN refused (pin:wait); after a kill ${w2} ms; after the date moved $(( (d1 - d0) / 86400 )) days on ${w3} ms and still pin:wait"
else
    result FAIL wrong "answers '$answers' fails=$f1 wait=$w1 early='$early' after kill=$w2 date moved $(( d1 - d0 )) s wait=$w3 early2='$early2'"
fi
sleep $(( w3 / 1000 + 2 ))
w4=$(state wait); r=$(pin open $PIN)
if [ "$w4" = 0 ] && [ -z "$r" ] && [ "$(state fails)" = 0 ]; then
    result PASS after-wait "once the wait was over the right PIN opened and the count is 0"
else
    result FAIL after-wait "wait=$w4 open answered '$r' fails=$(state fails)"
fi

# --- 4. a reboot -----------------------------------------------------------------------
say "4. reboot"
kill_app; start_app
for i in 1 2 3 4 5; do pin open 000000 >/dev/null; done
w1=$(state wait)
sleep 10
left=$(state wait)
adb reboot; sleep 5; adb wait-for-device; booted; quiet
adb logcat -v threadtime >> "$out/logcat.txt" 2>&1 &
logcat_pid=$!
start_app
w2=$(state wait); r=$(pin open $PIN)
if [ "$w1" -gt 20000 ] && [ "$left" -lt "$w1" ] && [ "$w2" -gt "$left" ] && [ "$w2" -gt 25000 ] && [ "$w2" -le 30000 ] && [ "$r" = pin:wait ]; then
    result PASS reboot "five wrong PINs: wait ${w1} ms, ${left} ms left 10 s later; the phone rebooted, and the whole wait started again (${w2} ms, pin:wait)"
else
    result FAIL reboot "wait before $w1, left $left, after the reboot $w2, open answered '$r'"
fi

# --- 5. the files, offline -------------------------------------------------------------
say "5. dump"
rm -rf "$out/dump"; mkdir -p "$out/dump"
adb exec-out run-as "$pkg" tar c . 2>/dev/null | tar x -C "$out/dump" 2>/dev/null
n=$(find "$out/dump" -type f | wc -l)
NODE="node --no-warnings"
$NODE "$app/tools/android-device/pin-dump.mjs" --self-test > "$out/dump.txt" 2>&1; rc0=$?
$NODE "$app/tools/android-device/pin-dump.mjs" "$out/dump" $PIN >> "$out/dump.txt" 2>&1; rc=$?
$NODE "$app/tools/android-device/pin-dump.mjs" "$out/dump" >> "$out/dump.txt" 2>&1; rc2=$?
if [ "$rc0" = 0 ] && [ "$rc" = 0 ] && [ "$rc2" = 0 ] && [ "$n" -gt 3 ]; then
    result PASS dump "the app's $n files copied off; $(grep -m1 '^nothing opened' "$out/dump.txt"); and without the PIN: $(tail -1 "$out/dump.txt")"
else
    result FAIL dump "pin-dump.mjs exited $rc0, $rc and $rc2 over $n files ($(tail -1 "$out/dump.txt"))"
fi
sleep $(( $(state wait) / 1000 + 2 ))
r=$(pin open $PIN)
[ -z "$r" ] || result FAIL after-reboot "the right PIN did not open after the wait: '$r'"

# --- 6. a screen lock, a fingerprint ----------------------------------------------------
say "6. fingerprint"
adb shell locksettings set-pin 1111 >/dev/null 2>&1
python3 "$app/tools/android-device/enrol.py" 1 1111 "$out" > "$out/enrol-1.txt" 2>&1; enrolled=$?
can=$(state canBiometrics)
if [ "$enrolled" != 0 ] || [ "$can" != True ]; then
    result FAIL finger "a fingerprint could not be enrolled on the emulator (enrol.py $enrolled, canBiometrics=$can): steps 6 and 7 not run"
else
    adb shell am start -n "$pkg/.MainActivity" >/dev/null 2>&1; page_up 60; sleep 2
    [ "$(pin open $PIN)" = "" ] || true
    ( pin bio-on $PIN > "$out/bio-on.txt" ) & jp=$!
    sleep 4; finger 1; wait $jp
    on=$(cat "$out/bio-on.txt"); b=$(state biometrics)
    kill_app; start_app
    # Closed after the kill (a PIN is refused as wrong, not as "not locked"), then opened by the touch:
    # one more "open-bio: done" in the log, the page's own prompt or this one, whichever the touch met.
    closed=$(pin open 000000)
    dones=$(grep -cE "anotherim-pingate: pin open-bio: done" "$out/logcat.txt")
    ( pin open-bio > "$out/open-bio.txt" ) & jp=$!
    sleep 4; finger 1; wait $jp
    sleep 1
    opened=$(( $(grep -cE "anotherim-pingate: pin open-bio: done" "$out/logcat.txt") - dones ))
    after=$(pin open 000000)
    # the prompt left by its button (or Back), then the PIN
    kill_app; start_app
    ( pin open-bio > "$out/open-bio-cancel.txt" ) & jp=$!
    sleep 4; adb shell input keyevent KEYCODE_BACK; sleep 1; adb shell input keyevent KEYCODE_BACK; wait $jp
    left=$(logged open-bio); byPin=$(pin open $PIN); byPinLog=$(logged open)
    if [ -z "$on" ] && [ "$b" = True ] && [ "$closed" = pin:wrong ] && [ "$opened" -ge 1 ] && [ "$after" = "storage is not locked" ] && [ "$left" = cancelled ] && { [ -z "$byPin" ] || [ "$byPinLog" = done ]; }; then
        result PASS finger "screen lock set, a fingerprint enrolled; bio-on by the PIN and a touch: done; after a kill the messages were closed (a wrong PIN: $closed), a touch opened them (open-bio done $opened time), and then they were open ($after); after another kill the prompt left: $left, then the PIN opened"
    else
        result FAIL finger "bio-on '$on' biometrics=$b closed '$closed' open-bio done $opened after '$after'; cancel logged '$left'; PIN then '$byPin' (logged '$byPinLog')"
    fi

    # --- 7. a new enrolment ------------------------------------------------------------
    say "7. enrolment"
    python3 "$app/tools/android-device/enrol.py" 2 1111 "$out" > "$out/enrol-2.txt" 2>&1; enrolled=$?
    kill_app; start_app
    ( pin open-bio > "$out/open-bio-gone.txt" ) & jp=$!
    sleep 4; finger 1; wait $jp
    sleep 1
    gone=$(logged open-bio); b=$(state biometrics); r=$(pin open $PIN); rl=$(logged open)
    if [ "$enrolled" = 0 ] && [ "$gone" = pin:bio-gone ] && [ "$b" = False ] && { [ -z "$r" ] || [ "$rl" = done ]; }; then
        result PASS enrol "a second fingerprint enrolled: open-bio answered pin:bio-gone (the Keystore invalidated the key), the wrap is dropped, the PIN opened"
    else
        result FAIL enrol "enrol.py $enrolled; open-bio logged '$gone', biometrics=$b, the PIN answered '$r' (logged '$rl')"
    fi
fi

# --- 8. change ---------------------------------------------------------------------------
say "8. change"
adb shell am start -n "$pkg/.MainActivity" >/dev/null 2>&1; page_up 60; sleep 2
c=$(pin change $PIN $PIN2)
kill_app; start_app
old=$(pin open $PIN); new=$(pin open $PIN2)
if [ -z "$c" ] && [ "$old" = pin:wrong ] && [ -z "$new" ]; then
    result PASS change "the PIN changed: the old one answers pin:wrong, the new one opens; files [$(files)]"
else
    result FAIL change "change '$c', old '$old', new '$new'"
fi

grep -E "anotherim-(pingate|pinunlock|presenceunlock|deviceunlock)" "$out/logcat.txt" > "$out/app-log.txt" || true
if grep -qE "$PIN|$PIN2" "$out/logcat.txt"; then result FAIL log "a PIN is in the log"; else result PASS log "neither PIN appears anywhere in the log ($(wc -l < "$out/logcat.txt") lines)"; fi
say "$(grep -c '^PASS' "$results") passed, $fails failed"
exit $(( fails > 0 ))
