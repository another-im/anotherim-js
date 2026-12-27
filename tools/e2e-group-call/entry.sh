#!/bin/bash
# entry.sh: a participant's container: a sound system whose played sound can be recorded (sink "out"), a screen, then nothing
export XDG_RUNTIME_DIR=/tmp/xdg; mkdir -p $XDG_RUNTIME_DIR; chmod 700 $XDG_RUNTIME_DIR
mkdir -p /tmp/pulse; pulseaudio --kill 2>/dev/null; rm -rf /tmp/xdg/pulse /tmp/.X*-lock
pulseaudio -n --daemonize=yes --exit-idle-time=-1 --disallow-exit --log-target=file:/tmp/pulse.log \
  -L "module-native-protocol-unix auth-anonymous=1 socket=/tmp/pulse.sock" -L "module-native-protocol-unix auth-anonymous=1 socket=/tmp/pulse/native" -L "module-null-sink sink_name=out rate=48000 channels=2" \
  -L "module-null-sink sink_name=mic rate=48000 channels=2" -L "module-remap-source master=mic.monitor source_name=micsrc"
export PULSE_SERVER=unix:/tmp/pulse.sock; pactl set-default-sink out; pactl set-default-source micsrc
[ -z "${XVFB-}" ] || { Xvfb :7 -screen 0 1280x900x24 -nolisten tcp >/tmp/xvfb.log 2>&1 & }
touch /tmp/up; exec sleep infinity
