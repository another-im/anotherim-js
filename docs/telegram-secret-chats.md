# Telegram secret chats

A Telegram secret chat is Telegram's own end-to-end encrypted chat with a
Telegram contact, reached through the server's Telegram gateway. The key is
agreed and kept on one device of the user's (Telegram's rule: one device
owns a chat); the gateway passes on ciphertext it cannot read. libtacky does
the protocol and the crypto (its `mtproto` module, wire namespace
`https://ns.another.im/mtproto/1`, before 1.3.0 `mtproto-e2e/0`); this client draws it. The design, with the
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
  (`kind` `mtproto`, its JID `<peer>+e2e-<chat id>@<gateway>` (a bare JID of its own, libtacky's mtproto/1)), with the
  contact's name and picture and a padlock with a paper plane after the
  name: grey while asked or offered, green when ready, the name struck
  once ended. Where it has no message yet, its state stands in the
  preview. An offer from the contact carries Accept and Decline under the
  row; the chat's own composer offers the same.
- **The bar.** Under the chat's header: "Telegram secret chat" and where
  it stands; while ready, the self-destruct timer (Telegram's choices: off,
  5, 10 and 30 seconds, a minute, an hour, a day, a week; that long after a
  message is read the other side deletes it and here it reads "Message
  retracted", its bubble counting down until then) and the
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
  one line. Delete deletes it on the other side; here it reads "Message
  retracted", what it said kept in its edit history, as in every chat.
- **The menus.** Encryption key, the timer, Clear history (deleted on the
  other side; here the messages leave the chat and are kept on this
  device), End secret chat (the history stays) and Delete secret chat
  (ended, its history deleted on the other side and cleared here as Clear
  history does).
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
`<Error>`), and beside it in libtacky's schema (since 1.1.3):

- typing out is `message chat_state` on the chat's JID, `composing` for
  typing and anything else for stopped;
- `Message.ttl` (seconds) on a secret chat's row, and `Message.expires_at`
  once its timer runs, the row then retracted (`message <Retracted>`, its
  history kept): libtacky deletes no message;
- `Attachment.kind` `animation` for a GIF;
- a sticker is `stickers send` with the chat's JID, and arrives as any
  sticker row (`Message.sticker`), a video one (`video/webm`) played, an
  animated one (`application/x-tgsticker`) shown as its emoji.
- a file's url is `mtproto:<id>/<chat tag>/<name>` (since 1.1.3;
  `mtproto:<id>/<name>` before, still read): never fetched by itself, a
  row waits for a tap, then `file download` has the gateway hand the
  ciphertext over and `file read` gives the bytes, since libtacky keeps
  the file sealed at rest and the download answers no path
  (`state/attachments.ts`, `#fetchMtproto`); a file already on the device
  is drawn from `file read` at once.

`ui/src/protocol/generated/api.ts` is generated from the libtacky
submodule's schema (`tools/api/api.py gen --ts`).
