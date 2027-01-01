# Features

What the client does today, by area. The protocol side of each comes from
libtacky; its `docs/features.md` lists every specification with its status.

## Accounts

- Several accounts in a ☰ drawer (phone and desktop): the one picked is who you write as; each account's row has its own ⋯ menu (Disconnect, Edit account, Add an account…), the drawer's foot the app's and libtacky's versions
- Windows with names, each with its own filters, look, pins and notifications: docked as tiles of a rail (a bar on a phone, pulled up past the list's end) or apart as windows of their own on the desktop, a tile dragged off the dock or "Open as a window"; "Use multi window interface" in Settings, none of it in a browser (docs/multi-window.md)
- Pull the chat list down on a phone for the search bar
- Profile cover (https://ns.another.im/cover/0): shown on the drawer and profiles, set in Edit profile
- Sign in by password or OAuth
- Organisation sign-in through an SSO broker
- Sign up in-band, with CAPTCHA or proof-of-work
- Log in from another device by QR code
- Sessions in My profile: every device signed in (XEP-0494), or those online

## Chats

- One-to-one chats with history from the server archive
- Delivery ticks, read markers, typing
- Reply, edit, react, forward, pin, multi-select
- Pin for me, or for both / for everyone: a line in the chat where it was pinned, a notice to the others
- Retracted messages kept, with edit history
- An edit shows its own time, "(edited 01:26)" or the day; a message edited long after you read it, or rewritten, is unread again: counted like a mention, the chat opens at it, read by being seen (libtacky 1.4)
- Threads
- A chat with yourself, opened from My profile or the drawer, your status under your name; shown as Saved messages, or as your own contact (Appearance)
- Search in a chat or across an account
- Albums with captions
- Silent messages (long press on Send)
- Past 10,000 characters Send offers the words as a text file; they are kept on the device until the file has gone
- Files attached to an unsent message on all of one's own devices, sent from any of them; its cross takes it off all of them and deletes it from the server at once, where the server offers that (not tried on two real phones)
- What is written, edited, reacted to or deleted offline waits with a clock and goes by itself, after a restart too; an edit that is refused gives its words back
- Places, contact cards
- Polls in Fluux Messenger's format (urn:fluux:poll:0): Poll in the paperclip's menu of a chat or a room; a tap votes, results as bars with who chose what; Close poll and Results in the message menu
- Quick replies (XEP-0439): send a message with reply chips and buttons from the paperclip's menu of a one-to-one chat; who pressed which shows under it
- Stickers and sticker packs
- Media sheet (Emoji, Stickers, GIFs); saved GIFs and apps per account, synced to its devices, any .gif, .webm or .mp4 sent as a GIF
- GIFs stand still until tapped; "Play GIFs automatically" in Appearance
- Apps (XEP-0491 webxdc, the .xdc apps of Delta Chat, Cheogram and Monocles): a card in the chat (icon, name, its line), Download first, Open runs it sealed beside the chat on Linux and in a browser tab, there once switched on in Experimental features (on Linux a button moves it to a window of its own and back), in a window of its own on Windows, macOS and Android (docs/webxdc.md); an app had once is not downloaded again in another chat; App… in the paperclip's menu sends one; Save app keeps one for the Media sheet's Apps tab, Add from file… there too
- Web apps of a bot behind a gateway (the Telegram gateway's mini apps, docs/webapps.md): a button or reply its message marks opens the bot's page, as does Open app (and its menu button) in the bot's chat menu; asked once per bot, the page sealed in the app host with the main, secondary and back buttons, popups and its data drawn by us; mostly done (no payments, phone, cloud storage, fullscreen)
- Message styling (bold, italic, code, quotes); a code block that names its language is shown in colours
- A double click beside a message answers it (desktop)

## Group chats

- Join, discover, bookmark with autojoin; a room left on one device is left and closed on the others
- Join room in one field: your server's rooms listed and filtered as
  you type, a name alone joins it there, another server by its domain,
  invite links with a token (XEP-0488)
- Join room and New room are one dialog (Join | Create): MUX first,
  the classic room service otherwise, both under Advanced with the
  nickname and password; discuss@conference.another.im suggested on
  another.im; a room that wants a password asks for it
- Members with roles; kick, ban, invite
- Moderated rooms: a visitor asks to speak from the composer's place,
  a moderator answers Allow or Deny in the room (XEP-0045 §8.6)
- @-mentions, rooms on "mentions only"; an "@" over a room's feed goes to
  the next unread mention, its menu marks them all read
- Rooms with channels (MUX): one row in the chat list, a press its page of channels (Back to the list, its own search, New channel), text and voice channels under categories, a stage (speakers talk, the others raise a hand), a voice channel's own chat, who manages channels switching stage, cameras, screen sharing and the chat (docs/mux.md)

## Contacts

- Contact requests, groups, blocking
- Last seen (XEP-0319)
- Invitation links and QR codes
- Telegram chats found by name in New chat and the search, listed by the gateway (disco#items node `contacts`), opened without a roster add
- Add contact by address, or by whatever a linked gateway looks up: @username, Matrix ID, mail address, phone number
- A stranger's name shown with their address
- A contact's page lists the rooms in common: rooms you are in whose occupants show them by their address

## Encryption

- OMEMO in chats and private group chats; a new private MUX group or team is encrypted from its first message where the service can (MUX 0.4), and a text channel can be made without encryption for good
- OpenPGP (XEP-0373, XEP-0374) for one-to-one chats, off by default: a switch in My keys, a backup code for the next device, which opens the older messages there too (tried in the browser client only)
- Delta Chat contacts through a mail gateway, experimental, off by default (tried in a browser against a real Delta Chat core, not with a real account)
- My keys, and a contact's keys window: one row per key with its versions, last seen and a
  colour-coded fingerprint; Verified, Accepted or Not trusted from the
  trust word's menu; inactive keys under a fold
- The header's padlock: a tap opens the keys window; a right click,
  a long press or the context-menu key chooses OMEMO or No encryption
  (turning it off asks first)
- Key verification by QR code
- Your devices: rename this one, remove another or the unused ones,
  remove unused keys; chat encryption and key trust sync only with an own
  device you marked Verified, which the list says while none is
- Telegram secret chats through the gateway
- OTR secret chats, Telegram secret chats and Megolm each have a switch in
  Advanced settings, all three off in a new installation; an installation
  updated or restored from a backup keeps what it had. While one is off its
  chats can be read and deleted, and say where the switch is
- Megolm between XMPP accounts (megolm/0): a 1:1 chat or a members-only
  room switched to Megolm from the padlock, Megolm channels in MUX rooms
  (chosen in New channel, their key's rotation shown) with Megolm voice
  saying whether every device in the call is verified and whose is not;
  emoji verification beside the QR code
- Megolm trust as OMEMO's: an OMEMO chat whose other side uses Megolm
  offers it in a card (switched only by your word); an unverified device
  of a verified contact gets no key until you verify or block it
- A verified Matrix or Megolm contact who set up their account anew gets
  nothing until you verify them again or trust the new identity; the chat
  says so, and a message that failed for it goes by Retry
- Encrypted history between your verified devices, fetched by
  themselves; the device asked says Allow once, after its own unlock
  (Android, macOS, Windows); a switch, a status line and a switch per
  device in Settings' Per-account settings
- Local store encrypted by default with the system keyring
- Messages lock with the device (macOS, Windows), on Android an hour after the phone's lock
- A PIN of the app's own on Android, 6 to 12 digits, the fingerprint beside it, growing waits after wrong ones, asked for after an update too ([android-pin.md](android-pin.md)); its speed is not measured on a phone
- On Android the PIN or the fingerprint before Privacy and security, passwords, one's own keys, a backup, a new device's code, logging out and deleting an account
- Screenshot protection (Android, macOS)

## Files and media

- HTTP upload, encrypted files
- Clean photo metadata (Privacy and security, on by default): JPEG, PNG, WebP, GIF, HEIC, AVIF and TIFF go without Exif, XMP, IPTC and comments, pixels untouched, an animated AVIF too; a camera's raw or a file with something unknown in it goes as it is, and the app says so where such data may be in it; for a raw (DNG, CR2, CR3, NEF, ARW, RAF, ORF, RW2 and the like) the Send menu has "Send as JPEG": the camera's own JPEG out of it, clean; a file that came with no type is known by its first bytes; "Send as a file" in the Send menu sends the original (not tried on a phone)
- Direct device-to-device transfer (apps only)
- Voice messages in Ogg Opus, round video messages; one plays at a time,
  then the next unplayed one below it
- Picture and video viewer, media browser per chat
- Android: a picture waiting to be sent edited in the phone's own editor

## Calls

- 1:1 audio and video calls; in the desktop apps and in the browser client
  (Chromium, Firefox) the screen shared beside the camera with a peer that takes both, in the
  camera's place with any other. The Android, Windows and macOS apps show
  both and share no screen of their own yet; a small phone (fewer than eight
  cores, or 3 GB of memory and less) is sent one picture
- Group calls (Muji) in rooms: asked before any leg would go unencrypted;
  a big call and a full one said in words
- Voice channels in MUX rooms on LiveKit: mute, deafen, screen sharing,
  raised hands on a stage, moderators' mute, move and ban
- A room's running call, Muji or Element Call's, has a bar with Join under
  the room's header; a Matrix chat that is not encrypted says there that its
  calls cannot be joined
- Element Call (MatrixRTC) calls in Matrix chats: a shared
  screen watched by choice, deafen, mute one member for yourself
- On the desktop, the call in its own window: resizable, remembered,
  full screen, kept on top; minimised to a floating tile
- Device pickers with level meter and camera preview

## Gateways

- Link and unlink Telegram and other networks
- Network mark on a gateway contact's picture
- Telegram links (t.me and `tg:`) opened in the app while an account is linked: a person, a group, a channel, a message, a topic, an invite, each through the gateway; joining and a bot's Start are the user's tap ([telegram-links.md](telegram-links.md); tried against a scripted Telegram only)
- another.im among the apps for `tg:` links from other programs, offered once after Telegram is linked: Android, Windows, Linux packages and the AppImage; not in the Flatpak nor on macOS
- Bot commands from a gateway contact
- A Telegram group with topics as a room with channels (gateway 0.7): the topics lately active are joined by themselves and ring for mentions and replies, one made while the app was off too; the unread of the others is counted, and what was written before this device first came into the group is no news: a topic shows Telegram's own number for it, General none; "@" finds any member by name (tried against a scripted Telegram only)

## Notifications

- One notice per chat, cleared when read here or on another device
- Unread count in the title and the launcher
- Push while closed: Web Push, UnifiedPush, FCM
- Per-chat mute
- Muted chats and rooms on mentions only filtered on the server, on by itself where it runs our push module (`https://ns.another.im/push/apush/0`), with a switch in Settings, Notifications; that server then knows those chats
- Android: with the app closed a mention in an encrypted room on "Mentions only" rings, where the server names `https://ns.another.im/push/sealed/0` and the filter is on; a message that cannot be read then is a quiet line with the room's name ([push.md](push.md); not tried on a phone)

## Settings

- Pages by subject with search: Accounts; Privacy and security (with
  Per-account settings, the account picked by a chip); Notifications and
  calls; Appearance and chats; Data and storage; System (where there is
  a tray); Advanced settings; Licenses
- What few people change is folded under Advanced at the end of its
  page; a row that depends on the one above stands a step in
- An account's page in the Settings pane, headed like My profile: the
  picture, the name renamed in place, Delete account… with a typed
  confirmation
- Each account's privacy choices on its page (Unknown users; What the
  people you talk to see), the same on all its devices unless "Don't sync
  privacy choices" is on (libtacky 1.4)

## App

- Night and Day themes, accent colour, wallpaper
- Night mode switch in the side menu, per window, kept on this device
- Every dialog over the window, the column beside the chat and the ☰
  drawer resize on a desktop, each size kept
- A chat's own wallpaper and accent ("Set wallpaper…"), or one for all
  chats of an account, synced sealed to your other devices; the picture
  is a sealed shared item of the account (PEP), and pictures from 0.8 and
  the release candidates are not carried over
- Five languages: English, Estonian, Ukrainian, Russian, Spanish
- Tray icon, own title bar on Linux and macOS
- Backup and restore (XEP-0227)
- Connection info and an XML console
- An anonymous report from the app's log: names, addresses and messages taken out, shown before it is sent, sent only by your press
- `--profile NAME` for several desktop instances

Not yet tried on a real device: round video messages, calls and FCM push
on a phone; the device lock on a phone, a Mac or a Windows PC; the macOS
app beyond its start. Tests run against a mock backend, not real servers.
