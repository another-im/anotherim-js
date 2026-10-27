# Changelog

What changed in another.im, newest first, in plain words. Each version
names the libtacky it is built on: that is the library underneath that
talks to the server.

## Unreleased

**Changed**
- Animated stickers (video and Telegram's moving ones) are shown still:
  their preview picture when they carry one, else their emoji, large.
  Nothing plays or is downloaded for them.
- A few colours are a shade darker so their words read at WCAG AA
  4.5:1: Night's buttons and unread badge, Day's chat-side blue, Day's
  green "Online", and Day's grey words on a picked chat; Night's links
  in a received message are a shade lighter.
- The **Disappearing messages** menu says that with **Preserve complete
  history** on (the default) this device keeps the messages when their
  time is up; off, it says they go from every device.
- The read eye sits right before the encryption shield in your
  bubble's time line, where the shield would be in a chat without one,
  no longer at the bubble's left edge.
- **On Android your messages close when the phone locks and reopen when
  you unlock it**, with no fingerprint asked while the app is in recent
  apps, like a banking app: unlocking the phone opens them again by
  itself, the app reloading briefly into the chat you had open. While
  the phone is locked, Android itself keeps them closed, even to the
  app. Swipe the app away from recent apps (or let
  the phone restart) and the next start asks for your fingerprint, face
  or screen lock again; so does adding or removing a fingerprint or face
  on the phone. Settings → Privacy has **Lock now** for when you want
  them closed at once. On a phone without a secure screen lock they
  close whenever you leave the app. The recent-apps preview is blank
  only with Screenshot protection on. Messages keep arriving while the
  app is closed: they are stored sealed and shown as "who and how many"
  until you unlock.
- **The call screen, redone for 0.7.9.** Every button has its words
  under it (Camera, Mute, Speaker, Hang up), and a switch keeps its
  word: a solid disc means it is on. The gear moved to the top corner,
  with the call statistics inside it. The other side's picture is shown
  whole over a blurred copy of itself instead of cut to fill the
  screen (a double tap or a pinch still fills it); your own tile takes
  your camera's shape, moves down when the buttons fade, and has a Flip
  button when there is a second camera. You see when the other side
  mutes (a badge by their name), turns their camera off (their picture
  again, not a frozen frame) or puts you on hold, and they see your
  mute too. Reconnecting dims the screen with a spinner and keeps the
  clock; the ended screen says how long the call was, and a failed call
  says why in plain words. The call and its strip name the contact
  instead of their address, the strip's buttons are finger-sized on a
  phone, and the settings panel no longer covers the name and clock.
- **Account things moved from Settings to the account menu.** The
  account menu has Account settings, the page of the account in front:
  password and server, push, blocked contacts, certificates, Link a
  device, disable and remove; a right click or a long press on any
  account in the switcher opens its page, and My profile's More has it
  too. Settings → Accounts is gone, Settings keeps what belongs to the
  app, and its search still finds the moved items. Add an account is at
  the top of Settings now; the list header's "…" menu is Settings, XML
  console, New window and Offline mode.
- The line under a person's name, in the chat header and on their page,
  is one of three: their status after a dot in their presence colour,
  in quotes, as their own words ("“On the bus”"); with none, when they
  were last seen ("Last seen recently", "Last seen 5 minutes ago",
  Telegram's "Last seen within a week"); with neither, just Online, Busy
  or Not available. Their status is in quotes in the Contacts window,
  the devices popup and a room's member list too, so words like "You
  have blocked this contact" can never pass for the app's. In the
  devices popup and "Online on", each device keeps its name and when it
  was last used on the first line, with its state and status under it,
  two lines at most, however long the status.

**New**
- **On the desktop a call opens in its own window**, as in Signal and
  Telegram Desktop, and the main window stays free for your chats. The
  window can be resized and remembers its size and place for the next
  call; its buttons keep it on top of other windows and go full screen
  (F11, or Cmd+Ctrl+F on a Mac; Esc leaves full screen). Minimised, the
  call becomes a small floating tile in a corner of the screen with the
  other person's picture (or their avatar), Mute and Hang up under the
  pointer; drag it to another corner, click it to bring the window back.
  A call ringing at you opens its window in front once. Closing the
  window ends the call, and asks first while you are talking. While a
  call runs, a **Return to call** chip at the top of the main window
  brings its window back. In the browser and on phones the call stays
  in the app's window as before.
- **Sessions in My profile.** A Sessions card lists every device and app
  signed in to your account: the ones online now, this device first and
  marked, and below them the ones signed in but not connected (a phone
  waiting to reconnect, an app that holds a sign-in token or a push
  registration). Each says its app and device, its system, the address it
  connects from where the server tells, and when it connected or was last
  seen. The full list needs a server with XEP-0494 Client Access
  Management (Prosody's mod_client_management, or anotherim-server's
  mod_client_access on ejabberd); elsewhere the card shows the devices
  online now. Ending a session from here comes in 0.8. This device is
  now told by the address the server gave it (libtacky's bound JID), not
  worked out by the app.
- **Bot buttons.** A bot's buttons under its message (XEP-0439 Quick
  Responses, how the Telegram gateway brings a bot's keyboard) are
  buttons you can press, on old messages too; a bot's suggested replies
  are chips above the message field for its newest message, and a tap
  sends that reply (you can still type anything else). The lines the
  buttons stood in as text are gone from the message (libtacky
  feat/quick-responses d29f21cc).
- **Disappearing messages.** A chat's menu has "Disappearing messages":
  Off, 5 minutes, 1 hour, 8 hours, 1 day, 1 week or 4 weeks (a Telegram
  contact: Off, 1 day, 1 week or 1 month). New messages then go from
  every device on both sides that long after they are sent; while a timer
  runs the header shows it beside the name, each message shows its time
  left, and a change is a line in the chat (XEP-0466, libtacky 1.1.9).
- **Report spam, as Conversations does it.** Blocking anyone, a contact
  or not, and declining a stranger's contact request have a "Report this
  XMPP address for spamming" box, off to start with. Ticked, they are
  blocked and reported to your server as spam, with their latest messages
  when their chat is open (up to 10); a gateway user's report goes to
  the gateway too. Rooms and Telegram secret chats have no box.
  Shown where your server takes reports (XEP-0377).
- **Keep history on the server.** A switch in Privacy and security: off,
  your servers stop keeping your new messages, so your other devices and
  a new sign-in cannot fetch them (XEP-0441).
- **Profiles (vCards).** A contact's page shows everything they put in
  their profile: full name, pronouns, About, phones (tap to call, with a
  copy button), emails and websites (asked before they open, like links
  in messages), work, place, birthday in your words, and the time it is
  where they are ("14:05 there"). Telegram contacts' profiles show too.
  My profile has a Profile card and Edit profile, where you fill in the
  same fields and choose who can see them: Contacts (the default) or
  Everyone. Saving publishes both the newer vCard4 (XEP-0292) and the
  older vcard-temp (XEP-0054), so Gajim, Conversations, Dino and Monal
  show it; under Contacts the older copy carries only your name and
  nickname, because servers let anyone read it. Your picture is not
  touched (libtacky develop 00e41b89).
- **You, as a contact.** My profile lists where you are online, as a
  contact's page does, with this device marked, and its Open chat opens
  the chat with yourself. That chat, once "Saved messages", now looks like
  any contact's: your name, your picture and your address. Saved messages
  left the account menu and the pencil's menu. Every contact's page has
  Open chat too.
- **One status.** Your status is one for all your devices: an emoji, a
  few words, or both, set from Set status… and taken back with Clear
  status. Gajim, Conversations, Monal, Movim and converse.js show it too,
  whichever of your devices they look at. A contact's one status is under
  their name, and in the Contacts window; with none, Online or Last seen
  as before. Their devices, in the header's popup and on their page, each
  say Online, Away and so on, then that device's own status, then when it
  was last used ("Away · On the bus · active 12 minutes ago") (libtacky
  develop afadec1d).
- **Find any of your Telegram chats** (#53). With Telegram linked, New
  chat and the search over the chat list find your Telegram chats by
  name or @username, also the ones that are not in your contacts, under
  "Telegram"; with the field empty New chat says how many there are.
  Picking one opens the chat without adding anyone to your contacts:
  the first message does that. Needs a Telegram gateway that lists the
  chats (tackygram 0.3.7), so a server that keeps the gateway out of
  your contact list no longer means a thousand contact requests at once.

**Changed**
- An animated WebP sticker or picture with a colour profile in it now
  plays: it was taken for a still and shown as its first frame.
- The Flatpak is built on Flathub's current GNOME 50 runtime (same
  branch, newer build): Flathub no longer serves the one it was pinned to.

**Security**
- Android: pressing the power button while the messages were reopening
  after an unlock no longer leaves them open behind the locked phone;
  the lock closes them again (audit 2026-10-27 #1).
- Android: messages opened without a copy of their key for the silent
  reopen (the phone's key store refused one, the phone locked while the
  fingerprint was opening them) now close when the phone locks too, and
  the unlock asks for the fingerprint, saying why (audit 2026-10-27 #3).
- Android: while a call or a file transfer holds back the close after
  the app was swiped away (or Lock now), opening the app again asks for
  the fingerprint instead of showing the messages; the call goes on
  (audit 2026-10-27 #4).
- Android: a key store that cannot say whether the phone's fingerprints
  changed now counts as a change, so the messages close for the
  fingerprint rather than reopen silently (audit 2026-10-27 #8).
- A bot's buttons (XEP-0439 actions) are no longer drawn under messages
  in a room, where any member could put them and they could not be
  pressed anyway (audit 2026-10-27 #12).
- A quick-reply chip whose label says something else than the words it
  sends shows those words beside the label, so a "👍" never sends a
  sentence you did not see (audit 2026-10-27 #13).
- Block… no longer offers to report a room member's private chat: it
  would have blocked and reported the whole room (audit 2026-10-27 #17).
- A phone number on a profile card asks "Call …?" before handing the
  number to the phone or calling app, as every other link does (audit
  2026-10-27 #18); the desktop app hands a `TEL:` link on in lower case
  (audit 2026-10-27 #21).
- A Telegram contact added by the linked gateway no longer gets their
  own display name as a name you gave them: they are added without one,
  and their name is shown as theirs (audit 2026-10-27 #19).
- Stickers are never fetched by themselves from a host of one label or
  under a local-network suffix (`.local`, `.lan`, `.home.arpa`,
  `.internal`, ...); in the browser version a name that resolves to a
  private address is still not caught (audit 2026-10-27 #20).
- A room's disappearing-messages timer can no longer be set or turned
  off by any member: only the room or a moderator sets it, and only with
  the timer change itself, not with an ordinary message. A moderator now
  finds **Disappearing messages** in the room's menu, Off among the
  choices, and the line in the chat names who set it rather than the
  room. Someone else's timer shorter than a minute counts as a minute,
  and a private message in a room keeps a timer of its own (audit
  2026-10-27 H2; libtacky final M4, L7).
- A group-call invitation shows the server its call room is on when it
  is not the group itself, and Join asks before entering it; a call room
  on a server the chat would never use is refused (audit 2026-10-27 M6;
  libtacky final M7).
- A bot's buttons under a message that came encrypted are no longer
  drawn: pressing one would send its choice in the clear; answer it with
  a message instead (audit 2026-10-27 #12; libtacky final L9).

- **Lock now** during a call or a file transfer hides your chats at once
  behind the unlock screen and says the messages close when the call (or
  the transfer) ends; the call goes on. Before, nothing visible happened
  until the call ended (delta audit 2026-10-27 #3).
- Android: a silent reopen at the unlock that met a close carried out
  just as the call ended opens the messages with the kept key instead of
  asking for the fingerprint after a wait (delta audit 2026-10-27 #4);
  the phone locking between the fingerprint's open and the copy of the
  key kept for the next unlock no longer leaves that copy in memory
  (delta audit 2026-10-27 #5).
- Desktop: the call window reloads when the messages close (the Mac's
  or Windows' screen lock, Lock now), so it no longer keeps the chats and
  the contact list in memory for the call's whole length (delta audit
  2026-10-27 #7).

**Fixed**
- On Android the app no longer fails to start with "conn.set_online:
  backend not started" when the phone has no network for a moment as
  it opens (after an unlock, a network switch, battery saving). A
  failed start now has a **Retry** button and tries once more by itself
  after a few seconds.
- Desktop: a call's own window no longer stays on "Connecting…" when it
  opened before its page was listening; it asks the main window for the
  call until it hears it, and closing a window that never heard its call
  asks "End the call?" rather than hanging up at once (delta audit
  2026-10-27 M1).
- Desktop: closing the main window during a call in its own window hides
  the chats instead of quitting the app and dropping the call; what the
  close would have done (quit, or stay in the tray) happens when the
  call's window goes (delta M2).
- Desktop: hanging up or declining in the call window while the main
  window reloads (a screen lock, say) ends the call all the same: the
  app ends it itself when the main window does not take it within two
  seconds (delta Low 9).
- Desktop: the call window's "End the call?" holds the keyboard like
  every other dialog: the call behind it cannot be reached, Tab stays
  in it, Esc is Cancel. Anything that appears beside an open dialog
  (the call bar, a notice) is shut off behind it too, and a dialog
  swapping its content no longer flicks the focus back to what opened
  it for a moment (delta Low 10).
- Android: the words being typed are saved as the chat's draft before
  the messages close at a lock (audit 2026-10-27 #11); a late answer
  from an earlier lock no longer lets the next one close before its
  drafts are out (delta audit 2026-10-27 #6).
- A room's **Disappearing messages** follows your role as it changes: a
  member made a moderator gets the timers without a reload, and one no
  longer a moderator loses them (delta audit 2026-10-27 #11).
- Android: if the silent reopen after an unlock never comes, the lock
  card offers the fingerprint after 15 seconds instead of "Loading…"
  for ever (audit 2026-10-27 #10); the reopen's retry no longer holds
  the key copy locked while it waits (#9), and the lock's notes say
  plainly that the key passes through memory the app cannot wipe (#7).
- With a second app window open, each window no longer hears the other's
  share of the connection's events as well as its own.
- On a phone with large text (interface scale 125 % or 150 %) the chat
  header keeps the contact's name and status visible: Search moves into
  the "…" menu and, at 150 %, the picture steps aside. Voice messages
  and call entries stay inside their bubbles, and the message field is
  about a third wider, its hint cut with "…" instead of mid-letter.
- A stranger's chat header shows their presence beside a long address
  again; the address is shortened in the middle first.
- Android: the back gesture first closes what is open in the message
  bar (a recording, the bot commands, the mention list, the reply or
  edit, the attachments) before it leaves the chat.
- Screen readers name a room member's picture by their nickname; the
  tick on a picked message reads on a light custom accent.
- Calls on Android: the screen turns off at the ear on the earpiece of a
  voice call; a mobile call coming in puts ours on hold and gives it back
  after; the call's settings let you pick a Bluetooth or wired headset as
  well as the phone and the speaker; the call notification has Mute; with
  the app's notifications off, a call still rings on its own screen and
  keeps working in the background; the incoming call screen shows the
  caller's picture.
- A group call someone starts in a room shows as a "Group call" card in
  the chat with Join and Decline (Leave while you are in it), instead of
  its plain fallback text, and the call does not show up as a stray
  one-to-one call. The grid of everyone in the call comes with groups.
- A right-click in the desktop app no longer opens the webview's own
  menu (Back, Forward, Reload) anywhere: the gaps between messages, day
  separators, headers, pictures and spots after a text selection show
  nothing now, our own menus open where there are any, and text fields
  keep Cut, Copy, Paste and spelling. The XML console window too. The
  browser version keeps the browser's menu.
- A picture or file you sent directly to the contact's device opens on
  your side as soon as it is sent, not a minute or two later
  (libtacky develop cd823309). Fixes #47.
- Windows: the taskbar button shows the unread count as a small red
  badge ("99+" past 99), gone when everything is read. Fixes #52.
- After unlinking Telegram, the chat with the Telegram gateway itself no
  longer shows its messages red as "Not encrypted": like every chat
  through a gateway, it says "No end-to-end encryption", linked or not.
  Fixes #60.
- Settings → Chats on a phone keeps its switches inside the card in
  every language: the Enter key choice no longer widens the card, and a
  long label in a row of choices wraps instead of being cut. The OMEMO
  versions choice in Encryption information, a room's address with its
  copy button and the Media tabs fit a phone too, and the sticker
  packs list shows whole thumbnails, never half of one.
- The arrow keys, Home and End move between the choices of Settings'
  rows of choices, the OMEMO versions, Your status and the tabs of the
  sticker picker, the sticker packs and Media; screen readers name the
  room's copy and member menu buttons, the profile picture buttons and
  a sticker without a name.
- Day theme: times, "Message retracted", the line under a chat's name,
  hints and the other grey words in a chat are dark enough to read
  (4.5:1, they were 2-2.6:1), on our own bubbles too, and so is a code
  block's language tag.
- Night theme: the words on red (Delete buttons, the mention count in
  the chat list, the red banner) are dark on the light red, readable
  where white was 2.9:1.
- The presence dot in the chat list names the state in your language
  when you point at it ("Online", "Away"), not the raw "available".
- From the keyboard, a sheet, a confirm dialog or a popup menu keeps
  the focus: Tab goes round it instead of into the chat list and the
  composer behind it, which can no longer be focused while it is up,
  and when it closes the focus goes back to the button that opened it.
  Popup menus also take Home and End, Right arrow on an entry that
  opens another menu (More), the first letters of an entry to jump to
  it, and Tab to close.

**Security**
- Link previews under "Send and show" no longer open a link's page while
  you type or paste it: the page is read when you send the message, or
  when you tap Show preview on the link's chip, and never for a secret
  chat (OTR or Telegram), where no preview goes. The setting's line says
  so (final audit 2026-10-27, M5).
- A received link preview is headed by the link's own address, never the
  name the sender put in it, and is shown only for a link that is exactly
  one of the message's links, not part of a longer one (L14); its
  picture is drawn only when its size is a sane one, and the forward bar
  draws only an inline thumbnail, like the rest of the app (L15).
- Custom emoji pictures are gone (the user, 2026-10-27): no message makes
  the app fetch emoji pictures from other servers any more (L16).
- Desktop: a call's own window is allowed only what it uses (the backend,
  its title, the tile's drag, and its own call commands): no files, keys,
  notices, tray, quitting or other windows, and it can no longer open,
  raise or close any call's window; the ids it hands the app are capped
  (delta audit 2026-10-27 Low 8).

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
