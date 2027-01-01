# Push, notifications and the installable web app

Three situations, three mechanisms, one UI:

| where | while the app runs | while it does not |
|---|---|---|
| browser tab / installed PWA | the live session's `notify <Notify>` → the service worker's `showNotification` | **Web Push**: server → apushd → the browser's push service → `sw.js` |
| desktop (Tauri, Linux) | `notify <Notify>` → `notify_show` → `org.freedesktop.Notifications` | **UnifiedPush**: server → apushd → the distributor → the shell's connector, which the distributor starts |
| Android app | `notify <Notify>` → the shell's notices | **Google push** (FCM: server → apushd → Firebase → `FcmService`) where Play services are there, or **UnifiedPush** as on the desktop, as the reader picks |

Whether a message reaches a device at all while the app is closed -- push,
a background mode, or neither -- is assessed on the first run and in
Settings: [docs/delivery.md](delivery.md).

Whatever shows a notice, it is one per chat, replaced as messages arrive,
withdrawn on `message <OwnRead>` (read here, in another tab, or on another
device; on Android also `notify <SealedRead>` and a read push, "Read
elsewhere" below), and a click opens the chat -- `NotificationController.cpp` and
`FdoNotifier.cpp`'s behaviour. tacky decides *whether* a message alerts (the
read watermark and a short delay; `taco_notify`), so the UI shows every
`<Notify>`.

## Web Push, end to end

```
 page                       tacky            ejabberd + mod_apush        apushd (webpush module)    browser push service     sw.js
  | search services ------->  | disco#items/info on the domain
  |   finds pubsub/push with https://ns.another.im/push/webpush/0
  | adhoc execute #key ---->  | XEP-0050 -------------------------------> vapid-public-key, push-module
  | PushManager.subscribe(applicationServerKey = VAPID)  ------------------------------------------>  endpoint, p256dh, auth
  | X25519 pair (WebCrypto, private key non-extractable, IndexedDB)
  | push set_target ------->  | XEP-0357 enable: node = base64url{e,k,a,t},
  |                           |   pushModule, apushCalls, apushEncryptionPublicKey
                                            message for an offline session:
                                            summary sealed to the device key --> publish -->  RFC 8291 + VAPID POST --> push --> open envelope,
                                                                                                                              showNotification
```

- **Nothing is configured in the client.** The service and its key are found
  over XMPP: apushd answers disco#info as `pubsub/push` with the feature
  `https://ns.another.im/push/webpush/0`, and the command `https://ns.another.im/push/webpush/0#key`
  returns the VAPID key (another-push-server README, "Finding the key").
- **apushd stays stateless**: the node is the subscription (endpoint, p256dh,
  auth) plus a per-account tag, so it needs no database, as for APNs and FCM.
- **Nobody in the middle reads a message.** mod_apush seals the summary (JSON:
  who, how many, a call's id and media) to the X25519 key this browser
  registered (`apushEncryptionPublicKey`, envelope v1: X25519 + HKDF-SHA256 +
  AES-256-GCM under `apush-v2`); apushd and the browser
  vendor's push service carry only that envelope, and `push/envelope.ts`
  opens it in the service worker. A browser without X25519 in WebCrypto
  registers no key and gets a notice that says only "New message".
- **A push never carries a message's text.** The sealed summary says who
  (`last-message-sender`), how many (`message-count`, from that sender since
  the device was last online) and what (`kind`: `message` or `call`), and the
  notice is the sender's name and "3 new messages", or "Call from ...". A
  groupchat push that mentions this user carries `mention: true` (absent on
  every other push), and its notice says "Mentioned you" ("Mentioned you ·
  3 new messages") under the same "nick · room" title. A
  `last-message-body` an older server still sends is not read
  (`push/envelope.ts summaryOf`, `src-tauri/src/push_notice.rs`), and a
  missing count is one message. The page's own notice, with the decrypted
  text, replaces the push's under the same `acc\u001fjid` tag; on Android
  two or more chats' notices are gathered under an InboxStyle summary ("3
  new messages from alice", `PushNotices.kt`), which stays while one chat's
  notice is left under it and goes only with the last: Android takes a
  summary's notices down with it when the app cancels it, and a chat's
  notice went that way right after its sound (`ChatNotices.summaryStep`).
  What the shell does with a push and a notice (`PushLog`: a push came,
  which way it went, a notice posted, withdrawn or read elsewhere) is in
  logcat under `anotherim-push` and in the app's own log, the one
  Settings' "Send log" sends, stamped with the shell's own time
  (`ShellLog.line`); a line said before any backend is up (a push that
  started the process) waits and is written with the first one a backend
  takes. The words are English on
  every shell: the worker and the native code have no session and the page
  mirrors them no language.
- **tacky keeps the registration.** `push set_target` persists the target and
  re-sends it on every fresh session; the page re-declares it on each connect
  so a rotated subscription replaces the old one (`remove_target`).
- Turning it on is its own switch in Settings, Notifications ("Push
  through Google", Mozilla, Apple or Microsoft: `pushVendor`, from the
  subscription's endpoint, else the browser), and in the delivery step.
  It is off until switched on (`PushEnv.optIn`): the browser vendor's
  service sees when pushes come, so allowing notifications alone
  subscribes nothing ("Notifications" asks for the permission only). A
  subscription made before the switch, when the permission turned push on, is
  kept and its switch reads on. Browsers refuse a permission prompt no
  click caused.

Code: `ui/src/state/push.ts` (controller), `ui/src/push/` (service worker,
envelope, IndexedDB store, notice text), `ui/src/state/notifications.ts`
(live notices, web and Tauri notifiers), `ui/src/views/notifications-sheet.ts`,
`src-tauri/src/notify.rs`. Tests: `ui/test/push.test.ts`,
`ui/test/sw-push.test.ts`, `ui/test/envelope.test.ts` (against a vector sealed outside WebCrypto, the way
mod_apush.erl's `seal/2` does), apushd's `push/webpush` tests.

## The desktop, through UnifiedPush

A UnifiedPush distributor (KUnifiedPush, ntfy, …) gives an RFC 8030
endpoint, which is all apushd's webpush module needs, so the desktop
registers exactly like a browser -- only the subscription is the shell's:

- `src-tauri/src/unifiedpush.rs` serves `org.unifiedpush.Connector2`
  (D-Bus spec DBUS_0.3.0) on the app's identifier, registers with the
  distributor (`Register {service, token, vapid}`), and reports the endpoint
  (`NewEndpoint`) as `unifiedpush://endpoint` to the page, with its P-256 and
  auth keys and an X25519 key of its own for mod_apush's envelope; all kept
  in `unifiedpush.json` (0600) in the app's config directory.
- The page (`shellEnv` in `state/push.ts`) makes the node from them and
  declares the target with `pushModule` and that X25519 key, as in a browser.
- A `Message` is opened in Rust (`src/push_crypto.rs`: RFC 8291, then the
  envelope -- tested against the same vector the page's test uses) and shown
  through the same notice code as live messages. Skipped while the window
  is in front: the live session already said it.
- While the app is closed the distributor starts it through the D-Bus service
  file the `.deb` (`dbus/im.another.messenger.service`) and the Flatpak
  (`flatpak/im.another.messenger.service`, with the sandboxed exec line)
  install, with `--unifiedpush`: no window, no WebKit and no backend (so
  nothing connects and no presence comes and goes), only the connector and
  the notices. It stays while any notice it put up is on screen -- GNOME
  Shell takes a sender's notices down as its bus name goes -- and leaves
  30 s after the last one is dismissed or withdrawn with no push meanwhile,
  or after 8 hours without a push (`push_linger.rs`). A click on one of its
  notices, or a launch of the app meanwhile, makes the whole app in that
  process, the page opening the notice's chat (`app.rs` `rise`); its
  notices stay up.
- **Muted chats stay quiet**, by the Android shell's rule (below): the page
  keeps the shell told of each account's muted chats
  (`state/shell-mutes.ts`, the same module that tells Android, → the
  `push_mutes` command with the `[{jid, until, mentions, quiet}]` JSON →
  `src/push_mutes.rs`), kept in memory and in `push-mutes.tsv` (0600) in
  the app's data directory, so a push that starts the app before the page
  has loaded is filtered by the list the page left last time. A chat muted
  outright shows nothing, mention or not; one muted with mentions getting
  through rings at normal urgency for a push whose summary says `mention:
  true` and shows nothing for any other, as Android does; a quiet chat
  shows a push that is not a mention as a notice with `suppress-sound` at
  low urgency (most notification servers then keep it in their list
  without a banner); a call, an expired mute and a chat not in the list
  as before; a push with no sender catches up first ("A push that names
  no chat"). Our own mute is what
  counts, as on Android: the bookmark's XEP-0492 setting is libtacky's to
  apply once the messages are fetched. A chat newly muted outright loses
  its notice (`CloseNotification`), and an account's senderless notice
  ("New message (acc)") is withdrawn when it connects -- both only for the
  notices this process put up: the ids `org.freedesktop.Notifications`
  hands out are kept in memory, so a notice that outlived its process
  (on a server that keeps notices of a sender gone) stays until dismissed.
- **An account that is gone shows nothing**, though its server goes on
  pushing (a log out it could not be told of, Start over): its tags leave the
  map, and a push whose tag is not in the map, or over FCM whose summary names
  no account of the map, is dropped before anything of it is shown
  (`push_notice.rs` `nobodys`). With the tags go its muted chats, the rows of
  `push-told.tsv` and its notices (the `push_forget` command;
  `Leaving.kt` on Android). With the last account the distributor's
  registration, or the FCM token, is let go; Start over makes new keys as
  well, and withdraws the targets first where a session still stands.
- No distributor on the bus: the Notifications sheet says which to install.
- An account registers as it connects; one that connected while the messages
  were still closed (the call tier), once they open, since its session goes on
  (`Push` `#payOwed`).
- A shell that could not say whether there is a distributor is asked again
  after 1, 5 and 30 s (`ASK_AGAIN_MS`); a no is not asked about again.

## The Android app, through UnifiedPush

The Tauri apk registers the same way, with the UnifiedPush Android
connector (`org.unifiedpush.android:connector`) where the desktop has its
D-Bus one, so a distributor app on the phone (ntfy, NextPush, …) carries
the pushes:

- The page finds the shell's bridge (`state/android-shell.ts`, the
  `AndroidShell` object MainActivity.kt puts in the window) and `shellEnv`
  becomes `androidEnv`: supported while a distributor is installed, the
  permission Android's POST_NOTIFICATIONS asked through the shell.
- `pushRegister(vapid)` has `PushServiceImpl.kt` register with the
  distributor `PushRegistration.pick` settles on (below), giving it the VAPID key; the
  connector then holds the RFC 8291 keys and delivers each push decrypted.
  The endpoint and the key set come back as `__anotherPushEndpoint`, with
  the shell's X25519 key for mod_apush's envelope (`src/push_android.rs`,
  the desktop's `unifiedpush.json` shape at `filesDir/unifiedpush.json`),
  and the page makes the node and declares the target as everywhere else.
- A push reaches `PushServiceImpl.onMessage` whether the app is up or the
  distributor started the process for it; the sealed summary is opened in
  Rust over JNI (`PushCrypto.kt`) and shown by `ShellNotifications.kt`,
  one notice per chat, whose tap opens the activity on that chat. Skipped
  while the activity is resumed: the live session already said it. With
  no activity and no backend up, a run connects for it first, and the
  summary is only its fallback ("Connected by a push", below).
- **Muted chats stay quiet.** A push names its chat only by the sealed
  summary's `last-message-sender`: the contact's bare JID, or the room's
  for a groupchat message (mod_another_fpush strips the nick). The page
  keeps the shell told of each account's muted chats
  (`state/shell-mutes.ts` → the bridge's `pushMutes(acc, json)` →
  `PushMutes.kt`, the `push_mutes` preferences, `[{jid, until,
  mentions, quiet}]`), and `onMessage` asks it: a chat muted outright shows
  nothing, mention or not; one muted with mentions getting through
  (`notify` `mentions`, a room's default) alerts for a push whose summary
  says `mention: true` (PushCrypto.open hands Kotlin `mention`) and shows
  nothing for any other; a quiet chat shows any other as a silent notice; a call and a chat not in the list are
  shown as before, a push with no sender only when its run cannot tell
  ("A push that names no chat"). A chat newly muted outright loses the notice it had,
  and the summary is gathered again without it. When an account connects,
  its senderless notice ("New message (acc)") is withdrawn: the live
  session catches up and alerts, mute applied, where tacky says so. So
  is it when a chat's own notice of that account goes up (the session,
  a sealed one, a push naming the chat), and a senderless push within
  30 s after such a notice is not shown: it is that message's, which a
  connected session had as the push woke the phone
  (`ShellNotifications.chatTold`).
- **Whose filter.** Settings, Notifications, "Filter notifications on the
  server" (`push_server_mute_lists`, `state/push.ts` SERVER_MUTE_LISTS). Off
  for an account, its registration is declared with `set_target`
  `muteLists: false`, so libtacky leaves apushMuted and apushMentionsOnly off
  it and the user's own server never learns whom they muted -- the device
  rules above (and the web worker's mirror, `push-mirror.ts`) are then the
  only filter, a room left on its default of mentions only included
  (`mute.ts` `pushMute`); on, the lists ride along and the server drops a
  muted chat's push. The device rules hold either way: a room muted for a
  time and louder after it is on no list, which has no end for it, so the
  server pushes it and the device leaves the push out until the end it knows. Turned off (`0`) it is off for every account.
  Never touched, or turned on again (the setting is empty), each
  account is judged by itself: on where its own disco#info names our module
  (`https://ns.another.im/push/apush/0`), off on any other server, one with
  Prosody's `tigase:push:filter:muted:0` too, which would otherwise be given
  the muted chats. Asked at each registration, so at each connect; without an
  answer, and in the call tier, the registration stays as it was. A change
  registers the account again over the standing registration, and the shell
  keeps what was declared for a new token (`PushTargets`). The switch shows
  what is in force, names the servers when that is not for all accounts, and
  cannot be turned on where no account's server runs the module
  (`serverMuteListsShown`). A `1` that an older version wrote is on for every
  server, and stays until the switch is moved.
- The live session's notices go the same way (`AndroidNotifier`,
  `state/notifications.ts`), which is also what gave the apk foreground
  notices at all.
- **The live session out of sight.** The app's own backend may be up
  with its activity in the background (a push's wake, "Stay connected")
  while its WebView is paused or frozen, and reloaded at the next unlock
  before it hears anything: a message that came meanwhile was acked by
  the session, so the server pushes nothing, and the page never told it.
  So `native_calls.rs` hands every `notify <Notify>` to Kotlin as well
  (`notify.Notify`, `call_events::notify_event`), and while the activity
  is not in front and the backend is the app's own (a headless one's
  frames are `HeadlessSession`'s) `LiveNotices.kt` posts it as the
  headless run does
  (`LiveNotices.post`, shared with `HeadlessSession`): on a worker thread
  of its own, in arrival order, the chat's name from `chatlist get`
  (each account's list kept 10 minutes, asked again for a chat not in
  it; refused, the notice shows under the nick or the address, and the
  account is not asked again for 30 s), the mute list applied, a secret
  chat's notice wordless. A page still running tells the same message
  through the bridge too; `showMessage` knows it by its stamp
  (`NoticeMarks`) either way round and neither rings twice nor puts back
  a notice swiped away. A chat read meanwhile (`message <OwnRead>`)
  withdraws the notice, and drops one still waiting for its name.
- **Told once.** What the person was told once -- by a push, the call tier,
  the service worker, an earlier run -- does not ring again when the app
  opens; it stays unread (the owner, 2026-12-25). libtacky (1.5) keeps by
  message what its `<Notify>` and `<Sealed>` told, over restarts. What a push
  alone showed it is told: `notify told {acc, chat, ids}`, each message by
  its archive id, else its own, once the messages are open and before the
  archive is read. Android keeps the ids in `NoticeTold.kt` (told by
  `LiveNotices.opened`, or by a push's run as it lists the accounts), the
  browser in IndexedDB (`push/told.ts`, told by `state/push-told.ts`), the
  Linux connector in `push-told.tsv` (`push_told.rs`, the same page code).
  - A chat whose push notice still shows is not named: its `<Notify>` brings
    the words, which take that notice's place without a sound.
  - By the archive's id alone where both sides have one: a sender may use an
    own id again for another message.
  - A push the mute list showed without a sound (a quiet room) is no telling
    of a mention, which the server cannot see in an encrypted room: the
    message rings if it names the person.
  - A burst is pushed as one or two and only the newest message is named. As
    many as the push counted and none named, stamped up to it, pass for told;
    a message after it is new and rings.
  - Not counted as told: a push that names no message or did not open, a
    muted chat's in a browser (shown only because the browser wants a
    notice), "Somebody was mentioned", a call.
  - The words behind a notice sealed by the lock, or of the call tier's, come
    with no `<Notify>` after the unlock any more. On Android the shell reads
    them from the store (`LiveNotices.reword`) and puts them over the notices
    that still show, of messages told of already. The desktops leave "2 new
    messages" as it is.
  - libtacky takes a room's `<Sealed>` for told whatever the host did with it.
    So the page names the rooms on every message to the Android shell
    (`muteRows`, `all`), and they ring while the messages are locked.
- **Connected by a push.** When a push comes and there is no activity and
  no backend in the process (`PushConnect.canTry`), the summary is not
  shown at once. It is kept (`PushConnect.Pending`, the `push_connect`
  preferences, one per chat) and an expedited WorkManager job,
  `PushConnectWorker.kt`, starts the backend headless: the same libtacky
  on the same store, with no WebView (`src/headless.rs`, driven over JNI
  by `HeadlessBackend.kt`, the app's own arguments and directories).
  libtacky connects every enabled account as at any start (stored
  credentials, FAST, stream management, then the MAM catch-up) and
  answers receipts itself. Each `notify <Notify>` becomes a notice with
  the sender and the decrypted text, worded as the page words it
  (`PushConnect.notice`: the chat's name, the nick leading a room's
  words, our mute list applied as the page's `silences`, a secret
  chat's, or a device's JID with no row, as "Secret message"). It goes under
  the page's key, so the page later replaces or withdraws that same
  notice. A catch-up burst rings once per chat (`PushNotices.alerts`).
  `message <OwnRead>` withdraws a notice, and an account that connects
  loses its senderless notice, as in the page. The run waits until every
  enabled account has caught up (`message <CatchupDone>` for its archive,
  or 10 s connected with no catch-up running, which is a resumed stream)
  or failed (an `AuthError`, or not connected within 20 s). It also waits
  for 4 s with no message event and no ringing call. Then it stops the
  backend; it never runs more than 60 s in all. The kept summary is the
  fallback. It shows when its account did not settle and no real notice
  went up for its chat: no network, the store behind a passphrase, no
  enabled account, a backend that would not start, the system stopping
  the job, the budget used up. A locked store is opened with this
  device's key where it keeps one (`PushConnect.unlock`, below); in
  strict passphrase mode it stays shut and the summaries show. If the
  activity is created while the job runs, the app's setup takes the
  running backend over (`headless::adopt`) instead of starting a second one on the store
  (libtacky holds no lock of its own on a store, so the shell keeps the
  two apart). The page then boots
  against sessions that are already up, and the job leaves without
  stopping anything. A backend the job has stopped but that is still
  being destroyed is waited for, however long it takes, on a thread of
  the app's own: the window comes up at once, its page waits under the
  shell's spinner, and a destroy still going after 5 s has its sockets
  cut so it ends (`backend_handover.rs`). A call's push keeps its own path (`pushRinging`).
  The job is expedited, not a foreground service, because API 31+ does
  not allow a foreground service to start from the background. An
  expedited job may start there, has the network while it runs, and is
  run again if the process dies. On API 30 WorkManager runs it as a
  foreground service with a quiet "Checking for new messages" notice.
- **Call over elsewhere.** A call push rings every phone of the account;
  when another device answers (or declines), or the caller gives up, the
  server sends a `callend` push for the call (mod_apush; apushd's
  `apushKind: callend`, FCM at high priority, ttl 60 s; a Web Push body of
  kind `callend`; never to PushKit) with the sealed summary
  `{"v":2,"kind":"callend","account","chat","id","reason"}`, `reason`
  `elsewhere` or `retracted`. Android stops the ring for that sid
  (docs/android-calls.md, "Answered on another device"), with the app in
  front too (a push-only ring stays in Telecom); the Linux shell takes
  down the call's notice while it is the call's (not a message's that
  replaced it), and shows nothing for one whose envelope does not open;
  the browser's worker replaces it, silently,
  with "Answered on another device" or "Missed call".
- **Who it is from.** In a 1:1 the summary's `name` is the roster's, or the
  bare address again where the roster has none, and `claimed` then what the
  sender calls themselves. The app does not lean on it: the title is the
  name alone only where the page wrote it for the worker (`push-mirror.ts`)
  or the chat's Android shortcut has it, else "Name (address)", or the
  address (`push/who.ts`, `push_notice.rs` `notice_who`, `NoticeWho.kt`; one
  set of cases, `ui/test/notice-who-cases.tsv`), fitted into 40 characters
  with the end of the domain kept.
- **A contact's name and picture on Android.** Shortcuts go while the phone
  is locked, and a process a push started has no page and no messages, so
  the same contact was "Bob" with a picture in one notice and
  "Bob (bob@example.org)" without one in the next. `ChatFaces.kt` keeps what
  the page last told of its recent chats (`chatShortcuts`, 64 chats at
  most, a picture of 128 pixels each), and the sealed notices (a push's,
  the call tier's) and the missed calls take the name from it, and the
  sealed ones the picture. Only a name the page shows alone gets in: a title with
  anything in brackets at its end is a stranger's or cannot be told from
  one, and takes away what was kept. The lookup is by the account and the
  whole address; nothing a push or a message says is kept. What is
  kept is held against the backend's chat list as the messages open, as a
  session comes up over them, as a chat leaves the page's list and as the
  app leaves the screen: who is no contact any more goes, one renamed takes
  the new name, and a name that came with their own message is never taken. On the disk it is one file in `noBackupFilesDir`, AES-GCM under
  a Keystore key that asks for nobody (a push behind the lock screen reads
  it), and it goes with the account and with Start over. Beside a store that
  opens only with a passphrase (the phone keeps no key to it) nothing is
  kept, and turning "Unlock with this device" off takes the file away: the
  notices show the address there. "Lock now" leaves it: the notices after
  it name the chat as before. The version of a notice
  a phone shows when it hides private content has no picture. The page
  names eight chats, so the backend's other contacts, the latest first, fill
  what is left of the 64, by name alone. The notices with words the shell
  makes in the background follow the same rule (`PushConnect.aloneName`): a
  nick that came with a contact's own message has the address beside it,
  unless it is the address's short form ("bob" of bob@example.org), which
  the app calls a contact without a name by, or the page vouched for it.
- **A room's name once.** Android draws a room's notice as its title and
  under it each message by its sender. A line that names nobody (a pin, a
  reply not sent, a message without a nick) goes by the room's address
  (`ChatNotices.roomVoice`), and what a push counts beyond the messages read
  stands in the header: by the room's name both looked like a second notice
  of the room. The group's summary has no "from 4 chats" over the open group.
- **Contact request.** The user, 2026-11-18: a subscription request made
  no push, since a presence goes to no session without a priority and is
  no message. anotherim-server's mod_apush (feat/r14-subscribe-push, hook
  `roster_in_subscription`) pushes a new request, once per request, to the
  registrations with no active session, as the sealed summary
  `{"v":2,"kind":"subscribe","account","chat","name","status"}` (`status`
  the request's line, 200 characters at most; no count, no id, nothing in
  the clear, so apushd sends it as a message alert). The browser's worker
  (`push/notice.ts`), the Linux shell (`push_notice.rs`) and Android
  (`push_android.rs` hands it over as `kind: "subscribe"` with the line in
  `status`; PushNotices.kt words it in the app's language and starts no
  connect run, there being no message to fetch) show it under the asker's
  name as "Wants to be your contact[: line]", keyed to their chat, which
  opens on the request bar; the iOS NSE does the same.
- **Read elsewhere.** The user, 2026-11-01: "739 new notifications" on
  the phone for alice's chat, answered all along on the desktop, where
  Conversations and Monal withdraw a chat's notices once it is read or
  answered anywhere. The page withdraws on `message <OwnRead>`, but in the
  background its WebView is paused, and with the messages locked (the
  screen off over a secure lock, which is most of a phone's day) the
  backend runs the call tier, whose session stays up and tells every
  message as `notify <Sealed>`: `SealedNotices.kt` counted them from the
  first the process heard, and nothing ever said the chat was read. The
  shell now hears it itself: `native_calls.rs` hands Kotlin
  `message <OwnRead>` (a full session, the page paused) and libtacky's
  `notify <SealedRead>` (since its fix/call-tier-sealed-read: the call
  tier saw our own send's carbon, a `<displayed/>` marker's carbon, or a
  XEP-0490 read position of ours, for that chat) as `message.OwnRead` and
  `notify.SealedRead` (`call_events.rs` `read_event`), and
  `ShellNotifications.readElsewhere` withdraws the chat's notice, whoever
  put it up, drops a summary a push job kept for it (`PushConnect.forget`)
  and starts the chat's count from one again. The page does the same for
  `<SealedRead>` while it is in front. (For the first minute of a
  backend's session `<SealedRead>` takes down nothing, `ReadStart.kt`:
  libtacky 1.5.0-rc1 and -rc2 say it of chats read long ago, stamped
  now.) Each read carries its time
  (`<OwnRead>`'s read point message, `<SealedRead>`'s arrival): a read of a
  message older than the newest one the chat's notice told of (another
  device's read point landing after a newer message rang here) leaves the
  notice up and marks read only up to it (`NoticeMarks.readCovers`; the
  page's `onRead` and the Mac shell's `notice_mac::read_withdraws` alike,
  10 s allowed for the clocks). A push run (`PushConnect.Run`) takes a
  push's summary down only on evidence that its message was read: a read
  at or past it, or the chat list's unread count at 0 once the run had the
  chat's messages (it counted one, or the catch-up brought some for the
  chat; a 0 from before is none: a contact's presence or a room joined
  tells the row too); that it settled
  with no `<Notify>` for the chat is none (libtacky's grace after activity
  elsewhere, its 10 s hold for the read points, which the run now waits
  out: `READ_HOLD_MS`). A phone whose session is gone (the
  process killed, the socket cut by Doze, or frozen and not answering)
  hears neither; for it the server says so with a **read push**
  (anotherim-server's mod_apush, `read_push`, on by default): when one of
  the account's resources reads or writes a chat (a message with content,
  a `<displayed/>` marker, a XEP-0490 read position) and the chat has a
  count, each registration that asked for it, was pushed a message of that
  chat since, belongs to another resource and has no active session (none
  online, held for resumption, or not acknowledging what was pushed) gets
  one push: the sealed summary `{"v":2,"kind":"read","account","chat"}`,
  nothing else, and `apushKind: read` in the clear, never held by the
  window or the grace period, at most one per chat and registration in the
  grace period. apushd sends it over FCM as a data message at normal
  priority, which Android delivers to an app that is not force-stopped
  (in Doze, at its next maintenance window), and over UnifiedPush as the
  Web Push body `{"v":2,"kind":"read","t","enc"}`. The summary (`kind:
  "read"`, or an explicit `count: 0`) naming the chat
  (`push_crypto.rs` `summary_of`, `read`) goes to Kotlin as `kind: read`
  (`push_android.rs`), and `PushServiceImpl.deliver` withdraws the chat's
  notice with it, wakes nothing and shows nothing. The server stamps each
  summary with `t`, its unix ms: a message's when the summary was made, a
  read's when the read or write happened. The read push travels at normal
  priority and can arrive after the next message's push, so a read whose
  `t` is older than the newest message push's for that chat withdraws
  nothing and keeps the summary a headless run waits for (`PushStamps.kt`,
  the `push_stamps` preferences); a read without `t` (an older server), or
  a chat with no stamp kept, withdraws as before (a message the live
  session or the call tier told of keeps a stamp too, `showMessage`,
  `showLocked`); a body that says `read`
  in the clear (`PushRoute.fcmBody` keeps FCM's `read`, `PushRoute.isRead`)
  shows nothing even when its envelope does not open or names no chat,
  where the summary alone would read as "New message". The Android page
  asks for these pushes with `apushRead: "1"` on its registrations
  (`ShellPush.reads`, `state/push.ts`), which a server that does not know
  the field keeps and ignores; a desktop or a browser does not ask, since
  they would show it as a message, and the server sends none without it.
- **Unlocked by this device.** An encrypted store may also be opened by
  keys this phone keeps: Settings, Lock and encryption, "Unlock with
  this device" (Android only, on an encrypted store). Since the split
  vault (the split-vault design, 2026-10-20) the store has two tiers and
  the phone two keys. The **call tier** is `accounts.db` (the accounts and
  their credentials, the installation settings), its keyring
  `accounts.db.keys` with the `passphrase` slot and the `device` slot of
  **K1**: 32 random bytes made by `DeviceUnlock.kt` and sealed
  (AES-256-GCM) under an Android Keystore key, StrongBox-backed where the
  phone has StrongBox, the TEE otherwise, that asks for no user
  authentication, so the push job and a call answered over the lock
  screen can open it with nobody there. The **main tier** is every
  account's `<jid>.aps` (messages, roster, OMEMO identity), under its own
  key in the keyring `data.keys`, with the same `passphrase` slot and the
  `device` slot of **K2**: 32 random bytes made by `PresenceUnlock.kt` and
  sealed under a Keystore key with `setUserAuthenticationRequired(true)`
  (a strong fingerprint or face, or the phone's PIN, pattern or password,
  for every use; `setUnlockedDeviceRequired(true)`; not invalidated by a
  new fingerprint, since the key is the only one this phone has to the
  messages), released through one BiometricPrompt with the cipher as its
  CryptoObject: it is the Keystore that refuses it to code that did not
  ask the person. Both sealed files are in `noBackupFilesDir`, out of
  auto-backup. Kotlin sends `storage set_device_key {key, mainKey}`,
  `clear_device_key`, `unlock {key}`, `unlock {key, mainKey}` / `{mainKey}`
  and `split {passphrase?, mainKey}` itself (`NativeCalls.request`), so
  neither key enters the page; the page asks through the bridge
  (`deviceUnlock('on'|'off'|'open'|'open-main'|'open-main-credential'|'split')`,
  `open-main-credential` the same through the PIN, pattern or password
  alone, for a fingerprint service that is stuck or locked out),
  `deviceUnlockSplit(passphrase)`, `deviceUnlockPrompt(title, subtitle)`
  for the prompt's texts, `deviceUnlockHardware()`, `deviceLocked()`),
  answered by
  `__anotherDeviceUnlock(error)`: "" when done, `cancelled` when the
  person backed out of the prompt, an `unlock:<word>` when the prompt or
  the Keystore failed (UnlockFailure.kt: `stuck`, `no-hardware`,
  `lockout`, `lockout-permanent`, `no-biometrics`, `no-credential`,
  `interrupted`, `no-prompt` for one that left the app's window its focus for 5 s,
  `keystore`, `not-confirmed`, `gone`, `damaged`), else libtacky's words.
  The gate puts each in one short line (forge #303: a stuck biometric
  service is not a damaged store) and offers Start over only for `gone`,
  `damaged` and a refusal it cannot tell apart. The storage gate tries `open`
  at start (K1: status `call` on a split store, `unlocked` on an unsplit
  one) and then `open-main` (the one prompt: there is no app lock), and asks for the passphrase only when the keys fail (a wiped
  Keystore, a restored phone); an unsplit store found open is split
  there, once, through the same prompt.

  `deviceUnlockHardware()` false also means no prompt is ever shown for
  K2, so the page says the messages lock an hour after the phone only when
  it answers true; it is cheap to ask (the Keystore's answer is kept
  for the process once a key exists, dropped on `off` and on a new key).
  `deviceLocked()` is the keyguard right now (`isKeyguardLocked`), for the
  page to ask before it prompts on its own while the activity may be over
  the lock screen. `on` makes a new K2 only when the kept one is gone for
  good (no sealed file, a corrupt one, a Keystore entry missing or
  invalidated); a cancel, a failed prompt or a passing Keystore error is
  answered as it is and the kept key stays (the review of 2026-10-20).

  What a push can do once the store is split: the push job asks `storage
  info` first and, when `split` is true, ends the run at once as broken
  ("the store opened for calls only") before any unlock, so nothing
  connects; the push's own summary shows, as in strict passphrase mode.
  On an unsplit store it goes on as before (K1 as `PushConnect.unlock`'s
  arguments, `storage status` asked again after the unlock, where a `call`
  still breaks the run). So while the app is not open, a
  message push is a summary ("who and how many"), never the fetched
  message: the messages need the person, who is not there for a push.
  Full notices come while the messages are open. Since 2026-10-27 they
  need the fingerprint again only once the app's task is gone,
  Kraken-style (`DeviceLock.kt`, `ui/src/state/device-lock.ts`), and
  behind a secure lock screen they close once the phone has been locked for
  an hour, and
  open again by themselves as it is unlocked (`ACTION_USER_PRESENT`, the
  screen on with no keyguard locked, the activity in front with none):
  `Relock.kt` holds a copy of K2, wrapped under a Keystore key of its own
  made with `setUnlockedDeviceRequired(true)` and no per-use
  authentication, in the process's memory only, made whenever K2 last
  opened the tier through Kotlin (the fingerprint's `open-main`, `on`,
  `split`, and each reopen) and used once; behind the lock screen the
  Keystore refuses that key to the app itself. At the unlock the
  biometrics are looked at first, then `unlock {mainKey}` from `call`
  with no prompt, and the page reloads into the messages, the chat that
  was on screen opened again (its newest messages, not the scroll
  position); the reloaded gate shows only "Loading…" meanwhile
  (`deviceRelockPending()`, `__anotherRelock(opened)`; after 15 s with no
  word the gate offers the fingerprint). The lock itself (the screen going
  off over the keyguard) seals the notices' words, those of the hour too,
  stops what the page plays and publishes the drafts; an unlock within the
  hour reloads nothing. The hour (`LockHour.kt`) is counted by
  `elapsedRealtime`, sleep included, and looked at when the screen comes
  on, at the unlock, as a window of ours comes to the front, and at each
  push and keepalive, before anything is read; a Handler and an alarm
  allowed in Doze carry it out with nobody there. An hour that a sleeping
  phone let pass is closed first at the unlock, the page drawing nothing
  meanwhile (`deviceLockDue()`). A lock a frozen process hears of late
  counts from when the person was last seen in it. A debug build takes a
  shorter hour from `files/lock-hour-ms`.
  Out of sight the app notes every 20 seconds, by a timer that wakes nothing
  and stands still in a frozen process, that the person has the phone: a
  lock counts from itself where the last note is fresh, else from that note,
  the earliest the lock can have been. A close held back for a call or a
  transfer is asked for again after 5 minutes, then ever less often; after
  half an hour transfers, and rings nobody answered, are ended for it (the
  store locked, its call tier opened again), a call that is up never. A split store open at the hour's end
  closes even with no copy held (the Keystore would not make one, the
  phone locked while K2 was opening the tier): the page is told
  `__anotherDeviceLocked('fingerprint')` and the gate says the unlock
  asks for the fingerprint this time. Locks, reopens and closes run in
  order on one worker, so a screen-off heard during a reopen closes the
  tier again once its hour is over, and an open that ends with the phone
  locked has that lock's hour run over it. Before each close the page publishes its drafts
  (`deviceLockFlushed(seq)`, at most a second; `seq` is the number
  `__anotherDeviceLocked(kind, seq)` gave, so a late answer to an earlier
  close releases no later one). A close libtacky holds back
  for a call or a transfer leaves the store `unlocked`; meanwhile the
  page takes that as `call` (`deviceClosePending(status)`), so a fresh
  window asks for the fingerprint, which calls the held close off. After
  "Lock now" the live page is told too (`__anotherCloseHeld(pending)`):
  it puts the chats behind the gate without a reload (the call's media
  lives in the page) and says the close waits for the call; the close
  carried out later reloads it. A silent reopen over a held close goes
  through the same call-off, which opens the tier with the copy's K2
  where the close went through meanwhile. A lock heard between the
  fingerprint's open and the copy made after it drops that copy. Any
  time in the background closes nothing. The shell sends `storage close_main` for
  good, the copy dropped, when the task goes (a swipe from Recents:
  `onTaskRemoved` of ConnectedService or CallService, the activity
  finishing for good, or a fresh window in a process whose earlier one
  is gone), when the phone's biometrics change (`EnrolmentProbe.kt`, a
  Keystore key with `setInvalidatedByBiometricEnrollment(true)`), at
  "Lock now" (Settings, Privacy), and, on a phone with no secure lock
  screen, whenever the activity stops (not for a picker the app opened
  itself; no copy is ever made there, `setUnlockedDeviceRequired` meaning
  nothing without a secure lock). A process that dies takes K2 and the
  copy with it. On a close libtacky
  shuts the main tier and drops K2, the sessions go on in the call tier,
  what arrives is kept sealed for the main tier and filed when it opens,
  and the call tier walks the archive for what the server kept meanwhile.
  K2's Keystore key needs a fresh prompt for every use and
  `setUnlockedDeviceRequired(true)`, and the copy's key the latter, so
  behind the lock screen not even the live process can unwrap the copy
  (K2 reaches libtacky as base64 in JVM strings, released, not zeroed,
  so earlier copies may linger in freed memory of the process);
  the open tier's keys in libtacky's memory are guarded by the phone's
  own screen lock while it is in use and for the hour after its lock. The page reloads on `storage
  <Locked> -reason main`, keeping only each chat's name and mute state
  (sessionStorage) for the notices of the locked time: libtacky's
  `notify <Sealed>` names the chat and nothing of the message, so they
  read as a push's ("Mira", "2 new messages"; a room only where it is set
  to every message). A 1:1 chat with no name kept is titled by the name
  its message gives (libtacky 1.5.0's `name`, the message's XEP-0172
  `<nick/>`, as a gateway names its contacts) with the address beside it,
  else by its address; on
  Android a push for a message the call tier told of first is not shown
  again but lends its name to a notice titled by the address, and the
  sealed notice's ids count as a push's, so the unlock's readable notice
  of the same message never comes back once it was swiped away. A message
  libtacky names twice by `<Sealed>` (live, and again from the call tier's
  archive walk, by its archive id) is told and counted once
  (`SealedNotices.again`, the page's `#sealedAgain`), and one stamped more
  than 10 s before the chat's read point is not told
  (`ShellNotifications.sealedRead`).
  The gate asks for K2 again when the app is next in
  front with the phone unlocked, unless the shell's reopen is coming or
  just opened the tier (after "Lock now" it waits for Unlock);
  coming back in front calls off a close libtacky held back for a
  transfer on a phone with no secure lock. Calls are unaffected: a call
  push rings from its summary on the native surface, and when the person
  answers, the backend comes up with K1 in the call tier, where the
  propose arrives and the call connects (docs/android-calls.md). An
  unsplit store (an old install before its first unlock by the person)
  behaves as before: the push job opens it whole and posts real notices.

  A phone with no secure lock screen (an emulator, a phone set to swipe or
  none) cannot make a key bound to the person: K2 is then sealed under a
  plain Keystore key like K1, no prompt is shown, `deviceUnlockHardware()`
  answers false and the page says that the lock there is not
  hardware-enforced. The passphrase, where the store has one, is the escrow
  of both tiers and the way in when K2 is lost; there is no recovery key
  any more (2026-10-25), and a store encrypted by this device's key alone
  is recovered from a sealed backup. With the switch off (strict
  passphrase mode) both keys and both Keystore entries are gone and a push
  shows only the summary.
- No way of push -- no Play services and no distributor: "Use push" is a
  dead switch that says so, and the reader is asked once whether to stay
  connected ([docs/delivery.md](delivery.md)).
- Which way (`PushRegistration.pick`): the reader's pick while it is
  possible; the distributor in use before; Google push where Play services
  are there and it was never turned down; the only distributor installed;
  several, and the reader is asked (the register answers `choose a
  UnifiedPush distributor`, pushStatus `choose: true`). Chat apps that
  carry a distributor of their own (Conversations, Monocles, Cheogram,
  blabber.im, Quicksy, Snikket: `PushRegistration.EMBEDDED`) work only
  through the reader's own XMPP account and its push server, and lost
  pushes (forge #267): they are neither picked nor listed. A distributor
  declares nothing that tells the two kinds apart, so it is a list of
  packages; an unknown fork is one like any other, named in "Push through".
- "Push through" in Settings, Notifications' "While another.im is closed"
  names the way; with several, Change lists Google push and every
  distributor (`pushThrough`). A pick registers every account the new way,
  each old registration withdrawn after the new one stands, and the shell
  lets the old way go once no account is left on it
  (`PushServiceImpl.settle`: the distributor unregistered, or the token
  deleted), so an account whose server cannot take the new way keeps its
  pushes. A registration made one way is never renewed with the other's
  token or endpoint: its module is not theirs (`Push` `fcmNode`).
- The distributor in use uninstalled (`DistributorGone`,
  PACKAGE_FULLY_REMOVED), it is forgotten and every account registers
  again: through Google push where Play services are there and it was not
  turned down, said in Settings ("The push app was removed; Google push
  now.", pushStatus `fallback: "gone"`, until the reader picks a way);
  else with the reader asked. The page does the same when the way changed
  while it was away (`Delivery`, on resume), and the shell's next register
  finds it gone too.
- A distributor whose endpoint died at its server (a 404 there, which
  only apushd sees: forge #267) is not heard of by the app. The register
  goes to the distributor again once a day in a process that lives that
  long (`PushRegistration.RENEW_MS`), besides once per process, so a
  distributor that makes a new endpoint hands it over, and a moved
  endpoint is declared as below.

## The Android app through Google push (FCM)

There is one apk (until 0.10 two: `free`, without Google code, and `gms`).
Firebase Cloud Messaging (`Fcm.kt`, `FcmService.kt`) is in it, and nothing
of it runs unless Google push is the way. The build reads the Firebase
project's `google-services.json` from the file `ANOTHER_IM_GOOGLE_SERVICES`
names (copied into `gen/android/app`, git-ignored) and turns it into the
strings Firebase starts from, without the google-services plugin; built
without it, the app is the same and offers no Google push.

- **When Firebase runs.** The manifest takes out `FirebaseInitProvider`,
  which would start it with every process. `Fcm.start` starts it only while
  Google push is the way and push is on: as the page registers
  (`Fcm.fetch`), and as a push or a new token comes into a process of its
  own (`FcmService.onCreate`), where Firebase renews a token that needs it.
  The push itself needs no Firebase: one that comes when Google push is no
  longer the way is shown all the same. Google push left (`Fcm.stop`): the
  token deleted, the automatic token off, Firebase closed. Whether Play
  services are there is asked of the phone, not the network.
- **Which way** is above ("Which way"). The shell tells the page as `via`
  (`unifiedpush`, `fcm` or nothing), `google_offered` and `google` in
  `pushStatus`, and `available` is true for either way.
- **An update from one of the two apks** (`PushMigration.kt`; both had this
  application id and key, so 0.11 installs over either) takes the choices
  over once:

  | was | becomes |
  |---|---|
  | Google push in use | Google push |
  | a distributor such as ntfy in use | that one, as the reader's pick |
  | gms, a chat app's distributor picked (it delivered nothing) | Google push, and Settings says so (`fallback: "moved"`) |
  | free, a chat app's distributor picked (it delivered nothing) | no push; staying connected if they had said yes, else asked |
  | free, no distributor | no push; staying connected as it was |
  | gms, nothing chosen | Google push, the default; only offered where they stay connected instead |
  | push turned off | off |

  To whoever had the free apk Google push is only offered: their "Use push"
  is off, and turning it on takes it. Which apk it was is not recorded, but
  Firebase started with every process of the gms one and left its files.
  A chat app's distributor never delivered (its endpoint only answered
  404), so its registration is not counted as push: an account that cannot
  register through Google push is not "on" for it (`ShellPush.dead`). It is
  withdrawn once every account is registered through Google push, or once
  staying connected is answered (pushStatus `left`, `Delivery`). Killed halfway the
  migration runs again and ends the same.
- **The registration** is the same `push set_target`, with Firebase's
  token as the node, `apushCalls: also`, the shell's X25519 key
  (`apushEncryptionPublicKey`) and as `pushModule` apushd's FCM module by
  the name its disco gives: the service is found as for Web Push, from
  tacky's `search services` sweep, but by the feature
  `https://ns.another.im/push/fcm/0`, which apushd lists only when it has an FCM
  module, and the name is `push-module` in the XEP-0128 form of that
  `FORM_TYPE` in its disco#info (`disco info`; anotherim-server's
  deployment calls it `anotherimAndroid`). No VAPID key is asked for. A
  server whose apushd lists no FCM module, or names none, is `no-service`:
  no token is fetched, nothing is registered, and the delivery check offers
  the "connected" service, as where nothing pushes (docs/delivery.md). A new token (`FcmService.onNewToken`) is kept and, while the
  page is up, makes it register every account again
  (`__anotherPushChanged`), which withdraws the old node. With no page up
  the shell declares it itself from the registrations the page handed it
  (`pushRegistered`, PushTargets.kt): through the app's backend when it
  runs, else from a connect-on-push run started for it; one the page
  withdrew (`pushWithdrawn`) it forgets. A UnifiedPush
  endpoint the distributor moves is handled the same way.
- **A push** is apushd's high-priority data message, `apushEncrypted` and
  `apushKind` (`voip` for a call, `wake` for the keepalive's wake-up; a
  read push, `read`, at normal priority).
  `PushRoute.fcmBody` puts it in the body a UnifiedPush push decrypts to
  (`{"v":2,"kind","t","enc"}`, `kind` `message`, `call` or `read`, with no
  tag: one token serves every account), and from there it goes the UnifiedPush push's way
  (`PushServiceImpl.deliver`): the summary opened in Rust with the same
  key, the account read from the summary's `account` where the push has no
  tag at all; a tag the map does not know names no account and its summary
  is not believed, as over UnifiedPush (`push_notice.rs` `push_account`:
  any server holding the envelope key could register the token under a tag
  of its own), a call rung (`pushRinging`), the connect-on-push job
  or the summary. A wake-up without an envelope has nothing to show: it
  wakes or nudges a running backend and is dropped. One with an envelope is
  opened (`PushRoute.wakeBody`), since apushd passes no word of a sealed
  wake on to Google: kind `sealed` is the next section's, as is one that
  does not open or is of a kind not known; any other is dropped the same.
- **Upper case.** mod_apush writes the account (and the sender) nodeprepped,
  lower case, while the app names an account as it was typed. The account
  a summary names is the app's that equals it but for case
  (`push_notice.rs` `account_for`, over the accounts the page mapped), and
  every notice key, the page's (`keyFor`), the worker's tag and the shells'
  (`PushNotices.keyOf`, `notice_key`), is `acc\u001fjid` with the local
  part and the domain lower-cased, a resource kept; the shells' mute lists
  are kept by the account lower-cased, and a connect-on-push run compares
  accounts that way.

## Encrypted rooms on mentions only

The server holds back a mentions-only room's messages but for the mentions
it can read, and it reads none in an encrypted one. A server whose
disco#info for the account names `https://ns.another.im/push/sealed/0` wakes
a registration that asks for it by one silent push for all such rooms
together, and the phone reads for itself.

- **Asked for** by the Android app alone, with every target
  (`ShellPush.sealedMentions`; `set_target` and `set_public_target` with
  `sealedMentions: true`, a new token's by `PushTargets` too). libtacky
  (1.5.0-rc2; an older one ignores it) puts `apushSealed` = `1` on the
  enable where the account's server names the feature, the target has a
  device key and the mute lists go to the server ("Filter notifications
  on the server"), and "Mentions by nickname" is off; anywhere else nothing
  changes. Whether it is in force is in `push target_states`
  (`Push.sealedWakes`, asked as the line is drawn): only then does "With
  the app closed, mentions here do not ring." go.
- **The push**: over FCM a `wake` with an envelope, over UnifiedPush the body
  `{"v":2,"kind":"sealed","t","enc"}`. The summary is `{"v":2,"kind":"sealed",
  "account","id","t","any"}`; `id` is the newest message's. `any` true: the
  sender said that somebody is mentioned, and `chat` and `name` are the
  room's; false or absent: not known. Fields not known are ignored; a
  summary for an account not on this device is dropped (`push_android.rs`).
- **A wake whose envelope does not open** (a key made again, somebody else's
  server), or whose summary is of a kind not known here, may have taken a sealed wake's place while the phone slept, FCM
  keeping the last alone. It is taken for one without `any`: a run reads
  every account and nothing shows for it. Since anybody who has the token can
  send one, such wakes alone have one run a minute (`unopenedDue`): the
  others are dropped, nothing is kept or planned for them, and a run that
  another push has goes on as if they had not come.
- **The run** (`PushServiceImpl.sealedWake`) is connect-on-push's: it reads
  the messages, and libtacky's `notify <Notify>` rings if one names the
  person. Nothing goes up for the push. It says `conn set_active 0` before
  anything else, as every headless session, and never 1: an `<active/>`
  would end the server's long wait between two wakes. A backend that is up
  already is woken instead.
- **Its end.** Once the messages the wakes named are read, the run does not
  wait `READ_HOLD_MS` for the read points: a room's rows are read after its
  `<CatchupDone>` (`message history`, `mentions_me`), as libtacky says
  nothing where there is nothing to tell. The wait stands while a message
  names the person and is not told yet, when another push waits for the same
  account, and when the catch-up brought messages of a chat that may alert, a
  direct message's. While a named message is not found the run goes on, its
  60 s at most: its room may be slow to join. Where the wake named the room, that
  room's `<CatchupDone>` counts as found, since a correction's wake names the
  correction, which no row keeps. It may also be here already,
  from a run that was ended, so the room (without `any`, the account's rooms on
  mentions only) is read once the account is settled. A room that catches up
  holds the run 20 s at most. Every account is waited for and its rooms read:
  FCM and a push app keep one sealed wake for the whole phone, the last.
- **"Somebody was mentioned in Team"** (`MentionNotices`), only with `any`:
  the messages are closed (the run is in the call tier, or a backend that is up
  says so by `storage status`: behind the lock screen a store that is not
  split still reads), the run failed or has not started 30 s on, or this
  device cannot decrypt the message. Quiet, on a low channel of its own with
  no badge, one a room, replaced by the next. It goes when the room is
  opened (the bridge's `chatOpened`), read here or elsewhere, or told of by a
  notice of its own, and when its message is read and names somebody else: by
  a later run, or by the app's backend, whose page tells the shell of each
  room caught up with, after an unlock too (`roomCaughtUp`).
  It marks nothing as told of, so the real mention still rings.

## Other servers, through push.another.im

An account whose own server lists no App Server of ours (no
`https://ns.another.im/push/*` service in its disco sweep) but speaks standard
XEP-0357 (ejabberd's mod_push, Prosody's mod_cloud_notify) pushes through
another.im's public App Server, `push.another.im` (`PUBLIC_SERVICE` in
`state/push.ts`), as Conversations' accounts push through p2.siacs.eu. So
does one whose server lists `push.another.im` itself as its own but does not
name `https://ns.another.im/push/apush/0`: `set_target` would have that
server pass the envelope key and `apushCalls` on. A registration an older
version made so is withdrawn and made again; without an answer it stands
and is asked again a minute on. The order is the account's own App
Server, then the public one, then none
("This server offers no web push service."). `push support` (libtacky
1.2.17) says which: `standard` not `unsupported` and `tacky` empty. The
key (Web Push) or the FCM module comes from push.another.im as from our
own apushd; `push set_public_target` runs its register command for the
XEP-0357 secret and declares the target with pushModule, the secret and
the tag, and the apush fields beside (`options`: `apushCalls`, the envelope
key, `apushRead` where the shell withdraws notices; `muteLists` as for our
own servers), which libtacky (1.5.0 on) sends only to an account server
whose disco#info names `https://ns.another.im/push/apush/0`: a mod_apush
there (anotherim-server's `prosody/mod_apush` for Prosody) keeps them from
the App Server, decides each push as our own servers do and seals the
summary to the key, so those pushes are named, counted and opened like our
own servers' (apushd's public path passes the envelope with the tag).
Anywhere else the foreign server learns no mute list and nothing is
sealed. Those pushes are contentless: the worker, the desktop and the
Android shell show "New message (account)" by the tag, and on Android
the push wakes the app to fetch (FCM's `apushTag` is the body's `t`,
`PushRoute.fcmBody`). The account's push row says "Push through
another.im". Nothing is asked of push.another.im before the reader turns
push on; turning it off withdraws the target (`remove_target`). Accounts
on another.im itself never take this path. A libtacky without `push
support` has no public path. The register command runs
once: libtacky keeps the target with its secret and enables it on every
fresh session, so a connect with the same node and module asks
push.another.im nothing (apushd allows 10 commands an hour per user). It
runs again for a new node, a day after the last, when the reader turns
the server filter (so libtacky hears the choice), or after a failure once
its backoff (1 min, doubling to 1 h) is over. A new node never goes out
with `set_target` (its secret is made for its node): the page in the call
tier (`#registerLocked`) and the Android shell's PushTargets (`via:
public`, the way under it in `way`) run `set_public_target` again with the
module and tag registered before, the apush fields and the reader's choice
of the mute lists beside them, under the same backoff, the shell's kept
in the `push_targets` preferences per account. A connect-on-push run sends
it once that account is connected, the command being an IQ to
push.another.im, and waits for its answer; a refusal leaves it owed for the
next run (forge #264).

## A push that names no chat

Stock `mod_cloud_notify` (Prosody), ejabberd's `mod_push`, apushd's public
path and a summary whose envelope did not open all push with no sender: one
for every message of a muted room as much as for a 1:1. Nothing in such a
push proves there is a message to tell of, or that its chat is not muted,
so no shell sounds on its word alone:

- **Android** (`PushServiceImpl.deliver`): with no backend in the process
  nothing goes up. The push is kept for a connect-on-push run
  (`PushConnect.Pending`, not shown). The run's `notify <Notify>` is the
  alert, libtacky's mutes, mentions and read state applied; a run that
  reads the messages and settles with none shows nothing. A run that fails
  or runs out, and a run not started 30 s on (`PushConnectWorker.watch`, the
  expedited quota spent, Doze), shows the senderless notice "New message
  (account)" on the quiet channel;
  one shown for a late run is kept as shown, so the run still connects when
  the system starts it. Where nothing can read, the quiet notice is all
  there is and goes up at once: the app's own backend out of sight (woken too,
  `PushWakeWorker`: it may be frozen or have its messages locked with the
  phone), and a run handed off to "Stay connected"'s held session.

  A locked run (the call tier of a split store) reads no message, but its
  session walks the account's archive and tells each new one by `notify
  <Sealed>`, mutes and mentions applied. So the push waits for the walk too,
  and `PushSilence.kt` is the one place that says whether it may end in
  silence. It asks what is *known*, not what is in doubt: every line below
  has to be plainly so, and anything else, an answer that never came
  included, is the quiet notice. A phantom is a nuisance, a message nobody
  hears of a loss.

  | Known | Else |
  | --- | --- |
  | the run stood and the account's session came up | no network, refused, out of time |
  | a walk of the archive began, and the last one went to its end (`message <CatchupStarted>`, then `<CatchupDone>` without a `reason`, both with an empty `jid`) | no sealing key yet, a full inbox, the archive refused or cut short |
  | no earlier locked run was killed at its work (`PushConnect.walksBegin`) | libtacky took a message for told before its notice was up; the messages open settle it |
  | the archive keeps everybody's messages (`mam prefs`: `always`, nobody on `never`) | ejabberd's own default is `never`; `roster` leaves out strangers; a server that will not say |
  | the push cannot be a room's (`RoomsHeld`) | see below |
  | no call ended that never rang here, that no other device took and that has no notice of its own (a missed call named, below), and the walk began within a ring of the first push, or a named call rang when the pushes came (`UnrungCalls`) | a caller the closed messages' hints do not know: of that call there is `calls <Ended>` alone, or nothing where it is older than a ring |
  | when the push came, and when the walk began | |

  With all of it known nothing is shown, a quiet notice that stood goes, and
  a push that came after the walk began is left to the next run (watched like
  any other, 30 s). A chat's own notice of the account does not answer for
  another push: where a line is open the quiet notice stands beside it.
  A quiet notice that is or may be a missed call's stays through later runs
  and other chats' notices until the messages were open with the session up:
  it is kept on disk for the account (one shown with no network, as in Doze,
  may be a call's). While the quiet notice shows it is not posted again within
  15 minutes; swiped away, the next open push puts it back.

  A missed call is told by name where libtacky names it (`notify
  <MissedCall>` of the call tier, since 1.5: one that rang here, and one the
  walk finds, however old; `MissedCalls.kt`, and the page's `onMissed` where it
  tells `<Sealed>`). One notice a caller, titled by the name the chat's notice
  has, or had while this process lives, else the address's local part; how many
  since that notice went, and when the last was. It sounds for a call of the
  last five minutes only, and not where the chat is muted: a mute takes the
  sound, not the call. A call is told once, by its
  `sid`, kept on disk: the phone's own ring, a push's `callend` and the event
  are one. A quiet notice whose every push came while such a call rang goes once
  a run names the call and knows the rest of the table.

  Rooms are in no archive of the account's and the call tier is in none. The
  server pushes a room's message only to a session of the phone that is in
  the room, one left hanging where the process died with the messages open;
  one that closes them leaves its rooms, and that counts once the server
  answered something after it (`LiveNotices.closed`). `RoomsHeld` remembers
  which it was (an unlock over the kept stream counts as in the
  rooms again): where a full session may still hang (7 days at most; ejabberd
  holds one for a phone 72 hours by default) and the page's list names a room
  that alerts, the push may be a room's.

  Not covered: a message its sender asked not to be kept (`no-store`) and the
  server pushed all the same is in no archive. The run gets it as the old
  session is resumed or, with none, from the offline store; where neither
  has it yet (another session of the phone still held), it is told once that
  one runs out.
  A call's push naming no caller (an unsealed `kind: call`) is the same: it
  rings for the run's propose, never on its own word. A burst of pushes
  shares one run (`PushConnectWorker.enqueue` adds none while one is queued
  and not started), and a run for pushes alone waits only for the accounts
  they name (`PushConnect.Run.only`); libtacky still connects every enabled
  account.
- **Desktop** (`unifiedpush.rs` `catch_up`, `push_notice.rs` `desktop_act`):
  the backend catches up -- a push start makes the app with its window
  hidden, as the tray's hidden start does; a running app's backend is told
  `conn network_changed` -- and the page alerts. The senderless notice shows,
  quietly, only when the account has not connected 30 s on, and once per
  account in 15 minutes. A read push (the desktop asks none) shows nothing.
- **Web** (`push/notice.ts`): a worker must show a notice for every push, so
  it shows the senderless one silent. The page withdraws the account's
  senderless notices (`acc\u001f*`, the shells' `acc\u001f`) when the
  account connects and on any read of it (`Notifications`).

Every push also has the running session look at its stream, at most once a
minute: FCM's `wake` wakes or nudges the app's backend instead of being
dropped (`PushServiceImpl.wake`), a push with the app in front nudges it, the
desktop connector nudges for a focused window, and the service worker tells
every open page (`anotherim:push`), whose `Push` sends `conn network_changed`.
A frozen or silently dead stream is replaced; a live one answers a ping.

A web account's call and its end are notices of their own (tag
`acc\u001fjid\u001fcall`): a call's end replaces the call's notice, never
the chat's unread messages'.

## One browser, several keys

A service worker registration holds one push subscription, made with one
VAPID key, and each apushd has its own key. Two accounts on servers with
different apushds (or one on push.another.im) used to unsubscribe each
other's subscription at every connect, while both rows said "on". Now
(`subscriptionFor` in `state/push.ts`): the main registration's subscription
is used when it was made with the key; one made with another key is replaced
only when no other account's registration still names its endpoint;
otherwise the key gets a worker registration of its own, scope
`push/<key id>/` beside the app (`registrationFor`), with its own
subscription. The same `sw.js` runs there; the page withdraws notices across
every registration, and turning push off unsubscribes them all.

A registration made with the account's own App Server stands through a
service sweep that misses it (a disco timeout, apushd restarting): the
account never moves to the public path on such a miss, which would hand its
token, tag and domain to a third party; it stays "on" and is looked for again
a minute on. Turning push off and on again forgets the record's service.

The desktop's distributor may send another endpoint after `Register` (a new
server, the distributor reinstalled): every account then registers again,
as for a dropped one (`shellEnv` `onSubscriptionChange`).

## Is push working

"On" used to mean only that an enable was answered. Now (push review H7,
H8, H9, M9, M15):

- **Settings** shows, for an account whose push is on, which way pushes
  come ("Via ntfy", "Via Google push", the browser vendor's) and when the
  last one came to this device (`lastPushWords`): the Android shell's
  `last_push` (any push, any way, any kind, `PushServiceImpl.heard`), the
  desktop connector's, the service worker's (a cache entry it writes on
  every push).
- **libtacky's refusals** (`push <Refused>`, libtacky's fix/push-health):
  a definitive one (apushd refused the public register, the account's
  server refused the enable) is the account's error in the server's words;
  a transient one keeps the row on and says it retries; `push <Accepted>`
  clears it. An older libtacky sends neither.
- **A UnifiedPush app gone**: Google push takes over by itself where Play
  services are there and it was not turned down (above, "Which way"); a
  distributor is asked again once a day, so a dead endpoint is replaced.
- **FCM dropped what it held** (over 100 pending, `onDeletedMessages`): a
  catch-up run (`PushConnect.wantCatchUp`), or the running backend woken.
- **A push that does not decrypt**: a quiet "New message", a catch-up, and
  every account registers again -- now where the page is up, else at its
  next start (`status` `reregister`). The notice and the registration once
  an hour at most, the catch-up for each such push.
- **"Stay connected" refused**: when the system will not start the service
  again (Android 12+, not exempt from battery optimisation) or its session
  ends by itself (a strict passphrase, no account), a visible
  "Disconnected" notice says so, and a periodic catch-up run
  (`CatchUpWorker`, every 15 minutes with a network, ordinary work in a
  chain of its own: the expedited quota is the pushes') fetches what came
  until the service runs again. Every push also pokes the held session
  (`conn network_changed`), so a dead socket does not wait for the alarm.
- The push switch turned in another tab is followed (the `storage` event).

## The unread count

`ui/src/state/unread.ts` keeps N, the unread messages of every enabled
account: the sum of the chat rows' `unread`, a chat left out while it is
muted, mentions in it included (a muted chat raises no notice, mention or
not, and the chat list greys its count). It is read from every account's
`chatlist get` and followed through `chatlist <Item>`, `<Remove>` and
`<Changed>`, so a chat read here or on another device takes its count off.
The rows are noted as the events come and the sum worked out once per burst
(`ui/src/state/batch.ts`: one frame, 16 ms, from the first event), as are
the chat list's rows in the store and the tray's count: a presence flood is
one `<Item>` per contact that changed, each delivered in its own task.

- **The title**, everywhere: `(N) another.im`, or `another.im` at 0
  (`APP_NAME` in `ui/src/build-config.ts`; a brand, never translated), set at
  most every 250 ms. The desktop shell does not carry `document.title` to
  its window on Linux or Windows, so the page also calls the window's
  `setTitle` (`core:window:allow-set-title` in
  `src-tauri/capabilities/default.json`). The Android app has no title bar
  and sets nothing past the document.
- **The launcher badge**, desktop shell only (`unread_badge`,
  `src-tauri/src/badge.rs`). On Linux the shell broadcasts
  `com.canonical.Unity.LauncherEntry.Update` (`count`, `count-visible`,
  hidden at 0) on the session bus, as Telegram does; Ubuntu Dock, Dash to
  Dock, Dash to Panel, Plank and KDE's task manager show it. Plain GNOME
  Shell's dash shows nothing: it needs one of those extensions. Tauri's own
  `setBadgeCount` is not used: it goes through libunity, which the docks and
  the Flatpak runtime do not have, and only names `<productName>.desktop`.
  A dock lights the launcher whose desktop file ID the signal names
  (`src-tauri/src/launcher.rs`):
  - Flatpak: `im.another.messenger.desktop` (`$FLATPAK_ID`). A broadcast
    signal needs no `--talk-name`: the proxy filters calls and the
    broadcasts an app receives, not the ones it sends.
  - .deb: `im.another.messenger.desktop`, the launcher it installs since
    the three packages share one desktop file, and `another.im.desktop`
    (tauri-bundler's `<productName>.desktop`, now a hidden stub, the
    launcher of older .debs).
  - AppImage: `im.another.messenger.desktop` as it ships, plus whatever an
    integrator installed for this file (AppImageLauncher and appimaged:
    `appimagekit_<md5>-…desktop`; Gear Lever: `gearlever_…desktop`), found
    once per run in the XDG `applications/` directories by an `Exec=` that
    names `$APPIMAGE`. An AppImage run from a download with no desktop file
    anywhere has no launcher of its own to badge; one integrated by a tool
    that writes something other than its path in `Exec=` is missed.

  Outside a Flatpak every candidate is sent; a dock ignores the IDs it has
  no launcher for. macOS puts N on the Dock icon (Tauri's badge label).
  On Windows the count is the taskbar button's overlay icon
  (`ITaskbarList3::SetOverlayIcon`): a red disc with N drawn in white
  (`src-tauri/src/overlay_badge.rs`, "99+" past 99), cleared at 0, put back
  when the taskbar makes the button again (`TaskbarButtonCreated`: the
  window shown from the tray, Explorer restarted); Tauri's
  `setBadgeCount` does nothing there. Android's launcher counts the app's
  notices by itself.

## The installable app

`ui/public/manifest.webmanifest` and the icons (`tools/icons.sh`, from
the "Another.im Icons" design in `tools/icons/design/`) make the web
build installable; `sw.js`, bundled on
its own by `vite.config.ts` (`serviceWorkerPlugin`), caches the shell so an
installed app opens without the network. The worker is registered only on a
secure origin and never in the Tauri window (WebKitGTK gives its custom
scheme no workers); in `make dev` only with `?sw`.

## What a deployment needs

1. **mod_apush** beside ejabberd's mod_push on the XMPP server
   (anotherim-server, `ejabberd/modules/mod_apush`; until 2026-10-07 mod_fpush).
2. **apushd** as a component, with a `webpush` module and a VAPID key
   kept for good (a new key strands every subscription). The rig does this by
   itself since 2026-09-25: `make another-xmpp-server DOMAIN=…` makes the key
   once into `state*/push-server/vapid.pem` unless `FPUSH_VAPID_KEY_FILE`
   names the operator's, and the `webpush` module is always configured.
3. The web client on **https** (push and service workers need a secure
   context).

## Left to do

- **UnifiedPush against a real distributor.** None is installed where this
  was written; the connector follows the spec text, and its crypto is tested,
  but the D-Bus half has not met KUnifiedPush or ntfy yet. The AppImage cannot
  install the service file, so there a closed app is not woken (a running one
  is). macOS and Windows have no UnifiedPush.
- **A real browser vendor's push service.** The whole chain up to that hop
  runs end to end in another-xmpp-server's rig since 2026-09-25:
  `test-xmpp-rig.sh` takes the VAPID key through the `#key` command, makes a
  subscription in `rig/webpush-sink.py` (the vendor's end of RFC 8030 as a
  Python fake: P-256 keys, `auth`, the device's X25519 key), enables push with
  the node exactly as `encodeNode` writes it, and for a message to the offline
  account checks the POST the `webpush` module sent -- the VAPID signature
  against the command's key, `aud` and `exp`, the `aes128gcm` body opened
  with the subscription's keys to `{v: 1, kind: alert, t}`, and `enc` opened
  with the device key to the XEP-0357 summary naming the sender -- then a
  rotated subscription (disable, enable) reaching the new endpoint only. What
  no test has met is a real vendor (Mozilla, Google, Apple) and a real
  browser's `PushManager`; the fake follows the RFCs, not their quirks.
- **Mutes on the server.** A muted chat's push still wakes the phone and
  the distributor: the client drops or silences it, but only the server
  could leave it unsent (mod_another_fpush would need the account's
  mute list, which is in a private PEP node it does not read), and a push
  without a sender (no envelope key, or `include_sender` off) cannot be
  matched to a chat at all.
- **The read push on iOS.** mod_apush sends it to an iOS registration
  that asks (`apushRead`), and apushd as a silent background push, never
  an alert and never to PushKit; the Swift app neither asks nor handles one
  yet: it would have to open the envelope in the app (a background push
  never reaches the notification service extension) and remove the chat's
  delivered notifications, and iOS runs it for one only when it likes
  (never after the user force-quit the app).
