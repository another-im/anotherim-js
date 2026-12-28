# Rooms with channels (MUX)

A MUX room (the MUX design, `https://ns.another.im/mux/0`) is a place
with members, hats and channels. Its JID is also its first text channel,
the lobby; every other text channel is an ordinary XEP-0045 room. The app
talks to it through libtacky's `mux` module (membership, the room's
facts, channels, permissions, invites) and keeps using the `muc` module
and the bookmarks for each channel's chat.

## Where it lives

- `ui/src/protocol/mux.ts`: the types of the `mux` answers the page
  reads, the channel presets over overwrites, the chat list's room rows
  and a room's page (`roomRows`, `roomWorkspaceRows`) and the
  invite-link parser.
- `ui/src/state/mux.ts`: the `Mux` feature: services, a room's facts,
  its channels, our permissions, and the verbs. Membership is whether the
  room tells us our permissions; a knock room's `registration-required`
  answer is "Request sent", not a failure.
- `ui/src/views/mux.ts`: the sheets (`mux-room`, `mux-settings`,
  `mux-channel-new`, `mux-access`, `mux-create`, `mux-invite`,
  `mux-join`), the pencil menu's two entries, the read-only composer gate
  of a channel without `send`, and the room card on a channel's details.
- `ui/src/views/chat-list.ts`, pages (the user's ruling of 2026-12-01,
  over the nested rows of 2026-11-27): in Chats and any window not made
  for one room, a room is one row -- its lobby under the room's name and
  picture, the unread, mentions and newest message of its channels
  rolled up onto it (a muted channel's unread do not), a chevron after
  the name. A press opens the room's page in the list's place
  (`Mux.page`, this window's alone; nothing nests), drawn with the
  list's own rows (the owner, 2026-12-01: the sidebar of Discord's
  structure, our look): its header Back, then the room once -- its
  picture and name with a chevron, a press its menu (Room info, Invite
  link…, New channel…, Room settings…, Add to dock, Leave room) -- and
  the search glass; no ☰, no pencil (a phone keeps the floating one for
  New channel). On the page the Lobby as a channel's line, then every
  channel by its name, one compact line each with its kind's glyph,
  unread bold with its badge, the open one on the list's filled line;
  under a heading for each category (the channels in none above them).
  A press on a heading folds it (`Mux.categoryFolded`, this device's,
  `aim.mux.folds`), the open channel, an unread one and our call staying
  in sight; a right-click its menu (our level for its channels and, for
  a manager, Rename…); its "+" a new channel in it. The channels not
  joined are dimmed (a press joins); a voice channel lists who is in its
  call under it (the page watches its voice channels), the call we are
  in at the top of its place with its people, and on a desk the call's
  bar (`group-call-bar.ts`) at the foot of the channels, the dock then
  drawing none (`GroupCallGrid.holdBar`). A search there finds the
  room's channels alone. Back, Esc or Android's back gesture (after the
  search) return to the list where it was scrolled; leaving or deleting
  the room does too. A channel's menu (a right-click) has Category… and
  a voice channel's chat, Stage, Cameras and Screen sharing
  (`views/mux-channel-menus.ts`). In a room's own window ("Mattermost
  mode", the dock's rail its rooms' rail: Add to dock makes one, its tile
  the room's picture, a small pill for unread, a tall one in front) the
  list is the page, with the ☰ and no Back, its name the same menu. A
  channel's header is a room's: "# name", its topic under it, Members
  beside it. A new room joins the text channels it was made with. A
  channel the user shows ("Show in chat list" in its menu on the room's
  settings) is a row of its own in the list, "Channel · Room"; a voice
  one follows the room's row and a press joins its call. The choice is
  kept in the room's bookmark (libtacky `bookmarks set_listed`,
  `Bookmark.listed`, `https://ns.another.im/chatlist-channels/0`), so
  every device lists the same; showing a text channel joins it. A pinned
  channel keeps its own row in the list (in its place on the page); a
  search lists every channel it finds. A channel's title opens the
  room's settings.
- `ui/src/views/mux-lobby.ts`: beside a lobby or a channel, the room's
  Members by rank (the header's Members button, in a plain room's People
  place), or a phone's sheet; the channels are the room's page, no panel
  here.
- `ui/src/views/app-shell.ts`: an `xmpp:ROOM?join;password=TOKEN` deep
  link whose token the room previews opens the `mux-join` card instead
  of the plain join question.
- `ui/src/protocol/mock/mux.ts`: the dev server's MUX service
  `mux.another.im` with an open room (`another`, five channels: three
  text, Voice and Stage), a knock
  room (`tcl9`) and an invite-only one (`pond`, link token
  `Zk3vQm9xT1bR4yW8nA2cEg`). `anotherim.backend.notify('mock',
  'mux_room', {})` makes the account owner of `another` with its text
  channels in the list.

## Flows

- Join by link: `mux preview` reads the card; Join sends `mux join
  -token`, then the lobby (and a channel the token was scoped to) is
  joined through its bookmark, without the token.
- Join from the listing: `mux rooms` per service, the room's settings
  page (`mux-room`), Join or
  Ask to join (`mux join` without a token).
- New room: `mux create` on a service that lets the account create; its
  lobby is joined and the room's settings page opens.
- New channel (`mux-channel-new`): a text channel's Encryption switch, on
  every time, where the service's disco#info has
  `https://ns.another.im/mux/clear/0`. Off sends `mux create_channel
  -encryption none`; on sends nothing of it. `mode_mismatch` (the channel
  was made otherwise) takes the form's place with what the channel is. In
  the mock: `anotherim.backend.notify('mock', 'clearChannels', { on: true,
  makes: 'omemo' })`.
- Channel presets (`mux overwrites` / `set_overwrites`): open (no
  overwrites), announcements (everyone may not send, moderators may),
  one hat (everyone may not view, the hat may view and send), private
  (everyone may not view, admins may). Anything else reads "Custom" and
  is only replaced when a preset is picked.
- Notifications (the component's mux-0 §8.2): a channel's header menu
  has "Channel notifications…" (`views/mux-notify.ts`): its level (All
  messages, Mentions, Nothing: what the service delivers while we are
  away, not the app's mute), "Default" or "Default for <hat>" when the
  room's rules set it, "Your choice" with "Reset to default" (`mux
  set_subscription -level default`) once we set it. Room settings show
  "Default notifications" to a holder of manage-channels or manage-room
  when the room's disco#info has `#default-subscriptions`: one row per
  rule (hat, category or all channels, level), a row to add one; each
  change is `mux set_default_subscriptions` with the version read.
  `mux <SubscriptionsChanged>` keeps our rows current.

## What a channel keeps from us

`attach`, `send-polls` and `pin` (mux-perm-0 §3) are held to by the app too
(`state/mux-rights.ts`): the service refuses them only from 0.4-rc5 on, and
in an encrypted channel it cannot see what is sent.

- `Mux.withholds` goes by libtacky's answers alone: `mux permissions` of
  the channel (its overwrites applied by the service), kept current by
  `<PermissionsChanged>`, and `mux catalogue` of the room. Held back is only
  a right the catalogue names and ours do not. Not read, an answer with
  neither permissions nor a version, or a right the service does not know:
  nobody is held back.
- 0.4-rc5 tells a changed right by itself; before it only a change of the
  role was told. So the channel is asked again as it is opened, as the
  window comes back and before a file, a poll or a pin goes, 3 s at most.
  A right that moved also has the room's channel list read again.
- A channel gone from our sight (`Mux.sighted`: out of the room's list, and
  we are not in it) counts nothing and gives the room's row no line. Its
  row stands last on the room's page, its lines can be read, words stand
  in the composer's place. Given back, one we were in is joined again. A
  gateway's topics are left out: their list is never whole.
- Files are what the service takes for files: attachments, voice and video
  messages, stickers, GIFs, apps, long words as a text file, and a forward
  of any of these. A place, a contact and a forwarded poll (its words) are
  none.
- Said where something is missed: the paperclip opens its menu, whose File
  says why; the Media sheet's other tabs do; a paste, a drop, a share, a
  forward and a Retry say it in a line. A draft with files (also another
  device's) stays whole until the files are taken out.
- A pin for everyone needs the `pin` right and the role libtacky goes by
  (moderator, admin or owner).
- A file, a poll or a pin that came from somebody without the right is shown.
- The room's page names the rights we hold of those in the catalogue.
- Mock: `anotherim.backend.notify('mock', 'mux_rights', { jid:
  'another@mux.another.im', lost: ['attach', 'send-polls', 'pin'] })`;
  `unknown: [...]` for a service that does not know a right, `mute: true`
  for one that tells none.

## Voice channels

A channel of kind `voice` (the MUX design §7, the service's
`mux-voice-0`) is a standing call on the room's LiveKit. The app talks
to it through libtacky's `muxvoice` module and its `groupcall` route:

- `ui/src/state/mux-voice.ts`: the `MuxVoice` feature: the channel's
  #info form (`muxvoice channel`: transport, max, video, screen, stage,
  e2ee), who is in the call (`muxvoice watch`, then every groupcall
  `<State>` of kind `muxvoice`, our own row from its `voice`), join
  (`groupcall join -jid CHANNEL`), deafen, hand, a moderator's
  `moderate`, `<Moved>` and the voice `<Warning>` codes said in words.
- `ui/src/views/mux-voice.ts`: the settings page's voice row (it watches
  its channel while the page is open and unwatches it when it closes)
  with the occupants and their marks, and the participant's menu
  (`voiceMenu`) for a member with `mute-members` or `move-members`.
- `ui/src/state/group-call-grid.ts` and `views/group-call-view.ts`: the
  call itself, kind `muxvoice`: Deafen, Share screen (where the channel
  allows it), the camera (where it allows video), Raise hand on a stage
  until we are a speaker, the marks on each tile, the moderator's menu
  on the others' tiles, and "Not end-to-end encrypted" (e2ee `none`).
  The grid came from the 0.9 Matrix line (rel/0.9) without its frame
  E2EE: develop had no screen for a call held on a media server.
- `ui/src/views/rows/call-invite-row.ts`: a `call_invite` row with
  `voice` ("come to voice", XEP-0482 with `<voice/>`) shows the channel's
  address and asks it nothing until Join, which reads its #info and joins
  only a voice channel with a media server. A failed #info read is not
  asked again by a render.
- New channel (`views/mux.ts`) offers Text, Voice and Stage, the last a
  voice channel made with `voice_stage` (libtacky 1.3.0-rc9). On the
  room's page (a channel's right-click, `views/mux-channel-menus.ts`)
  who manages channels switches a voice channel's Stage, Cameras and
  Screen sharing (`Mux.setVoiceOptions`, `mux update_channel -voice_*`)
  and its chat (`voiceChatToggle`); the channel's #info is read again
  after.
- A voice channel whose #info says `chat` is a room too at its own JID
  (mux-voice-0 §12): the room's page puts its chat on the voice channel's line
  (its unread there, a chat button to open it), the chat's header has
  Join voice, the call's grid has Chat.
- A Muji call (a room's group call, not a voice channel) says
  `<Warning>` `call-large` ("A big call: sound and video may suffer")
  and a join past eight people ("The call is full").
- A server may limit the people in a call (anotherim-server: 10). A MUX
  voice channel refuses the join itself (`channel-full`, "The voice
  channel is full"; a guest gets Join voice back). A LiveKit past its own
  limit answers only HTTP 500, which libtacky tells as `<Warning>`
  `sfu-refused` with the `status` (none in a browser), so the words are a
  guess (`sfuRefusedText`: "It may be full, try again later").
- `ui/src/protocol/mock/mux-voice.ts`: Voice (pavel, mira, kalev) and
  Stage (oksana a speaker, liis's hand up) in `another`; `anotherim.backend
  .notify('mock', 'voiceMoved', {jid, to})` moves us as a moderator would,
  `voiceFull {jid, on}` makes a channel full.

The media is the platform's: the desktop and Android shells' webrtc
backend runs the LiveKit legs; the web page holds an SFU call's legs
itself (state/calls.ts) but does not capture a screen for one yet.

## Guests (a conference link in the browser)

The guests design (mux docs/guests.md G5): a browser tab with no account
that opens a join link with a token gets a join page instead of the
welcome.

- Links: MUX hands out `xmpp:ROOM?join;password=TOKEN` alone (the
  user's ruling of 2026-11-23; an older service's `landing_url` is not
  shown); the app shares it, and where guests can come also the short
  form below built from the same token (guest links, the end of this
  section). A browser tab
  registers the app as the `xmpp:` handler (`navigator.registerProtocolHandler`,
  `ui/src/state/xmpp-handler.ts`) at `/i/#%s`, so the browser hands an
  `xmpp:` link to the page encoded in the fragment. Read, for links made
  before: `#xmpp:…` (the deep link), the landing pages `/i/#xmpp:…` (or
  `/m/#xmpp:…`), and the short form `/m/ROOM/TOKEN`. The web image's nginx, `tools/serve.py` and the dev
  server send `/m/…` and `/i/…` to the root with the link in the fragment
  (the app's base is relative); `/m/TOKEN` alone names no room and lands on
  the root. `ui/src/state/guest-link.ts`.
- The page (`ui/src/views/guest.ts`, state in `ui/src/state/guest.ts`)
  shows the room from the link alone and asks nothing of its server until
  Join as guest: then it signs in anonymously on the web app's own server
  (`guestServer`: the build's `VITE_GUEST_SERVER`, `make GUEST_SERVER=`,
  else the `WEB_APPS` deployment at the page's origin, else
  the first domain of the deployment's `site.json`, else
  `DEFAULT_SERVER`), which must be the room's own (the room service's
  domain without its first label): a guest is bound to the room's own
  server (the user's ruling of 2026-11-23), and a link for another
  server's room says "This link is for another server's web app" with
  that web app's link where the app knows it, else the room's `xmpp:` link
  (`foreign`, `elsewhereLink`), nothing signed in. Then, with libtacky's
  `account add -anonymous 1 -nick N`, reads `mux preview`, and joins
  (`mux join -token -nick`), the room's first voice channel joined and its
  text channel open beside it in a shell of its own (a phone: one of the
  two under tabs). The channel has no Back, details, people, calls or
  paperclip, a member's profile has no actions, and nothing else opens in
  the channel's place. A drop waits for libtacky to bring the session back
  ("Reconnecting…"); Leave, hanging up, the session's end for good or
  closing the tab end it (`account remove`), with the room's files the
  session put in the attachment caches and the account named in front; a
  closed tab's are removed at the next start. No push is ever registered
  for a guest. Sign in and Create an account keep the link and open the
  room's card once an account connects (the sign-up on the room's server).
- `/m/TOKEN` with no room is said so ("This link has no room in it").
- Guest links (lane GL2, 2026-11-23): MUX hands out `xmpp:` links only;
  the app builds the browser link from the same token,
  `<web app>/m/ROOM/TOKEN` (`guestWebLink`). Offered only when guests can
  use it, nothing probed: the room's `guests` is 1, its service's policy
  names anonymous logins (`anonymous_users` non-empty; an operator
  without them sets it empty), and that service names the web app taking
  its guests (its policy's `web`, mux `-web`; lane GLX), on any server: the
  link is `<web>/m/ROOM/TOKEN`. The service is the account's own server's
  (`mux services`) or, for a room elsewhere, read once by `mux service
  -jid` (libtacky 1.3.0-rc1; `Mux.serviceOf`). A service that names no
  `web` (one before the option) falls back to the built-in `WEB_APPS`
  entry of its server (another.im → https://web.another.im/).
  The invite sheet then shows "Browser" | "XMPP app"; "Invite a guest…"
  (the pencil's menu, `guest-invite`, on `Mux.guestService`) makes a
  `meeting` room (`mux create -template meeting -guests 1 -join_model
  invite`: the template's own open join model lets anyone with the
  room's address in without a token, so a link's uses, expiry and
  revocation would bind no one, lane GLR on the component) and a
  personal link (`mux invite`; by default no use limit and a day, a
  guest's reload being a new anonymous JID), the meeting's own link revoked by its
  token unless no limit and the longest life were asked. The sheet
  lists live links with Revoke (`mux invites`, `revoke_invite`; a
  listed link's `counter` is the uses it has left, so the count reads
  `uses` of `uses` + `uses_left`, and `uses_left` 0 is used up); room
  settings carry "Guests can join" (`update_room -guests`). A classic
  MUC room never gets a guest link. Where a channel's guests with an
  account see the members' addresses (its #channel form's `guest-jids`,
  read from the channel's disco#info), its access sheet and its room
  settings say "Guests can see members' addresses here".
- The proof of work a guest solves before the server takes the session
  (the user's ruling of 2026-11-23; libtacky solves it inside the
  anonymous add): "Checking your browser…" with a spinner while it runs,
  Join as guest held; refused (`code` POW_REQUIRED or POW_REJECTED), one
  line, the button back.
- One line each: no SASL ANONYMOUS on the server (`conn <AuthError>`
  `code` `NO_ANONYMOUS`; the other two ways stay), unreachable, a bad or
  spent token, a full room (`service-unavailable`), a room closed to
  guests (`forbidden`).
- Mock (`ui/src/protocol/mock/guests.ts`): `standup` (a meeting),
  `quiet` (closed to guests), `packed` (full), `town@muc.noanon.example`
  (a server without ANONYMOUS), `lab@muc.slowpow.example` (the proof of
  work still solving) and `den@muc.powfail.example` (refused), each with
  the mock's `?guestserver=` naming that server (the page's own is
  another.im); `meetup@mux.example.org` (another server's meeting: its
  link is said to be that server's web app's) and `lounge@mux.example.org`
  (another server's open room that takes guests; its service,
  `mux service`, names https://web.example.org/).

## Channels with requirements

A channel's `requires` lists the features a client must have to join it.
This app knows `https://ns.another.im/megolm/0` (Megolm channels, made
from New channel where the service's disco#info and this device's Megolm
device allow it; text, voice or a stage, the service's default rotation
periods, which the channel's page shows; a Megolm channel's row is
Megolm from the start, `state/matrix.ts` `entry`). A channel with any other (`mls/1`, `mux-megolm/0`, both
parked for 1.5) is dimmed in the list and on the room's page with why
("Needs a newer app."), never joined, and its chat's composer gives way
to that line.

- `ui/src/protocol/requires.ts`: `requiresOf`, the refusals that name
  features (`missing_features`, `no_muc_face`).
- `ui/src/state/requires.ts`: `missingFeatures` and `needsAppText`.
- `ui/src/views/requires-gate.ts`: the composer's gate.
- Mock: `anotherim.backend.notify('mock', 'requires_channel', { jid,
  requires })` adds such a channel to `another`.

## Not in this beta

Feed channels are listed, greyed, as "Later". Channel order and
renames (`update_channel -position`, `-name`), subscriptions per
channel, the participant list and the catch-up summary are in the module
but not drawn yet; a channel's category and a voice channel's options
are.
