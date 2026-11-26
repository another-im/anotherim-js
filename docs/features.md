# Features

What the client does today, by area. The protocol side of each comes from
libtacky; its `docs/features.md` lists every specification with its status.

## Accounts

- Several accounts in a ☰ drawer (phone and desktop): the one picked is who you write as; the chat list keeps its workspace
- Workspaces on a rail (a bar on a phone, pulled up past the list's end), Default first and always one; one per account is yours to make with the account rule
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
- Retracted messages kept, with edit history
- Threads
- A chat with yourself, opened from My profile or the drawer, your status under your name; shown as Saved messages, or as your own contact (Appearance)
- Search in a chat or across an account
- Albums with captions
- Silent and scheduled messages (long press on Send)
- Places, contact cards
- Polls in Fluux Messenger's format (urn:fluux:poll:0): Poll in the paperclip's menu of a chat or a room; a tap votes, results as bars with who chose what; Close poll and Results in the message menu
- Quick replies (XEP-0439): send a message with reply chips and buttons from the paperclip's menu of a one-to-one chat; who pressed which shows under it
- Stickers and sticker packs
- Media sheet (Emoji, Stickers, GIFs); saved GIFs on this device, any .gif, .webm or .mp4 sent as a GIF
- GIFs stand still until tapped; "Play GIFs automatically" in Appearance
- Message styling (bold, italic, code, quotes)

## Group chats

- Join, discover, bookmark with autojoin
- Join room in one field: your server's rooms listed and filtered as
  you type, a name alone joins it there, another server by its domain,
  invite links with a token (XEP-0488)
- Join room and New room are one dialog (Join | Create): MUX first,
  the classic room service otherwise, both under Advanced with the
  nickname and password; discuss@conference.another.im suggested on
  another.im; a room that wants a password asks for it
- Members with roles; kick, ban, invite
- @-mentions, rooms on "mentions only"

## Contacts

- Contact requests, groups, blocking
- Last seen (XEP-0319)
- Invitation links and QR codes
- Telegram chats found by name in New chat and the search, listed by the gateway (disco#items node `contacts`), opened without a roster add
- Find people: server directory, Telegram, Matrix
- A stranger's name shown with their address

## Encryption

- OMEMO in chats and private group chats
- OMEMO keys window: one row per key with its versions, last seen and a
  colour-coded fingerprint; Verified, Accepted or Not trusted from the
  trust word's menu; inactive keys under a fold
- The header's padlock: a tap opens the OMEMO keys window; a right click,
  a long press or the context-menu key chooses OMEMO or No encryption
  (turning it off asks first)
- Key verification by QR code
- Your devices: rename this one, remove another or the unused ones,
  remove unused keys; chat encryption and key trust sync only with an own
  device you marked Verified, which the list says while none is
- Telegram secret chats through the gateway (apps only)
- Import encrypted history from another device of yours, both screens
  showing the same seven emoji; the sending device asks for the screen
  lock first on Android only (work in progress)
- Missed messages between your verified devices, fetched by themselves;
  a switch on the account page (work in progress)
- Local store encrypted by default with the system keyring
- Messages lock with the device (Android, macOS, Windows)
- Screenshot protection (Android, macOS)

## Files and media

- HTTP upload, encrypted files
- Direct device-to-device transfer (apps only)
- Voice messages in Ogg Opus, round video messages
- Picture and video viewer, media browser per chat

## Calls

- 1:1 audio and video calls
- On the desktop, the call in its own window: resizable, remembered,
  full screen, kept on top; minimised to a floating tile
- Device pickers with level meter and camera preview

## Gateways

- Link and unlink Telegram and other networks
- Network mark on a gateway contact's picture
- Bot commands from a gateway contact

## Delta Chat

Where the account's server runs a Delta Chat gateway (libtacky 1.3, https://ns.another.im/mail/0); not yet tried against a real gateway.

- The account is a Delta Chat address: its card on the account's page (key, backup code, restore, the gateway's three settings)
- Invite (QR code and link) and Join (camera or paste), with the verification line in the chat
- A mail address in Add contact; a Delta Chat group in New room, its members, name and picture
- The OpenPGP lock on a message, in the chat's header, on the contact's card and in Encryption information: verified by SecureJoin, encrypted and not verified, or no key yet

## Notifications

- One notice per chat, cleared when read here or on another device
- Unread count in the title and the launcher
- Push while closed: Web Push, UnifiedPush, FCM
- Per-chat mute

## Settings

- Categories with search; Accounts first, the app's own certificates at
  the end of its page
- Data and storage: Network (auto-download from mutual contacts, the
  people trusted for auto-download ("Auto-download their files" in a
  person's menu) with Remove, largest image,
  auto-download on mobile data on Android, send files directly), Storage
  (cache limit and Clear cache for the sent-file copies), Encryption
  (database encryption, attachments encryption) and Backup
- Privacy: the privacy rules, then History (preserve complete history,
  keep history on the server, let the server delete retracted messages)
- Advanced: the log file and the log level
- The app's and libtacky's version at the foot of the list, each copied
  with a tap

## App

- Night and Day themes, accent colour, wallpaper
- A chat's own wallpaper and accent ("Set wallpaper…"), or one for all
  chats of an account, synced sealed to your other devices
- Five languages: English, Estonian, Ukrainian, Russian, Spanish
- Tray icon, own title bar on Linux and macOS
- Backup and restore (XEP-0227)
- Connection info and an XML console
- `--profile NAME` for several desktop instances

Not yet tried on a real device: round video messages, calls and FCM push
on a phone; the device lock on a phone, a Mac or a Windows PC; the macOS
app beyond its start. Tests run against a mock backend, not real servers.
