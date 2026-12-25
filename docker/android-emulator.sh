#!/usr/bin/env bash
# The Android device lane (`make test-android-device`, the shell audit of
# 2026-11-02, android-9): the debug apk on a headless Android emulator,
# driven from outside the app the way the system and a distributor drive it,
# and checked through what the system says (dumpsys) and the app's log.
# Inside docker/android-emulator.Dockerfile (docker/run.sh emulator, which
# hands in /dev/kvm). Docs: docs/android.md.
#
#   1. start   a cold start of MainActivity, the page up, and a round trip
#              through its bridge (AndroidShell, from the page's JavaScript
#              over the WebView's DevTools socket, which a debug build opens).
#   2. push    a UnifiedPush registration with a local fake distributor
#              (tools/android-device/fake-distributor: no server), then the
#              app killed, the screen off and the device forced into deep
#              Doze (dumpsys deviceidle force-idle), and a push delivered
#              through the distributor: the sealed summary must be posted at
#              once (android-1: within LANE_PUSH_MS, measured), and the
#              connect-on-push run must start and end, leaving the summary
#              up (the run replaces it with the real notices when it can
#              connect; this lane has no XMPP server, see the docs). Then a
#              sealed wake whose sender mentioned somebody: nothing may show
#              for the push, and once its run has failed "Somebody was
#              mentioned in Team", on its own low channel.
#   3. reply   a chat's readable notice (the page's notify), Reply pressed in
#              the shade with UI Automator's view of it, words typed, Send:
#              the reply must reach the backend (NoticeActions; with no
#              account it answers with a refusal, and the notice must then
#              show "Not sent: <words>"), android-2.
#   4. boot    "Stay connected" switched on through the bridge, then the apk
#              installed over itself (MY_PACKAGE_REPLACED, what a reboot's
#              BOOT_COMPLETED does too, faster): the boot receiver must start
#              ConnectedService in the foreground, android-5.
#
# Results in build/android-device/: results.txt (one line per check, PASS or
# FAIL, with the measured times), logcat.txt, the dumps each check read.
# Exit 0 when every check passed, 1 when one failed; and 0 with a SKIP line
# where there is no /dev/kvm (an emulator without it is too slow to boot
# within any timeout worth having; the lane says so rather than fail).
#
# ANOTHER_IM_DEVICE_APK names the apk (default: the newest
# dist/another-im-tauri-*-debug.apk; `ANOTHER_IM_ANDROID_DEBUG=1
# make bundle-android` makes it). It must be a debug build: the lane reads the
# app's files with run-as and its page over DevTools, which a release build
# allows neither. ANOTHER_IM_LANE_ONLY=start,reply,... runs some checks (in that order:
# start, reply, push, boot), ANOTHER_IM_LANE_PUSH_MS the summary's deadline
# (10000), ANOTHER_IM_LANE_KEEP=1 leaves the emulator up at the end.
set -uo pipefail

app=$(cd "$(dirname "$0")/.." && pwd)
cd "$app"
out=$app/build/android-device
mkdir -p "$out"
results=$out/results.txt
: > "$results"
pkg=im.another.messenger
dist_pkg=im.another.testdistributor
push_ms=${ANOTHER_IM_LANE_PUSH_MS:-10000}
only=${ANOTHER_IM_LANE_ONLY:-start,reply,push,boot}
cdp_port=9333
fails=0

say() { printf '==> %s\n' "$*"; }
result() { # result PASS|FAIL|SKIP <check> <words>
    printf '%s %s %s\n' "$1" "$2" "$3" | tee -a "$results"
    [ "$1" = FAIL ] && fails=$((fails + 1))
    return 0
}
wants() { case ",$only," in *",$1,"*) return 0 ;; esac; return 1; }
now_ms() { date +%s%3N; }

if [ ! -e /dev/kvm ] || [ ! -r /dev/kvm ] || [ ! -w /dev/kvm ]; then
    result SKIP lane "no usable /dev/kvm in the container (the host has none, or docker/run.sh could not hand it in): the emulator is not started"
    exit 0
fi

apk=${ANOTHER_IM_DEVICE_APK:-}
if [ -z "$apk" ]; then
    apk=$(ls -t dist/another-im-tauri-*-debug.apk 2>/dev/null | head -1 || true)
fi
if [ -z "$apk" ] || [ ! -s "$apk" ]; then
    echo "android-emulator.sh: no debug apk (ANOTHER_IM_ANDROID_DEBUG=1 make bundle-android makes dist/another-im-tauri-<version>-debug.apk, or name one in ANOTHER_IM_DEVICE_APK)" >&2
    exit 1
fi
say "apk: $apk ($(sha256sum "$apk" | cut -c1-16))"
cat "$ANDROID_HOME/emulator-packages.txt" 2>/dev/null | sed 's/^/    /'

image=${ANOTHER_IM_EMULATOR_IMAGE:?the emulator image sets this}
tools=$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)
platform_jar=$(ls -d "$ANDROID_HOME"/platforms/android-*/android.jar | sort -V | tail -1)

# --- the fake distributor, built from its two files -------------------------
say "the fake distributor"
fd=$out/fakedist
rm -rf "$fd" && mkdir -p "$fd/classes"
src=$app/tools/android-device/fake-distributor
javac -source 11 -target 11 -nowarn -cp "$platform_jar" -d "$fd/classes" \
    "$src"/src/im/another/testdistributor/*.java 2>&1 | grep -v 'warning' || true
"$tools/d8" --min-api 30 --lib "$platform_jar" --output "$fd" $(find "$fd/classes" -name '*.class')
"$tools/aapt2" link --manifest "$src/AndroidManifest.xml" -I "$platform_jar" -o "$fd/base.apk"
(cd "$fd" && zip -q base.apk classes.dex)
"$tools/zipalign" -f 4 "$fd/base.apk" "$fd/aligned.apk"
keytool -genkeypair -keystore "$fd/lane.jks" -storepass lanelane -keypass lanelane -alias lane \
    -keyalg RSA -keysize 2048 -validity 3650 -dname CN=lane >/dev/null 2>&1
"$tools/apksigner" sign --ks "$fd/lane.jks" --ks-pass pass:lanelane --out "$fd/fakedist.apk" "$fd/aligned.apk"

# --- the emulator ---------------------------------------------------------------
export ANDROID_USER_HOME=$out/android-home
export ANDROID_AVD_HOME=$ANDROID_USER_HOME/avd
export ANDROID_EMULATOR_HOME=$ANDROID_USER_HOME
rm -rf "$ANDROID_USER_HOME" && mkdir -p "$ANDROID_AVD_HOME"
say "the AVD: $image"
echo no | avdmanager -s create avd -n lane -k "$image" -d pixel_6 --force >/dev/null
cat >> "$ANDROID_AVD_HOME/lane.avd/config.ini" <<EOF
hw.ramSize=4096
hw.cpu.ncore=4
disk.dataPartition.size=6G
hw.keyboard=yes
hw.audioInput=no
hw.camera.back=none
hw.camera.front=none
EOF

emu_pid=
cleanup() {
    if [ -n "${logcat_pid-}" ]; then kill "$logcat_pid" 2>/dev/null || true; fi
    if [ -z "${ANOTHER_IM_LANE_KEEP-}" ] && [ -n "$emu_pid" ]; then
        adb -s emulator-5554 emu kill >/dev/null 2>&1 || true
        sleep 2
        kill "$emu_pid" 2>/dev/null || true
    fi
    adb kill-server >/dev/null 2>&1 || true
}
trap cleanup EXIT

say "the emulator (headless, swiftshader, KVM)"
t_boot=$(now_ms)
emulator -avd lane -no-window -no-audio -no-boot-anim -no-snapshot -wipe-data \
    -gpu swiftshader_indirect -accel on -no-metrics -port 5554 \
    > "$out/emulator.log" 2>&1 &
emu_pid=$!
export ANDROID_SERIAL=emulator-5554
adb start-server >/dev/null 2>&1
booted=
for _ in $(seq 1 300); do
    if ! kill -0 "$emu_pid" 2>/dev/null; then break; fi
    if [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]; then booted=1; break; fi
    sleep 1
done
if [ -z "$booted" ]; then
    result FAIL boot "the emulator did not finish booting in 300 s (build/android-device/emulator.log)"
    tail -20 "$out/emulator.log" >&2
    exit 1
fi
boot_s=$(( ($(now_ms) - t_boot) / 1000 ))
abis=$(adb shell getprop ro.product.cpu.abilist | tr -d '\r')
release=$(adb shell getprop ro.build.version.release | tr -d '\r')
sdk=$(adb shell getprop ro.build.version.sdk | tr -d '\r')
say "booted in ${boot_s} s: Android $release (API $sdk), ABIs $abis"
case ",$abis," in
    *,arm64-v8a,*) ;;
    *)
        result FAIL abi "the system image runs no arm64-v8a code (ABIs: $abis) and the apk is arm64 only: a system image with a native bridge, or an x86_64 build of the apk, is needed"
        exit 1
        ;;
esac
# Quiet the system for the checks: no animations, the screen kept on until
# a check turns it off, no setup wizard's notices.
adb shell settings put global window_animation_scale 0
adb shell settings put global transition_animation_scale 0
adb shell settings put global animator_duration_scale 0
adb shell svc power stayon true
adb shell input keyevent KEYCODE_WAKEUP
adb shell wm dismiss-keyguard >/dev/null 2>&1 || true

say "installing"
adb install -r -g "$fd/fakedist.apk" >/dev/null || { result FAIL install "the fake distributor did not install"; exit 1; }
t=$(now_ms)
if ! adb install -r -g "$apk" > "$out/install.txt" 2>&1; then
    result FAIL install "the apk did not install: $(tail -1 "$out/install.txt")"
    exit 1
fi
say "installed in $(( ($(now_ms) - t) / 1000 )) s"
adb shell pm grant "$pkg" android.permission.POST_NOTIFICATIONS 2>/dev/null || true
# A package never launched is "stopped" and gets no broadcasts; a distributor
# is an app its user opened. One explicit broadcast that includes stopped
# packages (FLAG_INCLUDE_STOPPED_PACKAGES) takes it out of that state.
adb shell am broadcast -f 32 -n "$dist_pkg/.Distributor" -a im.another.testdistributor.PING >/dev/null

adb logcat -c
adb logcat -v threadtime > "$out/logcat.txt" 2>&1 &
logcat_pid=$!

# wait_log <regex> <seconds>: the app's log (all of it, since the lane began) has a line matching.
wait_log() {
    local re=$1 n=$(( $2 * 4 ))
    for _ in $(seq 1 "$n"); do
        grep -qE "$re" "$out/logcat.txt" && return 0
        sleep 0.25
    done
    return 1
}
notices() { adb shell dumpsys notification --noredact | tr -d '\r'; }
# The app's posted notifications, one per line: key|title|text|channel.
app_notices() {
    notices | python3 "$app/tools/android-device/notices.py" "$pkg"
}
js() { node --experimental-websocket --no-warnings "$app/tools/android-device/cdp.mjs" "$cdp_port" "$1"; }

# page_up <seconds>: MainActivity's page answers over DevTools with its bridge.
page_up() {
    local pid sock _
    for _ in $(seq 1 $(( $1 * 2 ))); do
        pid=$(adb shell pidof "$pkg" 2>/dev/null | tr -d '\r' | awk '{print $1}')
        if [ -n "$pid" ]; then
            adb forward --remove "tcp:$cdp_port" >/dev/null 2>&1 || true
            if adb forward "tcp:$cdp_port" "localabstract:webview_devtools_remote_$pid" >/dev/null 2>&1 \
                && [ "$(js "typeof window.AndroidShell === 'object' && document.readyState === 'complete'" 2>/dev/null)" = true ]; then
                return 0
            fi
        fi
        sleep 0.5
    done
    return 1
}
start_app() { adb shell am start -W -n "$pkg/.MainActivity" > "$out/am-start.txt" 2>&1; }

# --- 1. cold start, page, bridge ----------------------------------------------------
page=
if wants start || wants push || wants reply || wants boot; then
    say "1. cold start"
    t=$(now_ms)
    start_app
    total=$(sed -n 's/^TotalTime: //p' "$out/am-start.txt" | tr -d '\r')
    if page_up 120; then
        page=1
        up_ms=$(( $(now_ms) - t ))
        status=$(js "AndroidShell.pushStatus()")
        echo "$status" > "$out/push-status-before.json"
        if echo "$status" | grep -q '\\"available\\":true,\\"via\\":\\"unifiedpush\\"'; then
            wants start && result PASS start "activity drawn in ${total:-?} ms, page and bridge up in ${up_ms} ms; pushStatus: available through UnifiedPush (the fake distributor installed)"
        else
            wants start && result FAIL start "the bridge answered pushStatus=$status"
        fi
    else
        result FAIL start "no page with AndroidShell over DevTools in 120 s (am start: $(tr -d '\r' < "$out/am-start.txt" | tr '\n' ' '))"
    fi
fi

# --- 2. Reply from the shade ------------------------------------------------------------
if wants reply; then
    say "2. Reply from the shade"
    start_app
    if ! page_up 60; then
        result FAIL reply "the page did not come back up"
    else
        key='lane@example.org\u001fbob@example.org'
        stamp=$(( $(now_ms) * 1000 ))
        js "AndroidShell.notify('$key', 'Bob', 'Are you there?', 'lane@example.org', 'bob@example.org', 1, 'Bob', false, false, '[\"lane-r1\"]', '$stamp', '')" >/dev/null
        # The shade pulled down over the app, which stays in front: on a
        # phone with no secure lock (the emulator's) leaving the app closes
        # the messages and seals every notice (DeviceLock, Event.BACKGROUND),
        # and a sealed notice offers no Reply.
        adb shell cmd statusbar expand-notifications
        sleep 2
        words="lane reply $stamp"
        if python3 "$app/tools/android-device/shade.py" reply "Bob" "$words" "$out" ; then
            if wait_log 'anotherim-noticeact' 20 || true; then :; fi
            sleep 3
            app_notices > "$out/notices-reply.txt"
            notices > "$out/dumpsys-notification-reply.txt"
            refused=$(grep -E 'anotherim-noticeact' "$out/logcat.txt" | tail -2 | sed 's/.*anotherim-noticeact: //' | tr '\n' ' ')
            if grep -q "$words" "$out/dumpsys-notification-reply.txt"; then
                result PASS reply "the reply reached the backend through NoticeActions (${refused:-sent}) and the notice shows it: $(grep -m1 -o "text=[^,]*$words" "$out/dumpsys-notification-reply.txt" | head -1)"
            else
                result FAIL reply "the notice does not show the reply ($refused)"
            fi
        else
            result FAIL reply "the shade had no Reply to press for Bob's notice (build/android-device/shade-*.xml)"
        fi
        adb shell cmd statusbar collapse
    fi
fi

# --- 3. a push under deep Doze ----------------------------------------------------------
if wants push && [ -n "$page" ]; then
    say "3. push under Doze"
    vapid=$(node -e "const e=require('crypto').createECDH('prime256v1');e.generateKeys();process.stdout.write(e.getPublicKey().toString('base64url'))")
    tag=lanetag
    acc=lane@example.org
    js "AndroidShell.pushRegister('$vapid')" >/dev/null
    endpoint=
    for _ in $(seq 1 60); do
        status=$(js "AndroidShell.pushStatus()" 2>/dev/null || true)
        endpoint=$(printf '%s' "$status" | python3 -c 'import json,sys; print(json.loads(json.load(sys.stdin)).get("endpoint",""))' 2>/dev/null || true)
        [ -n "$endpoint" ] && break
        sleep 0.5
    done
    if [ -z "$endpoint" ]; then
        result FAIL push "no endpoint from the fake distributor in 30 s ($(grep -E 'fakedist|anotherim-push' "$out/logcat.txt" | tail -3 | tr '\n' ' '))"
    else
        echo "$status" > "$out/push-status.json"
        js "AndroidShell.pushMap('$tag', '$acc')" >/dev/null
        read -r p256dh auth envkey < <(printf '%s' "$status" | python3 -c 'import json,sys; s=json.loads(json.load(sys.stdin)); print(s["p256dh"], s["auth"], s["envelope_key"])')
        summary='{"chat":"alice@example.org","count":2,"account":"lane@example.org","name":"Alice","id":"lane-m1"}'
        body=$(node "$app/tools/android-device/push.mjs" "$p256dh" "$auth" "$envkey" "$tag" "$summary")
        # Out of sight and out of memory, the screen off, deep Doze.
        adb shell input keyevent KEYCODE_HOME
        sleep 2
        adb shell am kill "$pkg"
        sleep 1
        if [ -n "$(adb shell pidof "$pkg" | tr -d '\r')" ]; then
            adb shell am kill "$pkg"; sleep 2
        fi
        alive=$(adb shell pidof "$pkg" | tr -d '\r')
        adb shell svc power stayon false
        adb shell dumpsys battery unplug
        adb shell input keyevent KEYCODE_SLEEP
        sleep 1
        adb shell dumpsys deviceidle force-idle > "$out/doze.txt"
        deep=$(adb shell dumpsys deviceidle get deep | tr -d '\r')
        mark=$(wc -l < "$out/logcat.txt")
        t=$(now_ms)
        adb shell am broadcast -n "$dist_pkg/.Distributor" -a im.another.testdistributor.PUSH --es b64 "$body" >/dev/null
        posted=
        while [ $(( $(now_ms) - t )) -lt $(( push_ms + 5000 )) ]; do
            if app_notices | grep -q 'Alice'; then posted=$(( $(now_ms) - t )); break; fi
            sleep 0.2
        done
        app_notices > "$out/notices-push.txt"
        notices > "$out/dumpsys-notification-push.txt"
        # android-1: posted by the push itself, before the connect-on-push
        # run starts (which, on a phone, may wait minutes for the system's
        # expedited-job quota), not by the run's fallback after it.
        first=$(tail -n +"$mark" "$out/logcat.txt" | grep -m1 -oE 'push: sealed notice posted|connect-on-push: run started' || true)
        if [ "$first" = "push: sealed notice posted" ]; then
            result PASS push-order "the summary was posted by the push itself, before the connect-on-push run started"
        else
            result FAIL push-order "the summary was not posted by the push before the run started (first in the log: ${first:-neither})"
        fi
        if [ -n "$posted" ] && [ "$posted" -le "$push_ms" ]; then
            result PASS push-summary "sealed summary posted ${posted} ms after the distributor's broadcast (the app's process killed before: $([ -z "$alive" ] && echo yes || echo "no, pid $alive"); deep Doze: $deep): $(grep -m1 Alice "$out/notices-push.txt" | cut -f2- | tr '\t' ' ')"
        else
            result FAIL push-summary "no sealed summary within ${push_ms} ms (${posted:+posted after $posted ms; }deep Doze: $deep; app log: $(tail -n +"$mark" "$out/logcat.txt" | grep -E 'anotherim-push|fakedist|connector' | tail -4 | tr '\n' ' '))"
        fi
        if wait_log 'connect-on-push: run ended' 120; then
            ran=$(grep -E 'connect-on-push: run (started|ended)|run over:|no network: the summaries|no headless backend' "$out/logcat.txt" | sed 's/.*: //' | tr '\n' ';')
            if app_notices | grep -q 'Alice'; then
                result PASS push-run "the connect-on-push run started and ended under Doze, the summary still up (no account to connect: $ran)"
            else
                result FAIL push-run "the run ended and the summary is gone with nothing in its place ($ran)"
            fi
        else
            result FAIL push-run "no connect-on-push run ended within 120 s ($(grep -E 'connect-on-push|anotherim-pushconnect' "$out/logcat.txt" | tail -3 | tr '\n' ' '))"
        fi
        # The server's wake for the encrypted rooms on mentions only.
        summary='{"v":2,"kind":"sealed","account":"lane@example.org","id":"lane-s1","any":true,"chat":"team@rooms.example.org","name":"Team","t":'$(now_ms)'}'
        body=$(node "$app/tools/android-device/push.mjs" "$p256dh" "$auth" "$envkey" "$tag" "$summary")
        mark=$(wc -l < "$out/logcat.txt")
        adb shell am broadcast -n "$dist_pkg/.Distributor" -a im.another.testdistributor.PUSH --es b64 "$body" >/dev/null
        words='Somebody was mentioned in Team'
        for _ in $(seq 120); do
            if app_notices | grep -q "$words"; then break; fi
            sleep 1
        done
        app_notices > "$out/notices-sealed.txt"
        notices > "$out/dumpsys-notification-sealed.txt"
        order=$(tail -n +"$mark" "$out/logcat.txt" | grep -oE 'push: a sealed wake, a headless run|connect-on-push: run (started|ended)|notice: somebody mentioned, whom not known' | tr '\n' ';')
        if grep -q "$words" "$out/notices-sealed.txt" && [[ "$order" == "push: a sealed wake, a headless run;connect-on-push: run started;notice: somebody mentioned"* ]]; then
            result PASS push-sealed "nothing for the push, the quiet notice after its run failed ($order $(grep -m1 "$words" "$out/notices-sealed.txt" | tr '\t' ' '))"
        else
            result FAIL push-sealed "no quiet notice, or not after the run (${order:-nothing in the log})"
        fi
        adb shell dumpsys deviceidle unforce >/dev/null
        adb shell dumpsys battery reset
        adb shell input keyevent KEYCODE_WAKEUP
        adb shell svc power stayon true
        adb shell wm dismiss-keyguard >/dev/null 2>&1 || true
        # The shade as a person sees it, both notices in it.
        sleep 2
        adb shell cmd statusbar expand-notifications
        sleep 3
        adb exec-out screencap -p > "$out/shade-push.png"
        adb shell cmd statusbar collapse
    fi
fi

# --- 4. "Stay connected" back after an update -------------------------------------------
if wants boot; then
    say "4. Stay connected after MY_PACKAGE_REPLACED"
    start_app
    if ! page_up 60; then
        result FAIL boot "the page did not come back up"
    else
        js "AndroidShell.setConnectedService(true)" >/dev/null
        sleep 3
        js "AndroidShell.backgroundStatus()" > "$out/background-status.json" 2>/dev/null || true
        adb shell input keyevent KEYCODE_HOME
        before=$(adb shell pidof "$pkg" | tr -d '\r')
        mark=$(wc -l < "$out/logcat.txt")
        t=$(now_ms)
        adb install -r "$apk" > "$out/reinstall.txt" 2>&1
        up=
        for _ in $(seq 1 120); do
            if adb shell dumpsys activity services "$pkg/.ConnectedService" | tr -d '\r' | grep -q 'isForeground=true'; then up=$(( $(now_ms) - t )); break; fi
            sleep 0.5
        done
        adb shell dumpsys activity services "$pkg/.ConnectedService" | tr -d '\r' > "$out/connected-service.txt"
        said=$(tail -n +"$mark" "$out/logcat.txt" | grep -E 'MY_PACKAGE_REPLACED: starting the connected service|no start from' | tail -1 | sed 's/.*: \(MY_PACKAGE\)/\1/')
        after=$(adb shell pidof "$pkg" | tr -d '\r')
        if [ -n "$up" ] && [ -n "$said" ] && [ -n "$after" ] && [ "$after" != "$before" ]; then
            result PASS boot "after the apk was installed over itself (process $before gone) the boot receiver started ConnectedService in the foreground in process $after, ${up} ms after the install began: $(printf '%s' "$said" | sed 's/.*anotherim-connected: //')"
        else
            result FAIL boot "ConnectedService not in the foreground 60 s after the reinstall (receiver: ${said:-silent}; build/android-device/connected-service.txt)"
        fi
    fi
fi

# What the app logged of its own, kept apart from the system's noise.
grep -E 'anotherim|fakedist|AndroidRuntime|FATAL' "$out/logcat.txt" > "$out/app-log.txt" || true
if grep -q "FATAL EXCEPTION" "$out/logcat.txt"; then
    result FAIL crash "a FATAL EXCEPTION in the log: $(grep -A2 'FATAL EXCEPTION' "$out/logcat.txt" | head -3 | tr '\n' ' ')"
fi
say "results (build/android-device/results.txt):"
cat "$results"
[ "$fails" -eq 0 ]
