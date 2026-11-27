# Rooms with channels (MUX)

A MUX room (the MUX design, `https://ns.another.im/mux/0`) is a place
with members, hats and channels. Its JID is also its first text channel,
the lobby; every other text channel is an ordinary XEP-0045 room. The app
talks to it through libtacky's `mux` module (membership, the room's
facts, channels, permissions, invites) and keeps using the `muc` module
and the bookmarks for each channel's chat.

## Where it lives

- `ui/src/protocol/mux.ts`: the types of the `mux` answers the page
  reads, the channel presets over overwrites, the chat list's nested and room-workspace
  rows (`nestRooms`, `roomWorkspaceRows`) and the invite-link parser.
- `ui/src/state/mux.ts`: the `Mux` feature: services, a room's facts,
  its channels, our permissions, and the verbs. Membership is whether the
  room tells us our permissions; a knock room's `registration-required`
  answer is "Request sent", not a failure.
- `ui/src/views/mux.ts`: the sheets (`mux-room`, `mux-settings`,
  `mux-channel-new`, `mux-access`, `mux-create`, `mux-invite`,
  `mux-join`), the pencil menu's two entries, the read-only composer gate
  of a channel without `send`, and the room card on a channel's details.
- `ui/src/views/chat-list.ts`, two ways (the user's ruling of
  2026-11-27, over the flat rows of 2026-11-23): in Chats and any
  workspace not made for one room, a room is nested -- one row, its lobby
  under the room's name and picture, folded by default (the fold beside
  it, kept per device in `aim.mux.open`); folded, the unread, mentions and
  newest message of its channels roll up onto it (a muted channel's unread
  do not); unfolded, its channels follow it set in, in the room's order,
  the ones not joined dimmed (not in a workspace the user made). In a
  room's own workspace ("Mattermost mode") nothing nests: the lobby, then
  every channel as a row of its own by its name, the ones not joined
  dimmed (a press joins). A new room joins the text channels it was made
  with. A channel the
  user shows ("Show in chat list" in its menu on the room page) is a row
  of its own, "Channel · Room"; a voice one follows the room's row and a
  press joins its call. The choice is kept in the room's bookmark
  (libtacky `bookmarks set_listed`, `Bookmark.listed`,
  `https://ns.another.im/chatlist-channels/0`), so every device lists the
  same; showing a text channel joins it. A pinned channel keeps its own
  row; a search lists every channel it finds. A channel's title opens
  the room page.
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
- Join from the listing: `mux rooms` per service, the room page, Join or
  Ask to join (`mux join` without a token).
- New room: `mux create` on a service that lets the account create; its
  lobby is joined and the room page opens.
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
- `ui/src/views/mux-voice.ts`: the room page's voice row (it watches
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
- `ui/src/protocol/mock/mux-voice.ts`: Voice (pavel, mira, kalev) and
  Stage (oksana a speaker, liis's hand up) in `another`; `anotherim.backend
  .notify('mock', 'voiceMoved', {jid, to})` moves us as a moderator would.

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
  MUC room never gets a guest link.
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

## MLS channels

A text channel may be an MLS channel (`https://ns.another.im/mls/1`, the
MUX design §9 and docs/mls-addendum.md of the mux tree): no MUC face,
its messages one MLS group's, joined by external commit.

- `ui/src/protocol/mls-channel.ts`: the one file naming libtacky's MLS
  channel API (`MLS_API`: verbs, the status event, the chat row's
  `mux_mls`, the `mls_channel` notice rows), so a rename there is the
  whole switch.
- `ui/src/state/mls-channels.ts`: the `MlsChannels` feature: whether the
  build carries MLS, each channel's state and devices, join (a lost
  epoch race, `conflict`, tried again three times without a word),
  leave, turn on, report an unvouched device, the owner's
  `history_from_members`, a voice channel's frame keys (`voice_keys`,
  asked again at each groupcall `<State>`). A voice
  channel whose `requires` names mls/1 is end-to-end encrypted (e2ee
  `mls`, mux-mls-1 §12): the call says "Waiting for keys…" until its
  keys came, then "End-to-end encrypted"; any other stays "Not
  end-to-end encrypted".
- `ui/src/views/mls-channel.ts`: the header's padlock, the `mls-channel`
  sheet (state, history rule, devices by person with OMEMO trust and
  Verify…), the composer's gate (joining, no MLS in this build, removed,
  left, failed with Try again, an unvouched device with Review devices…),
  the details row, the notices' words, the list's and the room page's
  glyph. `verifying` (a key fetch libtacky retries for minutes) is never
  timed out nor an error: the composer stays with a quiet "Checking
  devices…" over it (`mlsComposerNote`), sends wait in libtacky. A room's
  MLS channels join at the service's rate one after another, so each one
  shows its own state (`channelView`), never one spinner for the room;
  `compromised` is the state alone (`unvouched` may lag a few seconds).
- `ui/src/protocol/mock/mls.ts`: `anotherim.backend.notify('mock',
  'mls_channel', { state })` puts `another.core` in the list in that
  state (ready, joining, verifying, compromised, removed, left, failed);
  `paced: true` adds `another.ops` (verifying) and `another.keys`
  (joining).

## Megolm channels

A text channel may instead be a Megolm channel
(`https://ns.another.im/mux-megolm/0`, libtacky 1.3.0-rc7): a Matrix room
the MUX service makes on the account's own gateway, so Matrix users can
join it too. libtacky joins that room by itself once the MUX room lists
the channel; the channel's chat is the room's (`matrix_jid`), an
ordinary encrypted Matrix chat: devices, emoji verification, the
encryption sheet. Nothing of it is sent at the channel's own address.

- `ui/src/protocol/mux-megolm.ts`: the one file naming libtacky's side:
  the channel's `megolm`, `matrix_jid`, `matrix_room`, `matrix_alias`,
  the row's `mux_megolm` and `mux_channel`, the verbs `megolm_invite`,
  `megolm_remove`, `megolm_members`. Typed here until the libtacky pin
  carries them. `channelOfRow` is the channel a row stands for: the list
  places a Megolm row where its channel stands in the room.
- `ui/src/state/megolm-channels.ts`: offered at creation only when the
  service's disco#info has the feature and this device a Matrix device
  (`matrix own_keys` names a device; the web build has one too, its
  worker linking tacky::olm); a listed channel this device cannot use says "Needs
  Matrix encryption." or, for a room on another Matrix server, "Its
  Matrix room is on another server." (`mlsChannels.missing` asks it).
- `ui/src/views/mux-megolm.ts`: the Matrix guests sheet (an MXID field
  checked before it is sent, the guests with Remove by the `kick`
  permission), "Invite Matrix user…" and "Matrix guests…" in the
  channel's menu, the chat's menu and the lobby's Members panel.
- New channel's Encryption: None, MLS, Matrix, each where it works.
- `ui/src/protocol/mock/mux-megolm.ts`: `anotherim.backend.notify('mock',
  'megolm', { gateway, device, channel, elsewhere })`.
- Web: files into an encrypted Matrix chat (a Megolm channel's too) are
  not sent yet. The matrix module uploads its ciphertext through
  libtacky's transfer backend, and the worker has none (`-transfer
  memory`); text, keys and verification work.

## Not in this beta

Feed channels are listed, greyed, as "Later". Channel order and
renames (`update_channel`), subscriptions per channel, the participant
list and the catch-up summary are in the module but not drawn yet.
