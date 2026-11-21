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
  `muc2.another.im` with an open room (`another`, four channels), a knock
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

## Not in this beta

Voice and feed channels are listed, greyed, as "Later". Channel order and
renames (`update_channel`), subscriptions per channel, the participant
list and the catch-up summary are in the module but not drawn yet.
