# Calls on Android: the native surface

The web and desktop clients draw a call inside the page: the `call` sheet
(`ui/src/views/call-view.ts`, every state from ringing to ended) and the
strip it minimizes to (`call-dock.ts`, which opens the sheet for every new
call). On a phone that is not enough -- the page is asleep in the background, nothing
rings over a locked screen, and a call is dropped with the app the moment
it leaves the foreground. So the Android app has a native surface around
the same page, and the page's own call UI stays exactly as it is
everywhere, the Android app in front included.

## What runs where

```
 push (UnifiedPush, kind voip)         backend (libtacky, in-process)
   PushServiceImpl.onMessage              calls <Incoming|Outgoing|Active|Ended|Failed>
          |                                     |  app.rs: the emit callback
          v                                     v  native_calls.rs: call_events.rs picks the five
   CallsShell.coordinator.pushRinging      NativeCalls.onCallEvent  --post-->  main thread
          \_______________________________________/
                              |
                     CallCoordinator  (pure Kotlin; src/test runs it on the JVM)
                    /        |         \
          CallNotifier   CallBackend    Scheduler
         (CallUi impl)   (NativeCalls.request → native_calls.rs → app.rs shell_request → tacky_send)
          |     |    \
   ringing   ongoing  missed                page (WebView)
   notification  CallService (FGS)          state/native-calls.ts  <-- bridge --> MainActivity.ShellBridge
   + IncomingCallActivity   + CallAudio       views/call-view.ts (speaker button)
   (full-screen intent)                       views/notifications-sheet.ts (lock-screen row)
```

| piece | file | what it is |
|---|---|---|
| `call_events.rs` | `src-tauri/src/` | which backend frames are a call's life: `["event","calls",<Incoming\|Outgoing\|Active\|Ended\|Failed>,{...}]`, as name and argument text; plain `std`, `make test-shell` |
| `shell_frames.rs` | `src-tauri/src/` | the shell's own requests to the backend: `shell-N` tokens, replies taken off the stream before the page sees them; plain `std`, `make test-shell` |
| `native_calls.rs` | `src-tauri/src/` | Android only: the JNI entries `NativeCalls.attach` (resolves the VM, a global ref to the class and `onCallEvent`'s method id, once, on the Java thread) and `.request`, and `on_frame`, which attaches the backend thread and calls the cached static method; see "The JNI contract" below |
| `app.rs` | `src-tauri/src/` | `shell_request` (a frame of the shell's, 30 s wait), the emit callback delivering shell replies and calling `on_frame`; `tacky_send` refuses a page frame with a `shell-` token |
| `NativeCalls.kt`, `CallEvent.kt` | `gen/android/.../im/another/messenger/` | the JNI class (`attach`/`request` instance methods, `onCallEvent` `@JvmStatic`); `onCallEvent` posts to the main looper and returns -- the emit callback must not block or re-enter the backend; `CallEvent.parse` reads the event's JSON for the coordinator, plain Kotlin |
| `CallCoordinator.kt` | | the decisions: calls by sid, pushed calls by account+caller, Answer/Decline/Hang up, the page's own answer, in front or not, the 30 s push deadline; behind `CallUi`, `CallBackend`, `Scheduler` |
| `CallsShell.kt` | | one coordinator per process over `CallNotifier`, the JNI backend (requests on their own thread) and the main looper; made by whichever entry runs first |
| `CallNotifier.kt` | | the notifications: `CallStyle.forIncomingCall` with the ringtone channel, `FLAG_INSISTENT` and the full-screen intent; `CallStyle.forOngoingCall` with Hang up, Mute/Unmute and the chronometer; a missed call; the Android 14 full-screen permission query/setting; with notifications off, `IncomingCallActivity` started directly and the service started all the same |
| `RingService.kt` | | the ringing call's foreground service, `phoneCall`: it holds the ring's own `CallStyle` notice (the same id CallNotifier posted), which makes it the system's call notification -- pinned on top, coloured, Decline and Answer showing on the lock screen too (r14: without it, and with Android 14+ withholding the full-screen intent, the ring was demoted to a collapsed message notice); lets go when the call stops ringing here, stopping itself after its `startForeground` |
| `FullScreenOffer.kt` | | a call that rang while Android 14+ withheld `USE_FULL_SCREEN_INTENT` makes a one-time offer due; the next resume of the app, unlocked and with no call, asks once (Allow opens the system's setting) |
| `CallFaces.kt` | | the caller's face for the notices' Person: their picture cut round, or their initial on its colour |
| `CallService.kt` | | the ongoing call's foreground service, `phoneCall` (+ `microphone`, + `camera` for video, where granted); holds `CallAudio` for its life; an update the system refuses from the background keeps the types the service has and changes only its notice |
| `GroupCallService.kt` | | the same for a group call or voice channel we are in, a service and a notice (with Leave) of its own; "Group calls" below |
| `CallAudio.kt` | | audio focus for voice communication (lost to another app's call: the call is held, and resumed when it comes back), `MODE_IN_COMMUNICATION`, the route picked (`earpiece`, `speaker`, `wired`, `bluetooth`) and the routes there are, reported to the page, and the proximity wake lock on the earpiece of a voice call |
| `IncomingCallActivity.kt` | | the full-screen incoming call over a locked or dark screen, drawn as the page's call screen (`call-view.ts`): name and status line on top, the face in the middle, Decline (red, left) and Answer (green, right) as round buttons; needs no backend and no page |
| `CallActionReceiver.kt` | | Decline, Hang up, Mute and a group call's Leave from the notifications' buttons |
| `MainActivity.kt` | | `NativeCalls.attach()` before the backend starts; `inFront` to the coordinator; `ACTION_ANSWER` (permissions, then answer, shown over the lock screen) and `ACTION_OPEN_CALL`; the bridge's call half |
| `PushServiceImpl.kt` | | a `voip` push with a caller rings through the coordinator instead of a plain notice |
| `state/native-calls.ts` | `ui/src/` | the page's end: `callAccepted`, the microphone request, `__anotherCallOpen`, the audio route; a null object outside the Android app |
| `state/group-call-shell.ts` | `ui/src/` | the page's end for group calls: the name for the notice, the camera out of sight, the calls a new page finds up |
| `state/android-shell.ts` | `ui/src/` | the bridge's call methods and callbacks; `callShell()` answers null unless every one is there |
| `views/call-view.ts` | `ui/src/` | the speaker button, drawn only where `nativeCalls(store).available` |
| `views/notifications-sheet.ts` | `ui/src/` | the "Allow calls over the lock screen" row, only where Android 14 withholds the permission |

The backend is the one source of a call's life for Kotlin. The page is
not asked, because in the background the WebView is paused
(`WryActivity.onPause` → `WebView.onPause`) and runs no script until the
activity resumes; a `calls <Incoming>` relayed by the page would arrive
when the person opened the app, which is too late to ring. So Rust reads
the five events off the emit callback and Kotlin's Answer, Decline and
Hang up go to the backend as frames of the shell's own (`shell_request`),
whose replies never reach the page. What the page tells the shell is only
what the backend does not say: that the page answered a call itself (the
sheet's or the strip's Answer), the speaker switch, and a microphone
request ahead of answering.

**A video call out of sight** (#211). The page is paused with the
activity, and Android may take the camera from an app in the background:
the peer was left with our last frame, frozen, and our picture of theirs
stood still when the app came back. So the page turns a video call's
camera off on purpose when it goes out of sight (`visibilitychange`,
`Calls.setAway` from `state/native-calls.ts`: `calls set_video` off, a
Jingle `<mute/>`, which the peer shows as the camera off), and when it is
back turns it on again and says the preferred camera again, which makes
libtacky open the camera afresh (`apply_preferred_camera`); the peer's
and our own frame streams are asked for afresh (`call-media.ts`
`resumeSinks`, `NativeVideo.restart`). The sound is the backend's and
goes on throughout. A picture-in-picture window is not there yet.

## Group calls

A group call (Muji, MatrixRTC) or a voice channel rings nothing and is not
in Telecom, but Android cuts its microphone too once the app is out of
sight. So Rust hands Kotlin `groupcall <State>` as well (`call_events.rs`
`group_event`), and while its phase is `joining` or `live`
`CallCoordinator.groupState` holds `GroupCallService`: `phoneCall`,
`microphone` and, once the call had video, `camera`, where granted. It
starts at the join, with the app in front, as Android asks of a service
that uses the microphone; what changes later out of sight changes the
notice alone, never a second `startForeground`. The notice says the
call's name and time; Leave asks `groupcall leave`, and notice and service
go when the backend says we are out. A tap shows the call.

It is a service of its own, so a one-to-one call that ends beside it (on
another account; on the same one libtacky leaves the group call itself)
takes nothing away. Answer on the native surface leaves the group calls, as
the page does. The call outlives the page: swiped from Recents or loaded
anew, the page reads the calls we are in (`groupcall get`). Our camera goes
off out of sight and comes back, as in a one-to-one call.

Not there: audio focus, the communication mode and the routes (`CallAudio`
is the one-to-one calls'). libtacky holds the close of the messages back for
these calls too, through a server or not, as for a one-to-one call.

## The JNI contract (and the crash it once caused)

The first signed build died the moment a call started: `SIGSEGV` in
`art::ClassLinker::VerifyClass` under `GetStaticMethodID`, on the backend's
pthread, reading an address that looked like string bytes. The cause was
on the Rust side of `attach`. `attach` and `request` are `external fun`s of
the Kotlin `object NativeCalls` without `@JvmStatic`, so they are *instance*
methods and JNI's second argument to them is the singleton
`NativeCalls.INSTANCE`, not a `jclass`; Rust took it for the class, kept a
global reference to the instance, and later handed it to
`GetStaticMethodID` as a class. ART, verifying what it had been told was a
class, read into the object's fields and crashed. (The Kotlin class itself
was already initialised on the main thread; nothing in it needs a Looper.)

What holds now, pinned by `NativeCallsTest` on the JVM and by the
module docs on both sides:

- `attach(this)`: `GetObjectClass(this)` is the class; a **global
  reference** to it, the **`JavaVM`** and the **method id** of
  `onCallEvent` (`(Ljava/lang/String;Ljava/lang/String;)V`) are resolved
  once, on the Java thread, and kept together in one `OnceLock`. Nothing
  else crosses threads: a `JNIEnv` is per thread and is never stored.
- `on_frame`, on the backend thread: `attach_current_thread()` for that
  thread's env, two local strings, `CallStaticVoidMethod` with the cached
  id on the global class reference, detached again when the guard drops.
  No `FindClass` from a native thread (its class loader would not find an
  app class), no method lookup there either.
- `attach` and `request` stay instance methods (`NativeCallsTest` fails if
  one becomes `@JvmStatic`, since Rust would then be handed a
  `java.lang.Class` and take *its* class); `onCallEvent` stays `@JvmStatic`
  with that exact descriptor, and the R8 rules keep the class, `INSTANCE`
  and every member as written.

A phone test of this fix should confirm: a call placed from the app
starts and connects without a native crash (the ongoing notification
appears -- that is `<Outgoing>`/`<Active>` reaching Kotlin through the
fixed path); an incoming call while the app is in the background rings
the native notification (`<Incoming>` through the same path); and
`logcat` shows no `JNI DETECTED ERROR` or `NoSuchMethodError` for
`onCallEvent`.

## What the person sees

**App in front.** As before: the page's `call` sheet, rung in by the dock,
minimizable to the strip. The coordinator knows the call too (`inFront` is true) but
shows no ringing notification. When the call is up -- answered in the
page, or placed from it -- the ongoing notification and `CallService` come
up, so leaving the app mid-call keeps the call and the microphone alive;
its Hang up ends the call, its Mute turns the microphone's gain to 0 and
the call's own mute on (`calls set_mute`, which the peer hears of; the
page's Mute follows, and the page's mute turns it to Unmute), as a
headset's or a car's mute does; each of them undoes the others'. Tapping it
returns to the call view. The call view has a speaker button on Android
(the earpiece is the default, as for the phone app, and a headset takes
the call: a Bluetooth one connected at the start or during the call is
asked for as the communication device, which the system never picks by
itself, and a wired one the system routes to; either shows as the
button's label), and its settings list every route there is (Phone,
Speaker, Headset, Bluetooth) to pick one; a headset switched off falls
back to the earpiece. On the earpiece of a voice call the proximity sensor turns the
screen off at the ear. A cellular call taking the audio puts ours on hold
(`calls set_hold`) until it gives the audio back. With the app's
notifications off, a ringing call opens the lock-screen call screen
directly, which then rings and vibrates itself; the system may refuse an
activity started from the background, and then only the page, in front,
shows the call. Before a call is answered the system's microphone
dialog shows if the permission was never granted (and the camera's for a
video call), while the call is still ringing.

**App in the background, screen on and unlocked.** The backend is alive in
the process (the activity exists, paused). `calls <Incoming>` reaches the
coordinator through Rust; a heads-up `CallStyle` notification rings with
the system's call ringtone and vibration, looping until it is taken down,
with Answer and Decline. Answer opens the app on the call (the page's
`call` sheet, through `__anotherCallOpen`; the dock opens it for a new call
as well, and `ui.open` dedups); Decline sends `calls reject`
without opening anything. A call that rang out shows "Missed call"
under the caller's name (`<Ended>` with outcome `missed`), one notice a caller
with the count (`MissedCalls.kt`); one answered on another device shows
nothing. If a ringing call is on the page when the app goes to the
background, the notification comes up then, and goes again when the app
comes back.

**Screen locked or off.** The same notification's full-screen intent
starts `IncomingCallActivity` over the lock screen (`showWhenLocked`,
`turnScreenOn`): the caller, Answer, Decline. Answer starts `MainActivity`
over the lock screen too (it sets `showWhenLocked` for the call and clears
it when no call is left), asks for the microphone if needed, and answers
through the backend; the page shows the call view when it is up. The
activity finishes by itself when the ringing ends however it ends.

**Push-woken (the app was not running).** The distributor starts the
process for the `voip` push; there is no activity, so no Tauri app and no
app backend. `PushServiceImpl` opens the push's sealed summary and the
coordinator rings at once from it -- the caller's bare JID under the key
`ring:<acc>\u001f<caller>`, no sid -- and arms a 30 s deadline
(`PUSH_RING_MS`). It also asks for a connect-on-push run
(`PushConnectWorker`, docs/push.md), unless "Stay connected"'s headless
session already runs: the run starts the backend headless, connects, and
receives the XEP-0353 propose the server held, and it stays up while a
call rings (`PushConnect.RINGING_MAX_MS`, 150 s at most) and for as long
as one answered on it lasts (`CallCoordinator.inCall`: from a headset the
app may never come up to take the backend over). The propose's
`<Incoming>` carries the same key, so it replaces the push's entry in
place. From here:

- Answer (the heads-up notification, `IncomingCallActivity` over the lock
  screen, or a headset button through Telecom): the coordinator sends
  `calls accept` the moment the propose arrives, through whichever backend
  has it; `MainActivity`, started by Answer, takes the run's backend over
  and tells the page the sid to show;
- Decline: the expected call is marked declined and the notification goes;
  when the propose arrives the run's backend sends `calls reject`, so the
  caller sees the call declined rather than ringing out;
- nothing is pressed: the notification rings for 30 s, then goes, and
  "Missed call" is shown for the caller.

**Answered on another device** (the user, 2026-11-18: "when I accepted
the call on the PC, the phone kept ringing for quite a long time"). The
push's ring carries the summary's call id (`id`, the XEP-0353 sid) and
stops, wherever the propose is:

- the backend's `<Ended>`/`<Failed>` for that sid ends it, though no
  `<Incoming>` came: a session that was not on the stream when the call
  came (the process killed, a resume refused) never gets the propose live,
  and libtacky (1.2.21) reads the call's end from the archive's catch-up
  instead -- another device of ours took or declined it (`other_device`:
  nothing shown) or the caller gave up (`missed`: "Missed call");
- a `callend` push (anotherim-server's mod_apush, through apushd at FCM
  high priority) for that sid ends it at once, the backend's own ring too:
  sent when another resource of the account sends `<proceed/>`,
  `<accept/>` or `<reject/>` for a call it pushed, or the caller
  `<retract/>`s (`reason` `retracted`: "Missed call"); nothing is shown or
  woken for it (`PushServiceImpl`, `PushRoute.isCallEnd`);
- a push for a sid already over here (FCM landing after the stream brought
  the propose and the other device's answer) rings nothing and starts no
  run (`CallCoordinator.pushRinging` answers false);
- a propose for a sid already over here (the headless run a push queued
  connects after the `callend`, and offline storage hands it the propose
  while it is still inside the offer) rings nothing either and reaches
  no Telecom entry (`CallCoordinator.incoming`); and Answer or Decline
  pressed on one call's push is carried out only on the propose of that
  sid (or of a push that named none), not on the same caller's next call.

No call rings here longer than libtacky's offer timeout (`offer_timeout`,
60 s unset), which `CallsShell.readOfferTimeout` reads at each incoming
call (`CallCoordinator.ringMaxMs`): a backend frozen again, or one whose
`<Ended>` never comes, rings out as missed then.

If the run is deferred past the ring (Android's expedited quota spent),
the propose comes later or not at all, and the call goes as before: a
decline then reaches nobody until the app is opened.

When the app's process *is* running in the background and a push arrives
anyway (the stream hibernated), the coordinator also pokes the backend
with `conn network_changed`, so it re-dials and the propose comes through
the live session; the push's ring and the propose's are one notification.

## The store over the lock screen: the call tier only

Since the split vault (the split-vault design, 2026-10-20; docs/push.md,
"Unlocked by this device") an encrypted store has two tiers: the call
tier, `accounts.db`, opened by this phone's ungated key K1
(`DeviceUnlock.kt`), and the main tier, every account's `<jid>.aps`,
opened only by the presence key K2 (`PresenceUnlock.kt`), which the
Keystore releases only through the person's fingerprint, face or screen
lock. Answering over the lock screen opens the call tier and nothing
more:

- Answer (on `IncomingCallActivity` or the notification) starts
  `MainActivity` over the lock screen (`answerCall`: `showWhenLocked`,
  `__anotherOverLockScreen`), which starts the backend; the window goes
  over the keyguard only once `storage status` says `call` or `locked`,
  or where no backend runs yet (a cold start), never at once and never on
  no answer (`DeviceLock.tier`; a silent backend is asked again every two
  seconds while the call is up, the window behind the keyguard); the page's storage
  gate asks the bridge for `open` (K1, no prompt), and a split store lands
  in status `call`: libtacky builds call-only clients (presence, caps,
  external services, calls) over a throwaway store, they sign in with the
  credentials accounts.db holds, the held XEP-0353 propose arrives and the
  coordinator sends `calls accept` as before.
- The page's gate stays up: `call` gates the chat UI as `locked` does, so
  over the lock screen the person sees the call view and the gate, never a
  chat. No BiometricPrompt is shown for the call, and none can be: K2's
  Keystore key also needs an unlocked device.
- What the call tier lacks: the OMEMO identity is in the `.aps`, so no
  OMEMO device is announced and the peer sends its DTLS fingerprint in the
  clear (DTLS still encrypts the media; the call's security line says
  `encryption none` and the SAS is shown), a peer that insists on a
  sealed fingerprint fails closed; a stranger's
  propose is turned away by what the messages' tier left it as it closed
  (libtacky 1.5.0-beta2; up to 5 s for a caller it does not know):
  `message <Blocked>` reason `stranger` stops the ring the push started and
  no missed call is shown (`CallCoordinator.refused`); the call's history row is
  kept in memory and written when the messages open.
- When the person later unlocks the phone and passes the gate (`open-main`,
  one prompt, `unlock {mainKey}` from `call`), libtacky opens the main tier
  without dropping the call: the account on the call keeps its call-only
  session until the call ends, then comes up whole and MAM catches up;
  every other account and the UI open at once.

An unsplit store (an old install before the person's first unlock after
the update) is opened whole by `open`, as before the split.

Since 2026-10-27 the messages need the fingerprint again only once the
app's task is gone (`DeviceLock.kt`, Kraken-style), and behind a secure
lock screen they close once the phone has been locked for an hour
(`LockHour.kt`; docs/push.md) and open again by themselves,
with no prompt, as it is unlocked (`Relock.kt`: a copy of K2 under a
Keystore key with `setUnlockedDeviceRequired(true)` and no per-use
authentication, in memory only). A call answered over the lock screen
after that hour
therefore meets the call tier, as above, and its window shows over the
keyguard; within the hour it meets the open store (next section). The reopen waits for the phone's real unlock
(`ACTION_USER_PRESENT`, or the screen on with no keyguard locked), never
for the call's window coming to the front over the lock, and the
Keystore refuses the copy while the phone is locked anyway. A close
asked while a call is up is held back by libtacky until the call ends,
and an unlock before then calls it off; meanwhile a fresh window (the
launcher, the call's notice after the task was swiped away) takes the
store as closed (`deviceClosePending`) and asks for the fingerprint,
while the call goes on in its notice. Behind a secure lock a split store
closes after the hour even where no copy is held (the unlock then asks for
the fingerprint). Where a close is held back for the call, a call over
the lock screen finds the messages open, the window does not show over the keyguard
(`MainActivity.overLockForCall`), and the call goes on behind the lock
screen with its ongoing notice, its view back once the phone is
unlocked. They go back to the call tier for good when the task is removed (a
swipe from Recents, during a call too: `CallService.onTaskRemoved`), when
the biometrics change, at "Lock now", and on a phone with no secure lock
as the app leaves the foreground; a call that rings after that meets the
store as above, with the backend already up. libtacky itself holds a
close back while a call or a file transfer is under way and carries it
out once they end.

### Within the hour: the native call screen

While the messages are open behind the lock, `MainActivity` never comes
over the keyguard: its window is the whole app. libtacky holds a close
back from the moment a call rings, so the store cannot be closed for it
either. The call stays on `IncomingCallActivity` instead, the window it
rang on (`behindLock`): Answer, and an answer the system gave (a headset,
`CallNotifier.handOff`), ask the store's tier (`DeviceLock.tierSoon`,
1.5 s, no answer counted as open) and go to `MainActivity` only over a
closed store or an unlocked phone. The screen has no page: the caller, the
account, the state or the call's time, Mute, Speaker, Open and Hang up.
Open asks for the phone's own lock (`requestDismissKeyguard`); the unlock,
by it or by hand, opens the app on the call. Back and the screen turning
stay on the screen; Home and the call's end lead to the keyguard, never into
the app. A call answered with the microphone not allowed yet keeps ringing and
asks for the phone's unlock first. Another call ringing (on another account;
one account turns a second caller away as busy) takes the screen while it
rings; given up or declined, the screen goes back to the call that is up.

A video call answered there is sound only until the unlock: our camera is
turned off before the accept (`calls set_video`, `CallCoordinator.answerBehindLock`),
the page is told (`__anotherCallCameraAway`) and turns it on as it comes in
sight, as it does for a call it was away from.

The swipe ends the activity, and the last window's end would end the Tauri
app and the process with it. With a call up or "Stay connected" on,
`MainActivity.onDestroy` tells wry and tao of a configuration change
instead, as when the window is recreated: they keep their window, the page
is destroyed, and the next activity takes the window over by its id
(`keptWindow`). The process, the backend and the call go on. With neither
on, the app ends as before.

## The push → call flow, as a table

| moment | key | what shows | what the backend is told |
|---|---|---|---|
| push arrives | `ring:acc␟caller` | ringing notification, sid "" | `conn network_changed` |
| Answer pressed before the propose | same | notification down, "Connecting…" ongoing | nothing yet |
| propose arrives | same | (answered) `calls accept`, call view; (not answered) ringing notification with the sid | as noted |
| Decline pressed before the propose | same | nothing | `calls reject` when the propose arrives |
| 30 s with no propose | same | "Missed call" (nothing if declined) | nothing |
| Answer from Telecom (a headset, a car, a watch) | same | as Answer pressed, and `MainActivity` (`ACTION_ANSWER`) shows the call | as Answer pressed |
| `<Ended>`/`<Failed>` for the push's sid, or a `callend` push | same | the ring down; "Missed call" when the caller gave up | nothing |
| `<Ended>` outcome `missed` | | "Missed call" | |
| `<Ended>` any other outcome, `<Failed>` | | everything down | |

## Permissions

| permission | why | when asked |
|---|---|---|
| `RECORD_AUDIO` | the call's microphone: libwebrtc's Java audio device needs it granted to the app (the manifest had neither it nor `CAMERA` before this) | at run time, before a call is answered or placed (`requestCallPermissions` from the page while it rings; `MainActivity.answerCall` on the native Answer); a refusal does not stop the answer -- the backend then reports what it could not open |
| `CAMERA` | a video call | the same, for a video call |
| `MODIFY_AUDIO_SETTINGS` | the communication mode and the speaker switch | install |
| `VIBRATE` | the ringing channel's vibration | install |
| `POST_NOTIFICATIONS` | every notification here; without it nothing rings and the full-screen intent does not fire (the app asks for it already, the Notifications sheet) | run time, as before |
| `USE_FULL_SCREEN_INTENT` | `IncomingCallActivity` over the lock screen | install; Android 14 may withhold it (`NotificationManager.canUseFullScreenIntent`), and the Notifications sheet then offers "Allow calls over the lock screen", which opens the system's setting (`ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT`); without it the call rings as a notification with the same buttons |
| `FOREGROUND_SERVICE`, `_PHONE_CALL`, `_MICROPHONE`, `_CAMERA` | `CallService`'s types | install |
| `MANAGE_OWN_CALLS` | what lets a `phoneCall` foreground service start without the app being the dialer | install (a normal permission) |

The ringing channel (`calls`) carries the system's call ringtone with
`USAGE_NOTIFICATION_RINGTONE` and a vibration pattern; whether it sounds
is the system's decision -- silent mode, vibrate, Do Not Disturb and the
ring volume all apply as to any notification -- and the person can change
the sound in the app's notification settings. The ongoing channel (`call`)
is silent and low; missed calls (`calls_missed`) default.

## Telecom

Every call the coordinator has is in Telecom through core-telecom's
`CallsManager` (`SystemCalls`, `TelecomCalls`; the shell audit of
2026-11-02, android-7): a self-managed call, so a Bluetooth headset's, a
car's or a watch's buttons answer and hang up, and a cellular call puts
ours on hold. A push's ring is added the moment the push rings
(`pushRinging`), under the ring key, before the backend has the propose;
the propose's `<Incoming>` continues that same Telecom call (no second
one), and the push's ring ending without one -- `<Ended>`/`<Failed>` for
its sid, a `callend` push, the 30 s deadline -- disconnects it: `MISSED`
for a caller who gave up or a ring that ran out, `REMOTE` for one taken
on another device, `REJECTED` after Decline. Where Telecom refuses the
call (registering, `addCall`), nothing changes: the notification rings and
CallAudio routes as before.

A Telecom answer (onAnswer: a headset, a car, a watch) is the
notification's Answer (`CallCoordinator.systemAnswer`): the call is
accepted at once (or, a push's, when its propose comes), and the app's
call screen is handed off the same way, `MainActivity` with
`ACTION_ANSWER` (over the lock screen, the microphone asked for, the page
opened on the call; `MainActivity.answerCall` only shows a call answered
already, `CallCoordinator.reopen`). `IncomingCallActivity`, when it is up
over the lock screen, takes the hand-off (`takeHandOff`) and starts the
activity itself; otherwise `CallNotifier.handOff` starts it from the
application.

### Telecom and the background

Read in AOSP (frameworks/base ActiveServices, OomAdjuster; Telecomm
ServiceBinder, callsequencing/voip/VoipCallMonitor), 2026-11-19:

- **Before Android 14** core-telecom adds the call through its
  `JetpackConnectionService`, which Telecom binds (`ServiceBinder`) with
  `BIND_AUTO_CREATE | BIND_FOREGROUND_SERVICE |
  BIND_ALLOW_BACKGROUND_ACTIVITY_STARTS` for as long as it holds the call.
  The binding gives the app the bound-foreground-service process state
  with system_server's background-FGS-start capability (BFSL), which
  `ActiveServices` accepts for a foreground-service start from the
  background, and background-activity-start rights. So while the call is
  in Telecom, `RingService` may start, and `ACTION_ANSWER`'s activity may
  start, where the push alone (UnifiedPush's broadcast, an FCM push whose
  allowance ran out) may not.
- **Android 14 and later** core-telecom uses the platform's transactional
  `addCall`; Telecom binds nothing of the app but delegates a foreground
  service to it (`VoipCallMonitor.startFGSDelegation`, types
  `phoneCall|microphone|camera|connectedDevice`), dropped when no
  `CallStyle` notification of the app is posted within 5 s or when it is
  removed. `startForegroundServiceDelegateLocked` grants it only where
  the app could start a foreground service at that moment itself; once
  granted, the process is in the foreground-service state with BFSL, so a
  later start (the propose's ring, `CallService` on Answer) is allowed.
  It gives no background-activity right: the hand-off's activity starts
  from `IncomingCallActivity` when that is up, otherwise the system may
  drop it and the ongoing notification opens the call.

Used: a ring whose `RingService` the system refused is tried again once
the call is in Telecom (`SystemCalls.onReady` → `RingService.retry`).

## Tests

- `make test-shell`: `shell_frames.rs` (tokens, delivery, a late reply
  kept from the page) and `call_events.rs` (the five events picked out,
  everything else left alone).
- `./gradlew :app:testUniversalDebugUnitTest` in the android image:
  `NativeCallsTest` -- the JNI contract above (the object initialises
  without the library or a Looper, `attach`/`request` instance methods,
  `onCallEvent` static with Rust's descriptor, an event with no shell
  dropped without throwing, `CallEvent.parse`); `CallCoordinatorTest` -- the backend's calls (ringing, answer, active,
  ended; in front and out; the page's own answer; decline without a missed
  call; rang out vs taken elsewhere; outgoing; two calls), a push then the
  propose (replaced in place; Answer and Decline before the propose carried
  out when it comes; the 30 s deadline with and without Answer/Decline;
  ignored for a call already known; kept quiet in front), listeners.
- the same gradle task: `DeviceUnlockTest` and `PresenceUnlockTest` -- the
  two keys and the bridge's request shapes (`open` sends `unlock {key}`,
  `open-main` sends `{key, mainKey}` from `locked` and `{mainKey}` from
  `call`, `on` on a split store `set_device_key {key, mainKey}`, `split`
  with and without the passphrase, `off` forgets both; a passing Keystore
  failure or a failed prompt on `on` leaves the kept K2, an invalidated or
  corrupt one is replaced; `deviceUnlockHardware`'s answer kept once a key
  exists); `PushConnectTest` -- a push run on a split store (`storage
  info`) goes on in the call tier, and one whose store opened for calls
  only goes on and shows the push's own summaries.
- `make test-ui`: `ui/test/native-calls.test.ts` -- the null object
  without a shell, the bridge needing the whole call half, `callAccepted`
  on the page's own answer and not on the backend's, the microphone asked
  for as a call appears, `__anotherCallOpen` now and when the call arrives,
  `takeCallOpen` at boot, the speaker and the route, the lock-screen
  setting only where withheld.

## Untested: no phone was available

Everything that needs a device is untested in this pass and should be
tried on one before this ships:

- that the `CallStyle` notification renders with Answer/Decline, rings the
  call ringtone, loops (`FLAG_INSISTENT`) and vibrates; that a replace-in-
  place (push entry → propose) does not re-alert or stop the loop;
- that the full-screen intent starts `IncomingCallActivity` over the lock
  screen on Android 12–16, and the Android 14 permission flow;
- that `MainActivity` started by Answer shows over the lock screen and the
  page's `call` sheet opens (and after a fresh start, once `calls list`
  seeds the call);
- that `CallService` starts with `phoneCall|microphone` under Android 14's
  rules in each situation (in front; from the notification's Answer; a call
  that went active while in the background), and that the fallback to a
  plain notification holds when it is refused;
- that `MODE_IN_COMMUNICATION` and audio focus behave with libwebrtc's
  audio device, and the speaker switch routes on Android 12+ and 11;
- that `conn network_changed` from the push makes a hibernated stream
  re-dial in time, and that the propose is delivered to a freshly started
  backend (the server's offline storage of the XEP-0353 message);
- the whole push-woken path end to end, including a Decline before the
  backend ever connects.
- Telecom (r14): a push's ring shows on a headset, a car and a watch
  before the propose, their Answer opens the call screen over the lock
  screen (`IncomingCallActivity` up, and not: the start from the
  application may be dropped on Android 14+), the propose continues the
  same Telecom call, and `RingService.retry` starts the ring's service once
  the call is in Telecom where the push alone could not (UnifiedPush on
  Android 13 and older).

## libtacky

No change was needed. `calls accept`, `reject` and `hangup`, `conn
network_changed`, and the events `<Incoming>` (`from`, `video`),
`<Outgoing>` (`to`), `<Active>`, `<Ended>` (`outcome`) and `<Failed>` carry
what the surface needs. One thing would make it tidier: `<Ended>`'s
`outcome` (`missed`, `declined`, `other_device`, `unanswered`, `failed`,
…) is sent but not in the schema's event arguments (`api/tacky.schema.json`
lists `acc`, `duration_ms`, `video`, and the `sid` is likewise sent and
unlisted); the Kotlin side reads both and treats a missing `outcome` as
"not missed".
