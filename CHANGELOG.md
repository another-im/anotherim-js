# Changes

## 1.5.0 — 2027-01-02

Changes since 1.5.0-rc9. On libtacky 1.5.

### Upgrading

- devices: update every device of an account
- devices: coming from 0.10, read the Upgrading parts from 1.5.0-rc9 down to 0.11-rc1 too; 0.10 ends with 0.10.6
- android: coming from 0.10, the app asks you to create a PIN at the first start; it cannot be recovered

### Closed issues

- telegram: the pictures of a channel can be downloaded always; the button failed before ([#350])
- android: a contact has one name in every notice, the phone locked or not (PR [#349])
- android: a room's name stands once in its notice (PR [#349])
- files: a screen reader reads a file's name whole; it had a space in the middle (PR [#348])
- calls: a call answered as the connection broke goes on, and so does one under way, when the app has to sign in anew ([libtacky #197])
- calls: after a short loss of the network, a call from an app to somebody in Firefox goes on, with sound and picture on both sides ([libtacky #189])
- calls: muted while a group call is still connecting, you stay muted in it ([libtacky #203])
- calls: an encrypted call no longer waits for the keys of all old devices of both sides before it starts ([libtacky #206])
- calls: a voice channel or a Matrix call that loses its media says "Reconnecting…", and says so once when it is lost ([libtacky #208])
- profile: when the server keeps an old cover that more people can see, the app says so, and it is asked to delete it again later ([libtacky #204])
- matrix: a contact whose identity changed can be verified or trusted anew, from the chat, the failed message and the keys window ([libtacky #207])
- matrix: a message that no trusted device of the contact can read says so, and leads to their keys ([libtacky #207])

### Changes

- linux: D-Bus library updated (RUSTSEC-2026-0752); the older one, used by the credential store alone, waits for its own update

### Fixes

- calls: in the browser client a one-to-one call follows the other side to a new path ([#330])
- calls: a call that was up and is lost says that the connection was lost, not that it could not be made
- android: unmuting from the notification or a headset and unmuting in the app each undo the other's mute, and the other side sees it
- calls: the microphone's slider moved up from a mute unmutes the call, and of two calls both
- calls: in a group call and a voice channel the others see that your microphone is at 0
- calls: the OMEMO device in a call is checked through the whole call, as Conversations does
- sign-in: in a browser, signing in to an Openfire 5.1 server works; it refused the right password
- sign-in: on Openfire, a connection that stays silent right after the sign-in is made anew

## 1.5.0-rc9 — 2026-12-30

Changes since 1.5.0-beta4. On libtacky 1.5-rc9.

### Upgrading

- devices: update every device of an account
- devices: there is no 1.5.0-rc1 to 1.5.0-rc8: this first release candidate has the name of the libtacky it is built on
- android: messages now stay open for an hour after the phone's lock, they closed at once before; "Lock the app" in the account menu still closes them at once
- profile: if you once changed your profile from everyone to contacts only, set your cover again or remove it: an older version may have left a copy that anyone can see

### Closed issues

- calls: Android shows the other side's camera and shared screen at the same time; a small phone still gets one picture ([#331])
- files: an animated AVIF goes without place, time and camera data too ([#332])
- files: for a camera's raw the Send menu offers "Send as JPEG", the camera's own JPEG without place and time ([#332])
- rooms: files, polls and pins in a channel are offered only to who may send them, encrypted channels too ([#333])
- rooms: a room's page shows the rights its server knows ([#333])
- rooms: a channel you can no longer see counts no unread and says so in its place ([#333])
- linux: the app stays open when the session bus restarts; its tray icon, notifications and second launch come back ([#334])
- desktop: a changed network (Wi-Fi to cable, a VPN on or off) is noticed at once, not after a minute ([#335])
- linux: the chat's scroll bar no longer shows over a sheet, a call or the media viewer ([#327])
- calls: every button is on screen on a phone on its side and in a low window; Hang up lay below the edge ([#341])
- rooms: a refused join says banned only where the room says so, else in the room's own words ([#336])
- sign-in: a connection that may be tampered with is told as that, not as a wrong password ([#340])
- notifications: an account that connects before its messages are open is registered for push too; at some starts on Linux push did not work until a restart ([#344])
- chats: a chat marked unread on another device has a dot in the list ([#345])
- linux: closing a call, page, console or app window frees its memory ([#347])
- telegram: a t.me link to a group you have left joins it; before, it opened the old chat, where Join was refused ([#343])
- rooms: a refusal shows the room's or service's own words ([#346])
- rooms: the words of a refused invitation are shown cleaned ([#346])
- messages: far fewer encrypted receipts are sent, so there is less to catch up on: one of your devices answers, not every one ([libtacky #182])
- messages: after time away the newest messages are fetched once, not twice ([libtacky #184])

### New

- android: the PIN's screen is drawn anew: the whole screen, large round keys, the fingerprint in the keypad's corner
- encryption: a line from a device its sender's list does not name is marked "Device not confirmed", and its files wait for a tap

### Changes

- calls: the text about the call code is more exact
- webxdc: a line in the chat says who sent it
- android: the messages close an hour after the phone's lock, not at once; an unlock within the hour finds the app as it was
- android: a call answered on the locked phone within that hour has a screen of its own
- linux: D-Bus libraries updated (RUSTSEC-2026-0740, RUSTSEC-2026-0741); the older pair, used by the credential store alone, waits for its own update

### Fixes

- rooms: a room left on one device closes on your others too, its history stays ([#339])
- rooms: one whose bookmark another app removed closes too, and so does a whole room with channels you leave on another device ([#339])
- rooms: a subject the room did not take is told
- rooms: on a slow connection a room no longer stays not joined after an unlock
- rooms: a message that came while the app was locked stands at its own time
- rooms: a room just joined, by a link with a password too, or a channel just made, is joined again after a lock right behind it
- android: unlocking the app asks the server for less and reads less from it ([libtacky #183])
- android: typing the PIN fast with two thumbs loses no digit
- android: a contact's notice shows the name and picture the app shows, also when the app was closed or the phone locked
- chats: what is read or marked unread on one device shows on the others at once, also while they are in the background
- web: a notice goes when its message is read on another device in the moment it comes up
- webxdc: what an app says to you while you are away is told once after you connect
- webxdc: deleting an app takes its lines with it
- messages: what was written on a device that logged out afterwards opens in one-to-one chats
- messages: an album sent into a room whose settings have just changed stays one album
- messages: one answered on another device is read here too, and the "New messages" line goes
- calls: your own picture no longer covers the buttons on a narrow phone when the camera starts late
- calls: a group call no longer shows as running after everybody has left
- calls: your camera is seen when the other side turned its video on while your connection was lost
- calls: who answers a video call with the camera on is seen at once by a caller who only receives
- calls: a group call its server refuses, and one that was lost, are told apart
- chats: a pin for everyone that the room refuses is said
- chats: unread messages are counted as "11+" while there may be more than this device has fetched
- matrix: a message waits 5 seconds, not a minute, for the key of a device whose connection is dead
- chats: a row in the list, or a room's page, no longer keeps an old state, count or last message after an unlock
- chats: the list is drawn far less often while missed messages come in
- logs: the Debug level no longer slows the app down while logging is off
- settings: Blocked contacts is shown only where the server can block
- contacts: accepting an invitation opens the chat with whoever sent it
- contacts: a device's line names the client once
- accounts: a device stays signed in after you change the password on it
- sign-in: a new installation has a name of its own on the server, so two devices of one account no longer throw each other out
- profile: a cover for contacts only no longer stays readable to everyone ([libtacky #194])
## 1.5.0-beta4 — 2026-12-28

Changes since 1.5.0-beta3. On libtacky 1.5-rc6.

### Upgrading

- devices: update every device of an account
- web: apps in chats (webxdc) are off until you switch them on in Settings, Advanced settings, Experimental features; what they kept stays

### Closed issues

- workspaces: choose for each account whether they sync with it; an account you add while you have workspaces is asked about first ([#328], reported by tlasol)

### Changes

- webxdc: in a browser the question before an app first runs also says that it may send data out; the question comes once more for apps you opened before

### Fixes

- calls: a guest whose voice channel is full gets Join voice back; it stayed at "Connecting…"
- calls: a call turned away by its media server says that it may be full, in your language
- chats: the chat with your own server has "Your server" under its name; it said "Not available"

## 1.5.0-beta3 — 2026-12-28

Changes since 1.5.0-beta2. On libtacky 1.5-rc6.

### Upgrading

- devices: update every device of an account
- android: coming from 0.10, or from 1.5.0-beta1 without a PIN, the app asks you to create a PIN before it shows the chats
- webxdc: in a room whose server gives no occupant ids, an app you used before may take you for somebody new, once

### Closed issues

- rooms: the details show the room's description ([#321])
- files: a file sent with a picture has a card of its own, and a long file name keeps its extension ([#322])
- messages: a forward into a room that hides its members' addresses says in its bar under which name the author will be shown ([#319])
- messages: the author of a forward who is not named is "hidden author" in your language ([#319])

### New

- calls: a running call of a Matrix room has a bar with Join; where the chat is not encrypted it says that one cannot join
- webxdc: what an app says of itself (info) is a line in the chat; pressed, it opens the app at the place it names (href)
- webxdc: an app can notify the people of the chat (notify), by the chat's own mute
- webxdc: a link out of an app warns that it leads to an external website (PR [#325], by tlasol)
- webxdc: your id in an app (selfAddr) is written as other clients write it, and in a room without occupant ids no longer changes with the nick

### Fixes

- media: a video message opened full screen sounds once and goes on from where it was; a video playing in its bubble stops when another one starts ([#320])
- calls: after a short loss of the network the others hear and see you again in a call through a media server
- calls: a camera turned on during a Matrix call is shown
- calls: a Matrix call that could not be joined says why
- calls: a room's call is joined only once you are in the room
- calls: deafened as you join a voice channel or are moved to another, you hear nobody
- calls: the app says when the chat could not be invited to a group call
- calls: no more rare crash as the sound of a call is closed down
- web: a picture from an encrypted chat can be forwarded into one that is not
- files: a photo cleaned of place and time says its right size
- webxdc: an app can be sent from a browser tab
- web: an offline start always opens the app itself
- devices: a change the server did not take at that moment is sent again by itself; before, your other devices heard of it only with the next change
- sign-in: a wrong or late answer to the picture of a sign-up brings a new one at once and says so; a refusal stands at the button, in view on small screens

## 1.5.0-beta2 — 2026-12-27

Changes since 1.5.0-beta1. On libtacky 1.5-rc4.

### Upgrading

- devices: update every device of an account
- android: after the update the app asks you to create a PIN before it shows the chats; the fingerprint goes only together with a PIN
- devices: a device of yours that was only marked as trusted has to be compared once before it gets older Matrix messages and the account's own keys

### Closed issues

- calls: a participant not connected keeps the name on a small tile of a group call ([#317])
- telegram: t.me and tg: links open in the app while an account is linked to Telegram: a person, group, channel, message, topic or invite ([#318])
- telegram: after linking, the app offers itself for tg: links from other programs on Android, Windows and Linux, not in the Flatpak ([#318])
- files: HEIC, AVIF and TIFF photos are cleaned of place and time too; of a raw or an animated AVIF the app says that it may still hold them ([#308])

### New

- android: privacy and security settings, passwords, your keys, a backup, linking a device, logging out and deleting an account ask for the PIN or the fingerprint
- android: a group call or a voice channel keeps its microphone when you leave the app, with a notification to return or leave
- calls: camera and shared screen at the same time in the Linux app, and shown so in the Windows and macOS apps, with a peer that takes both

### Changes

- android: at the first start "Don't encrypt the database" is now "Don't use database encryption", with one question

### Fixes

- notifications: an account whose server lists push.another.im but runs no mod_apush registers through the public way (PR [#316])
- calls: the camera button follows the last press in the apps
- calls: a screen shared from Firefox is shown as one, and Firefox can add its camera or screen in a call it was called into
- calls: a screen stopped and shared again at once goes on; both sides sharing at once after an earlier share see each other's
- web: a camera or a screen turned on while a call's connection is gone comes when it is back
- web: a camera turned off is let go, its light with it, and opened again when turned on
- rooms: in a room that takes messages only so fast, several sent or forwarded at once wait and go by themselves, in order
- rooms: "General" no longer shows old messages as unread on the first join
- rooms: a mention in a topic made while the app was off is told under the topic's name
- rooms: what was written while you were away in a topic that had been empty counts as unread, and its mention rings
- rooms: a room that somebody else signed you up for comes as an invitation
- rooms: a room you follow without joining is bookmarked, so your other devices know it
- encryption: a device of yours that was trusted without comparing codes is offered the comparison in My keys
- matrix: a device of yours only marked as trusted can be compared by emoji, for the older messages
- matrix: a chat that is encrypted there says so while Megolm encryption is off, with the way to the switch
- matrix: Retry works for a forwarded file or a sticker whose upload failed
- deltachat: a contact's messages lose the "not trusted" mark once you wrote to them
- deltachat: a mail that could not be checked says so
- sign-in: a sign-up with a picture to read no longer shows two fields meant for apps that cannot show it
- sign-in: a linked device on a network that blocks it is offered the password while it goes on trying
- android: a secret chat is told in your language while the app is closed
- web: a tab that leaves the page and comes back at once opens; it said "already open in another tab"
- web: a link in the address is kept when a start fails

## 1.5.0-beta1 — 2026-12-26

Changes since 0.11-rc2. On libtacky 1.5-rc3. The version follows libtacky's from here on: after 0.11-rc2 comes 1.5.

### Upgrading

- devices: update every device of an account
- devices: 0.10 and the 0.11 release candidates are updated in place, their messages and settings are kept
- workspaces: a chat unpinned in a workspace before this update may be pinned there again once, if another of your devices still had the old list: unpin it again
- chats: unpin a chat's last pinned message on an updated device; on 0.10 or 0.11 it may come back
- linux: `flatpak install --from https://flatpak.another.im/another-im-beta.flatpakref`, or the AppImage
- build: Android's version code is counted from the version, 105000301 here; `make check` holds the two together (docs/building.md)

### Closed issues

- rooms: rooms with channels have Ban… in a member's menu, and Manage members…, where a ban is lifted ([#314])
- rooms: the open list of members follows who comes and who is put out ([#314])
- chats: a room pinned in another app while this one was closed is pinned here at the next start ([#311])
- chats: a contacts' group's tab goes with its last contact ([#253])
- web: a sign-in through your organisation that was refused says why at once ([#310])
- interface: small faults of looks: the call's picture beside its settings, a contact's wallpaper down to the foot, a mention the search found part of, blocked notifications named, groups ticked where the chosen contacts are ([#261])

### Security

- contacts: a stranger's notice shows their address beside the name they give, or the address alone; on a phone the end of the address stays in sight
- sign-in: signing in with a code, restoring a backup, importing from Conversations: an account that goes through Tor, I2P or a proxy asks how to connect before it does; a restored one keeps its way
- sign-in: one more account starts on the route your others use: Tor, I2P or a proxy
- sign-in: a SOCKS5 proxy without its address, or with one that is none, is not taken: the field says what is missing
- sign-in: a sign-in through an organisation goes to its sign-in server through the Tor, I2P or proxy chosen for it, or not at all; the sign-in page itself opens in the browser, which goes its own way
- sign-in: a link to make an account asks before the app connects to its server
- contacts: a contact link, a contact request and Add contact spell out a domain that has letters outside the English alphabet
- web: an app from a chat asks before it opens for the first time
- web: a tapped notice opens its chat without naming it to the web server
- notifications: after a log out or Start over the app shows no notice for that account, also where its server still sends some; Start over also forgets what the notices kept of your chats

### New

- sign-in: an invitation link that makes an account is used: open it, paste or scan it, and the sign-up form of its server comes, the name filled in where it names one; a reload in between loses nothing
- sign-in: a contact's invitation makes the account and adds them
- sign-in: a server that takes new accounts by invitation only says so in the sign-up, with a field for one; "I have an invitation" is there on every server
- devices: pins are kept one by one: two devices no longer undo each other's, in a workspace and inside a chat
- files: the cross on a file of an unsent message takes it off all your devices and deletes it from the server at once, where the server offers that; a file you sent stays
- files: a file attached on another device is fetched when you send it, its size on the tile; if it is gone, nothing is sent and you are told
- web: the web app on a server of your own offers that server for signing in and signing up, and needs no host-meta there: `site.json` beside the page (docs/building.md)

### Changes

- encryption: a new installation starts with OTR secret chats, Telegram secret chats and Megolm encryption off; switch them on in Advanced settings, where OTR secret chats have a switch now. After an update or a restore from a backup they stay as they were; OMEMO is not touched by this
- messages: forward and share show pinned chats right after Saved messages
- settings: "Preferences" is "Settings", as the menu calls it
- rooms: in Threads "Cancel" is "Close"
- encryption: a chat whose encryption is switched off can only be read, and says where the switch is: "Megolm encryption is off in Settings. …" is now "Megolm encryption is off in Advanced settings. …"
- matrix: a Matrix contact's chat says over the message field when Matrix encryption is off, with the way to the switch
- contacts: on a server without gateways Add contact asks for "Address", not "Address, @username or phone number"
- settings: on a server without gateways "Telegram secret chats" is not in Advanced settings
- languages: in Russian and Ukrainian a person's About no longer has the name of the app's About page
- settings: About names the holder of the rights, Another Foundation MTÜ, and libtacky's licence, GPL-3.0-only from this version on

### Fixes

- encryption: Verify keys reads a code with an OMEMO 2 key in its Ed25519 form too, as some other apps show it ([#315])
- notifications: a message a push told you of does not ring again when you open the app; it stays unread
- notifications: on Android, and in other apps locked with the device, a missed call is told while your messages are locked, by the caller's name while the app still knows it, else by the address
- notifications: missed calls make one notice a caller, with the count and the last time
- android: a group set to all messages also rings while your messages are locked with the phone
- notifications: an encrypted group set to mentions only also rings for a mention that its silent notice came before
- android: locked, with a server whose pushes name no chat, no more "New message" for a push that brought none
- workspaces: a workspace set to Off gives its chats their sound back when it is turned on again, however many they are
- messages: a deletion that the room or the server refuses is undone, and the message says so
- messages: why a message was not sent is readable at night
- messages: a message sent in one window leaves no draft of it in the other
- media: a video the phone's decoder gives up on is started again, then offered to another player
- files: a refused file keeps its caption and reply for Retry
- media: pictures of an account that is turned off wait for it and are not shown as failed; a tap says to turn it on
- calls: a call that rang as the connection changed rings on
- accounts: changing the password asks for the current one where the server wants it
- sign-in: the question about a server's certificate comes in front of the sign-up and sign-in window
- sign-in: a server that does not take a sign-in by link on a linked device: the app says so and asks for the password
- deltachat: a stranger's words stay hidden until you accept the request; what they wrote before comes then
- android: without a screen lock your messages stay open while you use an app opened from a chat
- android: when an app opened from a chat crashes, only its window closes
- desktop: on Linux and macOS a window whose page crashed loads it again by itself
- chats: a start with many pinned messages is quicker

## 0.11-rc2 — 2026-12-25

Changes since 0.11-rc1. On libtacky 1.5.0-rc2.

### Upgrading

- devices: update every device of an account: 0.11 does not share mutes, pins, trust and keys with 0.9
- devices: 0.10 and 0.11-rc1 are updated in place, their messages and settings are kept
- deltachat: a device on 0.10 cannot write to your Delta Chat contacts: the gateway refuses its messages
- encryption: in encrypted groups, members on 0.10 or older cannot read some first words of new members
- linux: `flatpak install --from https://flatpak.another.im/another-im-beta.flatpakref`, or the AppImage
- build: libtacky's protocols are named in the Makefile (`BACKEND_PROTOCOLS`)
- build: Android's version code is 10952
- server: 202612.1 for the push changes, MUX 0.4.0-rc2, Telegram gateway 0.7.0-rc2

### Closed issues

- chats: a chat has one name everywhere, the chat list's: forwards, notices and menus showed the whole address ([#250], in part)
- lock: the lock screen no longer has two buttons called "Unlock" ([#313])
- settings: no empty space in settings rows on a phone ([#312])
- chats: a room that another client adds already pinned shows as pinned ([#311])
- sign-in: through an organisation, an impossible address is refused ([#310])
- sign-in: through an organisation, a photo that is no picture is left out ([#309])

### Security

- files: place, time and camera data are taken out before a photo is sent: "Clean photo metadata" in Privacy and security, on by default; "Send as a file" keeps the original ([#308])
- files: HEIC, AVIF and TIFF photos cannot be cleaned yet, the app says so ([#308])
- files: a file of an encrypted chat goes encrypted or not at all; its key could be sent along when encryption was switched off during the upload
- files: "Send without encryption…" is gone for a file that failed in an encrypted chat; Retry sends it anew
- deltachat: a stranger who writes through the mail gateway is asked about, not let in
- devices: a device you have not verified no longer keeps the verified ones apart on trust, encryption and privacy choices
- encryption: with Megolm switched off in Settings, its chats are read-only
- messages: a reaction that came in the clear on an encrypted message wears an open padlock
- webxdc: an app opened from a chat never takes the keyboard from the page beside it

### New

- files: files attached to an unsent message are on all your devices, and any of them can send it
- files: a file taken out while it is still going up is deleted from the server, where the server offers it; one that is up already stays there, encrypted
- messages: a text over 10,000 characters can go as one text file
- messages: splitting a long text takes half a second, was minutes
- linux: WebXDC apps and Telegram mini apps open beside the chat; a button moves them to a window and back, with their state
- webxdc: an app you downloaded, saved or sent once needs no new download in another chat or account you send it to
- webxdc: one header, the app's own, with the window's buttons in it
- telegram: a group's topics count unread messages and ring for mentions without being opened first
- telegram: the group's row shows a mention in any topic, its People button the number of members
- telegram: "@" finds every member by name
- android: with the app closed, a mention rings in an encrypted room set to "Mentions only"
- notifications: "Filter notifications on the server" is on by itself where your server has our push module; it then knows what you muted

### Fixes

- android: no more silent notice when the chat, or its locked notice, has an older unread message
- notifications: the server's filter works without opening Settings first; before, it stayed off until Settings was opened
- notifications: a phone is told of its rooms while a desktop is online (server 202612.1)
- messages: edits, reactions and deletions made offline wait with a clock, survive a restart and go once
- messages: a refused edit gives your words back
- files: not connected, a file for a chat not known to be encrypted is asked about first
- messages: drafts: words typed after a send, and drafts over 16 kB, survive a restart
- rooms: topics are joined again after the gateway restarts or the link is resumed
- rooms: a room left while its server was away is not joined again
- rooms: a mention in a channel you never opened shows up in it
- contacts: adding somebody whose request waits answers it, on Openfire too
- openpgp: a device that got your key opens the older messages
- openpgp: a verified device shows its key without a restart
- openpgp: messages and files over 48 kB open in a browser
- deltachat: a group shows what members write who are not your contacts

### Known problems

- messages: a deletion that the room refuses still looks deleted to you, while others have the message
- deltachat: a stranger's words show once you open their chat, before you answered the request
- deltachat: after you accept a stranger, what they wrote before comes with the next start
- android: a group call loses the microphone when you leave the app
- rooms: a mention in a topic made while the app was off does not ring
- rooms: on the very first join "General" can show a few old messages as unread
- webxdc: apps beside the chat are on Linux only
- files: a file sent from a draft by link has a preview for the first picture alone
- windows: the build is unsigned
- macos: there is no build
- android: the PIN cannot be recovered

## 0.10.6 — 2026-12-25

Changes since 0.10.5. On libtacky 1.4.6. Please update.

### Security

- files: a file's key can no longer be sent along without encryption in an encrypted chat; that could happen in rare cases
- files: a file that failed to go in an encrypted chat can be retried; sending it without encryption from there is no longer offered
- devices: your verified devices share what you decide (whom you trust, which chats are encrypted, your privacy choices) also when the account has a device you have not verified; that device could keep them apart

### Fixes

- encryption: when a device of yours that is not verified has put up keys nobody here can read, no new ones are made over them. Verify that device or remove it, and all goes on
- android: a new message rings again also when the chat has an older unread one

## 0.11-rc1 — 2026-12-24

Changes since 0.10.5. On libtacky 1.5.0-rc1.

### Upgrading

- devices: update every device of an account. One still on 0.9 keeps working, but mutes and pins of one-to-one chats, trust and keys no longer pass between it and your updated devices. Do not sign in on a new device with 0.9, and do not reset cross-signing there
- encryption: in encrypted groups, members still on 0.10 or older cannot read some of the first words of people who have just joined
- files: "Always download from" is now changed only by devices you verified. An older device of yours may take choices away as it syncs; they come back under "Added by an older version", where you allow them again
- android: one app for everyone. It installs over either of the two there were and keeps your choices: Google push, ntfy or another push app, or staying connected
- gateways: a gateway on another server that you linked before is an ordinary contact now
- telegram: with a gateway of version 0.7 the topics of a group are channels of their own, under the group's arrow. Open each topic once: until then nothing tells of new messages in it, perhaps not even of a reply to you; nothing is lost. A device still on 0.10 then shows an opened topic as a separate chat. With gateway 0.6 nothing changes
- windows: the first uninstall by hand, from 0.10, may still show the old box: leave it empty
- devices: going back from this version to 0.10.5 over the same data was tried once, in a browser, with a small account, and worked; Android does not install an older version over a newer one
- build: the Android version code is 10951 here; the release's will be 11000 (minor × 1000 + patch)
- build: a signed apk needs `ANOTHER_IM_GOOGLE_SERVICES`

### Closed issues

- messages: a code block that names its language is shown in colours ([#256])
- workspaces: a window's "Mentions" leaves chats with people alone ([#302]), and its "All messages" reaches its rooms ([#306])
- chats: a tab's number leaves muted chats out ([#285])
- chats: an empty chat list is no longer shown before the chats are read ([#301])
- interface: a first start after an update that takes minutes says "Updating your messages…" and is waited for ([#301])
- rooms: a room says how you were put out of it, and why ([#299])
- rooms: a room that asks a CAPTCHA is not joined again by itself at every start ([#300])
- calls: of two calls that cross, one goes on ([#279])
- calls: a back camera's picture is no mirror ([#274])
- android: a call answered on its notification opens as "Connecting…" ([#280])
- android: a call that is over before it came up no longer crashes the app ([#278])
- android: the log keeps whole days for a week, and Open and Send hand out all of them ([#283])
- interface: many cut words, covered buttons and wrong labels ([#248], [#249], [#250], [#251], [#252], [#253], [#261], [#265], [#269])

### New

- android: a PIN for the app, 6 to 12 digits, opens your messages, with the fingerprint beside it ([#303])
- android: a new install makes a PIN at the first start; after an update it is offered once where the phone's lock guards your messages, and Settings, Privacy and security has it. "Don't encrypt the database" is the way without a PIN
- android: after a few wrong PINs come growing waits; nothing is ever erased
- openpgp: OpenPGP for one-to-one chats, off by default: a switch in My keys, then the padlock offers it beside OMEMO where the contact has a key
- openpgp: a backup code brings your key to another device
- deltachat: Delta Chat contacts, experimental, off by default: also in My keys, for servers with a mail gateway. Invite a contact shows and takes their invites
- rooms: a new private group or team is end-to-end encrypted from its first message where the server can do that (MUX 0.4); New room has the switch. Every member then sees every member's address
- rooms: a text channel can be made without encryption, for good, and says so over its message field
- calls: camera and screen at the same time: in a one-to-one call in Chrome, Edge or Firefox, with a peer that takes both, and in calls through a server where supported
- calls: with camera and screen together in a one-to-one call their screen is large, their camera small; a tap swaps them
- calls: Camera and Share screen work in a call through a gateway
- android: a picture waiting above the message field has a pencil that opens it in the phone's own editor ([#275])
- messages: a double click beside a message answers it on a desktop
- logs: "Anonymous report" makes a copy of the log with names, addresses and messages taken out. You see it first, and it goes only where and when you send it
- settings: About has "Copy version info" and "Chat with the developers"
- windows: the uninstaller asks whether to delete messages and keys too; an update does not ask

### Changes

- android: other chat apps are no longer offered as push apps: they never delivered a push ([#267], [#268])
- android: Google is contacted only while Google push is on ([#267], [#268])
- android: "Use push" (was "Push") and "Stay connected in the background" are two switches, in any combination
- android: on phones that close apps by themselves a line leads to the phone's autostart switch ([#277])
- notifications: Settings, Notifications says when a push last came and when the push service refused or stopped answering; the registration mends itself
- notifications: a push that names no chat no longer sounds by itself: the app looks first. A quiet "New message" stays where it cannot look (PR [#295])
- notifications: on a locked phone strangers' calls ring only if you allow calls from strangers
- notifications: on a locked phone a message this device cannot read is told and counted, and a mention in a room is told ([#271])
- notifications: a notice says what a file is and how long a voice message or video runs, and goes only when its message was read
- chats: a full swipe on a chat's row closes the chat (it pinned it); the tiles are Close, Mute, Pin (were Pin, Mute, Close)
- gateways: a gateway is one your own server lists or one you linked in this app; people behind any other are ordinary contacts
- gateways: Add contact, New chat and a search for an @name ask every gateway you linked, not Telegram's only
- encryption: a new contact's chat shows a key in the padlock's place until it is known whether they have encryption; a file for them waits for that
- encryption: a group where not everyone encrypts asks once whether to keep encrypting your messages
- encryption: a room that can no longer be encrypted says so and sends nothing until you turn encryption off
- calls: voice channels are always encrypted; one made without encryption is not joined
- notifications: "Mentions" in an encrypted channel now brings its messages in full and alerts for the mentions
- accounts: Log out takes this device off the account's encryption lists and deletes the account's pictures, files and voice messages from it; what you saved stays
- desktop: Alt+F4 or Cmd+W with Settings, a dialog or a menu open closes that, not the window
- interface: an error is said in short words of your language, also when the server speaks another; its own words may stand behind
- interface: texts are shorter throughout, and on a narrow phone names and warnings are no longer cut or drawn over
- encryption: "My OMEMO keys" is "My keys"
- notifications: "Push app" and "Use Google push" are "Push through"; "Choose another push app" is "Change"
- lock: "Unlock with your fingerprint, face or screen lock" is "Unlock"
- rooms: "Destroy room…" is "Delete room…"; "Destroy hat" is "Delete hat"; "Join" after a ban is "Try again"; "Legacy mentions in MUC" is "Mentions by nickname"
- search: "Also search the server's archive" is "Also search on the server"
- settings: "All notices" is "All licenses"
- contacts: in Contacts "Ask for presence" is "Ask to see their status", "Approve" is "Allow them to see my status", "Stop sharing presence" is "Stop sharing my status", "Stop receiving presence" is "Stop seeing their status", "Unsubscribe and delete" is "Remove and stop sharing status"

### Fixes

- rooms: what you write while a room's server is away waits and goes by itself when it is back, for up to half an hour; it could be lost
- messages: what you write while the account is offline goes by itself too, edits and reactions as well
- web: a file picked offline waits as well
- rooms: the first message of a new member of an encrypted room opens as soon as its key is there; it stayed unreadable
- rooms: rooms are joined again sooner after a server restart
- gateways: the first message to a Telegram or other gateway contact, written as the chat opens, no longer fails
- encryption: a message refused because its sender's key changed is a red warning with the way to the keys
- messages: a voice or video message goes to the chat it was begun in, as the reply it was recorded as
- files: an album's caption never goes to another chat
- files: each picture of an album shows its own progress
- files: Retry and Cancel work in threads
- web: files, voice messages and albums go into Saved messages again; they failed
- files: a file that had gone up unencrypted to a room that is encrypted now is sent anew, encrypted, by Retry
- messages: the false line "1 encrypted message cannot be read on this device" after an edit is gone
- calls: the sound comes back after the computer's sound server restarts
- android: a stuck fingerprint service no longer keeps you out ([#303])
- android: swiping the app away no longer ends a call or "Stay connected"
- android: the screen stays on in a video call
- android: group and voice calls ask for the microphone
- android: a call answered from a headset is not cut after two and a half minutes
- android: QR codes are read on phones without Google's reader ([#272])
- android: a reply from a notification that could not be sent says so
- android: a large file shared into the app no longer freezes it
- accounts: Edit profile no longer opens empty, and cannot erase your profile, after a failed read
- desktop: the words being typed are kept when the app quits
- desktop: a profile started twice runs once
- calls: on a desktop a group call keeps the computer awake
- linux: a click on a push notification opens its chat
- linux: "Try again" works once the keyring is unlocked
- windows: a notification sounds under a maximised window, and has "Mark read"
- windows: a click on a notification and a reply work later from the Action Center
- macos: a room's notification is told once and its Reply reaches the room
- webxdc: apps in chats with a long history no longer open empty
- webxdc: a file shared from an app reaches the message field

### Known problems

- android: how long an entry of the PIN takes (about two seconds in our tests) is not measured on a real phone. A forgotten PIN cannot be recovered; only the fingerprint, where it is on, still opens the messages
- notifications: with the app closed, a mention in an encrypted room does not ring unless the room is set to "All messages"
- openpgp: older messages may stay closed on a device that got the key by the backup code; a verified second device gets the key by itself, but shows it only after the app is started again
- deltachat: it needs a gateway on your server, and was tried on examples only, not with a real account
- calls: camera and screen together in a one-to-one call are not in the desktop and Android apps yet, nor in Safari: there the screen takes the camera's place, as before
- messages: edits, reactions and retractions made while the account is offline are lost if the app is closed before it is online again
- files: an album sent to a room this device has not heard from yet arrives as separate messages
- web: a file that waits for the network is gone if the page is reloaded
- android: a group call or a voice channel loses the microphone when you leave the app
- desktop: the Windows and macOS parts were tested in builds and by automatic tests, not on real machines

## 0.10.5 — 2026-12-24

Changes since 0.10.3; there was no 0.10.4. On libtacky 1.4.5. Security fixes: please update.

### Security

- encryption: a chat whose other side has OMEMO, or that you encrypted yourself, stays encrypted whatever a server says, and so does a room. A server could switch a chat's OMEMO off without a word, by saying that it is a gateway to another network
- encryption: a room that can no longer be encrypted sends nothing until you turn encryption off yourself, and says so
- encryption: in a private room that a new device had not heard from yet, what is written or attached waits until the room has answered, and is then encrypted; it went out unencrypted. Released versions had this, 0.10.3 among them: what was sent that way before stays unencrypted on the server
- web: files of an encrypted chat go up encrypted or not at all. A voice or video message in a Megolm chat went to the upload server unencrypted and was then lost, and a file tried again in a secret chat could go the same way
- messages: one message can no longer freeze the app for minutes

### Fixes

- calls: a mute ends with its call; after one that ended muted, the next was silent with Mute shown off
- calls: the app no longer crashes at the end of some video calls
- rooms: an encrypted room no longer shows an empty bubble after a restart, where an edit came again or a message had not been read; it is read now, and empty ones left from before clear when the room is joined
- android: Save of a received file works again (0.10.0)
- backup: on Android a backup goes to Downloads. It went into a folder that no file manager opens and that goes with the app. Encrypted backups made before are moved to Downloads at the first start; plain ones (.xml) are not, since they may hold passwords: make a new backup

## 0.10.3 — 2026-12-18

Changes since 0.10.2. On libtacky 1.4.2.

### Fixes

- interface: faces without a picture (a letter in a coloured disc) are drawn in their colour again, in the chat list, a chat's header, the contact page, a room's people, an unfolded space and the drawer; in 0.10.2 they came out see-through, black on the night theme
- android: a swipe between the chat list's folder tabs no longer draws the incoming list over the header and the tabs, jumping down where the swipe landed (0.10.2)
- encryption: a verified OMEMO shield keeps its check mark (0.10.2); someone else's verified shield on a sticker's pill shows its check too
- interface: a chat's wallpaper pattern is drawn again; in 0.10.2 the chat showed the bare background colour

## 0.10.2 — 2026-12-17

Changes since 0.10.1. On libtacky 1.4.2.

### Changes

- settings: "Show profile styles" moved from Privacy and security to Appearance and chats, Interface, before Status dots; Privacy names it under See also
- logs: the app's long pauses and the steps of its start are kept at the default log level, so a freeze or a black window can be read from a normal log

### Fixes

- android: reopening the app draws its first picture whole: after the lock the chat you had open and the chat list come back in one go, with no empty list, "No conversations yet." or Loading before it
- chats: a chat opened with new messages shows its stored history above them at once. A gap in that history, left by a reconnect, kept the new messages alone under "Loading" until the server's archive answered; it is now filled in the background
- android: after unlocking, a tapped notice no longer opens a black window (0.10.0)
- android: a contact picked in the system's share sheet opens that chat with the shared files and words in its composer, on that contact's account; it brought up another.im's own "Share to…" picker with the contact ticked. A blocked chat, or one no longer there, still gets the picker
- logs: a day's log sent from Settings back into another.im opens the chat picked, with the log in its composer; it went into the chat behind Settings
- android: the app's window no longer stays black when it comes up: a spinner shows from the first moment
- android: a start that has not finished after 20 seconds says "another.im is taking too long to start." with Retry
- android: a page that never came up is loaded again, and after three tries "The window did not start." shows with Retry
- android: a page that keeps dying gets the same screen and no longer closes the window, which ended the app and any call with it
- android: a chat opened from a notice opens even when the window had to be built again
- android: a notice tapped while a push's check for messages was still closing no longer leaves the window empty for up to ten seconds (0.10.0)
- android: a check stuck on the network is cut short after five seconds
- messages: on a phone with the keyboard up, a tap on a message's reactions keeps the list of who reacted open; the keyboard going down closed it again at once
- chats: a long chat list (200 chats or more) scrolled into its middle no longer redraws itself every frame, which kept the app busy
- rooms: in an unfolded MUX space a direct message's presence dot sits on the person's picture, not at the row's end
- rooms: a voice channel's people are listed under its line, so its name stays whole
- backup: a Conversations backup bigger than 512 MiB unpacked (years of history) imports; it was refused as too large

## 0.10.1 — 2026-12-17

Changes since 0.10.0. On libtacky 1.4.1.

### Changes

- rooms: a MUX space unfolds in place in the chat list: a press on its row shows its Lobby, channels and direct messages just under it, each with its own badge, and a second press folds them. The chevron at the row's end opens the space's page (the row's press did before)
- chats: the folder tabs (All, Groups, each group) show the sum of the unread counts their rows show, muted chats and mentions-only rooms included, in grey; a quiet room with 166 unread added nothing before
- chats: the window title and the app's badge still count only chats that notify
- files: a file whose download failed says "Download failed" in place of its size, the reason in its tooltip; Retry reads "Retrying…" while it tries
- interface: a server's refusal is said in short words: "Not allowed (the room's only owner cannot leave)", not "not-allowed: …"; likewise "Not found", "Server not found", "The server did not answer"
- logs: at Debug or Verbose the log notes the app's own long pauses (200 ms or more) and what it was doing then, and after a restart when the app was last heard from
- logs: with logging on, a gateway's web app or a WebXDC app leaves its load errors, refused frames and (where the engine tells) console lines in the day's log, so a log file shows why "`<site>` refused to connect"

### Fixes

- rooms: a big public room (hundreds of people, a long unread backlog) no longer freezes the app when opened: the chat jumps once to where you stopped reading instead of loading up to twenty pages of history
- rooms: on opening a big room the room's joins are taken in one go, and the members list draws the first 120 people and more as you scroll
- rooms: reading down a busy room sends your read position at most twice a second instead of once per message
- android: two accounts of the device calling each other no longer take each other's call down
- android: Answer on the call notification or the lock screen during another call now ends that call first, as "Leave the current call?" does; two calls could be live at once
- interface: a touch on a chat still coasting from a long drag is no long press, however long the drag ran
- interface: a long press under way is no longer cancelled when the chat follows a new message to the bottom
- encryption: a touch on a message's lock shield while the chat scrolls no longer opens the key's menu
- contacts: a stranger's address in wide letters (Chinese, Japanese, emoji) keeps its domain's end whole on a narrow line
- contacts: a stranger's address keeps its registrable domain whole: `…login-verify.co.uk`, not `…co.uk` (co.uk, com.au, co.jp and the like are known)
- messages: a reply you began stays when the message it answers moves in the chat
- messages: "Reply in thread" on a room message just sent waits for the room's copy of it instead of saying the message has no id yet
- android: in Settings, Advanced, Logs and debug, Send and Open hand over the whole day's log, not only its last 2 MB
- android: picking another.im itself in the share sheet offers the log to a chat (nothing happened before)

## 0.10.0 — 2026-12-17

Changes since 0.9.10; the versions 0.10.0-beta1 to rc6 below tell more. On libtacky 1.4.1.

### Upgrading

- devices: the update from 0.9 is one-way: a device of the account still on 0.9 stops sharing the mute list, pinned chats, unread marks, room groups, trusted senders, per-chat encryption choices and key trust with updated devices until it is updated too (nothing is lost; its lists join then). Update every device; there is no way back to 0.9 with the same data

### Closed issues

- privacy: privacy choices are each account's: Unknown users and What the people you talk to see moved from Privacy and security to each account's page under Accounts ([libtacky #88])
- privacy: these choices follow the account to its other devices, and a change made on another one shows "Privacy settings changed on another device" ([libtacky #88])
- files: a file attached in a chat that is not end-to-end encrypted goes up only at Send, after "Send unencrypted?"; under OMEMO it still goes up encrypted as it is attached ([#259])
- backup: Import from Conversations… over an account with its own encryption key here asks first: "Import messages only, keep my key here" (the default) or "Replace my key with the backup’s" (was the checkbox "Replace this account’s encryption key here with the one from the backup") ([#239])
- calls: a call that is over stays over when a late event comes ([#255])
- calls: a second one-to-one call is not placed or answered while another is up or on its way ([#255])
- messages: a code block has a Copy button that copies the block without its fences ([#256])
- messages: after a click in a block, Ctrl+A picks that block alone ([#256])
- media: a link preview's picture opens in the media viewer on a tap, with nothing fetched; the rest of the card still opens the link ([#236])
- interface: words: Contacts' menu for several says "Remove contacts" (was "Delete from roster"); the chat row menu's "Delete bookmark…" is "Remove bookmark…"; a room member's "Revoke membership" is "Remove membership"; in Saved messages "Delete for everyone" is "Delete on all my devices"; a channel's details call its room "This channel's room" ([#250], [#251], [#252])
- interface: of two windows stacked (Verify your device and a contact's New device), the one in front takes the clicks and keys ([#241])
- interface: a question that comes by itself waits behind what is open, and its buttons do nothing for half a second when it comes to the front ([#241])
- linux: the "App…" and "Add from file…" pickers list .xdc files again, with a "*" filter for all files ([#244])
- chats: on a phone a failure notice floats under the header, the last chat scrolls clear of the compose button, and a toast shows above the bottom bar ([#248])
- interface: names, not addresses: rooms known only by their address (by the short name), Manage members and Hats, a room invitation, an invitation's toast, "Invitation sent to …", the call screen and the call sheet's heading, "Compare these with …" ([#250])
- messages: your own reaction in a room is "You" ([#250])
- messages: the folded reaction list names the givers as the hover card does ([#250])
- interface: a refusal is said without the request's name in front ([#250])
- notifications: a push setup that timed out in a browser no longer blames a UnifiedPush app ([#250])
- settings: the MIT, ISC and BSD licence texts lose their template line ([#251])

### Security

- contacts: a stranger's address beside their name, cut to fit, keeps its domain's end ("anoth…@evil-another.im", "support@…evil.example"); one of fourteen characters or fewer is never cut
- contacts: a chat or contact link asks first ("Open a chat with …?", "Add … as a contact?") before the app checks the address with its server
- webxdc: a web app or WebXDC app can no longer ask for a call's video
- web: no page of ours can be framed; secrets compare in constant time
- logs: the logs and the trace keep no tokens, form values, searches, message text, TURN credentials or a refused address's path
- android: a sender can no longer pick an address whose notice replaces another chat's, a call's or the app's own, nor share another chat's Reply
- android: a message's notice is sealed when the phone locks even with the app not opened since a boot or a push
- desktop: the transfer, outbox and notice-picture folders are readable by you alone
- linux: in the Flatpak a save or folder dialog's answer is taken from the desktop portal alone

### New

- webxdc: apps in chats: WebXDC apps (the .xdc apps of Delta Chat, Cheogram and Monocles Chat), sealed off from the network, saved apps following the account
- telegram: a bot's web apps open beside its chat (tackygram 0.6)
- devices: your own devices are verified by comparing emoji, a QR code or fingerprints; a verified device gets the encrypted history from another device by itself
- desktop: a tabbed interface and workspaces
- rooms: a threads view
- privacy: a new switch, "Don't sync privacy choices", keeps this device's own

### Changes

- files: a file is encrypted exactly when its message is: into a chat in the clear it is asked about first and goes as a plain upload
- interface: one look for every dialog, panel and sheet
- settings: they stand in new groups
- settings: Privacy and security's subtitle is now "Link previews, IP, encryption" (was "Strangers, receipts, IP, encryption")
- interface: on a computer, four hints say Click where they said Tap (an unfetched picture, a spoiler, a workspace's rules, Service discovery); a touch screen keeps Tap
- chats: a chat with many threads opens faster: its messages first, the threads' counts after them

### Fixes

- linux: an autostart entry under a path with "%" starts the app
- android: scrolling a chat no longer opens a message's menu now and then
- android: opening the app as a push's background connection ends no longer starts the app's core a second time
- android: a call answered on a locked phone shows over the lock screen only once the messages are known to be locked
- interface: dialogs that need an answer keep Add, Create, Import, Send or Change disabled until it is given (Invite by address, New group, Add sticker from link, Import pack, New poll, Change password)
- chats: Saved messages offers no calls, and its Disable encryption? speaks of "Messages to yourself"
- sign-in: Add an account's "Modern sign-in protocol" stays ticked until "Turn off modern sign-in?" is answered
- encryption: a chat's padlock goes back if the change is refused
- chats: Close and Delete… of selected chats say what happens to what is selected
- encryption: deleting an ended secret chat no longer says "The chat ends"
- devices: a refused device verification ends with "They didn't match"
- devices: Link this device again asks to scan a code only where the camera can
- rooms: Room settings opened early fill in once the details arrive
- workspaces: a workspace's lobby is "Lobby"
- rooms: the Members title counts whom its pane lists and its find field's "n of total" is whole
- rooms: Room details' Mute tile says Unmute for a muted room
- rooms: after leaving a room its details and Contact info drop it at once
- calls: the call window and its bar show the same clock
- calls: your own tile shows your initial
- calls: "You left" stands on a group call's card after leaving
- calls: Watch on a shared screen in a MatrixRTC call brings it to the big tile
- calls: a browser without WebRTC says "The call could not be set up."
- calls: a MUX room's call shows one call bar
- rooms: a space's panel closes with its account
- media: a file's size reads the same everywhere ("2.7 KB")
- media: the viewer counts an album by its place in the chat
- media: Show in chat and Forward… no longer leave a sheet over the chat
- accounts: My profile no longer offers to remove a removed picture
- interface: an empty chat's "No messages here yet." sits in the middle
- interface: smaller corrections in the GIF autoplay hint, the XML console with Sent and Received both off, My OMEMO keys' heading and count, Privacy, Who sees my profile, the side menu's versions (open About), the Threads sheet's rows and counts
- files: two instances running at once no longer download into one file

## 0.10.0-rc6 — 2026-12-16

Changes since 0.10.0-rc5. On libtacky 1.4.0-rc6.

### Closed issues

- android: a Telegram web app is laid out in its visible size ([#245])

### Changes

- files: Privacy and security's "Encrypt files before sending" is now "Always encrypt files before sending" ("Ask before sending a file in the clear"), on by default as before
- files: with that switch on, a file, album, voice or video message or forward into a chat whose message goes in the clear is asked about first
- files: a file sent in the clear now goes as a plain https upload, not an aesgcm:// link whose key rides beside it
- settings: the raw setting confirm_plain_send is removed (a stored value moves into "Always encrypt files before sending" once)
- settings: Interface: "Prefer system fonts" is now "Use system fonts", on by default; Fira only when it is off
- settings: Tabbed interface and Use workspaces have a short line under them
- messages: bot buttons are XEP-0439 alone: no keyboard rows, link buttons or answer toasts; a bot's answer is an ordinary message
- rooms: a room bot's buttons are drawn and pressed (a private message to the occupant)
- webxdc: an app card belongs to its own message; a later .xdc in the same thread, or a clear one in an encrypted chat, says "This app cannot be opened here."
- webxdc: apps close only on a real encryption change
- rooms: Join room shows every room service of your server as a chip, gateways too
- interface: Service discovery filters a long list of items
- interface: bubbles have half the depth and softer shadows
- interface: 0.9's doodle wallpaper is the default again
- encryption: the OMEMO shield is an outline, calm on Night
- chats: a room-mate's nick in the chat list is plain, like "Me:"

### Fixes

- windows: notices for another chat or account show while the window is open
- windows: a room's notice that comes before its row is titled as the room
- messages: a reply quote or thread footer no longer runs a bubble past the screen
- messages: a retraction sent in the clear no longer hides a message read under OMEMO 2
- devices: a list or a trust choice synced with a time far ahead no longer stays as it is for good
- files: a file sent directly keeps its thread

## 0.10.0-rc5 — 2026-12-15

Changes since 0.10.0-rc4. On libtacky 1.4.0-rc4.

### Closed issues

- contacts: the rows of Contacts and Bookmarks are laid out again, edge to edge with the picture level with the name ([#243])
- messages: the message field no longer grows an empty line with the caret on it after a mention ([#242])

### Changes

- chats: the chat list has one clear type order, the account name the largest; the list, its header and the roster share one scale (a 46 px picture on a phone)
- interface: letter avatars: a person's two words as "A.K.", a room's as "B C", in bigger letters with some depth
- messages: the message menu has "Select text" right before "Copy text" on a touch screen, without picking the message first
- interface: code, the XML console, fingerprints and logs use Fira Mono, unless "Prefer system fonts" is on
- settings: the icons have no grey tile under them
- files: a file in the message field's tray, or in a message of yours, opens on a tap as the same kind received does: pictures, videos and sounds in the viewer (the tray's as an album), a document with Open or Save…, a .xdc with Add to apps or Save…
- media: a bubble with a picture or clip follows the media's width: the nick, a forward's header and a quote are cut to it
- media: a narrow picture in a wider bubble is centred on a blurred copy of itself

### Fixes

- android: a .xdc can be picked when adding an app
- android: a .xdc shared as a plain file offers "Add to apps" and "Save…" instead of "Open"
- rooms: the "N here" and Owner chips in Room details are readable in every theme

## 0.10.0-rc4 — 2026-12-14

Changes since 0.10.0-rc3. On libtacky 1.4.0-rc4.

### Closed issues

- chats: unread counts are exact up to 999, then 1K, 1.2K, 10K, 1M; the folder tabs' counts look like a muted chat's ([#237])
- messages: the message menu over picked words has one "Copy selection" ("Copy message" is gone); the words stay picked and Esc drops them first ([#231])
- gateways: Retry on a gateway's notice of a file it could not bridge waits with a spinner until the file comes, or says why it was refused ([#238])

### New

- chats: swipe a row rightward from its avatar for Pin, Mute and Close tiles; drag on past them to pin at once
- settings: confirm_plain_send in the raw settings editor switches off the question before a file or forward goes unencrypted

### Changes

- chats: the list has muted initials, nick-coloured previews in rooms and larger type
- interface: Fira Sans is the interface face, with one type scale; "Prefer system fonts" (Appearance and chats, Interface) brings back the system's own
- settings: on a phone they look as on a desktop: grey headings, no cards
- settings: subtitles are shorter in every language
- interface: the side menu fits a small phone
- interface: the side menu's Night mode switch is gone (the theme is in Settings, Appearance alone)
- contacts: extended away is a solid dot everywhere, and every dot reads one tone
- contacts: a contact whose presence has been idle for a day or more shows as offline ("Last seen ..."), no longer as extended away, so xa and "offline but reachable by push" look different; a message from them counts as activity

### Fixes

- android: no phantom notification, after unlocking, for a message already read on another device
- desktop: a window behind the one in use no longer reads its open chat, so the phone's notices of it stay
- devices: read points are published only when the server needs them
- devices: the server's publish-subscribe service (pubsub) is known again after a connection is resumed

## 0.10.0-rc3 — 2026-12-14

Changes since 0.10.0-rc2. On libtacky 1.4.0-rc3.

### Closed issues

- sign-in: signing in to a server with a certificate your system does not trust (a self-signed test server, say): the "Untrusted certificate" window stays until you answer it, and the sign-in waits for that answer instead of failing under it with "The server could not be reached" ([#227], [#228])
- sign-in: that window says what was refused and shows the fingerprint; Trust this certificate or Ignore for 7 days goes on signing in, Cancel ends it with the reason left up ([#227], [#228])
- sign-in: a new attempt keeps the last reason until its own outcome, and the Sign in button says "Connecting…", never a bare "offline" ([#227], [#228])
- sign-in: the server may be localhost, an IPv4 address or a bracketed IPv6 one (alice@[::1]) ([#227], [#228])
- media: a tap on a picture of an album opens the viewer on it and pages through the album first, then the chat's other pictures in order ([#236])
- media: a page not downloaded yet shows its thumbnail and a Download button; the viewer fetches nothing for it beyond what the auto-download settings allow ([#236])

### New

- interface: Visual effects (depth, shadows, animations), with a switch
- interface: eight accent colours
- interface: round pictures with a corner mark for the network and status
- desktop: "Tabbed interface" puts each account, and each workspace, in a rail of tabs at the side
- workspaces: "Use workspaces" (was "Use multi window interface") adds "All chats" and your workspaces, on a phone in the side menu above the accounts
- workspaces: they sync between your devices; the switches for them and for the tabs are each device's own
- rooms: a "Threads view" lists the room's threads (XEP-0201) with "General" for the rest; a room that calls itself a forum opens on it
- settings: "Raw settings editor" (Advanced settings, Experimental features): every setting by its key, with its type, default and Reset; dangerous ones are read-only
- interface: Custom CSS is a plain theme file with an editor (Reset, Import, Export) behind "Use custom CSS" in Experimental features; see docs/customization.md
- rooms: Room details shows the room's kind under its address

### Changes

- interface: one look for every dialog, panel and sheet
- settings: regrouped under grey headings
- settings: Appearance and chats has Interface and Behaviour; Data and storage's "Media" is "Attachments"; each account's privacy switches are on the account's own page
- settings: "Licenses" is "About", with the versions to copy for a bug report and the licences grouped
- settings: Advanced settings has "Logs and debug" and "Experimental features" only
- settings: gone, now always on: "Avatars in forwarded messages", "Show self contact as Saved messages", "Show stickers as pictures"
- interface: Service discovery, the XML console, "Connection info" and "Invite new contact" are in the side menu; its "Encryption" is "My OMEMO keys"
- accounts: My profile has three buttons: Saved messages, My OMEMO keys, Link new device
- encryption: OMEMO keys start folded, with "My keys · 6 (12 inactive)" and Clean up for the inactive ones
- logs: "Enable logging" writes a new file every day and keeps a week; "Log file" has Open and Send
- messages: a message edited more than an hour later, or rewritten, is unread again and shows when it was edited; small quick fixes stay quiet
- rooms: a room's header no longer counts its members under the name: it shows the room's topic, or "No topic set". The count differed from device to device
- rooms: the People button, its tooltip ("12 here") and Room details' pill (was "12 people", now "12 here") all show who is in the room now
- rooms: Room details' "No subject set." is now "No topic set"

## 0.10.0-rc2 — 2026-12-14

Changes since 0.10.0-rc1. On libtacky 1.4.0-rc2.

### New

- encryption: automatic trust (XEP-0450) is on by default: contacts who verified you trust your new devices, and you theirs
- encryption: each account has an "Automatic trust" switch in Settings (Privacy and security, the account's page)
- telegram: an "Open" button at the start of the message field opens a bot's own web apps; they no longer depend on the Telegram secret chats setting

### Changes

- messages: a forwarded message's header shows the original author's picture before the name
- files: a file over the server's upload limit is sent directly when "Send files directly" or "If the upload fails, send directly" says so, instead of being refused

### Fixes

- rooms: a room open to anyone, or anonymous, no longer offers an encryption switch it cannot honour
- webxdc: an app opens on Open: on the desktop its window comes to the front
- web: apps in chats that load their own scripts run
- chats: the jump-to-bottom button's unread count goes down as you scroll through new messages

## 0.10.0-rc1 — 2026-12-13

Changes since 0.10.0-beta3; there was no 0.10.0-beta4. On libtacky 1.4.0-rc1.

### Fixes

- desktop: no audio device is opened and nothing polls the sound server without a call
- devices: chats read on another device while this one was inactive are marked read when it becomes active (XEP-0490)
- files: an album sent without encryption reaches your other devices and the contact's on Openfire servers
- encryption: a message that cannot be encrypted because the contact's keys still await your decision (or are all distrusted) says so in its error

## 0.9.11 — 2026-12-12

Changes since 0.9.10. On libtacky 1.3.11.

### Fixes

- devices: chats read on another device while this one was inactive are marked read when it becomes active. Android has no build of this version

## 0.10.0-beta3 — 2026-12-12

Changes since 0.10.0-beta2. On libtacky 1.4.0-beta3.

### Changes

- devices: a new device of yours asks once: one window, "Verify your device", names your whole account and the device, with Decline and Verify; Verify goes on to the emoji in the same window. Before this version the new-device question came first, then up to two more windows
- interface: Night mode in the drawer (☰), after Settings: a switch for this window only, kept on this device; switched back, the window follows Settings
- contacts: the people directory is gone: Find people, My profile's phone number, personal code and "Listed in the people directory", and the switch in Settings. Add contact, gateways, invites and Service discovery stay
- messages: the message field is a rounded pill with a round "+" for attachments on its left, a smiley for emoji, stickers and GIFs, and Send as a round arrow
- interface: the OMEMO shields in the Day theme are calmer
- interface: the typing, online and "recent" words read better (WCAG AA)
- interface: no keyboard-shortcut hints anywhere ("Close (Esc)" is now "Close"; Lock the app loses its Ctrl+L). The keys still work
- interface: the drawer's and Settings' rows are 46px high
- accounts: a tap on the drawer's picture opens the accounts as ▾ does (My profile stays in the menu)
- accounts: the status on the drawer's cover is readable on any picture
- server: quiet messages and push hints use libtacky's one hints namespace (https://ns.another.im/hints/0); the server's push service needs to know it first (another.im's does)

### Fixes

- web: Safari on an iPhone no longer kills the tab ("A problem repeatedly occurred"): the library underneath loads in a fraction of the memory and CPU in WebKit browsers
- interface: a quick click on a picture (the list's title, the drawer, the chat header) is a click, no longer a drag of the picture

## 0.10.0-beta2 — 2026-12-12

Changes since 0.10.0-beta1. On libtacky 1.4.0-beta2.

### Closed issues

- files: a caption sent with a picture or file is shown by other apps that hid it (Dino): it is no longer marked as stand-in text for the file ([libtacky #80])

### Fixes

- encryption: contacts' devices no longer drop out of encryption after updating from 0.9: in beta1 a contact could see "Message not encrypted for this device" from you after one of your devices updated. A device already on beta1 repairs this by itself the next time it connects
- android: on a hardware keyboard, Alt or Shift pressed and let go on its own counts for the next key (twice: locked until pressed again), as in other apps

## 0.10.0-beta1 — 2026-12-12

Changes since 0.9.10. On libtacky 1.4.0-beta1.

### Upgrading

- devices: the update is one-way: a device of the account still on 0.9 stops sharing the mute list, pinned chats, unread marks, room groups, trusted senders, per-chat encryption choices and key trust with updated devices until it is updated too (nothing is lost; its lists join then). Update every device; there is no way back to 0.9 with the same data

### New

- telegram: web apps of a bot behind a gateway (Telegram's mini apps): a button or a reply that opens one carries a small mark and, pressed, opens the bot's page beside the chat (on the desktop in a window of its own; on Android over the app), sealed off from another.im
- telegram: a bot's own apps are in its chat's menu ("Open app"). Needs a gateway with web apps (tackygram 0.6)
- telegram: the first open of a bot's apps asks once: "{bot} opens its own web page. It will see your IP address and your name."
- telegram: in a bot's app a link out is asked about first; payments, your phone number, the bot's cloud storage, fullscreen and the like are declined
- telegram: each bot's page keeps its own storage on this device, gone with the account and with Start over
- webxdc: apps in chats (XEP-0491, the .xdc apps Delta Chat, Cheogram and Monocles Chat send): an app arrives as a card with its icon, name and latest line; Download first, then Open
- webxdc: an app runs sealed off from the network and from the rest of another.im: in a window of its own on the desktop and on Android, in a dialog in a browser tab
- webxdc: "App…" in the paperclip's menu sends an app; "Save app" on its card keeps it for the new Apps tab of the Media sheet (beside Stickers and GIFs), where "Add from file…" adds one
- webxdc: saved apps belong to the account and follow it to its other devices; past 100 apps the least recently used saved items make room
- stickers: saved GIFs belong to the account now and follow it to its other devices, sealed in the account's own server storage and fetched on another device only when shown or sent
- stickers: one GIF or app is at most 4 MiB ("Too large to save")
- stickers: GIFs saved on this device before move into the account in front once; one whose file is nowhere to be had shows "Not available"
- stickers: when the account has no room (past 200 GIFs, or about 63 MiB of saved GIFs and apps together), the least recently used saved items are removed to make room, and one line says how many
- devices: another device of your account that is online and not confirmed yet shows a bar under the chat list's header: "Unconfirmed device on your account", Verify and ✕ (away until that device comes online again)
- devices: "Verify device": compare eight emoji, scan the other device's QR code, or compare fingerprints; once both devices say they match, each marks the other verified
- devices: a comparison that started on the other device opens the window here by itself

### Changes

- devices: the question "Allow this device to fetch encrypted history?" (Allow, Don't allow) and the per-device switches "Let … fetch history" on the account page are gone: a device you verified gets the encrypted history by itself. "Share history between my devices" stays
- devices: your own devices have Verify and Decline only (in Encryption information and the new-device prompt): a tap no longer trusts one of your own devices, comparing does. Contacts' devices are as before
- files: a file, voice or video message sent into a one-to-one chat that is not end-to-end encrypted asks first, as a room without encryption does since 0.9.10, while "Encrypt files before sending" is on. Secret chats and Telegram chats are not asked
- chats: a list with more than one "Saved messages" in it, of several accounts, shows each as that account's own contact: its name and picture, no bookmark
- messages: bot buttons (quick responses) show inside their message; the bar above the message field is gone; older messages' responses are dimmed
- interface: the XML console has its four buttons in one row at every width, the toggles in the filter, Stop in the header, and a follow mode
- messages: scheduled send is removed: the Send button's menu (hold or right-click Send) has no "Schedule message…" any more, and the "N scheduled" chip over the composer and the chat's list of scheduled messages are gone. "Send without sound" and "Send as spoiler…" stay in that menu

## 0.9.10 — 2026-12-11

Changes since 0.9.9. On libtacky 1.3.10.

### Closed issues

- messages: spoilers (XEP-0382): "Send as spoiler…" in the Send button's menu sends a message, with an optional hint, that others see blurred until they tap it ([#217])
- messages: spoilers from other clients show the same way; the chat list and notifications show only the hint ([#217])
- encryption: a contact's devices have readable names (its OMEMO label, else "Gajim · Linux" from its client and system, else the resource) in the direct file prompt, "Always download from", the OMEMO keys window and the secret chat's device choice; the raw id is on hover ([#219])
- interface: with a mouse, the chat bar's lock says "click … right-click …" instead of "tap … hold …"; so do the spoiler, the secret chat's "Verified" and a sticker's "Click to load" (was "Tap to load"). A touch screen without a mouse keeps "tap" and "hold" ([#220])
- files: sending files, a voice or video message into a room that is not end-to-end encrypted asks first, as a forward into such a chat does, while "Encrypt files before sending" is on: the file goes encrypted, but its key goes in the room's plain message, so the server can read it ([libtacky #79])
- files: at that question Cancel keeps the files and the words in the composer (a recorded note is thrown away); "Send unencrypted" sends them ([libtacky #79])
- rooms: a member's menu in the members list has "Profile" first: it opens their card, as their picture over a message does, with the members still under it ([#215])

### New

- rooms: a message's menu has "Hide messages from `<nick>`" (for anyone but a visitor; nothing is sent to the room). That person's messages, old and new, then read "Hidden message", with "Show" and "Stop hiding" in their menu; they ring no notice and are no mention
- rooms: a hidden message once shown has "Hide" to fold it again, and leaving the room folds every one shown there
- rooms: the list of people whose messages you hide follows the account to its other devices

### Changes

- rooms: a mention goes out as the plain nick, which clients without explicit mentions also notice; in the field it shows as a chip that Backspace takes whole
- rooms: mentions from older senders read the same, without "@"

### Fixes

- chats: the chat list loads again where old Telegram secret chat messages were in the store: reading it failed every time, so after each unlock of the phone the list came back chat by chat
- android: a message that came while the app was in the background with its connection up (just woken by a push, or with "Stay connected") could show no notification at all; the app now shows it itself, once
- media: full screen beside a playing voice message no longer plays it twice: the note in the chat stops and the viewer goes on from where it was (from the start on Linux, whose engine cannot seek into a note it has not played yet)
- media: a voice message started in a chat stops the viewer's sound, and the other way round
- messages: with "Use threads" on, a reply that could not be decrypted at first and opened a moment later counts under the message it answers at once and leaves the timeline, instead of only after opening the chat again
- encryption: "Set all keys…" sets only the keys its question was about; a device that appears, or whose key changes, while the question is open keeps its own state and waits for its own choice
- web: a guest opens the room's lobby, never an encrypted channel no member could read it in

## 0.9.9 — 2026-12-09

Changes since 0.9.8. On libtacky 1.3.9.

### New

- interface: "Send raw XML" in the XML console: a row at the foot of the list to write one stanza in and send it on the account's stream (Ctrl+Enter); text that is not one well-formed stanza is refused, the reason under it. Not in a console popped out into its own window

### Changes

- interface: the XML console is laid out anew: the account and the count of stanzas received and sent under its title, the filter across the whole width, and "Received", "Sent" and "Error" toggles in place of the "Both ways" list, beside Stop and Auto-scroll
- interface: the console's header has Open in a window, Minimize and Close

### Fixes

- rooms: a room's private chat stays one chat when the other side changes nick: its history, pin, unread mark and draft follow to the new nick instead of a new chat opening
- rooms: a room's history is no longer torn after a long absence (what was said while another of your devices was in the room, and a resumed connection's cut catch-up)
- messages: messages an Openfire server stored offline keep their time when a contact's profile update comes first
- messages: messages queued while the connection dropped land after what you had already read
- encryption: OMEMO 2 reaches accounts on Openfire servers that do not have the fix OF-3416 yet

## 0.9.8 — 2026-12-08

Changes since 0.9.7. On libtacky 1.3.8.

### Closed issues

- media: Switch camera turns between front and back camera while recording a video note ([#195], PR [#214])
- chats: the account menu's unread badge leaves closed chats out ([#212], PR [#213])
- android: no "new message" notice on a locked phone when a contact only reads, receives or reacts to yours in an OMEMO 2 chat ([libtacky #76])

### Security

- sign-in: sign-in security is remembered per account: a server that later offers a weaker sign-in than the account already used is refused before anything is sent ("Weaker sign-in refused", it may be an attack). The account's page has "Forget sign-in security history" for an account whose server really changed
- sign-in: a server whose certificate only you trust (you pinned it) and that offers only a weaker sign-in than a pin allows is refused with words saying so; the bar's Account settings opens the account at the switch

### Changes

- sign-in: accounts on servers without SASL2 sign in again with "Modern sign-in protocol" on; turning it off on an account that used it asks a second time ("Turn off anyway")
- sign-in: that switch says what it means on a WebSocket and is busy while its change is on its way
- sign-in: a refused sign-in is a slim, dismissible bar under the chat list's header with the button that fixes it, no longer a red band over the window
- sign-in: signing in from "Add an account" with an address you already have opens that account instead of adding it again
- rooms: a room message's nick opens the member's card, as their picture does
- messages: the composer's "sending as" picture counts only accounts switched on
- stickers: in My stickers each pack has a ⋯ menu (Share, Copy link, Remove) in place of the tick

### Fixes

- sign-in: signing in on the provider's own page (OAuth) goes by the proxy, Tor or I2P chosen on the sign-in card
- rooms: a nickname the server will not take (an emoji newer than its tables, such as "🪚" on ejabberd) names the refused characters and offers another nickname, instead of the server's raw "Bad value of attribute 'to' ..."
- rooms: nicknames with such characters are flagged as you type, and the profile's nickname joins without them
- windows: a call keeps the computer from sleeping and the screen on
- windows: a call's sound comes back by itself after a sleep, an unplugged headset or a monitor's speakers going away
- notifications: a device back after another one read a chat no longer alerts for it ("62 unread")
- notifications: a reply from a notification marks the chat read on your other devices
- android: waiting notices go when another device has read the chat
- server: no late push comes after a read; another.im has this already
- encryption: a contact sending OMEMO key exchanges over and over no longer floods the connection with key uploads

## 0.9.7 — 2026-12-07

Changes since 0.9.6. On libtacky 1.3.7.

### Upgrading

- sign-in: after this update every account signs in with the modern sign-in protocol (SASL2) only. A server without it (Openfire, Prosody without mod_sasl2, ejabberd with LDAP sign-in) is refused before the password is sent, and the error names the switch: turn "Modern sign-in protocol" off for that account (in the account's settings, or under Advanced settings when signing in; it asks first)

### Security

- build: serde_json 1.0.157 in libtacky (RUSTSEC-2026-0649, RUSTSEC-2026-0650)

### New

- backup: "Import from Conversations…" on the sign-in screen and in Add an account. Pick the backup Conversations (or Monocles, Cheogram, blabber.im) made of an account (a .ceb file) and type that account's password: the account comes over with its chats' history and its encryption key, so contacts keep writing to the same device
- backup: the import shows its progress and cannot be stopped half way. Stop using the account in Conversations afterwards

### Changes

- messages: with messages picked, the bar holds "Forward N", "Copy N" and "Delete N" and Cancel; Reply, Edit, View XML and the other one-message buttons left the bar and stay in the message's own menu
- messages: Copy copies the picked messages' text ("No text to copy" with files alone)

## 0.9.6 — 2026-12-07

Changes since 0.9.5. On libtacky 1.3.6.

### Security

- windows: "Open" and xmpp: links can no longer run programs
- logs: `ANOTHERIM_TRACE` logs no keys or text
- encryption: data found unencrypted at start is encrypted again

### Changes

- calls: the security code is eight emoji with an app that commits to it (the older seven marked weaker)
- calls: a call that comes unencrypted from a contact whose calls were encrypted is said
- android: Settings, Notifications has two independent switches, "Push" and "Stay connected in the background"; Push off stays off for every account until turned on
- linux: with a UnifiedPush distributor, Settings has a "Push" switch too
- android: without Google (F-Droid build) and with no push app, another.im asks once to stay connected in the background; a push app stays an option
- notifications: push is never routed through a chat app's own push service just because it was installed first; with several push apps you choose one
- notifications: a push app installed later no longer takes over
- calls: "If you both see the same seven emoji" is now "If you both see the same emoji"
- calls: group calls under "Hide my IP address" without a relay say why
- rooms: the People button counts who can be reached now ("8 active · 10 total")
- web: a guest's lobby opens with its message field, voice only when asked
- web: a guest who hangs up goes back to the lobby's text
- workspaces: with multi window on, the rail is there from the first window
- contacts: a contact's page has a fixed bar
- gateways: one that still sends `urn:tacky:*` login names has no QR code that refreshes itself any more

### Fixes

- notifications: a push from one of your servers can no longer show a notice for an account on another (push tags are random now)
- android: a screen lock always guards the message key
- notifications: old call pushes no longer ring
- notifications: contact requests are one notice per account
- notifications: a late "read elsewhere" push no longer takes down a newer message's notification
- notifications: a push that names no chat no longer shows beside the chat's own notice of the same message
- linux: a mentions-only room's push that is no mention shows nothing
- linux: a stuck notification server loses one notice, not all after it
- linux: with several UnifiedPush distributors you choose one
- desktop: on Linux and macOS an app ended by the system signs out as Quit does
- desktop: on Linux and macOS the window resizes from every edge and corner, also while a dialog is open
- rooms: Allow on "asks to speak" works on ejabberd
- files: a mutual contact's picture downloads by itself again
- calls: a group call started without an invite can be joined
- web: a slow proof of work no longer ends a guest's session
- messages: many new replies in a thread open at the first of them
- messages: a reply's quote goes to the message it answers
- android: a video call goes on when the app is minimised
- android: a huge avatar no longer crashes the app

## 0.9.5 — 2026-12-06

Changes since 0.9.4. On libtacky 1.3.3.

### Changes

- notifications: a push error sits under the account's row in your language with what to do (the raw text under Details); "Registering for push failed: …" is gone
- notifications: the UnifiedPush connector reports a distributor's refusal at once and takes a saved endpoint
- android: the delivery controls (push, stay connected, background) are in Settings, Notifications, always shown and found by search; Accounts, Push links there ("Delivery settings")
- files: uploads and downloads show one ring with "12 MB / 132 MB · 9%" in place of "Uploading …"
- files: a file too large is refused at once with the server's limit ("Too large: …, the server allows …")
- files: a failed or stalled upload says so with Retry
- messages: every thread keeps its own unsent words, apart from the chat's

### Fixes

- android: muted chats stay quiet: a muted 1:1 chat lets no mention through, a mentions-only room drops the other pushes, and the push registration keeps the server's mute lists after a reconnect
- notifications: a message a push already told of no longer rings again when the app opens: it only puts its words into that notification, silently
- notifications: a notification swiped away stays away
- rooms: a room's notification opens the room, also when the app starts from it, not a chat with the room's address
- rooms: such an old chat is no longer listed beside the room
- chats: after an unlock the chat list is read again until it answers, so it no longer shows only rooms and new chats
- search: offline, it answers from the phone's own messages at once
- chats: offline, a gap in the history waits for the network instead of failing
- messages: queued messages say "Waiting for network"
- messages: a thread's pane never moves under a finger and follows new replies only at the bottom
- rooms: a MUX room is one row, not a second one without a preview
- rooms: a correction in a room's private chat edits the message, not a second one

## 0.9.4 — 2026-12-04

Changes since 0.9.3. On libtacky 1.3.2.

### Closed issues

- rooms: a member who changed their nick is one row, and the member count counts people ([libtacky #74])

### Changes

- messages: threads have the chat's rules: your own pictures in a thread show without a Download tap
- messages: a reply picked in the thread stays in it
- messages: a thread's feed follows like the timeline (its own jump-to-latest arrow with a count, the "New messages" line, older pages kept in place)
- messages: the menu of a message in a thread is the timeline's (Pin, Save, Delete…), without Select
- messages: a wide window has one composer under the chat and its thread, with an "In thread: …" chip while it writes into the thread (its cross, or Escape on an empty field, writes in the chat again); the two drafts stay apart
- messages: a thread that opens by itself while you type is offered as a dimmed chip, "Thread opened · tap to write there"
- messages: the thread pane's header is one row: the root's quote and a cross ("Close the thread") in place of "Back to the chat", which narrow windows keep
- messages: a thread footer's separator is a dot ("3 replies · Last reply …")
- chats: the jump-to-latest arrow's count is grey in muted chats
- interface: the window's buttons stay in the chat's header when a contact's page or a room's members are open beside it
- contacts: the contact page's round close button sits inside its cover
- workspaces: the workspaces rail's empty space drags the window

### Fixes

- messages: on a phone a thread's footer and the statuses stay on one row
- messages: no more red "no message … in …" banner over an unrelated chat when a row the app was reading or deleting was gone already

## 0.9.3 — 2026-12-03

Changes since 0.9.2. On libtacky 1.3.1.

### Closed issues

- messages: an open thread is part of the chat, beside the timeline under the chat's header, and the timeline's bubbles reflow to make room ([#201])

### New

- rooms: voice requests in moderated rooms (XEP-0045 §8.6). A visitor's chat shows "You can't write here" and Ask to speak in place of the message field; once asked the button says Asked for five minutes, and the field comes back by itself when the room gives voice
- rooms: the room details' You card has Ask to speak too; the room menu keeps Request voice
- rooms: a moderator sees "NICK asks to speak" under the room's header with Deny and Allow, further requests counted as +N
- messages: a new setting "Automatically open threads on reply" (off by default) opens a thread under your own message when someone replies in it
- files: "Always download from NAME" under a waiting picture, and an "Always download from" list in Data and storage ("Also from these people" is gone): trust a person, not a server
- files: that list syncs to your other devices; the old list moves there by itself

### Changes

- rooms: in the room details "Visitors cannot speak here. Ask for voice from the room menu." is now "Visitors can't write here."
- files: in a person's menu "Always download files" was "Auto-download their files"
- interface: a room's members or a contact's page are a full-height column at the window's right. Order: chats | chat (timeline | thread) | members
- messages: the thread pane takes files (paperclip, paste, drop) and sends them into the thread
- media: tall pictures (a phone screenshot) are drawn at the usual height and as wide as their shape, without a dark frame
- media: a caption wraps inside the bubble
- media: a very narrow or flat picture is cropped, a tap shows the whole
- messages: a forwarded message's header reads "Forwarded from NAME, DATE": the person's name as the app names them elsewhere, and the date of the original, no longer on hover only
- rooms: a room's member count is every member, not who is online; the tooltip says how many are online ("11 members online (46 total)")
- rooms: the members list shows status or "Last seen ..." in place of the address, and marks in place of the "Subscriber" and "Member" words
- chats: the group pages follow two fingers on a touchpad (Linux, Windows), and a finger with reduced motion on

## 0.9.2 — 2026-12-03

Changes since 0.9.1. On libtacky 1.3.1.

### Closed issues

- messages: a reply to your own room message shows "1 reply" under it at once ([#171])
- messages: a correction of a reply keeps its reply ([#131])

### Changes

- calls: a MUX voice channel's call opens in place of the chat, not in a window over it: the call fills the main pane under the channel's header, and the chat list stays in reach
- calls: Chat in the call's controls shows the channel's chat under a slim strip of the call: who is in it, lit while they speak, Mute, Deafen, Leave and "Show the call" to go back
- calls: opening another chat puts the call in the bar along the top. Muji and one-to-one calls are unchanged
- rooms: a MUX room's page reads as a sidebar: a Find channel field (joined and unjoined channels, and people), a globe or a lock on each channel for who sees it, Add channels, and Direct messages with the room's members, whose "+" starts a chat with one of them
- rooms: a member's menu gains Message
- rooms: the floating pencil is now a "+" in the page's header
- rooms: New channel offers Text channel and Voice channel only. A stage is a voice channel's setting: the Stage toggle in its menu, as before
- calls: everyone in a voice channel's call hears who joins and leaves
- messages: the thread pane's left edge drags it wider
- messages: a thread's footer and the message's time and ticks share one row

### Fixes

- calls: calls no longer wait for keys for ever when someone's app was in the background (MUX voice channels, Matrix calls and group calls), and a participant who leaves and joins again gets keys
- calls: who left a call no longer stays listed
- messages: a reply that came in while you were offline moves its thread's count too
- encryption: emoji verification (Matrix, Megolm): Ignore declines the request, so the person who asked stops waiting
- encryption: a verification request asked of you stays on screen until you press Ignore or Accept; a tap outside or Esc no longer hides it. One you answered on another of your devices goes away here

## 0.9.1 — 2026-12-03

Changes since 0.9.0. On libtacky 1.3.0.

### Changes

- rooms: a MUX room invites people as a plain room does: "Invite…" in the room's menu, on its Room info page and on its Members panel opens the contacts picker; tick several people (or type an address) and each gets an invitation with a single-use token of the room, so it lets them in even where only invited people may join
- rooms: the room's members are left out of the list
- rooms: the Members panel's button was "Invite link…" and is now "Invite…"; "Invite link…" stays beside it

### Fixes

- rooms: an invitation from a room you are not in, sent by someone who is not in your contacts, while "Messages from strangers" is off: its notice over the chat list reads "Invitation to `<room>`" ("Invitations from people not in your contacts are off") with Join room. It said "`<room>` wrote to you" with Add contact, which did nothing for a MUX room
- search: the chat list's search glass closes the search again with one press; it had put the search away and brought it straight back (Linux, the browser)
- search: with Show search bar on, the cross takes the words and the caret, and a second press of the glass ends the search

## 0.9.0 — 2026-12-02

Changes since 0.8.17; the versions 0.9.0-beta1 to rc6 below tell more. On libtacky 1.3.0.

### Upgrading

- interface: drafts and pins from 0.8 are kept; pictures from 0.8 and the release candidates are not carried over: such a chat or window shows the default wallpaper

### Closed issues

- files: Saved messages takes files and voice notes again on a server with no personal storage: they go up through the normal HTTP upload ([#192])
- messages: reactions look and behave as in 0.9.0-beta12 ([#197])
- encryption: database encryption works with KDE's keyring ([#198])
- rooms: a pinned MUX room opens the room's page ([#190])
- rooms: a MUX room's rows line up under the 40 px picture again ([#190])
- files: a pasted picture that came out empty is never sent ([#193])
- files: a refused file send keeps its row ([#193])

### New

- rooms: rooms with channels (MUX): text and voice channels under one room, categories, Stage channels, guests by a browser link; channels are always OMEMO-encrypted, voice channels end-to-end encrypted
- workspaces: windows docked as on Haiku replace workspaces
- interface: a ☰ drawer, two-line sessions, each account with its own appearance and cover
- matrix: Megolm (Matrix encryption) between XMPP accounts and through the Matrix gateway, trusted as OMEMO is
- calls: MatrixRTC calls with Element
- telegram: Telegram secret chats (mtproto/1) as chats of their own
- web: OTR and Telegram secret chats and MatrixRTC calls work in the browser too
- devices: drafts, pins, windows and chat styles synced through the account's sealed store
- devices: encrypted history from your other devices by itself
- chats: pins for both, a line where a message was pinned, quick replies, polls, rooms you share with a contact, "@" over a room's mentions
- encryption: one way to verify a contact
- calls: a group call never goes unencrypted by itself
- linux: our own Flatpak repository, https://flatpak.another.im/

### Changes

- interface: a chat's or a window's picture is kept sealed in the account's own storage on the server (PEP)
- chats: the chat list's rows are 52 px with 40 px pictures again, as before PR [#185]
- messages: with messages picked, Forward and Delete are at the top on a wide window, floating buttons on a phone (PR [#194])
- interface: thin scroll bars (PR [#188])
- linux: Insert Emoji in a field's right-click menu (PR [#191])

### Fixes

- contacts: the name you give a contact wins everywhere: a contact renamed on this device no longer keeps its old name in the chat's header
- sign-in: the first-run Sign in button takes the whole press (PR [#200])

## 0.9.0-rc6 — 2026-12-01

Changes since 0.9.0-rc5. On libtacky 1.3.0-rc11.

### New

- web: OTR and Telegram secret chats work in the web client, as on the desktop. "Start secret chat…" for a Telegram contact is no longer greyed "Not available in the browser"
- web: Advanced settings' "Encryption in other networks" (Telegram secret chats, Megolm encryption) is shown in the browser too

### Changes

- rooms: a MUX room is one row in the chat list, its channels' unread and newest message on it; a press opens the room's page in the list's place. The fold ("Show channels" / "Hide channels") is gone
- rooms: Back, Esc or Android's back return from the room's page to the list where it was; leaving the room does too
- rooms: the room's page has the room's picture and name in the header with a chevron opening its menu (Room info, Invite link…, New channel…, Room settings…, Add to dock, Leave room), a search among its channels, and the lobby as a channel's line, "Lobby"
- rooms: on the page every category has a heading: a press folds it, kept on this device; "+" makes a new channel in it, for whoever may; a right-click opens its notification levels and Rename…
- rooms: a channel's right-click has Category… and a voice channel's options
- rooms: a voice channel lists who is in its call under it; on a desktop the call you are in has its bar at the foot of the channels
- rooms: a channel's header is a room's: "# name", its topic under it
- rooms: "Add to dock" makes the room a window of the dock, drawn by the room's picture: a small pill for unread, a tall one in front
- rooms: the panel beside a MUX chat is the room's Members alone, as a plain room's: the "Channels" button (#) and its panel are gone

### Fixes

- web: MatrixRTC calls can be joined; every join was refused with "this build has no MatrixRTC"

## 0.9.0-rc5 — 2026-12-01

Changes since 0.9.0-rc4. On libtacky 1.3.0-rc11.

### New

- calls: a MatrixRTC call has Deafen (the microphone off with it, back as it was after)
- calls: a member's tile has "Mute for me" (and "Unmute for me"), their sound off for you alone, their tile saying "Muted for you"
- accounts: with several accounts the composer shows the sending account's picture, ringed in the account's colour, where the account's name was; a tap, where another account has the same chat, opens "SEND AS" and switches the chat to the account picked (PR [#186])

### Changes

- accounts: the other marks of which account is which are gone: the colour ring on the chat list's pictures, the account's name after a chat's ("Account name in the chat list" in Settings is gone), and the ring round the account in front in the drawer (its tick stays) (PR [#186])
- contacts: "Refresh avatar" is on a person's page (More, after Pin chat) and on My profile's, no longer in a chat row's menu; a room's row and a room member's private chat keep it (PR [#184])
- chats: the chat list's rows are roomier: 58 px high, the picture 44 px (PR [#185])
- messages: reactions sit on the time line again, no line of their own: ours before the time, someone else's after it, wrapping only when they do not fit; still one pill per emoji (PR [#180])
- web: signing in on the server's page (OAuth) opens no window of its own any more: the tab goes to the page and comes back, and the sign-in finishes as the app loads again
- web: adding an account while others are signed in reloads the app on the way back; they reconnect by themselves

### Fixes

- calls: a MatrixRTC call's shared screen shows again; in 0.9.0-rc4 it never appeared
- calls: a MatrixRTC call says who shares with Watch (Stop watching once watched)

## 0.9.0-rc4 — 2026-11-30

Changes since 0.9.0-rc3. On libtacky 1.3.0-rc11.

### Closed issues

- media: a voice message being downloaded shows how far it is: a ring round its button and the percentage; it plays once it is all here ([#183])
- media: a voice message that gets no data for 15 seconds says "Stalled" and one that failed "Failed"; a tap on the button then downloads it again, from the start ([#183])

### New

- encryption: in an OMEMO chat where the other side uses Megolm, a card over the feed says so ("Pavel uses Megolm"; in a room the sender's name, else "A member uses Megolm") with Switch, asked first, and a close. The app never switches by itself
- encryption: an unverified device of a contact you verified gets no Megolm key until you verify or block it: the key review counts it ("1 unverified device of Bob can't read new messages") and Encryption information offers Verified or Blocked for it
- encryption: your own account's new or withheld devices are counted so too, and a new Megolm device on your account is said once

### Changes

- devices: drafts and pinned messages from 0.8 are kept, moved over at the first start; a secret chat's stay on the device
- rooms: there is no "Send without encryption…" in a MUX channel (the menu and the selection bar); a plaintext resend refused there reads "A channel takes encrypted messages only"
- rooms: a channel's padlock and its access sheet say "Not end-to-end encrypted" while it does not encrypt, never "Encrypted with OMEMO" over an open lock
- rooms: where a channel's guests with an account see the members' addresses, its access sheet and its settings tell the manager in one line, "Guests can see members' addresses here"
- calls: "Can't encrypt the call with Pavel. Anyone else who can't will join unencrypted too." names the participant
- calls: a "Call anyway" after the call ended joins nothing
- devices: the question about sharing history names the account when there is more than one ("Account: `<name>` · `<jid>`")
- media: played voice messages are remembered privately (salted, the salt in the encrypted store) and forgotten with the chat's history, with the account and at Start over

### Fixes

- web: a download or upload is no longer cut off after one minute while its bytes still flow: it ends "stalled" only after a minute in which nothing moved, as in the desktop and Android apps

## 0.9.0-rc3 — 2026-11-30

Changes since 0.9.0-rc2. On libtacky 1.3.0-rc10.

### New

- contacts: a contact's page lists the rooms you share with them, "Rooms in common": the rooms you are in whose occupants show them by their address, a press opening the room. A room that hides its people's addresses cannot tell, and is not listed

### Fixes

- linux: old pictures left on the window and the blinking header are gone, at little cost when idle. `ANOTHERIM_WEBKIT_DAMAGE=0` (or `all`) goes back to 0.7.20's way of drawing; `=1` is WebKit's own
- settings: the chat preview's band no longer cuts off the page title (PR [#182], by desa)

## 0.9.0-rc2 — 2026-11-30

Changes since 0.9.0-rc1. On libtacky 1.3.0-rc10.

### Closed issues

- chats: the pinned strip has its cross back: it unpins the message shown, asking first whatever kind of pin it is ("Unpin this message?", or "Unpin for both?" / "Unpin for everyone?") ([#174])
- media: voice messages play one at a time: starting one stops the one playing, in any chat or window, and a video message played with its sound too ([#181])
- media: when a voice message ends, the next unplayed one below it in the chat plays (your own are passed over); it stops at one already played, at the end, or when you pause ([#181])

### New

- rooms: a room with unread mentions has an "@" over its feed, how many on it: a press goes to the next unread mention, round again past the last; a right-click or a long press, "Mark all mentions as read". That moves the chat's one read point to the newest mention: what came after it stays unread, what came before it is read too
- encryption: the padlock's menu of a contact or room without OMEMO offers Megolm where the members have it ("Megolm", asked first)

### Changes

- settings: the search is behind a glass beside the title (on a phone in the sheet's header, or the list pulled down at its top), no longer a field over the pages
- settings: the list of pages is one flat list
- settings: a setting that depends on the one above stands in line with it
- rooms: a channel in Megolm mode is drawn as one from the start, its padlock the Megolm shield with the "M" mark; on a device with Megolm off it has no padlock (its composer says "Needs Megolm.")
- rooms: a Megolm channel's page and its Encryption window say how often its key changes ("A new key every 7 days or 100 messages", the channel's own periods)
- rooms: New channel's Megolm choice says "Keys go to each member device; only apps with Megolm can write or join voice" (it said "For Matrix guests and encrypted voice")
- calls: a Megolm voice channel's "Encrypted, not every device verified" names who, on hover: "Not verified: Ann, Bob", a participant with no Megolm device counted with them (no key goes to them)
- encryption: turning Megolm on that is refused says why in words ("The room is open to anyone", "The room hides its members' addresses", "Not every member has Megolm"...)
- encryption: why a key was withheld is said in the app's language
- encryption: a device gone from its owner's keys no longer counts as their Megolm device: a member left with gone devices alone reads "No devices with keys" and has no "Verify with emoji"

### Fixes

- chats: the chat list no longer fails to load when the store holds a message filed under no chat (one this device could not read, or a gap a catch-up left) (PR [libtacky #70])

## 0.9.0-rc1 — 2026-11-30

Changes since 0.9.0-beta13. On libtacky 1.3.0-rc9.

### Upgrading

- devices: beta data from builds before libtacky 1.3.0-rc9 is not migrated: set pins, wallpapers and workspaces (windows) again; old Telegram secret chats must be started again
- devices: pins, chat styles and windows can be changed at once after the upgrade: the waits "Moving your windows…" and "Still moving your synced settings" are gone

### Closed issues

- chats: a message pinned for both or for everyone puts a line in the chat where it was pinned, "Name pinned “text”" ("You pinned…" for your own), a press going to the message ([#176])
- notifications: someone else's pin, made while you are away from the chat, is a notification unless the chat is muted or quiet. "Pin for me" stays silent ([#176])
- gateways: a contact behind a gateway (Telegram, Matrix...) keeps the message field with "Send messages to strangers" off; only a message the server bounced asks first there ([#177])

### New

- stickers: a sticker pack's menu has "Copy pack link": its address, which "Import pack from address…" takes on another account (a restricted pack has none)
- rooms: New channel offers a Stage beside Text and Voice (speakers talk, the others raise a hand)
- rooms: who manages channels switches a voice channel's Stage, Cameras and Screen sharing from its menu in the room's panel
- interface: every dialog over the window resizes on a desktop: drag its edges or corners, and it opens at that size next time, per dialog; a double-click on an edge gives its own size back
- interface: the column beside the chat and the ☰ drawer widen and narrow by their inner edge the same way. At phone width nothing changes
- messages: reactions have a row of their own under the message, one round pill per emoji, the most given first, a tap toggling yours of it, yours filled; in a room each pill says how many gave it, in a 1:1 the givers' faces (PR [#180])
- messages: a pill's hover card lists who gave it, and the message menu's "Reactions" line lists everyone
- messages: a broadcast channel shows the reactions' counts alone (PR [#180])
- encryption: Megolm between XMPP accounts (megolm/0), no Matrix gateway needed: a 1:1 chat or a members-only room can be switched to Megolm from the padlock ("Megolm", beside OMEMO and No encryption; asked first, it cannot be undone; in a room, greyed with "Not every member has Megolm" where one has none). OMEMO stays the default
- encryption: files in a Megolm chat open as encrypted files
- encryption: a device gone from its owner's keys shows as "No longer used"
- rooms: New channel offers, where the server has Megolm channels, the encryption: OMEMO (default) or Megolm, fixed at creation
- rooms: a Megolm channel on a device without Megolm says "Needs Megolm."
- accounts: an account's danger zone has "Delete account…", which asks for "Yes, I want this. Yes, despite everything." typed and deletes the account on the server, then here

### Changes

- workspaces: workspaces are windows now, docked as on Haiku. Each another.im window has its own name, symbol, colour, filters, pins and notifications; the rail is the dock
- workspaces: "Open as a window" in a tile's menu, or the tile dragged well off the dock, takes it out as a window of its own; "Dock window" or its close button puts it back
- workspaces: "New window" (Ctrl+N, the Dock menu on a Mac) and an account's "Open in new window" make a window of their own
- workspaces: "Workspaces" in Settings is "Use multi window interface"; off, one window with every chat
- workspaces: the windows are this device's and no longer synced: the first start brings the workspaces over once
- workspaces: an empty window is no longer removed by itself
- web: a browser has no windows of the app's own: it has tabs
- workspaces: in the main window a pinned chat is pinned for the account, on every device; another window keeps pins of its own
- workspaces: "Edit workspace…" is "Edit window…", "Delete workspace…" "Delete window…", "New workspace" "New docked window", "Move to workspace" "Show in window", "Open new window" "New window"
- accounts: the drawer's head is two lines: the account's name with ▾ beside it, its status under it ("Online" while none is set)
- accounts: in the drawer's menu "Set status…" is the menu's first item, "XML console" sits after the line, and "Account ›" is gone
- accounts: each account in the drawer's list has its own ⋯ menu with "Disconnect" (or "Connect"), "Edit account" and "Add an account…"
- interface: the drawer's foot names another.im and libtacky with their commits and opens Settings
- interface: with one account and no workspaces there is no ☰, the title opens the drawer
- accounts: an account's page in Settings is headed as My profile is: the picture (a press changes it), the name renamed in place (the Name card is gone), the address and the state, then "My profile" and "Connection info"
- accounts: a session is two lines: the app, which copy of it, this device or when last seen; then the short fingerprint and its trust
- notifications: the warning that messages may not arrive is in Settings' Notifications alone, on every platform, with a triangle beside Notifications and calls in the list; the banner over the chat list is gone
- logs: "Log WebRTC internals" is gone: WebRTC's own log follows the log level, on at Debug and Verbose
- devices: encrypted history comes from your other devices by itself, with no emoji to compare: a device you verified fetches what it cannot read, and asks the other device once, "Allow this device to fetch encrypted history?" (Allow, Don't allow)
- devices: the account page's "Import encrypted history" button and its transfer screen are gone
- devices: the switch "Share missed messages between my devices" is now "Share history between my devices", with one line under it on where it stands and a switch per device ("Let Laptop fetch history")
- devices: Allow, and "Link a device", ask for the device's own unlock first: the fingerprint or screen lock on Android, Touch ID on a Mac, Windows Hello
- encryption: one way to verify a contact: the keys window's verify button offers "Verify with emoji" beside "Verify keys with a QR code" when they have a Megolm device; a Megolm device and the OMEMO device it is bound to are one row with one trust
- calls: a Megolm voice channel says "Every device verified" or "Encrypted, not every device verified", with no emoji code
- calls: a call of six or more says "A big call: sound and video may suffer", and one past eight people says "The call is full" as the join gives up
- encryption: "Matrix E2E encryption" is "Megolm encryption", "Reset Matrix cross-signing…" is "Reset cross-signing…", the shield's "Matrix · …" titles are "Megolm · …"; a Megolm channel's mark reads "Encrypted channel (Megolm)"; a Megolm chat's padlock menu between XMPP accounts says "Encrypted with Megolm" and offers "Encryption information" where a gateway's says "Matrix keys"
- encryption: a device that cannot get the account's verification keys says so in the account's Encryption window and in a Megolm chat's, with "Reset Matrix encryption keys" (asked first; nothing is reset without the press), in place of "Reset cross-signing…" while it shows
- encryption: turning Megolm on gives up after 30 seconds without an answer
- calls: a group call no longer goes unencrypted by itself, whatever the other app supports. Joining a call from someone whose app has no encryption asks "Call without encryption?" first
- calls: in a group call of three or more, someone whose app cannot encrypt the call with you is asked about the same way. "Call anyway" lets their part of the call go on, and the call screen says "Unencrypted"

## 0.9.0-beta13 — 2026-11-29

Changes since 0.9.0-beta12. On libtacky 1.3.0-rc8. A 0.9.0-rc1 was withdrawn before release; its changes are in this beta.

### Upgrading

- telegram: secret chats switch to a new version (mtproto/1), each a chat of its own. They need this app and a Telegram gateway on tackygram 0.5.0-rc10 or later; older apps get secret chats again only after updating. Chats you had are moved over, their messages kept
- devices: drafts, pins, chat tags, workspaces and appearance move once into a new encrypted store after the upgrade; until the first connect they wait: "Moving your workspaces…", and a change before that says "Still moving your synced settings" instead of overwriting them
- server: 0.9.0-beta12 and older are refused in encrypted voice channels once the server runs the new MUX
- rooms: old plain-text channel history shows as not encrypted

### Closed issues

- web: a guest can join a room from the browser ([#172])
- interface: one account menu for any number of accounts ([#173])
- chats: unpinning for both or for everyone asks first, and the pinned strip is mended ([#174], [#175])
- rooms: many fixes from the interop rounds ([interop #52], [interop #57], [interop #64], [interop #67])

### New

- interface: each account has its own appearance (accent and background, synced to your devices, "Publish appearance" off by default), and each chat picks Theirs, Default or My own ("Chat appearance…")
- devices: drafts, pins, chat tags, workspaces and appearance (your accent, background, profile style and cover) sync between your devices through one encrypted store
- calls: voice channels are end-to-end encrypted (the server's new default): "Waiting for keys…", then "End-to-end encrypted", in channels "Verified with OMEMO", elsewhere seven emoji to compare aloud
- calls: a voice channel whose encryption was turned off or weakened asks before joining; a camera or screen that cannot be encrypted is left out, never sent in the clear
- web: voice is encrypted too
- calls: "Mute for me" silences one participant for you alone
- android: swipe right to reply works too
- android: pull down once to show search, again to type

### Changes

- rooms: MUX channels are always OMEMO-encrypted (the lobby stays open): a channel works like an encrypted group chat, its members' keys under the padlock, with no switch to plain text and no encryption choice in New channel
- rooms: guests in channels are marked and encrypted to
- telegram: a secret chat's notifications, unread counts, pushes and blocks are its own, not the contact's
- encryption: MLS (group encryption in rooms and channels) is gone. It was off already; a channel that still requires it says "Needs a newer app."
- matrix: Matrix-encrypted MUX channels (Megolm channels and their Matrix guests) are gone. Such a channel says "Needs a newer app." Matrix chats and rooms through the gateway stay
- rooms: MIX channels (XEP-0369) are gone. An address that is one says "This app cannot join MIX channels."
- deltachat: Delta Chat through the mail gateway is gone, with its OpenPGP lock, account card, invites, groups and mail addresses in Add contact. A contact of the mail gateway stays an ordinary contact
- encryption: Telegram-style secret chats with XMPP contacts (experimental) are gone, with Expert settings' "Allow foreign E2EE in XMPP" and "Start secret chat (MTProto)…" on the padlock. A chat of it you already had shows as an ended secret chat, its messages kept
- encryption: "Start secret chat" offers OTR and, with Telegram contacts, Telegram secret chats
- workspaces: they are yours alone: nothing makes one by itself, and empty ones go
- workspaces: one "Use workspaces" switch, off after an upgrade from 0.8
- workspaces: an optional description shows in the header
- rooms: MUX rooms in the chat list are compact (one short line per channel, category headings and tabs, a category menu for notifications)
- calls: a minimised group call keeps a green bar
- notifications: a Quiet chat stays quiet on your other devices and in pushes too (no sound, mentions still ring)
- rooms: only explicit mentions count (a tapped @nick or a reply); the "Legacy mentions in MUC" setting brings back your nick anywhere in the text
- media: big pictures show a blurred preview until they are downloaded, and every picture is sent with a tiny preview
- media: pictures show a preview in Dino too
- desktop: menus open their submenus beside them
- messages: the message menu's views line comes last
- calls: a voice channel that refuses you says why in the service's own words
- encryption: MLS, MIX channels, Delta Chat and OpenPGP (OX), payments (XEP-0518) and stories (XEP-0501) wait for libtacky 1.4

### Fixes

- encryption: secret chats' drafts and pins stay on this device again: copies the upgrade put in your synced store are taken back and removed there, so a cleared secret draft no longer comes back
- workspaces: one set to notifications Off with an Unread, Muted or Offline contacts rule no longer mutes and unmutes its chats over and over
- notifications: an unmute made on another device is no longer undone at a start
- telegram: tapping the notification of a secret chat that lives on another of your devices opens the contact's chat, not an empty one
- media: pictures and media load fast, on first open and on reopen: the ones on screen come first
- linux: video previews play the first time
- contacts: removing a contact or bookmark closes its chat
- contacts: an address is checked before it is added or its link opened
- messages: a reply no longer shows the quoted line twice
- calls: a call from a contact added while this device was offline rings at catch-up
- workspaces: a workspace made on one device reaches the other on a busy server
- openpgp: 1 in 128 OpenPGP sends no longer fails

### Known problems

- calls: encrypted voice in Firefox and Safari is untested
- calls: the iOS app cannot join encrypted (pairwise) voice channels yet

## 0.9.0-beta12 — 2026-11-27

Changes since 0.9.0-beta11. On libtacky 1.3.0-rc6.

### Closed issues

- rooms: a room's private message waits for the rejoin after a reconnect, also one sent just as the connection comes back, fails clearly when refused, and after Retry shows sent only once it really went ([interop #52])
- messages: your own corrected line in an MLS room keeps its shield ([interop #39])
- logs: `--debug-level` / `--debug-file` win over the stored log settings for the run ([interop #40])

### New

- accounts: an account can be given its own name on its page ("Name and colour", once "Colour"), seen only by your devices

### Changes

- rooms: in Chats and your own workspaces a MUX room is one row with its channels under it, folded until you press the arrow beside it ("Show channels" / "Hide channels"); a room's own workspace lists the room and every channel as rows, the ones not joined dimmed
- rooms: a new room joins the text channels it was made with
- accounts: "Show account name in chat list" (Settings, Accounts) is off by default; the colour ring tells accounts apart
- chats: on a phone the workspaces' bar is away until you pull up; a pull down opens search with the keyboard
- chats: on a phone a swipe left from a row's end shows its actions, other sideways swipes switch tabs
- encryption: MLS rooms say "Setting up encryption…" while this device is not in the group yet
- messages: "Schedule message…" stays greyed in the send menu of an MLS room
- rooms: a new MLS channel in a MUX room is joined by its maker and shows at once
- rooms: joining an MLS channel no longer asks you to change your nickname
- files: files sent encrypted go up under a random name; under OMEMO 0.3 it keeps its extension so other apps still preview pictures
- media: no WebP thumbnails are sent

### Fixes

- android: the open chat comes back after every unlock, not only the silent one

## 0.9.0-beta11 — 2026-11-26

Changes since 0.9.0-beta10. On libtacky 1.3.0-rc5.

### Closed issues

- chats: new messages show again after a jump ([#171])
- chats: after a jump the arrow at the foot goes back to where you were reading, then to the newest ([#171])
- rooms: "Delete for everyone" on your own message ([#99])
- media: Forward… on one picture of an album sends it alone ([#144])
- media: "Save all" asks for a folder on the desktop ([#144])
- linux: Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y undo and redo ([#170])
- notifications: only messages that address you count as mentions ([libtacky #55])
- accounts: Change password works after a reconnect ([libtacky #59])
- telegram: a Telegram folder's workspace shows its groups and channels ([libtacky #56])
- rooms: a private message to a room member goes from inside the room; the device joins the room first if it only follows it or lost its seat in a reconnect, and a room that will not let it in shows "Not sent: you are not in this room" with Retry ([interop #52])

### New

- encryption: group encryption (MLS) beside a room: "MLS (group)" in the padlock's menu; files go up encrypted; nothing is scheduled there; a device just added reads what came with its welcome

### Changes

- workspaces: one workspace, "Chats", holds every chat of every account in place of "Everything" and always remains
- workspaces: a workspace has its own Appearance (theme, accent, wallpaper, shape), and an account keeps only its colour
- workspaces: on a phone, pull the list down for search and up past its end for the workspaces' bar
- notifications: one menu entry with "All messages", "Mentions only", "Quiet" (no sound, mentions still ring; the same on all your devices) and "Off…"
- accounts: the account menu of 0.8 is back (one account: the header opens it; several: the ☰ drawer holds it)
- desktop: start at login is off until you turn it on
- linux: WebKitGTK 2.54.3 (AppImage, Flatpak on GNOME 50), less idle CPU
- linux: the AppImage's HTTPS is checked against the system's authorities, its GIO modules are its own

## 0.9.0-beta10 — 2026-11-24

Changes since 0.9.0-beta9. On libtacky 1.3.0-rc4.

### New

- rooms: "Channel notifications…" on a channel (all, mentions or nothing; "Default for …" when the room set one) and "Default notifications" in room settings for those who manage channels (needs the MUX service with default subscriptions)
- workspaces: a workspace can take a room's channel categories: its channels under those headings show in it and leave it when moved

### Changes

- rooms: who joined, left or changed nick is a centred line named as in the members' list ("GLaDOS joined"), in channel rooms too
- rooms: in such a line offline members go by your name for them, else their nick or own name
- desktop: a click on the tray icon on Linux (StatusNotifierItem panels) and a double-click on Windows show or hide the window; the right click opens the menu
- settings: "Show workspaces" is in Settings, Appearance
- devices: data from a newer another.im shows a clear "install the newer version" screen

### Fixes

- messages: a notice of a kind the app does not know is a centred line, never an empty bubble
- rooms: inviting a member a members-only room already has no longer reports an error
- devices: faster unlock and fewer drops on a busy device
- contacts: a contact who approved you last sees your avatar and nick on ejabberd
- rooms: MLS rooms keep a member's new device
- chats: a room's row loses a channel's unread as soon as it is read

## 0.9.0-beta9 — 2026-11-24

Changes since 0.9.0-beta8. On libtacky 1.3.0-rc3.

### Closed issues

- devices: data written by a newer version of the app is refused and left as it was ("the store was written by a newer libtacky"), instead of being read half ([#162])
- backup: a backup no longer carries which version wrote the data ([#162])

### Fixes

- workspaces: they are no longer lost between your devices. A device that was away, or changed its list before it had read the other's, put its whole list over the other one; the lists are now merged workspace by workspace, and one removed on a device stays removed
- workspaces: turning "Show workspaces" off and on again keeps them all; it only hides the rail
- workspaces: an account's workspace from beta7 that you renamed is yours and stays; only the automatic per-account ones you never changed go

## 0.8.19 — 2026-11-24

Changes since 0.8.18, which is withdrawn. On libtacky 1.2.27.

### Closed issues

- devices: data from a newer version is recognised: "This data is from a newer version of another.im. Install the 0.9 beta again." Installed over a 0.9 beta, 0.8.18 opened the beta's data and listed only the chats that received something new; nothing was deleted, and the 0.9 beta lists them all again ([#162])

### Fixes

- chats: a chat list that could not be read after a reconnect keeps the chats on screen and is read again a few seconds later, instead of emptying until each chat's next message
- linux: when the system keyring does not answer (a locked keyring whose unlock window may be behind the app), the start screen says "Waiting for the system keyring…" with Not now or Cancel, and stops waiting after 30 s, instead of "Loading…" for ever
- android: version code 8041. 0.9 builds now use codes from 9000, so a 0.8 update can no longer install over a 0.9 beta

## 0.9.0-beta8 — 2026-11-24

Changes since 0.9.0-beta7. On libtacky 1.3.0-rc2.

### Closed issues

- accounts: a ☰ drawer, on a phone and on a desktop, in place of the account pictures: its head is the account you write as (picture, name, address, status); ▾ lists your accounts and "Add an account…". Picking one changes who you are, not the chat list. Under it: Set status…, Saved messages, Contacts, Calls, Settings ([#161])
- interface: the list header has one account button, not two ([#161])
- rooms: a room message's "Read by" list shows each reader's current name and picture, and follows a name change while it is open ([#160])

### New

- accounts: profile covers: a wide picture behind your avatar and name, shown on the drawer and on profiles (your colour while you have none). Set it in Edit profile: "Choose a cover…", "Remove cover"

### Changes

- workspaces: no workspace per account any more: "Everything" leads the rail. An account's workspace you never changed goes once; make one per account in the workspace editor if you want it
- interface: the list header is ☰, the list's name and the glass (the pencil on a desktop)
- interface: the gear, the account row and its menus went: "Change account" is the drawer's ▾
- accounts: "Disconnect"/"Reconnect", "Stickers", "Service discovery" and "XML console" are on the account's page (Settings, Accounts)
- chats: "Show workspaces", "Show groups", "Show search bar" and "Sort by name" are a right-click (long press) on the list's name
- rooms: rooms with channels are one plain row in the chat list: the room's lobby, with the other channels' unread on it. No nested channels, fold chevron or dimmed "Not joined" rows any more ("Show channels" / "Hide channels" are gone)
- rooms: a channel's menu on the room page has "Show in chat list" to give it a row of its own, "Channel · Room", the same on every device; a voice channel's row joins its call
- rooms: a channel's title opens the room page
- calls: calls made, answered or declined on another of your devices, and calls that came while this one was off, show in the chat here too
- calls: a call declined elsewhere reads "Declined on another device"
- chats: New chat shows no hint line under its field

### Fixes

- chats: a room no longer vanishes from the chat list after a reconnect whose first chat-list read failed (PR [interop #44])
- rooms: Accept on an MLS channel's invitation joins the channel, and a join that fails says why
- rooms: rooms with MLS no longer drop and re-add a member over and over or split into two groups
- chats: the chat list, MLS messages and the first start after an update are quicker
- linux: a locked system keyring no longer leaves "Loading…" up for ever. After a moment the page says "Waiting for the system keyring…" (its unlock window may be behind the app) with Not now or Cancel, and goes on by itself after 30 seconds

## 0.8.18 — 2026-11-24

Changes since 0.8.17. On libtacky 1.2.26. Withdrawn: take 0.8.19.

### Fixes

- rooms: a catch-up of a big room that brings files no longer reads the whole room again for each file (on a very big room this took seconds per file and could stall the catch-up)
- lock: the first unlock of an older or restored store no longer reads every room invite of the account again for each room it checks
- devices: catch-up after a reconnect does less work per room and per chat on accounts with many of them

## 0.9.0-beta7 — 2026-11-23

Changes since 0.9.0-beta6. On libtacky 1.3.0-rc1.

### Closed issues

- files: selection mode ticks files one by one: Forward… or Delete… only those ([#144])
- messages: one "Delete…" for all picked messages ([#144])
- calls: through Telegram no video is added to an audio call ([#153])
- calls: a call through Telegram shows the gateway's emoji instead of ours ([#156])
- calls: call notices show in the call's window ([#154])
- linux: the screen picker opens over the call window ([#155])
- messages: a jump to a message lights its whole row ([#152])
- chats: the latest-message button clears the scrollbar ([#157])
- desktop: "Start with the system" is in Settings on Linux and Windows ([#159])

### New

- workspaces: workspaces replace tags: a rail at the window's left (a bar on a phone) with one workspace per account, per room with channels and your own; each with a name, symbol, colour, notifications (also for push), rules (accounts, kinds of chat, domains) and its own pinned chats, synced to your other devices
- workspaces: your tags become workspaces
- rooms: guests: a room's invite link can be a browser link (`https://<web app>/m/ROOM/CODE`) where the room takes guests and its server names its web app
- rooms: "Invite a guest…" makes a meeting with its own link; live links are listed with Revoke
- web: in the web app a link opened with no account joins as a guest, nothing kept after Leave (PR [#150])
- rooms: end-to-end encrypted channels (MLS) in rooms with channels, text and voice; members join by invitation; devices checked against OMEMO
- web: voice channels work in the browser, and Share screen with its sound in desktop browsers
- messages: quick replies (XEP-0439)
- messages: polls
- chats: a chat has its own wallpaper and accent
- stickers: GIFs, saved, sent and played on a tap
- stickers: the Media sheet (Emoji, Stickers, GIFs)
- deltachat: Delta Chat through a mail gateway (experimental, PR [#124])
- devices: import encrypted history from another device of yours (PR [#116])
- devices: verified devices give each other the messages one of them missed (PR [#122])
- linux: our own Flatpak repository, https://flatpak.another.im/ (beta branch for betas)
- linux: a NixOS flake (PR [#142], PR [#158])

### Changes

- chats: the tab bar over the chat list shows All, Groups and your roster groups
- accounts: Disconnect keeps the account enabled; Reconnect brings it back at once
- rooms: rooms with channels are MUX (Multi-User eXchange) now
- rooms: Join room and New room are one dialog (Join | Create, details under Advanced)
- messages: the views row is atop a read message's menu
- desktop: the menus are tighter
- settings: the foot says `anotherim-js <version> (<package>)` and `on libtacky <version> (<system> <CPU>)`, details on hover
- interface: "Updating your messages…" shows once at the first start

## 0.9.0-beta6 — 2026-11-23

Changes since 0.9.0-beta5. On libtacky 1.3.0-beta6.

### Closed issues

- chats: the pinned bar follows the scroll, showing the nearest pin above where you are ([#145])
- chats: the tag bar scrolls with the mouse wheel and fades at an edge with more tags ([#146])
- chats: a chat's menu is in groups, Block… and Remove… last; "Open chat" and "Copy address" are gone, the address under the name copies on a click ([#147])
- messages: one order for every message's menu: "Copy" is now "Copy text", "Edit caption" is "Edit", our own message has one "Delete…" asking for everyone or this device, "Pin…" offers Pin for me / Pin for both ([#148])
- messages: a failed message gets a short menu with Retry ([#148])
- files: a right-click or long press on a picture or file opens that file's menu (Copy image, Save…, Copy URL, Delete from cache) ([#143])
- files: a message with several files has "Save all" ([#144])
- chats: the menus of the chat with yourself no longer offer Block…, Mute…, Start call and the like ([#140], PR [#141] by desa)

### New

- rooms: voice channels in rooms with channels: a row on the room's page with who is in it (muted, deafened, camera, Live screen, raised hand) and "N in voice"; a tap joins it in the group call screen, with Deafen, Share screen and, on a stage, Raise hand
- rooms: a "come to voice" invite offers Join
- rooms: moderators get each participant's menu: Mute, Stop camera, Stop screen sharing, Deafen, Make speaker, Move to…, Disconnect
- calls: a shared screen is watched only when you ask: "N is sharing their screen" with Watch brings it up big, "Stop watching" puts the grid back
- calls: leaving the room leaves its call
- calls: placing or answering a one-to-one call asks "Leave the current call?" first
- rooms: a new room or channel gets an address of your choosing (the "Address" field fills in from the name)
- rooms: a room you join or make gets a tag of its own with all its channels
- files: "Auto-download their files" in a person's menu lets someone's files come without adding them to contacts; the list is in Settings, Data and storage, and syncs to your other devices
- interface: Expert settings, "Custom CSS": your own stylesheet over the whole app, on this device only, with Reset; nothing loads from the network. Safe mode: `?nocss` in a browser, `--no-custom-css` on the desktop. How-to: docs/customization.md

### Changes

- rooms: every channel shows under the room in the chat list, the ones you have not joined dimmed ("Not joined")
- rooms: one press joins a channel and opens it, a voice channel's row joins its call
- chats: Appearance has "Show self contact as Saved messages" (on); off, it is your own contact and the account menu says "Chat with myself"
- messages: not connected yet, or reconnecting: Send and the record button are greyed, and a press asks "Send when back online?" ("Don't ask again"); Settings, Behaviour has "Send while offline"
- accounts: an account switched off says "Account is off"
- settings: "Chats" is now "Behaviour" ("Format text" and "Show stickers" moved to Appearance)
- settings: "Calls" and "Notifications" are one page, "Calls and notifications", its devices card headed "Calls" (was "Devices")
- settings: the version sits at the foot of the list, a tap copies it
- settings: Expert settings loses the Version information card and "Copy all"

### Fixes

- files: pictures and files a mutual contact sends in a room download by themselves again

### Known problems

- web: the app cannot share a screen in a voice call yet (it can watch one)
- android: a group or voice call has no ongoing notification yet (keep the app open during the call)
- android: a one-to-one call answered on another account from Android's own call screens runs beside the voice call
- calls: placing a one-to-one call leaves voice before the callee answers

## 0.9.0-beta5 — 2026-11-22

Changes since 0.9.0-beta4. On libtacky 1.3.0-beta5.

### Upgrading

- server: our own XMPP namespaces moved from `urn:tacky:…` to `https://ns.another.im/…`, as in libtacky 1.3. Push and scheduled messages need apushd 0.3.0 and the updated anotherim-server modules; the old names are deprecated and go in a coming release

### New

- rooms: rooms with channels: a room's channels sit under the room's row in the chat list, folded with its chevron
- rooms: the room's page lists its channels, members, how one joins and what you may do, with "New channel…", "Invite link…", "Room settings…", "Hats…" and "Leave room"
- rooms: the pencil's menu offers "New room with channels…" and "Join a room with channels…" when your server has the service
- rooms: an invite link opens the room's card before joining, a room that asks first says "Request sent"
- rooms: a channel's lock picks who may see and write: open, announcements, one hat, private
- files: a file you pick, take with the camera, drop, paste or share starts uploading at once: its tile shows a ring while it goes up and a retry arrow when it failed
- files: Send sends what is up straight away and the rest as soon as it is up; the cross stops the upload and nothing of it is sent
- build: the app builds against a prebuilt libtacky by version (`LIBTACKY_VERSION`; `LIBTACKY_PREBUILT=<dir>` or `pkg-config`; one of another version is refused). README, "Building against a prebuilt libtacky"; docs/packaging.md

### Changes

- interface: no "Reconnecting…" or "No network" box in the corner any more, nor "Retry now": the account's dot says it. A refused sign-in and "Another session took over" still show there
- interface: the smallest step of the interface scale is 85 % instead of 75 %; a 75 % pick becomes 85 %

## 0.9.0-beta4 — 2026-11-21

Changes since 0.9.0-beta3. On libtacky 1.3.0-beta3.

### Closed issues

- messages: Forward keeps a picture's or file's caption, also in encrypted chats ([#133])
- files: forwarding an album sends every file ([#133])
- rooms: in Members a contact's presence dot is the one the chat list shows ([#137])
- media: a video message stays inside its bubble at 150 % on a phone ([#135])
- files: a file dropped from another window brings another.im to the front, the caret in the message field ([#132])
- messages: a ">" line put first when editing a reply is shown ([#131])

### New

- chats: in a one-to-one chat a message's menu offers "Pin for both" beside "Pin for me"; both kinds at once, a pin for both filled, one for you an outline. Other XMPP apps see nothing of it
- rooms: hats are filled with their colour on Day and Night
- rooms: "New hat…" opens an editor with a name and a colour, and a pencil on each hat ("Edit hat") renames or recolours it

### Changes

- chats: the tab swipe on a touchscreen follows your finger, the next tab sliding in beside it
- chats: Close, Mute and Pin come out less by accident
- messages: in a one-to-one chat the reader in Read by is the contact's picture, not a letter

## 0.9.0-beta3 — 2026-11-21

Changes since 0.9.0-beta2. On libtacky 1.3.0-beta2.

### New

- calls: a short busy tone when the other side declines or is busy

### Changes

- rooms: a person's menu in Members keeps "Hats…" once the room has a hat. Owners and admins see the person's hats first (Take off `<hat>`, Give hat `<hat>`, ten at most), then "Hats…"; in a room without hats it is there but inactive
- chats: on a touchscreen a swipe from left to right is the next tag tab, always forward and round again, and the list slides
- chats: a swipe to the left on a chat shows Close, Mute and Pin (Unmute, Unpin when they apply). No other swipe switches a tab

### Fixes

- calls: the ringback while your call rings out is now heard: louder, with overtones laptop speakers play; on Android the phone plays it itself, on the call's sound

## 0.9.0-beta2 — 2026-11-21

Changes since 0.9.0-beta1. On libtacky 1.3.0-beta2.

### New

- rooms: in Members, owners and admins can make an offline person owner, admin or member, remove the membership, ban them, unsubscribe a subscriber and give them a hat, from the person's menu
- rooms: a person in the room gains Make owner, Make admin, Make member and Revoke moderator
- rooms: "Manage members…" in the room menu for owners and admins: Owners, Admins, Members and Banned as tabs, and Subscribers in a MUC/Sub room you moderate; find by name or address, add someone by address, Make owner / Make admin / Make member, Remove, Ban… (with a reason), Unban, Unsubscribe, Subscribe someone…. Never a change on yourself; a list your role may not read says so
- rooms: "Hats…" in the room menu (greyed with "This room has no hats" where the room has none); "Put on…" beside each hat puts it on anyone by address, offline members too

### Changes

- rooms: in Members "Offline" is now "Offline members", and each one says what they are (Owner, Admin, Member, Subscriber, Wrote here) and when they were last seen here
- rooms: the "Find someone" field of Members is hidden until the search button in the pane's header; Esc puts it away

## 0.9.0-beta1 — 2026-11-21

Changes since 0.8.17. On libtacky 1.3.0-beta1. The first beta of the 0.9 line; its own features arrive in the next betas.

### Closed issues

- media: your own voice messages' Play button is readable in Night ([#134])
- telegram: groups shown "deleted" after relinking are joined again ([libtacky #51])

### New

- rooms: Members also lists who belongs to the room and is not in it, under Offline, and keeps its list over a reconnect
- rooms: one person with two devices is one row
- rooms: hats (XEP-0317) show after names, and owners and admins can give and take them
- rooms: @-mentions offer offline people too
- rooms: group mentions (@admins, @owners, a hat) are drawn as chips
- accounts: My profile's Sessions show each session's key and trust
- calls: a contact who appears offline can be called, after a confirm
- messages: "Not sent: you blocked this contact" offers Unblock

### Changes

- contacts: a contact request carries your nick
- contacts: a contact's local time is a quiet row in Contact info
- interface: the server's messages come in your language
- chats: on a touchscreen Close takes a swipe and a tap
- chats: on a touchscreen other sideways swipes switch the tag tabs
- matrix: Matrix E2E encryption (Expert settings, Experimental) is on by default

### Fixes

- chats: a message written on another device no longer marks the chat read here
- messages: captions no longer repeat their link
- messages: a reply's quote is kept
- sign-in: passwords with accented characters sign in
- sign-in: a sign-in that failed for a moment is tried again
- sign-in: "Another session took over" stops the reconnect loop
- encryption: no false "Message not encrypted for this device" rows
- devices: your devices see a new install sooner
- chats: pinned messages follow you across devices, also when the pinned message arrives later
- android: unlocking the phone in an open chat no longer leaves it empty
- contacts: online state no longer goes stale after a reconnect; the chat list, Contacts and Contact info agree
- sign-in: a dotted name signs in (PR [#130])
- contacts: the Contacts window follows the account in use (PR [#129])

## 0.8.17 — 2026-11-20

Changes since 0.8.16. On libtacky 1.2.25.

### Fixes

- encryption: no more "[OMEMO] Message not encrypted for this device" rows that look sent by you, and no "N encrypted messages can't be read" for them: they were delivery and read receipts from your own device that had an old list of your devices
- devices: your devices see a newly installed device of yours sooner, and a device that has stayed silent for a long time is left out of sends until it writes again
- sign-in: a name with a dot (ann.smith) signs in as that name at the provider
- contacts: the Contacts window follows the account in use
- contacts: a bookmark being edited stays with its own account

## 0.8.16 — 2026-11-19

Changes since 0.8.15. On libtacky 1.2.24.

### Changes

- contacts: a contact's local time is one plain row in Contact info: "Local time (EEST)" over "10:51 PM (2 hr ahead)"
- contacts: in the chat a contact's local time is off by default; Appearance has "Show contact's time in chat" for the night line "The time for Pavel is 2:31 AM"
- android: a contact request's push says "Wants to be your contact" (with the line it carried) instead of "New message"
- android: a message's notification names the chat once, not a second time as "name (address)" above the messages

### Fixes

- android: Answer on a Bluetooth headset, in a car or on a watch opens the call screen as the notification's Answer does, over the lock screen too, also for a call that rang from its push before the app had it
- calls: a call answered on another device no longer rings the phone again when the app catches up afterwards, and leaves one call row, not two
- android: Answer or Decline pressed on one call's push is not carried over to the caller's next call
- android: two calls ringing at once both keep their notification
- android: a caller's picture arriving late no longer turns a video call's ring into a voice call's
- android: a call answered elsewhere stops ringing on a watch or in a car while the app is open too
- files: a file offered directly that the other side let expire still arrives, by upload
- rooms: a room that asks for a CAPTCHA is not joined again behind your back while the question waits for you
- linux: on GNOME the clock follows Settings' 24-hour/AM-PM switch even where a Formats region is set
- linux: a call's end on another device takes down only the call's notice, not a message from the caller that came after it
- chats: reading a chat while a long first sync runs, or after the connection dropped during one, marks it read after a few seconds instead of only once the sync ends
- chats: a chat whose place could not be put back after unlocking opens at its newest messages
- stickers: Copy on a sticker copies its emoji alone again, as before 0.8.14

## 0.8.15 — 2026-11-18

Changes since 0.8.14. On libtacky 1.2.23.

### Fixes

- calls: calls ring on a device whose clock is a few minutes off; the server needs to answer the time (XEP-0202, ejabberd's mod_time)
- messages: messages that arrive while the app catches up keep their order on such a device
- messages: a reply in a room that keeps no archive carries its quote again

## 0.8.14 — 2026-11-18

Changes since 0.8.13. On libtacky 1.2.22.

### New

- messages: who read: an eye with a count under every message someone read, in rooms and in one-to-one chats. Hover for faces and names, tap for the list with the time each person read; "N views" in a message's menu turns the menu into that list
- messages: "Show who read" in a chat's details hides it
- stickers: a sticker can be sent as a reply, and a reply to a sticker quotes it

### Changes

- privacy: read receipts in rooms go only to private rooms; a new "Read receipts in public rooms" switch under Privacy sends them everywhere
- contacts: one step each side: adding someone also lets them see you, accepting a request asks for theirs back
- contacts: a request can carry a short message, makes a notification, and the chat stays in the list with "Contact request" and "Added to contacts" lines
- android: a ringing call is the system's call notification again, pinned with Decline and Answer, also on the lock screen
- android: one call screen for every phase, Decline red on the left, Answer green on the right
- messages: "Copy link" in the message menu copies only the address
- rooms: a room's sign in the chat list is two filled figures

### Fixes

- chats: the place in a chat is kept over a phone lock and unlock
- chats: a chat with unread messages opens at the first of them without marking the rest read

## 0.8.13 — 2026-11-18

Changes since 0.8.12. On libtacky 1.2.21.

### Changes

- contacts: Contact info's "Local time" names the zone, "01:08 (EEST)", and has a moon at night where they are (21:00 to 06:59), a sun by day
- contacts: a one-to-one chat says "It's 2:39 AM for Pavel" in one quiet line above the composer while it is night there, with a close for the rest of the day
- interface: times follow your system's 12- or 24-hour clock (Linux, Windows, macOS, Android), not only the language
- files: a file a contact sent directly and another device of yours took is one row, "Received on another device", without the "(file offered directly)" line under it
- files: an offer its sender gave up on says "Offer expired"

### Fixes

- calls: answering on one device stops the others ringing. A phone that rang from the push alone rang on for half a minute; it now stops when the server says the call was taken (a new "call ended" push, which needs anotherim-server master ae9f194 and apushd 0.2.2), or as soon as it reads that from the archive
- calls: a push arriving late for a call already over rings nothing
- calls: no call rings longer than the caller's offer (60 s)

## 0.8.12 — 2026-11-18

Changes since 0.8.11. On libtacky 1.2.20.

### New

- desktop: the app builds and runs on OpenBSD 8: no calls, no tray icon and no hand-over of a second launch there yet (PR [#128])

### Changes

- rooms: your message shows two checks once anyone has read it, and no eye any more. Its menu starts with "N views" and the readers' pictures; tap that line to see who read it. One-to-one chats keep the eye
- interface: every picture is round: a room's or a channel's no longer has square corners
- chats: a chat's signs stand before its name, not after it: a room's, channel's or group's two people, a private message's bubble and a secret chat's lock
- settings: in Expert settings the Version row reads "0.8.12 (commit)", no longer the previous version plus a count

### Fixes

- rooms: a device that fell out of a room while your other device stayed in notices within seconds, joins again and reads what it missed
- rooms: a failed join of a room you joined is tried again
- rooms: your own reads reach the room again
- rooms: a room's notice tapped opens the room, never a one-to-one chat with the room's address, also before the room is on the chat list; such a chat left by an older version gives way to the room
- android: two pictures pasted one after the other both go
- files: Retry of a file that can no longer be read says so
- messages: after editing a message the edited words no longer come back into the input field

## 0.8.11 — 2026-11-17

Changes since 0.8.10. On libtacky 1.2.18.

### Fixes

- telegram: the two-step password typed while linking the account stays hidden after Enter, as dots, while it is sent (PR [#121], tlasol)
- messages: a long message in the input bar no longer grows over the chat: the field grows to eight lines, or less with the keyboard up, then scrolls within itself with the caret in view

## 0.8.10 — 2026-11-17

Changes since 0.8.9. On libtacky 1.2.18.

### Closed issues

- messages: a /me from a contact with no name and no nick of their own reads "* alice waves", not "alice@example.com waves", in the chat, the chat list and the notification ([#118])
- messages: a reply's quote, the reply banner, a thread's faces and a forward's bar name such a contact the same way ([#118])
- rooms: Join room fills Service with the room service the server announces, the others as suggestions, and guesses `conference.<domain>` only when it names none ([#119])
- rooms: a service that refuses Discover is said not to answer instead of "Couldn't list rooms." ([#119])

### New

- notifications: push for accounts on other servers: where the account's server has standard push (XEP-0357) but no push service of ours, turning push on registers with another.im's public one, and the account's push row says "Push through another.im"
- notifications: such a push's notices say "New message" and the account, never who wrote or what; on Android they wake the app to fetch

### Changes

- notifications: the page of an account on a server without push says so in one line instead of two drawn over each other, and no longer offers a Retry that could not help (the app looks again at the next connect); the delivery check drops that Retry too

### Fixes

- files: accepting a file a contact sends straight to your device shows its progress at once; Accept and Decline no longer stay on the message while it comes (PR [#120], tlasol)

## 0.8.9 — 2026-11-17

Changes since 0.8.8. On libtacky 1.2.16.

### Changes

- messages: in a room a reaction always shows how many gave it, a lone 1 too; in a 1:1 it shows no number but the small pictures of who gave it, yours and theirs side by side on the same emoji

### Fixes

- web: on iPhone, signing in by OAuth works in the home-screen app. The provider's page opens in the app's own window, and the sign-in is finished when it comes back
- web: on iPhone, turning on push in the home-screen app no longer fails with "Failed to store record in an IDBObjectStore"
- web: on iPhone, a chat full of photos no longer gets the tab closed with "A problem repeatedly occurred": pictures are scaled two at a time, and moving an older store to the new one copies it piece by piece
- web: on iPhone, a long read back through a chat keeps only the pages around what is on screen
- web: on iPhone, GIFs play only while on screen, three at a time at most
- web: on iPhone, the store keeps fewer files open
- web: messages are confirmed to the server as soon as they are stored, so a tab closed during a catch-up is not sent them all again

## 0.8.8 — 2026-11-17

Changes since 0.8.7. On libtacky 1.2.15.

### Changes

- messages: the last five emoji picked with "+" stay on the reaction bar after the usual six, newest last; a sixth pushes out the oldest

### Fixes

- rooms: a room that asks a CAPTCHA (such as discuss@conference.another.im) is joined again; following the room for push took the join's place
- rooms: a room's CAPTCHA questions no longer show up as a 1:1 chat with the room
- rooms: New chat with a room's address joins the room
- rooms: a link or notice naming a room you are in opens the room, not a person's chat

## 0.8.7 — 2026-11-16

Changes since 0.8.6. On libtacky 1.2.14.

### New

- desktop: on Windows and Linux, closing the window keeps another.im running in the tray, connected, with its notifications ("Stay connected when closed" is on by default where a tray icon is shown)
- desktop: on Windows and Linux it starts hidden in the tray at login ("Start with the system" on by default once the tray icon is shown)
- desktop: without a tray icon a start at login shows the window and closing it quits
- desktop: a choice about these two already made is kept; the installer's "Start with Windows" box left unticked counts as one

### Changes

- windows: the delivery sheet says when Windows has the app's notifications turned off, and that the tray keeps the app connected

### Fixes

- desktop: a login entry left by a moved AppImage or portable copy now starts this copy

## 0.8.6 — 2026-11-16

Changes since 0.8.5. On libtacky 1.2.14.

### Closed issues

- files: a large file (hundreds of MB) is sent and saved without passing through the window, so it no longer turns black ([#112], [#113])
- files: Save moves the file to the place you pick ([#112], [#113])
- files: a file with a Cyrillic or other non-Latin name keeps its name when sent, saved or opened, instead of underscores ([libtacky #39])
- files: Retry on a direct file the contact declined offers it to them again ([libtacky #38])
- files: a folder dropped on a chat is refused at once ("Folders can't be sent"); files dropped with it are still attached ([#114])
- chats: a new tag shows only in the account it is made in; its Accounts card picks one, some or all ([#108])
- chats: older tags keep showing everywhere until edited ([#108])
- chats: New chat with "Add to my contacts" off opens the chat ([#107])
- chats: an xmpp: link in a message opens on that chat's account ([#109])
- languages: the history error pill is translated ([#110])
- desktop: the chat list's divider moves from where it is when grabbed again ([#106])
- interface: a text selection let go over the dimmed background no longer closes a sheet ([#115])
- desktop: Windows and macOS no longer suggest a UnifiedPush app ([#111])

### Changes

- chats: the tag bar starts with All, Unread (unread or marked unread) and Groups in every account; "All chats" is now "All"
- chats: Telegram groups and channels and Matrix rooms wear their network's badge (PR [#104])
- interface: the right column (details, people, Contacts) sits under the chat's header, which keeps the window's whole width (PR [#105])
- settings: "Send files directly" is now "Always send files directly" in Expert settings, Experimental ("May break normal file sending."). "If the upload fails, send directly" stays where it was
- settings: the version line reads "libtacky version: 1.2.14 (commit)"

### Fixes

- telegram: linking by phone no longer starts over when the app goes to Telegram to read the code and comes back, so the code is taken
- telegram: a file whose upload through the gateway fails is sent once more through your own server
- telegram: a scheduled file's upload slot is asked for the time it goes
- telegram: a picture or sticker the server answers "busy" (429/503) is asked again
- desktop: a message into the open chat of a minimised or left window notifies again
- desktop: the app's own Save dialog, file chooser or call window does not count as away
- files: files are encrypted and decrypted piece by piece
- devices: storage faults during catch-up are kept, not lost
- devices: a quicker reconnect check after sleep

## 0.8.5 — 2026-11-12

Changes since 0.8.4. On libtacky 1.2.13.

### New

- privacy: "Hide my IP address from contacts" in Settings, Privacy (off by default). Calls and direct files then go through your server's relay only, so no contact learns your address. It needs a server with a TURN relay; without one the switch cannot be turned on, and a call says "Can't call: your server has no relay"
- rooms: follow a room without joining it, where the server offers it (MUC/Sub: ejabberd and servers built on it). Join room offers "Follow" beside "Join"; a room's menus offer "Follow without joining", "Unfollow" and "Leave, keep following"
- rooms: a followed room is listed with a "Following" mark, and "Join to write" joins it
- rooms: joined rooms on such a server are followed by themselves too, so their pushes reach a phone whose app is closed ("Follow rooms for push" in Expert settings, Experimental turns that off)

### Changes

- privacy: a file a contact sends straight to your device (not through the server) waits for your tap on Accept, from anyone. Accepting it tells the sender your address, so it is never done by itself
- privacy: nothing asks Google, Microsoft or Apple about the app's own pages any more: Android's WebView runs no Safe Browsing lookups and sends no usage metrics; Windows' WebView2 makes no SmartScreen reputation checks; macOS's web view shows no fraudulent-website warning (its lists came from Google)
- android: in the Google Play build Google's push is never chosen for you. With no UnifiedPush app installed, the delivery step offers "Use Google push", "Stay connected (no push)" and "Install a push app"; "Push through Google" in Settings, Notifications changes it later
- android: a phone that already pushes through Google keeps doing so, with the switch on
- web: allowing notifications no longer turns push on. Push has its own switch, "Push through Google" (or Mozilla, Apple, Microsoft: the browser's push service), off until you turn it on; the old "Notifications" switch now only asks for the permission
- web: a browser already registered for push keeps it, with the switch on
- settings: "Show status dots and network badges" is two switches, "Show status dots" and "Show network badges"; turned off before, both stay off
- settings: these two, "Show avatars in chats" and "Where dialogs open" moved from Settings, Chats to Settings, Appearance, in a card headed Chats
- interface: the status dot and the network's badge are the same size, set the same way on the picture's circle
- calls: a call's security code covers every stream's key
- files: pictures you send carry a JPEG preview (PNG when the picture has transparency) instead of WebP, so clients like Dino 0.5 show it
- build: the unused `AUTH_PASSWORD`, `AUTH_MODERN` and `AUTH_SSO` build overrides are gone (`AUTH_SOURCES` remains)

### Fixes

- chats: your own /me line is shown with your name, not your address
- rooms: a bookmark the server refuses is put back and never sent again

## 0.8.4 — 2026-11-12

Changes since 0.8.3. On libtacky 1.2.12.

### Security

- matrix: only your own gateway's events are read. This and the next four lines are fixes of the device's security audit; Matrix is experimental, off unless turned on
- matrix: a contact's changed master key ends their verified state
- matrix: room keys reach every member's device in large rooms and stop reaching members who left
- matrix: a late-decrypted edit can no longer rewrite someone else's message
- matrix: a scheduled message into an encrypted Matrix chat is refused instead of sent at once

### Changes

- desktop: the update check is gone (it contacted the forge daily). Settings no longer shows "another.im {version} is available" at its foot; a leftover update-check.txt is deleted at the first start

## 0.8.3 — 2026-11-11

Changes since 0.8.2. On libtacky 1.2.11.

### Security

- files: a picture's thumbnail in an encrypted message is never asked from the sender's server in the clear; the app draws it from the file
- sign-in: a server reached under a certificate exception that asks for a weak password hash (under 4096 SCRAM rounds) is refused

### Changes

- messages: reactions have the same rounded corners as the message bubble
- telegram: files to Telegram contacts and groups go through the gateway's own upload when it offers one (tackygram 0.5), and fall back to your server's if that fails
- telegram: albums to Telegram contacts and groups stay one album
- messages: reactions on posts are shown only when the server vouches for who left them
- rooms: joining a contact's address as a room says "This is a contact, not a group chat"

### Fixes

- notifications: the banner over an account's chat list warns for that account's own push registration, no longer for another account's
- notifications: a disconnected account no longer keeps the answer at "Checking…"
- accounts: after Disconnect an account's row says Disconnected and the menu offers Reconnect
- search: switching accounts closes a search typed above the chat list
- files: downloads a server answers "too busy" (429 or 503) are tried again after the wait it asks for
- contacts: avatars published as links load four at a time and fall back to the picture stored beside them
- backup: backups made by 0.8.1 or earlier that held a message stamped at time zero restore again
- contacts: a contact's mood or location removed while you were away is cleared
- files: files sent through Prosody's proxy finish
- files: an album's caption follows every file

## 0.8.2 — 2026-11-11

Changes since 0.8.1. On libtacky 1.2.9.

### Closed issues

- messages: "Delete for everyone" and an edit that did not go say so ("Message not deleted: …", "Edit not sent: …") ([#99])
- messages: an edit the other side refused is put back ([#99])

### New

- files: "Never send files unencrypted" (Settings, Privacy), on by default. Every file you send is stored encrypted on the server, in chats without OMEMO and in groups too
- files: without OMEMO the key travels in the message, so the file is encrypted at rest on the server, not hidden from whoever runs it
- files: older and web clients may show such a file as a link they cannot open; Telegram contacts need tackygram 0.4.3 or later
- files: "If the upload fails, send directly" (Settings, Data and storage), on by default. A file your server will not take goes straight to the contact's device when one is online; off, the app asks first. Never in groups or to Telegram or Matrix contacts

### Changes

- messages: forwarding an encrypted file into a chat without OMEMO says the server can read the file's key
- encryption: a secret chat shows only its own messages, no longer the contact's older encrypted history
- encryption: a secret chat is listed among the newest from the moment it starts
- encryption: a secret chat nobody answers ends after a minute with "Romeo did not answer" (or "could not be reached") instead of waiting for good
- rooms: the People button shows how many are in while the members pane is closed
- chats: the chats a tag lists by hand are chips under a caption
- chats: ticking chats no longer scrolls the picker back to the top
- interface: settings subtitles, dialogs and notes say one short thing or nothing
- interface: menu entries keep the ellipsis only where a dialog asks for more ("Details", "Find people", "View log")
- settings: the version information is three lines, then the log, then Experimental
- settings: the Privacy page's first section has its title

## 0.8.1 — 2026-11-11

Changes since 0.8.0. On libtacky 1.2.8.

### Closed issues

- android: a long press on a chat row or the account row keeps its menu open until the finger lifts; on Android 16 with a longer touch-and-hold delay it flashed and closed ([#98])

### New

- messages: "/me waves" is drawn as an action ("* Olga waves") in the chat, the chat list, replies and notices (XEP-0245)
- messages: custom reactions, any emoji. The reaction bar on a message's menu ends with a new "+" button ("Add reaction") that opens an emoji picker: search in your language or English, a skin tone it remembers, the emoji you picked there last, and Unicode's groups

### Changes

- rooms: one invitation instead of two. The app makes the person a member where it can and sends a direct invitation (XEP-0249), which carries a fallback text for clients that do not know it; where membership cannot be granted it invites through the room instead
- rooms: an invitation in a chat is a card with Join and Decline, also after a restart or a catch-up
- encryption: the line for messages this device cannot read is one short centred line again: "2 messages could not be decrypted" when all of them failed, else "N encrypted messages can't be read on this device"; the split by reason is in the sheet a tap opens
- stickers: "Save sticker" and "Add sticker from link" put a PNG or JPEG into your pack as a still WebP of at most 512 px, as adding a file already did, so the Telegram gateway sends it as a sticker. A GIF or WebP goes in as it is
- privacy: "Keep metadata for legacy clients" is off unless you turn it on, so a file sent under the older OMEMO 0.3 no longer carries its name, size and type in the clear. A choice you made before is kept
- contacts: online shows the same green for every contact, a Telegram contact's or an XMPP contact's

### Fixes

- rooms: an invitation to a members-only room that came while you were away no longer shows the room as a contact ("Not available") whose messages bounce
- rooms: a chat an earlier build filed that way is put back as the room's after the first catch-up
- android: the notice for a room's invitation opens the room and goes away once the room is read
- rooms: the read eye on a message one occupant read names that reader, as it does for two or more

## 0.8.0 — 2026-11-10

Changes since 0.7.21; the versions 0.8.0-beta1 to rc10 below tell more. On libtacky 1.2.7.

### Closed issues

- linux: a two-finger pinch on a touchscreen no longer zooms the whole app ([#96])
- rooms: a destroyed room is marked at once, not after a restart ([#95])

### New

- chats: tags as tabs over the chat list (People, Groups, Channels, Bots and your own), pinned chats in your own order (Ctrl-drag on a desktop, synced), a swipe to close a chat, search behind its button
- rooms: New private group (OMEMO, members only) and New public channel from the pencil
- rooms: Room settings for an owner
- rooms: a destroyed room says so
- rooms: a room's owner sets, changes or removes the room's picture from Room details: tap the picture, or the chip under it (XEP-0486). Everyone else sees the picture as before
- encryption: one "Start secret chat" for OTR with SMP, Telegram-style MTProto between two another.im apps, and a Telegram contact's own
- encryption: "OMEMO keys", a list with each key's own trust
- encryption: "Only devices with modern encryption" per chat
- files: files Kaidan sends encrypted (XEP-0448 with AES-CBC) open on a tap
- files: the key of such a file never goes into a log or, when forwarded, into a chat that is not encrypted
- messages: Clear history and Delete locally act on this device alone, kept apart from Delete
- messages: a send that missed someone says who
- calls: add video to an audio call, share the screen on Linux and the web, Bluetooth headsets and the system's call screen on Android
- accounts: Change password… changes the password on the server
- accounts: Disconnect per account replaces the offline mode
- desktop: native notices with Reply on Windows and macOS, less CPU at idle on Linux, a daily update check
- files: Jingle file transfer with Dino and Conversations

### Changes

- messages: reactions are one pill on the line of the time and the ticks
- files: auto-download comes from mutual contacts only (each of you sees the other's status), pictures and stickers alike; both settings say so
- settings: Encryption moved to Data and storage; "Privacy and security" is now Privacy, with a History card (Preserve complete history, Keep history on the server, Let the server delete retracted messages)
- interface: dialogs open beside the chat or as popups
- messages: Delete locally is the last item of a message's menu, past a divider, and the last button of the selection bar, away from Delete (for everyone)
- encryption: OMEMO keys in a narrow column or on a phone: each key's trust word sits on its name's line, the key under both
- encryption: a trust menu near the window's bottom edge opens above its button instead of over it
- files: a file shared with encryption this app cannot open says "Encrypted in a way this app cannot open" and offers no Download
- devices: while none of your other devices is marked Verified, a line says that encryption settings and key trust sync only with a Verified one
- rooms: a message a room moderator removed reads "Removed by {nick}" and the reason when there is one, not "Message retracted"; it stays so after a reload
- rooms: a room that refuses your nickname itself (too long, not allowed) offers "Change my nickname…" beside Try again; the room's own words stay the reason
- rooms: invitations go as XEP-0249 direct invitations, and also through the room where only the room can let the person in
- rooms: an invite a room relays from someone known only by nick is shown to accept or decline instead of dropped
- encryption: call invites, timers and retractions go inside OMEMO 2
- encryption: a group call invite that came unencrypted is answered unencrypted
- android: lock and unlock keep the connection; lighter reconnects
- android: notices with Reply and Mark read, gone once read elsewhere
- devices: a catch-up loses nothing and fetches only what was missed
- devices: a key's trust taken back is synced to your other devices
- build: SQLCipher 4.20 and LibreSSL 4.4

### Fixes

- messages: a link in a message ends where its words do: a blank that only looks like a space (a Hangul filler, the Braille blank) no longer runs the address on into the words after it, which opened a wrong page
- rooms: a room invite's row, preview, notice and XML view never show the room's password
- files: a file downloaded before shows Save, not Download, after a restart or when its chat is opened again
- settings: on a phone a choice's segments wrap between words and never break one ("Largest image fetched" read "Unlimite d")
- web: in group calls the others are heard (each one's sound was received but never played)
- rooms: Accept on an invitation, and an xmpp:?join link, open the room, not a chat with the room's address
- rooms: Decline answers the invitation the way it came and leaves no unread row
- rooms: Ban, Grant membership, Revoke membership and Mention name the member's bare address
- android: while the phone is locked the app asks for nothing that needs the unlocked messages, so no request fails behind the lock
- web: a microphone that never opens ends a call or a voice note with "The microphone did not open in time." instead of hanging
- calls: a hang-up reaches the other side even when the audio device is slow to close
- messages: View XML of your own sent message shows what was sent
- messages: fixes with Prosody, ejabberd, MongooseIM, Conversations, Dino, Gajim and Kaidan

## 0.8.0-rc10 — 2026-11-09

Changes since 0.8.0-rc9. On libtacky 1.2.4.

### New

- rooms: New private group… and New public channel… in the pencil's menu, and the phone's Write button now opens that menu
- rooms: a private group takes a name and members and is OMEMO encrypted, members only
- rooms: a public channel takes a name, an address and a description and can be found in the directory
- privacy: "Let the server delete retracted messages", per account, on by default: off, nothing about a retraction in an OMEMO 2 chat leaves the encryption and the server keeps the encrypted original

### Changes

- messages: reactions sit on the line of the time and the ticks as one small pill: one kind shows its emoji and count; two or more fold into the most given and "+N", a tap opening the whole list
- chats: the pencil is titled "New chat, group or channel" (was "New chat")
- messages: Forward has a tilted paper plane icon
- notifications: with the window in front, a message in another chat is notified too; the chat on screen stays quiet with its soft sound
- rooms: a room's notification setting is also written in XEP-0492's form for other clients

### Fixes

- rooms: a room made by typing a new address into Join room is unlocked at once (an instant room), so others can enter it
- calls: calls work with peers that do not multiplex RTCP

## 0.8.0-rc9 — 2026-11-08

Changes since 0.8.0-rc8. On libtacky 1.2.3.

### Security

- linux: a drag that starts in the app's own window is no file drop, and no drop reads your keys or the app's own files
- files: Open no longer hands a received Tcl, Lua, AutoHotkey or AutoIt script or a Windows provisioning package to the system
- calls: a call's video is read only from the app's own frame streams
- android: the lock's kind is passed to the page quoted

### New

- chats: on a desktop, pinned chats can be put in another order by holding Ctrl (Cmd on a Mac) and dragging a pinned chat up or down among the pinned ones; a line shows where it will land, Esc calls it off; the new order is synced to your other devices

### Fixes

- files: a download or upload in progress redraws only its own row, at most ten times a second
- contacts: strangers' notices and stored avatars take only so much room
- chats: a reader paged back keeps their rows and place through a reconnect or catch-up
- encryption: a secret chat's pin keeps its place across devices

## 0.8.0-rc8 — 2026-11-08

Changes since 0.8.0-rc7. On libtacky 1.2.2.

### Changes

- files: pictures and stickers download by themselves only from contacts
- files: a room's member is not a contact for this, even one in your contacts, so a room's pictures and stickers, and those of its private messages, wait for a tap
- files: your own server's services count as contacts, so its sticker catalogue and packs show their stickers by themselves; another server's services, and people on your server who are not your contacts, wait for a tap
- settings: Settings, Chats' "Auto-download stickers" (Everyone, Contacts, Never) is now one switch, "Auto-download stickers from contacts", on by default; off, every sticker waits for a tap. A stored Everyone becomes Contacts when the app starts
- rooms: a destroyed room says so: "This room was destroyed" under its name in the header and in the row menu, its name struck through in the list, and over the message field Remove and, when the owner named a new room, "Go to the new room", in place of Join, which would make the room again

### Fixes

- rooms: a room found gone at sign-in says so too, and is not made again empty
- chats: clicking the chat that is already open no longer reloads it
- rooms: a room joined while the link was down waits for it instead of giving up
- messages: a draft holding a character XML cannot carry is published without it

## 0.8.0-rc7 — 2026-11-08

Changes since 0.8.0-rc6. On libtacky 1.2.1.

### Closed issues

- accounts: "Change password…" in a new "Password on the server" card changes the password at the server ([#94])
- accounts: the Password field above that card is now "Stored password" ([#94])
- contacts: Extended away and Free to chat have their own colours on the chat list's header dot, the line under your name, a chat's header and a contact's info, as in Set status ([#91])
- chats: with messages picked, a right click on the empty space opens the Selected bar's actions ([#93])
- contacts: a stranger's message dropped with messages from strangers off shows in the chat list with Add contact and Dismiss ([#85])
- media: Full screen over a playing video goes on from the same moment and the bubble's player stops, one playback ([#87])
- messages: a bounced message clears its failure when the peer's receipt comes ([libtacky #20])
- rooms: rooms without a bookmark name take the name they announce themselves ([libtacky #21])

### Security

- messages: security and correctness fixes from the interop tests, in libtacky 1.2.1

### New

- encryption: "Only devices with modern encryption", a switch on a room's details and a contact's info while the chat is encrypted with OMEMO: on, messages go only to devices with OMEMO 2; off, the chat speaks both as before
- privacy: "Keep metadata for legacy clients", on by default: devices with only the old OMEMO get a file's name, size and type unencrypted; off, files arrive unnamed there
- messages: "Clear history…" and "Delete locally" take messages off this device alone, after asking
- build: `make <goal> XML_LOG=1` makes a test desktop build with an XML console log; released builds do not have it

### Changes

- accounts: My profile: "Who sees my profile", one choice of Contacts only, Picture and nickname public, or Everyone, in place of the profile editor's "Who can see this" (Contacts, Everyone)
- accounts: a profile picture is made small enough to publish; "The picture is too large to publish" when it cannot fit
- messages: reactions sit inside the bubble as chips, one per emoji with its count, yours filled; a tap still adds or takes back yours
- chats: a contact on another network has the presence dot back at the bottom right and the network's badge at the top left
- telegram: Telegram's "Last seen …" is coloured by presence
- settings: Expert settings' Log and Secret chats cards are one card, Experimental: "Telegram secret chats" (on), "Matrix E2E encryption" (off; arrives with libtacky 1.3), "Allow foreign E2EE in XMPP" (was "Allow MTProto secret chats with XMPP contacts", off)
- encryption: in a chat on OMEMO, call invites and answers go inside the OMEMO 2 envelope and meetings are refused where nothing can read them
- encryption: the inactive "Start secret chat" says "Not available"

### Fixes

- sign-in: a refused first sign-in stays on the sign-in screen with its error (PR [#89])
- sign-in: the Provider screen's "Use this provider" comes back up when the fields above it fold (PR [#90])
- chats: a code block's fence lines no longer show in the row's preview
- rooms: "You in this room" keeps a long nick inside its card
- linux: Copy image no longer freezes the app for seconds on a photo
- messages: a Matrix send no longer goes twice after a catch-up
- messages: a message MongooseIM archives twice shows once

## 0.8.0-rc6 — 2026-11-07

Changes since 0.8.0-rc5. On libtacky 1.2.0-rc5; pairs with tackygram 0.4.0-rc3.

### Changes

- media: the viewer's Share button (Android only) is now Forward… on every platform; it opens the forward picker for the message the picture, video or sound came in, and closes the viewer. Share stays in the message's menu
- chats: a contact on another network shows only the network's badge on their picture, no presence dot beside it, in the Forward and New chat picker, the Contacts window and a room's members too, as the chat list already did

### Fixes

- sign-in: after the server refuses a new account ("already exists", too soon after another), Create account asks for a fresh form and sends the name and password with it, instead of the spent one that answered "The CAPTCHA verification has failed" from then on
- sign-in: a name with capitals no longer leaves the sign-up on "Connecting…" once the account is made
- android: sharing to another.im from another app's Share menu brings up "Share to…" again when the phone was locked since the app was last open
- android: a chat read or answered on another device takes its notice off a phone whose app is frozen or closed, with a server that sends the read push (anotherim-server's mod_apush)
- android: such a push never makes a sound, a notice or a connection
- android: a new push token or distributor address that came while the app was closed and could not be sent to the server at once is tried again later instead of waiting for the app to be opened, so pushes keep coming
- notifications: a changed push address no longer withdraws the old registration before the new one is taken; a refusal left the account with none
- android: with the messages locked, a chat's "N new messages" counts from this lock on top of what its notice showed, not again what an earlier lock counted ("7 new messages" for 4)
- devices: catch-up no longer loses messages under clock skew, dropped connections and trimmed archives
- devices: a short absence fetches about the missed messages instead of megabytes
- chats: the open chat draws its stored messages at once after an unlock instead of "Loading"
- rooms: a room read on another device while the phone was locked is told read

## 0.8.0-rc5 — 2026-11-06

Changes since 0.8.0-rc4. On libtacky 1.2.0-rc4; pairs with tackygram 0.4.0-rc3.

### Changes

- accounts: an address typed with capitals is the same account or chat as its lowercase spelling (RFC 7622)
- accounts: accounts and chats stored with capitals are changed once, duplicate chats merged
- notifications: a picture, video, file, sticker or voice message without a caption says so ("Picture", "Voice message"...) instead of arriving with no text, on Android's background notices too
- android: the app starts sooner
- logs: on Android a start can be timed with `adb shell setprop debug.anotherim.trace 1` (docs/android.md)

### Fixes

- rooms: after you change your nick in a room on one device, your other devices show those messages as yours, not as another member's, unread, and take the new nick too
- messages: edits, reactions, replies and read marks no longer miss a message whose time was changed
- chats: switching chats no longer reads the new chat up to the newest message of the one left
- messages: a forwarded message's "Forwarded from" line goes back to the original, your own forwards included, and never leaves an empty pane under the composer
- accounts: an away or extended away you set stays yellow or red in the chat with yourself
- accounts: the chat list's header asks for your status again each time the account connects instead of staying on a green "Online"
- accounts: a status you set is kept while the device is locked
- android: a store split by the fingerprint opens again on a phone whose system gives the app no temporary directory
- media: a forwarded picture opens
- sign-in: a pinned certificate holds after a restart
- messages: fixes with other servers and clients: the stream-error loop, Bind 2 features and roster versioning, unregister, SASL2 channel-binding rules, the vCard echo, the forward namespace, empty uploads, forged stanza-ids and stream limits

## 0.8.0-rc4 — 2026-11-05

Changes since 0.8.0-rc3. On libtacky 1.2.0-rc3; pairs with tackygram 0.4.0-rc3.

### Security

- sign-in: an "Ignore for 7 days" certificate exception is bound to the certificate shown; another certificate on that host asks again

### Changes

- chats: at a catch-up the newest messages draw within one archive answer, then history fills in behind
- calls: calls from strangers can be dropped before any answer
- messages: a disappearing-message timer travels inside the OMEMO 2 envelope
- privacy: no link-preview page is fetched for a send that cannot carry it, OMEMO 0.3 above all

### Fixes

- chats: locking the device while typing tells the contact you paused
- telegram: Telegram contacts no longer see typing for minutes
- chats: no network mark on a gateway contact's picture until the gateway's network is known: the plain bridge mark no longer shows at a start before the account connects

## 0.8.0-rc3 — 2026-11-05

Changes since 0.8.0-rc2. On libtacky 1.2.0-rc2; pairs with tackygram 0.4.0-rc2.

### Closed issues

- media: a picture with a caption fills the bubble again; the change of rc2 is taken back ([#77])

### Changes

- chats: the filter and sort button and the folder button are gone; tags do the filtering: the People, Groups, Channels and Bots tags, and a tag's "Offline contacts" switch to leave them out (kept on this device for now, not synced)
- chats: "Show tags" and "Sort by name" live in the account row's right-click menu
- chats: the ring is a pixel thinner and a shade lighter on the status dot and the network badge
- accounts: in the account menu a left click holds Set status… through Service discovery, and Change account only with several accounts
- accounts: in the account menu a right click (or a long press) holds the account switcher, XML console, Disconnect and Log out…
- accounts: Set status offers Offline

### Fixes

- linux: typing no longer repaints the whole window. Where WebKit draws with GL and typing still costs much, try `GTK_OVERLAY_SCROLLING=0` or `ANOTHERIM_WEBKIT_DAMAGE=1`
- android: a room's "N new messages" count starts again once the room is read here or on another device
- android: your own room messages written on another device no longer count as new

## 0.8.0-rc2 — 2026-11-04

Changes since 0.8.0-rc1. On libtacky 1.2.0-rc2; pairs with tackygram 0.4.0-rc2.

### Closed issues

- media: a picture with a long caption is as wide as its caption ([#77])
- messages: Ctrl+C and Ctrl+F work on messages picked by a drag as on those picked with Select ([#75], [#76])
- rooms: every device of your account in a room is marked "(you)", not only the one under this device's nick ([#78])
- android: a connected Bluetooth headset takes the call ([#79])
- settings: the Read receipts switch flips at once ([#74])
- contacts: five presence states have five dots ([#73])
- contacts: Message on a stranger's contact card opens their chat ([#72])

### New

- settings: Expert settings has "Allow MTProto secret chats with XMPP contacts" (off by default)

### Changes

- encryption: the padlock menu of a chat that is not end-to-end encrypted is one line, "Not end-to-end encrypted", and the secret chats to start: "Start secret chat…" with a Telegram contact, OTR or MTProto with an XMPP contact by what their client announces
- rooms: a message that went to the other members but could not be encrypted to some no longer shows the "Not sent" banner; the row says "Not delivered to …" with their names, and the banner is kept for a send that was stopped

### Fixes

- interface: replies, mentions and room names are drawn in the theme's palette again
- android: contacts' pictures stay in place across the lock's reload

## 0.8.0-rc1 — 2026-11-04

Changes since 0.8.0-beta5. On libtacky 1.2.0-rc1; pairs with tackygram 0.4.0-rc1.

### New

- rooms: an owner has "Room settings…" in the room menu and a Room settings card in the room's details: name, description, members only, listed publicly, keep when empty, most people at once, moderated, who sees real addresses, anyone can invite, anyone can change the subject, keep message history, and the rest of the room's form under More settings

### Changes

- encryption: a secret chat shows a plain lock coloured by its protocol (green for OTR, blue for Telegram, Element's green for Matrix); the paper-plane lock is gone
- search: the chat list's search row is hidden until the search button brings it out, or Ctrl+F outside a chat (Ctrl+F in a chat still searches the chat)
- settings: an "Expert settings" page holds the version information (with Copy all) and the log; "Advanced" is gone
- settings: the database encryption note is gone from Settings

## 0.8.0-beta5 — 2026-11-04

Changes since 0.8.0-beta4. On libtacky 1.2.0-beta5; pairs with tackygram 0.4.0-beta4.

### Closed issues

- chats: the tag editor's Show offers People, Groups, Channels and Bots where it offered "Private"; People no longer shows bots, and a Telegram channel is told from a group by the gateway's mark ([#84])

### New

- chats: a chat row swiped to the left by touch closes the chat (a room you are in asks first; Saved messages stays), on every platform with a touchscreen

### Changes

- search: the search's cross is always there while the search is out, not only while the field has the focus; it empties and puts away the search

### Fixes

- android: the back gesture closes the search before it leaves the app

## 0.8.0-beta4 — 2026-11-04

Changes since 0.8.0-beta3. On libtacky 1.2.0-beta4; pairs with tackygram 0.4.0-beta3.

### New

- calls: the Camera button in an audio call adds video, on every platform; the peer accepts or refuses with a quiet word (Telegram contacts cannot receive video)
- calls: Share screen on the Linux desktop and the web (Android, Windows and Mac later)
- chats: the chat list has a tags button (a folder) before the sort button, putting the tag bar out or away

### Changes

- messages: reactions are one small pill under the bubble with a count past one person
- messages: a disappearing message's timer is a pie after the time, and the chat header says "⏱ 1d" under the name
- chats: a contact on Telegram or another network wears the network's badge where the status dot sits, instead of the dot
- settings: one setting, "Show status dots and network badges", rules both (it replaces "Show status dots" and "Show network badges")

### Fixes

- notifications: a notice never names a chat "jid (jid)"
- android: tapping a room's notification opens the room: a tap that starts the app, a room named with capitals and the lock's reopen no longer lose it
- linux: the call window moves on a touch drag

## 0.8.0-beta3 — 2026-11-03

Changes since 0.8.0-beta2. On libtacky 1.2.0-beta3; pairs with tackygram 0.4.0-beta2.

### Fixes

- android: the phone's lock and unlock keep the connection: no reconnect, contacts stay online, and a message sent right after the unlock goes at once
- android: no more online-then-offline flap when the network changes
- android: a room read on another device withdraws the phone's notice for that room
- android: reconnects are far lighter
- contacts: contacts keep their last known presence, dimmed, until fresh presence arrives after a reconnect
- devices: a dead link is found sooner, and the offline wait redials after 5, 10 and 20 s

## 0.8.0-beta2 — 2026-11-03

Changes since 0.8.0-beta1. On libtacky 1.2.0-beta2; pairs with tackygram 0.4.0-beta2 (the next tackygram fetches stickers from any server).

### Changes

- settings: the categories are Accounts (was "Accounts & connection"), Appearance, Chats, Calls, Notifications, Data and storage (was "Media and storage": the cards Network, Storage and Backup), Privacy and security (with an Encryption card for the database and attachments) and Advanced (the Log card); the "Database" card is gone
- settings: Link previews is one switch instead of "Never", "Show received" and "Send and show" (on = the old "Send and show"; "Show received" reads as on)
- settings: "Use tags" in Appearance hides the tags tabs
- chats: no Tags button in the chat list header (a first tag comes from the All chats tab's menu, New tag…)
- accounts: the account row hovers as the chat header does, with its popover
- interface: "Stickers…" is now "Stickers"; "No end-to-end encryption" is now "Not encrypted"
- chats: a second click on the chat header puts the contact info away
- linux: `--background` keeps a running app hidden
- linux: the window is opaque where nothing is drawn transparent (`ANOTHERIM_OPAQUE=1` keeps it so)
- windows: the taskbar badge is a red disc
- android: a reply typed into a notice is kept until sent ("Sending: …")
- android: a call ringing while the app is closed can be answered or declined from the notice
- android: a share naming an unknown chat opens the chat picker

### Fixes

- notifications: a refused reply from a notice goes back into the chat's message field
- notifications: notices show WebP chat pictures (macOS, Windows)
- linux: no freezes while the notification service or the push distributor is slow
- linux: another app's notification no longer opens a chat or answers a call after the notification service restarts
- linux: the header no longer blinks
- linux: the app no longer wakes every second as push starts and as you sign in
- windows: opening a link or a file no longer freezes the window
- windows: a manual upgrade keeps "Start with Windows"
- windows: another app that opens xmpp: links keeps doing so
- windows: `--profile` instances keep their own notifications
- windows: Windows Hello no longer slows each unlock
- android: notices and share targets come back after a screen on without a lock
- android: "Stay connected" no longer wakes the phone four times a second
- macos: the app's log stays near a megabyte while running

## 0.8.0-beta1 — 2026-11-03

Changes since 0.7.21. On libtacky 1.2.0-beta2; pairs with tackygram 0.4.0-beta1.

### Closed issues

- telegram: linking no longer ends in "Cancelled." a few seconds in: while the Link sheet is open the app no longer asks the gateway each time whether the account is linked, which the gateway took for starting over ([#71])
- telegram: the gateway (tackygram) no longer takes that question so either, which fixes it for every version of the app ([#71])

### Security

- sign-in: when a server's certificate is not the one you trusted before, the question no longer offers "Ignore for 7 days" (which would take any certificate that server shows for a week): only Cancel and the red "Trust this certificate". A certificate seen for the first time keeps it

### New

- chats: tags as tabs over the chat list (New tag…, Edit tag…, Delete tag…)
- encryption: one "Start secret chat" button: OTR with SMP for XMPP contacts, a Telegram-style secret chat with perfect forward secrecy (MTProto, experimental) between two another.im apps, a Telegram contact's own secret chat
- encryption: on that button a right click or long press lists every kind; the ones the contact cannot take are greyed, with the reason
- settings: database encryption can be turned off (after a question), and attachment encryption goes off with it
- files: "Auto-download on mobile data" (Android, off by default: on mobile data or a metered Wi-Fi nothing downloads by itself)
- files: the cache limit has Unlimited
- linux: an incoming call has its own notice with Answer and Decline
- linux: the AppImage runs on Wayland itself
- linux: the tray icon follows a light or dark panel
- linux: "Start with the system" works from the AppImage, a package and the Flatpak
- linux: the Flatpak saves to any folder and stays connected without a tray
- windows: one notification per chat with a Reply box, gone once the chat is read anywhere
- windows: "Start with the system", `xmpp:` links, the window's place kept, a taskbar flash
- windows: a log in `%LOCALAPPDATA%\another.im\logs`, and a box for a missing WebView2
- windows: the installer's last page has "Start with Windows" and "Launch another.im now" (was "Run another.im")
- macos: the system's own notices, one per chat, with Reply and Mark read
- macos: the Touch ID of a wake also opens the messages
- macos: a call comes to the front and the Dock bounces
- macos: `xmpp:` links, a Dock click brings the window back, a menu bar in your language with Settings… and New Window, "Start with the system", the window's place and theme kept, a log
- android: chat notices with Reply and Mark read, conversation shortcuts, direct share and Android Auto
- android: calls go through the system's Telecom (headset, car and watch buttons; a mobile call holds ours)
- android: predictive back on the chat list
- android: an update screen for a WebView older than 80
- desktop: a daily update check; the foot of Settings then says "another.im X is available" with Open (a distribution's package says to update it with the system's package manager). Nothing downloads by itself

### Changes

- interface: Settings, Chats: "Where dialogs open" (Auto, Popups or Beside the chat) replaces the switch "Conversation details beside the chat" (not in the Android app, which is always Auto)
- interface: Auto keeps contact info, a room's members and the XML console beside the chat wherever they fit, and puts the other companion windows there on a window 1100 px wide or more; Popups keeps them all over the chat; Beside the chat puts them there wherever they fit. A phone always shows them over the chat
- interface: scheduled messages, threads, media and OMEMO keys beside the chat name the chat in their heading and close when another chat or account is opened
- interface: a window beside the chat that moves over it (or back) keeps its page and what was typed
- settings: "Data and storage" is now "Media and storage", in two parts, Attachments and Database
- settings: "Attachments encryption" (on by default) replaces "Keep attachments decrypted on disk", the other way round
- settings: Advanced is gone
- settings: the version is two lines at the foot of the settings list, each copied with a tap
- settings: the app's certificates moved to the end of Accounts
- settings: the category "Accounts" is now "Accounts & connection"
- encryption: Encryption information is now "OMEMO keys", a key list: each key on one row with its name, number and OMEMO version (Both, OMEMO 0.9 or OMEMO 0.3), when it was last seen, and its fingerprint with every group in its own colour
- encryption: the trust word at the row's end opens a menu: Verified (checked by you), Accepted (trusted, not checked) or Not trusted; the three-glyph trust picker (Trust / Undecided / Don't trust) is gone
- encryption: "Their devices" is "{name}'s keys"; "Set all" (a picker) is the button "Set all keys…"; "Clear inactive devices" is "Remove unused keys…"; "Show {n} inactive devices" is the fold "Inactive keys"; "Trusted, not verified" is "Accepted"
- encryption: "Set all keys…" asks before it changes anything, and leaves a key you marked Not trusted as it is unless you tick it in that question
- encryption: the per-chat OMEMO versions choice (Auto, OMEMO 2 only, Legacy only) is gone; a chat that was set to one version is put back to automatic once
- encryption: a tap (a left click) on the header's padlock opens OMEMO keys, and a right click, a long press or the context-menu key opens a small choice of "OMEMO" or "No encryption". A chat that cannot be encrypted, such as one through a gateway, keeps the padlock as it was
- accounts: the app-wide offline mode is gone: Disconnect an account in the account menu instead. "Offline mode" leaves the right-click account menu, and so does the "Offline mode" bubble with "Go online"
- accounts: a disconnected account stays down until Reconnect or Set status in its menu
- accounts: a disconnected account's row and the account switcher say "Disconnected" where they said "disabled" (Settings, beside Enable account, still says "disabled")
- messages: polls speak urn:fluux:poll:0
- messages: an open poll says when it ends
- android: a sealed push shows its summary at once
- android: Stay connected comes back after a reboot or an update
- build: Tauri 2.12, Rust 1.99, Emscripten 6.0.13

### Fixes

- chats: a faster start, catch-up and long chat list, and smaller downloads
- files: an album from the desktop in a chat with disappearing messages no longer arrives as its caption alone
- linux: drag and drop works again in the Flatpak after the first drop
- linux: a push that wakes the closed app keeps its notice until it is read and opens that chat on a click, with no hidden window or connection per push
- linux: notices and second launches bring the window to the front on Wayland
- linux: the screen does not go dark in a call
- linux: a wake reconnects at once
- linux: far less CPU while idle, reconnecting, catching up and in full screen. `ANOTHERIM_WEBKIT_DAMAGE=0` (or `all`) brings back 0.7.20's way of drawing, `=1` WebKit's own

### Known problems

- windows: the new parts were not run on Windows yet

## 0.7.21 — 2026-11-02

Changes since 0.7.20. On libtacky 1.1.21; pairs with tackygram 0.3.15.

### Closed issues

- encryption: a message from a device whose OMEMO key changed says "Sent from a device whose key changed", no longer "Sent from a key you refused", and the chat header's lock says "a key that changed" ([#69])
- encryption: an encrypted group message goes to every member with a usable key instead of failing for all when one has none; a line under it says "Not delivered to" and who ([libtacky #12])
- interface: screen readers hear a message's delivery state from its tick ([#68])
- interface: messages, chat rows and dialogs carry stable hooks for end-to-end tests ([#68])
- messages: a chat's messages leave in the order they were written, also behind a send still waiting for keys or an upload ([libtacky #13])

### New

- rooms: a room that asks a CAPTCHA before it lets you in shows it: "Verify to join `<room>`", "Verify…" over the composer, "Try again" after a wrong answer; your own server's says "Verify for `<server>`", anyone else's waits behind a quiet "Verification request from `<address>`" notice (PR [#66], asxpi)

### Changes

- interface: the chat list header's "…" ("More") is now a gear, "Settings", that opens Settings
- accounts: "Calls" moved to the account menu, above "Contacts", for that account's calls
- interface: "Open new window" follows "Change account" (Ctrl+N still works). "Change account ›" starts with "Back" (also the Left arrow key)
- contacts: in Contact info "Online on" is now "Devices", one line a device as in the chat header's popover
- contacts: a device with no name of its own, such as a Telegram gateway, is named after the gateway or the chat
- telegram: a linked, online Telegram gateway reads "Online" instead of "Last seen recently"
- encryption: a red bubble's time sits at its bottom end, on the warning's line

### Fixes

- android: a chat read or answered on another device clears its notifications on the phone, with no more piling-up count while the phone is locked
- messages: an edit sent around a bad connection no longer shows up twice in the message's edit history
- devices: a reconnect no longer downloads every contact's known OMEMO devices again, so catching up is faster

## 0.7.20 — 2026-11-01

Changes since 0.7.19. On libtacky 1.1.18; pairs with tackygram 0.3.14.

### New

- calls: calls ring: the European ringing tone while your call rings out, a ringtone while a call comes in (desktop and web; Android rings through the system as before); both follow the notification Sound switch

### Changes

- messages: Enter follows the platform: on a desktop Enter sends and Shift+Enter adds a line, on a phone or tablet the other way round
- messages: "Send with a double Enter" is now one switch, off by default
- interface: Ctrl+F (Cmd+F) searches the open chat while you type in it, otherwise the chat list's search opens
- interface: Ctrl+C copies picked messages
- media: in the media viewer Ctrl+C copies the picture on any keyboard layout
- accounts: the account menu is laid out again: Set status, My profile, Saved messages, Contacts, Bookmarks, Stickers, Service discovery, XML console, then Change account ›, Disconnect (until Reconnect or Set status) and Log out
- contacts: the chat header's devices popover opens after a short delay, one line a device with when it was last seen
- contacts: the name no longer changes colour on hover
- accounts: one compact account selector in the forward, share and new-chat picker and in the Contacts window; New chat can start from any account, and its hint names contacts, rooms and chats first
- settings: "Read receipts" (Privacy) turns off both the markers you send and the eye on your messages
- settings: "Show status dots" now also covers the dot beside the name in the chat header and on the contact page
- messages: the read eye is back where 0.7.17 had it, just before the encryption shield
- messages: "Select text" is offered once a message is picked with Select
- linux: the call window draws its own title bar in the app's theme instead of GTK's

### Fixes

- linux: the chat header no longer blinks between the open chat and the one before it on NVIDIA under Wayland; the app has WebKitGTK draw whole frames again (`ANOTHERIM_WEBKIT_DAMAGE=1` keeps WebKit's way)

## 0.7.19 — 2026-10-31

Changes since 0.7.18. On libtacky 1.1.18; pairs with tackygram 0.3.14.

### Changes

- calls: the chat header's call button is shown disabled while your account is offline or reconnecting, instead of disappearing
- calls: the "Call anyway?" confirmation of 0.7.18 is withdrawn
- accounts: "Remove account" is now "Log out" (the local cache goes, the account stays on the server, as before)

### Fixes

- chats: the pinned-message bar shows the pinned message's text even when it is far above the loaded history; "A message further up" only for a message not stored here
- chats: the chat with yourself is never held back as a stranger's: with "ask to be a contact first" on, you can still write to Saved messages
- android: when the keyboard rises while you have scrolled up, the chat keeps the messages you were reading in view, and scrolls back when it goes

## 0.7.18 — 2026-10-31

Changes since 0.7.17. On libtacky 1.1.18; pairs with tackygram 0.3.14.

### Changes

- calls: a call can be placed to a contact in your roster who looks offline, after a confirmation ("Call anyway?")
- contacts: the online dot sits beside the contact's name in the chat header and on the contact page
- messages: the read eye with its count sits at the left of your bubbles
- chats: a chat-list preview starts after a leading quote

### Fixes

- android: a long press on a message keeps its menu and reaction bar open while the finger rests and after it lifts; in 0.7.17 the system's own long press or tap closed the menu or picked an entry. The encryption shield's long press holds the same
- accounts: changing your name no longer removes your avatar on servers that convert avatars (ejabberd mod_avatar)

## 0.7.17 — 2026-10-30

Changes since 0.7.16. On libtacky 1.1.17; pairs with tackygram 0.3.13.

### Fixes

- interface: a phone with a Bluetooth keyboard, or a tablet with a keyboard cover, gets its cursor placed again once a key is typed
- interface: a tap on a message row in selection mode, an occupant row or the call screen works again with the keyboard down
- gateways: one whose server is briefly unreachable, or that only the roster knows, no longer triggers key lookups for its contacts; a server marked unreachable is asked again after ten minutes
- chats: less CPU while the app sits open: a contact typing no longer makes the whole list lay itself out again on every beat of the dots (half a core down to a few percent)

## 0.7.16 — 2026-10-30

Changes since 0.7.15. On libtacky 1.1.16; pairs with tackygram 0.3.13.

### Fixes

- devices: catching up after a day offline takes a fraction of the time and CPU; the desktop builds had shipped a debug build of the library's core
- interface: the XML console stays cheap while a sync runs; a long console no longer slows the app
- encryption: no more OMEMO device lookups for a gateway's contacts or a server that is gone
- interface: on a phone, tapping or scrolling a chat no longer raises the keyboard
- messages: a long press on a message opens its menu again

## 0.7.15 — 2026-10-30

Changes since 0.7.14. On libtacky 1.1.15; pairs with tackygram 0.3.13.

### Closed issues

- accounts: the account menu (a normal click on your name) lists your other accounts at its top, so you can switch without a right click ([#62])
- telegram: Cancel ends a QR or phone login, and the next Link asks again; Back is gone ([#63])
- telegram: GIFs play in place, muted and looping, without a play button or file name ([#65])
- telegram: no reconnect loop when many messages wait for the server (linking a large account) ([#53])

### Changes

- telegram: a call to a Telegram contact shows Telegram's four verification emoji, the same the other person sees
- stickers: a picture you add as a sticker, to your own pack or to a new pack made from files, is saved as a lossless WebP of at most 512 pixels on its longer side, its photo metadata left behind. If it cannot be converted, the picture goes up as it was. Stickers you already have stay as they are

### Fixes

- files: captions stay on their picture on every device, in rooms too, and a changed caption no longer shows the old one's words
- messages: the "typing…" line no longer lingers over the status under a name

## 0.7.14 — 2026-10-29

Changes since 0.7.13. On libtacky 1.1.14; pairs with tackygram 0.3.11.

### Changes

- messages: the read eye on your messages says how many read them: 1 in a chat with one person, the count in a room. Hover it (or tap it on a phone) to see who read it in a room. Readers come from the read markers other people's apps send; another.im itself sends rooms none

## 0.7.13 — 2026-10-29

Changes since 0.7.12. On libtacky 1.1.13; pairs with tackygram 0.3.11.

### New

- messages: a message too long for the server (over 32 KB) is offered as a text file, or split into parts

### Changes

- accounts: Saved messages is back in the account menu, right after My profile: it opens the chat with yourself, which stays an ordinary chat
- chats: the chat with yourself shows your status under your name again, or Online, Busy or Not available

### Fixes

- files: uploads no longer stall and reconnect on a busy phone uplink, and Retry after a cancelled upload sends the file again instead of failing with "file is not readable"

## 0.7.12 — 2026-10-29

Changes since 0.7.11. On libtacky 1.1.12; pairs with tackygram 0.3.11.

### New

- chats: on a phone, swipe a chat to the left to close it. A swipe that starts on a message still replies to it; along the right edge it always closes

### Changes

- media: the picture and video viewer hides its controls after a few seconds; a tap brings them back
- contacts: statuses are shown without quotes
- macos: each keychain item is read once per start (3 prompts at most on a new build instead of a dozen)
- macos: builds signed with the local another.im identity keep "Always Allow" across updates
- macos: a file lock.log records why the messages closed

### Fixes

- notifications: the phone stays registered for push while your messages are locked, and a push token that changed meanwhile is registered at the next connection
- notifications: a message the open app already showed is never notified a second time
- server: pair this version with the server's mod_apush of 2026-10-28, which pushes a message the phone has not acknowledged within 5 seconds

## 0.7.11 — 2026-10-28

Changes since 0.7.10. On libtacky 1.1.11; pairs with tackygram 0.3.11.

### Changes

- desktop: on a Mac and Windows only the computer's sleep closes your messages, and Touch ID or Windows Hello is asked once at the wake; locking the screen, the screen saver or the display going to sleep asks nothing

### Fixes

- android: unlocking the phone no longer puts a fingerprint prompt over messages that are reopening by themselves; the fingerprint is asked only at the first start and after the app was swiped away or killed
- windows: Windows Hello's dialog comes to the front, and a passing Hello outage (remote desktop, a PIN reset) says "Try again" instead of offering to start over
- telegram: secret chats you start no longer end at the other side's first message (Telegram for iOS and macOS)

## 0.7.10 — 2026-10-27

Changes since 0.7.6; 0.7.7, 0.7.8 and 0.7.9 were tagged without releases of their own and are part of it. On libtacky 1.1.10; pairs with tackygram 0.3.10.

### Closed issues

- telegram: find any of your Telegram chats by name or @username without adding contacts ([#53])
- windows: an unread badge on the taskbar ([#52])
- files: files sent directly open at once ([#47])
- gateways: gateway chats say "No end-to-end encryption" ([#60])

### Security

- android: the lock closes the messages again if the phone locks while they reopen, asks for the fingerprint whenever a silent reopen can't be trusted, and keeps no copy of the key in memory after a lock
- lock: Lock now during a call hides your chats at once
- desktop: the call window drops the chats when the messages close and may use only its own call commands
- rooms: only a room's moderators set its timer; a group call on a foreign server asks before you join; bot buttons are never drawn in rooms or under encrypted messages
- messages: a phone number asks before it calls; link previews never open a page while you type, nor in secret chats

### New

- messages: disappearing messages per chat, 5 minutes to 4 weeks (XEP-0466); when their time is up they read "Message disappeared" and keep their history while Preserve complete history is on
- accounts: profiles (vCards) for contacts and for you
- accounts: one status for all your devices
- accounts: Sessions in My profile
- privacy: a Keep history on the server switch
- telegram: contacts' profiles
- telegram: a bot's buttons and suggested replies you can press. Use tackygram 0.3.10
- calls: on the desktop a call opens in its own window (resizable, full screen, a floating tile when minimised, Return to call; closing the main window keeps the call going)
- calls: on Android the earpiece turns the screen off, and headsets can be picked
- calls: on Android a mobile call puts ours on hold
- calls: on Android the notification of a call has Mute

### Changes

- calls: the call screen is redone with labelled buttons, the other side's whole picture, their mute, camera and hold shown, and plain words when a call fails
- calls: group calls in a room are a card with Join
- lock: on Android your messages close when the phone locks and reopen when you unlock it while the app is in Recents; after a swipe or a restart the fingerprint is asked. Messages keep arriving meanwhile, stored sealed
- lock: Lock now is in Privacy
- lock: after the screen's lock, Touch ID, Windows Hello or the fingerprint is asked by itself as you unlock
- accounts: an account's settings (password and server, push, blocked contacts, certificates, Link a device, disable and remove) open from Settings, Accounts
- accounts: the account menu is Set status, My profile, Contacts, then Service discovery and Stickers; Calls is in the "…" menu
- settings: About and the log are one page, Advanced
- chats: Saved messages is gone: the chat with yourself is an ordinary chat under your own name, opened from My profile
- messages: custom emoji pictures are gone, nothing fetches them any more
- stickers: animated stickers are shown still (their preview, else their emoji)
- contacts: report spam is a "Report spam" checkbox in Block… and when declining a stranger's request

### Fixes

- interface: readable greys and reds in Day and Night, large text on phones, keyboard focus inside dialogs and menus, no webview menu on a right click
- android: a start without network no longer fails
- android: a failed start has Retry

## 0.7.6 — 2026-10-27

Changes since 0.7.5. On libtacky 1.1.6.

### Upgrading

- telegram: use tackygram 0.3.6

### Closed issues

- messages: link previews: Never, Show received (the default) or Send and show; nothing is fetched to show a received preview ([#41])
- telegram: a QR code big enough to scan, with a working Back ([#55], [#56])
- telegram: last seen in your words and time zone ([#58])
- telegram: search and Add contact by @username ([#59], [#61])
- telegram: no flood of contact requests after linking ([#54])

### Security

- android: a call answered over the lock screen no longer leaves the app open over it, and nothing of a message or a saved file's name shows on the lock screen
- desktop: two stores on one computer never share keys, outbox or push keys
- stickers: a sticker pack can't pose as one you hold
- sign-in: a sign-in link to another server's websocket, hidden xmpp: links and mail addresses ask first
- files: Open never hands on files that can run code
- build: release builds check every Android dependency and the pinned libtacky

### New

- messages: forward with a comment: to one chat, the forward waits over the message field; to several, one comment goes to all
- languages: Spanish
- accounts: offline mode, in the "…" menu, stops all networking and withdraws push until you go online again

### Changes

- settings: Chats has a page of its own
- interface: a custom accent colour, and one Theme choice
- settings: notifications are on one card (Combine notifications, one delivery switch)
- settings: pages show only what applies
- files: Auto-download from contacts instead of a server list
- stickers: stickers download by themselves (Everyone, Contacts or Never)
- accounts: two account menus (a click: what the account does; a right-click or a long press: switch accounts, Settings, New window with Ctrl+N)
- interface: a "…" button beside search
- messages: dice are gone and polls can't be started, though received ones still work
- messages: the read eye sits at the bubble's left
- encryption: a short shield menu when many devices are undecided, with Remove unused devices…
- languages: Russian, Ukrainian and Estonian are translated anew
- languages: Finnish, Latvian and Lithuanian are gone

### Fixes

- files: the paperclip picks a file again (right-click or long press for Location and Contact)
- android: one fingerprint after unlocking the phone, not two

## 0.7.5 — 2026-10-27

Changes since 0.7.1, those of 0.7.5-beta1, 0.7.5-rc1 and the test builds 0.7.2 to 0.7.4 included. On libtacky 1.1.5.

### Upgrading

- server: scheduled messages in rooms need `mod_schedule` from anotherim-server; tackygram 0.3.5 goes with it
- telegram: run at least tackygram 0.3.1, which has a critical fix

### Closed issues

- notifications: six notification sounds ([#40])
- accounts: the account menu folds past three accounts ([#46])
- windows: calls work ([#33])
- stickers: they no longer show as photos in the chat's Media ([#37])
- stickers: they can be added to and deleted from a pack of your own ([#38])
- stickers: a pack can be made from many pictures ([#39])
- media: the viewer's arrow keys work without a click first ([#29]), its zoom cursor works ([#30]), and its close button no longer looks like the app's ([#31])
- rooms: a room shows its people's faces ([#43])
- search: it finds a contact you have never written to ([#32])
- contacts: a phone number for the people directory can be saved ([#44])
- contacts: Find people no longer shows only "no people directory" ([#45])
- accounts: a removed account no longer stays in the list ([#48])
- sign-in: Add account's password goes into its own field ([#36])
- media: your own pictures sent directly open ([#47])

### Security

- messages: a foreign server can no longer pose as the scheduler and replace one of your keys
- rooms: mentions no longer reveal addresses in rooms that hide them
- desktop: two installs on one computer no longer overwrite each other's keys
- calls: no more missed calls just after sign-in
- android: message text is hidden on the lock screen
- telegram: secret chats keep their files encrypted on disk; linking a network can't be pointed at your own server
- contacts: a stranger's name can't hide characters that change how it reads

### New

- messages: silent and scheduled messages: hold (or right-click) Send. Scheduled ones are sent by your server even when your devices are off, work for files and albums too, and can be sent now, edited, moved or deleted from the chat ("2 scheduled")
- messages: polls, contact cards and places are drawn as cards
- messages: spoilers and hidden links
- telegram: secret chats with real end-to-end encryption (the key stays on this device, a self-destruct timer, the same key picture and emoji as Telegram)
- telegram: richer contact pages and a bot's "/" commands
- telegram: Telegram's service events are plain lines
- lock: encrypted by default with a key the system keeps (keyring, Secure Enclave, Windows Hello, Android Keystore); no passphrase, no recovery key and no app lock: your messages lock with the device
- lock: screenshot protection on Android and macOS
- settings: Preferences have a search box
- desktop: `--profile NAME` runs desktop profiles side by side

### Changes

- messages: nothing gets deleted: a deleted message reads "Message retracted" and keeps its Edit history
- messages: Enter makes a new line (Ctrl+Enter or Send sends; Ctrl+Up replies)
- messages: ticks and a read eye
- devices: read state syncs with Conversations, Gajim and Dino
- contacts: strangers show their address beside their chosen name
- contacts: Contacts is one window with batch Select
- gateways: gateway chats say plainly "No end-to-end encryption"
- media: albums and captions are laid out anew
- media: voice notes are in Ogg Opus

### Fixes

- android: several chats whose messages arrive at once each have their notification
- rooms: people can be invited to a room, and a refused invitation says so
- files: an encrypted file can be forwarded into a chat without encryption
- desktop: no big frame round the window under GNOME's blur; on Windows 11 the title bar and border use the theme's colours
- desktop: Ctrl+Q in a second window closes that window alone

## 0.7.4 — 2026-10-26

Changes since 0.7.3. On libtacky 1.1.4. A test build, tagged afterwards; its changes are told under 0.7.5.

## 0.7.3 — 2026-10-24

Changes since 0.7.2. On a libtacky between 1.1.1 and 1.1.2. A test build, tagged afterwards; its changes are told under 0.7.5.

## 0.7.2 — 2026-10-24

Changes since 0.7.1. On a libtacky between 1.1.1 and 1.1.2. A test build, tagged afterwards; its changes are told under 0.7.5.

## 0.7.1 — 2026-10-23

Changes since 0.7. On libtacky 1.1.1.

### Changes

- messages: on a phone, a long press selects a message and nothing more; a long press on the selected message opens its menu
- messages: Select text opens the words in a sheet with working handles
- messages: addresses written without https://, such as t.me/x or web.telegram.org, are links; file names and code are not
- chats: Pin chat and Unpin chat are in the contact page's More menu
- calls: calls in the chat are drawn as message bubbles are

### Fixes

- chats: a stale "Pinned message" bar goes away
- encryption: one "uses the older OMEMO 0.3" line per contact
- contacts: the contact page's buttons fit on a narrow phone

## 0.7 — 2026-10-23

Changes since 0.6.9, those of 0.7.0-alpha1, beta1 and rc1 to rc3 included. On libtacky 1.1. Versions are named without a trailing .0 from now on.

### Upgrading

- server: before you update a server: Web Push, FCM push and Find people need apushd and the server modules from 2026-10-21 or later

### Closed issues

- windows: notifications carry another.im's name and icon ([#28])

### New

- contacts: Contacts & Bookmarks in one place: Add contact (an address, a Matrix ID, a Telegram @username or a phone number), Find people in your server's directory, roster groups, bookmarks you can manage
- calls: a Calls list
- stickers: stickers from your server, your own packs and Telegram sets
- contacts: Contact info has rename in place, tap to copy and Mute
- media: Photos and Videos are apart in the gallery

### Changes

- files: files go through your server unless you turn on Send files directly
- files: a file the app cannot show asks to open or save; programs and installers are only ever saved
- messages: a message or file that could not be sent says why, under it, instead of just "Not sent"
- messages: replies show the picture or file they answer
- messages: forwards are marked with an arrow
- rooms: every message names its sender
- messages: the Enter key has three choices
- chats: New chat is simpler
- gateways: a gateway chat shows its history from the gateway

### Fixes

- chats: catching up after a sleep or a reconnect is much faster, above all on Linux
- chats: while catching up an open chat no longer flickers or goes blank
- messages: typing no longer flickers
- telegram: Telegram users are no longer dropped as strangers
- messages: incoming messages that could not be saved are fetched again rather than lost
- linux: files dragged into the Flatpak are attached
- linux: the XML console follows night mode

## 0.6.9 — 2026-10-21

Changes since 0.6.8. On libtacky 1.0.7.

### New

- messages: send by double Enter, now the default on the desktop, Android and the web: Enter starts a new line and "Enter again to send" shows under the field; a second Enter straight after takes that line back off and sends. Any other key, a tap or leaving the field cancels it; Shift+Enter, Alt+Enter and Ctrl+J just add a line
- settings: "Enter key" in Preferences, Appearance, Chats brings back "Sends the message" with one Enter

### Changes

- contacts: Find people and Transports are one: a single field for a name, an address or an @username shows what each way in found, a section each: your server's people directory, Telegram (or one "Link Telegram account" button while your account is not linked), Matrix, the telephone and other networks your server reaches
- gateways: unlinking and a network's other commands are behind the "…" on its section
- interface: Service discovery sits under More beside Connection info and XML console, and reads as a list of your server's services in plain words, each a tap away; the address it looks at is a field you can edit, and the features are folded away at the bottom
- accounts: My profile wears a person in the account menu instead of a fingerprint
- encryption: the shield on an encrypted message names the device that sent it when you point at it or tap it: the device's name, or "Device" and its number, with how far you trust it; "This device" for what you sent from here, and "Unknown device" with the key's fingerprint for a key none of the devices you know holds
- calls: group calls between our apps seal the setup of each person's connection with OMEMO, so it is tied to that person's device

### Fixes

- calls: someone who arrives late in a group call is let in even after the person who started it has left
- rooms: a room's members list is no longer stale after the computer sleeps or the server restarts
- interface: an empty message field no longer shows a light line along its bottom at 125 % interface scale and others on the desktop

## 0.6.8 — 2026-10-21

Changes since 0.6.7. On libtacky 1.0.6.

### New

- stickers: the sticker button beside the paperclip opens your sticker packs, and a tap sends one to the chat
- stickers: add a picture from a link or import a pack with +; your packs are on all your devices
- stickers: a sticker you receive is drawn as its picture, without a bubble, and the chat list says "Sticker"
- settings: "Show stickers" in Preferences, Appearance, turns them back into plain files

## 0.6.7 — 2026-10-21

Changes since 0.6.6. On libtacky 1.0.5.

### New

- contacts: Manage roster…, first on the Contacts tab: your whole roster under its groups, with a filter by address or name
- contacts: in Manage roster… tick contacts one by one or with Select all, then ask for their presence, approve, stop sharing or receiving presence, move them to a group or a new one, take them out of their groups, delete them, or unsubscribe and delete them in one go

## 0.6.6 — 2026-10-21

Changes since 0.6.5. On libtacky 1.0.5.

### New

- rooms: mentions: type @ in a room and pick someone from the list that opens over the field, or "Everyone in the room" for an @all; other apps show it as a mention too
- rooms: a mention in a message is drawn as a name you can tap to see who it is, and a message that mentions you is tinted
- rooms: "Every message" in a room's menu, beside "Mentions only"
- rooms: muting a room that tells you about every message asks what to silence: "Mentions only" (messages that mention you still notify until the mute ends, and the room then goes back to every message) or "Silence everything". A room already on mentions only is silenced outright
- chats: the chat list shows a room on mentions only for a while with an @, and says until when

### Changes

- rooms: a room on "Mentions only" rings when someone mentions you there, also while the app is closed, and the notification says "Mentioned you". The room's other messages still arrive without a sound, and a chat you muted stays quiet even for a mention. This needs a server that marks a mention in its push
- rooms: a room's members are a compact pane beside the chat, opened with the room on a wide window: moderators, participants and visitors with their counts, and the people you blocked dimmed at the bottom under Ignored
- rooms: close that pane and rooms open without it until you bring it back with the People button, which now shows how many are in the room

## 0.6.5 — 2026-10-20

Changes since 0.6.4. On libtacky 1.0.4.

### New

- windows: a portable build beside the installer: a zip to unpack anywhere and start, nothing installed. It needs the WebView2 runtime Windows 10 and 11 ship; the data stays in your profile, as the installed app's does

### Changes

- lock: your messages now open only with you there. An encrypted store is split in two: the accounts, which this device opens by itself so a call can still ring when the app starts hidden, and the messages, which open only with Touch ID or Windows Hello on a computer, your fingerprint, face or screen lock on a phone, or your recovery key. Until then the app shows "Your messages are locked", and calls still reach you
- lock: an existing encrypted store is split the first time you unlock it after the update, and the app asks once for your recovery key
- linux: there is no hardware the app can keep that key in: it stays in the system keyring, and Preferences and the lock screen say so
- android: a notification that arrives while the app is closed shows the server's short summary instead of the message, since the messages cannot be opened without you

## 0.6.4 — 2026-10-19

Changes since 0.6.3. On libtacky 1.0.3.

### New

- telegram: add a contact by @username: "Add a contact on Telegram…" on the Transports card and in Find people, once the account is linked. The gateway says what to type and answers with the address; Open chat or Add to my contacts
- contacts: Find people searches the server's people directory when it has one, and says plainly when it has none
- matrix: people and rooms through the server's Matrix gateway: "Add a contact on Matrix…" takes @name:matrix.org and opens the chat (or adds the contact)
- matrix: #room:matrix.org joins the room. Both can be typed into New chat; the old New chat button on the Matrix card led nowhere

### Changes

- interface: Service discovery explains itself, names what each service is ("Chatrooms", "Gateway to Telegram", "File transfer proxy") and holds the server's commands, which left the account menu
- gateways: Transports says what it is, shows how to find people on each network, and no longer offers a plain New chat on a gateway that says nothing about its addresses
- contacts: "Find people" is in the account menu's More
- interface: the big buttons on sign-in, the welcome screen, the app lock and the encryption offer have square corners
- notifications: new sounds in the desktop app: a gentle two-note chime with a notification, and a quieter soft pop when a message arrives in the chat you have open. Both follow Settings, Notifications, Sound
- notifications: a burst of messages in one chat rings once: the server sends one push at once and one more after twenty seconds with the new count, which updates the notification quietly

### Fixes

- encryption: several devices of one app no longer look alike in a contact's device list: each shows the few characters of its own address after the app's name
- calls: calling someone on a new device whose encryption key you have not verified ends at once with a message saying so, instead of failing on their side
- calls: a call whose network path breaks tries to reconnect instead of dropping
- messages: the first messages from some other apps (those built on QXmpp 1.16.0 or older) to an account that was offline are no longer lost

## 0.6.3 — 2026-10-19

Changes since 0.6.2. On libtacky 1.0.2.

### New

- chats: while you scroll a chat, a date floats at the top saying which day you are looking at. It hides when a day heading is in view, and fades a moment after the scrolling stops

### Changes

- interface: the app icon is the plain one: a flat slate circle with the white figure
- sign-in: the second choice is now "Custom server", with "Enter server address here…" in its field
- sign-in: host, port, STARTTLS or direct TLS and the WebSocket address are folded under Advanced settings; they open by themselves when one of them is already set
- settings: Connection info is one page, without tabs
- notifications: whether messages reach this device while the app is closed, with its Fix…, is now under Settings, Notifications

## 0.6.2 — 2026-10-18

Changes since 0.6.1. On libtacky 1.0.2.

### Fixes

- macos: the app no longer freezes for good after the Mac wakes from sleep; only Force Quit got the window back
- devices: waking up or reconnecting no longer downloads days of old messages: an encrypted message still waiting for the contact's keys made every connect read your whole message history since it was written again. Now only what is new comes
- encryption: an encrypted message that cannot get the contact's keys (a contact behind a gateway that has none) no longer waits for ever: after a few reconnects it shows as not sent, with Retry and Send without encryption
- encryption: turning encryption off for the chat marks such waiting messages not sent at once

## 0.6.1 — 2026-10-18

Changes since 0.6.0. On libtacky 1.0.1.

### Closed issues

- chats: Esc closes the open chat and leaves the empty pane of the start screen. Whatever is open over the chat goes first: a menu, a dialog, a window such as Settings, the search bar, a thread, a reply or an edit in the field. What you typed stays in the field ([#25])
- chats: a chat whose messages this device cannot read (sent before it was signed in) is in the chat list, dated by its newest message; it was missing until a readable message came ([#26])
- desktop: the window drags by the whole of the header bars, and on macOS the empty chat pane has a bar to drag by too; only thin strips around them moved it ([#27])
- files: a file whose name is not plain English letters (Cyrillic, an emoji, accented letters) sends again in the app; it failed with "Failed to construct 'Headers'" ([#23])
- interface: selected text is clearly marked in both themes; in Night it was all but invisible on incoming messages and in the field, in Day in the field ([#24])
- accounts: an account added from the account menu opens as soon as it is signed in; it stayed behind the account you were on ([#22])

### New

- web: the web version signs in on the provider's page too, as the desktop and Android apps do: Continue on the provider opens its page in a small window, and you come back signed in. If the browser blocks the window, it says so and offers the password
- android: another.im is in the Share menu of other apps. Share a link, some text, a photo, a video or any files, pick the chat, and it opens with the files ready to go and the text in the field; nothing is sent until you send it

### Changes

- media: in the viewer a click or a tap on the dark space around the picture closes it. Only a narrow strip at each side, where the arrow is, goes to the previous or next item, and closes too when there is nothing more that way
- rooms: a room you could not get into says why, over the message field and in Room details: members only, banned, nickname taken, password needed, room full, room gone or its server not answering, with Try again (and Change my nickname when yours is taken)
- rooms: while you are not in a room the field is disabled, with Join, and what you typed stays in it
- web: the connection settings ask only for what a browser can use: a WebSocket URL, found from the domain when left empty. The host, port and STARTTLS or direct TLS choices are gone there, and any stored for the account stay as they were
- sign-in: on the Provider screen, with Another server picked but its name not typed yet, the button says "Use this provider" instead of "Use another.im"; when only a host was typed, a line asks for the server's name

### Fixes

- linux: on a Wayland session with an NVIDIA graphics driver the desktop app starts again; it died at once with a Wayland protocol error
- linux: the app turns NVIDIA's explicit sync off for itself on Wayland (unless you set `__NV_DISABLE_EXPLICIT_SYNC` yourself)
- devices: a device you sign in on later now gets your chat pins, drafts, pinned messages, mutes and the other settings your devices share (and, if you verify your devices, once you have verified it); it got none of them until each was changed again
- messages: typing in the message field no longer lags or keeps the desktop app's page at full CPU
- rooms: a room is no longer marked failed when it only turned down a nickname change
- chats: a chat that is both pinned and muted shows the pin and the crossed bell; it showed the pin alone
- messages: while messages are being selected, a click or tap anywhere on a message, its picture, video, file, link or quoted reply included, selects it

## 0.6.0 — 2026-10-17

Changes since 0.4.7; the versions 0.5.2 to 0.5.9 below tell more. On libtacky 1.0.0. The first public release.

### New

- sign-in: each account connects directly, through Tor, through I2P or through a SOCKS5 proxy, chosen at sign-in and on the account's page
- sign-in: it continues on the provider's own page, or asks for a password; the provider screen takes any server
- calls: audio and video calls on desktop and Android: the other side's video or picture, your camera in a corner, device switching during the call, connection details, the security code to compare; pinch or double-tap the video to fit or fill the screen
- calls: calls show in the chat as bubbles with a call-back button
- rooms: Mute… quiets a room outright; Unmute returns it to mentions only; a room on every message offers "Mentions only"
- notifications: a sound, optional throttling, and a delivery check under Connection info; push works in the Flatpak
- encryption: OMEMO 2 beside OMEMO 0.3 under one identity; the padlock menu chooses. Each message's shield shows the key's trust and the OMEMO version; a message from a refused key, or an unencrypted one in an encrypted chat, is red
- encryption: keys to review sit in a card at the top of the chat; a device whose key has not arrived cannot be trusted ahead of it
- devices: your own devices sync trust decisions and chat choices once you have verified each other
- lock: data encryption at first start, with a recovery key shown once. The app lock is the device's own: fingerprint, face or screen lock, Windows Hello, Touch ID
- contacts: Contact info on one page; one status text for all your devices
- chats: Saved messages; sorting and filters in the chat list; a thread opens beside the chat on a wide screen
- accounts: an account menu; New window on the desktop; Connection info with tabs; Service discovery; Settings starts with Accounts; the app opens on the account last in front
- interface: the XML console opens in its own window and saves to a file
- build: Linux: Flatpak, and an AppImage that runs from glibc 2.34 (Ubuntu 22.04, Debian 12, EL9). Android: apk, and a build with Google services. Windows: an installer. macOS: from the Mac build

### Fixes

- android: a server named by an SRV record signs in with the host left empty
- calls: a call whose media path drops ends on both sides; two of your own accounts can call each other on the same app
- rooms: a timed mute ends in mentions only, not every message, and the server's push filter follows the same lists; the crossed bell marks only chats you muted
- notifications: a push from a room opens the room
- devices: two verified devices no longer republish their lists to each other without end; a mode chosen elsewhere shows at once
- messages: messages keep their own dates after the phone slept, and one sent from another device meanwhile keeps the time it was sent
- interface: the People column steps aside when the window is narrow
- linux: no crash on an empty paste, on quit, or on touching the window's edge; dropped files attach; selected text stays selected

## 0.5.9 — 2026-10-16

Changes since 0.5.8. On libtacky 1.0.0-rc7.

### Changes

- interface: Connection info no longer has an XML console tab: the console's own entry in the account menu's More is the way to it. With the tab goes its recording in the background; the console records while it is open

### Fixes

- linux: pasting with nothing on the clipboard no longer crashes the app. The crash is WebKitGTK's (bugs.webkit.org 324466); until its fix ships, the app keeps such a paste from reaching it (PR [#18])

## 0.5.8 — 2026-10-16

Changes since 0.5.7. On libtacky 1.0.0-rc7.

### Closed issues

- encryption: a device whose key has not arrived yet can no longer be marked trusted; a refusal given ahead of the key is kept across restarts and applied when the key comes ([libtacky #5])

### Changes

- interface: XML console has its own entry in the account menu's More again, next to Connection info. On the desktop it opens in a window of its own; on Android, or in a browser that blocks the popup, as a sheet

### Fixes

- desktop: the app no longer crashes on quit; it ended while its store was still being written, and the last changes could be lost. The way out now waits up to ten seconds (PR [#17], PR [libtacky #7])
- linux: dropping a file on the window attaches it to the open chat instead of the window going blank with "Error opening file … No such file or directory"
- interface: dropping a file or a link anywhere the app does not take it does nothing, and the app's window never loads anything but the app

## 0.5.7 — 2026-10-16

Changes since 0.5.6. On libtacky 1.0.0-rc6.

### New

- linux: the AppImage is back, and runs on Ubuntu 22.04, Debian 12, AlmaLinux and Rocky 9 and newer (glibc 2.35, or EL9's 2.34); the earlier one needed glibc 2.39. The host provides its Wayland and GL libraries. Tested on Ubuntu 22.04 and AlmaLinux 9 under a virtual display, not in a real Wayland or GPU session

### Fixes

- interface: the details or People column steps out of the way when the window gets too narrow for it beside the chat; it comes back when the window is wide again

## 0.5.6 — 2026-10-16

Changes since 0.5.4; there was no 0.5.5. On libtacky 1.0.0-rc6.

### Changes

- accounts: the app opens on the account you last had in front, not always the first one

### Fixes

- linux: push notifications work in the Flatpak: it can see a UnifiedPush distributor, and a push can start the app when it is closed
- encryption: devices stay in place while you set their trust; a device whose key has not arrived yet offers no choice and says so; a room member's card stays where it was while you trust or refuse their keys
- interface: a popup menu closes when the window is resized instead of floating where its button used to be

## 0.5.4 — 2026-10-16

Changes since 0.5.3. On libtacky 1.0.0-rc5.

### Fixes

- rooms: tapping a push notification from a room opens the room, also when the tap is what starts the app; it opened an empty chat

## 0.5.3 — 2026-10-16

Changes since 0.5.2. On libtacky 1.0.0-rc5.

### Fixes

- linux: words selected in a message stay selected; the selection was lost as the mouse was released. Ctrl+C copies them, and typing a character or clicking the selection away puts the caret back in the field
- messages: Tab types a tab in the message field (Shift+Tab still leaves it)
- interface: the empty message field no longer shows a horizontal scrollbar at 125 % interface scale and above
- linux: a selection dragged below the window no longer paints a dark strip over the window's shadow margin
- android: the icon in the status bar is the app's glyph at its proper size, not a speck

## 0.5.2 — 2026-10-15

Changes since 0.4.7; 0.4.8 and 0.5.1 were never released, what they would have brought is here. On libtacky 1.0.0-rc5.

### Upgrading

- linux: no AppImage in this version: the Flatpak is the Linux build

### New

- sign-in: a new welcome: "Encrypt your data?" first, then I have an account, Create an account or Restore a backup. Encrypting keeps the key in the phone's or the computer's own key store and shows a recovery key once, which opens your data anywhere else
- sign-in: Sign in names your provider and continues on its own sign-in page, or asks for a password where it has none; the provider screen takes another.im or any server, with the connection by hand if needed. Creating an account asks the provider at once
- desktop: New window opens another window of the app over the same messages, so two accounts can be open side by side; right-click an account to open it in a new window
- interface: Service discovery browses your server's services, with their commands
- contacts: Contact info is one page for everyone, yourself included: Message, Call, Encryption and More, the address and profile, who sees whose status, the shared photos, videos, files, voice messages and links, and De-authorize and Block
- calls: the call button offers Audio call and Video call, and video calls work in the desktop and Android apps
- calls: a new call screen: the other side's video fills it, or their picture without video; your camera in a corner; a timer; switching the microphone, speaker and camera during the call; the connection's details; and the seven-emoji security code to compare
- calls: calls show in the chat as bubbles, on the side of whoever called: "Outgoing call", "Missed call" and so on, a green or red arrow with the time and length, and a button to call back
- telegram: a Telegram @username can be looked up through the gateway, from Find people's Telegram row or by typing @name in New chat

### Changes

- lock: the app lock is your device's own lock: the phone's fingerprint, face or screen lock on Android, Windows Hello on Windows, Touch ID or your password on a Mac. The app keeps no PIN of its own any more; one set before is removed, and the device's lock takes its place where there is one
- lock: turn the app lock on in Settings, Privacy; it asks at start and after time away. Linux has no app lock: lock your session's screen instead
- lock: the app relocks after time away and also when its window is left open with nobody at it
- lock: a call answered while the phone is locked puts the lock up too
- android: with the lock on the recent-apps preview stays blank and screenshots of the app are refused
- lock: the XML console window closes as the app locks
- rooms: a room's people have their own button in the chat header, next to the padlock, and open beside the chat
- messages: an open thread sits beside the chat on a wide screen instead of over it
- rooms: a room's People tab no longer carries the "What do these mean?" legend
- accounts: the account row at the top of the chat list is one wide button that opens an account menu: every account with its status, Add an account, Set status, My profile, Saved messages, Contacts and Settings, and More with Connection info, Server commands, Transports, Service discovery and New window
- interface: Connection info is one window with tabs: the connection, the server's supported XEPs, the XML console and the notification delivery
- settings: they start with Accounts: add, edit and remove accounts, and each account's push
- settings: "Chats and appearance" is now Appearance, with a switch for the status dots on pictures
- notifications: a soft notification sound and optional throttling (one notification and a summary per window of 10 s to 5 min)
- chats: Saved messages is an ordinary chat until you pin it; pinned, it is always first. Pinned chats wear a pin instead of a star
- chats: the chat list sorts by activity or by name and can hide dialogs, group chats or offline contacts
- search: the chat list's search field is shown by default
- contacts: your status text is one for all your devices, published as your mood (XEP-0107); a contact's line reads what they published the same way. A server that takes no mood gets the old per-device status
- encryption: each encrypted message carries a small shield instead of the padlock. Its mark is the trust: a check for a verified key, "!" for a key trusted without checking, "x" for a key you refused. Its fill is the version: solid for OMEMO 2, outline for 0.3, half for both
- encryption: a message from a key you refused is red, and says so. So is a message sent without encryption in a chat that is encrypted. Text, pictures and files follow the same rule for the mark
- encryption: "Review encryption keys" is a small card over the top of the chat that says what is waiting ("2 new devices of hx26 to review"), with one Review button; "Messages in this chat are not encrypted" is such a card too
- encryption: the encryption button in the chat header is a lock. Its menu has an OMEMO switch, and while it is on, Enable OMEMO 2 and Enable legacy OMEMO under it: both on sends each device the newest version it speaks, one on sends only that version
- messages: who is typing reads "··· typing" in the chat header and the chat list
- messages: the message field has no "Message `<name>`" placeholder
- messages: links are the same size as the words around them
- desktop: the cursor comes back to the message field when a window, menu or dialog closes and after a click on a button in the chat, but not while messages are selected or another field is in use
- interface: Auto is the first accent and red is gone
- interface: Night mode is in the account menu's More
- interface: in Night, incoming bubbles and the message field are a little darker, and every select is readable

### Fixes

- linux: touching the window's edge with a finger no longer crashes GNOME Shell
- linux: the window can be resized and moved by touch
- sign-in: when creating an account, Repeat password is a field of the server's form, required, with Enter submitting like the others
- sign-in: a changed host, port or WebSocket URL is applied at once
- web: signing in works again
- gateways: Transports and Find people see a gateway that came online after you signed in
- android: a phone whose System WebView is older than 80 sees "Update Android System WebView" instead of a white page, and the app itself now runs on WebView 80 and later
- media: closing a picture or the media gallery leaves the chat where you had scrolled it, instead of jumping down to the newest message
- messages: a message too large for the server fails instead of staying pending for good
- messages: a message whose body is empty is kept
- encryption: broken OMEMO sessions heal again, which rc1 to rc4 of libtacky 1.0.0 had lost
- calls: a second incoming call is answered as busy
- accounts: calls and transfers end before an account is disabled
- rooms: a room muted for a time goes back to mentions only when the time is up, and so does Unmute on a room. It was set to notify on every message, so a phone was woken for every message in it
- messages: messages that arrived while the phone slept keep their own dates: they were all dated at the wake
- devices: pinned chats, tags, the auto-download list and encryption choices are kept in step across your devices through one mechanism; older devices keep syncing with it
- lock: what is deleted from the message store is zeroed, so a removed setting or message cannot be read back from a copy of the file

## 0.4.7 — 2026-10-12

Changes since 0.4.6. On libtacky 1.0.0-beta7. For Linux, Android and Windows; macOS stays on 0.4.0.

### Upgrading

- android: the app's ID is now `im.another.messenger` (it was `im.another.desktop`), so on Android it is a new app: it does not update the old one. Install it beside the old app and log in again, then remove the old one
- desktop: on Linux, Windows and macOS the first start moves your settings, unsent files and, in the Flatpak, your messages to the new name

### Security

- android: the app's data is no longer backed up by Android: your keys and messages stay on the phone
- android: answering a call cannot unlock the phone's screen without a ringing call; other apps can no longer open chats or answer calls through the app
- sign-in: a link that would sign you in asks first; sign-in is protected against a TLS downgrade (XEP-0515)
- lock: the app lock keeps the keyboard away from the app behind it
- contacts: a contact request always shows the address beside the name the person chose, and accepting no longer saves that name
- messages: a very long message no longer freezes the app
- accounts: removing an account also removes its push registration
- notifications: registering for push no longer sends your list of chats to the server. Filtering muted chats on the server is a setting in Privacy and security, off by default

### New

- sign-in: a new sign-in screen. Signing in through your server's own page (OAuth) is the default; also a QR code from your other device, restoring a backup, and a password sign-in with options. The provider can be changed, and creating an account answers the server's proof of work by default, or its picture captcha
- lock: at the first start the app offers to encrypt your messages on this device where it can keep the key safely (Android's Keystore, the system's keyring on the desktop). It then shows a recovery phrase once, to write down: it opens your messages if this device's key is lost
- devices: linking a device by QR code verifies the encryption keys of both devices for each other. Your own devices that are still unverified are listed in Encryption information, with Verify and Trust
- android: two builds. The usual one is unchanged: notifications through a UnifiedPush app such as ntfy, or the app staying connected, and no Google code. The new "gms" build also uses Google's push service when no UnifiedPush app is installed and the phone has Google Play services. Both show who wrote and how many, never what: the push is sealed for this phone alone
- messages: "Use threads", off by default. Off, every reply shows in the chat, also those made in a thread. On, a message with replies in a thread shows who replied, how many and when, and opens the thread

### Changes

- settings: Preferences are a dialog on the desktop, with Chats and appearance first, a new Calls page to pick and test the camera, microphone and speaker, and contact requests under Privacy
- interface: the theme follows the system by default; turn that off to choose Night or Day yourself
- interface: the accent colours are softer pastels; Day's chat is white with a pale pattern
- desktop: "Show icon in the tray" and "Stay connected when closed", which replaces "Close to tray" and "Keep running in the background". Without a tray icon, closing the window quits the app

### Fixes

- devices: catching up after hours offline is much faster and no longer redraws the app for every message, so the phone stays cool
- rooms: replies from Cheogram in group chats show in the chat again

## 0.4.6 — 2026-10-12

Changes since 0.4.5. On libtacky 1.0.0-beta6. For Linux, Android and Windows; macOS stays on 0.4.0.

### New

- interface: two themes, Night (the default) and Day, and an accent colour of your choice, or one taken from your chat wallpaper

### Changes

- messages: who is typing shows in the chat's header and in the chat list, as three small dots, instead of a row inside the chat
- chats: the whole header bar opens the contact
- chats: a person's chat-list row is named by their roster name, else by the nickname they publish
- chats: the new-chat and forward pickers show the same presence dots as the chat list
- media: when a video or picture cannot be shown, the viewer says why and the log records it

### Fixes

- desktop: files dropped on the app's window reach the chat again
- files: encrypted pictures are uploaded under their real file type, so clients such as Gajim show them inline
- encryption: broken OMEMO sessions are healed without losing them
- desktop: a crash found by fuzzing is fixed

## 0.4.5 — 2026-10-12

Changes since 0.4.4. On libtacky 1.0.0-beta5. For Linux, Android and Windows; macOS stays on 0.4.0.

### Security

- sign-in: from a security audit of libtacky's native parts: channel binding follows the standards for every certificate, and a connection that cannot bind is no longer quietly talked down
- calls: calls no longer open a data channel
- devices: the encryption choices and trusted keys synced from another of your devices are taken only from one you have verified
- encryption: the media engine, the key store and the network core are hardened against malformed input

### Changes

- settings: About shows the commit of the app and of libtacky, also for a release build
- languages: every interface string is translated again in all seven languages

### Fixes

- chats: the "New messages" line sits exactly above the first message you have not read, also when replies in threads are unread

## 0.4.4 — 2026-10-12

Changes since 0.4.3. On libtacky 1.0.0-beta4. For Linux, Android and Windows; macOS stays on 0.4.0.

### New

- encryption: chosen from the padlock: a tap opens Prefer OMEMO 2 (the default), Require OMEMO 2, OMEMO 0.3 only (for debugging) and No encryption, plus Encryption information; a long press or right click opens Encryption information directly
- encryption: with Prefer OMEMO 2, a line in the chat says when a device is reached with the older OMEMO 0.3
- devices: your choice of encryption for each chat, and the keys you trust, refuse or accept, follow you to your other devices
- files: auto-download from chosen servers: right-click (or long-press) a file and pick "Auto-download from `<server>`"; every file from that server up to your size limit then downloads by itself. The list follows you to your other devices and can be edited in Preferences
- chats: a "New messages" line marks where the unread messages begin when you open a chat

### Changes

- encryption: messages from a device you don't trust are now shown, with a warning colour on their padlock, instead of being dropped

### Fixes

- interface: the XML console can send stanzas again

## 0.4.3 — 2026-10-12

Changes since 0.4.2. On libtacky 1.0.0-beta3. For Linux, Android and Windows; macOS stays on 0.4.0.

### Changes

- encryption: when a contact reinstalls their app and their device comes back with a new key, it keeps working instead of being marked "compromised" for good, as long as you have not verified any of their devices (blind trust). If you have, the change waits for you, and the device's row in Encryption information shows the new fingerprint with an "Accept new key" button

### Fixes

- encryption: the yellow "Review encryption keys" bar goes away once you have decided about the contact's keys; with two devices of your own it never went
- android: tapping empty space in a chat no longer takes the cursor out of the message field, which left a physical keyboard typing nowhere. The on-screen keyboard now closes with its own key or Back

## 0.4.2 — 2026-10-12

Changes since 0.4.1. On libtacky 1.0.0-beta2. For Linux, Android and Windows; macOS stays on 0.4.0.

### Fixes

- encryption: contacts whose clients sign their keys the older libsignal way are reached with OMEMO 2 again; those devices only ever got the older OMEMO 0.3. A device whose keys are refused is named in the log once

## 0.4.1 — 2026-10-11

Changes since 0.4.0. On libtacky 1.0.0-beta1 with one fix on top. For Linux, Android and Windows; macOS stays on 0.4.0.

### Fixes

- messages: clicking the chat that is already open in the list no longer takes the cursor out of the message field
- windows: the app starts again. The 0.4.0 installer first published stopped at "storage.status did not answer"; the installer on the 0.4.0 release was replaced the next day with this fix

## 0.4.0 — 2026-10-10

Changes since 0.3.8. On libtacky 1.0.0-beta1.

### New

- encryption: when a contact or your own account gets a new device, the app asks you: trust it, trust it without checking, or decline
- encryption: a yellow bar under the chat header says "Review encryption keys" when a key in the chat needs your attention. Tap it to see the keys
- encryption: messages to people who use OMEMO 2 only (for example Kaidan) are encrypted (since 0.3.8). In a chat where some people use the old OMEMO and some the new one, everyone can read your messages
- rooms: private messages in a group chat open as their own chat, named after the person and the group. Start one from the group's member list
- rooms: click someone's picture in a group chat to see who they are
- media: copy a picture from the picture viewer: the Copy button, Ctrl+C (⌘C on a Mac), or right-click on the picture
- settings: About shows the app version, the libtacky version, the build date and the call engine, with a "Copy all" button for bug reports

### Changes

- encryption: the padlock says which OMEMO version a chat uses. A message shows a lock when it is encrypted: in the accent colour when you checked that key yourself, plain when it was trusted without checking
- encryption: old encrypted messages this device can't read no longer fill the chat: one line per day instead, such as "358 encrypted messages can't be read on this device", and tapping it explains why
- rooms: group chats that aren't encrypted no longer show a "not encrypted" line
- contacts: contact requests are no longer a big card at the top of the list. The person shows up as a normal chat, and the chat has a small bar with Accept and Decline
- messages: someone typing is a faint "… is typing" line at the bottom of the chat
- chats: a chat is marked as read the first time you open it; pinned chats are the same on all your devices
- interface: new icons everywhere (Lucide)
- settings: seven groups instead of eight, the most used first. "Back" inside settings goes back one step instead of closing everything
- linux: the app draws its own title bar. You can switch back to the system title bar in Settings
- macos: the window buttons sit inside the app's header, the chat list header has just search and a pencil, and the app has a proper Dock icon
- android: notifications go through the new push server (apushd)

### Fixes

- messages: replies that arrive while you're away show up in the right place and keep the time they were sent
- messages: a message you sent just before closing the app is no longer sent twice
- devices: catching up after being offline is two to four times faster, and long history pages from slow servers are waited for instead of given up
- devices: a connection that the system interrupts is tried again instead of dropped
- devices: your other devices see a chat as read even when your reply is the last message
- android: the app starts even when calls can't be set up; calls then show as unavailable

## 0.3.8 — 2026-10-10

Changes since 0.3.7. On libtacky 1.0.0-alpha11.

### New

- encryption: the first version with OMEMO 2 and the new-device question; 0.4.0 tells more
- rooms: private messages in group chats
- devices: the faster catch-up

### Fixes

- android: the app of 0.3.7 had an older libtacky inside by mistake

## 0.3.7 — 2026-10-09

Changes since 0.3.6. On libtacky 1.0.0-alpha10.

### Changes

- chats: a chat is only marked as read as far as you have scrolled, and never while it is hidden behind another window or the app is locked
- encryption: a group's encryption info shows who needs attention and why

### Fixes

- sign-in: signing up works with servers on another port or behind direct TLS
- calls: a call that drops because of the connection shows as failed
- rooms: corrections, reactions and replies in groups land on the right message

## 0.3.6 — 2026-10-08

Changes since 0.3.5. On libtacky 1.0.0-alpha7.

### Upgrading

- encryption: OMEMO runs on libtacky's own code now. After updating, your contacts see one new device of yours to trust

### Changes

- files: saving a file asks where, and tells you where it went
- messages: "Typing" moved from the header to a small note at the bottom of the chat

### Fixes

- messages: a message too big for the server is refused before sending instead of breaking the connection
- interface: thousands of status updates at once (for example from a gateway) no longer freeze the app

## 0.3.5 — 2026-10-05

Changes since 0.3.4. On libtacky 1.0.0-alpha3.

### Changes

- search: search in the chat list opens with the magnifying glass
- chats: New chat moved to the button next to it

### Fixes

- linux: pasting pictures under Wayland works again, and the unread count on the launcher comes back after unlocking

## 0.3.4 — 2026-10-05

Changes since 0.3.3. On libtacky 1.0.0-alpha3.

### Changes

- desktop: notifications show the picture, name and message, and none while the window is in front
- contacts: a contact's status follows when they were last active: online, away since a time, or last seen on a date

## 0.3.3 — 2026-10-05

Changes since 0.3.2. On libtacky 1.0.0-alpha3.

### New

- accounts: several accounts, all of them still notifying
- chats: pinned messages
- files: several files sent as one album
- messages: forwarding several messages at once, xmpp: links, and a warning before opening web links

### Changes

- interface: a new layout: Settings as a list of groups, chat details in a window or a side panel

## 0.3.2 — 2026-10-05

Changes since 0.3.1. On a libtacky after 0.9.9-alpha5.

### New

- messages: typing notifications both ways, with a setting to stop sending yours
- rooms: encrypted group chats get the padlock and their own encryption info

### Changes

- messages: two grey ticks when delivered, two coloured ticks when read
- desktop: a simpler tray icon with a red dot for unread messages

## 0.3.1 — 2026-10-02

Changes since 0.3.0. On libtacky 0.9.9-alpha5.

### New

- desktop: a tray icon, with an option to close to the tray
- chats: chats can be closed (Ctrl+W) and come back with their next message
- contacts: Contact info lists each device and lets you change who sees whose status

### Changes

- media: pictures show again faster, from saved thumbnails
- android: the app follows the network and stops retrying when there is none

## 0.3.0 — 2026-10-02

Changes since 0.2.0. On libtacky 0.9.9-alpha4.

### New

- messages: voice messages and round video messages: hold the button to record
- interface: Connection info and an XML console in the account menu
- encryption: encryption info for each chat: devices, fingerprints, trust, and when each device was last seen

### Changes

- notifications: muted chats no longer send push notifications
- media: one tap opens a picture
- chats: Saved messages stays at the top

[#17]: https://dev.another.im/another-im/anotherim-js/pulls/17
[#18]: https://dev.another.im/another-im/anotherim-js/pulls/18
[#22]: https://dev.another.im/another-im/anotherim-js/issues/22
[#23]: https://dev.another.im/another-im/anotherim-js/issues/23
[#24]: https://dev.another.im/another-im/anotherim-js/issues/24
[#25]: https://dev.another.im/another-im/anotherim-js/issues/25
[#26]: https://dev.another.im/another-im/anotherim-js/issues/26
[#27]: https://dev.another.im/another-im/anotherim-js/issues/27
[#28]: https://dev.another.im/another-im/anotherim-js/issues/28
[#29]: https://dev.another.im/another-im/anotherim-js/issues/29
[#30]: https://dev.another.im/another-im/anotherim-js/issues/30
[#31]: https://dev.another.im/another-im/anotherim-js/issues/31
[#32]: https://dev.another.im/another-im/anotherim-js/issues/32
[#33]: https://dev.another.im/another-im/anotherim-js/issues/33
[#36]: https://dev.another.im/another-im/anotherim-js/issues/36
[#37]: https://dev.another.im/another-im/anotherim-js/issues/37
[#38]: https://dev.another.im/another-im/anotherim-js/issues/38
[#39]: https://dev.another.im/another-im/anotherim-js/issues/39
[#40]: https://dev.another.im/another-im/anotherim-js/issues/40
[#41]: https://dev.another.im/another-im/anotherim-js/issues/41
[#43]: https://dev.another.im/another-im/anotherim-js/issues/43
[#44]: https://dev.another.im/another-im/anotherim-js/issues/44
[#45]: https://dev.another.im/another-im/anotherim-js/issues/45
[#46]: https://dev.another.im/another-im/anotherim-js/issues/46
[#47]: https://dev.another.im/another-im/anotherim-js/issues/47
[#48]: https://dev.another.im/another-im/anotherim-js/issues/48
[#52]: https://dev.another.im/another-im/anotherim-js/issues/52
[#53]: https://dev.another.im/another-im/anotherim-js/issues/53
[#54]: https://dev.another.im/another-im/anotherim-js/issues/54
[#55]: https://dev.another.im/another-im/anotherim-js/issues/55
[#56]: https://dev.another.im/another-im/anotherim-js/issues/56
[#58]: https://dev.another.im/another-im/anotherim-js/issues/58
[#59]: https://dev.another.im/another-im/anotherim-js/issues/59
[#60]: https://dev.another.im/another-im/anotherim-js/issues/60
[#61]: https://dev.another.im/another-im/anotherim-js/issues/61
[#62]: https://dev.another.im/another-im/anotherim-js/issues/62
[#63]: https://dev.another.im/another-im/anotherim-js/issues/63
[#65]: https://dev.another.im/another-im/anotherim-js/issues/65
[#66]: https://dev.another.im/another-im/anotherim-js/pulls/66
[#68]: https://dev.another.im/another-im/anotherim-js/issues/68
[#69]: https://dev.another.im/another-im/anotherim-js/issues/69
[#71]: https://dev.another.im/another-im/anotherim-js/issues/71
[#72]: https://dev.another.im/another-im/anotherim-js/issues/72
[#73]: https://dev.another.im/another-im/anotherim-js/issues/73
[#74]: https://dev.another.im/another-im/anotherim-js/issues/74
[#75]: https://dev.another.im/another-im/anotherim-js/issues/75
[#76]: https://dev.another.im/another-im/anotherim-js/issues/76
[#77]: https://dev.another.im/another-im/anotherim-js/issues/77
[#78]: https://dev.another.im/another-im/anotherim-js/issues/78
[#79]: https://dev.another.im/another-im/anotherim-js/issues/79
[#84]: https://dev.another.im/another-im/anotherim-js/issues/84
[#85]: https://dev.another.im/another-im/anotherim-js/issues/85
[#87]: https://dev.another.im/another-im/anotherim-js/issues/87
[#89]: https://dev.another.im/another-im/anotherim-js/pulls/89
[#90]: https://dev.another.im/another-im/anotherim-js/pulls/90
[#91]: https://dev.another.im/another-im/anotherim-js/issues/91
[#93]: https://dev.another.im/another-im/anotherim-js/issues/93
[#94]: https://dev.another.im/another-im/anotherim-js/issues/94
[#95]: https://dev.another.im/another-im/anotherim-js/issues/95
[#96]: https://dev.another.im/another-im/anotherim-js/issues/96
[#98]: https://dev.another.im/another-im/anotherim-js/issues/98
[#99]: https://dev.another.im/another-im/anotherim-js/issues/99
[#104]: https://dev.another.im/another-im/anotherim-js/pulls/104
[#105]: https://dev.another.im/another-im/anotherim-js/pulls/105
[#106]: https://dev.another.im/another-im/anotherim-js/issues/106
[#107]: https://dev.another.im/another-im/anotherim-js/issues/107
[#108]: https://dev.another.im/another-im/anotherim-js/issues/108
[#109]: https://dev.another.im/another-im/anotherim-js/issues/109
[#110]: https://dev.another.im/another-im/anotherim-js/issues/110
[#111]: https://dev.another.im/another-im/anotherim-js/issues/111
[#112]: https://dev.another.im/another-im/anotherim-js/issues/112
[#113]: https://dev.another.im/another-im/anotherim-js/issues/113
[#114]: https://dev.another.im/another-im/anotherim-js/issues/114
[#115]: https://dev.another.im/another-im/anotherim-js/issues/115
[#116]: https://dev.another.im/another-im/anotherim-js/pulls/116
[#118]: https://dev.another.im/another-im/anotherim-js/issues/118
[#119]: https://dev.another.im/another-im/anotherim-js/issues/119
[#120]: https://dev.another.im/another-im/anotherim-js/pulls/120
[#121]: https://dev.another.im/another-im/anotherim-js/pulls/121
[#122]: https://dev.another.im/another-im/anotherim-js/pulls/122
[#124]: https://dev.another.im/another-im/anotherim-js/pulls/124
[#128]: https://dev.another.im/another-im/anotherim-js/pulls/128
[#129]: https://dev.another.im/another-im/anotherim-js/pulls/129
[#130]: https://dev.another.im/another-im/anotherim-js/pulls/130
[#131]: https://dev.another.im/another-im/anotherim-js/issues/131
[#132]: https://dev.another.im/another-im/anotherim-js/issues/132
[#133]: https://dev.another.im/another-im/anotherim-js/issues/133
[#134]: https://dev.another.im/another-im/anotherim-js/issues/134
[#135]: https://dev.another.im/another-im/anotherim-js/issues/135
[#137]: https://dev.another.im/another-im/anotherim-js/issues/137
[#140]: https://dev.another.im/another-im/anotherim-js/issues/140
[#141]: https://dev.another.im/another-im/anotherim-js/pulls/141
[#142]: https://dev.another.im/another-im/anotherim-js/pulls/142
[#143]: https://dev.another.im/another-im/anotherim-js/issues/143
[#144]: https://dev.another.im/another-im/anotherim-js/issues/144
[#145]: https://dev.another.im/another-im/anotherim-js/issues/145
[#146]: https://dev.another.im/another-im/anotherim-js/issues/146
[#147]: https://dev.another.im/another-im/anotherim-js/issues/147
[#148]: https://dev.another.im/another-im/anotherim-js/issues/148
[#150]: https://dev.another.im/another-im/anotherim-js/pulls/150
[#152]: https://dev.another.im/another-im/anotherim-js/issues/152
[#153]: https://dev.another.im/another-im/anotherim-js/issues/153
[#154]: https://dev.another.im/another-im/anotherim-js/issues/154
[#155]: https://dev.another.im/another-im/anotherim-js/issues/155
[#156]: https://dev.another.im/another-im/anotherim-js/issues/156
[#157]: https://dev.another.im/another-im/anotherim-js/issues/157
[#158]: https://dev.another.im/another-im/anotherim-js/pulls/158
[#159]: https://dev.another.im/another-im/anotherim-js/issues/159
[#160]: https://dev.another.im/another-im/anotherim-js/issues/160
[#161]: https://dev.another.im/another-im/anotherim-js/issues/161
[#162]: https://dev.another.im/another-im/anotherim-js/issues/162
[#170]: https://dev.another.im/another-im/anotherim-js/issues/170
[#171]: https://dev.another.im/another-im/anotherim-js/issues/171
[#172]: https://dev.another.im/another-im/anotherim-js/issues/172
[#173]: https://dev.another.im/another-im/anotherim-js/issues/173
[#174]: https://dev.another.im/another-im/anotherim-js/issues/174
[#175]: https://dev.another.im/another-im/anotherim-js/issues/175
[#176]: https://dev.another.im/another-im/anotherim-js/issues/176
[#177]: https://dev.another.im/another-im/anotherim-js/issues/177
[#180]: https://dev.another.im/another-im/anotherim-js/pulls/180
[#181]: https://dev.another.im/another-im/anotherim-js/issues/181
[#182]: https://dev.another.im/another-im/anotherim-js/pulls/182
[#183]: https://dev.another.im/another-im/anotherim-js/issues/183
[#184]: https://dev.another.im/another-im/anotherim-js/pulls/184
[#185]: https://dev.another.im/another-im/anotherim-js/pulls/185
[#186]: https://dev.another.im/another-im/anotherim-js/pulls/186
[#188]: https://dev.another.im/another-im/anotherim-js/pulls/188
[#190]: https://dev.another.im/another-im/anotherim-js/issues/190
[#191]: https://dev.another.im/another-im/anotherim-js/pulls/191
[#192]: https://dev.another.im/another-im/anotherim-js/issues/192
[#193]: https://dev.another.im/another-im/anotherim-js/issues/193
[#194]: https://dev.another.im/another-im/anotherim-js/pulls/194
[#195]: https://dev.another.im/another-im/anotherim-js/issues/195
[#197]: https://dev.another.im/another-im/anotherim-js/issues/197
[#198]: https://dev.another.im/another-im/anotherim-js/issues/198
[#200]: https://dev.another.im/another-im/anotherim-js/pulls/200
[#201]: https://dev.another.im/another-im/anotherim-js/issues/201
[#212]: https://dev.another.im/another-im/anotherim-js/issues/212
[#213]: https://dev.another.im/another-im/anotherim-js/pulls/213
[#214]: https://dev.another.im/another-im/anotherim-js/pulls/214
[#215]: https://dev.another.im/another-im/anotherim-js/issues/215
[#217]: https://dev.another.im/another-im/anotherim-js/issues/217
[#219]: https://dev.another.im/another-im/anotherim-js/issues/219
[#220]: https://dev.another.im/another-im/anotherim-js/issues/220
[#227]: https://dev.another.im/another-im/anotherim-js/issues/227
[#228]: https://dev.another.im/another-im/anotherim-js/issues/228
[#231]: https://dev.another.im/another-im/anotherim-js/issues/231
[#236]: https://dev.another.im/another-im/anotherim-js/issues/236
[#237]: https://dev.another.im/another-im/anotherim-js/issues/237
[#238]: https://dev.another.im/another-im/anotherim-js/issues/238
[#239]: https://dev.another.im/another-im/anotherim-js/issues/239
[#241]: https://dev.another.im/another-im/anotherim-js/issues/241
[#242]: https://dev.another.im/another-im/anotherim-js/issues/242
[#243]: https://dev.another.im/another-im/anotherim-js/issues/243
[#244]: https://dev.another.im/another-im/anotherim-js/issues/244
[#245]: https://dev.another.im/another-im/anotherim-js/issues/245
[#248]: https://dev.another.im/another-im/anotherim-js/issues/248
[#249]: https://dev.another.im/another-im/anotherim-js/issues/249
[#250]: https://dev.another.im/another-im/anotherim-js/issues/250
[#251]: https://dev.another.im/another-im/anotherim-js/issues/251
[#252]: https://dev.another.im/another-im/anotherim-js/issues/252
[#253]: https://dev.another.im/another-im/anotherim-js/issues/253
[#255]: https://dev.another.im/another-im/anotherim-js/issues/255
[#256]: https://dev.another.im/another-im/anotherim-js/issues/256
[#259]: https://dev.another.im/another-im/anotherim-js/issues/259
[#261]: https://dev.another.im/another-im/anotherim-js/issues/261
[#265]: https://dev.another.im/another-im/anotherim-js/issues/265
[#267]: https://dev.another.im/another-im/anotherim-js/issues/267
[#268]: https://dev.another.im/another-im/anotherim-js/issues/268
[#269]: https://dev.another.im/another-im/anotherim-js/issues/269
[#271]: https://dev.another.im/another-im/anotherim-js/issues/271
[#272]: https://dev.another.im/another-im/anotherim-js/issues/272
[#274]: https://dev.another.im/another-im/anotherim-js/issues/274
[#275]: https://dev.another.im/another-im/anotherim-js/issues/275
[#277]: https://dev.another.im/another-im/anotherim-js/issues/277
[#278]: https://dev.another.im/another-im/anotherim-js/issues/278
[#279]: https://dev.another.im/another-im/anotherim-js/issues/279
[#280]: https://dev.another.im/another-im/anotherim-js/issues/280
[#283]: https://dev.another.im/another-im/anotherim-js/issues/283
[#285]: https://dev.another.im/another-im/anotherim-js/issues/285
[#295]: https://dev.another.im/another-im/anotherim-js/pulls/295
[#299]: https://dev.another.im/another-im/anotherim-js/issues/299
[#300]: https://dev.another.im/another-im/anotherim-js/issues/300
[#301]: https://dev.another.im/another-im/anotherim-js/issues/301
[#302]: https://dev.another.im/another-im/anotherim-js/issues/302
[#303]: https://dev.another.im/another-im/anotherim-js/issues/303
[#306]: https://dev.another.im/another-im/anotherim-js/issues/306
[#308]: https://dev.another.im/another-im/anotherim-js/issues/308
[#309]: https://dev.another.im/another-im/anotherim-js/issues/309
[#310]: https://dev.another.im/another-im/anotherim-js/issues/310
[#311]: https://dev.another.im/another-im/anotherim-js/issues/311
[#312]: https://dev.another.im/another-im/anotherim-js/issues/312
[#313]: https://dev.another.im/another-im/anotherim-js/issues/313
[#314]: https://dev.another.im/another-im/anotherim-js/issues/314
[#315]: https://dev.another.im/another-im/anotherim-js/issues/315
[#316]: https://dev.another.im/another-im/anotherim-js/pulls/316
[#317]: https://dev.another.im/another-im/anotherim-js/issues/317
[#318]: https://dev.another.im/another-im/anotherim-js/issues/318
[#319]: https://dev.another.im/another-im/anotherim-js/issues/319
[#320]: https://dev.another.im/another-im/anotherim-js/issues/320
[#321]: https://dev.another.im/another-im/anotherim-js/issues/321
[#322]: https://dev.another.im/another-im/anotherim-js/issues/322
[#325]: https://dev.another.im/another-im/anotherim-js/pulls/325
[#327]: https://dev.another.im/another-im/anotherim-js/issues/327
[#328]: https://dev.another.im/another-im/anotherim-js/issues/328
[#330]: https://dev.another.im/another-im/anotherim-js/issues/330
[#331]: https://dev.another.im/another-im/anotherim-js/issues/331
[#332]: https://dev.another.im/another-im/anotherim-js/issues/332
[#333]: https://dev.another.im/another-im/anotherim-js/issues/333
[#334]: https://dev.another.im/another-im/anotherim-js/issues/334
[#335]: https://dev.another.im/another-im/anotherim-js/issues/335
[#336]: https://dev.another.im/another-im/anotherim-js/issues/336
[#339]: https://dev.another.im/another-im/anotherim-js/issues/339
[#340]: https://dev.another.im/another-im/anotherim-js/issues/340
[#341]: https://dev.another.im/another-im/anotherim-js/issues/341
[#343]: https://dev.another.im/another-im/anotherim-js/issues/343
[#344]: https://dev.another.im/another-im/anotherim-js/issues/344
[#345]: https://dev.another.im/another-im/anotherim-js/issues/345
[#346]: https://dev.another.im/another-im/anotherim-js/issues/346
[#347]: https://dev.another.im/another-im/anotherim-js/issues/347
[#348]: https://dev.another.im/another-im/anotherim-js/pulls/348
[#349]: https://dev.another.im/another-im/anotherim-js/pulls/349
[#350]: https://dev.another.im/another-im/anotherim-js/issues/350
[libtacky #5]: https://dev.another.im/another-im/libtacky/issues/5
[libtacky #7]: https://dev.another.im/another-im/libtacky/pulls/7
[libtacky #12]: https://dev.another.im/another-im/libtacky/issues/12
[libtacky #13]: https://dev.another.im/another-im/libtacky/issues/13
[libtacky #20]: https://dev.another.im/another-im/libtacky/issues/20
[libtacky #21]: https://dev.another.im/another-im/libtacky/issues/21
[libtacky #38]: https://dev.another.im/another-im/libtacky/issues/38
[libtacky #39]: https://dev.another.im/another-im/libtacky/issues/39
[libtacky #51]: https://dev.another.im/another-im/libtacky/issues/51
[libtacky #55]: https://dev.another.im/another-im/libtacky/issues/55
[libtacky #56]: https://dev.another.im/another-im/libtacky/issues/56
[libtacky #59]: https://dev.another.im/another-im/libtacky/issues/59
[libtacky #70]: https://dev.another.im/another-im/libtacky/pulls/70
[libtacky #74]: https://dev.another.im/another-im/libtacky/issues/74
[libtacky #76]: https://dev.another.im/another-im/libtacky/issues/76
[libtacky #79]: https://dev.another.im/another-im/libtacky/issues/79
[libtacky #80]: https://dev.another.im/another-im/libtacky/issues/80
[libtacky #88]: https://dev.another.im/another-im/libtacky/issues/88
[libtacky #182]: https://dev.another.im/another-im/libtacky/issues/182
[libtacky #183]: https://dev.another.im/another-im/libtacky/issues/183
[libtacky #184]: https://dev.another.im/another-im/libtacky/issues/184
[libtacky #189]: https://dev.another.im/another-im/libtacky/issues/189
[libtacky #194]: https://dev.another.im/another-im/libtacky/issues/194
[libtacky #197]: https://dev.another.im/another-im/libtacky/issues/197
[libtacky #203]: https://dev.another.im/another-im/libtacky/issues/203
[libtacky #204]: https://dev.another.im/another-im/libtacky/issues/204
[libtacky #206]: https://dev.another.im/another-im/libtacky/issues/206
[libtacky #207]: https://dev.another.im/another-im/libtacky/issues/207
[libtacky #208]: https://dev.another.im/another-im/libtacky/issues/208
[interop #39]: https://dev.another.im/another-im/interop/issues/39
[interop #40]: https://dev.another.im/another-im/interop/issues/40
[interop #44]: https://dev.another.im/another-im/interop/pulls/44
[interop #52]: https://dev.another.im/another-im/interop/issues/52
[interop #57]: https://dev.another.im/another-im/interop/issues/57
[interop #64]: https://dev.another.im/another-im/interop/issues/64
[interop #67]: https://dev.another.im/another-im/interop/issues/67
