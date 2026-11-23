# Rooms with channels (MUC2)

A MUC2 room (the MUC2 design, `https://ns.another.im/muc2/0`) is a place
with members, hats and channels. Its JID is also its first text channel,
the lobby; every other text channel is an ordinary XEP-0045 room. The app
talks to it through libtacky's `muc2` module (membership, the room's
facts, channels, permissions, invites) and keeps using the `muc` module
and the bookmarks for each channel's chat.

## Where it lives

- `ui/src/protocol/muc2.ts`: the types of the `muc2` answers the page
  reads, the channel presets over overwrites, the chat list's grouping
  (`groupRooms`) and the invite-link parser.
- `ui/src/state/muc2.ts`: the `Muc2` feature: services, a room's facts,
  its channels, our permissions, and the verbs. Membership is whether the
  room tells us our permissions; a knock room's `registration-required`
  answer is "Request sent", not a failure.
- `ui/src/views/muc2.ts`: the sheets (`muc2-room`, `muc2-settings`,
  `muc2-channel-new`, `muc2-access`, `muc2-create`, `muc2-invite`,
  `muc2-join`), the pencil menu's two entries, the read-only composer gate
  of a channel without `send`, and the room card on a channel's details.
- `ui/src/views/chat-list.ts`: a room's head row over its channels,
  folded per room on this device; a search lists the channels flat.
- `ui/src/views/app-shell.ts`: an `xmpp:ROOM?join;password=TOKEN` deep
  link whose token the room previews opens the `muc2-join` card instead
  of the plain join question.
- `ui/src/protocol/mock/muc2.ts`: the dev server's MUC2 service
  `muc2.another.im` with an open room (`another`, five channels: three
  text, Voice and Stage), a knock
  room (`tcl9`) and an invite-only one (`pond`, link token
  `Zk3vQm9xT1bR4yW8nA2cEg`). `anotherim.backend.notify('mock',
  'muc2_room', {})` makes the account owner of `another` with its text
  channels in the list.

## Flows

- Join by link: `muc2 preview` reads the card; Join sends `muc2 join
  -token`, then the lobby (and a channel the token was scoped to) is
  joined through its bookmark, without the token.
- Join from the listing: `muc2 rooms` per service, the room page, Join or
  Ask to join (`muc2 join` without a token).
- New room: `muc2 create` on a service that lets the account create; its
  lobby is joined and the room page opens.
- Channel presets (`muc2 overwrites` / `set_overwrites`): open (no
  overwrites), announcements (everyone may not send, moderators may),
  one hat (everyone may not view, the hat may view and send), private
  (everyone may not view, admins may). Anything else reads "Custom" and
  is only replaced when a preset is picked.

## Voice channels

A channel of kind `voice` (the MUC2 design §7, the service's
`muc2-voice-0`) is a standing call on the room's LiveKit. The app talks
to it through libtacky's `muc2voice` module and its `groupcall` route:

- `ui/src/state/muc2-voice.ts`: the `Muc2Voice` feature: the channel's
  #info form (`muc2voice channel`: transport, max, video, screen, stage,
  e2ee), who is in the call (`muc2voice watch`, then every groupcall
  `<State>` of kind `muc2voice`, our own row from its `voice`), join
  (`groupcall join -jid CHANNEL`), deafen, hand, a moderator's
  `moderate`, `<Moved>` and the voice `<Warning>` codes said in words.
- `ui/src/views/muc2-voice.ts`: the room page's voice row (it watches
  its channel while the page is open and unwatches it when it closes)
  with the occupants and their marks, and the participant's menu
  (`voiceMenu`) for a member with `mute-members` or `move-members`.
- `ui/src/state/group-call-grid.ts` and `views/group-call-view.ts`: the
  call itself, kind `muc2voice`: Deafen, Share screen (where the channel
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
- `ui/src/protocol/mock/muc2-voice.ts`: Voice (pavel, mira, kalev) and
  Stage (oksana a speaker, liis's hand up) in `another`; `anotherim.backend
  .notify('mock', 'voiceMoved', {jid, to})` moves us as a moderator would.

The media is the platform's: the desktop and Android shells' webrtc
backend runs the LiveKit legs; the web page holds an SFU call's legs
itself (state/calls.ts) but does not capture a screen for one yet.

## Guests (a conference link in the browser)

The guests design (muc2 docs/guests.md G5): a browser tab with no account
that opens a join link with a token gets a join page instead of the
welcome.

- Links: `#xmpp:ROOM?join;password=TOKEN` (the deep link), the
  component's landing page `/i/#xmpp:…` (or `/m/#xmpp:…`), and the short
  form `/m/ROOM/TOKEN`. The web image's nginx, `tools/serve.py` and the dev
  server send `/m/…` and `/i/…` to the root with the link in the fragment
  (the app's base is relative); `/m/TOKEN` alone names no room and lands on
  the root. `ui/src/state/guest-link.ts`.
- The page (`ui/src/views/guest.ts`, state in `ui/src/state/guest.ts`)
  shows the room from the link alone and asks nothing of its server until
  Join as guest: then it signs in anonymously on the room's own server
  (the room service's domain without its first label) with libtacky's
  `account add -anonymous 1 -nick N`, reads `muc2 preview`, and joins
  (`muc2 join -token -nick`), the room's first voice channel joined and its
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
  work still solving) and `den@muc.powfail.example` (refused).

## Not in this beta

Feed channels are listed, greyed, as "Later". Channel order and
renames (`update_channel`), subscriptions per channel, the participant
list and the catch-up summary are in the module but not drawn yet.
