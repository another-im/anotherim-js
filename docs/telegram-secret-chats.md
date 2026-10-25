# Telegram secret chats

A Telegram secret chat is Telegram's own end-to-end encrypted chat with a
Telegram contact, reached through the server's Telegram gateway. The key is
agreed and kept on one device of the user's (Telegram's rule: one device
owns a chat); the gateway passes on ciphertext it cannot read. libtacky does
the protocol and the crypto (its `mtproto` module, wire namespace
`urn:tacky:mtproto-e2e:0`); this client draws it. The design, with the
security analysis, is the workspace's `mtproto-e2e-design.md` (§5 is this
client's part).

Only the desktop and Android apps have it: the browser build's store lives
in memory, and a secret chat's key and counters must outlive a reload.

## What the user sees

- **Starting one.** "Start Telegram secret chat" on a Telegram contact's
  page (More) and on their chat's header and row menus, only where the
  contact's gateway relays secret chats (`ChatEntry.mtproto_capable`).
  The new chat opens at once, waiting for the contact to accept.
- **The row.** A chat-list row of its own beside the contact's
  (`kind` `mtproto`, its JID `<peer>@<gateway>/e2e-<chat id>`), with the
  contact's name and picture and a padlock with a paper plane after the
  name: grey while asked or offered, green when ready, the name struck
  once ended. Where it has no message yet, its state stands in the
  preview. An offer from the contact carries Accept and Decline under the
  row; the chat's own composer offers the same.
- **The bar.** Under the chat's header: "Telegram secret chat" and where
  it stands; while ready, the self-destruct timer (Telegram's choices: off,
  5, 10 and 30 seconds, a minute, an hour, a day, a week; a message goes on
  both sides that long after it is read, its bubble counting down) and the
  encryption key.
- **The key.** Telegram Android's Encryption key screen: the 12 x 12
  identicon in its four blues, drawn here from the key hash libtacky gives
  (two bits a cell, each byte read from its low bits up), the first 32
  bytes in hex and the five emoji, with Telegram's words. Nothing to
  toggle: Telegram keeps no trust state.
- **Messages.** Text, replies, files, stickers and GIFs both ways, and
  typing both ways (ours said again every five seconds while typing goes
  on, Telegram letting it lapse; theirs shown for six seconds after each
  word of it). Edit, reactions and forwarding in or out are not offered,
  and the keys that would do them (Up to edit, a reaction chip) say why in
  one line. Delete deletes on both sides.
- **The menus.** Encryption key, the timer, Clear history (both sides),
  End secret chat (the history stays here) and Delete secret chat (gone on
  both sides).
- **Another device's chats.** The contact's page lists the secret chats
  another device of the user's owns ("Telegram secret chat on phone").
- **The nudge.** While the owning device is closed the gateway sends one
  plain message, which libtacky turns into `mtproto <Nudge>`: the notice
  says "New message in your Telegram secret chat with {name}", never more.

## Where it is

| file | what |
|---|---|
| `ui/src/state/mtproto.ts` | the controller: each chat's state, timer and owner, the other devices' chats, the actions, the identicon's cells, the words |
| `ui/src/views/e2e-bar.ts` | the bar, the composer's stand-in for an offer, a request or an ended chat, the menu entries |
| `ui/src/views/e2e-key-sheet.ts` | the key sheet (`mtproto-key`) |
| `ui/src/views/chat-list.ts`, `chat-view.ts`, `message-row.ts`, `chat-actions.ts`, `chat-picker.ts` | the row, the header, the refusals, the GIF, moving stickers and the timer in the bubble |
| `ui/src/state/typing.ts`, `notifications.ts` | typing's pulse and repeat, the nudge |
| `ui/src/protocol/mock/mtproto.ts` | the mock: a ready chat with Mari Kask, her contact capable; `mock mtprotoOffer`, `mtprotoTyping`, `mtprotoNudge` |
| `ui/test/mtproto.test.ts` | the tests |

## The wire it relies on

The `mtproto` module of the design's §3.3 (`start`, `accept`, `decline`,
`end`, `forget`, `clear_history`, `set_ttl`, `state`, `fingerprint`,
`chats`; `<Request>`, `<State>`, `<Typing>`, `<Nudge>`, `<Screenshot>`,
`<Error>`), and beside it, until libtacky's schema says otherwise:

- typing out is `message chat_state` on the chat's JID, `composing` for
  typing and anything else for stopped;
- `Message.ttl` (seconds) on a secret chat's row, and `Message.expires_at`
  once its timer runs, the row leaving as `message <Removed>`;
- `Attachment.kind` `animation` for a GIF;
- a sticker is `stickers send` with the chat's JID, and arrives as any
  sticker row (`Message.sticker`), a video one (`video/webm`) played, an
  animated one (`application/x-tgsticker`) shown as its emoji.

`ui/src/protocol/generated/api.ts` carries the module as libtacky's
generator writes it; until libtacky's schema has it, it was generated from
develop's schema with these additions by the generator itself
(`tools/api/api.py gen --ts`), so the next regeneration from the real schema
replaces it whole.
