# Changelog

What changed in another.im, newest first, in plain words. Each version
names the libtacky it is built on: that is the library underneath that
talks to the server.

## Unreleased

**New**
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

**Changed**
- The Flatpak is built on Flathub's current GNOME 50 runtime (same
  branch, newer build): Flathub no longer serves the one it was pinned to.

**Fixed**
- A right-click in the desktop app no longer opens the webview's own
  menu (Back, Forward, Reload) anywhere: the gaps between messages, day
  separators, headers, pictures and spots after a text selection show
  nothing now, our own menus open where there are any, and text fields
  keep Cut, Copy, Paste and spelling. The XML console window too. The
  browser version keeps the browser's menu.

## 0.7.6 — 2026-10-27

Built on libtacky 1.1.6. The release of the 0.7 line after 0.7.5-rc1
(0.7.5 is the same tree as 0.7.5-rc1; 0.7.2 to 0.7.4 were test builds).
This summary covers everything since 0.7.5-rc1; the detailed entries
follow it.

**Security** (the review of 2026-10-27)
- On Android, a call answered over the lock screen no longer leaves the
  whole app open over it, a message read behind the lock screen is
  always notified sealed, and "Saved to Downloads" no longer shows the
  file's name on the lock screen.
- Two stores on one computer can no longer share keys because their
  folder was spelled differently, and their outbox and push keys stay
  apart.
- A sticker pack can no longer pose as a pack you hold, and a tapped
  sticker is judged by its sender.
- A sign-in link that would connect to another server's websocket says
  so first; hidden xmpp: links and mail addresses ask before they open;
  "Open" never hands on file types that can run code; a picture claiming
  more than 50 megapixels is never decoded.
- Release builds check every Android dependency by its checksum and
  refuse a libtacky other than the pinned one.

**In short**
- Settings tidied: Chats on a page of its own, custom accent colour,
  notifications on one card, Auto-download from contacts, and pages
  that show only what applies.
- Two account menus (a click opens the account, a right-click switches
  accounts) and a "…" button beside search; Stickers… moved there.
- Offline mode: one switch stops all networking and withdraws push.
- Link previews: Never, Show received (the default) or Send and show
  (#41).
- Forward with a comment, as in Telegram.
- Telegram: a scannable QR code with a working Back (#55, #56), last
  seen in your words and time zone (#58), search and Add contact by
  @username (#59, #61), no flood of contact requests after linking
  (#54).
- Spanish is new; Russian, Ukrainian and Estonian are translated anew
  from English; Finnish, Latvian and Lithuanian are gone.

**New**
- **Forward with a comment.** As in Telegram, pick one chat in Forward to and
  it opens with the forward waiting over the message field (the forward
  arrow, the picture, who wrote it and one line of it, or "3 messages",
  and a cross or Esc to drop it). Write a comment or none, and Send sends
  the comment first, then the forwarded messages. The forward waits in
  that chat until it is sent or dropped, also while you look at other
  chats. Pick several chats and a comment field over the Send button goes
  to every one of them. A forward cannot be scheduled.
- **Spanish.** The whole app is now in Spanish too: pick Español in
  Settings, Appearance, or let it follow a Spanish system.
- **Link previews** (Fixes #41). A link in a message can come with a
  card under the words: the site, the page's title, two lines of its
  description and a small picture; tapping it asks before opening the
  link. Only what the sender's app attached is shown: nothing is
  fetched to show a preview, so no site learns you read it. Settings,
  Privacy and security, Link previews: Never, Show received (the
  default) or Send and show, where a link you send gets a preview too
  and the site sees your address when you send it. With Send and show,
  the preview shows over the message field as you type the link; its
  cross sends the message without one (libtacky 1.1.6, XEP-0511).

**Changed**
- **Ukrainian, rewritten.** The Ukrainian translation was redone from the
  English throughout, in plainer words and with one term per thing.
- **Russian, rewritten.** The Russian translation is written anew from
  the English, in plainer messenger words used the same way throughout.
- **Estonian, rewritten.** The Estonian translation was written anew from the
  English, in one voice (sina) and with one word for each thing.
- **Offline mode.** One switch, Offline mode in the "…" menu and the
  right-click account menu, stops all networking: every account
  disconnects and stays so (they stay enabled), no file, sticker,
  avatar or preview is fetched, no call starts, and each account's
  push registration is withdrawn from its server (the phone keeps its
  push token), so the server stops waking the device; going online
  registers push again. The account row says Offline and a bubble says "Offline
  mode" with Go online, also right after a restart, since the switch
  is remembered. Turning it off reconnects everything (libtacky
  develop 719f009e, its `offline` setting).
- **Two account menus and a "…" button.** A click or tap on your
  account name opens what the account does: Set status, My profile,
  Saved messages, Stickers…, Contacts, Calls and Service discovery. A
  right-click or a long press on it switches accounts and has Add an
  account, XML console, Settings and New window. The new "…" button
  left of the search glass has the same items without the accounts.
  Night mode left the menu (the theme is in Settings, Appearance), and
  Ctrl+N (Cmd+N on a Mac) opens a new window in the desktop app.
- **Settings, tidied.** Chats is a page of its own now, beside
  Appearance. Appearance has no theme preview, and offers Custom… after
  the accent colours: pick any colour and it is used in Day and Night,
  with white or dark words on it, whichever reads better. How your
  stored messages are encrypted moved from Privacy and security to
  About. On a phone, the Encryption information page no longer cuts off
  Rename, the key or the trust buttons.
- **Notifications on one card.** Sound is one row with the sounds and
  Off; Notification throttling is now Combine notifications. On the
  desktop, Stay connected when closed is the one delivery switch; on
  Android a Delivery row appears only when something needs fixing. The
  cards that were only text are gone.
- **Auto-download from contacts.** Data and storage has one switch: on,
  pictures from your contacts come by themselves from any server, up to
  the size limit; off, nothing comes without a tap. Files from people
  who are not your contacts never download by themselves, not even from
  your own server. The list of servers to auto-download from is gone
  (libtacky develop 42afa22f).
- **Stickers download by themselves.** Settings, Chats has Auto-download
  stickers: Everyone (the default), Contacts or Never, for stickers in
  chats and in sticker packs alike. Such a sticker is fetched over https
  only, never from an address on your own network, at most 512 KB, and
  only shown when it is a picture that matches what its pack says.
- **Settings say less and show only what applies.** Appearance has one
  Theme choice, System, Day or Night, instead of two switches. Choose a
  picture and Forget the picture show only while Picture is the
  wallpaper, and the apps say "on this device" where a browser says "in
  this browser". Render message styling is now Format text (bold,
  italic, code). Room members beside the chat is gone (the panel's own
  close and People button remember it), and Conversation details beside
  the chat is not offered in the Android app, where it does nothing.
  Blocked contacts… moved to each account's page, so it is clear whose
  list it is. The log's level, View log and its path show only while
  Write a log file is on. Certificates cards show only when you have
  accepted one. Calls has one card with the devices and their tests.
  Sent files is one row, Clear sent-file copies (312 MB)…. About shows
  the version and libtacky; the commit, build date and where it runs
  are in Copy all, and the media engine shows only when it is
  unavailable. The account page's Advanced is now WebSocket, and the
  cards no longer repeat the page's title. Show icon in the tray now sits on
  Notifications right above Stay connected when closed, which needs it,
  and Filter muted chats on the server moved there too, as it is about
  push. The category lines in the list say what each page holds now. An account's page no longer
  shows a push card that only said to turn notifications on. Database
  encryption is one status line, with when the messages lock in it, and
  an action only while the data is not encrypted (Remove encryption… is
  gone); the warning about losing the key stays.
- **A short shield menu on your own messages.** When a message went
  to more than three devices nobody has decided about, its shield menu
  now counts them, theirs and yours apart, instead of listing each one,
  and offers Review devices…, Trust their new devices and Trust my new
  devices. Your own devices page says when each device was last used,
  lists the live ones first, and has Remove unused devices… for those
  silent a week or more. Your old devices now leave your device list
  after 30 quiet days instead of 90 (libtacky develop df49fdab).
- **The read eye sits at the bubble's left.** "Read up to here" is now
  a half-transparent eye inside your newest read message, at the left
  end of its time line; the time and the ticks stay on the right.
- **Stickers moved to the account menu.** The account menu has
  Stickers… right before Contacts, for the sticker packs of the account
  in front. Settings keeps Show stickers, and its search still finds
  the packs.
- **The paperclip picks a file again.** A click or tap opens the file
  picker straight away; a right click or a long press opens the menu
  with File, Location and Contact.
- **No more dice.** Dice are gone, and so is starting a poll from the
  paperclip. Polls that arrive are still shown, and you can vote in
  them and close your own. A die sent earlier shows as its emoji and
  number.
- **Telegram's login form has a new name.** The Telegram gateway now
  marks its login steps as `urn:tacky:gateway-login:1`; the app knows
  both that and the older `urn:tackygram:login:1`, so linking works with
  old and new gateways alike.
- **One fingerprint after unlocking the phone, not two.** On Android
  your messages now stay open for a minute after the screen goes off.
  Unlock the phone within that minute and the app is just as you left
  it, with no second prompt. After a minute they lock as before, and
  notifications on the lock screen still hide what the messages say
  from the moment the screen goes off.
- **A plain loading screen.** While your messages open, the app shows
  a spinner and "Loading…" in the middle of the screen instead of the
  "Opening your message store…" card.
- **Finnish, Latvian and Lithuanian removed.** The app now speaks
  English, Estonian, Ukrainian, Russian and Spanish. If you had picked
  one of the removed languages, the app follows your system language
  again, or English if the system's is not one of these.

**Fixed**
- **The Telegram QR code is big enough to scan.** Linking Telegram by
  QR code shows the code centred and as wide as the window allows (at
  least 240 px, less only on a narrow phone), sharp and on white in Day
  and Night, and the gateway's instructions are said once, not twice
  and no longer in red. Fixes #56.
- **Back from the Telegram QR code.** While linking Telegram, Back (the
  button, Esc or the phone's back gesture) on the QR code or the login
  code returns to the choice between QR code and phone number instead
  of closing the window, and choosing the phone number then starts a
  new login at the gateway. Going back, or closing the window half way,
  also tells the gateway to drop the QR login, so Link offers both ways
  again at once (with Telegram gateway 0.3.6). Fixes #55.
- **Add contact knows your contacts.** Typing the address or the
  Telegram @username of someone already in your contact list shows them
  by their name, "In your contacts", with Message instead of Add, and
  Message (or Enter) opens the chat without adding them again.
  Fixes #59.
- **Search finds Telegram contacts by @username.** Typing an @username
  above the chat list asks the linked Telegram gateway whose it is and
  finds that contact's chat (or the contact, if you never chatted), and
  a contact whose page you opened is found by their @username from then
  on. Fixes #61.
- **Telegram's last seen, as Telegram says it.** A Telegram contact who
  is not online reads "Last seen 10 minutes ago" (or "Last seen 3 Oct,
  14:20" after a day) in your language and time zone, in grey, the same
  in the chat header, on their page and in the list; never "Away" in
  orange and never the gateway's English text in UTC. Telegram's
  "recently", "within a week", "within a month" and "a long time ago"
  are translated, and a contact online in Telegram reads "Online".
  Fixes #58.
- **No flood of "wants to add you" after linking Telegram.** Requests
  from contacts of a gateway you linked are accepted and added without a
  question, also in the first moments after linking, before the gateway
  had confirmed the link. The app's part of #54; which contacts the
  Telegram gateway brings over is its own.

## 0.7.5-rc1 — 2026-10-27

Built on libtacky 1.1.5-rc1. A release candidate for 0.7.5; this entry
sums up everything since 0.7.0. The entries below it (0.7.5-beta1,
0.7.1-dev and 0.7.1) give most of these changes in more detail.

**Security**
- **Scheduled messages could expose your encrypted messages.** A foreign
  server could pose as the scheduler of scheduled messages and get one
  of your own devices' OMEMO keys replaced, which let it read what you
  send. Now only your own server, or a gateway you are registered with,
  can act as the scheduler, and a change to one of your own keys is
  never accepted that way.
- **Mentions in group chats leaked addresses.** A mention in a room that
  hides members' addresses could reveal the real address of the person
  mentioned. Now a mention carries a real address only in rooms that
  show addresses openly.
- **Two installs on one computer overwrote each other's keys.** Two
  installs or profiles on the same computer saved their encryption keys
  under the same name in the system keyring, so one could lock the other
  out. Each store's keys now have a name of their own and are never
  written over.
- **Missed calls after a fresh sign-in.** On an account that had just
  signed in, incoming calls could be silently lost for up to 3 seconds,
  with no ring.
- Also fixed: on Android, message text no longer shows on the lock
  screen and the app no longer opens over the lock screen with your
  messages showing; an interrupted encryption step no longer loses the
  new key; Telegram secret chats keep their files encrypted on disk;
  linking a network can never be pointed at your own server; a
  stranger's name can't hide characters that change how it reads; and
  the other medium findings of the 2026-10-25 and 2026-10-26 reviews.

**New**
- **Silent and scheduled messages.** Hold (or right-click) Send. *Send
  without sound* arrives with no sound or vibration. *Schedule message…*
  sends it later from your server, even when all your devices are off,
  and works for files, captions and albums too. Scheduled messages are
  listed in the chat ("2 scheduled"), where you can send them now, edit,
  move or delete them. If the server refuses a scheduled message, it
  comes back into the message field.
- **Quiet notifications.** A message sent quietly is shown and counted
  but makes no sound, on every platform and through push.
- **Albums and captions**, compatible with anotherim-desktop: words
  under a file, several files as one album, Edit caption, and @-mentions
  in captions.
- **Paperclip menu:** File, Location, Poll, Contact, Dice. Polls, dice,
  contact cards and places are shown as cards. Telegram's service events
  (pins, timers, joins…) appear as plain lines. Spoilers and hidden
  links are supported.
- **Telegram secret chats:** real end-to-end encryption with Telegram
  contacts. The key is kept on this device only. Includes a
  self-destruct timer and the same key picture and emoji that Telegram
  shows.
- **Telegram contacts** get a richer page (about, phone, birthday,
  @username, website, last seen) and a bot's "/" commands.
- **Strangers can't pose as your contacts:** someone who isn't in your
  contacts shows their address beside the name they chose, and Add
  contact asks what name to save.
- **Nothing gets deleted:** a deleted message becomes "Message
  retracted" and keeps its Edit history. To turn "Preserve complete
  history" off, you have to type "Yes, I understand".
- **Encrypted by default** with a key the system keeps (keyring, Secure
  Enclave, Windows Hello, Android Keystore). There is no passphrase and
  no app lock; your messages lock with the device. The app says plainly
  what would lose that key, so you can keep a backup.
- **Enter makes a new line.** Ctrl+Enter (Cmd+Enter) or Send sends.
  Ctrl+Up replies to the newest message.
- **Read state syncs with your other XMPP apps** (Conversations, Gajim,
  Dino), private chats in rooms included.
- Contacts in one window with batch Select. Service discovery holds the
  gateways. The XML console docks in the main window. Preferences have a
  search box. Screenshot protection on Android and macOS. `--profile
  NAME` runs separate desktop profiles side by side.
- Voice notes in Ogg Opus, the format Conversations and Telegram use.
  Six notification sounds to choose from. Ticks for sent and delivered,
  and a small eye for how far the other person has read.
- Gateway chats say plainly "No end-to-end encryption". Network badges
  on pictures.
- The phone image viewer shows the file's details at the top and the
  tools at the bottom.

**Fixed**
- Calls on Windows (#33). Android notifications when several chats
  arrive at once. Inviting to rooms. Forwarding an encrypted file into a
  plain chat.
- The chat no longer jumps up while you type a message of several lines.
- Sticker downloads follow your auto-download rules. Big sticker packs
  upload, your own packs can be edited, and stickers stay out of Media
  (#37–#39).
- Clearing old outgoing copies never removes a file that is still being
  sent.
- No frame around the window under GNOME's blur. On Windows 11 the title
  bar and border use the theme's colours.
- Ctrl+Q in a second window closes only that window. The tray's menu
  speaks the app's language on Linux.
- The forge issues of 2026-10-24: the media viewer's keys and zoom, the
  room faces, contact search, the account menu with many accounts, the
  people directory only where the server has one, and more.

**Under the hood**
- Built on libtacky 1.1.5-rc1: silent and scheduled messages, albums and
  captions, the new content kinds, read sync with other XMPP apps,
  catch-up fixes, and every critical, high and medium finding of the
  2026-10-25 and 2026-10-26 security reviews fixed.

**For server admins**
- Scheduled messages in rooms need the `mod_schedule` ejabberd module
  from anotherim-server. In one-to-one chats with Telegram contacts the
  gateway schedules them on Telegram.
- tackygram 0.3.5-rc1 is the gateway to go with this release: silent and
  scheduled messages, corrections and retractions, albums and the new
  content on Telegram. Run at least tackygram 0.3.1, which fixes a
  critical issue: a gateway user could reach ejabberd's admin API.

## 0.7.5-beta1 — 2026-10-26

Built on libtacky develop e3cb5363 (no tag; 1.1.5 in the making).

**From libtacky 1.1.3** (after a review of everything since 1.1.1):
- Telegram secret chats: a picture or file in one stays encrypted on this
  device, as an encrypted chat's files do; two secret chats can no longer
  mix up their files' keys; a file you send there is never sent in the
  clear; a contact on a gateway that does not relay secret chats is never
  taken for one, nor a private message in a group chat; one accept of an
  offer at a time; messages that come out of order or garbled no longer
  end the chat.
- Linking or unlinking a network can never be pointed at your own server
  or account: it could have deleted the account or changed its password.
- A gateway's registration form can show only a web address (http or
  https) and only plain pictures, never a script or an SVG.
- A stranger's name in the chat list cannot carry hidden or
  right-to-left characters that change how it reads.

**Changed**
- Someone who is not in your contacts and gave themselves a name is shown
  with their address beside that name, so nobody can pose as one of your
  contacts by picking the same name: "Mom" from a stranger reads
  "Mom mallory@evil.example" in the chat list, the address leads the line
  under the name in the chat's header, stands whole under the name on
  their contact page, and follows it in brackets in notifications, the
  ask-first notice, search results, the call screen and the call list. A
  name you gave a contact stands alone as before, and so does the name a
  contact publishes. A stranger through the Telegram gateway shows
  "via Telegram" instead of a number nobody reads, a Matrix user their
  Matrix address. Group chats are unchanged for now.
- Adding someone who named themselves (Send contact request on their
  page, Ask first in their chat, Add in Find people, an xmpp: link with a
  name) first shows their name in a field you can keep, change or clear,
  with their address under it; the contact is saved with what you
  confirm, never with their own choice copied over unasked.
- Voice messages are recorded in Opus wherever the system can: in Ogg
  Opus, as Conversations and Telegram send them, on Linux, Windows,
  Android, macOS 15.4 and later, and in Firefox, Chrome and Edge (where
  the system records Opus only in WebM, the recording is rewritten as Ogg
  Opus before it is sent, with nothing re-encoded). Only an older macOS,
  which records no Opus, still sends AAC in M4A. Through the Telegram
  gateway a voice message from Linux now arrives as a Telegram voice
  message rather than as an audio file. On a Mac before macOS 15.4, which plays no Ogg,
  a voice message in Ogg Opus (ours or Conversations') is played as WebM
  instead of saying Failed. Monal, Siskin and the iOS app play no Ogg.
- The XML console opens inside the main window: on a computer as a column
  at the right edge, beside the chat and its Members or details column,
  that you can widen or narrow by dragging its edge; on a phone over the
  whole screen. Putting it away (its arrow button, Esc or the back
  gesture) keeps it recording: a small "XML console" chip in the corner
  says so with the count of stanzas, brings it back with everything
  recorded meanwhile, and its square button stops it. Stop in the
  console's header stops it too. On a computer it can still go to a
  window of its own (Open in a window). It keeps the latest 2000 stanzas,
  and at most about 8 MB of their text.
- Connection info is in My profile's More only; it left the account menu's
  More.
- A message is never deleted any more, in any chat: deleting one (Delete,
  or the other person or a room's moderator retracting theirs) turns it
  into "Message retracted", and what it said stays on this device. Its
  message menu has Edit history, as every edited message's has, listing
  what it said at first, each edit and the retraction. Delete still
  retracts the message for everyone; its confirm says so. All this is the
  "Preserve complete history" switch in Privacy and security, on by
  default. Turned off, an edit replaces the text, a retracted message keeps
  nothing (its downloaded files go too) and clearing a chat deletes it;
  turning it off asks first, then erases the history kept so far on this
  device, in every account. Edit history shows only on a message that has
  some.
- Turning "Preserve complete history" off says in full what it deletes
  from this device, for every account (earlier versions of edited
  messages, what retracted messages said and their downloaded files, the
  cleared history of chats) and what happens from then on, and Delete
  works only once "Yes, I understand" is typed in the box.
- Enter in the message box starts a new line by default, on the desktop,
  Android and the web, in a chat and in a thread alike; Ctrl+Enter
  (Cmd+Enter on a Mac) or the Send button sends. If you picked a setting
  under Preferences › Chats › Enter key yourself, it stays as you chose it.
- A room's header says, under its name, the room's subject, or its
  description where it has no subject, or how many are in it where it has
  neither; its address only when the room has said nothing yet. The People
  button has no count beside it any more: the count is in the Members
  pane's heading, beside the word Members.
- A sticker's time, lock and ticks sit on a small pill in your accent colour
  over the sticker's bottom right corner, shown while the pointer is on it
  (always shown on a touch screen), as Telegram draws them.
- Linking a network such as Telegram uses the standard way, registering
  with its gateway: Link… opens a window with the gateway's own questions
  (the phone number, then the code Telegram sends, or a QR code that
  refreshes by itself), each answer moving to the next, and the network
  shows as linked as soon as the gateway says so. Unlink… asks first, then
  unlinks and takes the network's contacts out of your contact list; your
  chats with them stay. A gateway that cannot be registered with still
  links through its commands. The Unlock… button is gone: the Telegram
  gateway never locks.
- External networks is part of Service discovery now, its own menu entry
  gone: on your server's page, Gateways to external networks comes first,
  each network with Link… or Unlink… and a chevron to look inside, then
  the Services (Group chats, File upload and
  so on). What the entity is reads as one short line under the address
  ("Chat server · ejabberd"), with its features folded beside it. Its
  commands, and the server's own entries such as Announcements or
  Configuration, are no longer mixed into the services: Commands, in the
  bar at the bottom, opens them as a page of the same window, and is
  greyed with the reason where there are none. Add contact's way to link
  Telegram opens Service discovery at the gateways.
- A click or a tap on a message's encryption shield opens the app's own
  menu, as a right click did: the shield's line, the key and the version
  under it, Trust or Refuse for a key still to be decided about, and
  Encryption information. It closes as menus do; the browser's tooltip on
  the shield, which stayed open, is gone.
- The media viewer's close button sits in the very top right corner and
  is faded until the pointer is over it.
- The message bar is 6px shorter, and the empty field says
  "Write a message…" in the dim colour.
- A contact's page has four buttons: Message, Call, Encryption and More,
  where Mute now sits ahead of Pin chat.
- The switches' knob is a rounded square, as their track is.
- The desktop app says so once, at the first start on a system with no
  keyring: the data stays in plain files, and a passphrase in
  Preferences › Privacy and security encrypts it.
- Preferences › Privacy says less: the card has no help text, and the
  store's row is "Database encryption" with one line on where the key is
  kept or what the next step costs.
- The app lock is gone, on every platform: your messages lock with your
  device instead. On Android, macOS and Windows they open with the
  device's own prompt -- your fingerprint, face or screen lock, Touch ID
  or your password, Windows Hello -- when the app starts, and again the
  first time you open it after the phone, the Mac or the PC was locked;
  switching to another app and back asks nothing. While they are locked
  the key that opens them is not in memory at all, calls still ring, and
  messages that arrive are kept sealed and appear once you open them.
  Their notifications then say who wrote and how many, not what, as a
  push does. A phone with no secure screen lock, and Linux, open the
  messages once at start, as before. Settings › Privacy says it in one
  line on Android, macOS and Windows. An app lock you had switched on is
  simply dropped, with no question.

**Added**
- Hold the Send button, or right-click it, for two more ways to send.
  "Send without sound": the message arrives as usual, but quietly -- no
  sound and no vibration on the other side, only a notification waiting
  in the tray -- for a message late at night; a bell-off mark sits by its
  time, on their side and yours. "Schedule message…": in an hour, in 8
  hours, tomorrow at 9:00, or any date and time you pick, with or without
  sound; the message waits on your server (on Telegram itself for a
  Telegram contact) and goes at that time even with every device of
  yours switched off. A chat with messages waiting shows "2 scheduled"
  over the message field; there each can be sent now, edited, moved to
  another time or deleted, from any of your devices. In a group chat
  scheduling works only once you are subscribed to it (the menu says so
  otherwise); secret chats cannot be scheduled. Needs libtacky 1.1.4 and,
  for scheduling, a server that offers it.
- Captions go under the media, as Telegram and anotherim-desktop show
  them: a file with words is one message with the words under the file,
  and several files are one album with the caption under it, a reply
  riding with them. Albums go out in anotherim-desktop's form (each file
  with its fingerprint, so the desktop shows the album). Edit on a file of
  yours is Edit caption, or Add caption when it has none; sending it empty
  removes the caption. A desktop's or a Telegram album whose files have
  not arrived yet shows waiting tiles with their names and previews, which
  fill in as the files come. An album of pictures and a document shows the
  pictures as a grid and the document under it.
- The paperclip opens a menu: File, Location, Poll, Contact and Dice.
  Location sends where you are, with a name and address if you like (on
  Android, which asks for the location permission the first time, and in a
  browser tab; the desktop app is not given a location).
  Poll asks a question with 2 to 12 answers, one or several to pick, and
  anonymous in a Telegram chat. Contact shares someone from your contacts
  as a card. Dice rolls one of Telegram's six.
- New kinds of messages are drawn as cards: a place with its name and
  address and Open in maps (Android's maps app, else OpenStreetMap's page;
  no map is loaded, so no map server learns what was shared), a live
  location's "Live until" and when it last moved; a shared contact with
  Message and Add contact; a die and its roll; a poll you vote in with a
  tap (or ticks and Vote), its results with bars, your vote ticked, a
  quiz's right answer, Retract vote, and Close poll for its author.
- What happens in a Telegram chat besides messages -- a pinned message, a
  timer set, a screenshot, someone joining, a theme or a gift -- is a
  centred line in your language; a pin's line takes you to the message.
  A Telegram secret chat's timer and screenshot notices look the same.
- Words under a file or an album keep their @-mentions, and a contact's
  page has Share contact… to send their card into another chat.
- Telegram's hidden links show as links over their words, the address on
  hover and asked about before it opens; spoilers stay blurred until
  tapped.
- A Telegram contact's page shows their About, phone, birthday, @username
  and website, and a Bot badge for a bot; its More lists what the gateway
  offers for them (Block, Refresh profile, a bot's Restart). In a chat
  with a bot, a "/" button and "/" typed at the start of the message
  list its commands; picking one types it for you to finish.
- A Telegram contact who shows no status says when they were last online,
  in your time zone and words.
- Ctrl+Up in the message field replies to the newest message in the chat,
  anyone's, as Telegram has it; pressed again it moves the reply one
  message older each time, and Ctrl+Down moves it back toward the newest,
  past which the reply is dropped. Each message picked is scrolled into view
  and lit up a moment. Retracted messages, calls and notices are passed
  over; Escape drops the reply as ever, and plain Up still edits your last
  message. On a Mac, where Ctrl+Up opens Mission Control, Cmd+Up does the
  same. It works in a thread's pane too.
- A contact who is on another network through a gateway (Telegram,
  Matrix, WhatsApp, Signal, Discord, IRC, a telephone gateway and others)
  has that network's small mark at the top left of their picture, opposite
  the status dot: in the chat list, the chat's header, their details, the
  Contacts window, a room's members and the pickers. A room bridged from
  another network has it too. Settings, Chats, "Show network badges", right
  under "Show status dots", turns them off; they are on by default.
- A room's notifications and its pin now reach your other apps on the
  same account that understand the standards for them: Mute… is saved in
  the room's bookmark as "never", Mentions only as "on mention", Every
  message as "always", and pinning a room pins it there too. When one of those apps changes them, another.im
  follows. A mute for a time is saved as muted and set back when the time
  is up, while another.im is running (or the next time it starts). Rooms
  without a bookmark, chats with people and the order of your pinned chats
  stay another.im's own.
- Telegram secret chats, with a Telegram contact whose gateway carries
  them: Start Telegram secret chat on the contact's page or the chat's
  menu. The chat is a row of its own beside the contact's, with a
  padlock and a paper plane; its key is made and kept on this device
  only, and the gateway passes on what it cannot read. A contact's offer
  shows as a row with Accept and Decline. A bar under the chat's header
  says where it stands, sets the self-destruct timer (off, 5 seconds up
  to a week, counted from when a message is read) and opens the
  encryption key: the same picture, numbers and five emoji Telegram
  shows, to compare with the contact's phone. Text, replies, files,
  stickers and GIFs go both ways, and so does typing; editing, reactions
  and forwarding are not possible there, and say so. While the device
  that owns the chat is closed, another of yours is told "New message in
  your Telegram secret chat", with no text. Only in the desktop and
  Android apps, and only once the server's Telegram gateway is updated.
- `--profile NAME` (or `ANOTHER_IM_PROFILE=NAME`) starts the desktop app
  on a separate profile, with its own accounts, messages and keys, so
  several copies can run side by side; the window title shows the name.
- Batch actions are back in Contacts: Select, at the bottom right, puts
  a round check on every row; tick several, or tick a section's heading
  to tick everyone the filter shows in it (each heading says how many of
  its rows are ticked), and Actions moves them to a group (an existing one or a new one), adds
  them to one beside their own, takes them out of their groups, asks for
  or stops sharing presence, or deletes them (with or without
  unsubscribing) after one question naming how many. What the server
  does not take is said in one line with the count. Cancel, Esc or Back
  leaves the selection first.
- A search field at the top of Preferences: type a word, such as "enter",
  "dark" or "proxy", and every setting that matches shows in place, under
  its page's name, ready to change. It reads each setting's name, its
  explanation and its choices, in the app's language.
- Screenshot protection, a switch of its own in Settings › Privacy on
  Android and macOS. On Android, screenshots and recordings come out
  black and the recent-apps screen hides the chats; on macOS,
  screenshots, recordings and screen sharing show the windows empty.
  It is off until you switch it on, except where the app lock was on,
  which it stays on for.
- A chat with someone on Telegram or Matrix, through a gateway, says so:
  the chat's padlock is the open one, reads "No end-to-end encryption"
  and offers no encryption switch, only why: the gateway reads the
  messages to pass them on, so end-to-end encryption is not possible
  there. The contact's Encryption tile reads "No end-to-end encryption"
  too, naming the network when you point at it. Such a chat is never
  turned to OMEMO, and no red "not encrypted" messages show in it; its
  closable card reads "Messages go through the Telegram gateway and are
  not end-to-end encrypted". A group chat through a gateway (a Telegram
  group) has the same padlock and no switch, in its header, its
  Encryption information and its details, and is never turned to OMEMO
  either. Everywhere else a chat in the clear says "No end-to-end
  encryption" in the same words.

**Changed**
- Contacts is one window: the search, then your contacts under their groups (each folds away and
  counts its people; its "…" renames or deletes it), those in no group,
  and your rooms (the bookmarks) under Rooms, whose "…" adds one. A
  contact's "…" opens the chat, calls, shows details, puts them in groups
  or takes them out (or in a new one), renames them, asks for or stops
  sharing presence, or removes them; a room's opens it, ticks Join
  automatically, edits or removes the bookmark. Add contact… and Find
  people… are buttons at the bottom left, beside Select; Find people is
  greyed where your server has no people directory, and says so when
  pointed at or tapped. Select starts a selection, rooms included,
  with Cancel and Actions in its place: Actions moves the contacts to a
  group, adds them to one, takes them out of their groups or deletes them,
  and removes the rooms' bookmarks, each after one question naming how
  many. A contact's subscription is shown only when it is not both ways.
- Your data on this computer is encrypted by default, with a key kept by
  the system: the login keyring (GNOME Keyring or KWallet) on Linux, the
  Secure Enclave or the keychain on a Mac, Windows Hello or the
  Credential Manager on Windows. A new install is encrypted at its first
  start and an unencrypted one at its next start, with a progress line,
  and either opens with no question asked. There is no passphrase to set
  and no recovery key to write down; a sealed backup is the way to your
  data on another device. Where no keyring is found, the data stays
  unencrypted, Settings › Privacy says so and offers a passphrase, and
  each start looks for a keyring again. Settings › Privacy says where the
  key is kept and, on Linux, what that does and does not protect.
  Android does the same with the Android Keystore (StrongBox where the
  phone has it): a new install, or one that is not encrypted yet, is
  encrypted at start with "Encrypting your data…" on screen, and your
  messages are then kept under a second key the phone hands out only
  with your fingerprint, face or screen lock, asked for once; if you
  cancel, that step is offered again at a later start. Settings ›
  Privacy says "Encrypted. The key is held by this phone's secure
  hardware (StrongBox)" or "by the Android Keystore", and "released
  with your screen lock or fingerprint" once the second key is in use;
  there is no Remove encryption and no "Unlock with this device"
  switch any more, except for a store encrypted earlier with a
  passphrase. A restored backup gains the phone's key beside its
  passphrase.
- When this device's key cannot open your data and nothing else does, the
  start screen says so, with Try again (a keyring still locked, say) and
  Start over, which asks first. On a phone this is what a restore onto a
  new phone or a reset of its security settings leads to; Start over
  deletes the data and the phone's old keys and encrypts afresh.
- The picture viewer is laid out as Telegram's: the close button alone
  at the top right; at the bottom left the file's name over who sent it,
  the date and the size ("You · 25 October · 2.4 MB"), followed by where
  you are ("3 of 12"); at the bottom right zoom, full screen, share, copy
  and save. A picture fills the window with the bottom row fading in
  over its lower edge; a video ends above it, so its own controls stay
  free.
- The ticks on your own messages: one dim tick for sent and two dim
  ticks for delivered, read too, with no third tick and no colour. How
  far the other side has read is one eye per chat, as Conversations
  shows it: inside the newest of your messages they have read, at the
  bubble's left on the time's line, drawn and coloured as the encryption
  shield beside it; it moves on when a newer message is read. The chat
  list's corner draws sent and delivered dim, one tick and two, and read
  as two ticks in the accent, as 0.7 did.
- The message bar is laid out as in Telegram Desktop: one flat strip
  with no rounded field and no border, an upright paperclip at its left,
  the text in the middle, and the stickers button and the voice-message
  button, or Send as an accent paper plane, at its right. The buttons
  stay on the text's bottom line as it grows, the sticker picker opens
  above them at the right, and no accent border blinks with the caret
  any more.
- A chat without OMEMO says what it lacks: "Not end-to-end encrypted" on
  the padlock and in Encryption information, and "Messages in this chat
  are not end-to-end encrypted" on the card under the header, which
  closes as before.
- The shield on an encrypted message says it in one line, the sending
  device first: "another.im (Js) · Verified (OMEMO 2)", "a1b2c3d4 ·
  Trusted without checking (legacy OMEMO)"; on your own messages "Their
  devices · Verified (OMEMO 2)". A click or a tap on it shows the key's
  fingerprint and the version as well, whatever the trust.
- A right click on the shield of someone else's message, or a long press
  on a touch screen, opens a small menu for that key: "Trust this key"
  and "Refuse this key" while it is trusted without checking or
  undecided; for a verified or refused key it says so and offers
  Encryption information.
- A message that went out in both OMEMO 2 and legacy OMEMO shows OMEMO
  2's solid shield; the half-filled one is gone.
- The padlock's menu no longer has "Enable OMEMO 2" and "Enable legacy
  OMEMO": OMEMO picks the version on its own. The choice is in
  Encryption information, as "OMEMO versions: Auto, OMEMO 2 only, Legacy
  only".
- "Encryption information…" in the padlock's menu and "Details…" in the
  contacts' menus have an information icon instead of a fingerprint.
- #34 The chat list shows a picture glyph and the word Picture instead
  of a thumbnail, so the rows keep one height; a video says Video, a
  sticker Sticker, a voice message Voice message.

**Removed**
- Find on Telegram (Find on a network) in Contacts: type the @username in
  Add contact instead. While Telegram is not linked, Add contact says to
  link it under External networks, with a button that opens them.
- The separate Show roster and Manage bookmarks pages of Contacts: both
  are the Contacts window itself now.
- The "Encrypt your data?" step at first start and the recovery key it
  showed, the one-time request for the recovery key, and the switch to
  turn encryption off where the system keeps the key.

**Fixed**
- No big frame round the window on Linux under GNOME's "Blur my Shell" (or
  any blur or tint of every window): the desktop is now told where the
  window really is, inside the room its shadow takes, so only the window
  is blurred, and snapping, tiling, window screenshots and the Alt+Tab
  preview fit it too. Maximised, full screen or tiled, the window has no
  such room at all. On GNOME with Wayland, "Use the system title bar"
  now comes on from the next start.
- On Windows the title bar and the window's border take the app's own
  colours, dark in Night, instead of a light bar or the accent colour
  round a dark window, and resizing shows no white edge.
- A picture or file in a Telegram secret chat opens: a tap has it fetched
  through the gateway and shows it, and Open, Save and the gallery work as
  in any chat. It is never downloaded by itself; one already on this
  device shows at once. Its name shows where the address used to.
- Inviting people to a group chat can be found: Invite… sits at the
  bottom of the room's member list, in the chat's own … menu and in Room
  details. It opens a list of your contacts, without the people already
  in the room, to tick one or several, with a search and a line to go with
  the invitation; someone not in your contacts is invited by typing their
  address or through Invite by address…. A toast says how many were
  invited. In a members-only room you own or administer they are made
  members too, so they can come in, and a room that refuses an invitation
  now says so instead of nothing happening (libtacky 11e44c79).
- A right click on someone in a room's member list opens their menu, as
  a tap does, instead of the browser's menu; a right click elsewhere in
  the list shows nothing.
- Android: messages from several people arriving together no longer leave
  the notifications half sealed and half readable. Each chat has one
  notice with its messages, one line each and under the sender's name in
  a group; a push's "3 new messages" for a chat is replaced by the
  messages as soon as the app has read them, and a late push for messages
  already shown no longer turns them back into a count. A group's notice
  and its push's are the same notice now. The summary over them counts
  the messages the chats show, not the chats, and with notification
  throttling on Android shows each chat's notice instead of a separate
  "New messages" one that reading the chats never took away.
- Ctrl+Q in a second window closes that window alone; the others stay.
  In the main window it still quits the app.
- A picture already shown in a chat, your own in Saved messages
  included, no longer blinks to a blue box for half a second when the
  chat is opened or a delivery tick comes in: it is drawn from the
  thumbnail kept the last time and is never redrawn.
- In the picture viewer Left and Right step through the pictures and Esc
  closes it whatever has the keyboard, the message field under it
  included, from the moment it opens.
- A message arriving in a chat while a picture or the chat's Media is
  open over it now gives its notification and sound, and stays unread
  until the viewer is closed.
- A message from a contact's device you never decided on no longer shows
  as red "Sent from a key you refused" once you trust another of their
  devices: it keeps the undecided shield, with Trust and Refuse in its
  menu, as the Encryption page lists it. Only a key you refused, or one
  whose identity changed, turns a message red, and the bubble follows a
  trust change either way at once.
- Your own encrypted messages no longer show the warning shield ("!",
  "Trusted without checking") when every device you and they use is
  trusted. Their shield is the weakest of the devices the message was
  encrypted to, theirs and your own other devices alike, with the same
  rule as a message you receive: a check in the accent colour when all are
  verified, a plain check when you trusted one without verifying it, and
  the "!" only when a device nobody decided about received it, which
  blind trust sends to. Before, anything short of every one of their
  devices verified was the "!", a device of theirs left undecided beside a
  verified one counted although it gets nothing, and your own devices did
  not count at all. The shield then names the device, and its menu has
  Trust for it. A key you trusted without verifying shows the plain check
  on messages you receive and in the chat's header too.
- A private message from someone in a group chat sent from a key you
  refused is red, as it is in a one-to-one chat; before, it showed as
  undecided. Its shield names the device and offers Trust and Refuse as
  in their own chat, and follows a change made on their Encryption page.
  The same holds in the group chat for a key of someone who is no longer
  a member, and the group chat's list of keys is up to date right after
  joining (libtacky 1.1.3's `omemo find_key`).
- Forwarding a file that was sent to you encrypted into a chat that is not
  end-to-end encrypted (an open group chat, a contact without encryption,
  a Telegram contact) works, and no longer gives its key away. The app
  asks first, once for everything being forwarded: "Send this file
  unencrypted?" with Cancel and Send unencrypted, since the file is
  uploaded again without encryption and the server can read it. It is
  then sent as an ordinary file, downloaded first if it was not on this
  device yet, with its Forwarded from line. Before, such a forward put the
  file's encrypted address, key and all, into the chat as text, showed
  that address over the picture, and a file someone else sent you stayed
  "uploading" for good. A forward that already went out that way shows
  the picture alone. Forwarding into an encrypted chat, and forwarding
  files that were not encrypted, is as before (libtacky 8eb58e5e).

## 0.7.1-dev — 2026-10-24

A test build, on libtacky develop (1.1.1 plus the fixes below, to be
tagged 1.1.2). Everything here answers an issue on the forge.

**Fixed**
- #33 Calls on Windows: "no media backend is open". The Windows build
  shipped the call engine but never the piece that opens it.
- #47 A picture or video you sent directly to the contact's device
  opens and copies on your side too; "Copy image" is on the message
  menu.
- #39 A sticker pack made from many pictures is created, with
  "Uploading 3 of 40…" shown, instead of failing after 30 seconds.
- #38 An own sticker pack can grow and shrink: "Add stickers…" on its
  menu, "Remove sticker" on a long press or right click.
- #37 Stickers no longer appear among the photos in a chat's Media, nor
  when swiping through its pictures.
- #44 "Listed in the people directory" is offered only where the server
  has a directory; no DNS error.
- #45 Find people is greyed until the server has said whether it has a
  directory; without one the page explains and offers Add contact.
- #48 A removed account leaves the Accounts list and the account menu at
  once.
- #36 Add account's password step keeps your typing; nothing reaches the
  chat behind it.
- #32 The search above the chat list finds contacts you never wrote to,
  under Contacts.
- #43 In a room your own face is your picture, and a participant with
  no picture shows their own initial, never the room's.
- #29, #30, #31 The media viewer: arrow keys work as soon as it opens, a
  click zooms (with zoom buttons in the header), its own round close
  button sits over the picture on a backdrop the chat shows through.

**Added**
- #46 With more than three accounts the account menu shows the current
  one, up to two with unread messages, and "Other accounts (N)".
- #40 Settings › Notifications: choose the notification sound from six,
  each with a play button.

## 0.7.1 — 2026-10-23

Built on libtacky 1.1.1.

**Changed**
- Long press on a message, on a phone: it selects the message and
  nothing more; letting go opens no menu. A long press on the selected
  message opens its menu. Holding and moving across messages still
  selects a run.
- Select text, in a message's menu: the message's words in a sheet where
  the finger's own selection handles work, with Copy.
- Addresses written without https://, such as web.telegram.org, t.me/x
  or lenta.ru, are links. Only names that look like a site: a known
  domain ending, nothing beside an @, no file names (main.rs, README.md),
  no code (logger.info, user.id), no 5.pm.
- Pin chat and Unpin chat in the contact page's More menu.
- Calls in the chat are drawn as the message bubbles are: the same
  edges, shape, padding and time line, no stray offsets.

**Fixed**
- "Pinned message: A message further up" no longer stays after the
  pinned message's history was cleared, the message moved to its
  server time, or it arrived later than the pin; the bar reads the pins
  again when that happens, and only for that message.
- The "uses the older OMEMO 0.3" line: one per contact, for the device
  that wrote to you, no longer one for every device of theirs each time
  you answered (libtacky 1.1.1).
- The contact page's five buttons fit on a narrow phone in every
  language.

## 0.7 — 2026-10-23

Built on libtacky 1.1. Versions are named without a trailing .0 from now
on: 0.7, then 0.7.1.

**Since 0.7.0-rc3**
- A message or file that could not be sent says why, under it: "The file
  is larger than your server accepts (10 MB)", "Your server takes no file
  uploads", the server's own words when it refused a message, what went
  wrong with the encryption. Before, a file over the server's limit said
  only "Not sent". The reason stays with the message after a restart.
- Opening a file: more kinds a sender names are only ever saved, never
  handed to the system to open: ClickOnce and Python apps, update and
  cabinet installers, Office add-ins, web queries, RTF, OneNote, remote
  desktop files, themes, configuration profiles.
- The version shows as 0.7 in About and on the welcome screen.

**From libtacky 1.1** (since rc3, after a review of everything since 1.0):
- A Telegram (or other gateway) chat takes its history only from a real
  gateway, and only messages between you and that contact: another kind
  of contact could have written messages into your history.
- People on a server you are subscribed to become contacts without a
  question only when that server is a gateway; a plain server's users
  ask, as anyone does.
- If saving incoming messages to disk fails, the server is not told they
  arrived, so it sends them again; and a message of yours is not sent
  when it could not be saved first.

**What 0.7 brings, in short** (the entries below have the details):
- Much faster catch-up after a sleep or a reconnect, and no flicker
  while it runs.
- Contacts & Bookmarks in one place: add contact, find people, roster
  groups, bookmarks you can manage. A Calls list. A simpler New chat.
- Files go through your server unless you turn on Send files directly;
  a file the app cannot show asks to open or save.
- Replies to pictures and files show what they answer; forwards are
  marked as in Telegram; typing no longer flickers.
- Find people in your server's directory; contacts on Telegram and other
  networks through a gateway, with their history.
- The new stickers: packs from your server, your own packs, Telegram
  sets.
- Contact info: rename in place, tap to copy, Mute; Photos and Videos
  apart in the gallery.
- The Enter key's three choices; conversation details beside the chat;
  sender names in every room.
- Windows notifications under another.im's name; Flatpak drag and drop.

**Before you update a server:** push and the people directory use new
protocol names (urn:tacky:push:*, urn:tacky:directory:0): Web Push, FCM
push and Find people need apushd and the server modules from 2026-10-21
or later.

## 0.7.0-rc3 — 2026-10-23

Built on libtacky 1.1.0-rc3.

**Changed**
- Files go through your server by default. Sending a file straight to a
  contact's device is a choice now: Preferences → Data and storage →
  Send files directly. Even with it off, a file goes directly in a chat
  with a contact when your server takes no upload of it (no upload
  service, or the file is over its limit). Before, a file was offered
  directly by default and could sit at "offering direct transfer" until
  the contact accepted it.
- A forward in the chat list is marked with an arrow before the words
  instead of "Forwarded:", and the bubble heads it with "Forwarded from
  …" in the accent colour; the original's date shows on hover.

**Fixed**
- A reply to a picture, video or file quotes it as the chat list does,
  with its icon and its caption or "Photo", "Video" or the file's name,
  instead of its (encrypted) link. The reply bar over the message field
  does the same.
- "typing" no longer flickers in and out with the status line in the
  chat header and the chat list while a contact types: it stays for a
  few seconds after they pause.
- People on Telegram or another network you have linked through a
  gateway become your contacts without a request to answer, and a gateway
  chat's first opening also brings back messages that were dropped before
  the gateway was set up.

## 0.7.0-rc2 — 2026-10-22

Built on libtacky 1.1.0-rc2.

**Changed**
- Contacts & Bookmarks: Show roster… (it was Manage roster…) and Manage
  bookmarks… open inside the same window instead of on top of it, with a
  back arrow before the title. The bookmark editor is one more page. Esc
  and the Android back gesture go back one page at a time.
- Show roster lists your contacts by group, then those in no group. Tap a
  group's title to fold it; each group shows how many are in it. A
  contact's menu puts them into groups or takes them out (they can be in
  several), and a group's menu renames or deletes it (its contacts stay).
  New group… adds one. If your server does not accept a change, a line
  says so. Rename, approve, stop sharing, remove and the other contact
  actions are in the contact's menu as before.
- The bookmark editor no longer has a Notifications choice: a room's
  notifications are set from the chat menus (Mute…, Mentions only), as for
  every other chat.
- Contact info shows the nickname a contact publishes for themselves,
  next to their vCard names, and updates it when they change it.

**Added**
- A Telegram chat (or a chat with anyone on another network you reach
  through a gateway) shows its history from the gateway: scrolling back
  goes on past what your own server keeps, and opening the chat fills in
  messages that came while you were away.

**Fixed**
- Messages from people on Telegram, or another network you have linked
  through a gateway, are no longer dropped as messages from strangers.
- Lithuanian: a chat's Unmute now says to turn notifications back on
  instead of "allow to speak". Russian and Ukrainian got better words for
  a chat's Mute and Unmute too.

## 0.7.0-rc1 — 2026-10-22

Built on libtacky 1.1.0-rc1.

**Changed**
- Contacts in the account menu opens Contacts & Bookmarks: your contacts
  under their groups and your bookmarked rooms, with a search, and every
  way to someone new at the top: Add contact, Find people, Find on
  Telegram (or another network you have linked), Manage roster and the new
  Manage bookmarks. Find people left the account menu for it.
- Find people is greyed out, with the reason under it, when your server
  has no people directory.
- New chat is simpler: it is for the account you are in, with no account
  row and no tabs, and one search over your contacts, your rooms and your
  other chats, besides typing an address as before.
- Contact info: click a contact's name under their picture (or press
  Enter or F2 on it) to rename them right there. Enter or clicking away
  saves, Escape puts the old name back, and an empty name goes back to
  the name they gave themselves. What they published (full name,
  nickname) stays shown below as it is and cannot be edited.
- Contact info: the More button is gone for contacts. In its place is
  Mute, which offers the same durations as the chat menu, or Unmute when
  the chat is muted. To copy the address, tap it or the copy button next
  to it. Commands… is now a row above Remove contact and Block. Your own
  profile keeps its More menu.
- The media gallery has separate Photos and Videos tabs, each with its
  own count. The photos row of contact info and room details opens
  Photos, the videos row opens Videos, and the viewer pages only through
  the tab you opened it from.

**Added**
- Bookmarks can be managed: add a room, change its name, your nickname,
  its password, whether it is joined automatically and its notifications,
  or remove it. Tapping a bookmarked room you are not in joins it.
- Calls in the main menu, after Contacts: the account's calls, newest
  first under a day heading, each with the contact, which way it went and
  how it ended (Outgoing, Incoming, Missed, voice or video), when, and how
  long it lasted. A tap opens the chat; the phone or camera at the right
  calls them back.

## 0.7.0-beta1 — 2026-10-21

Built on libtacky 1.1.0-beta3.

**Changed**
- Push and the people directory are found by their new names,
  urn:tacky:push:webpush:0, urn:tacky:push:fcm:0 and urn:tacky:directory:0:
  a server needs apushd and libtacky of the same release for Web Push,
  FCM and Find people to be found.
- Preferences, Appearance: the Enter key has three choices, "Send
  message", "New line" and "New line and send" (still the default: Enter
  adds a line, Enter again sends). "New line" never sends on Enter; Ctrl+Enter
  (Cmd+Enter on a Mac) or the Send button sends. The Enter key is now the
  last row of the chat settings.
- "Conversation details beside the chat" is a switch, as "Room members
  beside the chat" is, just before it: on opens a chat's details in a side
  panel, off over the chat, as before. A narrow window always shows them
  over the chat.
- A file sent directly to a contact's device can now also travel by a
  SOCKS5 bytestream, straight or through your server's relay; its card
  says "direct or relayed".
- A file the app cannot show (a table, an archive, notes) asks, when you
  click its name, whether to open it or save it. Open hands it to the app
  your system uses for that kind of file, where before the desktop app
  opened only pictures, sound, video and documents. Programs, scripts and
  installers a sender names are still only saved, never run.

**Fixed**
- Contact info, "Online on": each device shows its own dot and last seen,
  as hovering the chat header does, instead of a green "Online" for all.
- An open chat no longer goes blank while the app catches up after
  connecting: the messages already shown stay on screen, and what the
  catch-up brought in joins them when it is read.
- In the Flatpak, files dragged in from the file manager (GNOME Files on
  Wayland, say) are attached: they now come in through the desktop's file
  portal, where the app can read them, rather than as paths outside its
  sandbox, which it could not, so a drop did nothing.
- Several pictures sent together as an album on the desktop and Android
  apps no longer all show the first picture while they upload: each tile
  shows its own.
- Every room message from someone else has its sender's name over it, as
  in public rooms: in a members-only or non-anonymous room, encrypted or
  not, messages from people who were not in the room at the time showed a
  picture with no name.
- Names over room messages loaded in a batch (a page of history, the
  catch-up after connecting) appear at once, as libtacky now tells several
  of them in one go.
- A picture or video sent directly to a contact's device from the web app
  goes with its preview, as it does from the desktop and Android apps.
- Catching up after a sleep or a reconnect is much faster on the desktop,
  above all on Linux: libtacky now writes a run of incoming messages to
  disk in one go instead of one by one, which on a btrfs home (Fedora's
  default) took most of a minute for a long absence.
- An open chat no longer flickers while a sync brings messages in: each
  bubble keeps its own message instead of briefly showing another's.
- A draft synced from your other device is applied once, the newest only,
  and newer words typed here are no longer replaced by an older draft from
  the other device.

## 0.7.0-alpha1 — 2026-10-21

Built on libtacky 1.0.8. The builds before this one were taken off the
releases page; what they changed is still below.

**Added**
- Add contact, from New chat's Contacts tab: one field for an address, a
  Matrix ID, a Telegram @username (once your Telegram account is linked) or
  a phone number, resolved as you type, with Add.
- External networks under More: each network your server reaches, linked
  or not, with Link and Unlink and its other commands.
- New chat has a tab for each network you have linked, such as Telegram:
  it lists your chats and contacts there, says in one line what the
  network wants typed and puts its hint in the search field, and turns
  text that matches nobody into that network's address, ready for Start
  chat.
- My profile has Phone number and Personal code under your name, and
  "Listed in the people directory", off until you turn it on: then people
  on your server can find you by any of them. The number and the code go to
  the directory only, never into your public profile.
- A Stickers page, after WhatsApp's: "All stickers" lists the packs your
  server publishes for everyone (an admin publishes them with `tackyd
  stickers publish`, the Telegram gateway imports Telegram sets there) and
  "My stickers" your own, each pack a row with its name, its first five
  stickers and a round button to add it, a tick once you have it. Open it
  from the sticker picker's + or Preferences, Chats, Stickers…. "Create
  pack…" there makes a pack of your own from pictures on your device.
- Tapping a sticker in a chat opens its pack: its name, its stickers, and
  "Add to my stickers" (or "In your stickers" when you have it, with Remove
  on the menu). A sticker whose pack cannot be fetched can be saved into
  your own pack, and the picture itself is still under "Open picture".

**Changed**
- Find people is in the account menu beside Contacts, and it is one thing:
  your server's people directory, searched by name, phone number or
  personal code. The networks left it for Add contact and External
  networks.
- The sticker picker is redrawn: a search over every pack's stickers by name
  and keyword, each pack's tab its first sticker rather than its name, a
  clock tab first with the stickers you sent last, square cells with the
  pack's name above them, and Send and Open pack on a right click or a long
  press. Stickers in a chat are drawn up to 192 pixels.

**Fixed**
- On Windows, message notifications were titled "Windows PowerShell" with
  PowerShell's icon; they are another.im's now, with the app's icon, from
  the installer and from the portable zip alike (#28).
- On Linux the XML console window had the system's light title bar while
  the app was in night mode; it draws its own now, as the main window
  does, with the window's title and buttons, in the app's theme.
- The dashed "drop files here" outline around the whole chat could stay up
  after a drag of files ended somewhere else (let go over another window,
  or cancelled), since the Linux shell reports no leave for that; it goes
  as soon as the pointer moves.
- A light line could show along the bottom of the empty message field
  while the caret blinked in it, at 100 % too: the field had lost its
  20-pixel line to a slightly taller one and sat between screen pixels.
  It is whole pixels again.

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
