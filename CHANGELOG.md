# Changelog

What changed in another.im, newest first, in plain words. Each version
names the libtacky it is built on: that is the library underneath that
talks to the server.
A button or menu item whose words change is named here with its old and
new words: the end-to-end tests find controls by their English labels.

## 1.5.0-beta4 — 2026-12-28

Built on libtacky 1.5-rc6 (4e6f8bbe4). A beta, for testing; 0.10.6 is the release. It lists
what changed since 1.5.0-beta3.

### Upgrading

- update every device of an account
- web: apps in chats (webxdc) are off until you switch them on in Settings,
  Advanced settings, Experimental features; what they kept stays

### Closed issues

- workspaces: choose per account whether they sync with it; an account you add
  while you have workspaces is asked about first (#328, reported by tlasol)

### Changes

- webxdc: in a browser the question before an app first runs also says that it may
  send data out; it is asked once more

### Fixes

- calls: a guest whose voice channel is full gets Join voice back, before it stayed
  at "Connecting…"
- calls: a call turned away by its media server says that it may be full, in your
  language
- chats: messages of your own server have "Your server" under its name, before "Not
  available"

## 1.5.0-beta3 — 2026-12-28

Built on libtacky 1.5-rc6 (4e6f8bbe4). A beta, for testing; 0.10.6 is the release. It lists
what changed since 1.5.0-beta2.

### Upgrading

- update every device of an account
- android: coming from 0.10, or from 1.5.0-beta1 without a PIN, the app asks you
  to create a PIN before it shows the chats
- webxdc: in a room whose server gives no occupant ids, an app you used before may
  take you for somebody new, once

### Closed issues

- video messages: opened full screen, one sounds once and goes on from where it
  was; a video playing in its bubble stops when another one starts (#320)
- rooms: the details show the room's description (#321)
- messages: a file sent with a picture has a card of its own, and a long file name
  keeps its extension (#322)

### New

- calls: a running call of a Matrix room has a bar with Join; where the chat is
  not encrypted it says that one cannot join
- forward: in a room that hides its members' addresses the bar says under which
  name the author will be shown (#319)
- webxdc: what an app says of itself (info) is a line in the chat; pressed, it
  opens the app at the place it names (href)
- webxdc: an app can notify the people of the chat (notify), by the chat's own mute
- webxdc: a link out of an app warns that it leads to an external website (#325, by
  tlasol)
- webxdc: your id in an app (selfAddr) is as other clients write it, and in a room
  without occupant ids no longer changes with the nick

### Fixes

Calls:

- after a short loss of the network the others hear and see you again in a call
  through a media server
- a camera turned on during a Matrix call is shown
- a Matrix call that could not be joined says why
- a room's call is joined only once you are in the room
- deafened as you join a voice channel or are moved to another, you hear nobody
- said when the chat could not be invited to a group call
- a rare crash as the sound of a call was closed down

Files and forwards:

- web: a picture from an encrypted chat can be forwarded into one that is not
- a photo cleaned of place and time says its right size
- forward: an author who is not named is "hidden author" in your language (#319)

Apps and the web client:

- webxdc: an app can be sent from a browser tab
- web: an offline start always opens the app itself

Your devices:

- a change the server did not take at that moment is sent again by itself; your
  other devices did not hear of it until the next one

Signing in:

- sign-up: a wrong or late answer to the picture brings a new one at once and says
  so; a refusal stands at the button, in view on small screens

## 1.5.0-beta2 — 2026-12-27

Built on libtacky 1.5-rc4 (725374e5b). A beta, for testing; 0.10.6 is the release. It lists
what changed since 1.5.0-beta1.

### Upgrading

- update every device of an account
- android: after the update the app asks you to create a PIN before it shows the
  chats; the fingerprint goes only together with a PIN
- a device of yours that was only marked as trusted has to be compared once
  before it gets older Matrix messages and the account's own keys

### Closed issues

- push: an account whose server lists push.another.im but runs no mod_apush
  registers through the public way (#316)
- calls: a participant not connected keeps the name on a small tile of a group
  call (#317)
- telegram: t.me and tg: links open in the app while an account is linked to
  Telegram: a person, group, channel, message, topic or invite; after linking,
  the app offers itself for tg: links from other programs on Android, Windows
  and Linux, not in the Flatpak (#318)

### New

- android: privacy and security settings, passwords, your keys, a backup,
  linking a device, logging out and deleting an account ask for the PIN or the
  fingerprint
- android: at the first start "Don't encrypt the database" is now "Don't use
  database encryption", with one question
- android: a group call or a voice channel keeps its microphone when you leave
  the app, with a notification to return or leave
- calls: camera and shared screen at the same time in the Linux app, and shown
  so in the Windows and macOS apps, with a peer that takes both
- photos: HEIC, AVIF and TIFF are cleaned too (#308); of a raw or an animated
  AVIF the app says that it may still hold place and time

### Fixes

Calls:

- the camera button follows the last press in the apps
- a screen shared from Firefox is shown as one, and Firefox can add its camera
  or screen in a call it was called into
- a screen stopped and shared again at once goes on; both sharing at once after
  an earlier share is seen on both sides
- web: a camera or a screen turned on while a call's connection is gone comes
  when it is back
- web: a camera turned off is let go, its light with it, and opened again when
  turned on

Rooms and topics:

- in a room that takes messages only so fast, several sent or forwarded at once
  wait and go by themselves, in order
- "General" no longer shows old messages as unread on the first join; a mention
  in a topic made while the app was off is told under the topic's name
- what was written while you were away in a topic that had been empty counts as
  unread, and its mention rings
- a room that somebody else signed you up for comes as an invitation; one you
  follow without joining is bookmarked, so your other devices know it

Encryption:

- a device of yours that was trusted without comparing codes is offered the
  comparison in My keys
- matrix: a device of yours only marked as trusted can be compared by emoji, for
  the older messages
- matrix: a chat that is encrypted there says so while Megolm encryption is off,
  with the way to the switch
- matrix: Retry works for a forwarded file or a sticker whose upload failed
- delta chat: a contact's messages lose the "not trusted" mark once you wrote to
  them; a mail that could not be checked says so

Signing in:

- a sign-up with a picture to read no longer shows two fields meant for apps
  that cannot show it
- a linked device on a network that blocks it is offered the password while it
  goes on trying

Other:

- android: a secret chat is told in your language while the app is closed
- web: a tab that leaves the page and comes back at once opens, instead of
  "already open in another tab"; a link in the address is kept when a start
  fails

## 1.5.0-beta1 — 2026-12-26

Built on libtacky 1.5-rc3 (ba76ec59c). A beta, for testing; 0.10.6 is the release. The
version follows libtacky's from here on: after 0.11-rc2 comes 1.5. It lists
what changed since 0.11-rc2.

### Upgrading

- update every device of an account
- 0.10 and the 0.11 release candidates are updated in place, their messages
  and settings are kept
- a chat unpinned in a workspace before this update may be pinned there again
  once, if another of your devices still had the old list: unpin it again
- unpin a chat's last pinned message on an updated device: on 0.10 or 0.11 it
  may come back
- Linux: `flatpak install --from https://flatpak.another.im/another-im-beta.flatpakref`,
  or the AppImage
- building it: Android's version code is counted from the version, 105000301
  here; `make check` holds the two together (docs/building.md)

### New

- a new installation starts with OTR secret chats, Telegram secret chats and
  Megolm encryption off; switch them on in Advanced settings, where OTR secret
  chats have a switch now. After an update or a restore from a backup they
  stay as they were; OMEMO is not touched by this
- an invitation link that makes an account is used: open it, paste or scan it,
  and the sign-up form of its server comes, the name filled in where it names
  one; a contact's invitation makes the account and adds them. A reload in
  between loses nothing
- a server that takes new accounts by invitation only says so in the sign-up,
  with a field for one; "I have an invitation" is there on every server
- pins are kept one by one: two devices no longer undo each other's, in a
  workspace and inside a chat
- rooms with channels: Ban… in a member's menu, and Manage members…, where a
  ban is lifted (#314); the open list of members follows who comes and
  who is put out
- the cross on a file of an unsent message takes it off all your devices and
  deletes it from the server at once, where the server offers that; a file
  you sent stays
- a file attached on another device is fetched when you send it, its size on
  the tile; if it is gone, nothing is sent and you are told
- forward and share: pinned chats come right after Saved messages
- a room pinned in another app while this one was closed is pinned here at the
  next start (#311)
- verify keys: a code with an OMEMO 2 key in its Ed25519 form, as some other
  apps show it, is read too (#315)
- the web app on a server of your own offers that server for signing in and
  signing up, and needs no host-meta there: `site.json` beside the page
  (docs/building.md)

### Security and privacy

- a stranger's notice shows their address beside the name they give, or the
  address alone; on a phone the end of the address stays in sight
- signing in with a code, restoring a backup, importing from Conversations: an
  account that goes through Tor, I2P or a proxy asks how to connect before it
  does; a restored one keeps its way
- one more account starts on the route your others use: Tor, I2P or a proxy
- a SOCKS5 proxy without its address, or with one that is none, is not taken:
  the field says what is missing
- a sign-in through an organisation goes to its sign-in server through the Tor,
  I2P or proxy chosen for it, or not at all. The sign-in page itself opens in
  the browser, which goes its own way
- a link to make an account asks before the app connects to its server
- a contact link, a contact request and Add contact spell out a domain that
  has letters outside the English alphabet
- web: an app from a chat asks before it opens for the first time
- web: a tapped notice opens its chat without naming it to the web server
- after a log out or Start over the app shows no notice for that account, also
  where its server still sends some; Start over also forgets what the notices
  kept of your chats

### Changed words

- "Preferences" is "Settings", as the menu calls it
- Threads: "Cancel" is "Close"
- a chat whose encryption is switched off can only be read, and says where the
  switch is: "Megolm encryption is off in Settings. …" is now "Megolm
  encryption is off in Advanced settings. …"
- a Matrix contact's chat says over the message field when Matrix encryption is
  off, with the way to the switch
- a server without gateways: Add contact asks for "Address", not "Address,
  @username or phone number", and "Telegram secret chats" is not in Advanced
  settings
- Russian and Ukrainian: a person's About is no longer called the app's

### Fixes

Notifications:

- a message a push told you of does not ring again when you open the app; it
  stays unread
- Android, and other apps locked with the device: a missed call is told
  while your messages are locked, by the caller's name while the app still
  knows it, else by the address; one notice a caller with the count and the
  last time
- Android: a group set to all messages also rings while your messages are
  locked with the phone
- an encrypted group set to mentions only also rings for a mention that its
  silent notice came before
- Android, locked, with a server whose pushes name no chat: no more "New
  message" for a push that brought none
- a workspace set to Off gives its chats their sound back when it is turned on
  again, however many they are

Chats and calls:

- a deletion that the room or the server refuses is undone, and the message
  says so
- why a message was not sent is readable at night
- a message sent in one window leaves no draft of it in the other
- a video the phone's decoder gives up on is started again, then offered to
  another player
- a refused file keeps its caption and reply for Retry
- pictures of an account that is turned off wait for it and are not shown as
  failed; a tap says to turn it on
- a call that rang as the connection changed rings on
- chat list: a contacts' group's tab goes with its last contact (#253)

Signing in:

- changing the password asks for the current one where the server wants it
- the question about a server's certificate comes in front of the sign-up and
  sign-in window
- web: a sign-in through your organisation that was refused says why at once
  (#310)
- a server that does not take a sign-in by link on a linked device: the app
  says so and asks for the password

Delta Chat:

- a stranger's words stay hidden until you accept the request; what they
  wrote before comes then

Android, Linux and macOS:

- Android without a screen lock: your messages stay open while you use an app
  opened from a chat
- Android: when an app opened from a chat crashes, only its window closes
- Linux and macOS: a window whose page crashed loads it again by itself

Other:

- a start with many pinned messages is quicker
- small faults of looks: the call's picture beside its settings, a contact's
  wallpaper down to the foot, a mention the search found part of, blocked
  notifications named, groups ticked where the chosen contacts are (#261)
- About names the holder of the rights, Another Foundation MTÜ, and libtacky's
  licence, GPL-3.0-only from this version on

## 0.11-rc2 — 2026-12-25

Built on libtacky 1.5.0-rc2 (2e482bd18). A release candidate, for testing; 0.10.6 is the
release. It lists what changed since 0.11-rc1.

### Upgrading

- update every device of an account: 0.11 does not share mutes, pins, trust
  and keys with 0.9
- 0.10 and 0.11-rc1 are updated in place, their messages and settings are kept
- a device on 0.10 cannot write to your Delta Chat contacts: the gateway
  refuses its messages
- in encrypted groups, members on 0.10 or older cannot read some first words
  of new members
- Linux: `flatpak install --from https://flatpak.another.im/another-im-beta.flatpakref`,
  or the AppImage
- building it: libtacky's protocols are named in the Makefile
  (`BACKEND_PROTOCOLS`), Android's version code is 10952
- server side: 202612.1 for the push changes, MUX 0.4.0-rc2, Telegram
  gateway 0.7.0-rc2

### Security

- photos: place, time and camera data are taken out before a photo is sent;
  "Clean photo metadata" in Privacy and security, on by default (#308);
  "Send as a file" keeps the original; HEIC, AVIF and TIFF cannot be cleaned
  yet, the app says so
- files: a file of an encrypted chat goes encrypted or not at all; its key
  could be sent along when encryption was switched off during the upload
- files: "Send without encryption…" is gone for a file that failed in an
  encrypted chat; Retry sends it anew
- delta chat: a stranger who writes through the mail gateway is asked about,
  not let in
- sync: a device you have not verified no longer keeps the verified ones
  apart on trust, encryption and privacy choices
- megolm: with Megolm switched off in Settings, its chats are read-only
- reactions: one that came in the clear on an encrypted message wears an
  open padlock
- apps: an app opened from a chat never takes the keyboard from the page
  beside it

### New

Chats:

- files attached to an unsent message are on all your devices, and any of
  them can send it
- a file taken out while it is still going up is deleted from the server,
  where the server offers it; one that is up already stays there, encrypted
- a text over 10,000 characters can go as one text file; splitting one takes
  half a second, was minutes

Apps:

- Linux: WebXDC apps and Telegram mini apps open beside the chat; a button
  moves them to a window and back, with their state
- an app you downloaded, saved or sent once needs no new download in another
  chat or account you send it to
- one header, the app's own, with the window's buttons in it

Telegram:

- a group's topics count unread messages and ring for mentions without being
  opened first
- the group's row shows a mention in any topic, its People button the number
  of members
- "@" finds every member by name

Push:

- Android: with the app closed, a mention rings in an encrypted room set to
  "Mentions only"
- "Filter notifications on the server" is on by itself where your server has
  our push module; it then knows what you muted

### Fixes

Notifications:

- Android: no more silent notice when the chat, or its locked notice, has an
  older unread message
- the server's filter was never on before Settings was opened
- a phone is told of its rooms while a desktop is online (server 202612.1)

Names:

- a chat has one name everywhere, the chat list's: forwards, notices and
  menus showed the whole address (#250, in part)

Offline:

- edits, reactions and deletions wait with a clock, survive a restart and go
  once
- a refused edit gives your words back
- not connected, a file for a chat not known to be encrypted is asked about
  first
- drafts: words typed after a send, and drafts over 16 kB, survive a restart

Rooms:

- topics are joined again after the gateway restarts or the link is resumed
- a room left while its server was away is not joined again
- a mention in a channel you never opened shows up in it
- adding somebody whose request waits answers it, on Openfire too

Interface:

- the lock screen no longer has two buttons called "Unlock" (#313)
- no empty space in settings rows on a phone (#312)
- a room that another client adds already pinned shows as pinned (#311)
- sign-in through an organisation: an impossible address is refused, a photo
  that is no picture is left out (#309, #310)

OpenPGP, Delta Chat (experimental):

- a device that got your key opens the older messages
- a verified device shows its key without a restart
- messages and files over 48 kB open in a browser
- a group shows what members write who are not your contacts

### Known problems

- a deletion that the room refuses still looks deleted to you, while others
  have the message
- delta chat: a stranger's words show once you open their chat, before you
  answered the request
- delta chat: after you accept a stranger, what they wrote before comes with
  the next start
- group calls: Android loses the microphone when you leave the app
- topics: a mention in a topic made while the app was off does not ring
- topics: on the very first join "General" can show a few old messages as
  unread
- apps beside the chat: Linux only
- a file sent from a draft by link has a preview for the first picture alone
- the Windows build is unsigned; there is no macOS build
- the PIN cannot be recovered

## 0.10.6 — 2026-12-25

Built on libtacky 1.4.6 (60c1aabd7). A patch of the 0.10 line: please update.

- Files in encrypted chats: in rare cases a file's key could be sent
  along without encryption. That can no longer happen. Please update.
- A file that failed to go in an encrypted chat can be retried; sending it
  without encryption from there is no longer offered.
- Android: a new message rings again also when the chat has an older
  unread one.
- Your verified devices share what you decide (whom you trust, which chats
  are encrypted, your privacy choices) also when the account has a device
  you have not verified. That device could keep them apart before.
- When a device of yours that is not verified has put up keys nobody here
  can read, no new ones are made over them. Verify that device or remove
  it, and all goes on.

## 0.11-rc1 — 2026-12-24

Built on libtacky 1.5.0-rc1 (028d24eec). The first release candidate of
0.11, for testing; 0.10.5 stays the release. It lists what changed since
0.10.5.

### Update every device

- A device of yours still on 0.9 keeps working, but mutes and pins of
  one-to-one chats, trust and keys no longer pass between it and your
  updated devices. Do not sign in on a new device with 0.9, and do not
  reset cross-signing there.
- In encrypted groups, members still on 0.10 or older cannot read some of
  the first words of people who have just joined.
- "Always download from" is now changed only by devices you verified. An
  older device of yours may take choices away as it syncs; they come back
  under "Added by an older version", where you allow them again.

### New

- Android: a PIN for the app, 6 to 12 digits, opens your messages, with
  the fingerprint beside it. A new install makes one at the first start.
  After an update it is offered once where the phone's lock guards your
  messages, and Settings, Privacy and security has it. A stuck fingerprint
  service no longer keeps you out. After a few wrong PINs come growing
  waits; nothing is ever erased. "Don't encrypt the database" is the way
  without a PIN (#303).
- OpenPGP for one-to-one chats, off by default: a switch in My keys, then
  the padlock offers it beside OMEMO where the contact has a key. A backup
  code brings your key to another device.
- Delta Chat contacts, experimental, off by default: also in My keys, for
  servers with a mail gateway. Invite a contact shows and takes their
  invites.
- A new private group or team is end-to-end encrypted from its first
  message where the server can do that (MUX 0.4); New room has the switch.
  Every member then sees every member's address. A text channel can be
  made without encryption, for good, and says so over its message field.
- Camera and screen at the same time: in a one-to-one call in Chrome, Edge
  or Firefox, with a peer that takes both, and in calls through a server
  where supported. In a one-to-one call their screen is large, their
  camera small; a tap swaps them.
- Camera and Share screen work in a call through a gateway.
- Android: a picture waiting above the message field has a pencil that
  opens it in the phone's own editor (#275).
- A double click beside a message answers it on a desktop.
- A code block that names its language is shown in colours (#256).
- Logs and debug: "Anonymous report" makes a copy of the log with names,
  addresses and messages taken out. You see it first, and it goes only
  where and when you send it.
- About has "Copy version info" and "Chat with the developers".
- Windows: the uninstaller asks whether to delete messages and keys too.
  An update does not ask. The first one, from 0.10 by hand, may still show
  the old box: leave it empty.

### Changed

- Android: one app for everyone. It installs over either of the two there
  were and keeps your choices: Google push, ntfy or another push app, or
  staying connected. Other chat apps are no longer offered as push apps:
  they never delivered a push. Google is contacted only while Google push is
  on (#267, #268).
- Android: "Use push" (was "Push") and "Stay connected in the background"
  are two switches, in any combination. On phones that close apps by
  themselves a line leads to the phone's autostart switch (#277).
- Settings, Notifications says when a push last came and when the push
  service refused or stopped answering; the registration mends itself.
- A push that names no chat no longer sounds by itself: the app looks
  first. A quiet "New message" stays where it cannot look (#295).
- Locked phone: strangers' calls ring only if you allow calls from
  strangers. A message this device cannot read is told and counted, and a
  mention in a room is told (#271).
- Notifications say what a file is and how long a voice message or video
  runs, and go only when their message was read.
- A full swipe on a chat's row closes the chat (it pinned it); the tiles
  are Close, Mute, Pin (were Pin, Mute, Close).
- A gateway is one your own server lists or one you linked in this app.
  People behind any other are ordinary contacts. Add contact, New chat and
  a search for an @name ask every gateway you linked, not Telegram's only.
- A new contact's chat shows a key in the padlock's place until it is
  known whether they have encryption; a file for them waits for that.
- A group where not everyone encrypts asks once whether to keep encrypting
  your messages. A room that can no longer be encrypted says so and sends
  nothing until you turn encryption off.
- Voice channels are always encrypted. One made without encryption is not
  joined.
- "Mentions" in an encrypted channel now brings its messages in full and
  alerts for the mentions. A window's "Mentions" leaves chats with people
  alone, and its "All messages" reaches its rooms (#302, #306).
- A tab's number leaves muted chats out (#285).
- Log out takes this device off the account's encryption lists and deletes
  the account's pictures, files and voice messages from it too. What you
  saved stays.
- Alt+F4 or Cmd+W with Settings, a dialog or a menu open closes that, not
  the window.
- An error is said in short words of your language, also when the server
  speaks another; its own words may stand behind. Texts are shorter
  throughout, and on a narrow phone names and warnings are no longer cut
  or drawn over.
- Renamed: "My OMEMO keys" is "My keys"; "Push app" and "Use Google
  push" are "Push through"; "Choose another push app" is "Change";
  "Unlock with your fingerprint, face or screen lock" is "Unlock";
  "Destroy room…" is "Delete room…"; "Destroy hat" is "Delete hat"; "Join"
  after a ban is "Try again"; "Also search the server's archive" is "Also
  search on the server"; "Legacy mentions in MUC" is "Mentions by
  nickname"; "All notices" is "All licenses". In Contacts: "Ask for
  presence" is "Ask to see their status", "Approve" is "Allow them to see
  my status", "Stop sharing presence" is "Stop sharing my status", "Stop
  receiving presence" is "Stop seeing their status", "Unsubscribe and
  delete" is "Remove and stop sharing status".

### Fixed

- What you write while a room's server is away waits and goes by itself
  when it is back, for up to half an hour; it could be lost. So does what
  you write while the account is offline, edits and reactions too. In a
  browser a file picked offline waits as well.
- The first message of a new member of an encrypted room opens as soon as
  its key is there; it stayed unreadable. Rooms are joined again sooner
  after a server restart.
- The first message to a Telegram or other gateway contact, written as the
  chat opens, no longer fails.
- A message refused because its sender's key changed is a red warning with
  the way to the keys.
- A voice or video message goes to the chat it was begun in, as the reply
  it was recorded as. An album's caption never goes to another chat, and
  each picture shows its own progress. Retry and Cancel work in threads.
- Files, voice messages and albums go into Saved messages from a browser
  again; they failed.
- A file that had gone up unencrypted to a room that is encrypted now is
  sent anew, encrypted, by Retry.
- The false line "1 encrypted message cannot be read on this device" after
  an edit is gone.
- A first start after an update that takes minutes says "Updating your
  messages…" and is waited for. An empty chat list is no longer shown
  before the chats are read (#301).
- A room says how you were put out of it, and why (#299). A room that asks
  a CAPTCHA is not joined again by itself at every start (#300).
- Of two calls that cross, one goes on (#279). A call's sound comes back
  after the computer's sound server restarts. A back camera's picture is
  no mirror (#274).
- Android: swiping the app away no longer ends a call or "Stay
  connected". The screen stays on in a video call, group and voice calls
  ask for the microphone, and a call answered from a headset is not cut
  after two and a half minutes.
- Android: a call answered on its notification opens as "Connecting…"
  (#280); one that is over before it came up no longer crashes the app
  (#278). QR codes are read on phones without Google's reader (#272).
- Android: a reply from a notification that could not be sent says so. A
  large file shared into the app no longer freezes it. The log keeps
  whole days for a week, and Open and Send hand out all of them (#283).
- Edit profile no longer opens empty, and cannot erase your profile, after
  a failed read.
- Desktop: the words being typed are kept when the app quits; a profile
  started twice runs once; a group call keeps the computer awake.
- Linux: a click on a push notification opens its chat, and "Try again"
  works once the keyring is unlocked. Windows: a notification sounds under
  a maximised window, its click and reply work later from the Action
  Center, and it has "Mark read". macOS: a room's notification is told
  once and its Reply reaches the room.
- Apps in chats with a long history no longer open empty, and a file
  shared from an app reaches the message field.
- Many cut words, covered buttons and wrong labels (#248 to #253, #261,
  #265, #269).

### Known limits

- Android's PIN: how long an entry takes (about two seconds in our tests)
  is not measured on a real phone. A forgotten PIN cannot be recovered;
  only the fingerprint, where it is on, still opens the messages.
- With the app closed, a mention in an encrypted room does not ring unless
  the room is set to "All messages".
- OpenPGP: older messages may stay closed on a device that got the key by
  the backup code. A verified second device gets the key by itself, but
  shows it only after the app is started again.
- Delta Chat needs a gateway on your server, and was tried on examples
  only, not with a real account.
- Camera and screen together in a one-to-one call: not in the desktop and
  Android apps yet, nor in Safari. There the screen takes the camera's
  place, as before.
- With a Telegram gateway of version 0.7 the topics of a group are channels
  of their own, under the group's arrow. Open each topic once: until then
  nothing tells of new messages in it, perhaps not even of a reply to you.
  Nothing is lost. A device still on 0.10 then shows an opened topic as a
  separate chat. With gateway 0.6 nothing changes.
- A gateway on another server that you linked before is an ordinary
  contact now.
- Edits, reactions and retractions made while the account is offline are
  lost if the app is closed before it is online again.
- An album sent to a room this device has not heard from yet arrives as
  separate messages. In a browser, a file that waits for the network is
  gone if the page is reloaded.
- Going back from this version to 0.10.5 over the same data was tried once,
  in a browser, with a small account, and worked. Android does not install
  an older version over a newer one.
- Android: a group call or a voice channel loses the microphone when you
  leave the app.
- The Windows and macOS parts were tested in builds and by automatic
  tests, not on real machines.

For packagers: the Android version code is 10951 here; the release's will
be 11000 (minor × 1000 + patch). A signed apk needs
`ANOTHER_IM_GOOGLE_SERVICES`.

## 0.10.5 — 2026-12-24

Built on libtacky 1.4.5 (1a79cd6a7). A patch of the 0.10 line, with
security fixes: please update. There was no 0.10.4.

- Encryption stays on. A server could switch a chat's OMEMO off without
  a word, by saying that it is a gateway to another network. A chat whose
  other side has OMEMO, or that you encrypted yourself, now stays
  encrypted whatever a server says, and so does a room. A room that can
  no longer be encrypted sends nothing until you turn encryption off
  yourself, and says so.
- In a private room that a new device had not heard from yet, what was
  written or attached went out unencrypted. It waits now until the room
  has answered, and is then encrypted. Released versions had this,
  0.10.3 among them: what was sent that way before stays unencrypted on
  the server.
- One message could freeze the app for minutes. It no longer does.
- In a browser, a voice or video message in a Megolm chat went to the
  upload server unencrypted and was then lost, and a file tried again in
  a secret chat could go the same way. Files of an encrypted chat go up
  encrypted or not at all.
- After a call that ended muted, the next one was silent with Mute shown
  off. A mute now ends with its call.
- The app no longer crashes at the end of some video calls.
- An encrypted room could show an empty bubble after a restart, where an
  edit came again or a message had not been read; it is read now, and
  empty ones left from before clear when the room is joined.
- Android: Save of a received file works again (0.10.0).
- Android: a backup goes to Downloads. It went into a folder that no
  file manager opens and that goes with the app. Encrypted backups made
  before are moved to Downloads at the first start; plain ones (.xml) are
  not, since they may hold passwords: make a new backup.

## 0.10.3 — 2026-12-18

Built on libtacky 1.4.2 (b680b67fe). A patch of the 0.10 line.

- Faces without a picture (a letter in a coloured disc) are drawn in
  their colour again (0.10.2): they came out see-through, black on the
  night theme, in the chat list, a chat's header, the contact page, a
  room's people, an unfolded space and the drawer.
- A swipe between the chat list's folder tabs no longer draws the
  incoming list over the header and the tabs, jumping down where the
  swipe landed (0.10.2, Android).
- A verified OMEMO shield keeps its check mark (0.10.2). Someone
  else's verified shield on a sticker's pill shows its check too, in
  the pill's words colour.
- A chat's wallpaper pattern is drawn again (0.10.2): the chat showed
  the bare background colour.
- The cause of all four: 0.10.2's start spinner put a style element
  into the page, and the app's shell then refused every inline style.
  The spinner's styles now come from their own file; a test and the
  smoke's shell-policy screens keep the page that way.

## 0.10.2 — 2026-12-17

Built on libtacky 1.4.2 (b680b67fe). A patch of the 0.10 line.

- Android: reopening the app draws its first picture whole. After the
  lock the chat you had open comes back with its messages in one go,
  with no empty list, "No conversations yet." or Loading before it; the
  chat list likewise. Reads that changed nothing redraw nothing.
- A chat opened with new messages shows its stored history above them
  at once. A gap in the stored history (left by a reconnect) kept the
  new messages alone under "Loading" until the server's archive
  answered; the gap is now filled from the archive in the background.
- Android: after unlocking, a tapped notice no longer opens a black
  window (0.10.0). The lock's reload of the page waits until the app is
  back in sight; meanwhile the page is emptied and the notice's chat
  waits for the page that comes.
- Android: a contact picked in the system's share sheet (the row of
  conversations at its top) now opens that chat with the shared files
  and words in its composer, ready to send, on that contact's account.
  It brought up another.im's own "Share to…" picker with the contact
  ticked. A blocked chat, or one no longer there, still gets the picker.
- Send of a day's log in Settings, picked back into another.im itself:
  the chat picked now opens with the log in its composer, as a share
  from any other app does. It went into the chat behind Settings.
- Android: the app's window no longer stays black when it comes up
  (a notice tapped after a push woke the app, 2026-12-17). A spinner
  shows from the first moment; a start that has not finished after 20
  seconds says "another.im is taking too long to start." with Retry;
  the app reloads a page that never came up, and after three tries
  shows "The window did not start." with Retry instead of a blank
  window. A page whose renderer keeps dying gets the same screen; it
  no longer closes the window, which ended the app and any call with
  it. A chat opened from a notice opens even when the window had to be
  built again. The log now says how far each start got and where the
  previous one stopped.
- Android: a notice tapped while a push's check for messages was
  still closing no longer leaves the window empty for up to ten seconds
  (0.10.0). The window comes up at once with its spinner and the chats
  follow as soon as that check has closed; a check stuck on the network
  is cut short after five seconds, and the app never opens its messages
  a second time beside one still closing them.
- On a phone with the keyboard up, a tap on a message's reactions (to
  see who reacted) keeps the list open: the keyboard going down closed
  it again at once. The list now moves with the message.
- A long chat list (200 chats or more) scrolled into its middle no
  longer redraws itself every frame, which kept the app busy while it
  stood there; likelier with 0.10's unfolded spaces.
- An unfolded MUX space: a direct message's presence dot sits on the
  person's picture, not at the row's end, and a voice channel's people
  are listed under its line, so its name stays whole.
- "Show profile styles" moved from Privacy and security to Appearance
  and chats, Interface, before Status dots. Privacy names it under See
  also; same switch, same behaviour.
- A Conversations backup bigger than 512 MiB unpacked (years of
  history) imports; it was refused as too large. libtacky 1.4.2 reads
  it a slice at a time, its memory following the messages kept.
- The log: long tasks, the page's heartbeat and its start are kept at
  the default log level, and the lock's reload says whether a page came
  of it, so a freeze or a black window can be read from a normal log.

## 0.10.1 — 2026-12-17

Built on libtacky 1.4.1 (020b5d8fa), as 0.10.0. A patch of the 0.10
line.

- A big public room (hundreds of people, a long unread backlog, as
  ru@chat.404.city) no longer freezes the app when opened: the chat
  jumps once to where you stopped reading instead of loading up to
  twenty pages of history into view; the room's join presences are
  taken in one go; your role in the room is asked once per burst, not
  twice per person; names' colours redraw only the rows waiting for
  them; the members list draws the first 120 people and more as you
  scroll; reading down a busy room sends your read position at most
  twice a second instead of once per message.
- A MUX space unfolds in place in the chat list: a press on its row
  shows its Lobby, channels and direct messages just under it, each
  with its own badge, and a second press folds them. The chevron at the
  row's end opens the space's page (the row's press did before).
- The folder tabs (All, Groups, each group) show the sum of the unread
  counts their rows show, muted chats and mentions-only rooms included,
  in grey; a quiet room with 166 unread added nothing before. The
  window title and the app's badge still count only chats that notify.
- Android: two accounts of the device calling each other no longer
  take each other's call down. Answer on the call notification or the
  lock screen during another call now ends that call first, as "Leave
  the current call?" does; two calls could be live at once (W255).
- A file whose download failed says "Download failed" in place of its
  size, the reason in its tooltip; Retry reads "Retrying…" while it
  tries (K105).
- A server's refusal is said in short words: "Not allowed (the room's
  only owner cannot leave)", not "not-allowed: …"; likewise "Not
  found", "Server not found", "The server did not answer" (K159).
- A touch on a chat still coasting from a long drag is no long press,
  however long the drag ran (it was one again after 3 s).
- A long press under way is no longer cancelled when the chat follows a
  new message to the bottom.
- A touch on a message's lock shield while the chat scrolls no longer
  opens the key's menu.
- A stranger's address in wide letters (Chinese, Japanese, emoji) keeps
  its domain's end whole on a narrow line.
- A stranger's address keeps its registrable domain whole:
  `…login-verify.co.uk`, not `…co.uk` (co.uk, com.au, co.jp and the
  like are known).
- A reply begun on a row that moves (an unreadable run taking a newer
  stamp) stays however the two events arrive.
- "Reply in thread" on a room message just sent waits for the room's
  copy of it instead of saying the message has no id yet.
- Settings › Advanced › Logs and debug: Send and Open on Android hand
  over the whole day's log (with what was moved aside from it), not
  only its last 2 MB, so a log sent after a freeze still holds the
  lines from before it; and picking another.im itself in the share
  sheet now offers the log to a chat (nothing happened before).
- With the log level at Debug or Verbose, the log notes the app's own
  long pauses (200 ms or more) and what it was doing then, and after a
  restart when the app was last heard from.
- With logging on, a gateway's web app or a WebXDC app leaves its load
  errors, refused frames and (where the engine tells) console lines in
  the day's log, so a log file shows why "<site> refused to connect".

## 0.10.0 — 2026-12-17

Built on libtacky 1.4.1 (020b5d8fa). It sums up 0.10.0-beta1 to rc6;
the entries below keep the detail.

**The update from 0.9 is one-way**: a device of the account still on
0.9 stops sharing the mute list, pinned chats, unread marks, room
groups, trusted senders, per-chat encryption choices and key trust with
updated devices until it is updated too (nothing is lost; its lists
join then). Update every device; there is no way back to 0.9 with the
same data.

- Apps in chats: WebXDC apps (the .xdc apps of Delta Chat, Cheogram and
  Monocles Chat), sealed off from the network, saved apps following the
  account; a Telegram bot's web apps beside its chat (tackygram 0.6).
- Your own devices are verified by comparing emoji, a QR code or
  fingerprints; a verified device gets the encrypted history from
  another device by itself.
- Privacy choices are each account's, on the account's page, and follow
  it to its other devices.
- A file is encrypted exactly when its message is: into a chat in the
  clear it is asked about first and goes as a plain upload.
- One look for every dialog, panel and sheet; settings regrouped; a
  tabbed interface and workspaces on the desktop; a threads view for
  rooms.

### Since 0.10.0-rc6

#### Changed

- Privacy choices are each account's (libtacky issue #88): Unknown users
  and What the people you talk to see moved from Privacy and security to
  each account's page under Accounts. They follow the account to its
  other devices, and a change made on another one shows "Privacy
  settings changed on another device". A new switch, "Don't sync privacy
  choices", keeps this device's own. Privacy and security's subtitle is
  now "Link previews, IP, encryption" (was "Strangers, receipts, IP,
  encryption").
- A file attached in a chat that is not end-to-end encrypted goes up
  only at Send, after "Send unencrypted?" (issue #259); under OMEMO it
  still goes up encrypted as it is attached.
- Import from Conversations… over an account with its own encryption key
  here asks first (issue #239): "Import messages only, keep my key here"
  (the default) or "Replace my key with the backup’s" (was the checkbox
  "Replace this account’s encryption key here with the one from the
  backup").
- Calls (issue #255): a call that is over stays over when a late event
  comes; a second one-to-one call is not placed or answered while
  another is up or on its way.
- A code block in a message has a Copy button that copies the block
  without its fences; after a click in a block, Ctrl+A picks that block
  alone (issue #256).
- A link preview's picture opens in the media viewer on a tap, with
  nothing fetched; the rest of the card still opens the link (issue
  #236).
- Words (issues #250-#252): Contacts' menu for several says "Remove
  contacts" (was "Delete from roster"); the chat row menu's "Delete
  bookmark…" is "Remove bookmark…"; a room member's "Revoke membership"
  is "Remove membership"; in Saved messages "Delete for everyone" is
  "Delete on all my devices"; a channel's details call its room "This
  channel's room".
- On a computer, four hints say Click where they said Tap (an unfetched
  picture, a spoiler, a workspace's rules, Service discovery); a touch
  screen keeps Tap.
- A chat with many threads opens faster: its messages first, the
  threads' counts after them.

#### Fixed

- Of two windows stacked (Verify your device and a contact's New
  device), the one in front takes the clicks and keys (issue #241); a
  question that comes by itself waits behind what is open, and its
  buttons do nothing for half a second when it comes to the front.
- Linux: the "App…" and "Add from file…" pickers list .xdc files again,
  with a "*" filter for all files (issue #244); an autostart entry under
  a path with "%" starts the app.
- Android: scrolling a chat no longer opens a message's menu now and
  then; opening the app as a push's background connection ends no
  longer starts a second backend; a call answered on a locked phone
  shows over the lock screen only once the messages are known to be
  locked.
- Phone: a failure notice floats under the header, the last chat scrolls
  clear of the compose button (issue #248), a toast shows above the
  bottom bar.
- Names, not addresses (issue #250): rooms known only by their address
  (by the short name), Manage members and Hats, a room invitation, an
  invitation's toast, "Invitation sent to …", the call screen and the
  call sheet's heading, "Compare these with …". Your own reaction in a
  room is "You"; the folded reaction list names the givers as the hover
  card does.
- A refusal is said without the request's name in front (issue #250); a
  push setup that timed out in a browser no longer blames a UnifiedPush
  app; the MIT, ISC and BSD licence texts lose their template line
  (issue #251).
- Dialogs that need an answer keep Add, Create, Import, Send or Change
  disabled until it is given (Invite by address, New group, Add sticker
  from link, Import pack, New poll, Change password).
- Saved messages offers no calls, and its Disable encryption? speaks of
  "Messages to yourself"; Add an account's "Modern sign-in protocol"
  stays ticked until "Turn off modern sign-in?" is answered; a chat's
  padlock goes back if the change is refused.
- Close and Delete… of selected chats say what happens to what is
  selected; deleting an ended secret chat no longer says "The chat
  ends"; a refused device verification ends with "They didn't match";
  Link this device again asks to scan a code only where the camera can.
- Rooms: Room settings opened early fill in once the details arrive; a
  workspace's lobby is "Lobby"; the Members title counts whom its pane
  lists and its find field's "n of total" is whole; Room details' Mute
  tile says Unmute for a muted room; after leaving a room its details
  and Contact info drop it at once.
- Calls: one clock in the call window and its bar; your own tile shows
  your initial; "You left" on a group call's card after leaving; Watch
  on a shared screen in a MatrixRTC call brings it to the big tile; a
  browser without WebRTC says "The call could not be set up."; a MUX
  room's call shows one call bar, and a space's panel closes with its
  account.
- Media: a file's size reads the same everywhere ("2.7 KB"); the viewer
  counts an album by its place in the chat; Show in chat and Forward…
  no longer leave a sheet over the chat; My profile no longer offers to
  remove a removed picture.
- Smaller: an empty chat's "No messages here yet." sits in the middle;
  the GIF autoplay hint, the XML console with Sent and Received both
  off, My OMEMO keys' heading and count, Privacy › Who sees my profile,
  the side menu's versions (open About), the Threads sheet's rows and
  counts.
- Two instances running at once no longer download into one file.

#### Security

- A stranger's address beside their name, cut to fit, keeps its
  domain's end ("anoth…@evil-another.im", "support@…evil.example"); one
  of fourteen characters or fewer is never cut.
- A chat or contact link asks first ("Open a chat with …?", "Add … as a
  contact?") before the app checks the address with its server.
- A web app or WebXDC app can no longer ask for a call's video.
- No page of ours can be framed; secrets compare in constant time; the
  logs and the trace keep no tokens, form values, searches, message
  text, TURN credentials or a refused address's path.
- Android: a sender can no longer pick an address whose notice replaces
  another chat's, a call's or the app's own, nor share another chat's
  Reply; a message's notice is sealed when the phone locks even with
  the app not opened since a boot or a push.
- Desktop: the transfer, outbox and notice-picture folders are readable
  by you alone; Flatpak: a save or folder dialog's answer is taken from
  the desktop portal alone.

## 0.10.0-rc6 — 2026-12-16

Built on libtacky 1.4.0-rc6 (628449923). The sixth release candidate of the
0.10 line.

- Files: Privacy and security's "Encrypt files before sending" is now
  "Always encrypt files before sending" ("Ask before sending a file in
  the clear"), on by default as before. On, a file, album, voice or
  video message or forward into a chat whose message goes in the clear
  is asked first; a file sent in the clear now goes as a plain https
  upload, not an aesgcm:// link whose key rides beside it. The raw
  setting confirm_plain_send is removed (a stored value moves into this
  switch once).
- Settings, Interface: "Prefer system fonts" is now "Use system fonts",
  on by default; Fira only when it is off. Tabbed interface and Use
  workspaces have a short line under them.
- Bot buttons are XEP-0439 alone: no keyboard rows, link buttons or
  answer toasts; a bot's answer is an ordinary message. A room bot's
  buttons are drawn and pressed (a private message to the occupant).
- WebXDC: an app card belongs to its own message; a later .xdc in the
  same thread, or a clear one in an encrypted chat, says "This app
  cannot be opened here." Apps close only on a real encryption change.
- Join room shows every room service of your server as a chip, gateways
  too. Service discovery filters a long list of items.
- Windows: notices for another chat or account show while the window is
  open; a room's notice that comes before its row is titled as the room.
- Android: a Telegram web app is laid out in its visible size (#245).
- Bubbles: half the depth, softer shadows; a reply quote or thread
  footer no longer runs a bubble past the screen. 0.9's doodle
  wallpaper is the default again. The OMEMO shield is an outline, calm
  on Night, a pixel lower. A room-mate's nick in the chat list is plain,
  like "Me:".
- libtacky 1.4.0-rc6: a clear retraction no longer hides a message read
  under OMEMO 2; a sync stamp far ahead no longer freezes a list or
  trust; a file sent directly keeps its thread.

## 0.10.0-rc5 — 2026-12-15

Built on libtacky 1.4.0-rc4 (d15183699). The fifth release candidate of the
0.10 line.

- Chat list: one clear type order, the account name the largest; the
  chat list, its header and the roster share one scale (a 46 px picture
  on a phone); the rows of Contacts and Bookmarks are laid out again,
  edge to edge with the picture level with the name (#243).
- Letter avatars: a person's two words as "A.K.", a room's as "B C",
  in bigger letters with some depth.
- The message menu has "Select text" right before "Copy text" on a touch
  screen, without picking the message first.
- Android: a .xdc can be picked when adding an app. A .xdc shared as a
  plain file offers "Add to apps" and "Save…" instead of "Open".
- The message field no longer grows an empty line with the caret on it
  after a mention (#242).
- Code, the XML console, fingerprints and logs use Fira Mono, unless
  "Prefer system fonts" is on.
- Settings icons have no grey tile under them.
- A file in the message field's tray, or in a message of yours, opens on
  a tap as the same kind received does: pictures, videos and sounds in
  the viewer (the tray's as an album), a document with Open or Save…, a
  .xdc with Add to apps or Save….
- A bubble with a picture or clip follows the media's width: the nick,
  a forward's header and a quote are cut to it, and a narrow picture in a
  wider bubble is centred on a blurred copy of itself. The "N here" and
  Owner chips in Room details are readable in every theme.

## 0.10.0-rc4 — 2026-12-14

Built on libtacky 1.4.0-rc4 (d15183699). The fourth release candidate of the
0.10 line.

- Chat list: swipe a row rightward from its avatar for Pin, Mute and
  Close tiles; drag on past them to pin at once. The list has the
  design's muted initials, nick-coloured previews in rooms and larger
  type.
- Fira Sans is the interface face, with one small-stepped type scale;
  "Prefer system fonts" (Appearance and chats, Interface) brings back
  the system's own.
- Unread counts are exact up to 999, then 1K, 1.2K, 10K, 1M; the folder
  tabs' counts look like a muted chat's (#237).
- Settings on a phone look as on a desktop: grey headings, no cards.
- The side menu fits a small phone; its Night mode switch is gone (the
  theme is Settings, Appearance's alone).
- Extended away is a solid dot everywhere, and every dot reads one tone.
- A contact whose presence has been idle for a day or more shows as
  offline ("Last seen ..."), no longer as extended away, so xa and
  "offline but reachable by push" look different; a message from them
  counts as activity.
- Shorter subtitles under the settings, in every language.
- Android: no phantom notification for a message already read on another
  device, after unlocking.
- The message menu over picked words has one "Copy selection" ("Copy
  message" is gone); the words stay picked and Esc drops them first
  (#231).
- Retry on a gateway's notice of a file it could not bridge waits with a
  spinner until the file comes, or says why it was refused (#238).
- A window behind the one in use no longer reads its open chat, so the
  phone's notices of it stay.
- confirm_plain_send in the raw settings editor switches off the
  question before a file or forward goes unencrypted.
- libtacky 1.4.0-rc4: read points are published only when the server
  needs them, and pubsub is known again after a resumed stream.

## 0.10.0-rc3 — 2026-12-14

Built on libtacky 1.4.0-rc3 (29a8365e0). The third release candidate of the
0.10 line.

- One look for every dialog, panel and sheet (the new UI kit): Visual
  effects (depth, shadows, animations) with a switch, eight accent
  colours, round pictures with a corner mark for the network and status.
- Settings are regrouped under grey headings. Appearance and chats has
  Interface and Behaviour; Data and storage's "Media" is "Attachments";
  each account's privacy switches are on the account's own page;
  "Licenses" is "About", with the versions to copy for a bug report and
  the licences grouped; Advanced settings has "Logs and debug" and
  "Experimental features" only. Removed, now always on: "Avatars in
  forwarded messages", "Show self contact as Saved messages", "Show
  stickers as pictures". Service discovery, the XML console, "Connection
  info" and "Invite new contact" are in the side menu; its "Encryption"
  is "My OMEMO keys".
- My profile has three buttons: Saved messages, My OMEMO keys, Link new
  device. OMEMO keys start folded, with "My keys · 6 (12 inactive)" and
  Clean up for the inactive ones.
- Logs: "Enable logging" writes a new file every day and keeps a week;
  "Log file" has Open and Send.
- Custom CSS is a plain theme file with an editor (Reset, Import, Export)
  behind "Use custom CSS" in Experimental features; see
  docs/customization.md.
- "Tabbed interface" (desktop) puts each account, and each workspace, in
  a rail of tabs at the side; "Use workspaces" (was "Use multi window
  interface") adds "All chats" and your workspaces, on a phone in the side
  menu above the accounts. Workspaces sync between your devices; the two
  switches are each device's own.
- Rooms: a "Threads view" lists the room's threads (XEP-0201) with
  "General" for the rest; a room that calls itself a forum opens on it.
- A message edited more than an hour later, or rewritten, is unread again
  and shows when it was edited; small quick fixes stay quiet.
- "Raw settings editor" (Advanced settings, Experimental features): every
  setting by its key, with its type, default and Reset; dangerous ones
  are read-only.
- Room details shows the room's kind under its address.
- Signing in to a server with a certificate your system does not trust
  (a self-signed test server, say): the "Untrusted certificate" window now
  stays until you answer it, and the sign-in waits for that answer instead
  of failing under it with "The server could not be reached". The banner
  says what was refused and shows the fingerprint; Trust this certificate
  or Ignore for 7 days goes on signing in, Cancel ends it with the reason
  left up. A new attempt keeps the last reason until its own outcome, and
  the Sign in button says "Connecting…", never a bare "offline". The
  server may be localhost, an IPv4 address or a bracketed IPv6 one
  (alice@[::1]; that one also needs libtacky's fix/227-cert-prompt)
  (#227, #228).
- A tap on a picture of an album opens the viewer on it and pages through
  the album first, then the chat's other pictures in order (#236). A page
  not downloaded yet shows its thumbnail and a Download button; the viewer
  fetches nothing for it beyond what the auto-download settings allow.
- A room's header no longer counts its members under the name: it shows
  the room's topic, or "No topic set". The count it showed was those here
  plus whoever this device had seen leave, so it differed from device to
  device. The People button, its tooltip ("12 here") and Room details'
  pill (was "12 people", now "12 here") all show who is in the room now.
  Room details' "No subject set." is now "No topic set".

## 0.10.0-rc2 — 2026-12-14

Built on libtacky 1.4.0-rc2 (d503bcd8). The second release candidate of the
0.10 line.

- Automatic trust (XEP-0450) is on by default: contacts who verified you
  trust your new devices, and you theirs. Each account has an "Automatic
  trust" switch in Settings (Privacy and security, the account's page).
- A Telegram bot's web apps: an "Open" button at the start of the message
  field opens the bot's own apps; they no longer depend on the Telegram
  secret chats setting.
- A forwarded message's header shows the original author's picture before
  the name.
- A file over the server's upload limit is sent directly when "Send files
  directly" or "If the upload fails, send directly" says so, instead of
  being refused.
- A room open to anyone, or anonymous, no longer offers an encryption
  switch it cannot honour.
- A webxdc app (e.g. chess) opens on Open: on the desktop its window
  comes to the front, and in the browser apps that load their own scripts
  run.
- The jump-to-bottom button's unread count goes down as you scroll through
  new messages.

## 0.10.0-rc1 — 2026-12-13

Built on libtacky 1.4.0-rc1 (5001538a). The first release candidate of the
0.10 line. There was no 0.10.0-beta4.

- Desktop: no audio device is opened and nothing polls the sound server
  without a call.
- Read state: chats read on another device while this one was inactive
  are marked read when it becomes active (XEP-0490 re-fetch).
- An album sent without encryption now reaches your other devices and the
  contact's on Openfire servers.
- A message that cannot be encrypted because the contact's keys still
  await your decision (or are all distrusted) says so in its error.

## 0.10.0-beta3 — 2026-12-12

Built on libtacky 1.4.0-beta3 (c68dc82a). The third beta of the 0.10 line.

- The browser version no longer gets its tab killed by Safari on an
  iPhone ("A problem repeatedly occurred"): the library underneath now
  loads in a fraction of the memory and CPU in WebKit browsers.
- A new device of yours asks once: one window, "Verify your device",
  names your whole account (not cut, selectable) and the device, with
  Decline and Verify; Verify goes on to the emoji in the same window.
  Before, the new-device question came first, and the verify window could
  show the fingerprints and then a second window with the emoji.
- Night mode in the drawer (☰), after Settings: a switch for this window
  only, kept on this device; switched back, the window follows Settings.
- The people directory is gone: Find people, My profile's phone number,
  personal code and "Listed in the people directory", and the switch in
  Settings. Add contact, gateways, invites and Service discovery stay.
- The message field is a rounded pill with a round "+" for attachments
  on its left, a smiley for emoji, stickers and GIFs, and Send as a round
  arrow; the OMEMO shields in the Day theme are calmer, and the typing,
  online and "recent" words read better (WCAG AA).
- No keyboard-shortcut hints anywhere ("Close (Esc)" is now "Close";
  Lock the app loses its Ctrl+L). The keys still work.
- A quick click on a picture (the list's title, the drawer, the chat
  header) is a click, no longer a drag of the picture.
- The drawer's and Settings' rows are 46px; a tap on the drawer's
  picture opens the accounts as ▾ does (My profile stays in the menu);
  the status on the drawer's cover is readable on any picture.
- Quiet messages and push hints use libtacky's one hints namespace
  (https://ns.another.im/hints/0); the server's push service needs to know
  it first (another.im's does).

## 0.10.0-beta2 — 2026-12-12

Built on libtacky 1.4.0-beta2 (bcce2d9e). The second beta of the 0.10 line.

- Contacts' devices no longer drop out of encryption after updating from
  0.9: in beta1 a contact could see "Message not encrypted for this
  device" from you after one of your devices updated. A device already on
  beta1 repairs this by itself the next time it connects.
- A caption sent with a picture or file is shown by other apps that hid
  it (Dino): it is no longer marked as stand-in text for the file
  (libtacky #80).
- Android: on a hardware keyboard, Alt or Shift pressed and let go on its
  own counts for the next key (twice: locked until pressed again), as in
  other apps.

## 0.10.0-beta1 — 2026-12-12

Built on libtacky 1.4.0-beta1 (987f34ea). The first beta of the 0.10 line.
**The update is one-way**: a device of the account still on 0.9 stops
sharing the mute list, pinned chats, unread marks, room groups, trusted
senders, per-chat encryption choices and key trust with updated devices
until it is updated too (nothing is lost; its lists join then). Update
every device; there is no way back to 0.9 with the same data.

- Web apps of a bot behind a gateway (the Telegram gateway's mini
  apps): a button or a reply that opens one carries a small mark and,
  pressed, opens the bot's page beside the chat (on the desktop in a
  window of its own; on Android over the app), sealed off from
  another.im; a bot's own apps are in its chat's menu ("Open app", and
  its menu button's words). The first open of a bot's apps asks once:
  "{bot} opens its own web page. It will see your IP address and your
  name." Its buttons, popups and the question before it closes are
  ours; a link out is asked about first. Payments, your phone number,
  the bot's cloud storage, fullscreen and the like are declined. Each
  bot's page keeps its own storage on this device, gone with the account
  and with Start over. Needs a gateway with web apps (tackygram 0.6).
- Apps in chats (XEP-0491 webxdc, the .xdc apps Delta Chat, Cheogram
  and Monocles Chat send): an app arrives as a card with its icon, name
  and latest line; Download first, then Open. It runs sealed off from
  the network and from the rest of another.im: in a window of its own on the desktop
  and on Android, in a dialog in a browser tab. "App…" in the
  paperclip's menu sends one; "Save app" on its card keeps it for the
  new Apps tab of the Media sheet (beside Stickers and GIFs), where
  "Add from file…" adds one. Saved apps belong to the account and follow
  it to its other devices, as saved GIFs do (below); past 100 apps the
  least recently used saved items make room.
- Saved GIFs belong to the account now and follow it to its other
  devices (through its encrypted sync store; the files sealed in the
  account's own server storage, PEP, not on the upload service, and
  fetched on another device only when shown or sent). One GIF or app is
  at most 4 MiB ("Too large to save"). The GIFs tab shows the open chat's
  account. GIFs saved on this device before move into the account in
  front once. A GIF whose file is nowhere to be had shows "Not
  available". When the account has no room (past 200 GIFs, or about
  63 MiB of saved GIFs and apps together), the least recently used saved
  items are removed to make room, and one line says how many.
- Another device of your account that is online and not confirmed yet
  shows a bar under the chat list's header: "Unconfirmed device on your
  account", Verify and ✕ (away until that device comes online again).
  Verify opens "Verify device": compare eight emoji, scan the other
  device's QR code, or compare fingerprints; once both devices say they
  match, each marks the other verified. One that started on the other
  device opens the window here by itself. The Verify of one of your own
  devices in Encryption information opens this window too (it opened
  "Verify keys").
- The question "Allow this device to fetch encrypted history?" (Allow,
  Don't allow) and the per-device switches "Let … fetch history" on the
  account page are gone: a device you verified gets the encrypted
  history by itself. "Share history between my
  devices" stays.
- A file, voice or video message sent into a one-to-one chat that is
  not end-to-end encrypted now asks first, as a room without
  encryption does since 0.9.10, while "Encrypt files before sending"
  is on. Secret chats and Telegram chats are not asked.
- A chat list that shows the chats of more than one account at once,
  with more than one "Saved messages" in it, now shows each as that
  account's own contact: its name and picture, no bookmark. A list
  with one keeps "Saved messages".
- Your own devices have Verify and Decline only (in Encryption
  information and the new-device prompt): a tap no longer trusts one of
  your own devices, comparing does. Contacts' devices are as before.
- Bot buttons (quick responses) show inside their message; the bar above
  the message field is gone; older messages' responses are dimmed.
- XML console: its four buttons in one row at every width, the toggles in
  the filter, Stop in the header, and a follow mode.
- Scheduled send removed: the Send button's menu (hold or right-click
  Send) has no "Schedule message…" any more, and the "N scheduled" chip
  over the composer and the chat's list of scheduled messages are gone.
  "Send without sound" and "Send as spoiler…" stay in that menu.

## 0.9.10 — 2026-12-11

Built on libtacky 1.3.10 (2194075a). A patch of the 0.9 line.

- The chat list loads again where old Telegram secret chat messages
  were in the store: reading it failed every time (libtacky's
  `chatlist get`), so after each unlock of the phone the list came back
  chat by chat, as events brought them, and the app retried the read
  over and over (libtacky 1.3.10).
- Android: a message that came while the app was in the background
  with its connection up (just woken by a push, or with "Stay
  connected") could show no notification at all: the app had it, so the
  server sent no push, and the app's page, asleep, never told it. The
  app now shows it itself, once, as it does when a push connects it.
- Spoilers (XEP-0382): "Send as spoiler…" in the Send button's menu
  sends a message, with an optional hint, that others see blurred until
  they tap it. Spoilers from other clients show the same way; the chat
  list and notifications show only the hint (issue #217).
- A contact's devices have readable names (its OMEMO label, else
  "Gajim · Linux" from its client and system, else the resource) in the
  direct file prompt, "Always download from", the OMEMO keys window and
  the secret chat's device choice; the raw id is on hover (issue #219).
- With a mouse, the chat bar's lock says "click … right-click …"
  instead of "tap … hold …"; so do the spoiler, the secret chat's
  "Verified" and a sticker's "Click to load" (was "Tap to load"). A
  touch screen without a mouse keeps "tap" and "hold" (issue #220).
- Sending files, a voice or video message into a room that is not
  end-to-end encrypted now asks first, as a forward into such a chat
  does, while "Encrypt files before sending" is on: the file goes
  encrypted, but its key goes in the room's plain message, so the server
  can read it. Cancel keeps the files and the words in the composer
  (a recorded note is thrown away); "Send unencrypted" sends them.
  (libtacky issue #79)
- Full screen beside a playing voice message no longer plays it twice:
  the note in the chat stops and the viewer goes on from where it was
  (from the start on Linux, whose engine cannot seek into a note it has
  not played yet). The viewer's sound is one of the voices that play one
  at a time: a voice message started in a chat stops it, and it stops one.
- In a room, a message's menu has "Hide messages from <nick>" (for
  anyone but a visitor; nothing is sent to the room). That person's
  messages, old and new, then read "Hidden message", with "Show" and
  "Stop hiding" in their menu; they ring no notice and are no mention.
  The list follows the account to its other devices. A message shown
  has "Hide" in its menu to fold it again, and leaving the room folds
  every one shown there.
- With "Use threads" on, a reply that could not be decrypted at first
  and opened a moment later now counts under the message it answers at
  once (the replies button goes 0 → 1) and leaves the timeline, instead
  of only after opening the chat again.
- "Set all keys…" sets only the keys its question was about. A device
  that appears, or whose key changes, while the question is open keeps
  its own state and waits for its own choice.
- A room member's menu in the members list has "Profile" first: it opens
  their card, as their picture over a message does, with the members
  still under it (issue #215).
- A mention goes out as the plain nick, which clients without explicit
  mentions also notice; in the field it shows as a chip that Backspace
  takes whole. Mentions from older senders read the same, without "@".
- A web guest opens the room's lobby, never an encrypted channel no
  member could read it in.

## 0.9.9 — 2026-12-09

Built on libtacky 1.3.9 (ac50a123). A patch of the 0.9 line.

- The XML console is laid out anew: the account and the count of
  stanzas received and sent under its title, the filter across the
  whole width, and "Received", "Sent" and "Error" toggles in place of
  the "Both ways" list, beside Stop and Auto-scroll. The header has
  Open in a window, Minimize and Close.
- "Send raw XML" in the XML console: a row at the foot of the list to
  write one stanza in and send it on the account's stream (Ctrl+Enter);
  text that is not one well-formed stanza is refused, the reason under
  it. Not in a console popped out into its own window.
- A room's private chat stays one chat when the other side changes
  nick: its history, pin, unread mark and draft follow to the new nick
  instead of a new chat opening.
- Catch-up: a room's history is no longer torn after a long absence
  (what was said while another of your devices was in the room, and
  a resumed connection's cut catch-up); messages an Openfire server
  stored offline keep their time when a contact's profile update comes
  first; messages queued while the connection dropped land after what
  you had already read.
- OMEMO 2 reaches accounts on Openfire servers before OF-3416.

## 0.9.8 — 2026-12-08

Built on libtacky 1.3.8 (15c5f177). A patch of the 0.9 line.

- Sign-in security is remembered per account: a server that later
  offers a weaker sign-in than the account already used is refused
  before anything is sent ("Weaker sign-in refused", it may be an
  attack). Accounts on servers without SASL2 sign in again with
  "Modern sign-in protocol" on; turning it off on an account that used
  it asks a second time ("Turn off anyway"). The account's page has
  "Forget sign-in security history" for an account whose server really
  changed.
- A server whose certificate only you trust (you pinned it) and that
  offers only a weaker sign-in than a pin allows is refused with words
  saying so (CERT_PINNED_ONLY); the bar's Account settings opens the
  account at the switch. The switch says what it means on a WebSocket
  and is busy while its change is on its way.
- A refused sign-in is a slim, dismissible bar under the chat list's
  header with the button that fixes it, no longer a red band over the
  window. Signing in from "Add an account" with an address you already
  have opens that account instead of adding it again.
- Signing in on the provider's own page (OAuth) goes by the proxy, Tor
  or I2P chosen on the sign-in card.
- A room nickname the server will not take (an emoji newer than its
  tables, such as "🪚" on ejabberd) names the refused characters and
  offers another nickname, instead of the server's raw "Bad value of
  attribute 'to' ..."; nicknames with such characters are flagged as
  you type, and the profile's nickname joins without them.
- A room message's nick opens the member's card, as their picture does.
  The composer's "sending as" picture counts only accounts switched on.
- Stickers, My stickers: each pack has a ⋯ menu (Share, Copy link,
  Remove) in place of the tick.
- Video notes: Switch camera turns between front and back camera while
  recording (#195, PR #214).
- Windows: a call keeps the computer from sleeping and the screen on;
  a call's sound comes back by itself after a sleep, an unplugged
  headset or a monitor's speakers going away (also on the built-in
  media).
- The account menu's unread badge leaves closed chats out (#212, PR
  #213).
- Unread after wake: a device back after another one read a chat no
  longer alerts for it ("62 unread"); a reply from a notification
  marks the chat read on your other devices; Android drops waiting
  notices a read on another device covers. Server side (already on
  another.im): no late push after a read.
- No "new message" notice on a locked phone when a contact only reads,
  receives or reacts to yours in an OMEMO 2 chat (libtacky issue 76).
- A contact sending OMEMO key exchanges over and over no longer floods
  the connection with key uploads.

## 0.9.7 — 2026-12-07

Built on libtacky 1.3.7 (f5e36a4e). A patch of the 0.9 line.

- After this update every account signs in with the modern sign-in
  protocol (SASL2) only. A server without it (Openfire, Prosody without
  mod_sasl2, ejabberd with LDAP sign-in) is refused before the password
  is sent, and the error names the switch: turn "Modern sign-in
  protocol" off for that account (in the account's settings, or under
  Advanced settings when signing in; it asks first).
- New on the sign-in screen and in Add an account: "Import from
  Conversations…". Pick the backup Conversations (or Monocles,
  Cheogram, blabber.im) made of an account (a .ceb file) and type that
  account's password: the account comes over with its chats' history
  and its encryption key, so contacts keep writing to the same device.
  The import shows its progress ("Reading the backup…", "Adding
  messages…", "N of M messages") and cannot be stopped half way. Stop
  using the account in Conversations afterwards.
- Picked messages: the bar holds "Forward N", "Copy N" and "Delete N"
  and Cancel; Reply, Edit, View XML and the other one-message buttons
  left the bar and stay in the message's own menu. Copy copies the
  picked messages' text ("No text to copy" with files alone).
- Security: serde_json 1.0.157 in libtacky (RUSTSEC-2026-0649,
  RUSTSEC-2026-0650).

## 0.9.6 — 2026-12-07

Built on libtacky 1.3.6 (2f3662fc). A patch of the 0.9 line.

- Android: Settings › Notifications has two independent switches,
  "Push" and "Stay connected in the background"; Push off stays off for
  every account until turned on. On Linux with a UnifiedPush
  distributor, Settings has a "Push" switch too.
- Android without Google (F-Droid build): with no push app, another.im
  asks once to stay connected in the background; a push app stays an
  option. Push is never routed through a chat app's own push service
  just because it was installed first; with several push apps you
  choose one, and a push app installed later no longer takes over.
- Push and notices: a push from one of your servers can no longer show
  a notice for an account on another (push tags are random now); old
  call pushes no longer ring; contact requests are one notice per
  account; a late "read elsewhere" push no longer takes down a newer
  message's notification; a push that names no chat no longer shows
  beside the chat's own notice of the same message.
- Linux: a mentions-only room's push that is no mention shows nothing;
  a stuck notification server loses one notice, not all after it; with
  several UnifiedPush distributors you choose one. Linux and macOS: an
  app ended by the system signs out as Quit does; the window resizes
  from every edge and corner, also while a dialog is open.
- Calls: the security code is eight emoji with an app that commits to
  it (the older seven marked weaker; "If you both see the same seven
  emoji" is now "If you both see the same emoji"); a call that comes
  unencrypted from a contact whose calls were encrypted is said; group
  calls under "Hide my IP address" without a relay say why.
- Rooms: Allow on "asks to speak" works on ejabberd; a group call
  started without an invite can be joined; a mutual contact's picture
  downloads by itself again; the People button counts who can be
  reached now ("8 active · 10 total").
- Web guests: the lobby opens with its message field, voice only when
  asked, hanging up goes back to text; a slow proof of work no longer
  ends the session.
- Threads: many new replies open at the first of them; a reply's quote
  goes to the message it answers. With multi window on, the rail is
  there from the first window; a contact's page has a fixed bar.
- Android: a video call goes on when the app is minimized; a screen
  lock always guards the message key; a huge avatar no longer crashes
  the app.
- Security: Windows "Open" and xmpp: links can no longer run programs,
  `ANOTHERIM_TRACE` logs no keys or text, data found unencrypted at
  start is encrypted again; gateways still sending `urn:tacky:*` login
  names lose the self-refreshing QR code.

## 0.9.5 — 2026-12-06

Built on libtacky 1.3.3 (e7addf4b). A patch of the 0.9 line.

- Muted chats stay quiet on Android: a muted 1:1 chat lets no mention
  through, a mentions-only room drops the other pushes, and the push
  registration keeps the server's mute lists after a reconnect.
- A message a push already told of no longer rings again when the app
  opens: it only puts its words into that notification, silently; a
  notification swiped away stays away.
- A room's notification opens the room, also when the app starts from
  it, not a chat with the room's address; such an old chat is no
  longer listed beside the room.
- After an unlock the chat list is read again until it answers, so it
  no longer shows only rooms and new chats.
- Offline, search answers from the phone's own messages at once, a gap
  in the history waits for the network instead of failing, and queued
  messages say "Waiting for network".
- A push error sits under the account's row in your language with what
  to do (the raw text under Details); "Registering for push failed: …"
  is gone. The UnifiedPush connector reports a distributor's refusal
  at once and takes a saved endpoint.
- On Android the delivery controls (push, stay connected, background)
  are in Settings › Notifications, always shown and found by search;
  Accounts › Push links there ("Delivery settings").
- Uploads and downloads show one ring with "12 MB / 132 MB · 9%" in
  place of "Uploading …"; a file too large is refused at once with the
  server's limit ("Too large: …, the server allows …"), and a failed or
  stalled upload says so with Retry.
- Threads: the pane never moves under a finger and follows new replies
  only at the bottom; every thread keeps its own unsent words, apart
  from the chat's.
- A MUX room is one row, not a second one without a preview.
- A correction in a room's private chat edits the message, not a second
  one (libtacky 1.3.3).

## 0.9.4 — 2026-12-04

Built on libtacky 1.3.2 (6ad08f45). A patch of the 0.9 line.

- Threads have the chat's rules: our own pictures in a thread show
  without a Download tap; a reply picked in the thread stays in it; the
  feed follows like the timeline (its own jump-to-latest arrow with a
  count, the "New messages" line, older pages kept in place); a row's
  menu is the timeline's (Pin, Save, Delete…), without Select.
- A wide window has one composer under the chat and its thread, with an
  "In thread: …" chip while it writes into the thread (its cross, or
  Escape on an empty field, writes in the chat again); the two drafts
  stay apart. A thread that opens by itself while you type is offered
  as a dimmed chip, "Thread opened · tap to write there".
- The thread pane's header is one row: the root's quote and a cross
  ("Close the thread") in place of "Back to the chat", which narrow
  windows keep. A thread footer's separator is a dot ("3 replies · Last
  reply …"); on a phone the footer and the statuses stay on one row.
- The jump-to-latest arrow's count is grey in muted chats.
- The window's buttons stay in the chat's header when a contact's page
  or a room's members are open beside it; a contact page's round close
  sits inside its cover; the workspaces rail's empty space drags the
  window.
- A room member who changed their nick is one row, and the member count
  counts people (libtacky issue 74).
- No more red "no message … in …" banner over an unrelated chat when a
  row the app was reading or deleting was gone already.

## 0.9.3 — 2026-12-03

Built on libtacky 1.3.1 (5c210d6e), as 0.9.2. A patch of the 0.9 line.

- Voice requests in moderated rooms (XEP-0045 §8.6). A visitor's chat
  shows "You can't write here" and Ask to speak in place of the message
  field; once asked the button says Asked for five minutes, and the
  field comes back by itself when the room gives voice. The room
  details' You card has the same button: its line "Visitors cannot
  speak here. Ask for voice from the room menu." is now "Visitors can't
  write here."; the room menu keeps Request voice. A moderator sees
  "NICK asks to speak" under the room's header with Deny and Allow,
  further requests counted as +N.
- The chat's columns: an open thread is part of the chat, beside the
  timeline under the chat's header, and the timeline's bubbles reflow
  to make room (issue #201). A room's members or a contact's page are a
  full-height column at the window's right. Order: chats | chat
  (timeline | thread) | members.
- Threads: the thread pane takes files (paperclip, paste, drop) and
  sends them into the thread; a new setting "Automatically open threads
  on reply" (off by default) opens a thread under your own message when
  someone replies in it.
- Tall pictures (a phone screenshot) are drawn at the usual height and
  as wide as their shape, without a dark frame; a caption wraps inside
  the bubble; a very narrow or flat picture is cropped, a tap shows the
  whole.
- "Always download from": trust a person, not a server. "Always
  download from NAME" under a waiting picture, "Always download files"
  in a person's menu (was "Auto-download their files"), and an "Always
  download from" list in Data and storage ("Also from these people" is
  gone). The list syncs to your other devices; libtacky's old list
  moves there by itself.
- A forwarded message's header reads "Forwarded from NAME, DATE": the
  person's name as the app names them elsewhere, and the date of the
  original, no longer on hover only.
- A room's member count is every member, not who is online; its
  tooltip says how many are online ("11 members online (46 total)").
  The members list shows status or "Last seen ..." in place of the
  address, and marks in place of the "Subscriber" and "Member" words.
- Chat list: the group pages follow two fingers on a touchpad (Linux,
  Windows), and a finger with reduced motion on.

## 0.9.2 — 2026-12-03

Built on libtacky 1.3.1 (5c210d6e). A patch of the 0.9 line.

- A MUX voice channel's call opens in place of the chat, not in a
  window over it: the call fills the main pane under the channel's
  header, and the chat list stays in reach. Chat in the call's controls
  shows the channel's chat (the room's, for a channel without one) under
  a slim strip of the call: who is in it, lit while they speak, Mute,
  Deafen, Leave and "Show the call" to go back. Opening another chat
  puts the call in the bar along the top, which brings it back. Muji
  and one-to-one calls are unchanged.
- Calls no longer wait for keys for ever when someone's app was in the
  background (MUX voice channels, Matrix calls and group calls), and a
  participant who leaves and joins again gets keys. Everyone in a voice
  channel's call hears who joins and leaves, and a leaver no longer
  stays listed.
- A MUX room's page reads as a sidebar: a Find channel field (joined
  and unjoined channels, and people), a globe or a lock on each channel
  for who sees it, Add channels, and Direct messages with the room's
  members, whose "+" starts a chat with one of them. A member's menu
  gains Message. The floating pencil is now a "+" in the page's header.
- New channel offers Text channel and Voice channel only. A stage is
  a voice channel's setting: the Stage toggle in its menu, as before.
- Threads: a reply to your own room message shows "1 reply" under it at
  once (issue #171), and a reply that came in while you were offline
  moves the count too. The thread pane's left edge drags it wider. A
  thread's footer and the message's time and ticks share one row.
- A correction of a reply keeps its reply (issue #131).
- Emoji verification (Matrix, Megolm): Ignore declines the request, so
  the person who asked stops waiting. A request asked of you stays on
  screen until you press Ignore or Accept; a tap outside or Esc no
  longer hides it. One answered on another of your devices ends here.

## 0.9.1 — 2026-12-03

Built on libtacky 1.3.0 (1ac2db7a). A patch of the 0.9 line.

- An invitation from a room you are not in, sent by someone who is not
  in your contacts, while "Messages from strangers" is off: its notice
  over the chat list now reads "Invitation to <room>" ("Invitations from
  people not in your contacts are off") with Join room. It said "<room>
  wrote to you" with Add contact, which did nothing for a MUX room.
- A MUX room invites people as a plain room does: "Invite…" in the
  room's menu, on its Room info page and on its Members panel opens the
  contacts picker; tick several people (or type an address) and each gets
  an invitation with a single-use token of the room, so it lets them in
  even where only invited people may join. The room's members are left
  out of the list. "Invite link…" stays beside it. The Members panel's
  button was "Invite link…" and is now "Invite…".
- The chat list's search glass closes the search again with one press;
  it had put the search away and brought it straight back (Linux, the
  browser). With Show search bar on, the glass and the cross are never
  presses that do nothing: the cross takes the words and the caret, a
  second press of the glass ends the search.

## 0.9.0 — 2026-12-02

Built on libtacky 1.3.0 (1ac2db7a). It sums up 0.9.0-beta1 to rc6;
the entries below keep the detail.

- Rooms with channels (MUX): text and voice channels under one room,
  categories, Stage channels, guests by a browser link; channels are
  always OMEMO-encrypted, voice channels end-to-end encrypted.
- Windows docked as on Haiku replace workspaces; a ☰ drawer, two-line
  sessions, each account with its own appearance and cover.
- Megolm (Matrix encryption) between XMPP accounts and through the
  Matrix gateway, trusted as OMEMO is; MatrixRTC calls with Element.
- Telegram secret chats (mtproto/1) as chats of their own; OTR and
  Telegram secret chats and MatrixRTC calls in the browser too.
- Drafts, pins, windows and chat styles synced through the account's
  sealed store; drafts and pins from 0.8 are kept. Pictures from 0.8
  and the release candidates are not carried over: such a chat or
  window shows the default wallpaper.
- Pins for both, a line where a message was pinned, quick replies,
  polls, rooms you share with a contact, "@" over a room's mentions.
- Encrypted history from your other devices by itself; one way to
  verify a contact; a group call never goes unencrypted by itself.
- Our own Flatpak repository, https://flatpak.another.im/.

### Since 0.9.0-rc6

- Saved messages take files and voice notes again on a server with no
  personal storage (#192): they go up through the normal HTTP upload.
- No personal storage anywhere: a chat's or a window's picture is a
  sealed shared item of the account in PEP; older pictures show the
  default wallpaper.
- The name you give a contact wins everywhere: a contact renamed on
  this device no longer keeps its old name in the chat's header.
- Reactions look and behave as in 0.9.0-beta12 (#197).
- Database encryption works with KDE's keyring (#198).
- A pinned MUX room opens the room's page (#190); its rows line up
  under the 40 px picture again.
- Chat list rows are back as before PR #185 (52 px, 40 px pictures).
- A pasted picture that came out empty is never sent, and a refused
  file send keeps its row (#193).
- Picked messages: Forward and Delete at the top on a wide window,
  floating buttons on a phone (PR #194); thin scroll bars (PR #188);
  Insert Emoji in a field's right-click menu on Linux (PR #191); the
  first-run Sign in button takes the whole press (PR #200).

## 0.9.0-rc6 — 2026-12-01

Built on libtacky 1.3.0-rc11 (71ed10c7).

- A MUX room's page shows the room once (the owner's look of 2026-12-01:
  Discord's sidebar structure in our list's rows): its picture and name
  in the header with a chevron opening its menu -- Room info, Invite
  link…, New channel…, Room settings…, Add to dock, Leave room -- and the
  lobby a channel's line, "Lobby", no longer the room's picture a second
  time; no pencil in the header (a phone keeps the floating one). Every
  category has a heading (a press folds it, kept on this device; "+" a
  new channel in it, for whoever may), the channels in none above them.
  A voice channel lists who is in its call under it; on a desk the call
  we are in has its bar at the foot of the channels, and the dock none.
  A channel's header is a room's: "# name", its topic under it. "Add to
  dock" makes the room a window of the dock, whose rail draws it by the
  room's picture and is its rooms' rail: a small pill for unread, a tall
  one in front; its title opens the same menu.
- A MUX room is one row in the chat list, no longer nested: its
  channels' unread and newest message on it, and a chevron pointing
  right where the fold ("Show channels" / "Hide channels") was. A press
  opens the room's page in the list's place: Back ("Back to chats"), the
  room's picture and name (a press its settings), a search among its
  channels alone, and for whoever may make channels the pencil's "New
  channel…" (text, voice or stage); the ☰ is not there. On the page the
  lobby and every channel by its name under its category's heading, the
  call we are in with who is in it. Back, Esc or Android's back return
  to the list where it was; leaving the room does too. The panel beside
  a MUX chat is the room's Members alone, as a plain room's: the
  "Channels" button (#) and its panel are gone. A category's heading on
  the page opens its notification levels and Rename…; a channel's
  right-click has Category… and a voice channel's options.
- The web client has OTR and Telegram secret chats, as the desktop: its
  worker registers tacky::otr and tacky::mtproto (libtacky's browser build
  carries both) and links their archives. "Start secret chat…" for a
  Telegram contact is no longer greyed "Not available in the browser", and
  Advanced settings' "Encryption in other networks" (Telegram secret chats,
  Megolm encryption) is shown in the browser too. The worker's host suite
  checks `library version` names otr and mtproto.
- The web client makes MatrixRTC calls: its backend never registered
  the package tacky::matrixrtc (libtacky's LiveKit archive carries it), so
  every MatrixRTC join was refused with "this build has no MatrixRTC". The
  worker's host suite checks `library version` names matrixrtc.

## 0.9.0-rc5 — 2026-12-01

Built on libtacky 1.3.0-rc11 (71ed10c7).

- A MatrixRTC call's shared screen shows again: since libtacky
  1.3.0-rc11 it comes only to whoever watches it, as a voice channel's
  does, and 0.9.0-rc4 had no way to ask, so such screens never appeared.
  The call says who shares with Watch (Stop watching once watched), and
  has Deafen (the microphone off with it, back as it was after). A
  member's tile has "Mute for me" (and "Unmute for me"), their sound off
  for you alone, their tile saying "Muted for you".
- "Refresh avatar" is on a person's page (More, after Pin chat) and on
  My profile's, no longer in a chat row's menu; a room's row and a room
  member's private chat keep it, having no such page (PR #184).
- Send as: with several accounts the composer shows the sending
  account's picture, ringed in the account's colour, where the account's
  name was; a tap, where another account has the same chat, opens "SEND
  AS" (each account's picture, nick and address, a search; a room's own
  state for each) and switches the chat to the account picked (PR #186).
  With it the other marks of which account is which are gone: the colour
  ring on the chat list's pictures, the account's name after a chat's
  ("Account name in the chat list" in Settings is gone), and the ring
  round the account in front in the drawer (its tick stays).
- The chat list's rows are roomier, halfway to Telegram's: 58 px high,
  the picture 44 px (PR #185, made smaller than its 62 and 46).
- Reactions sit on the time line again, no line of their own: ours
  before the time, someone else's after it, wrapping only when they do
  not fit; still one pill per emoji as PR #180 drew them.
- Web: signing in on the server's page (OAuth) opens no window of its
  own any more: the tab goes to the page and comes back, and the sign-in
  finishes as the app loads again, as an installed web app's always did.
  Adding an account while others are signed in reloads the app on the
  way back; they reconnect by themselves.

## 0.9.0-rc4 — 2026-11-30

Built on libtacky 1.3.0-rc11 (71ed10c7).

- Megolm trust as OMEMO's: in an OMEMO chat where the other side uses
  Megolm, a card over the feed says so ("Pavel uses Megolm"; in a room
  the sender's name, else "A member uses Megolm") with Switch, asked
  first, and a close. The app never switches by itself.
- An unverified device of a contact you verified gets no Megolm key until
  you verify or block it: the key review counts it ("1 unverified device
  of Bob can't read new messages") and Encryption information offers
  Verified or Blocked for it. Your own account's new or withheld devices
  are counted the same way, and a new Megolm device on your account is
  said once.
- Drafts and pinned messages from 0.8 are kept (libtacky 1.3.0-rc11
  moves them over at the first start). A secret chat's stay on the
  device: the app moves them once into its own place for them.
- MUX channels: no "Send without encryption…" in a channel (the menu
  and the selection bar); a plaintext resend refused there reads "A
  channel takes encrypted messages only". A channel's padlock and its
  access sheet say "Not end-to-end encrypted" while it does not encrypt,
  never "Encrypted with OMEMO" over an open lock.
- MUX: where a channel's guests with an account see the members'
  addresses (an OMEMO channel of a room taking guests, mux-0
  `guest-jids`), its access sheet and its settings tell the manager in
  one line, "Guests can see members' addresses here".
- Calls: "Can't encrypt the call with Pavel. Anyone else who can't will
  join unencrypted too." names the participant (a toast in a call of
  two); a "Call anyway" after the call ended joins nothing.
- The history question names the account when there is more than one
  ("Account: <name> · <jid>").
- Played voice messages are remembered privately (salted, the salt in
  the encrypted store) and forgotten with the chat's history, with the
  account and at Start over.
- A voice message being downloaded shows how far it is: a ring round its
  button and the percentage (a turning arc while the size is unknown);
  it plays once it is all here. One that gets no data for 15 seconds says
  "Stalled" and one that failed says "Failed"; a tap on the button then
  downloads it again, from the start (issue #183).
- In a browser tab a download or upload is no longer cut off after one
  minute while its bytes still flow: it ends "stalled" only after a
  minute in which nothing moved, as the desktop and Android apps' do.

## 0.9.0-rc3 — 2026-11-30

Built on libtacky 1.3.0-rc10 (ca2fedc8).

- Linux: the WebKit damage workaround is back (the user, 2026-11-30:
  without it the app is unusable on Linux): WebKitGTK's compositor paints
  whole frames again while the page still tells the window what changed,
  so the stale frames and the header blink are gone at little idle cost.
  ANOTHERIM_WEBKIT_DAMAGE=0 (or all) turns both damage features off, as
  in 0.7.20; =1 keeps WebKit's own.
- A contact's page lists the rooms you share with them, "Rooms in
  common", as Telegram's groups in common: the rooms you are in whose
  occupants show them by their address, a press opening the room. A
  room that hides its people's addresses cannot tell, and is not listed.
- Settings: the chat preview's band no longer cuts off the page title
  ("Appearance and chats" lost its descenders; #182, with thanks to
  desa).

## 0.9.0-rc2 — 2026-11-30

Built on libtacky 1.3.0-rc10 (ca2fedc8).

- A room with unread mentions has Telegram's "@" over its feed (above
  the arrow when the arrow is there), how many on it: a press goes to the
  next unread mention, round again past the last; a right-click or a
  long press, "Mark all mentions as read". libtacky keeps one read point
  a chat, so that moves it to the newest mention: what came after it
  stays unread, what came before it is read too.
- The pinned strip has its cross back: it unpins the message shown,
  asking first whatever kind of pin it is ("Unpin this message?", or
  "Unpin for both?" / "Unpin for everyone?"), so a stray tap no longer
  unpins (issue #174's worry).
- Settings: the search is behind a glass beside the title (on a phone in
  the sheet's header, or the list pulled down at its top, as the chat
  list's search), no longer a field over the pages. The list of pages is
  one flat list, no lines between groups and rows a little tighter; a
  setting that depends on the one above stands in line with it.
- Megolm channels: a channel in Megolm mode is drawn as one from the
  start, its padlock the Megolm shield with the "M" mark, never the
  OMEMO channel's; on a device with Megolm off it has no padlock (its
  composer says "Needs Megolm."). The channel's page and its Encryption
  window say how often its key changes ("A new key every 7 days or 100
  messages", the channel's own periods). New channel's Megolm choice
  says "Keys go to each member device; only apps with Megolm can write
  or join voice" (it said "For Matrix guests and encrypted voice": the
  service hosts no Matrix room for its channels).
- A Megolm voice channel's "Encrypted, not every device verified" names
  who, on hover: "Not verified: Ann, Bob", a participant with no Megolm
  device counted with them (no key goes to them).
- Megolm: the padlock's menu of a contact or room without OMEMO offers
  Megolm where the members have it ("Megolm", asked first). Turning
  Megolm on that is refused says why in words ("The room is open to
  anyone", "The room hides its members' addresses", "Not every member
  has Megolm"...), not libtacky's word. A device gone from its owner's
  keys no longer counts as their Megolm device: a member left with gone
  devices alone reads "No devices with keys" and has no "Verify with
  emoji". Why a key was withheld is said in the app's language.
- Voice messages play one at a time: starting one stops the one playing,
  in any chat or window, and a video message played with its sound too.
  When a voice message ends, the next unplayed one below it in the chat
  plays (your own are passed over); it stops at one already played, at
  the end, or when you pause (issue #181).
- The chat list no longer fails to load when the store holds a message
  filed under no chat (one this device could not read, or a gap a
  catch-up left): one such row failed the whole list (libtacky PR #70).
  libtacky's other change, a crash at exit with a call open on its
  datachannel media backend, does not touch these builds (they use
  webrtc).

## 0.9.0-rc1 — 2026-11-30

Built on libtacky 1.3.0-rc9 (61bbfcfb).

- Beta data from builds before libtacky 1.3.0-rc9 is not migrated: set
  pins, wallpapers and workspaces (windows) again; old Telegram secret
  chats must be started again. The wait "Moving your windows…" and "Still
  moving your synced settings" are gone: pins, chat styles and windows
  can be changed at once after the upgrade.
- A sticker pack's menu has "Copy pack link": its address, which
  "Import pack from address…" takes on another account (a restricted
  pack has none).
- Voice channels (libtacky 1.3.0-rc9): New channel offers a Stage beside
  Text and Voice (speakers talk, the others raise a hand), and who
  manages channels switches a voice channel's Stage, Cameras and Screen
  sharing from its menu in the room's panel. A call of six or more says
  "A big call: sound and video may suffer", and one past eight people
  says "The call is full" as the join gives up.
- A message pinned for both or for everyone puts a line in the chat where
  it was pinned, "Name pinned “text”" ("You pinned…" for your own), a
  press going to the message; someone else's pin, made while you are
  away from the chat, is a notification unless the chat is muted or
  quiet. "Pin for me" stays silent (issue #176).
- A contact behind a gateway (Telegram, Matrix...) keeps the message field
  with "Send messages to strangers" off: the gateway delivers, and
  it adds its contacts with no subscription the server lets it set. Only a
  message the server bounced asks first there (issue #177).
- Every dialog over the window resizes on a desktop: drag its edges or
  corners, and it opens at that size next time, per dialog; a
  double-click on an edge gives its own size back. The column beside the
  chat (a contact's or a room's page, a room's people, Contacts and the
  other companions) and the ☰ drawer widen and narrow by their inner edge
  the same way, kept per column. At phone width nothing changes.
- Workspaces are windows now, docked as on Haiku. Each another.im window
  has its own name, symbol, colour, filters, pins and notifications; the
  rail is the dock, and a window docked there is one of its tiles. "Open
  as a window" in a tile's menu, or the tile dragged well off the dock,
  takes it out as a window of its own; "Dock window" in that window's
  view menu, or its close button, puts it back. "New window" (Ctrl+N,
  the Dock menu on a Mac) and an account's "Open in new window" make a
  window of their own (the account's chats alone for the latter), and
  the windows out of the dock come back with the app once its main
  window is shown. "Workspaces" in Settings is "Use multi window
  interface"; off, one window with every chat. The windows are this
  device's and no longer synced: the first start brings 0.9's workspaces
  over once from the account's sync store, and nothing is written back
  there. An empty window is no longer removed by itself. In the main
  window a pinned chat is pinned for the account, on every device; another
  window keeps pins of its own. In a browser there is none of it: a
  browser has tabs. Renamed: "Edit workspace…" is "Edit window…",
  "Delete workspace…" "Delete window…", "New workspace" "New docked
  window", "Move to workspace" "Show in window", "Open new window" "New
  window".
- The drawer's head is two lines: the account's name with ▾ beside it,
  its status under it ("Online" while none is set). "Set status…" is the
  menu's first item, "XML console" sits after the line, and "Account ›"
  is gone: each account in the drawer's list has its own ⋯ menu with
  "Disconnect" (or "Connect"), "Edit account" and "Add an account…". The
  foot names another.im and libtacky with their commits and opens
  Settings. One account and no workspaces: no ☰, the title opens the
  drawer.
- An account's page in Settings is headed as My profile is: the picture
  (a press changes it), the name renamed in place (the Name card is
  gone), the address and the state, then "My profile" and "Connection
  info". Its danger zone has "Delete account…", which asks for "Yes, I
  want this. Yes, despite everything." typed and deletes the account on
  the server, then here.
- A session is two lines: the app, which copy of it, this device or when
  last seen; then the short fingerprint and its trust.
- The warning that messages may not arrive is in Settings' Notifications
  alone, on every platform, with a triangle beside Notifications and
  calls in the list; the banner over the chat list is gone.
- "Log WebRTC internals" is gone: WebRTC's own log follows the log level,
  on at Debug and Verbose.
- Reactions as Telegram shows them: a row of their own under the message
  and over its time line, one round pill per emoji, the most given first,
  a tap toggling yours of it, yours filled; in a room each pill says how
  many gave it, in a 1:1 the givers' faces. A short message widens to
  hold its pills in rows of at most five. A pill's hover card lists who
  gave it, and the message menu's "Reactions" line lists everyone for a
  touch or the keyboard; rooms name them by nick, a broadcast channel
  shows the counts alone (PR #180).

- Encrypted history comes from your other devices by itself, with no
  emoji to compare: a device you verified fetches what it cannot read,
  and asks the other device once, "Allow this device to fetch encrypted
  history?" (Allow, Don't allow). The account page's "Import encrypted
  history" button and its transfer screen are gone; the switch "Share
  missed messages between my devices" is now "Share history between my
  devices", with one line under it on where it stands and a switch per
  device ("Let Laptop fetch history").
- Allow, and "Link a device", ask for the device's own unlock first: the
  fingerprint or screen lock on Android, Touch ID on a Mac, Windows Hello.
- Megolm between XMPP accounts (megolm/0), no Matrix gateway needed: a
  1:1 chat or a members-only room can be switched to Megolm from the
  padlock ("Megolm", beside OMEMO and No encryption; asked first, it
  cannot be undone; in a room, greyed with "Not every member has Megolm"
  where one has none). The chat turns Megolm once libtacky says so ("Turning on…"
  until then). OMEMO stays the default. Files in a Megolm chat open as
  encrypted files; a device gone from its owner's keys shows as "No
  longer used".
- New channel offers Text channel or Voice channel and, where the server
  has Megolm channels, the encryption: OMEMO (default) or Megolm, fixed
  at creation. A Megolm channel on a device without Megolm says "Needs
  Megolm.".
- One way to verify a contact: the keys window's verify button offers
  "Verify with emoji" beside "Verify keys with a QR code" when they have
  a Megolm device; a Megolm device and the OMEMO device it is bound to
  are one row with one trust.
- A Megolm voice channel says "Every device verified" or "Encrypted, not
  every device verified", with no emoji code.
- Renamed: "Matrix E2E encryption" is "Megolm encryption", "Reset Matrix
  cross-signing…" is "Reset cross-signing…", the shield's "Matrix · …"
  titles are "Megolm · …"; a Megolm channel's mark reads "Encrypted
  channel (Megolm)"; a Megolm chat's padlock menu between XMPP accounts
  says "Encrypted with Megolm" and offers "Encryption information" where
  a gateway's says "Matrix keys".
- A device that cannot get the account's verification keys says so in
  the account's Encryption window and in a Megolm chat's, with "Reset
  Matrix encryption keys" (asked first; nothing is reset without the
  press), in place of "Reset cross-signing…" while it shows. Turning
  Megolm on gives up after 30 seconds without an answer.
- A group call no longer goes unencrypted by itself, whatever the other
  app supports. Joining a call from someone whose app has no encryption
  asks "Call without encryption?" first; in a call of three or more,
  someone whose app cannot encrypt the call with you (Dino before you have
  messaged it with OMEMO) is asked about the same way. "Call anyway" lets
  their part of the call go on, and the call screen says "Unencrypted".
  Needs libtacky 1.3.0-rc9.

## 0.9.0-beta13 — 2026-11-29

Built on libtacky 1.3.0-rc8. 0.9.0-rc1 was withdrawn before release; its
changes are in this beta.

- Telegram secret chats switch to a new version (mtproto/1): each is a
  chat of its own. They need this app and a Telegram gateway on
  tackygram 0.5.0-rc10 or later; older apps get secret chats again only
  after updating. Chats you had are moved over, their messages kept.
- Parked until libtacky 1.4: MLS, MIX channels, Delta Chat and OpenPGP
  (OX), payments (XEP-0518) and stories (XEP-0501). The Signal stub is
  gone.
- Drafts, pins, chat tags, workspaces and appearance (your accent,
  background, profile style and cover) sync between your devices through
  one new encrypted store; they move into it once after the upgrade.
- Removed: MLS (group encryption in rooms and channels). It was off
  already; its screens and words are gone. A channel that still requires
  it says "Needs a newer app."
- Removed: Matrix-encrypted MUX channels (Megolm channels and their
  Matrix guests). Such a channel says "Needs a newer app." Matrix chats
  and rooms through the gateway stay.
- Removed: MIX channels (XEP-0369). An address that is one says "This app
  cannot join MIX channels."
- Removed: Delta Chat through the mail gateway, with its OpenPGP lock,
  account card, invites, groups and mail addresses in Add contact. A
  contact of the mail gateway stays an ordinary contact.
- Removed: Telegram-style secret chats with XMPP contacts (experimental),
  with Expert settings' "Allow foreign E2EE in XMPP" and "Start secret
  chat (MTProto)…" on the padlock: libtacky parked that mode to its 1.4.
  A chat of it you already had shows as an ended secret chat, its
  messages kept. "Start secret chat" offers OTR and, with Telegram
  contacts, Telegram secret chats.
- Telegram secret chats are chats of their own (libtacky's
  https://ns.another.im/mtproto/1): their notifications, unread counts,
  pushes and blocks are the secret chat's, not the contact's. They need
  a Telegram gateway that speaks the new version.
- After the upgrade, workspaces, pins and chat styles wait until they
  are moved to your synced store (first connect): "Moving your
  workspaces…"; a change before that says "Still moving your synced
  settings" instead of overwriting them.
- Secret chats' drafts and pins stay on this device again: copies the
  upgrade put in your synced store are taken back and removed there, so
  a cleared secret draft no longer comes back.
- A workspace set to notifications Off with an Unread, Muted or Offline
  contacts rule no longer mutes and unmutes its chats over and over; an
  unmute made on another device is no longer undone at a start.
- Tapping the notification of a Telegram secret chat that lives on
  another of your devices opens the contact's chat, not an empty one.

- MUX channels are always OMEMO-encrypted (the lobby stays open): a
  channel works like an encrypted group chat, its members' keys under
  the padlock, with no switch to plain text and no encryption choice in
  New channel. MLS is off. Guests in channels are marked and encrypted
  to.
- Voice channels are end-to-end encrypted (the server's new default):
  "Waiting for keys…", then "End-to-end encrypted", in channels "Verified
  with OMEMO", elsewhere seven emoji to compare aloud. A channel whose
  encryption was turned off or weakened asks before joining; a camera or
  screen that cannot be encrypted is left out, never sent in the clear.
  "Mute for me" silences one participant for you alone. The web app
  encrypts voice too.
- Known limits: encrypted voice in Firefox and Safari is untested; the
  iOS app cannot join encrypted (pairwise) voice channels yet; 0.9.0-beta12
  and older are refused in encrypted voice channels once the server runs
  the new MUX, and old plain-text channel history shows as not
  encrypted.
- Each account has its own appearance (accent and background, synced to
  your devices, "Publish appearance" off by default), and each chat picks
  Theirs, Default or My own ("Chat appearance…").
- Workspaces are yours alone: one "Use workspaces" switch (off after an
  upgrade from 0.8), nothing makes a workspace by itself, empty ones go,
  and an optional description shows in the header.
- MUX rooms in the chat list are compact (one short line per channel,
  category headings and tabs, a category menu for notifications); a
  minimized group call keeps a green bar; many fixes from the interop
  rounds (#52, #57, #64, #67) and the review rounds, including web guest
  join (#172) and the pinned strip (#173, #174, #175).
- Pictures and media load fast, on first open and on reopen: the ones on
  screen come first. Video previews play the first time on Linux. On
  Android, swipe right to reply works too. Pull down once to show
  search, again to type (Android). Removing a contact or bookmark
  closes its chat.
- Notifications: a Quiet chat stays quiet on your other devices and in
  pushes too (no sound, mentions still ring). In rooms only explicit
  mentions count (a tapped @nick or a reply); the "Legacy mentions in
  MUC" setting brings back your nick anywhere in the text. Pictures show
  a preview in Dino too. One account menu for any number of accounts.
  A reply no longer shows the quoted line twice. Big pictures show a
  blurred preview until they are downloaded, and every picture is sent
  with a tiny preview.
- Desktop menus open their submenus beside them; unpinning for both or
  for everyone asks first; the message menu's views line comes last. An
  address is checked before it is added or its link opened. A voice
  channel that refuses you says why in the service's own words. A call
  from a contact added while this device was offline rings at catch-up;
  a workspace made on one device reaches the other on a busy server; 1
  in 128 OpenPGP sends no longer fails.

## 0.9.0-beta12 — 2026-11-27

Built on libtacky 1.3.0-rc6.

- MUX rooms: in Chats and your own workspaces a room is one row with
  its channels under it, folded until you press the arrow beside it
  ("Show channels" / "Hide channels"); a room's own workspace lists the
  room and every channel as rows, the ones not joined dimmed. A new room
  joins the text channels it was made with.
- Accounts: "Show account name in chat list" (Settings, Accounts) is
  off by default; the colour ring tells accounts apart. An account can
  be given its own name on its page ("Name and colour", once "Colour"),
  seen only by your devices.
- Chat list on a phone: the workspaces' bar is away until you pull up;
  a pull down opens search with the keyboard; a swipe left from a row's
  end shows its actions, other sideways swipes switch tabs.
- MLS rooms: "Setting up encryption…" while this device is not in the
  group yet; "Schedule message…" stays greyed in the send menu; your own
  corrected line keeps its shield (interop #39). A new MLS channel in a
  MUX room is joined by its maker and shows at once; joining one no
  longer asks you to change your nickname.
- Files sent encrypted go up under a random name; under OMEMO 0.3 it
  keeps its extension so other apps still preview pictures. No WebP
  thumbnails are sent. A room's private message waits for the rejoin
  after a reconnect, also one sent just as the connection comes back,
  fails clearly when refused, and after Retry shows sent only once it
  really went (interop #52).
- Android: the open chat comes back after every unlock, not only the
  silent one. Desktop: --debug-level / --debug-file win over the stored
  log settings for the run (interop #40).

## 0.9.0-beta11 — 2026-11-26

Built on libtacky 1.3.0-rc5.

- Workspaces: one workspace, "Chats", holds every chat of every account
  in place of "Everything" and always remains; a workspace has its own
  Appearance (theme, accent, wallpaper, shape), and an account keeps
  only its colour. On a phone, pull the list down for search and up past
  its end for the workspaces' bar.
- Notifications are one menu entry with "All messages", "Mentions only",
  "Quiet" (no sound, mentions still ring; synced) and "Off…". Only
  messages that address you count as mentions (libtacky #55).
- The account menu of 0.8 is back (one account: the header opens it;
  several: the ☰ drawer holds it). Start at login is off until you turn
  it on.
- Chats: the arrow at the foot goes back to where you were reading
  after a jump, then to the newest; new messages show again after a jump
  (#171). Rooms: "Delete for everyone" on your own message (#99).
  Albums: Forward… on one picture sends it alone, "Save all" asks for a
  folder on the desktop (#144).
- Group encryption (MLS) beside a room: "MLS (group)" in the padlock's
  menu; files go up encrypted; nothing is scheduled there; a device just
  added reads what came with its welcome.
- Linux: Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y undo and redo (#170); WebKitGTK
  2.54.3 (AppImage, Flatpak on GNOME 50), less idle CPU, the AppImage's
  HTTPS checked against the system's authorities and its GIO modules its
  own. Change password works after a reconnect (libtacky #59); a
  Telegram folder's workspace shows its groups and channels (#56).
- Rooms: a private message to a room member goes from inside the room;
  the device joins the room first if it only follows it or lost its seat
  in a reconnect, and a room that will not let it in shows "Not sent: you
  are not in this room" with Retry (interop #52).

## 0.9.0-beta10 — 2026-11-24

Built on libtacky 1.3.0-rc4.

- Rooms with channels: "Channel notifications…" on a channel (all,
  mentions or nothing; "Default for …" when the room set one) and
  "Default notifications" in room settings for those who manage
  channels (needs the MUX service with default subscriptions).
- Workspaces can take a room's channel categories: its channels under
  those headings show in the workspace and leave it when moved.
- Who joined, left or changed nick is a centred line named as in the
  members' list ("GLaDOS joined"), in channel rooms too; offline
  members go by your name for them, else their nick or own name. A
  notice of a kind the app does not know is a centred line, never an
  empty bubble.
- Tray: a click on Linux (StatusNotifierItem panels) and a double-click
  on Windows show or hide the window; the right click opens the menu.
- Inviting a member a members-only room already has no longer reports
  an error; data from a newer another.im shows a clear "install the
  newer version" screen; "Show workspaces" is in Settings, Appearance.
- Faster unlock and fewer drops on a busy device (SM ack, seal walk);
  a contact who approved you last sees your avatar and nick on
  ejabberd; MLS rooms keep a member's new device; a room's row loses
  a channel's unread as soon as it is read.

## 0.9.0-beta9 — 2026-11-24

Built on libtacky 1.3.0-rc3.

- Workspaces are no longer lost between your devices. A device that
  was away, or changed its list before it had read the other's, put
  its whole list over the other one and the workspaces made there were
  gone everywhere; the lists are now merged workspace by workspace,
  and one removed on a device stays removed.
- Turning "Show workspaces" off and on again keeps them all; it only
  hides the rail.
- An account's workspace from beta7 that you renamed is yours and stays;
  only the automatic per-account ones you never changed go.
- Data written by a newer version of the app is refused and left as it
  was ("the store was written by a newer libtacky"), instead of being
  read half; a backup no longer carries which version wrote the data
  (#162).

## 0.9.0-beta8 — 2026-11-24

Built on libtacky 1.3.0-rc2.

- A ☰ drawer, on a phone and on a desk, in place of the account
  pictures: its head is the account you write as (picture, name,
  address, status); ▾ lists your accounts and "Add an account…".
  Picking one changes who you are, not the chat list. Under it: Set
  status…, Saved messages, Contacts, Calls, Settings. The list header
  has one account button, not two (#161).
- No workspace per account any more: "Everything" leads the rail. An
  account's workspace you never changed goes once; make one per account
  in the workspace editor if you want it.
- The list header is ☰, the list's name and the glass (the pencil on a
  desk). The gear, the account row and its menus went: "Change account"
  is the drawer's ▾; "Disconnect"/"Reconnect", "Stickers", "Service
  discovery" and "XML console" are on the account's page (Settings,
  Accounts); "Show workspaces", "Show groups", "Show search bar" and
  "Sort by name" are a right-click (long press) on the list's name.
- Profile covers: a wide picture behind your avatar and name, shown on
  the drawer and on profiles (your colour while you have none). Set it
  in Edit profile: "Choose a cover…", "Remove cover".
- Rooms with channels are one plain row in the chat list: the room's
  lobby, with the other channels' unread on it. No nested channels,
  fold chevron or dimmed "Not joined" rows any more ("Show channels" /
  "Hide channels" are gone). A channel's menu on the room page has
  "Show in chat list" to give it a row of its own, "Channel · Room",
  the same on every device; a voice channel's row joins its call. A
  channel's title opens the room page.
- MLS channels: an invitation's Accept joins the channel, and a join
  that fails says why. Rooms with MLS no longer drop and re-add a
  member over and over or split into two groups.
- Calls made, answered or declined on another of your devices, and
  calls that came while this one was off, show in the chat here too;
  one declined elsewhere reads "Declined on another device".
- Faster: the chat list's rows and tabs are worked out once per draw,
  MLS messages and the first start after an update are quicker.
- New chat shows no hint line under its field.
- Linux: a locked system keyring no longer leaves "Loading…" up for
  ever. After a moment the page says "Waiting for the system keyring…"
  (its unlock window may be behind the app) with Not now or Cancel, and
  goes on by itself after 30 seconds.
- A room message's "Read by" list shows each reader's current name and
  picture, and follows a name change while it is open (#160).
- A room no longer vanishes from the chat list after a reconnect whose
  first chat-list read failed (interop #44).

## 0.9.0-beta7 — 2026-11-23

Built on libtacky 1.3.0-rc1.

- Workspaces replace tags: a rail at the window's left (a bar on a
  phone) with one workspace per account, per room with channels and
  your own; each with a name, symbol, colour, notifications (also for
  push), rules (accounts, kinds of chat, domains) and its own pinned
  chats, synced to your other devices. Your tags become workspaces.
  The tab bar over the chat list shows All, Groups and your roster
  groups. Disconnect keeps the account enabled; Reconnect brings it
  back at once.
- Guests: a room's invite link can be a browser link
  (`https://<web app>/m/ROOM/CODE`) where the room takes guests and its
  server names its web app; "Invite a guest…" makes a meeting with its
  own link; live links listed with Revoke. In the web app a link opened
  with no account joins as a guest, nothing kept after Leave (#150).
- End-to-end encrypted channels (MLS) in rooms with channels, text and
  voice; members join by invitation; devices checked against OMEMO.
- Rooms with channels are MUX (Multi-User eXchange) now. Join room and
  New room are one dialog (Join | Create, details under Advanced).
- Web: voice channels work in the browser, and Share screen with its
  sound in desktop browsers.
- Selection mode ticks files one by one: Forward… or Delete… only those
  (#144); one "Delete…" for all picked messages.
- Calls through Telegram: no video added to an audio call (#153), the
  gateway's emoji instead of ours (#156); call notices in the call's
  window (#154); on Linux the screen picker over the call window
  (#155).
- Quick replies (XEP-0439), polls, a chat's own wallpaper and accent,
  GIFs (saved, sent, played on a tap), the Media sheet (Emoji, Stickers,
  GIFs), Delta Chat through a mail gateway (experimental, #124).
- Import encrypted history from another device of yours (#116); missed
  messages between your verified devices (#122).
- A jump to a message lights its whole row (#152); the latest-message
  button clears the scrollbar (#157); "Start with the system" in
  Settings on Linux and Windows (#159); the views row atop a read
  message's menu; tighter desktop menus.
- Settings' foot: `anotherim-js <version> (<package>)` and `on libtacky
  <version> (<system> <CPU>)`, details on hover.
- "Updating your messages…" once at the first start (new indexes).
- Linux: our own Flatpak repository, https://flatpak.another.im/ (beta
  branch for betas). NixOS flake (#142, #158).

## 0.9.0-beta6 — 2026-11-23

Built on libtacky 1.3.0-beta6.

- Voice channels in rooms with channels (MUC2): a room's voice channel
  is a row on the room's page with who is in it (muted, deafened,
  camera, Live screen, raised hand) and "N in voice"; a tap joins it in
  the group call screen, with Deafen, Share screen and, on a stage,
  Raise hand. Moderators get each participant's menu: Mute, Stop
  camera, Stop screen sharing, Deafen, Make speaker, Move to…,
  Disconnect. A "come to voice" invite offers Join. A shared screen is
  watched only when you ask: "N is sharing their screen" with Watch
  brings it up big, "Stop watching" puts the grid back. Leaving the
  room leaves its call; placing or answering a one-to-one call asks
  "Leave the current call?" first.
- Rooms with channels: a new room or channel gets an address of your
  choosing (the "Address" field fills in from the name). A room you
  join or make gets a tag of its own with all its channels. Every
  channel shows under the room in the chat list, the ones you have not
  joined dimmed ("Not joined"); one press joins a channel and opens
  it, a voice channel's row joins its call.
- Pictures and files a mutual contact sends in a room download by
  themselves again. "Auto-download their files" in a person's menu
  lets someone's files come without adding them to contacts; the list
  is in Settings, Data and storage, and syncs to your other devices.
- The pinned bar follows the scroll, showing the nearest pin above
  where you are (#145). The tag bar scrolls with the mouse wheel and
  fades at an edge with more tags (#146).
- Menus in the tester's order: a chat's menu in groups, Block… and
  Remove… last; "Open chat" and "Copy address" gone, the address under
  the name copies on a click (#147). One order for every message's
  menu: "Copy" is now "Copy text", "Edit caption" is "Edit", our own
  message has one "Delete…" asking for everyone or this device, "Pin…"
  offers Pin for me / Pin for both; a failed message gets a short menu
  with Retry (#148).
- A right-click or long press on a picture or file opens that file's
  menu (Copy image, Save…, Copy URL, Delete from cache); a message with
  several files has "Save all" (#143, #144).
- The chat with yourself: Appearance has "Show self contact as Saved
  messages" (on); off, it is your own contact and the account menu says
  "Chat with myself". Its menus no longer offer Block…, Mute…, Start
  call and the like (#140, with thanks to desa, #141).
- Not connected yet, or reconnecting: Send and the record button are
  greyed, and a press asks "Send when back online?" ("Don't ask
  again"); Settings → Behaviour has "Send while offline". An account
  switched off says "Account is off".
- Settings: "Chats" is now "Behaviour" ("Format text" and "Show
  stickers" moved to Appearance); "Calls" and "Notifications" are one
  page, "Calls and notifications", its devices card headed "Calls"
  (was "Devices"); the version sits at the foot of the list, a tap
  copies it. Expert settings loses the Version information card and
  "Copy all".
- Expert settings, "Custom CSS": your own stylesheet over the whole
  app, on this device only, with Reset; nothing loads from the
  network. Safe mode: `?nocss` in a browser, `--no-custom-css` on the
  desktop. How-to: docs/customization.md.
- Known limits: the web app cannot share a screen in a voice call yet
  (it can watch one); on Android a group or voice call has no ongoing
  notification yet (keep the app open during the call); a one-to-one
  call answered on another account from Android's own call screens
  runs beside the voice call; placing a one-to-one call leaves voice
  before the callee answers.

## 0.9.0-beta5 — 2026-11-22

Built on libtacky 1.3.0-beta5.

- Rooms with channels (MUC2): a room's channels sit under the room's
  row in the chat list, folded with its chevron; the room's page lists
  its channels, members, how one joins and what you may do, with "New
  channel…", "Invite link…", "Room settings…", "Hats…" and "Leave room".
  The pencil's menu offers "New room with channels…" and "Join a room
  with channels…" when your server has the service; an invite link
  opens the room's card before joining, a room that asks first says
  "Request sent". A channel's lock picks who may see and write: open,
  announcements, one hat, private.
- A file you pick, take with the camera, drop, paste or share starts
  uploading at once, as in the iPhone app: its tile shows a ring while
  it goes up and a retry arrow when it failed; Send sends what is up
  straight away and the rest as soon as it is; the cross stops the
  upload and nothing of it is sent.
- Our own XMPP namespaces moved from `urn:tacky:…` to
  `https://ns.another.im/…`, as in libtacky 1.3. Push and scheduled
  messages need apushd 0.3.0 and the updated anotherim-server modules;
  the old names are deprecated and go in a coming release.
- No "Reconnecting…" or "No network" box in the corner any more, nor
  "Retry now": the account's dot says it. A refused sign-in and
  "Another session took over" still show there.
- Interface scale: the smallest step is 85 % instead of 75 %; a 75 %
  pick becomes 85 %.
- For packagers: the app builds against a prebuilt libtacky by version
  (`LIBTACKY_VERSION`; `LIBTACKY_PREBUILT=<dir>` or `pkg-config`, its
  release package or an installed one; one of another version is
  refused). README, "Building against a prebuilt libtacky";
  docs/packaging.md.

## 0.9.0-beta4 — 2026-11-21

Built on libtacky 1.3.0-beta3.

- Pins for both: in a one-to-one chat a message's menu offers "Pin for
  both" beside "Pin for me"; both kinds at once, a pin for both filled,
  one for you an outline. Other XMPP apps see nothing of it.
- Rooms, hats: filled with their colour on Day and Night; "New hat…"
  opens an editor with a name and a colour, and a pencil on each hat
  ("Edit hat") renames or recolours it.
- Forward keeps a picture's or file's caption, also in encrypted chats;
  an album forwards every file (#133).
- Chat list, touch: the tab swipe follows your finger, the next tab
  sliding in beside it; Close, Mute and Pin come out less by accident.
- Read by: in a one-to-one chat the reader is the contact's picture,
  not a letter.
- Rooms, Members: a contact's presence dot is the one the chat list
  shows (#137).
- A video message stays inside its bubble at 150 % on a phone (#135).
- A file dropped from another window brings another.im to the front,
  the caret in the message field (#132).
- A ">" line put first when editing a reply is shown (#131).

## 0.9.0-beta3 — 2026-11-21

Built on libtacky 1.3.0-beta2.

- Calls: the ringback while your call rings out is now heard: louder,
  with overtones laptop speakers play; on Android the phone plays it
  itself, on the call's sound. A short busy tone when the other side
  declines or is busy.
- Rooms, Members: a person's menu keeps "Hats…" once the room has a
  hat. Owners and admins see the person's hats first (Take off <hat>,
  Give hat <hat>, ten at most), then "Hats…"; in a room without hats it
  is there but inactive.
- Chat list on a touchscreen: a swipe from left to right is the next tag
  tab, always forward and round again, and the list slides. A swipe to
  the left on a chat shows Close, Mute and Pin (Unmute, Unpin when they
  apply). No other swipe switches a tab.

## 0.9.0-beta2 — 2026-11-21

Built on libtacky 1.3.0-beta2. Room members management, as Fluux has it.

- Rooms, Members: "Offline" is now "Offline members", and each one says
  what they are (Owner, Admin, Member, Subscriber, Wrote here) and when
  they were last seen here. Owners and admins can make an offline person
  owner, admin or member, remove the membership, ban them, unsubscribe a
  subscriber and give them a hat, from the person's menu. A person in the
  room gains Make owner, Make admin, Make member and Revoke moderator.
- Rooms: "Manage members…" in the room menu for owners and admins:
  Owners, Admins, Members and Banned as tabs, and Subscribers in a
  MUC/Sub room you moderate; find by name or address, add someone by
  address, Make owner / Make admin / Make member, Remove, Ban… (with a
  reason), Unban, Unsubscribe, Subscribe someone…. Never a change on
  yourself; a list your role may not read says so.
- Hats: "Hats…" in the room menu (greyed with "This room has no hats"
  where the room has none); "Put on…" beside each hat puts it on anyone
  by address, offline members too.
- Members: the "Find someone" field is hidden until the search button in
  the pane's header; Esc puts it away.

## 0.9.0-beta1 — 2026-11-21

Built on libtacky 1.3.0-beta1. The 0.9 line's first beta: 0.8.17 and
what came after it, on the new library; 0.9's own features arrive in
the next betas.

- Rooms: Members also lists who belongs to the room and is not in it,
  under Offline (as Fluux does), and keeps its list over a reconnect;
  one person with two devices is one row. Hats (XEP-0317) show after
  names, and owners and admins can give and take them.
- @-mentions offer offline people too; group mentions (@admins,
  @owners, a hat) are drawn as chips.
- The XMPP protocol audit's fixes: a message written on another device
  no longer marks the chat read here, captions no longer repeat their
  link, passwords with accented characters sign in, a sign-in hiccup is
  retried, a reply's quote is kept, "Not sent: you blocked this contact"
  offers Unblock, a contact request carries your nick, the server's
  messages come in your language, "Another session took over" stops the
  reconnect loop.
- Encrypted chats: no phantom "Message not encrypted for this device"
  rows; your devices see a new install sooner. My profile's Sessions
  show each session's key and trust.
- Pinned messages follow you across devices, also when the pinned
  message arrives later.
- Calls: a contact who appears offline can be called, after a confirm.
- Unlocking the phone in an open chat no longer leaves it empty.
- Chat list on a touchscreen: Close takes a swipe and a tap; other
  sideways swipes switch the tag tabs.
- Online state no longer goes stale after a reconnect; the chat list,
  Contacts and Contact info agree.
- A contact's local time is a quiet row in Contact info.
- Your own voice messages' Play button is readable in Night (#134);
  sign-in with a dotted name (#130); the Contacts window follows the
  account in use (#129).
- Telegram groups shown "deleted" after relinking are joined again
  (#51).
- Matrix E2E encryption (Expert settings, Experimental) is on by
  default, as in libtacky 1.3.

## 0.8.17 — 2026-11-20

Built on libtacky 1.2.25. A patch of the 0.8 line.

- Encrypted chats: no more "[OMEMO] Message not encrypted for this
  device" rows that look sent by you, and no "N encrypted messages can't
  be read" for them: they were delivery and read receipts from your own
  device that had an old list of your devices.
- Your devices see a newly installed device of yours sooner, and a
  device that has stayed silent for a long time is left out of sends
  until it writes again.
- Sign-in: a name with a dot (ann.smith) signs in as that name at the
  provider.
- The Contacts window follows the account in use; a bookmark being
  edited stays with its own account.

## 0.8.16 — 2026-11-19

Built on libtacky 1.2.24. A patch of the 0.8 line: calls, push and catch-up fixes from the review of 0.8.12–0.8.15.

- Android: Answer on a Bluetooth headset, in a car or on a watch opens
  the call screen as the notification's Answer does, over the lock screen
  too, also for a call that rang from its push before the app had it.
- A call answered on another device no longer rings the phone again when
  the app catches up afterwards, and leaves one call row, not two.
- Android: Answer or Decline pressed on one call's push is not carried
  over to the caller's next call; two calls ringing at once both keep
  their notification; a caller's picture arriving late no longer turns a
  video call's ring into a voice call's.
- Android: a contact request's push says "Wants to be your contact" (with
  the line it carried) instead of "New message".
- Android: a call answered elsewhere stops ringing on a watch or in a car
  while the app is open too.
- A file offered directly that the other side let expire still arrives,
  by upload.
- A room that asks for a CAPTCHA is not joined again behind your back
  while the question waits for you.
- Linux: on GNOME the clock follows Settings' 24-hour/AM-PM switch even
  where a Formats region is set.
- Linux: a call's end on another device takes down only the call's
  notice, not a message from the caller that came after it.
- Reading a chat while a long first sync runs, or after the connection
  dropped during one, marks it read after a few seconds instead of only
  once the sync ends.
- A chat whose place could not be put back after unlocking opens at its
  newest messages.
- Copy on a sticker copies its emoji alone again, as before 0.8.14.
- Android: a message's notification names the chat once, not a second
  time as "name (address)" above the messages.
- A contact's local time is one plain row in Contact info, worded as
  Mattermost does: "Local time (EEST)" over "10:51 PM (2 hr ahead)". In
  the chat it is off by default; Appearance has "Show contact's time in
  chat" for the night line "The time for Pavel is 2:31 AM".

## 0.8.15 — 2026-11-18

Built on libtacky 1.2.23.

- Calls ring on a device whose clock is a few minutes off, and messages
  that arrive while the app catches up keep their order there; the server
  needs to answer the time (XEP-0202, ejabberd's mod_time).
- A reply in a room that keeps no archive carries its quote again.

## 0.8.14 — 2026-11-18

Built on libtacky 1.2.22.

- Who read: an eye with a count under every message someone read, in
  rooms and in one-to-one chats. Hover for faces and names, tap for the
  list with the time each person read; "N views" in a message's menu turns
  the menu into that list. "Show who read" in a chat's details hides it.
- Read receipts in rooms go only to private rooms; a new "Read receipts in
  public rooms" switch under Privacy sends them everywhere.
- Contacts in one step each side: adding someone also lets them see you,
  accepting a request asks for theirs back. A request can carry a short
  message, a request makes a notification, and the chat stays in the list
  with "Contact request" and "Added to contacts" lines.
- A sticker can be sent as a reply, and a reply to a sticker quotes it.
- Android: a ringing call is the system's call notification again, pinned
  with Decline and Answer, also on the lock screen; one call screen for
  every phase, Decline red on the left, Answer green on the right.
- The place in a chat is kept over a phone lock and unlock, and a chat with
  unread messages opens at the first of them without marking the rest read.
- "Copy link" in the message menu copies only the address.
- A room's sign in the chat list is two filled figures.

## 0.8.13 — 2026-11-18

Built on libtacky 1.2.21. A patch of the 0.8 line: a call answered on
one device stops the others ringing, a contact's local time shows night
and its zone, and a file sent directly is one line on every device.

- Calls: answering on one device stops the others ringing. A phone that
  was asleep or closed when the call came, and rang from the push alone,
  rang on for half a minute after you picked up on the desktop; it now
  stops when the server says the call was taken (a new "call ended" push)
  or as soon as it reads that from the archive, and a push arriving late
  for a call already over rings nothing. No call rings longer than the
  caller's offer (60 s). The "call ended" push needs a server with
  anotherim-server master ae9f194 and apushd 0.2.2.
- A contact's local time: Contact info's "Local time" names the zone,
  "01:08 (EEST)", and has a moon at night where they are (21:00 to
  06:59), a sun by day; a one-to-one chat says "It's 2:39 AM for Pavel"
  in one quiet line above the composer while it is night there, with a
  close for the rest of the day.
- Times follow your system's 12- or 24-hour clock (Linux, Windows,
  macOS, Android), not only the language: no AM/PM on a 24-hour system.
- A file a contact sent directly and another device of yours took is one
  row, "Received on another device", without the "(file offered
  directly)" line under it; an offer its sender gave up on says "Offer
  expired".

## 0.8.12 — 2026-11-18

Built on libtacky 1.2.20. A patch of the 0.8 line: rooms stay in step
across your devices and show who read your messages, and a room's
notice opens the room.

- Rooms: a device that fell out of a room while your other device
  stayed in notices within seconds, joins again and reads what it
  missed; a failed join of a room you joined is tried again.
- In a room, your message shows two checks once anyone has read it, and
  no eye any more. Its menu starts with "N views" and the readers'
  pictures; tap that line to see who read it. One-to-one chats keep the
  eye. Your own reads reach the room again.
- A room's notice tapped opens the room, never a one-to-one chat with
  the room's address, also before the room is on the chat list; such a
  chat left by an older version gives way to the room.
- Every picture is round: a room's or a channel's no longer has square
  corners, in the chat list or anywhere else.
- A chat's signs stand before its name, not after it: a room's,
  channel's or group's two people, a private message's bubble and a
  secret chat's lock, in the chat list and a secret chat's header.
- Two pictures pasted one after the other on Android both go; Retry of
  a file that can no longer be read says so.
- After editing a message the edited words no longer come back into
  the input field.
- Expert settings: the Version row reads "0.8.12 (commit)", no longer
  the previous version plus a count.
- The desktop app builds and runs on OpenBSD 8 (PR #128): no calls, no
  tray icon and no hand-over of a second launch there yet.

## 0.8.11 — 2026-11-17

Built on libtacky 1.2.18. A patch of the 0.8 line: a hidden password
stays hidden, and a long message no longer covers the chat.

- Telegram: the two-step password typed while linking the account
  stays hidden after Enter, as dots, while it is sent (PR #121, tlasol).
- A long message in the input bar no longer grows over the chat: the
  field grows to eight lines, or less with the keyboard up, then
  scrolls within itself with the caret in view.

## 0.8.10 — 2026-11-17

Built on libtacky 1.2.18. A patch of the 0.8 line: accounts on other
servers can push through another.im, and contacts without a name read
by the first part of their address.

- Push for accounts on other servers: where the account's server has
  standard push (XEP-0357) but no push service of ours, turning push on
  registers with another.im's public one, and the account's push row
  says "Push through another.im". Its notices say "New message" and the
  account, never who wrote or what; on Android they wake the app to
  fetch.
- An account on a server without push: its page says so in one line
  instead of two drawn over each other, and no longer offers a Retry
  that could not help (the app looks again at the next connect). The
  delivery check drops that Retry too.
- A /me from a contact with no name and no nick of their own reads
  "* alice waves", not "alice@example.com waves", in the chat, the chat
  list and the notification (#118); a reply's quote, the reply banner, a
  thread's faces and a forward's bar name them the same way.
- Join room fills Service with the room service the server announces,
  the others as suggestions, and guesses conference.<domain> only when
  it names none; a service that refuses Discover is said not to answer
  instead of "Couldn't list rooms." (#119).
- Files: accepting a file a contact sends straight to your device shows
  its progress at once; Accept and Decline no longer stay on the
  message while it comes (PR #120, tlasol).

## 0.8.9 — 2026-11-17

Built on libtacky 1.2.16. A patch of the 0.8 line: the web app added to
an iPhone's home screen signs in, registers for push and stays open.

- Web on iPhone: signing in by OAuth works in the home-screen app. The
  provider's page opens in the app's own window, and the sign-in is
  finished when it comes back.
- Web on iPhone: turning on push in the home-screen app no longer
  fails with "Failed to store record in an IDBObjectStore".
- Web on iPhone: a chat full of photos no longer gets the tab closed
  with "A problem repeatedly occurred": pictures are scaled two at a
  time, and moving an older store to the new one copies it piece by
  piece.
- Web on iPhone: a long read back through a chat keeps only the pages
  around what is on screen, GIFs play only while on screen (three at
  a time at most), and the store keeps fewer files open. The web app
  confirms messages to the server as soon as they are stored, so a
  tab closed during a catch-up is not sent them all again.
- Reactions: in a room a reaction always shows how many gave it, a
  lone 1 too; in a 1:1 it shows no number but the small pictures of
  who gave it, yours and theirs side by side on the same emoji.

## 0.8.8 — 2026-11-17

Built on libtacky 1.2.15. A patch of the 0.8 line: rooms that ask a
CAPTCHA can be joined again, and a room's address opens the room.

- Rooms: a room that asks a CAPTCHA (such as discuss@conference.another.im)
  is joined again; following the room for push no longer takes the join's
  place, and its challenges no longer show up as a 1:1 chat with the room.
- New chat with a room's address joins the room, and a link or notice
  naming a room you are in opens the room, not a person's chat.
- Reactions: the last five emoji picked with "+" stay on the reaction
  bar after the usual six, newest last; a sixth pushes out the oldest.

## 0.8.7 — 2026-11-16

Built on libtacky 1.2.14. A patch of the 0.8 line: on Windows and
Linux another.im stays in the tray, connected, with its notifications.

- Windows and Linux: closing the window keeps another.im running in the
  tray, connected, with its notifications ("Stay connected when closed"
  is on by default where a tray icon is shown), and it starts hidden in
  the tray at login ("Start with the system" on by default once the tray
  icon is shown; never without a tray icon, where a start at login shows
  the window and closing it quits). A choice already made is kept; the
  installer's "Start with Windows" box left unticked counts as one. A
  login entry left by a moved AppImage or portable copy now starts this
  copy.
- Windows: the delivery sheet says when Windows has the app's
  notifications turned off, and that the tray keeps the app connected.

## 0.8.6 — 2026-11-16

Built on libtacky 1.2.14. A patch of the 0.8 line: large files no
longer stall the window, tags belong to accounts, and a round of fixes
from testers.

- Files: a large file (hundreds of MB) is sent and saved without
  passing through the window, so it no longer turns black (#112,
  #113). Save moves the file to the place you pick.
- Files: a file with a Cyrillic or other non-Latin name keeps its name
  when sent, saved or opened, instead of underscores (#39). Retry on a
  direct file the contact declined offers it to them again (#38).
- Files: a folder dropped on a chat is refused at once ("Folders can't
  be sent"); files dropped with it are still attached (#114).
- Tags: the tag bar starts with All, Unread (unread or marked unread)
  and Groups in every account; "All chats" is now "All". A new tag
  shows only in the account it is made in; its Accounts card picks one,
  some or all (#108). Older tags keep showing everywhere until edited.
- Chats: New chat with "Add to my contacts" off opens the chat (#107).
  An xmpp: link in a message opens on that chat's account (#109). The
  history error pill is translated (#110).
- Chats: Telegram groups and channels and Matrix rooms wear their
  network's badge (#104). The right column (details, people, Contacts)
  sits under the chat's header, which keeps the window's whole width
  (#105).
- Telegram: linking by phone no longer starts over when the app goes
  to Telegram to read the code and comes back, so the code is taken.
- Telegram: a file whose upload through the gateway fails is sent once
  more through your own server; a scheduled file's upload slot is asked
  for the time it goes; a picture or sticker the server answers "busy"
  (429/503) is asked again.
- Desktop: a message into the open chat of a minimised or left window
  notifies again; the app's own Save dialog, file chooser or call
  window does not count as away.
- Desktop: the chat list's divider moves from where it is when grabbed
  again (#106); a text selection let go over the dimmed background no
  longer closes a sheet (#115); Windows and macOS no longer suggest a
  UnifiedPush app (#111).
- Settings: "Send files directly" is now "Always send files directly"
  in Expert settings, Experimental ("May break normal file sending.").
  "If the upload fails, send directly" stays where it was.
- Settings: the version line reads "libtacky version: 1.2.14 (commit)".
- libtacky 1.2.14: files encrypted and decrypted piece by piece; the
  Unread tag counts chats marked unread; storage faults during catch-up
  are kept, not lost; a quicker reconnect check after sleep.

## 0.8.5 — 2026-11-12

Built on libtacky 1.2.13. A patch of the 0.8 line: nothing reaches a
third party or tells a contact your address unless you choose it, and
rooms can be followed without joining.

- Privacy: "Hide my IP address from contacts" in Settings, Privacy
  (off by default). Calls and direct files then go through your
  server's relay only, so no contact learns your address. It needs a
  server with a TURN relay; without one the switch cannot be turned on,
  and a call says "Can't call: your server has no relay".
- Privacy: a file a contact sends straight to your device (not through
  the server) waits for your tap on Accept, from anyone. Accepting it
  tells the sender your address, so it is never done by itself.
- Privacy: nothing asks Google, Microsoft or Apple about the app's own
  pages any more. Android's WebView runs no Safe Browsing lookups and
  sends no usage metrics; Windows' WebView2 makes no SmartScreen
  reputation checks; macOS's web view shows no fraudulent-website
  warning (its lists came from Google).
- Android (Google Play build): Google's push is never chosen for you.
  With no UnifiedPush app installed, the delivery step offers "Use
  Google push", "Stay connected (no push)" and "Install a push app";
  "Push through Google" in Settings, Notifications changes it later. A
  phone that already pushes through Google keeps doing so, with the
  switch on.
- Browser: allowing notifications no longer turns push on. Push has its
  own switch, "Push through Google" (or Mozilla, Apple, Microsoft: the
  browser's push service), off until you turn it on; the old
  "Notifications" switch now only asks for the permission. A browser
  already registered for push keeps it, with the switch on.
- Settings: "Show status dots and network badges" is two switches,
  "Show status dots" and "Show network badges". Turned off before, both
  stay off. The dot and the badge are now the same size, set the same
  way on the picture's circle. These two, "Show avatars in chats" and
  "Where dialogs open" moved from Settings, Chats to Settings,
  Appearance, in a card headed Chats.
- Rooms: follow a room without joining it, where the server offers it
  (MUC/Sub: ejabberd and servers built on it). Join room offers
  "Follow" beside "Join"; a room's menus offer "Follow without
  joining", "Unfollow" and "Leave, keep following". A followed room is
  listed with a "Following" mark, and "Join to write" joins it. Joined
  rooms on such a server are followed by themselves too, so their
  pushes reach a phone whose app is closed ("Follow rooms for push" in
  Expert settings, Experimental turns that off).
- Chats: your own /me line is shown with your name, not your address.
- Pictures you send carry a JPEG preview (PNG when the picture has
  transparency) instead of WebP, so clients like Dino 0.5 show it.
- Internal: `edition.ts` is `build-config.ts`; the unused
  `AUTH_PASSWORD`, `AUTH_MODERN` and `AUTH_SSO` build overrides are gone
  (`AUTH_SOURCES` remains).
- libtacky 1.2.13: no direct (Jingle) file offer is accepted by itself;
  the relay-only setting for calls and files (`ice_relay_only`); a call's
  security code covers every stream's key; a bookmark the server refuses
  is put back and never sent again.

## 0.8.4 — 2026-11-12

Built on libtacky 1.2.12. A patch of the 0.8 line.

- Removed: the desktop update check (it contacted the forge daily).
  Settings no longer shows "another.im {version} is available" at its
  foot; a leftover update-check.txt is deleted at the first start.
- Matrix (experimental, off unless turned on in the experimental
  settings): the device's security audit fixes from libtacky 1.2.12.
  Only your own gateway's events are read; a contact's changed master
  key ends their verified state; room keys reach every member's device
  in large rooms and stop reaching members who left; a late-decrypted
  edit can no longer rewrite someone else's message; a scheduled message
  into an encrypted Matrix chat is refused instead of sent at once.

## 0.8.3 — 2026-11-11

Built on libtacky 1.2.11. A patch of the 0.8 line.

- Delivery: the banner over an account's chat list warns for that
  account's own push registration, no longer for another account's;
  a disconnected account no longer keeps the answer at "Checking…", and
  after Disconnect its row says Disconnected and the menu offers
  Reconnect.
- Chats: switching accounts closes a search typed above the chat list.
- Reactions have the same rounded corners as the message bubble.
- Files to Telegram contacts and groups go through the gateway's own
  upload when it offers one (tackygram 0.5), and fall back to your
  server's if that fails; albums to them stay one album (from libtacky
  1.2.11).
- Downloads a server answers "too busy" (429 or 503) are tried again
  after the wait it asks for; contacts' avatars published as links load
  four at a time and fall back to the picture stored beside them (from
  libtacky 1.2.11).
- Privacy: a picture's thumbnail in an encrypted message is never asked
  from the sender's server in the clear; the app draws it from the file
  (from libtacky 1.2.11).
- Sign-in: a server reached under a certificate exception that asks for
  a weak password hash (under 4096 SCRAM rounds) is refused (from
  libtacky 1.2.11).
- Backups made by 0.8.1 or earlier that held a message stamped at time
  zero restore again (from libtacky 1.2.11).
- From libtacky 1.2.10: reactions on posts are shown only when the
  server vouches for who left them; joining a contact's address as a
  room says "This is a contact, not a group chat"; a contact's mood or
  location removed while you were away is cleared; files sent through
  Prosody's proxy finish; an album's caption follows every file.

## 0.8.2 — 2026-11-11

Built on libtacky 1.2.9. A patch of the 0.8 line.

- Files: "Never send files unencrypted" (Settings, Privacy), on by
  default. Every file you send is stored encrypted on the server, in
  chats without OMEMO and in groups too. Without OMEMO the key travels
  in the message, so the file is encrypted at rest on the server, not
  hidden from whoever runs it. Older and web clients may show a link
  they cannot open; Telegram contacts need tackygram 0.4.3 or later.
- Files: "If the upload fails, send directly" (Settings, Data and
  storage), on by default. A file your server will not take goes
  straight to the contact's device when one is online; off, the app
  asks first. Never in groups or to Telegram or Matrix contacts.
- Forwarding an encrypted file into a chat without OMEMO says the server
  can read the file's key.
- Secret chats: a secret chat shows only its own messages, no longer the
  contact's older encrypted history; it is listed among the newest from
  the moment it starts; a start nobody answers ends after a minute with
  "Romeo did not answer" (or "could not be reached") instead of waiting
  for good.
- Messages: "Delete for everyone" and an edit that did not go say so
  ("Message not deleted: …", "Edit not sent: …"), and an edit the
  other side refused is put back (#99).
- Rooms: the People button shows how many are in while the members pane
  is closed.
- Tags: the chats a tag lists by hand are chips under a caption, and
  ticking chats no longer scrolls the picker back to the top.
- Words: settings subtitles, dialogs and notes say one short thing or
  nothing; menu entries keep the ellipsis only where a dialog asks for
  more ("Details", "Find people", "View log").
- Settings: the version information is three lines, then the log, then
  Experimental; the Privacy page's first section has its title.

## 0.8.1 — 2026-11-11

Built on libtacky 1.2.8. A patch of the 0.8 line.

- Rooms: an invitation to a members-only room that came while you were
  away no longer shows the room as a contact ("Not available") whose
  messages bounce; a chat an earlier build filed that way is put back
  as the room's after the first catch-up (from libtacky 1.2.8). On
  Android the notice for a room's invitation opens the room and goes
  away once the room is read.
- Invitations: one invitation instead of two. The app makes the person
  a member where it can and sends a direct invitation (XEP-0249), which
  now carries a fallback text for clients that do not know it; where
  membership cannot be granted it invites through the room instead. An
  invitation in a chat is a card with Join and Decline, also after a
  restart or a catch-up.
- /me: "/me waves" is drawn as an action ("* Olga waves") in the chat,
  the chat list, replies and notices (XEP-0245).
- Chats: the line for encrypted messages this device cannot read is one
  short centred line again: "2 messages could not be decrypted" when all
  of them failed, else "N encrypted messages can't be read on this
  device"; the split by reason is in the sheet a tap opens, which no
  longer says "not for this device" when every message was encrypted
  for it and failed.
- Stickers: "Save sticker" and "Add sticker from link" put a PNG or JPEG
  into your pack as a still WebP of at most 512 px, as adding a file
  already did, so the Telegram gateway sends it as a sticker. A GIF or
  WebP goes in as it is.
- Privacy: "Keep metadata for legacy clients" is off unless you turn it
  on, so a file sent under the older OMEMO 0.3 no longer carries its
  name, size and type in the clear (from libtacky 1.2.8). A choice you
  made before is kept.
- Rooms: the read eye on a message one occupant read names that reader,
  as it does for two or more.
- Android: a long press on a chat row or the account row keeps its menu
  open until the finger lifts; on Android 16 with a longer touch-and-hold
  delay it flashed and closed (#98).
- Reactions: custom reactions, any emoji. The reaction bar on a
  message's menu ends with a new "+" button ("Add reaction") that opens
  an emoji picker: search in your language or English, a skin tone it
  remembers, the emoji you picked there last, and Unicode's groups.
- Contacts: online shows the same green for every contact, a Telegram
  contact's or an XMPP contact's.

## 0.8.0 — 2026-11-10

Built on libtacky 1.2.7. It sums up 0.8.0-beta1 to rc10; the entries
below keep the detail.

- Chat list: tags as tabs over the list (People, Groups, Channels, Bots
  and your own), pinned chats in your own order (Ctrl-drag on a
  desktop, synced), a swipe to close a chat, search behind its button.
- Rooms: New private group (OMEMO, members only) and New public channel
  from the pencil; Room settings and the room's picture for an owner;
  invitations as XEP-0249 direct ones; a destroyed room says so.
- Secret chats: one "Start secret chat" for OTR with SMP, Telegram-style
  MTProto between two another.im apps, and a Telegram contact's own.
- Encryption: "OMEMO keys", a list with each key's own trust; "Only
  devices with modern encryption" per chat; files from Kaidan open.
- Messages: reactions as one pill on the meta line; a send that missed
  someone says who; Clear history and Delete locally act on this
  device alone, kept apart from Delete.
- Calls: add video to an audio call, share the screen on Linux and the
  web, Bluetooth headsets and the system's call screen on Android.
- Auto-download only from mutual contacts, pictures and stickers alike.
- Settings regrouped (Data and storage holds Encryption; Privacy has a
  History card); dialogs open beside the chat or as popups; Change
  password…; Disconnect per account replaces the offline mode.
- Android: lock and unlock keep the connection; lighter reconnects;
  notices with Reply and Mark read, gone once read elsewhere.
- Desktop: native notices with Reply on Windows and macOS, less CPU at
  idle on Linux, a daily update check.
- From libtacky 1.2: a catch-up that loses nothing and fetches only what
  was missed; a stable id for every message; call invites, timers and
  retractions inside OMEMO 2; Jingle file transfer with Dino and
  Conversations; SQLCipher 4.20 and LibreSSL 4.4; interop fixes with
  Prosody, ejabberd, MongooseIM, Conversations, Dino, Gajim and Kaidan.

### Since 0.8.0-rc10

- A room that refuses your nickname itself (too long, not allowed)
  offers "Change my nickname…" beside Try again, as for a nickname in
  use; the room's own words stay the reason.
- A room's owner sets, changes or removes the room's picture from Room
  details: tap the picture, or the chip under it (XEP-0486). Everyone
  else sees the picture as before and is offered none of it.
- A link in a message ends where its words do: a blank that only looks
  like a space (a Hangul filler, the Braille blank) no longer runs the
  address on into the words after it, which opened a wrong page.
- A file downloaded before shows Save, not Download, after a restart or
  when its chat is opened again: its bytes were kept, only the card
  forgot.
- Settings on a phone: a choice's segments wrap between words and never
  break one ("Largest image fetched" read "Unlimite d").
- Delete locally is the last item of a message's menu, past a divider,
  and the last button of the selection bar, away from Delete (for
  everyone), so the one is not taken for the other.
- OMEMO keys in a narrow column or on a phone: each key's trust word sits
  on its name's line, the key under both, so a key low in the column
  shows its trust; a trust menu near the window's bottom edge opens
  above its button instead of over it.
- Auto-download comes from mutual contacts only (each of you sees the
  other's status), pictures and stickers alike, as libtacky 1.2.5 has
  it; both settings say so.
- Files Kaidan sends encrypted (XEP-0448 with AES-CBC) open on a tap,
  and pictures from mutual contacts come by themselves as any others
  do, libtacky 1.2.5 fetching and checking them; their key never goes
  into a log or, when forwarded, into a chat that is not encrypted. A
  file shared with encryption this app cannot open says "Encrypted in a
  way this app cannot open" and offers no Download.
- Your devices: while none of your other devices is marked Verified, a
  line says that encryption settings and key trust sync only with a
  Verified one.
- Group calls in the browser: the others are heard (each one's sound
  was received but never played).
- A message a room moderator removed reads "Removed by {nick}" and the
  reason when there is one, not "Message retracted".
- Settings: Encryption moved to Data and storage; "Privacy and
  security" is now Privacy, with a History card (Preserve complete
  history, Keep history on the server, Let the server delete retracted
  messages).
- Linux: a two-finger pinch on a touchscreen no longer zooms the whole
  app (#96).
- Rooms: Accept on an invitation, and an xmpp:?join link, open the
  room, not a chat with the room's address; Decline answers the
  invitation the way it came and leaves no unread row; invitations go
  as XEP-0249 direct invitations, and also through the room where only
  the room can let the person in; Ban, Grant membership, Revoke
  membership and Mention name the member's bare address.
- Android: while the phone is locked the app asks the backend nothing
  that needs the unlocked messages, and on unlock it says again which
  chat is open, so no request fails behind the lock.
- In the browser: a microphone that never opens ends a call or a voice
  note with "The microphone did not open in time." instead of hanging.
- From libtacky 1.2.5: SQLCipher 4.20 and LibreSSL 4.4; Kaidan's
  AES-CBC files; a key's trust taken back synced to your other devices;
  Jingle file transfer with Dino and Conversations; preview thumbnails
  on file shares; View XML of your own sent message shows what was sent.
- From libtacky 1.2.6 and 1.2.7: a room invite's row, preview, notice
  and XML view never show the room's password, and an invite is never
  filed as a chat with the room's address (a store an earlier build
  left so is tidied once); a ban or a membership change names the
  member's bare address; an invite a room relays from someone known
  only by nick is shown to accept or decline instead of dropped; a
  group call invite that came unencrypted is answered unencrypted; a
  moderator's removal keeps who and why after a reload; a destroyed
  room is marked at once, not after a restart (#95); a hang-up reaches
  the other side even when the audio device is slow to close.

## 0.8.0-rc10 — 2026-11-09

Built on libtacky 1.2.4.

- Reactions sit on the message's meta line, beside the time and the
  ticks, as one small pill: one kind shows its emoji and count; two or
  more fold into the most given and "+N", a tap opening the whole list.
- New private group… and New public channel… in the pencil's menu, and
  the phone's Write button now opens that menu: a private group takes a
  name and members and is OMEMO encrypted, members only; a public
  channel takes a name, an address and a description and can be found
  in the directory. Both use MucSub where the server has it. The pencil
  is titled "New chat, group or channel" (was "New chat").
- Forward has a tilted paper plane icon.
- A room made by typing a new address into Join room is unlocked at
  once (an instant room), so others can enter it.
- Notifications: with the window in front, a message in another chat
  is notified too; the chat on screen stays quiet with its soft sound.
- Privacy: "Let the server delete retracted messages", per account, on
  by default: off, nothing about a retraction in an OMEMO 2 chat leaves
  the encryption and the server keeps the encrypted original.
- From libtacky 1.2.4: calls with peers that do not multiplex RTCP;
  retractions sealed in OMEMO 2 (the server's hint kept clear when
  allowed); a sealed group-call invite carries the OMEMO fallback body;
  a room's notification setting also written as XEP-0492's fallback for
  other clients; stored messages name the OMEMO version they used;
  "mark as unread" in the library, not yet in the app.

## 0.8.0-rc9 — 2026-11-08

Built on libtacky 1.2.3.

- Chat list: on a desktop, pinned chats can be put in another order by
  holding Ctrl (Cmd on a Mac) and dragging a pinned chat up or down
  among the pinned ones; a line shows where it will land, Esc calls it
  off. The new order is synced to your other devices as pins are.
- Safety (the pre-0.8.0 review): on Linux a drag that starts in the
  app's own window is no file drop, and no drop reads your keys or the
  app's own files; Open no longer hands a received Tcl, Lua, AutoHotkey
  or AutoIt script or a Windows provisioning package to the system; a
  call's video is read only from the app's own frame streams; Android
  passes the lock's kind to the page quoted.
- Speed: a download or upload in progress redraws only its own row, at
  most ten times a second; a reader paged back keeps their rows and
  place through a reconnect or catch-up; strangers' notices and the
  avatar cache are bounded; the connection bubble's clock sleeps while
  nothing it says can change; link cards and reply swipes no longer
  redraw the whole message.
- From libtacky 1.2.3: `chatlist move` for the new pin order; a secret
  chat's pin keeps its place across devices; shared pins ("pin for
  everyone") in the library, not yet in the app.

## 0.8.0-rc8 — 2026-11-08

Built on libtacky 1.2.2.

- Auto-download: pictures and stickers download by themselves only
  from contacts. Settings, Chats' "Auto-download stickers" (Everyone,
  Contacts, Never) is now one switch, "Auto-download stickers from
  contacts", on by default; off, every sticker waits for a tap. A
  stored Everyone (or libtacky's `anyone`) becomes Contacts when the
  app starts. A room's member is not a contact for this, even one in
  your contacts, so a room's pictures and stickers, and those of its
  private messages, wait for a tap. Your own server's services count
  as contacts: the sticker catalogue (pubsub.<your server>) and the
  packs it serves show their stickers by themselves; another server's
  services, and people on your server who are not your contacts, wait
  for a tap.
- Rooms: a destroyed room says so. "This room was destroyed" under its
  name in the header and in the row menu, its name struck through in
  the list, and over the composer Remove (the bookmark removed, the
  chat closed) and, when the owner named a new room, "Go to the new
  room", in place of Join, which would make the room again. A room
  found gone at sign-in says so too, and is not made again.
- Chats: clicking the chat that is already open no longer reloads it.
- From libtacky 1.2.2: auto-download from contacts only in the library
  too (a room's occupant no contact, your server's services counted);
  a destroyed room is no longer made again empty at sign-in; a room
  joined while the link was down waits for it instead of giving up;
  the room with the newest message still catches up first; a draft
  holding a character XML cannot carry is published without it.

## 0.8.0-rc7 — 2026-11-08

Built on libtacky 1.2.1.

- Encryption: "Only devices with modern encryption", a switch on a
  room's details and a contact's info while the chat is encrypted with
  OMEMO: on, messages go only to devices with OMEMO 2; off, the chat
  speaks both as before.
- Privacy: "Keep metadata for legacy clients", on by default: devices
  with only the old OMEMO get a file's name, size and type unencrypted;
  off, files arrive unnamed there.
- My profile: "Who sees my profile", one choice of Contacts only,
  Picture and nickname public, or Everyone, in place of the profile
  editor's "Who can see this" (Contacts, Everyone).
- Profile picture: made small enough to publish (libtacky 1.2.1 refuses
  one over 72 KiB); "The picture is too large to publish" when it
  cannot fit.
- Account: "Change password…" in a new "Password on the server" card
  changes the password at the server; the Password field above it is
  now "Stored password" (#94).
- Sign-in: a refused first sign-in stays on the sign-in screen with its
  error (#89); the Provider screen's "Use this provider" comes back up
  when the fields above it fold (#90).
- Status: Extended away and Free to chat in their own colours on the
  chat list's header dot, the line under your name, a chat's header and
  a contact's info, as in Set status (#91).
- Chats: reactions sit inside the bubble as chips, one per emoji with
  its count, yours filled; a tap still adds or takes back yours.
- Chats: with messages picked, a right click on the empty space opens
  the Selected bar's actions (#93); "Clear history…" and "Delete
  locally" take messages off this device alone, after asking; a
  stranger's message dropped with messages from strangers off shows in
  the chat list with Add contact and Dismiss (#85); a code block's
  fence lines no longer show in the row's preview.
- Media viewer: Full screen over a playing video goes on from the same
  moment and the bubble's player stops, one playback (#87).
- Badges: a contact on another network has the presence dot back at
  the bottom right and the network's badge at the top left; Telegram's
  "Last seen …" is coloured by presence.
- Rooms: "You in this room" keeps a long nick inside its card; the
  inactive "Start secret chat" says "Not available".
- Settings: Expert settings' Log and Secret chats cards are one card,
  Experimental: "Telegram secret chats" (on), "Matrix E2E encryption"
  (off; arrives with libtacky 1.3), "Allow foreign E2EE in XMPP" (was
  "Allow MTProto secret chats with XMPP contacts", off).
- Linux: Copy image no longer freezes the app for seconds on a photo.
- Builds: `make <goal> XML_LOG=1` makes a test desktop build with an
  XML console log; released builds do not have it.
- From libtacky 1.2.1: a bounced message clears its failure when the
  peer's receipt comes (#20); rooms without a bookmark name take their
  disco#info name (#21); in a chat on OMEMO, call invites and answers go
  inside the OMEMO 2 envelope and meetings are refused where nothing can
  read them; the interop issue's security and correctness fixes; a
  Matrix send no longer goes twice after a catch-up, a message MongooseIM
  archives twice shows once, and bookmark writes of a room land in order.

## 0.8.0-rc6 — 2026-11-07

Built on libtacky 1.2.0-rc5; pairs with tackygram 0.4.0-rc3.

- Sign-up: after the server refuses an account ("already exists", too
  soon after another), Create account asks for a fresh form and sends
  the name and password with it, instead of the spent one that answered
  "The CAPTCHA verification has failed" from then on.
- Sign-up: a name with capitals no longer leaves the screen on
  "Connecting…" once the account is made; it opens as any other.
- Media viewer: the Share button (Android only) is now Forward… on
  every platform; it opens the forward picker for the message the
  picture, video or sound came in, and closes the viewer. Share stays
  in the message's menu.
- Badges: a contact on another network shows only the network's badge
  on their picture, no presence dot beside it, in the Forward and New
  chat picker, the Contacts window and a room's members too, as the
  chat list already did.
- Badges: Telegram's paper plane fills more of its badge, as heavy as
  the presence dot next to it.
- Android: sharing to another.im from another app's Share menu brings
  up "Share to…" again when the phone was locked since the app was last
  open; the app reloads at that unlock, and the share went with the old
  page, so the app just opened.
- Push (Android): a chat read or answered on another device now takes
  its notice off a phone whose app is frozen or closed, with a server
  that sends the read push (anotherim-server's mod_apush); such a push
  never makes a sound, a notice or a connection, even one that cannot
  be opened.
- Push (Android): a new push token or distributor address that came
  while the app was closed and could not be sent to the server at once
  (no network yet after a reboot, the phone's store locked) is tried
  again later instead of waiting for the app to be opened, so pushes
  keep coming.
- Push: a changed push address no longer withdraws the old registration
  before the new one is taken; a refusal left the account with none.
- Notifications (Android): with the messages locked, a chat's "N new
  messages" counts from this lock on top of what its notice showed, not
  again what an earlier lock counted ("7 new messages" for 4).
- From libtacky 1.2.0-rc5: catch-up no longer loses messages under
  clock skew, dropped connections and trimmed archives; a short absence
  fetches about the missed rows instead of megabytes (bounded peeks, no
  room history replay); the open chat draws its stored rows at once
  after an unlock instead of "Loading"; a room read on another device
  while the phone was locked is told read; Matrix sessions run on
  vodozemac 0.11.2.

## 0.8.0-rc5 — 2026-11-06

Built on libtacky 1.2.0-rc4; pairs with tackygram 0.4.0-rc3.

- Addresses: an address typed with capitals is the same account or
  chat as its lowercase spelling (RFC 7622); nothing in the app
  depends on the case any more.
- Rooms: after you change your nick in a room on one device, your
  other devices show those messages as yours, not as another member's,
  unread, and take the new nick too.
- Messages: the app keys messages by libtacky's message id, not the
  stamp; edits, reactions, replies and read marks no longer chase a
  message whose stamp moved.
- Chats: switching chats no longer reads the new chat up to the newest
  message of the one left.
- Chats: a forwarded message's "Forwarded from" line goes back to the
  original, your own forwards included, and never leaves an empty pane
  under the composer.
- Status: an away or extended away you set stays yellow or red in the
  chat with yourself, and the chat list's header asks for your status
  again each time the account connects instead of staying on a green
  "Online".
- Notifications: a picture, video, file, sticker or voice message
  without a caption says so ("Picture", "Voice message"...) instead of
  arriving with no text, on Android's background notices too.
- Android: the backend starts at the top of the window's creation, on
  its own thread, while the app and the page load; the first answer
  comes some 250 ms sooner on the emulator.
- Android: a store split by the fingerprint opens again on a phone
  whose system gives the app no temporary directory (the backend's
  temporary files go to the app's cache); a start can be timed with
  `adb shell setprop debug.anotherim.trace 1` (docs/android.md).
- From libtacky 1.2.0-rc4: addresses are normalised to lowercase, and
  accounts and chats stored with capitals are migrated once, duplicate
  chats merged; every message carries a stable id; interop fixes for
  the stream-error loop, Bind 2 features and roster versioning,
  unregister, SASL2 channel-binding rules, the vCard echo, the forward
  namespace, empty uploads, forged stanza-ids, stream limits and the
  happy-eyeballs/IAP settings; your own nick change reaches your other
  devices; a forward of a forward keeps the original's sender; a
  forwarded picture opens; a status you set is kept while the device is
  locked; a pinned certificate holds after a restart.

## 0.8.0-rc4 — 2026-11-05

Built on libtacky 1.2.0-rc3; pairs with tackygram 0.4.0-rc3.

- Chats: locking the device while typing tells the contact you
  paused; Telegram contacts no longer see typing for minutes.
- Chat list: no network mark on a gateway contact's picture until the
  gateway's network is known; the plain bridge glyph no longer shows
  at a start before the account connects.
- Settings: an "Ignore for 7 days" certificate exception is bound to
  the certificate shown; another certificate on that host asks again
  (libtacky 1.2.0-rc3).
- From libtacky 1.2.0-rc3: at a catch-up the newest messages draw
  within one archive answer, then history fills in behind; calls from
  strangers can be dropped before any answer (calls_from_strangers);
  a disappearing-message timer travels inside the OMEMO 2 envelope;
  no link-preview page is fetched for a send that cannot carry it,
  OMEMO 0.3 above all.

## 0.8.0-rc3 — 2026-11-05

Built on libtacky 1.2.0-rc2; pairs with tackygram 0.4.0-rc2.

- Chats: a picture with a caption fills the bubble again; the rc2
  change for #77 is reverted.
- Chat list: the filter and sort button and the folder button are
  gone; tags do the filtering: the People, Groups, Channels and Bots
  tags, and a tag's "Offline contacts" switch to leave them out
  (kept on this device for now, not synced).
  "Show tags" and "Sort by name" live in the account row's right-click
  menu.
- Chat list: one ring, a pixel thinner and a shade lighter, on the
  status dot and the network badge.
- Account menu: a left click holds Set status… through Service
  discovery, and Change account only with several accounts; a right
  click (or a long press) holds the account switcher, XML console,
  Disconnect and Log out…; Set status offers Offline.
- Desktop: typing no longer repaints the whole window on Linux (the
  message field is contained, the chat wallpaper is one raster tile).
- Desktop: where WebKit draws with GL and typing still costs much,
  try GTK_OVERLAY_SCROLLING=0 or ANOTHERIM_WEBKIT_DAMAGE=1.
- Android: a room's "N new messages" count starts again once the
  room is read here or on another device; your own room messages
  written on another device no longer count as new.

## 0.8.0-rc2 — 2026-11-04

Built on libtacky 1.2.0-rc2; pairs with tackygram 0.4.0-rc2.

- Chats: the padlock menu of a chat that is not end-to-end encrypted
  is one line, "Not end-to-end encrypted", and the secret chats to
  start: "Start secret chat…" with a Telegram contact, OTR or MTProto
  with an XMPP contact by what their client announces.
- Chats: replies, mentions and room names are drawn in the theme's
  palette again.
- Chats: a picture with a long caption is as wide as its caption
  (#77).
- Chats: Ctrl+C and Ctrl+F work on messages picked by a drag as on
  those picked with Select (#75, #76).
- Rooms: every device of your account in a room is marked "(you)",
  not only the one under this device's nick (#78).
- Rooms: a message that went to the other members but could not be
  encrypted to some no longer shows the "Not sent" banner; the row
  says "Not delivered to …" with their names, and the banner is kept
  for a send that was stopped.
- Calls: on Android a connected Bluetooth headset takes the call
  (#79).
- Android: contacts' pictures stay in place across the lock's reload.
- Settings: Expert settings has "Allow MTProto secret chats with XMPP
  contacts" (off by default).
- Settings: the Read receipts switch flips at once (#74); five
  presence states have five dots (#73); Message on a stranger's
  contact card opens their chat (#72).

## 0.8.0-rc1 — 2026-11-04

Built on libtacky 1.2.0-rc1; pairs with tackygram 0.4.0-rc1. The
first release candidate of 0.8.

- Chats: a secret chat shows a plain lock coloured by its protocol
  (green for OTR, blue for Telegram, Element's green for Matrix); the
  paper-plane lock is gone.
- Chats: the chat list's search row is hidden until the search button
  brings it out, or Ctrl+F outside a chat (Ctrl+F in a chat still
  searches the chat).
- Rooms: an owner has "Room settings…" in the room menu and a Room
  settings card in the room's details: name, description, members
  only, listed publicly, keep when empty, most people at once,
  moderated, who sees real addresses, anyone can invite, anyone can
  change the subject, keep message history, and the rest of the
  room's form under More settings.
- Settings: an "Expert settings" page holds the version information
  (with Copy all) and the log; "Advanced" is gone. The database
  encryption note is gone from Settings.

## 0.8.0-beta5 — 2026-11-04

Built on libtacky 1.2.0-beta5; pairs with tackygram 0.4.0-beta4.

- Chats: a chat row swiped to the left by touch closes the chat (a
  room you are in asks first; Saved messages stays), on every platform
  with a touchscreen.
- Chats: the search's cross is always there while the search is out,
  not only while the field has the focus; it empties and puts away the
  search.
- Tags: folders by kind: the tag editor's Show offers People, Groups,
  Channels and Bots where it offered "Private"; People no longer shows
  bots, and a Telegram channel is told from a group by the gateway's
  mark (#84).
- Android: the back gesture closes the search before it leaves the
  app.

## 0.8.0-beta4 — 2026-11-04

Built on libtacky 1.2.0-beta4; pairs with tackygram 0.4.0-beta3.

- Chats: reactions are one small pill under the bubble with a count
  past one reactor; a disappearing message's timer is a pie after the
  time, and the chat header says "⏱ 1d" under the name (Signal's look).
- Chats: a contact on Telegram or another network wears the network's
  badge where the status dot sits, instead of the dot; one setting,
  "Show status dots and network badges", rules both (it replaces "Show
  status dots" and "Show network badges").
- Chats: the chat list has a tags button (a folder) before the sort
  button, putting the tag bar out or away.
- Chats: a notice never names a chat "jid (jid)".
- Calls: the Camera button in an audio call adds video, on every
  platform; the peer accepts or refuses with a quiet word (Telegram
  contacts cannot receive video).
- Calls: Share screen on the Linux desktop and the web (Android, Windows
  and Mac later).
- Android: tapping a room's notification opens the room: a tap that
  starts the app, a room named with capitals and the lock's reopen no
  longer lose it.
- Linux: the call window moves on a touch drag.

## 0.8.0-beta3 — 2026-11-03

Built on libtacky 1.2.0-beta3; pairs with tackygram 0.4.0-beta2.

- Android: the phone's lock and unlock keep the connection: no
  reconnect, contacts stay online, and a message sent right after the
  unlock goes at once (libtacky).
- Android: the network word is decided only once Android says whether
  the app may use the new network, so no more online-then-offline
  flap; one network watcher (the page's is off on Android).
- Android: a room read on another device withdraws the phone's notice
  for that room (libtacky's call tier hears XEP-0490).
- Android: reconnects are far lighter: 3 IQs before the presence, no
  duplicate disco requests, refused OMEMO bundles not fetched again for
  a week (libtacky).
- All platforms: contacts keep their last known presence, dimmed,
  until fresh presence arrives after a reconnect.
- All platforms: a dead link is found sooner (a stream-management probe
  is answered only by bytes read after it), and the offline wait
  redials after 5, 10 and 20 s (libtacky).

## 0.8.0-beta2 — 2026-11-03

Built on libtacky 1.2.0-beta2; pairs with tackygram 0.4.0-beta2 (the next
tackygram fetches stickers from any server).

- Settings: the categories are Accounts (was "Accounts & connection"),
  Appearance, Chats, Calls, Notifications, Data and storage (was "Media
  and storage": the cards Network, Storage and Backup), Privacy and
  security (with an Encryption card for the database and attachments)
  and Advanced (the Log card); the "Database" card is gone. Link
  previews is one switch instead of "Never", "Show received" and "Send
  and show" (on = the old "Send and show"; "Show received" reads as on).
  "Use tags" in Appearance hides the tags tabs.
- Chat list and chat: no Tags button in the chat list header (a first
  tag comes from the All chats tab's menu, New tag…); "Stickers…" is now
  "Stickers"; "No end-to-end encryption" is now "Not encrypted"; a second
  click on the chat header puts the contact info away; the account row
  hovers as the chat header does, with its popover; the details pane is
  the theme's surface; a refused notice reply goes back into the chat's
  message field; notices show WebP chat pictures (macOS, Windows); a
  video call's last frames are freed.
- Linux: no freezes while the notification service or the push
  distributor is slow; another app's notification no longer opens a
  chat or answers a call after that service restarts; --background
  keeps a running app hidden; the window is opaque where nothing is
  drawn transparent (ANOTHERIM_OPAQUE=1 keeps it so); no header blink;
  no wakeups every second in the push start and sign-in.
- Windows: opening a link or a file no longer freezes the window; a
  manual upgrade keeps "Start with Windows"; another app's xmpp: handler
  is respected; the taskbar badge is a red disc; --profile instances keep
  their own notifications; Windows Hello no longer slows each unlock; the
  backend's C errors reach the log.
- macOS: the shell log stays near a megabyte while running.
- Android: a reply typed into a notice is kept until sent ("Sending: …");
  a call ringing while the app is closed can be answered or declined
  from the notice; notices and share targets come back after a screen
  on without a lock; "Stay connected" no longer wakes the phone four
  times a second; a share naming an unknown chat opens the chat picker.

## 0.8.0-beta1 — 2026-11-03

Built on libtacky 1.2.0-beta2; pairs with tackygram 0.4.0-beta1. A beta:
anything may happen.

- Tags: the chat list's tags as tabs over the list, as Telegram's
  folders (New tag…, Edit tag…, Delete tag…).
- One "Start secret chat" button: OTR with SMP for XMPP contacts, a
  Telegram-style secret chat with perfect forward secrecy (MTProto,
  experimental) between two another.im apps, a Telegram contact's own
  secret chat. A right click or long press lists every kind; the ones
  the contact cannot take are greyed, with the reason.
- Dialogs can open beside the chat: Settings › Chats › "Where dialogs
  open" (Auto, Popups, Beside the chat).
- Settings: "Media and storage" replaces "Data and storage"; database
  encryption can be turned off (after a question), and attachment
  encryption goes off with it.
- "OMEMO keys" replaces Encryption information: a list of keys, each
  with its own trust.
- Polls speak urn:fluux:poll:0; an open poll says when it ends.
- The app-wide offline mode is gone: Disconnect an account instead.
- Faster start, catch-up and long chat lists; smaller downloads.
- Linux Flatpak: drag and drop works again after the first drop.
- Linking Telegram no longer ends in "Cancelled." (#71).
- An album from the desktop in a chat with disappearing messages no
  longer arrives as its caption alone.
- The fixes of the 2026-11-02 review.
- Shell fixes of the 2026-11-02 shell review, per platform:
  - Linux: a push that wakes the closed app keeps its notice until it is
    read and opens that chat on a click, with no hidden window or
    connection per push; an incoming call has its own notice with Answer
    and Decline; notices and second launches bring the window to the
    front on Wayland; the AppImage runs on Wayland itself; the tray icon
    follows a light or dark panel; "Start with the system" works from the
    AppImage, a package and the Flatpak; the Flatpak saves to any folder
    and stays connected without a tray; no screen blanking in a call; a
    wake reconnects at once; less work at idle and full screen.
  - Windows: one notification per chat with a Reply box, gone once the
    chat is read anywhere; "Start with the system", `xmpp:` links, the
    window's place kept, a taskbar flash, a log in
    %LOCALAPPDATA%\another.im\logs and a box for a missing WebView2; the
    installer's last page has "Start with Windows" and "Launch another.im
    now" (was "Run another.im"). Not run on Windows yet.
  - macOS: the system's own notices, one per chat, with Reply and Mark
    read; the Touch ID of a wake also opens the messages; a call comes to
    the front and the Dock bounces; `xmpp:` links, a Dock click brings the
    window back, a menu bar in your language with Settings… and New
    Window, "Start with the system", the window's place and theme kept, a
    shell log; a sleep waits up to two seconds for the messages to close.
  - Android: chat notices with Reply and Mark read, conversation
    shortcuts, direct share and Android Auto; calls go through the
    system's Telecom (headset, car and watch buttons; a mobile call holds
    ours); Stay connected comes back after a reboot or an update; a
    sealed push shows its summary at once; shared files reach the app
    without a round trip through the page; an update screen for a WebView
    older than 80; predictive back on the chat list.
  - Desktop: a daily update check; the foot of Settings then says
    "another.im X is available" with Open (a distribution's package says
    to update it with the system's package manager). Nothing downloads by
    itself.
- Tauri 2.12, Rust 1.99, libtacky 1.2.0-beta2.

### In detail

- Settings › Chats: "Where dialogs open" — Auto, Popups or Beside the
  chat — replaces the switch "Conversation details beside the chat"
  (not in the Android app, which is always Auto). Auto keeps contact
  info, a room's members and the XML console beside the chat wherever
  they fit, as before, and puts the other companion windows there on a
  window 1100 px wide or more; Popups keeps them all over the chat;
  Beside the chat puts them there wherever they fit. A phone always
  shows them over the chat, and a window resized moves them between
  the two. On an Android tablet the XML console now docks beside the
  chat too, as on a desktop.
- Settings: "Data and storage" is now "Media and storage", in two
  parts. Attachments: auto-download from contacts, the largest image,
  "Auto-download on mobile data" (Android, off by default: on mobile
  data or a metered Wi-Fi nothing downloads by itself), send files
  directly, and last the cache limit (now with Unlimited) and Clear
  cache. Database: database encryption, "Attachments encryption" (on by
  default; it replaces "Keep attachments decrypted on disk", the other
  way round), the log file and backup.
- Settings: Advanced is gone. The version is two lines at the foot of
  the settings list, "anotherim-js 0.7.20 (Linux, flatpak)" and
  "libtacky 1.1.18 (3d7e9f3a)", each copied with a tap; the app's
  certificates moved to the end of Accounts.
- Settings: the category "Accounts" is now "Accounts & connection".
- When a server's certificate is not the one you trusted before, the
  question no longer offers "Ignore for 7 days" (which would take any
  certificate that server shows for a week): only Cancel and the red
  "Trust this certificate". A certificate seen for the first time keeps it.
- OMEMO keys: "Set all keys…" asks before it changes anything, and
  leaves a key you marked Not trusted as it is unless you tick it in
  that question.
- Scheduled messages, threads, media and OMEMO keys beside the chat
  name the chat in their heading and close when another chat or account
  is opened. A window beside the chat that moves over it (or back) for
  want of room or by the setting keeps its page and what was typed.
- Encryption information is now "OMEMO keys", a key list like Gajim's:
  each key on one row with its name, number and OMEMO version (Both,
  OMEMO 0.9 or OMEMO 0.3), when it was last seen, and its fingerprint
  with every group in its own colour. The trust word at the row's end
  opens a menu: Verified (checked by you), Accepted (trusted, not
  checked) or Not trusted. Renamed: the window's title "Encryption
  information" is "OMEMO keys"; "Their devices" is "{name}'s keys";
  "Set all" (a picker) is the button "Set all keys…"; "Clear inactive
  devices" is "Remove unused keys…"; "Show {n} inactive devices" is the
  fold "Inactive keys"; "Trusted, not verified" is "Accepted". The
  three-glyph trust picker (Trust / Undecided / Don't trust) is gone.
- The per-chat OMEMO versions choice (Auto, OMEMO 2 only, Legacy only)
  and the version lines are gone from that window; a chat that was set
  to one version is put back to automatic once.
- The header's padlock swaps its two gestures: a tap (a left click) now
  opens OMEMO keys, and a right click, a long press or the context-menu
  key opens a small choice of "OMEMO" or "No encryption" (the old menu's
  "OMEMO" switch and its "Encryption information…" entry are gone from
  it). A chat that cannot be encrypted, such as one through a gateway,
  keeps the padlock as it was.
- The desktop shell is on Tauri 2.12 (wry 0.57, tao 0.37), and the build
  images' Rust is 1.99.1, the one libtacky 1.2 uses. Nothing changes for
  you.
- Linux: far less CPU while idle, reconnecting, catching up and in full
  screen. 0.7.20 had WebKit paint the whole window for any change, to
  stop the chat header blinking with old content; now only WebKit's
  compositor paints whole frames (where the stale frames came from), and
  the page goes on telling WebKit what changed in each frame.
  ANOTHERIM_WEBKIT_DAMAGE=0 (or =all) brings back 0.7.20's way, =1 WebKit's own.

- Offline mode is per account: Disconnect in the account menu; the
  app-wide switch is gone. "Offline mode" leaves the right-click account
  menu, and so do the "Offline mode" bubble with "Go online" and the
  "Offline" every account's row said while it was on; files, calls, push
  and SSO sign-in are no longer held by it. A disconnected account stays
  down until Reconnect or Set status in its menu, and its row and the
  account switcher now say "Disconnected" where they said "disabled"
  (Settings, beside Enable account, still says "disabled").
- Linking Telegram no longer ends in "Cancelled." a few seconds in (#71):
  while the Link sheet is open the app no longer asks the gateway whether
  the account is linked each time the gateway's presence moves, a question
  the gateway took for starting over. The gateway (tackygram) no longer
  takes another device's question that way either, which fixes it for
  every version of the app.
- The build image's browser toolchain is emsdk's Emscripten 6.0.13 in place
  of Debian's 3.1.69, and one Rust, 1.99.1, builds both the native parts and
  the wasm worker (it was 1.90.0 and, for the worker alone, 1.85.1). Nothing
  changes for you; the worker needed three small fixes for the newer
  Emscripten.

## 0.7.21 — 2026-11-02

Built on libtacky 1.1.21; pairs with tackygram 0.3.15.

- A message from a device whose OMEMO key changed says "Sent from a
  device whose key changed", no longer "Sent from a key you refused",
  and the chat header's lock says "a key that changed" (#69). A red
  bubble's time sits at its bottom end, on the warning's line.
- An encrypted group message goes to every member with a usable key
  instead of failing for all when one has none; a line under it says
  "Not delivered to" and who (libtacky issue 12).
- Android: a chat read or answered on another device clears its
  notifications on the phone, with no more piling-up count while the
  phone is locked.
- The chat list header's "…" ("More") is now a gear, "Settings", that
  opens Settings. "Calls" moved to the account menu, above "Contacts",
  for that account's calls; "Open new window" follows "Change account"
  (Ctrl+N still works). "Change account ›" starts with "Back" (also the
  Left arrow key).
- A room that asks a CAPTCHA before it lets you in shows it: "Verify to
  join <room>", "Verify…" over the composer, "Try again" after a wrong
  answer; your own server's says "Verify for <server>", anyone else's
  waits behind a quiet "Verification request from <address>" notice
  (#66, asxpi).
- Contact info: "Online on" is now "Devices", one line a device as in
  the chat header's popover; a device with no name of its own, such as
  a Telegram gateway, is named after the gateway or the chat.
- A linked, online Telegram gateway reads "Online" instead of "Last
  seen recently".
- Screen readers hear a message's delivery state from its tick, and
  messages, chat rows and dialogs carry stable hooks for end-to-end
  tests (#68).
- An edit sent around a bad connection no longer shows up twice in the
  message's edit history.
- libtacky 1.1.21: a reconnect no longer downloads every contact's
  known OMEMO devices again, so catching up is faster; a chat's
  messages leave in the order they were written, also behind a send
  still waiting for keys or an upload (#13).

## 0.7.20 — 2026-11-01

Built on libtacky 1.1.18; pairs with tackygram 0.3.14.

- Calls ring: the European ringing tone while your call rings out, a
  ringtone while a call comes in (desktop and web; Android rings
  through the system as before); both follow the notification Sound
  switch.
- The call window on Linux draws its own title bar in the app's theme
  instead of GTK's.
- Linux: the chat header no longer blinks between the open chat and the
  one before it on NVIDIA under Wayland; the app has WebKitGTK draw
  whole frames again (ANOTHERIM_WEBKIT_DAMAGE=1 keeps WebKit's way).
- Enter follows the platform: on a desktop Enter sends and Shift+Enter
  adds a line, on a phone or tablet the other way round. "Send with a
  double Enter" is now one switch, off by default.
- Keys: Ctrl+F (Cmd+F) searches the open chat while you type in it,
  otherwise the chat list's search opens; Ctrl+C copies picked
  messages; in the media viewer Ctrl+C copies the picture on any
  keyboard layout.
- The account menu is laid out again: Set status, My profile, Saved
  messages, Contacts, Bookmarks, Stickers, Service discovery, XML
  console, then Change account ›, Disconnect (until Reconnect or Set
  status) and Log out.
- The chat header's devices popover opens after a short delay, one line
  a device with when it was last seen; the name no longer changes
  colour on hover.
- One compact account selector in the forward / share / new-chat
  picker and in the Contacts window; New chat can start from any
  account, and its hint names contacts, rooms and chats first, gateway
  chats as an addition.
- Settings: "Read receipts" (Privacy) turns off both the markers you
  send and the eye on your messages; "Show status dots" now also covers
  the dot beside the name in the chat header and on the contact page.
- The read eye is back where 0.7.17 had it, just before the encryption
  shield.
- "Select text" is offered once a message is picked with Select, so the
  two no longer sit side by side.

## 0.7.19 — 2026-10-31

Built on libtacky 1.1.18; pairs with tackygram 0.3.14.

- The pinned-message bar shows the pinned message's text even when it
  is far above the loaded history, read from the local store and kept
  after you scroll back down; "A message further up" only for a
  message not stored here.
- The chat with yourself is never gated as a stranger: with "ask to be
  a contact first" on, you can still write to Saved messages.
- Android: when the keyboard rises while you have scrolled up, the feed
  keeps the messages you were reading in view instead of hiding them
  under the keyboard, and scrolls back when it goes.
- The chat header's call button is shown disabled while your account is
  offline or reconnecting, instead of disappearing; the "Call anyway?"
  confirmation of 0.7.18 is withdrawn.
- "Remove account" is now "Log out" (the local cache goes, the account
  stays on the server, as before).

## 0.7.18 — 2026-10-31

Built on libtacky 1.1.18; pairs with tackygram 0.3.14.

- Android: a long press on a message keeps its menu and reaction bar
  open while the finger rests and after it lifts; in 0.7.17 the
  system's own long press or tap landed on the fresh menu and closed it
  or picked an entry. The encryption shield's long press holds the same.
- Changing your name no longer removes your avatar on servers that
  convert avatars (ejabberd mod_avatar); fixed in libtacky 1.1.18.
- A call can be placed to a contact in your roster who looks offline,
  after a confirmation ("Call anyway?"); the online dot sits beside the
  contact's name in the chat header and on the contact page.
- The read eye with its count sits at the left of your bubbles; a
  chat-list preview starts after a leading quote.

## 0.7.17 — 2026-10-30

Built on libtacky 1.1.17; pairs with tackygram 0.3.13.

- A phone with a Bluetooth keyboard, or a tablet with a keyboard cover,
  gets its cursor placed again once a key is typed; a tap on a message
  row in selection mode, an occupant row or the call screen works again
  with the keyboard down.
- A gateway whose server is briefly unreachable, or that only the roster
  knows, no longer triggers key lookups for its contacts; a server marked
  unreachable is asked again after ten minutes.
- Less CPU while the app sits open: a contact typing, in the open chat
  or in a chat list row, no longer makes the whole list lay itself out
  again on every beat of the dots (half a core down to a few percent).
- Test suite: the known timing flakes fixed.

## 0.7.16 — 2026-10-30

Built on libtacky 1.1.16; pairs with tackygram 0.3.13.

- Catching up after a day offline takes a fraction of the time and CPU:
  the desktop builds now ship the optimised engine core (they linked a
  debug one since the nested backend began), the chat list no longer
  re-reads the whole archive, and the engine does far less per archived
  message.
- The XML console stays cheap while a sync runs; a long console no
  longer slows the app.
- No more OMEMO device lookups for a gateway's contacts or a server that
  is gone.
- On a phone, tapping or scrolling a chat no longer raises the keyboard.
- A long press on a message opens its menu again.

## 0.7.15 — 2026-10-30

Built on libtacky 1.1.15; pairs with tackygram 0.3.13.

- Captions stay on their picture on every device, in rooms too, and a
  changed caption no longer shows the old one's words.
- The "typing…" line no longer lingers over the status under a name.
- The account menu (a normal click on your name) lists your other
  accounts at its top, so you can switch without a right click (#62).
- Telegram: Cancel ends a QR or phone login, and the next Link asks
  again; Back is gone (#63). Telegram GIFs play in place, muted and
  looping, without a play button or file name (#65).
- A call to a Telegram contact shows Telegram's four verification emoji,
  the same the other person sees.
- No reconnect loop when many messages wait for the server (linking a
  large Telegram account, #53).
- A picture you add as a sticker, to your own pack or to a new pack made
  from files, is saved as a lossless WebP of at most 512 pixels on its
  longer side, its photo metadata left behind. If it cannot be converted,
  the picture goes up as it was. Stickers you already have stay as they are.

## 0.7.14 — 2026-10-29

Built on libtacky 1.1.14; pairs with tackygram 0.3.11.

- The read eye on your messages says how many read them: 1 in a chat
  with one person, the count in a room. Hover it (or tap it on a phone)
  to see who read it in a room. Readers come from the read markers other
  people's apps send; another.im itself sends rooms none.

## 0.7.13 — 2026-10-29

Built on libtacky 1.1.13; pairs with tackygram 0.3.11.

- File uploads no longer stall and reconnect on a busy phone uplink, and
  Retry after a cancelled upload sends the file again instead of failing
  with "file is not readable".
- A message too long for the server (over 32 KB) is offered as a text
  file, or split into parts.
- Saved messages is back in the account menu, right after My profile: it
  opens the chat with yourself, which stays an ordinary chat.
- The chat with yourself shows your status under your name again, or
  Online, Busy or Not available, and follows it as you change it.

## 0.7.12 — 2026-10-29

Built on libtacky 1.1.12; pairs with tackygram 0.3.11.

- Push: the phone stays registered for push while your messages are
  locked, a push token that changed meanwhile is registered at the next
  connection, and a message the open app already showed is never
  notified a second time. Pair it with the server's mod_apush of
  2026-10-28, which pushes a message the phone has not acknowledged
  within 5 seconds.
- Swipe a chat to the left to close it (phone). A swipe that starts on a
  message still replies to it; along the right edge it always closes.
- The picture and video viewer hides its controls after a few seconds,
  so a screenshot is seen whole; a tap brings them back.
- Statuses are shown without quotes.
- Mac: each keychain item is read once per start (3 prompts at most on
  a new build instead of a dozen), and builds signed with the local
  another.im identity keep "Always Allow" across updates; a lock.log
  records why the messages closed.

## 0.7.11 — 2026-10-28

Built on libtacky 1.1.11; pairs with tackygram 0.3.11.

- Android: unlocking the phone no longer puts a fingerprint prompt over
  messages that are reopening by themselves; the fingerprint is asked
  only at the first start and after the app was swiped away or killed.
- Mac and Windows: only the computer's sleep closes your messages, and
  Touch ID or Windows Hello is asked once at the wake; locking the
  screen, the screen saver or the display going to sleep asks nothing.
  Windows Hello's dialog comes to the front, and a passing Hello outage
  (remote desktop, a PIN reset) says "Try again" instead of offering to
  start over.
- Telegram secret chats you start no longer end at the other side's
  first message (Telegram for iOS and macOS).

## 0.7.10 — 2026-10-27

Built on libtacky 1.1.10; pairs with tackygram 0.3.10. 0.7.7, 0.7.8 and
0.7.9 were tagged without releases of their own and ship inside 0.7.10.

- Security (the final and delta reviews of 2026-10-27): on Android the
  lock closes the messages again if the phone locks while they reopen,
  asks for the fingerprint whenever a silent reopen can't be trusted, and
  keeps no copy of the key in memory after a lock; Lock now during a call
  hides your chats at once; the desktop call window drops the chats when
  the messages close and may use only its own call commands; only a room's moderators set its timer; a group
  call on a foreign server asks before you join; bot buttons are never
  drawn in rooms or under encrypted messages; a phone number asks before
  it calls; link previews never open a page while you type, nor in
  secret chats.
- Telegram: find any of your Telegram chats by name or @username without
  adding contacts (#53); Telegram contacts' profiles; a bot's buttons and
  suggested replies you can press. Use tackygram 0.3.10.
- Calls: on the desktop a call opens in its own window (resizable, full
  screen, a floating tile when minimised, Return to call; closing the
  main window keeps the call going); the call
  screen is redone with labelled buttons, the other side's whole picture,
  their mute, camera and hold shown, and plain words when a call fails;
  group calls in a room are a card with Join; on Android the earpiece
  turns the screen off, a mobile call puts ours on hold, headsets can be
  picked and the notification has Mute.
- Lock: on Android your messages close when the phone locks and reopen
  when you unlock it while the app is in Recents, like a banking app;
  after a swipe or a restart the fingerprint is asked; Lock now in
  Privacy. Messages keep arriving meanwhile, stored sealed. After the
  screen's lock, Touch ID, Windows Hello or the fingerprint is asked by
  itself as you unlock, on the Mac, Windows and Android.
- New: disappearing messages per chat, 5 minutes to 4 weeks (XEP-0466);
  when their time is up they read "Message disappeared" and keep their
  history while Preserve complete history is on. Profiles (vCards) for
  contacts and for you, one status for all your devices, Sessions in My
  profile, and a Keep history on the server switch.
- Menus: an account's settings (password and server, push, blocked
  contacts, certificates, Link a device, disable and remove) open from
  Settings, Accounts, which lists your accounts to open one or add
  another. The account menu is Set status, My profile, Contacts, then
  Service discovery and Stickers; Calls is in the "…" menu. About and the
  log are one page, Advanced. Saved messages is gone: the chat with yourself is an ordinary
  chat under your own name, opened from My profile.
- Gone or changed: custom emoji pictures are gone, nothing fetches them
  any more; animated stickers are shown still (their preview, else their
  emoji); report spam is a "Report spam" checkbox in Block… and when
  declining a stranger's request, as in Conversations.
- Fixes: readable greys and reds in Day and Night, large text on phones,
  keyboard focus inside dialogs and menus, no webview menu on a right
  click, an unread badge on the Windows taskbar (#52), files sent
  directly open at once (#47), gateway chats say "No end-to-end
  encryption" (#60); on Android a start without network no longer fails,
  and a failed start has Retry.

## 0.7.6 — 2026-10-27

Built on libtacky 1.1.6. The last release of the 0.7 line.

- Security (the review of 2026-10-27): on Android a call answered over the
  lock screen no longer leaves the app open over it, and nothing of a
  message or a saved file's name shows on the lock screen; two stores on
  one computer never share keys, outbox or push keys; a sticker pack can't
  pose as one you hold; a sign-in link to another server's websocket,
  hidden xmpp: links and mail addresses ask first; Open never hands on
  files that can run code; release builds check every Android dependency
  and the pinned libtacky.
- Settings, tidied: Chats on a page of its own, a custom accent colour,
  notifications on one card (Combine notifications, one delivery switch),
  Auto-download from contacts instead of a server list, stickers that
  download by themselves (Everyone, Contacts or Never), one Theme choice,
  and pages that show only what applies.
- Two account menus (a click: what the account does; a right-click or a
  long press: switch accounts, Settings, New window with Ctrl+N) and a "…"
  button beside search. Offline mode there stops all networking and
  withdraws push until you go online again.
- Link previews (#41): Never, Show received (the default) or Send and
  show; nothing is fetched to show a received preview.
- Forward with a comment, as in Telegram: to one chat, the forward waits
  over the message field; to several, one comment goes to all.
- Telegram: a QR code big enough to scan, with a working Back (#55, #56),
  last seen in your words and time zone (#58), search and Add contact by
  @username (#59, #61), no flood of contact requests after linking (#54).
  Use tackygram 0.3.6.
- Smaller things: the paperclip picks a file again (right-click or long
  press for Location and Contact); dice are gone and polls can't be
  started, though received ones still work; a short shield menu when many
  devices are undecided, with Remove unused devices…; on Android one
  fingerprint after unlocking the phone, not two; the read eye sits at
  the bubble's left.
- Spanish is new; Russian, Ukrainian and Estonian are translated anew;
  Finnish, Latvian and Lithuanian are gone.

## 0.7.5 — 2026-10-27

Built on libtacky 1.1.5. The same tree as 0.7.5-rc1; it sums up
everything since 0.7.1, the beta1 and rc1 pre-releases and the test
builds 0.7.2 to 0.7.4 included.

- Security (the reviews of 2026-10-25 and 2026-10-26): a foreign server
  could no longer pose as the scheduler and replace one of your keys;
  mentions no longer reveal addresses in rooms that hide them; two
  installs on one computer no longer overwrite each other's keys; no more
  missed calls just after sign-in; Android hides message text on the lock
  screen; Telegram secret chats keep their files encrypted on disk;
  linking a network can't be pointed at your own server; a stranger's name
  can't hide characters that change how it reads.
- Silent and scheduled messages: hold (or right-click) Send. Scheduled
  ones are sent by your server even when your devices are off, work for
  files and albums too, and can be sent now, edited, moved or deleted
  from the chat ("2 scheduled").
- Albums and captions as anotherim-desktop shows them; polls, contact
  cards and places drawn as cards; Telegram's service events as plain
  lines; spoilers and hidden links.
- Telegram: secret chats with real end-to-end encryption (the key stays
  on this device, a self-destruct timer, the same key picture and emoji
  as Telegram), richer contact pages and a bot's "/" commands. Gateway
  chats say plainly "No end-to-end encryption".
- Encrypted by default with a key the system keeps (keyring, Secure
  Enclave, Windows Hello, Android Keystore); no passphrase, no recovery
  key and no app lock: your messages lock with the device. Nothing gets
  deleted: a deleted message reads "Message retracted" and keeps its Edit
  history.
- Enter makes a new line (Ctrl+Enter or Send sends; Ctrl+Up replies);
  read state syncs with Conversations, Gajim and Dino; strangers show
  their address beside their chosen name; Contacts is one window with
  batch Select; Preferences have a search box; screenshot protection on
  Android and macOS; `--profile NAME` runs desktop profiles side by side;
  voice notes in Ogg Opus; six notification sounds (#40); ticks and a
  read eye; the account menu folds past three accounts (#46).
- Fixes: calls on Windows (#33), stickers (#37–#39), the media viewer
  (#29–#31), room faces (#43), contact search (#32), the people directory
  (#44, #45), a removed account (#48), Add account's password (#36), own
  direct pictures (#47); Android notifications from several chats,
  inviting to rooms, forwarding an encrypted file into a plain chat, the
  window frame under GNOME's blur and on Windows 11, Ctrl+Q in a second
  window.
- For server admins: scheduled messages in rooms need `mod_schedule` from
  anotherim-server; tackygram 0.3.5 goes with it, and run at least
  tackygram 0.3.1 (a critical fix).

## 0.7.4 — 2026-10-26

Test builds, tagged retroactively; see 0.7.5.

## 0.7.3 — 2026-10-24

Test builds, tagged retroactively; see 0.7.5.

## 0.7.2 — 2026-10-24

Test builds, tagged retroactively; see 0.7.5.

## 0.7.1 — 2026-10-23

Built on libtacky 1.1.1.

- On a phone, a long press selects a message and nothing more; a long
  press on the selected message opens its menu. Select text opens the
  words in a sheet with working handles.
- Addresses written without https://, such as t.me/x or
  web.telegram.org, are links; file names and code are not.
- Pin chat and Unpin chat in the contact page's More menu; calls in the
  chat are drawn as message bubbles are.
- Fixes: a stale "Pinned message" bar goes away; one "uses the older
  OMEMO 0.3" line per contact; the contact page's buttons fit on a narrow
  phone.

## 0.7 — 2026-10-23

Built on libtacky 1.1. It sums up 0.7.0-alpha1, beta1 and rc1 to rc3.
Versions are named without a trailing .0 from now on.

- Catching up after a sleep or a reconnect is much faster, above all on
  Linux, and an open chat no longer flickers or goes blank while it runs.
- Contacts & Bookmarks in one place: Add contact (an address, a Matrix
  ID, a Telegram @username or a phone number), Find people in your
  server's directory, roster groups, bookmarks you can manage. A Calls
  list, and a simpler New chat.
- Files go through your server unless you turn on Send files directly. A
  file the app cannot show asks to open or save; programs and installers
  are only ever saved.
- A message or file that could not be sent says why, under it, instead
  of just "Not sent".
- Replies show the picture or file they answer, forwards are marked with
  an arrow, typing no longer flickers, every room message names its
  sender. Telegram users are no longer dropped as strangers, and a
  gateway chat shows its history from the gateway.
- Stickers from your server, your own packs and Telegram sets; Contact
  info with rename in place, tap to copy and Mute; Photos and Videos
  apart in the gallery; the Enter key's three choices.
- Fixes: Windows notifications carry another.im's name and icon (#28);
  files dragged into the Flatpak are attached; the XML console follows
  night mode on Linux. Incoming messages that could not be saved are
  fetched again rather than lost.
- Before you update a server: Web Push, FCM push and Find people need
  apushd and the server modules from 2026-10-21 or later.

## 0.6.9 — 2026-10-21

Built on libtacky 1.0.7.

**Added**
- Send by double Enter, as in anotherim-tui, and now the default on the
  desktop, Android and the web: Enter starts a new line and "Enter again to
  send" shows under the field; a second Enter straight after takes that line
  back off and sends. Any other key, a tap or leaving the field cancels it,
  and Shift+Enter, Alt+Enter and Ctrl+J just add a line. "Enter key" in
  Preferences, Appearance, Chats brings back "Sends the message" with one
  Enter. The same goes for the thread pane.

**Changed**
- Find people and Transports are one: Find people has a single field for a
  name, an address or an @username, and shows what each way in found, a
  section each. Your server's people directory, where it has one; Telegram,
  where an @username becomes a contact you can open or add, or, while your
  Telegram account is not linked, one "Link Telegram account" button that
  starts linking it and searches again once it is linked; Matrix, where a
  Matrix ID becomes a chat at once; the telephone and other networks your
  server reaches. An address typed is a row straight away. Unlinking and a
  network's other commands are behind the "…" on its section.
- Service discovery sits under More beside Connection info and XML console,
  and reads as a list of your server's services in plain words (Group
  chats, File upload, Telegram transport), each a tap away; the address it
  looks at is a field you can edit, the commands come next and the
  features are folded away at the bottom.
- My profile wears a person in the account menu, as Contacts wears two,
  instead of a fingerprint.
- The shield on an encrypted message names the device that sent it on a
  second line, when you point at it or tap it: the device's name, or
  "Device" and its number, with how far you trust it; "This device" for
  what you sent from here, and "Unknown device" with the key's fingerprint
  for a key none of the devices you know holds.
- Group calls between our apps seal the setup of each person's connection
  with OMEMO, so it is tied to that person's device. Someone
  who arrives late is let in even after the person who started the call
  has left. A room's members list is no longer stale after the computer
  sleeps or the server restarts: a room the app could not pick up where it
  left off is left and joined again.

**Fixed**
- An empty message field no longer shows a light line along its bottom
  while the cursor blinks in it, at 125 % interface scale and others on
  the desktop.

## 0.6.8 — 2026-10-21

Built on libtacky 1.0.6.

**Added**
- Stickers. The sticker button beside the paperclip opens your
  sticker packs, and a tap sends one to the chat. Add a picture from a link
  or import a pack with +; your packs are on all your devices. A sticker you
  receive is drawn as its picture, without a bubble, and the chat list says
  "Sticker". "Show stickers" in Preferences, Appearance, turns them back into
  plain files.

## 0.6.7 — 2026-10-21

Built on libtacky 1.0.5.

**Added**
- Manage roster…, first on the Contacts tab: your whole roster
  under its groups, with a filter by address or name, so typing
  tg.another.im leaves your Telegram contacts. Tick contacts one by one or
  with Select all, then ask for their presence, approve, stop sharing or
  receiving presence, move them to a group or a new one, take them out of
  their groups, delete them, or unsubscribe and delete them in one go.

## 0.6.6 — 2026-10-21

Built on libtacky 1.0.5.

**Added**
- Mentions in rooms. Type @ in a room and pick someone from the list that
  opens over the field (the arrow keys and Enter or Tab, or a tap), or
  "Everyone in the room" for an @all; the message then mentions them, which
  other apps show as a mention too. A mention in a message is drawn as a
  name you can tap to see who it is, and a message that mentions you is
  tinted.
- "Every message" in a room's menu, beside "Mentions only", for a room you
  want to hear about everything in.
- Muting a room that tells you about every message asks what to silence:
  "Mentions only" (the default: messages that mention you still notify
  until the mute ends, and the room then goes back to every message) or
  "Silence everything". A room already on mentions only is silenced
  outright, and the sheet says why. The chat list shows a room on mentions
  only for a while with an @, and says until when, as it does for a mute.

**Changed**
- A room on "Mentions only" now rings when someone mentions you there, also
  while the app is closed, and the notification says "Mentioned you". The
  room's other messages still arrive without a sound, and a chat you muted
  stays quiet even for a mention. This needs a server that marks a mention
  in its push; with an older one nothing changes.
- A room's members are a compact pane beside the chat, opened with the
  room on a wide window: moderators, participants and visitors with their
  counts, each person's picture, nick, rank and address, and the people
  you blocked dimmed at the bottom under Ignored. Close it and rooms open
  without it until you bring it back with the People button, which now
  shows how many are in the room.

## 0.6.5 — 2026-10-20

Built on libtacky 1.0.4.

**Added**
- A portable Windows build beside the installer: a zip to unpack anywhere
  and start, nothing installed. It needs the WebView2 runtime Windows 10
  and 11 ship; the data stays in your profile, as the installed app's does.

**Changed**
- Your messages now open only with you there. An encrypted store is split
  in two: the accounts, which this device opens by itself so a call can
  still ring when the app starts hidden, and the messages, which open only
  with Touch ID or Windows Hello on a computer, or your fingerprint, face
  or screen lock on a phone, or your recovery key. Until then the app shows
  "Your messages are locked", and calls still reach you. An existing
  encrypted store is split the first time you unlock it after the update,
  and the app asks once for your recovery key so it opens your messages
  too.
- On Linux there is no hardware the app can keep that key in: it stays in
  the system keyring, and Preferences and the lock screen say so.
- On a phone, a notification that arrives while the app is closed shows
  the server's short summary instead of the message, since the messages
  cannot be opened without you.

## 0.6.4 — 2026-10-19

Built on libtacky 1.0.3.

**Changed**
- Finding people and looking at the server are reworked. Service discovery
  explains itself, names what each service is ("Chatrooms", "Gateway to
  Telegram", "File transfer proxy") and holds the server's commands, which
  left the account menu. Transports says what it is, shows how to find
  people on each network, and no longer offers a plain New chat on a
  gateway that says nothing about its addresses. "Find people" is in the
  account menu's More.
- The big buttons on sign-in, the welcome screen, the app lock and the
  encryption offer have square corners, like the fields above them.
- New sounds in the desktop app: a gentle two-note chime with a
  notification, and a quieter soft pop when a message arrives in the chat
  you have open (that one plays nothing in a muted chat, nor for messages
  catching up after a reconnect). Both follow Settings, Notifications,
  Sound.
- A burst of messages in one chat rings once. The server now sends one
  push at once and one more after twenty seconds with the new count; that
  second one updates the notification quietly instead of ringing again.

**Added**
- Add a Telegram contact by @username: "Add a contact on Telegram…" on the
  Transports card and in Find people, once the account is linked. The
  gateway says what to type and answers with the address; Open chat or Add
  to my contacts.
- Find people searches the server's people directory when it has one, and
  says plainly when it has none.
- Matrix people and rooms, through the server's Matrix gateway: "Add a
  contact on Matrix…" takes @name:matrix.org and opens the chat (or adds
  the contact), and #room:matrix.org joins the room. The same works typed
  into New chat. The old New chat button on the Matrix card led nowhere.

**Fixed**
- A typing-pause notice that fired after the backend had stopped (quit,
  lock) is dropped instead of raising an error.
- Several devices of one app no longer look alike in a contact's device
  list: each shows the few characters of its own address after the app's
  name.
- Calling someone on a new device whose encryption key you have not
  verified ends at once with a message saying so, instead of failing on
  their side.
- A call whose network path breaks tries to reconnect instead of
  dropping.
- The first messages from some other apps (those built on QXmpp 1.16.0
  or older) to an account that was offline are no longer lost.

## 0.6.3 — 2026-10-19

Built on libtacky 1.0.2.

**Changed**
- The app icon is the plain one: a flat slate circle with the white
  figure, on the desktop, in the Flatpak, on Windows, on Android and on the
  web.
- Signing in: the second choice is now "Custom server", with "Enter server
  address here…" in its field. Host, port, STARTTLS or direct TLS and the
  WebSocket address are folded under Advanced settings; they open by
  themselves when one of them is already set.
- Connection info is one page, without tabs. Whether messages reach this
  device while the app is closed, with its Fix…, is now under Settings,
  Notifications.

**Added**
- While you scroll a chat, a date floats at the top saying which day you
  are looking at, as in Telegram. It hides when a day heading is in view,
  and fades a moment after the scrolling stops.

## 0.6.2 — 2026-10-18

Built on libtacky 1.0.2.

**Fixed**
- macOS: the app no longer freezes for good after the Mac wakes from
  sleep. Showing a notification could wait on itself when the next one
  came right behind it, as everything missed during the sleep does, and
  only Force Quit got the window back.
- Waking up or reconnecting no longer downloads days of old messages. An
  encrypted message still waiting for the contact's keys made every
  connect read your whole message history since it was written again: a
  week of it, 36 MB, after five minutes asleep. Now only what is new comes.
- An encrypted message that cannot get the contact's keys (a contact
  behind a gateway such as a Telegram bridge that has none) no longer
  waits for ever. After a few reconnects it shows as not sent, with Retry
  and Send without encryption. Turning encryption off for the chat marks
  such waiting messages not sent at once.

## 0.6.1 — 2026-10-18

Built on libtacky 1.0.1.

**Added**
- The web version signs in on the provider's page too, as the desktop and
  Android apps do: Continue on the provider opens its page in a small
  window, and you come back signed in. If the browser blocks the window, it
  says so and offers the password.
- Android: another.im is in the Share menu of other apps. Share a link, some
  text, a photo, a video or any files, one or many, pick the chat, and it
  opens with the files ready to go and the text in the field; nothing is
  sent until you send it. Cancel drops the share.

**Changed**
- Esc closes the open chat and leaves the empty pane of the start screen.
  Whatever is open over the chat goes first: a menu, a dialog, a window
  such as Settings, the search bar, a thread, a reply or an edit in the
  field. What you typed stays in the field for when you come back (#25).
- In the media viewer a click or a tap on the dark space around the
  picture closes it, as in Telegram. Only a narrow strip at each side,
  where the arrow is, goes to the previous or next item, and closes too
  when there is nothing more that way. A click on the picture itself and
  a drag that ends off it do not close.

**Fixed**
- Linux: on a Wayland session with an NVIDIA graphics driver the desktop
  app starts again; it died at once with a Wayland protocol error. It now
  turns NVIDIA's explicit sync off for itself there (unless you set
  __NV_DISABLE_EXPLICIT_SYNC yourself).
- A device you sign in on later now gets your chat pins, drafts, pinned
  messages, mutes and the other settings your devices share: your other
  devices seal them again for it once it is there (and, if you verify
  your devices, once you have verified it). Before, it got none of them
  until each was changed again.
- A chat whose messages this device cannot read (sent before it was
  signed in) is in the chat list, dated by its newest message; it was
  missing until a readable message came (#26).
- Typing in the message field no longer lags or keeps the desktop app's
  page at full CPU: each key redrew the whole chat with every message in
  it, and a chat too short to scroll asked for older messages hundreds of
  times a second for as long as it was open.
- A room you could not get into now says why, over the message field and
  in Room details: members only, banned, nickname taken, password needed,
  room full, room gone or its server not answering, with Try again (and
  Change my nickname when yours is taken). While you are not in a room the
  field is disabled, with Join, and what you typed stays in it; nothing is
  sent into a room that would refuse it. A room that is still joining
  takes messages as before. Built on libtacky 1.0.1, which now tells the
  app the refusal itself and no longer marks a room failed when it only
  turned down a nickname change.
- A chat that is both pinned and muted shows the pin and the crossed bell;
  it showed the pin alone.
- The window drags by the whole of the header bars: the chat header's
  contact button and the list's account button move it when pressed and
  dragged (a plain click still opens the contact's info or the account
  menu), and on macOS the empty chat pane has a bar to drag by too; only
  thin strips around them moved it (#27).
- A file whose name is not plain English letters (Cyrillic, an emoji,
  accented letters) sends again in the app; it failed with "Failed to
  construct 'Headers'" (#23).
- Selected text is clearly marked in both themes, in the bubbles, the
  message field and everywhere else; in Night it was all but invisible on
  incoming messages and in the field, in Day in the field (#24).
- An account added from the account menu opens as soon as it is signed in,
  whichever way in it took (password, the provider's page, a sign-up, an
  organisation's sign-in); it stayed behind the account you were on (#22).
- While messages are being selected, a click or tap anywhere on a message,
  its picture, video, file, link or quoted reply included, selects it;
  on a picture it opened the viewer instead, and a file, a video or a link
  did their own thing.
- In the web version the connection settings ask only for what a browser
  can use: a WebSocket URL, found from the domain when left empty. The
  host, port and STARTTLS or direct TLS choices, which a browser cannot
  use, are gone from account settings and the sign-in screen, and saving
  leaves any stored for the account (by the app) as they were.
- On the Provider screen, with Another server picked but its name not
  typed yet, the button says "Use this provider" (and waits for the name)
  instead of "Use another.im"; when only a host was typed, a line asks for
  the server's name, the part of your address after @.

## 0.6.0 — 2026-10-17

Built on libtacky 1.0.0. The first public release; this entry gathers
everything since 0.5, and the 0.5.x entries below keep the detail.

**Connection**
- Each account connects directly, through Tor, through I2P or through a
  SOCKS5 proxy, chosen at sign-in and on the account's page.
- Sign-in continues on the provider's own page, or asks for a password;
  the provider screen takes any server.
- Android: a server named by an SRV record signs in with the host left
  empty.

**Calls**
- Audio and video calls on desktop and Android: the other side's video or
  picture, your camera in a corner, device switching during the call,
  connection details, the security code to compare.
- Calls show in the chat as bubbles with a call-back button.
- The video shows on every platform; pinch or double-tap it to fit or
  fill the screen.
- A call whose media path drops ends on both sides. Two of your own
  accounts can call each other on the same app.

**Rooms and notifications**
- Mute… quiets a room outright; Unmute returns it to mentions only; a
  room on every message offers "Mentions only". The crossed bell marks
  only chats you muted.
- A timed mute ends in mentions only, not every message, and the server's
  push filter follows the same lists.
- A push from a room opens the room. Push works in the Flatpak.
- A notification sound, optional throttling, and a delivery check under
  Connection info.

**Encryption**
- OMEMO 2 beside OMEMO 0.3 under one identity; the padlock menu chooses.
- Each message's shield shows the key's trust and the OMEMO version. A
  message from a refused key, or an unencrypted one in an encrypted chat,
  is red.
- Keys to review sit in a card at the top of the chat. A device whose key
  has not arrived cannot be trusted ahead of it.
- Your own devices sync trust decisions and chat choices once you have
  verified each other; two verified devices no longer republish their
  lists to each other without end. A mode chosen elsewhere shows at once.
- Data encryption at first start, with a recovery key shown once. The app
  lock is the device's own: fingerprint, face or screen lock, Windows
  Hello, Touch ID.

**Chats**
- Messages keep their own dates after the phone slept, and one sent from
  another device meanwhile keeps the time it was sent.
- Contact info on one page; Saved messages; sorting and filters in the
  chat list; one status text for all your devices.
- A thread opens beside the chat on a wide screen; the People column
  steps aside when the window is narrow.
- Linux: no crash on an empty paste, on quit, or on touching the window's
  edge; dropped files attach; selected text stays selected.

**Accounts and settings**
- An account menu after Telegram's; New window on the desktop; Connection
  info with tabs; Service discovery; Settings starts with Accounts.
- The XML console opens in its own window and saves to a file.
- The app opens on the account last in front.

**Platforms**
- Linux: Flatpak, and an AppImage that runs from glibc 2.34 (Ubuntu
  22.04, Debian 12, EL9). Android: apk, and a build with Google services.
  Windows: an installer. macOS: from the Mac build.

## 0.5.9 — 2026-10-16

Built on libtacky 1.0.0-rc7, for Linux, Android, Windows and macOS.

**Fixed**
- Linux: pasting with nothing on the clipboard (Ctrl+V or Shift+Insert
  after a fresh login, or once the app you copied from has quit) no longer
  crashes the app. The crash is WebKitGTK's (bugs.webkit.org 324466, fixed
  upstream but not yet in the GNOME 50 runtime); until it ships, the app
  keeps such a paste from reaching it, on any keyboard layout (PR #18).

**Changed**
- Connection info no longer has an XML console tab: the console's own
  entry in the account menu's More is the way to it. With the tab goes its
  recording in the background; the console records while it is open.

## 0.5.8 — 2026-10-16

Built on libtacky 1.0.0-rc7, for Linux, Android, Windows and macOS.

**Fixed**
- The desktop app no longer crashes on quit. Closing the window ended in
  a segfault while the backend was still writing its store, and the last
  changes could be lost; the way out now waits for the backend to finish,
  up to ten seconds (PR #17, libtacky PR #7).
- Linux: dropping a file on the window attaches it to the open chat
  instead of the window going blank with "Error opening file … No such
  file or directory" (newer WebKitGTK no longer hands dropped files to the
  page, so the app now takes the drop itself). Dropping a file or a link
  anywhere the app does not take it, on any system, does nothing, and the
  app's window never loads anything but the app.
- A device whose key has not arrived yet can no longer be marked trusted;
  a refusal given ahead of the key is kept across restarts and applied
  when the key comes (libtacky #5).

**Back**
- XML console has its own entry in the account menu's More again, next to
  Connection info. On the desktop it opens the console in a window of its
  own; on Android, or in a browser that blocks the popup, it opens as a
  sheet. The console tab in Connection info stays.

## 0.5.7 — 2026-10-16

Built on libtacky 1.0.0-rc6, for Linux, Android, Windows and macOS.

**Back**
- The Linux AppImage, now built on Rocky Linux 9 so it runs on Ubuntu
  22.04, Debian 12, AlmaLinux and Rocky 9 and newer (glibc 2.35, or EL9's
  2.34). The earlier AppImage needed glibc 2.39. The host provides its
  Wayland and GL libraries. Tested on Ubuntu 22.04 and AlmaLinux 9 under a
  virtual display; a real Wayland or GPU session was not tried, so please
  report what you see.

**Fixed**
- The details or People column steps out of the way when the window gets
  too narrow for it beside the chat, instead of squeezing the chat to a
  sliver; it comes back when the window is wide again.

## 0.5.6 — 2026-10-16

Built on libtacky 1.0.0-rc6, for Linux, Android, Windows and macOS. There
was no 0.5.5.

**Fixed**
- Linux Flatpak: push notifications work. The sandbox can now see a
  UnifiedPush distributor, and a push can start the app when it is
  closed (both were broken in every Flatpak so far).
- OMEMO keys: devices stay in place while you set their trust; a device
  whose key has not arrived yet offers no choice and says so instead of
  showing as a key to review; a room member's card stays where it was
  while you trust or refuse their keys.
- A popup menu closes when the window is resized instead of floating
  where its button used to be.

**New**
- The app opens on the account you last had in front, not always the
  first one.

## 0.5.4 — 2026-10-16

Built on libtacky 1.0.0-rc5, for Linux, Android, Windows and macOS.

**Fixed**
- Tapping a push notification from a room opened an empty chat. It opens
  the room now, also when the tap is what starts the app: the chat waits
  for the account and its chat list to load instead of opening on nothing.

## 0.5.3 — 2026-10-16

Built on libtacky 1.0.0-rc5, for Linux, Android, Windows and macOS.

**Fixed**
- Linux: words selected in a message stayed selected only until the mouse
  was released, when the caret jumped back to the message field. They stay
  selected now; Ctrl+C copies them, and typing a character or clicking the
  selection away puts the caret back in the field.
- Tab types a tab in the message field (Shift+Tab still leaves it).
- The empty message field no longer shows a horizontal scrollbar at 125 %
  interface scale and above.
- Linux, the app's own title bar: a selection dragged below the window no
  longer paints a dark strip over the window's shadow margin.
- Android: the icon in the status bar is the app's glyph at its proper
  size, not a speck.

## 0.5.2 — 2026-10-15

Built on libtacky 1.0.0-rc5, for Linux, Android, Windows and macOS. 0.4.8
and 0.5.1 were never released; everything they would have brought is here.

**Fixed on the way to this release**
- Touching the window's edge with a finger no longer crashes GNOME Shell,
  and the window can be resized and moved by touch (Linux, the app's own
  title bar).
- Creating an account: Repeat password is a field of the server's form,
  required, with Enter submitting like the others.
- Transports and Find people see a gateway that came online after you
  signed in.
- A Telegram @username can be looked up through the gateway, from Find
  people's Telegram row or by typing @name in New chat.
- Android: a phone whose System WebView is older than 80 sees "Update
  Android System WebView" instead of a white page, and the app itself now
  runs on WebView 80 and later.
- No AppImage in this release: the Flatpak is the Linux build. The AppImage
  is being moved to a base that runs on glibc 2.34 (Ubuntu 22.04, Debian 12,
  AlmaLinux 9 and newer) and returns when that is done.
- The README lists the supported platforms.
- A room's People tab no longer carries the "What do these mean?" legend.
- Closing a picture or the media gallery leaves the chat where you had
  scrolled it, instead of jumping down to the newest message.
- libtacky 1.0.0-rc5 brings back the OMEMO session healing and the outbox
  pacing of beta6 that rc1 to rc4 had lost, fails a message too large for
  the server instead of leaving it pending for good, keeps a message whose
  body is empty, answers a second incoming call as busy, ends calls and
  transfers before an account is disabled, applies a changed host, port or
  WebSocket URL at once, and signs in from the web client again (the
  browser's TLS is never bound to).

**First start**
- A new welcome: "Encrypt your data?" first, then I have an account,
  Create an account or Restore a backup. Encrypting keeps the key in the
  phone's or the computer's own key store and shows a recovery key once,
  to copy or save as a file.
- Sign in names your provider and continues on its own sign-in page, or
  asks for a password where it has none; the provider screen takes
  another.im or any server, with the connection by hand if needed.
  Creating an account asks the provider at once.

**App lock**
- The app lock is your device's own lock: the phone's fingerprint, face
  or screen lock on Android, Windows Hello on Windows, Touch ID or your
  password on a Mac. The app keeps no PIN of its own any more, so there
  is nothing in its data to guess. Turn it on in Settings, Privacy; it
  asks at start and after time away. An app PIN set before is removed,
  and the device's lock takes its place where there is one; where there is
  none, the app says so once. Linux has no app lock: lock your session's
  screen instead.
- With the lock on, the app relocks after time away and also when its
  window is left open with nobody at it. A call answered while the phone is
  locked puts the lock up too, so the chats are not open on the lock
  screen. On Android the recent-apps preview stays blank and screenshots of
  the app are refused. The XML console window closes as the app locks.
- "Encrypt your data?" says what it does: the key is kept by this device,
  and the recovery key opens your data anywhere else.

**Rooms**
- A room muted for a time goes back to mentions only when the time is
  up, and so does Unmute on a room. Before, such a room was set to notify
  on every message, which is also what the server's push filter was
  told, so a phone was woken for every message in it, and the mute sync
  carried the same to your other devices (libtacky 1.0.0-rc4).
- A room's people have their own button in the chat header, next to the
  padlock, and open beside the chat. Room details keep the room, you in
  it and its encryption.
- An open thread sits beside the chat on a wide screen instead of over
  it.

**Accounts and menus**
- The account row at the top of the chat list is one wide button. It opens
  an account menu after Telegram's: every account with its status, Add an
  account, Set status, My profile, Saved messages, Contacts and Settings,
  and More with Connection info, Server commands, Transports, Service
  discovery and New window.
- New window opens another window of the app over the same messages, so
  two accounts can be open side by side; right-click an account to open it
  in a new window. Desktop only.
- Connection info is one window with tabs: the connection, the server's
  supported XEPs, the XML console (it keeps recording while closed) and
  the notification delivery.
- Service discovery browses your server's services, with their commands.
- Settings starts with Accounts: add, edit and remove accounts, and each
  account's push. Notifications holds only the notification settings, with
  a soft notification sound and optional throttling (one notification and
  a summary per window of 10 s to 5 min). "Chats and appearance" is now
  Appearance, with a switch for the status dots on pictures.

**Contacts and chats**
- Contact info is one page for everyone, yourself included: Message,
  Call, Encryption and More, the address and profile, who sees whose
  status, the shared photos, videos, files, voice messages and links, and
  De-authorize and Block.
- Saved messages is an ordinary chat until you pin it; pinned, it is
  always first. Pinned chats wear a pin instead of a star.
- The chat list sorts by activity or by name and can hide dialogs, group
  chats or offline contacts.
- Text, pictures and files follow the same rule for the encryption mark.
- Messages that arrived while the phone slept keep their own dates: they
  were all dated at the wake, since the app dated the lost connection
  when it noticed it, hours after it died, and took nothing older for
  the server's word. What the phone read at the wake from before the
  sleep is re-dated from the archive on the catch-up that follows
  (libtacky 1.0.0-rc4).
- Your status text is one for all your devices: it is published as your
  mood (XEP-0107), every app of yours carries it, and a contact sees the
  same line whichever of your devices they look at, instead of the status
  of whichever device spoke last. A contact's line reads what they
  published the same way, and only without it the status of the device
  they used last. A server that takes no mood gets the old per-device
  status.

**Calls**
- The call button offers Audio call and Video call, and video calls now
  work in the desktop and Android apps.
- A new call screen: the other side's video fills it, or their picture
  without video; your camera in a corner; a clear timer; switching the
  microphone, speaker and camera during the call; a window with the
  connection's details; and the seven-emoji security code to compare.
- Calls show in the chat as bubbles, as in Telegram: on the side of
  whoever called, "Outgoing call", "Missed call" and so on, a green or
  red arrow with the time and length, and a button to call back.

**Encryption**
- Each encrypted message carries a small shield instead of the padlock.
  Its mark is the trust: a check for a verified key, "!" for a key
  trusted without checking, "x" for a key you refused. Its fill is the
  version: solid for OMEMO 2, outline for 0.3, half for both.
- A message from a key you refused is red, and says so. So is a message
  sent without encryption in a chat that is encrypted.
- "Review encryption keys" is a small card over the top of the chat that
  says what is waiting ("2 new devices of hx26 to review"), with one
  Review button. It no longer moves the chat.
- The encryption button in the chat header is a lock. Its menu has an
  OMEMO switch, and while it is on, Enable OMEMO 2 and Enable legacy OMEMO
  under it: both on sends each device the newest version it speaks, one on
  sends only that version, and one of them always stays on.
- "Messages in this chat are not encrypted" is a small card over the top
  of the chat, like the keys-to-review card, instead of a strip under the
  header. Close it and this device remembers, for that chat.

**Also**
- Who is typing reads "··· typing", with small dots, in the chat header
  and the chat list, in a lighter tint of the accent.
- Contact info shows each label above its value, and Block no longer
  comes apart.
- A shield for a key trusted without checking is plain rather than
  amber. Auto is the first accent and red is gone; the accents fit one
  row on a phone. Night mode is in the account menu's More.
- Links in messages are the same size as the words around them.
- On a desktop the cursor stays in the message field: it comes back when
  a window, menu or dialog closes (encryption information, the gallery,
  contact info) and after clicking a button in the chat, but not while
  messages are selected or another field is in use. Backspace, Space or
  Enter in an empty chat also bring it back.
- The chat list's search field is shown by default; the search button
  hides it, and this device remembers.
- The message field has no "Message <name>" placeholder, and system lines
  in a chat (the day, New messages and the like) are a point larger.
- "New messages" in a chat looks like the other system lines. In Night,
  incoming bubbles and the message field are a little darker.
- Every select is readable in Night.
- libtacky 1.0.0-rc3 zeroes what is deleted from the message store, so a
  removed setting or message cannot be read back from a copy of the file.
- libtacky 1.0.0-rc2 can keep what a message said before it was
  corrected or deleted; it is off, and the app has no switch for it yet.
- libtacky 1.0.0-rc1 keeps your pinned chats, tags, auto-download list
  and encryption choices in step across your devices through one
  mechanism instead of five; nothing changes on the server, and older
  devices keep syncing with it.
- libtacky 1.0.0-beta8 brings user mood and location (the app's screens
  for them come next), names OMEMO 2 keys published in an old format by
  pre-October builds instead of calling their signature bad, and records
  why an upload failed.

## 0.4.7 — 2026-10-12

Built on libtacky 1.0.0-beta7, for Linux, Android and Windows (macOS stays
on 0.4.0).

**Signing in**
- A new sign-in screen, in Night or Day as the system asks. Signing in
  through your server's own page (OAuth) is the default; also a QR code
  from your other device, restoring a backup, and a password sign-in with
  options (the server by hand, plain authentication). The provider can be
  changed, and creating an account answers the server's proof of work by
  default, or its picture captcha.
- At the first start the app offers to encrypt your messages on this
  device where it can keep the key safely (Android's Keystore, the
  system's keyring on the desktop). It then shows a recovery phrase once,
  to write down: it opens your messages if this device's key is lost.
- Linking a device by QR code verifies the encryption keys of both
  devices for each other. Your own devices that are still unverified are
  listed in Encryption information, with Verify and Trust.

**Settings**
- Preferences are a dialog on the desktop, with Chats and appearance
  first, a new Calls page to pick and test the camera, microphone and
  speaker, and contact requests under Privacy.
- The theme follows the system by default; turn that off to choose Night
  or Day yourself. The accent colours are softer pastels, Day's chat looks
  like the old Ocean theme, and every combination stays readable.
- "Show icon in the tray" (on where the system has a tray) and "Stay
  connected when closed", which replaces "Close to tray" and "Keep running
  in the background". Without a tray icon, closing the window quits the
  app.
- Day's chat is white with a pale pattern again, keeping the Ocean
  bubbles, and the message field is lighter.
- "Use threads", off by default. Off, every reply shows in the chat, also
  those made in a thread. On, a message with replies in a thread shows
  who replied, how many and when, and opens the thread.

**Notifications**
- Registering for push no longer sends your list of chats to the server.
  Filtering muted chats on the server is a setting in Privacy and
  security, off by default.

**Also**
- The app's ID is now `im.another.messenger` everywhere (it was
  `im.another.desktop`). On Linux, Windows and macOS this changes nothing
  you see: the first start moves your settings, unsent files and, in the
  Flatpak, your messages to the new name. On Android it is a new app: it
  does not update the old one, so install it beside the old app and log in
  again, then remove the old one.
- Android comes in two builds. The usual one is unchanged: notifications
  through a UnifiedPush app such as ntfy, or the app staying connected,
  and no Google code. The new "gms" build (its file name ends in -gms)
  also uses Google's push service when no UnifiedPush app is installed
  and the phone has Google Play services, so messages and calls arrive
  without either. Both builds show who wrote and how many, never what:
  the push is sealed for this phone alone.
- Catching up after hours offline is much faster and no longer redraws
  the app for every message, so the phone stays cool.
- Replies from Cheogram in group chats show in the chat again.
- Security fixes from a review of the whole app: Android no longer backs
  up the app's data (your keys and messages stay on the phone), answering
  a call cannot unlock the phone's screen without a ringing call, other
  apps can no longer open chats or answer calls through the app, a link
  that would sign you in asks first, the app lock keeps the keyboard away
  from the app behind it, a contact request always shows the address
  beside the name the person chose and accepting no longer saves that
  name, a very long message no longer freezes the app, and removing an
  account also removes its push registration.
- libtacky 1.0.0-beta7 also protects sign-in against a TLS downgrade
  (XEP-0515) and signs in with OAuth on ejabberd.

## 0.4.6 — 2026-10-12

Built on libtacky 1.0.0-beta6, for Linux, Android and Windows (macOS stays
on 0.4.0).

- Two themes, Night (the default) and Day, and an accent colour of your
  choice, or one taken from your chat wallpaper.
- Who is typing now shows in the chat's header and in the chat list, as
  three small dots, instead of a row inside the chat. The whole header bar
  opens the contact.
- Files dropped on the desktop app's window reach the chat again.
- Encrypted pictures are uploaded under their real file type, so clients
  such as Gajim show them inline.
- The new-chat and forward pickers show the same presence dots as the chat
  list.
- A person's chat-list row is named by their roster name, else by the
  nickname they publish, as their messages are.
- When a video or picture cannot be shown, the viewer says why and the log
  records it.
- libtacky 1.0.0-beta6 also heals broken OMEMO sessions without losing them,
  paces sending against the connection, and fixes a crash found by fuzzing.

## 0.4.5 — 2026-10-12

Built on libtacky 1.0.0-beta5, for Linux, Android and Windows (macOS stays
on 0.4.0).

- Security: libtacky 1.0.0-beta5 brings the fixes of a security audit of
  its native parts. Sign-in's channel binding now follows the standards
  for every certificate (and a connection that cannot bind is no longer
  quietly talked down), calls no longer open a data channel, the
  encryption choices and trusted keys synced from another of your devices
  are taken only from one you have verified, and the media engine, the key
  store and the network core are hardened against malformed input.
- The "New messages" line now sits exactly above the first message you
  have not read, also when replies in threads are unread.
- About shows the commit of the app and of libtacky, also for a release
  build.
- Every interface string is translated again in all seven languages.

## 0.4.4 — 2026-10-12

Built on libtacky 1.0.0-beta4, for Linux, Android and Windows (macOS stays
on 0.4.0).

- Encryption, chosen from the padlock: a tap opens Prefer OMEMO 2 (the
  default), Require OMEMO 2, OMEMO 0.3 only (for debugging) and No
  encryption, plus Encryption information; a long press or right click
  opens Encryption information directly. With Prefer OMEMO 2, a line in the
  chat says when a device is reached with the older OMEMO 0.3, so a
  downgrade does not go unnoticed.
- Your choice of encryption for each chat, and the keys you trust, refuse
  or accept, follow you to your other devices.
- Messages from a device you don't trust are now shown, with a warning
  colour on their padlock, instead of being dropped.
- Auto-download from chosen servers: right-click (or long-press) a file
  and pick "Auto-download from <server>"; every file from that server up
  to your size limit then downloads by itself. The list follows you to
  your other devices and can be edited in Preferences.
- A "New messages" line marks where the unread messages begin when you open
  a chat.
- The XML console can send stanzas again.

## 0.4.3 — 2026-10-12

Built on libtacky 1.0.0-beta3, for Linux, Android and Windows (macOS stays
on 0.4.0).

- Encryption: when a contact reinstalls their app and their device comes
  back with a new key, it keeps working instead of being marked
  "compromised" for good, as long as you have not verified any of their
  devices (blind trust; Conversations does the same). If you have, the
  change waits for you, and the device's row in Encryption information now
  shows the new fingerprint with an "Accept new key" button.
- The yellow "Review encryption keys" bar goes away once you have decided
  about the contact's keys. It also counted your own other devices, which
  that window does not show, so with two devices of your own it never went.
- Phone: tapping empty space in a chat no longer takes the cursor out of
  the message field, which left a physical keyboard typing nowhere. The
  on-screen keyboard now closes with its own key or Back.

## 0.4.2 — 2026-10-12

Built on libtacky 1.0.0-beta2, for Linux, Android and Windows (macOS stays
on 0.4.0).

- OMEMO 2: contacts whose clients sign their keys the older libsignal way
  are reached with OMEMO 2 again. Their keys were refused before, the log
  said so at every fetch, and those devices only ever got the older OMEMO
  0.3. A device whose keys are refused is now named in the log once.

## 0.4.1 — 2026-10-11

Built on libtacky 1.0.0-beta1 with one fix on top, for Linux, Android and
Windows (macOS stays on 0.4.0).

- Clicking the chat that is already open in the list no longer takes the
  cursor out of the message field.
- Windows: the app starts again. The 0.4.0 installer first published
  stopped at "storage.status did not answer"; the installer on the 0.4.0
  release was replaced the next day with this fix.

## 0.4.0 — 2026-10-10

Built on libtacky 1.0.0-beta1, for Linux, Android, Windows and macOS.

**Encryption**
- Messages to people who use OMEMO 2 only (for example Kaidan) are
  encrypted (since 0.3.8). In a chat where some people use the old OMEMO
  and some the new one, everyone can read your messages.
- When a contact or your own account gets a new device, the app asks you:
  trust it, trust it without checking, or decline.
- The padlock says which OMEMO version a chat uses.
- A message shows a lock when it is encrypted. A lock in the accent colour
  means you checked that key yourself; a plain lock means it was trusted
  without checking.
- A yellow bar under the chat header says "Review encryption keys" when a
  key in the chat needs your attention. Tap it to see the keys.
- Old encrypted messages this device can't read no longer fill the chat.
  You see one line per day instead, such as "358 encrypted messages can't
  be read on this device", and tapping it explains why.
- Group chats that aren't encrypted no longer show a "not encrypted" line.

**Chats**
- Private messages in a group chat open as their own chat, named after the
  person and the group. Start one from the group's member list.
- Click someone's picture in a group chat to see who they are.
- Contact requests are no longer a big card at the top of the list. The
  person shows up as a normal chat, and the chat has a small bar with
  Accept and Decline.
- Someone typing now looks like in Dino: a faint "… is typing" line at the
  bottom of the chat.
- A chat is marked as read the first time you open it.
- Replies that arrive while you're away show up in the right place and
  keep the time they were sent.
- A message you sent just before closing the app is no longer sent twice.
- Pinned chats are the same on all your devices.
- Copy a picture from the picture viewer: the Copy button, Ctrl+C (⌘C on
  a Mac), or right-click on the picture.

**Look and feel**
- New icons everywhere: a cleaner, lighter set (Lucide).
- Settings are tidier: seven groups instead of eight, the most used first.
  "Back" inside settings goes back one step instead of closing everything.
- About shows the app version, the libtacky version, the build date and the
  call engine, with a "Copy all" button for bug reports.
- On Linux the app draws its own title bar, so there is no extra empty bar
  on top. You can switch back to the system title bar in Settings.
- On macOS the window buttons sit inside the app's header, the chat list
  header has just search and a pencil, and the app has a proper Dock icon.

**Under the hood**
- Notifications on a phone now go through the new push server (apushd).
- Catching up after being offline is two to four times faster, and long
  history pages from slow servers are waited for instead of given up.
- A connection that the system interrupts is tried again instead of
  dropped.
- On Android the app starts even when calls can't be set up; calls then
  show as unavailable.
- Your other devices see a chat as read even when your reply is the last
  message.

## 0.3.8 — 2026-10-10

Built on libtacky 1.0.0-alpha11. The first version with OMEMO 2, private
messages in group chats, the new-device question and the faster catch-up
described above. The Android app of 0.3.7 had an older libtacky inside by
mistake; 0.3.8 fixed that.

## 0.3.7 — 2026-10-09

Built on libtacky 1.0.0-alpha10.
- Signing up works with servers on another port or behind direct TLS.
- A chat is only marked as read as far as you have scrolled, and never
  while it is hidden behind another window or the app is locked.
- A group's encryption info shows who needs attention and why.
- A call that drops because of the connection shows as failed.
- Corrections, reactions and replies in groups land on the right message.

## 0.3.6 — 2026-10-08

Built on libtacky 1.0.0-alpha7.
- Saving a file asks where, and tells you where it went.
- OMEMO runs on libtacky's own code now. After updating, your contacts see
  one new device of yours to trust.
- A message too big for the server is refused before sending instead of
  breaking the connection.
- "Typing" moved from the header to a small note at the bottom of the chat.
- Thousands of status updates at once (for example from a gateway) no
  longer freeze the app.

## 0.3.5 — 2026-10-05

- Search in the chat list opens with the magnifying glass.
- New chat moved to the button next to it.
- Linux: pasting pictures under Wayland works again, and the unread count
  on the launcher comes back after unlocking.

## 0.3.4 — 2026-10-05

- Desktop notifications look like in Gajim and Dino: picture, name and
  message, and none while the window is in front.
- A contact's status follows when they were last active: online, away
  since a time, or last seen on a date.

## 0.3.3 — 2026-10-05

- Several accounts, switched like in Telegram, all of them still notifying.
- A new layout: Settings as a list of groups, chat details in a window or
  a side panel.
- Pinned messages, several files sent as one album, forwarding several
  messages at once, xmpp: links, and a warning before opening web links.

## 0.3.2 — 2026-10-05

- Typing notifications both ways, with a setting to stop sending yours.
- Encrypted group chats get the padlock and their own encryption info.
- Two grey ticks when delivered, two coloured ticks when read.
- A simpler tray icon with a red dot for unread messages.

## 0.3.1 — 2026-10-02

- A tray icon on the desktop, with an option to close to the tray.
- Chats can be closed (Ctrl+W) and come back with their next message.
- Contact info lists each device and lets you change who sees whose status.
- Pictures show again faster, from saved thumbnails.
- Android follows the network and stops retrying when there is none.

## 0.3.0 — 2026-10-02

- Voice messages and round video messages: hold the button to record.
- Connection info and an XML console in the account menu.
- Encryption info for each chat: devices, fingerprints, trust, and when
  each device was last seen.
- Muted chats no longer send push notifications.
- One tap opens a picture, and Saved messages stays at the top.
