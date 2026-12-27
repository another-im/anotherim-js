#!/usr/bin/env bash
# droid.sh boot|js EXPR|shot NAME|signin|halt : the Android participant, in the container b3g-droid.
# What it plays is recorded outside Android, by the emulator's gRPC (emuaudio.py), what it shows too (emushot.py). Its microphone is a tone of
# 300 Hz made by the emulator's audio layer, below Android's framework and the app. Not PulseAudio: with it Android's audio layer ended in
# "pcm_readi/pcm_writei: I/O error", now one way, now the other.
# A call takes a steady tone for a hum and stills it after a while, so Android's own microphone switch is turned off every other second (pulse).
set -uo pipefail
pkg=im.another.messenger; export ANDROID_USER_HOME=/tmp/ah ANDROID_AVD_HOME=/tmp/ah/avd ANDROID_EMULATOR_HOME=/tmp/ah ANDROID_SERIAL=emulator-5554; mkdir -p $ANDROID_AVD_HOME
js() { node --experimental-websocket --no-warnings /dev-tools/cdp.mjs 9333 "$1"; }
say() { echo "$(date +%T) bob: $*"; }
fwd() { local p; p=$(adb shell pidof $pkg | tr -d '\r' | awk '{print $1}'); [ -n "$p" ] && adb forward tcp:9333 localabstract:webview_devtools_remote_$p >/dev/null 2>&1; }
page() { for _ in $(seq 1 120); do fwd && [ "$(js "!!document.querySelector('aim-app-shell')?.store" 2>/dev/null)" = true ] && return 0; sleep 1; done; say "no page"; return 1; }
case $1 in
boot)
  WIPE=; [ -e $ANDROID_AVD_HOME/rtc.avd ] || { WIPE=-wipe-data; echo no | avdmanager -s create avd -n rtc -k "$ANOTHER_IM_EMULATOR_IMAGE" -d pixel_6 --force >/dev/null
  printf '%s\n' hw.ramSize=4096 hw.cpu.ncore=6 disk.dataPartition.size=6G hw.keyboard=yes hw.audioInput=yes hw.audioOutput=yes hw.camera.back=none hw.camera.front=${CAMERA:-emulated} >> $ANDROID_AVD_HOME/rtc.avd/config.ini; }
  rm -rf $ANDROID_AVD_HOME/rtc.avd/*.lock;
  QEMU_AUDIO_DRV=wav QEMU_WAV_PATH=/dev/null emulator -avd rtc -no-window -grpc 8554 -append-userspace-opt androidboot.audio.tinyalsa.simulate_input=1 -camera-front ${CAMERA:-emulated} -no-boot-anim -no-snapshot $WIPE -gpu swiftshader_indirect -accel on -no-metrics -port 5554 </dev/null >/run3/emulator.log 2>&1 &
  adb start-server >/dev/null 2>&1
  for _ in $(seq 1 240); do [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] && break; sleep 1; done
  say "booted: Android $(adb shell getprop ro.build.version.release | tr -d '\r')"
  adb shell svc power stayon true; adb shell settings put global hide_error_dialogs 1; adb shell input keyevent KEYCODE_WAKEUP; adb shell wm dismiss-keyguard >/dev/null 2>&1
  [ -n "$WIPE" ] && adb install -r -g /app.apk >/tmp/install.txt 2>&1 || { [ -z "$WIPE" ] || { cat /tmp/install.txt; exit 1; }; }
  adb push /ca.crt /data/local/tmp/ca.crt >/dev/null; adb shell am start -W -n $pkg/.MainActivity >/dev/null; page && say "the app's page is up";;
signin)
  if [ "$(js "'bob@rtc4.test' in (document.querySelector('aim-app-shell').store.state.connState || {})")" != true ]; then
  adb shell run-as $pkg mkdir -p files; adb shell run-as $pkg cp /data/local/tmp/ca.crt files/rtc4-ca.crt
  for kv in "tls_ca_file:/data/user/0/$pkg/files/rtc4-ca.crt" olm_enabled:1 matrix_rtc_private_focus:1; do
    say "setting ${kv%%:*}: $(js "(async () => { try { await document.querySelector('aim-app-shell').store.api.wire.setting.set({key: '${kv%%:*}', value: '${kv#*:}'}); return 'set'; } catch (e) { return String(e.message || e); } })()")"; done
  P=$(sed -n 's/^xmpp_bob=//p' /accounts.env)
  [ "$(js "document.querySelector('aim-app-shell')?.store ? 1 : 0")" = 1 ] || { say "no page"; exit 1; }
  js "(() => { document.querySelector('aim-app-shell').store.signIn('bob@rtc4.test', '$P', '', {host: 'rtc4.test', port: '5222'}); return 1; })()" >/dev/null; fi
  for _ in $(seq 1 90); do [ "$(js "document.querySelector('aim-app-shell').store.state.connState['bob@rtc4.test'] === 'connected'")" = true ] && { say "signed in"; exit 0; }; sleep 1; done; say "not signed in"; exit 1;;
page) page;;
pulse) echo $$ > /tmp/tone.pid; while :; do adb shell cmd sensor_privacy disable 0 microphone; sleep 1; adb shell cmd sensor_privacy enable 0 microphone; sleep 1; done >/dev/null 2>&1;; # from here, not in Android: a loop there died now and then
halt) adb emu kill >/dev/null 2>&1; for _ in $(seq 20); do pgrep qemu-system >/dev/null || break; sleep 1; done; pkill -9 qemu-system; pkill paplay; true;;
start) adb shell am start -W -n $pkg/.MainActivity >/dev/null; page;;
js) fwd; js "$2";;
shot) shift; n=$1; shift; python3 /kit/emushot.py "/run3/$n.png" "$@";;
adb) shift; adb "$@";;
esac
