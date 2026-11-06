#!/usr/bin/env bash
# A phone's cold start timed stage by stage: the debug apk on the headless
# Android emulator of the device lane (docker/android-emulator.sh), signed
# in to an XMPP server on the host, then killed and started again PERF_REPS
# times with a backlog piled up in between, as after an hour away.
#
#   ANOTHER_IM_RUN_ARGS="--network host -e PERF_REPS=3" docker/run.sh emulator bash tools/perf/android-cold-start.sh
#
# (docker/run.sh hands in no PERF_* variable by itself: name each with -e.)
#
# The server is the caller's (libtacky's rig, e.g. `XMPP_PORT=23222
# XMPP_HTTP_PORT=23280 tests/servers/with_ejabberd.sh sleep 20000`), with
# ann and c1..cN registered and in each other's rosters; PERF_XMPP_PORT
# (23222) is its client port as the emulator reaches the host (10.0.2.2),
# PERF_API (http://127.0.0.1:23280/api/) its HTTP API, through which the
# backlog is sent (PERF_BACKLOG messages over PERF_CHATS contacts a round).
# PERF_FINGER=1 sets a PIN and enrols a fingerprint first, so the store is
# split as on a phone with one and every start asks for it (answered with
# `adb emu finger touch 1` as soon as the prompt is up: the person's own
# time is not counted). PERF_CA names the server's CA certificate (the
# rig's ca.crt; mount it in with -v), set as tls_ca_file after the sign-in.
# ANOTHER_IM_DEVICE_APK names the apk (default: the
# newest dist/*-debug.apk).
#
# Each round prints the system's "Start proc" and "Displayed" times, the
# shell's steps (debug.anotherim.trace, tag anotherim-start) and the page's
# marks (ui/src/startup-trace.ts), all in milliseconds from the process's
# start, and the requests the page waited for. Results in
# build/android-perf/. A benchmark: nothing is asserted.
set -uo pipefail

app=$(cd "$(dirname "$0")/../.." && pwd)
cd "$app"
out=$app/build/android-perf
mkdir -p "$out"
pkg=im.another.messenger
cdp_port=${PERF_CDP_PORT:-9334}
reps=${PERF_REPS:-3}
xport=${PERF_XMPP_PORT:-23222}
api=${PERF_API:-http://127.0.0.1:23280/api/}
backlog=${PERF_BACKLOG:-120}
chats=${PERF_CHATS:-20}
finger=${PERF_FINGER:-0}
say() { printf '==> %s\n' "$*"; }
now_ms() { date +%s%3N; }
js() { node --experimental-websocket --no-warnings "$app/tools/android-device/cdp.mjs" "$cdp_port" "$1"; }

apk=${ANOTHER_IM_DEVICE_APK:-$(ls -t dist/another-im-tauri-*-debug.apk 2>/dev/null | grep -v -- '-gms-' | head -1)}
[ -s "$apk" ] || { echo "android-cold-start.sh: no debug apk" >&2; exit 1; }
image=${ANOTHER_IM_EMULATOR_IMAGE:?the emulator image sets this}

export ANDROID_USER_HOME=$out/android-home
export ANDROID_AVD_HOME=$ANDROID_USER_HOME/avd
export ANDROID_EMULATOR_HOME=$ANDROID_USER_HOME
rm -rf "$ANDROID_USER_HOME" && mkdir -p "$ANDROID_AVD_HOME"
echo no | avdmanager -s create avd -n perf -k "$image" -d pixel_6 --force >/dev/null
cat >> "$ANDROID_AVD_HOME/perf.avd/config.ini" <<EOF
hw.ramSize=4096
hw.cpu.ncore=4
disk.dataPartition.size=6G
hw.keyboard=yes
hw.audioInput=no
hw.camera.back=none
hw.camera.front=none
hw.fingerprint=yes
EOF
emu_port=${PERF_EMU_PORT:-5584}
export ANDROID_SERIAL=emulator-$emu_port
emulator -avd perf -no-window -no-audio -no-boot-anim -no-snapshot -wipe-data \
    -gpu swiftshader_indirect -accel on -no-metrics -port "$emu_port" > "$out/emulator.log" 2>&1 &
emu_pid=$!
cleanup() {
    [ -n "${logcat_pid-}" ] && kill "$logcat_pid" 2>/dev/null
    if [ -z "${PERF_KEEP-}" ]; then
        adb emu kill >/dev/null 2>&1 || true
        sleep 2
        kill "$emu_pid" 2>/dev/null || true
    fi
}
trap cleanup EXIT
adb start-server >/dev/null 2>&1
for _ in $(seq 1 300); do
    [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] && break
    sleep 1
done
say "booted: Android $(adb shell getprop ro.build.version.release | tr -d '\r'), ABIs $(adb shell getprop ro.product.cpu.abilist | tr -d '\r')"
adb shell settings put global window_animation_scale 0
adb shell settings put global transition_animation_scale 0
adb shell settings put global animator_duration_scale 0
adb shell svc power stayon true
adb shell input keyevent KEYCODE_WAKEUP
adb shell wm dismiss-keyguard >/dev/null 2>&1 || true
adb install -r -g "$apk" > "$out/install.txt" 2>&1 || { cat "$out/install.txt"; exit 1; }
adb shell pm grant "$pkg" android.permission.POST_NOTIFICATIONS 2>/dev/null || true
adb shell setprop debug.anotherim.trace 1

if [ "$finger" = 1 ]; then
    say "a PIN and a fingerprint"
    adb shell locksettings set-pin 1111 >/dev/null
    adb shell am start -a android.settings.FINGERPRINT_ENROLL >/dev/null 2>&1 || adb shell am start -a android.settings.SECURITY_SETTINGS >/dev/null
    sleep 3
    python3 "$app/tools/perf/android-enrol.py" "$out" || say "enrolment: see $out/enrol-*.xml"
    adb shell input keyevent KEYCODE_HOME
fi

page_up() { # page_up <seconds>
    local pid _
    for _ in $(seq 1 $(( $1 * 10 ))); do
        pid=$(adb shell pidof "$pkg" 2>/dev/null | tr -d '\r' | awk '{print $1}')
        if [ -n "$pid" ]; then
            adb forward --remove "tcp:$cdp_port" >/dev/null 2>&1 || true
            if adb forward "tcp:$cdp_port" "localabstract:webview_devtools_remote_$pid" >/dev/null 2>&1 \
                && [ "$(js "typeof window.anotherim === 'object'" 2>/dev/null)" = true ]; then
                return 0
            fi
        fi
        sleep 0.1
    done
    return 1
}
# answer_prompt <seconds>: a finger on the sensor while the store waits for it.
answer_prompt() {
    local _ s
    for _ in $(seq 1 $(( $1 * 5 ))); do
        s=$(js 'anotherim.store.state.storageStatus' 2>/dev/null | tr -d '"')
        [ "$s" = unlocked ] && return 0
        [ "$finger" = 1 ] && adb emu finger touch 1 >/dev/null 2>&1
        sleep 0.2
    done
    return 1
}

say "first start: sign in"
adb shell am start -W -n "$pkg/.MainActivity" > "$out/am-first.txt"
page_up 120 || { say "no page"; adb logcat -d | grep -E "AndroidRuntime|anotherim|FATAL|tombstone|DEBUG" | tail -40; exit 1; }
sleep 2
answer_prompt 20 || true
js '(() => { anotherim.backend.on("account", "CertificateUntrusted", (a) => { window.__cert = a; }); anotherim.backend.on("message", "CatchupDone", (a) => { if (a.jid === "") window.__synced = (window.__synced || 0) + 1; }); anotherim.store.signIn("ann@example.local", "annpass", "", {host: "10.0.2.2", port: '"$xport"'}); return "signing in"; })()'
for _ in $(seq 1 60); do [ "$(js 'typeof window.__cert')" = '"object"' ] && break; sleep 0.5; done
js '(async () => { const a = window.__cert; await anotherim.store.api.wire.account.trust_certificate({acc: a.acc, host: a.host, sha256: a.sha256}); return a.sha256; })()'
for _ in $(seq 1 120); do [ "$(js '(window.__synced || 0) > 0')" = true ] && break; sleep 1; done
# PERF_CA: the server's CA (the rig's ca.crt, mounted in) as the
# installation's tls_ca_file, so the starts after this one verify the
# server as a phone verifies a real one rather than through a pin.
if [ -n "${PERF_CA-}" ]; then
    adb push "$PERF_CA" /data/local/tmp/perf-ca.crt >/dev/null
    adb shell run-as "$pkg" cp /data/local/tmp/perf-ca.crt files/perf-ca.crt
    js '(async () => { await anotherim.store.api.wire.setting.set({key: "tls_ca_file", value: "/data/user/0/'"$pkg"'/files/perf-ca.crt"}); return "ca set"; })()'
fi
say "signed in: $(js 'JSON.stringify([anotherim.store.state.storageStatus, anotherim.store.state.connState, anotherim.store.state.chats.length])')"
sleep 10

adb logcat -c
adb logcat -v epoch > "$out/logcat.txt" 2>&1 &
logcat_pid=$!

for r in $(seq 1 "$reps"); do
    say "round $r: away (killed), $backlog messages arrive"
    adb shell input keyevent KEYCODE_HOME
    sleep 1
    adb shell am force-stop "$pkg"
    python3 - "$api" "$backlog" "$chats" "$r" <<'PY'
import json, sys, urllib.request
api, n, chats, r = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4]
for k in range(n):
    u = f'c{1 + (k % chats)}'
    body = json.dumps({'type': 'chat', 'from': f'{u}@example.local/phone', 'to': 'ann@example.local', 'subject': '', 'body': f'round {r}: {u} says {k} ' + 'x' * (10 + k % 90)}).encode()
    urllib.request.urlopen(urllib.request.Request(api + 'send_message', data=body, headers={'Content-Type': 'application/json'}), timeout=30).read()
PY
    sleep 3
    mark=$(wc -l < "$out/logcat.txt")
    t0=$(now_ms)
    adb shell am start -W -n "$pkg/.MainActivity" > "$out/am-$r.txt"
    page_up 120 || { say "round $r: no page"; continue; }
    t_page=$(now_ms)
    answer_prompt 120 || say "round $r: the store did not open"
    t_open=$(now_ms)
    for _ in $(seq 1 600); do
        [ "$(js "performance.getEntriesByName('aim:synced').length > 0" 2>/dev/null)" = true ] && break
        sleep 0.2
    done
    t_done=$(now_ms)
    sleep 2
    js '(() => { const o = performance.timeOrigin; return JSON.stringify({origin: o, marks: performance.getEntriesByType("mark").filter(m => m.name.startsWith("aim:")).map(m => [m.name.slice(4), Math.round(m.startTime)]), requests: window.__aimStartRequests || ""}); })()' > "$out/page-$r.json"
    tail -n +"$mark" "$out/logcat.txt" > "$out/logcat-$r.txt"
    python3 "$app/tools/perf/android-cold-start-report.py" "$out" "$r" "$t0" "$t_page" "$t_open" "$t_done"
done
# PERF_HOLD=<seconds>: the emulator kept up that long at the end, to look
# at it from beside (podman exec ... adb ...).
[ -n "${PERF_HOLD-}" ] && sleep "$PERF_HOLD"
