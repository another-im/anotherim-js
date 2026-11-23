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

## MLS channels

A text channel may be an MLS channel (`https://ns.another.im/mls/1`, the
MUC2 design §9 and docs/mls-addendum.md of the muc2 tree): no MUC face,
its messages one MLS group's, joined by external commit.

- `ui/src/protocol/mls-channel.ts`: the one file naming libtacky's MLS
  channel API (`MLS_API`: verbs, the status event, the chat row's
  `muc2_mls`, the `mls_channel` notice rows), so a rename there is the
  whole switch.
- `ui/src/state/mls-channels.ts`: the `MlsChannels` feature: whether the
  build carries MLS, each channel's state and devices, join (a lost
  epoch race, `conflict`, tried again three times without a word),
  leave, turn on, report an unvouched device, the owner's
  `history_from_members`, a voice channel's frame keys (`voice_keys`, a
  placeholder until MLS-API.md names the voice-key status). A voice
  channel whose `requires` names mls/1 is end-to-end encrypted (e2ee
  `mls`, muc2-mls-1 §12): the call says "Waiting for keys…" until its
  keys came, then "End-to-end encrypted"; any other stays "Not
  end-to-end encrypted".
- `ui/src/views/mls-channel.ts`: the header's padlock, the `mls-channel`
  sheet (state, history rule, devices by person with OMEMO trust and
  Verify…), the composer's gate (joining, no MLS in this build, removed,
  left, failed, an unvouched device), the details row, the notices'
  words, the list's glyph.
- `ui/src/protocol/mock/mls.ts`: `anotherim.backend.notify('mock',
  'mls_channel', { state })` puts `another.core` in the list in that
  state (ready, joining, compromised, removed, left, failed).

## Not in this beta

Feed channels are listed, greyed, as "Later". Channel order and
renames (`update_channel`), subscriptions per channel, the participant
list and the catch-up summary are in the module but not drawn yet.
