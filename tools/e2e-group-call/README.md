# One group call of an Android phone, a browser and a Matrix client

Three real clients in one encrypted call of a Matrix room, and a table of what each of them hears and sees of the others:

| who | client | sound | picture |
|---|---|---|---|
| bob | our Android app, a debug apk, in an emulator | 300 Hz | green |
| vera | our web client in Chromium | 660 Hz | blue |
| mona | Element Web with Element Call in Chromium | 880 Hz | red |
| (iOS) | nobody: the place is empty, and the table says so | | |

Each picture has a strip of six cells that counts, so a still picture fails.

## Run it

It needs the MatrixRTC stand (its STAND.md): Synapse, LiveKit, Element Web and an XMPP server with a Matrix gateway, in podman, on one machine with KVM.

    APK=/path/debug.apk WEBDIR=/path/dist/web ./run.sh base     the 12 cells, about 4 minutes
    APK=/path/debug.apk WEBDIR=/path/dist/web ./run.sh          and all the rest, about 25 minutes

- `APK`: a debug build (`ANOTHER_IM_ANDROID_DEBUG=1 make bundle-android`); left out, the newest in `dist/`. `WEBDIR`: a `make web`; left out, what
  the stand serves at `app.rtc4.test`.
- `STAND`, `WORK` (both must be set): the stand's folder; where the runs go (`WORK/run/DATE/TABLE.txt`, with the sounds and pictures of each measuring).
- `KEEP=1` leaves the three running, `WARM=1` takes them so. `NOTE="..."` is a line for the table.

`./run.sh stop` ends a run that is going: by the numbers of the processes it started, which it keeps in `WORK/run/run.pid`, and by the names of its own
containers. Never by a pattern: `pkill -f run.sh` also hits the TURN server's container of any other test on the machine (27 December 2026: it did).

Exit 0 only when every cell is right and every control is as it must be. It starts the stand only if that is down, and it takes no other container than
its own (`b3g-*`). One run at a time: bob, vera and mona are the stand's accounts. It does not start with the machine's load over 80.

## What it does

All three in the call, begun by mona; mona hands out a wrong key (ours must get nothing of her); vera muted, bob muted, bob's camera off; one leaves and
comes back; begun by vera and by bob, the third 20 s late; each of them 20 s without network; bob and vera with a join that stands still for 12 s, longer
than the gateway's 8 s. Ours join by the room's Join and the Camera button; they begin a call by the API, for there is no button for it.

`wifi.sh off|on` alone, with the three running: bob goes from Wi-Fi to mobile data in the call, or back.

`loss.sh WHO SECONDS AFTER` alone, with the three running: a mark a second of what the others play of WHO, whether LiveKit resumed the session or made a
new one, and how long WHO's membership was out of the room.

## How it measures, and what that is worth

- Sound: what a client plays, recorded behind it: the browsers' sound output, the emulator's from outside Android. Right is the sender's tone at -35 dBFS
  or more, for 40 % of the time (bob's 20 %).
- Picture: what the screen shows, the emulator's read from outside Android, since the app keeps itself out of screenshots.
- bob's microphone is not a file: feeding one in did not work. It is a tone of the emulator's sound layer, below the app. The call's noise suppression
  stills a steady tone, so while something is measured Android's own microphone switch turns it off and on each second.
- A second look is taken when the first is not right, and the table says so. The emulator's sound card hangs now and then (`pcm_writei: I/O error`): then
  bob goes out and comes in, and the table says that too. When the others see bob and do not hear him, he is
  looked at up to five times without being touched, and the table says at which look he was heard.
- An emulator is no phone, and none of this says anything about a loudspeaker, echo, a mobile network, sleep or heat.
- The wrong-key control is a switch in Element's storage. The script takes it off at its start and its end; after a `kill -9` it stays on, and mona is
  then unheard by ours in whatever is done with her next.
