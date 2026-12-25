# Android: the device lane

The Kotlin side of the shell is tested on the JVM (`src/test`: plain JUnit
for the pure parts, Robolectric for the activity, the notices, the
services and the push worker; `make coverage-android`). What Robolectric
only imitates is what has broken on phones: background start rules,
Doze, the notification shade, broadcasts to a process that is not
running, the WebView's bridge. The device lane runs the real apk on a real
Android for those (the shell audit of 2026-11-02, android-9).

```
make test-android-device
```

It needs the debug apk, which the android image makes:

```
ANOTHER_IM_ANDROID_DEBUG=1 make bundle-android     # dist/another-im-tauri-<version>-debug.apk
```

A debug build because the lane reads the app's files with `run-as` and
drives its page over the WebView's DevTools socket, and a release build
allows neither. The Kotlin, the Rust library and libtacky are the same code
as the release; only R8 and the debug flags differ.

## What runs

`docker/run.sh emulator` builds `docker/android-emulator.Dockerfile` (the
android image plus the emulator and an Android 15 system image) and hands in
the host's `/dev/kvm`. Without KVM the lane prints a `SKIP` line and exits
0: an emulator without it takes too long to boot to be worth waiting for.

`docker/android-emulator.sh` then:

1. builds the fake distributor (`tools/android-device/fake-distributor`, two
   files, compiled with the SDK's javac/d8/aapt2 and signed with a
   throwaway key) and creates a fresh AVD under `build/android-device`;
2. boots the emulator headless (`-no-window`, SwiftShader, no snapshot,
   wiped data) and checks that the image runs arm64 code;
3. installs the distributor and the apk, grants notifications, and runs
   the checks, each from outside the app the way the system or a person
   would:

| check | what it does | what it asserts |
|---|---|---|
| `start` | cold start of MainActivity; the page over DevTools | the page answers with `AndroidShell`; `pushStatus()` sees a UnifiedPush distributor |
| `reply` | the page posts a chat's notice (`AndroidShell.notify`); the shade is pulled down over the app; Reply is tapped, words typed, Send (UI Automator's dump, `input`) | the reply reaches the backend through NoticeActions (with no account the backend refuses it), and the notice shows the words ("Not sent: …") |
| `push` | the page registers with the distributor (`pushRegister`, a fresh VAPID key) and maps a tag to an account; the app is killed (`am kill`), the screen turned off, the device forced into deep Doze (`dumpsys deviceidle force-idle`); a push is sent through the distributor (`am broadcast` to it, which sends the connector's MESSAGE) | the sealed summary ("Alice", "2 new messages") is in `dumpsys notification` within 10 s (`push-summary`), posted by the push before the connect-on-push run starts (`push-order`, android-1); the run starts and ends under Doze and the summary stays up (`push-run`); a sealed wake whose sender mentioned somebody shows nothing until its run has failed, then "Somebody was mentioned in Team" on its low channel (`push-sealed`) |
| `boot` | "Stay connected" switched on through the bridge (`setConnectedService`), the apk installed over itself | MY_PACKAGE_REPLACED reached BootReceiver, and ConnectedService runs in the foreground in the new process (android-5; a reboot's BOOT_COMPLETED takes the same path, slower) |

Any `FATAL EXCEPTION` in the log fails the run too.

The push is built as production builds it (`tools/android-device/push.mjs`):
the summary sealed in mod_apush's envelope to the app's envelope key,
inside apushd's `{"v":2,"kind","t","enc"}` body, encrypted for the
subscription as RFC 8291 aes128gcm with the keys the connector gave the
app. So the connector's decryption, the Rust opening of the envelope and
the Kotlin notice all run for real.

## Results

`build/android-device/`: `results.txt` (one `PASS`/`FAIL`/`SKIP` line per
check with the measured times), `logcat.txt` (all of it) and `app-log.txt`
(the app's and the distributor's lines), the notification dumps each check
read, the shade's UI dumps (`shade-*.xml`) and `emulator.log`. The exit
status is 0 when every check passed.

Knobs (environment): `ANOTHER_IM_DEVICE_APK` an apk other than the newest
debug one in `dist/`; `ANOTHER_IM_LANE_ONLY=start,reply,push,boot` some of
the checks (always in that order); `ANOTHER_IM_LANE_PUSH_MS` the summary's
deadline (10000); `ANOTHER_IM_LANE_KEEP=1` leaves the emulator up.

A run takes about 75 s on a 32-core host with KVM (boot ~30 s, the checks
~40 s). It is a gate for releases, not for every commit. It does not run
beside another Android build or emulator on the same machine.

## The system image

Android 15 (API 35), x86_64, with Google APIs. x86_64 because an emulator
runs only a guest of the host's architecture at native speed; Google APIs
because only those images carry the native bridge that runs arm64 code on
an x86_64 guest. The AOSP image without Google APIs lists `x86_64` alone,
and the apk is arm64-only (libtacky-android.a and the prebuilt libwebrtc
are built for aarch64), so on it nothing would install. With the bridge
the lane runs the very libraries a phone runs, translated. The image's
Play services are older than Firebase asks for, so the app offers no
Google push there and registers with the lane's own distributor.

## What it does not cover yet

- **The run's notices replacing the summary.** There is no XMPP server in
  the lane, so the connect-on-push run finds no enabled account and ends;
  the check asserts that it ran under Doze and left the summary up. With a
  server in the container (an account, a message waiting) the same check
  would assert the readable notice replacing the summary quietly.
- **A reply that is sent.** Likewise the backend refuses the reply (no
  account); the check asserts the path from the shade to the backend and
  back to the notice, not the stanza on the wire.
- **The fingerprint.** The emulator has no secure lock screen, so the
  presence key is the plain-key fallback and leaving the app closes the
  messages (DeviceLock's "no secure lock" policy). Unlock-bound keys,
  BiometricPrompt and the relock after a swipe need a PIN and an enrolled
  finger (`adb emu finger touch`), which the lane does not set up.
- **An incoming call over a dark screen** (full-screen intent) and a renderer
  kill (RendererGuard), which android-9 lists as further flows.

## Timing a start

A start's stages can be timed on any phone, release builds included:

    adb shell setprop debug.anotherim.trace 1      # until the phone restarts
    adb logcat -c
    # start the app the way it is slow (after an hour away: swipe it from
    # Recents first, or wait), unlock it, wait for the chats
    adb logcat -v threadtime -d | grep -E 'ActivityTaskManager|Start proc|anotherim'

The shell says its steps under the tag `anotherim-start` (`run`, `setup`,
`tacky`, `window`, `ready`, `first-frame`, milliseconds from its start),
the system says when the process started and when the window was drawn,
and the page writes its own line into the app's log (Settings, Export log)
as `start: page=… script=… begun=… storage-locked=… device-open=… prompt=…
storage-call=… storage-unlocked=… open=… list=… connected=… synced=…`,
milliseconds from the shell's start, with the requests it waited for
(`start requests:`). `adb shell setprop debug.anotherim.trace 0` turns it
off.

`tools/perf/android-cold-start.sh` does the same on the emulator of this
lane against libtacky's ejabberd rig: the debug apk signed in, killed, a
backlog sent, started again, each round's timeline printed (the script's
header says how). The emulator runs the arm64 libraries through its
native bridge, several times slower than a phone's own CPU for the
backend; compare its rounds with each other, not with a phone.
