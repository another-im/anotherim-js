# Finding people and services

The user, 2026-10-19: "we should also add command to discover people in
jabber", "there should be possibility to add for example telegram contact
if the transport supports needed XEP", and "Server commands should run into
service discovery as it does similar or same thing". The client had most of
this already, but nothing in the account menu led to it, so nobody knew.

The user, 2026-10-21, a second pass: "we should think how to unite the
Find people and Transports.. because we can find people using XMPP XEPs
and can (try) to find people in transports", "Service discovery is more
like 'Advanced' feature, like XML console and Connection info. but Find
people should be light and easy". There are three screens, all under the
account menu's More ›: Find people, then Connection info, XML console and
Service discovery together.

## Find people

More › Find people (also Contacts › Find people…). `ui/src/views/find-people-sheet.ts`
over `PeopleFinder` in `ui/src/state/people.ts`. One field, "Name, address
or @username", and Search; under it a section for each way of finding
someone, each saying in one line what it takes while it has nothing to show.

| section | when | what the text becomes |
|---|---|---|
| (a row on top) | the text is an XMPP address | a row at once, before Search: Open chat, Add |
| On another.im | a service on the domain answers `jabber:iq:search` (XEP-0055) and is no gateway | the directory's form, the text in its name field (`nameField`: fn, name, nick, username, user… else its first text field) with a `*` after it, unless typed or the text is an address or an @username, so it matches the start of a name; the people it answers |
| Telegram | a gateway of kind `telegram` | linked: the @username (or a user id) through `gateway translate` (XEP-0100) and the gateway's own XEP-0055 search where it has one, each JID once; not linked: one button, Link Telegram account |
| Matrix | a gateway of kind `matrix` | a Matrix ID translated here (`matrixResolution`), as typed, nothing asked: Open chat and Add, or Join room for `#room:server` |
| Telephone | a gateway of kind `sip` | a phone number through `gateway translate`, where it translates |
| any other gateway | as its identity names it | the text through its translation or search, where it has one; else "Reached by address at <jid>." |

A gateway is asked only text that fits it (`fits`): an @username or an id
on Telegram, a phone number on the telephone, never an XMPP address or a
Matrix ID elsewhere. "Not linked" is the gateway offline to us with commands
to link (`needsLink`): tackygram sends unavailable until a Telegram account
is linked and a plain available presence once it is. Link Telegram account
opens the gateway's own `register` command (XEP-0050, "Link Telegram
account" in tackygram: a passphrase, then the QR code or the phone number,
whatever the gateway asks) in the command sheet over Find people; when the
gateway's presence moves, the text searched is asked of it again, so the
section fills once the linking is done. A locked session (the status says
`locked`) gets an Unlock button over its results.

Each network's header has a "…": the gateway's commands as it names them
(Unlink in red), then Look inside…, Service discovery on the gateway, where
its items are (the Telegram gateway lists your chats). That is all of what
the Transports screen had; it is gone, and the `transports` build module
(MODULES) now drops the network sections from Find people.

## Service discovery

More › Service discovery. `ui/src/views/sheets/disco-browser.ts`. XEP-0030
as a browser. On top, the address queried in a field (with a node field
beside it): the server at first, an item's JID once it is tapped; Go asks
whatever was typed, and a bad address, or one where neither `disco info`
nor `disco items` answers, says so in one line with the level shown
staying. Then, on the server's level, its Services, each by what it is in
words (Group chats, People directory, File upload, Telegram transport) over
its address -- Items, by the names they were listed by, deeper down -- each a
level down; the Commands (XEP-0050) of whatever advertises them; and last
the Identity in words beside its raw category/type, with the features
folded under "Features (n)". No namespace shows until that is unfolded:
Connection info reads the server's into words.

## Connection info

More › Connection info. `ui/src/views/sheets/server-info.ts`. What the
server offers this connection, read once: the transport, TLS, SASL and
stream management, the server's software and identities, a checklist of the
XEPs a client cares about, HTTP upload, push, the server's contact
addresses (XEP-0157) and what we advertise ourselves.

## another.im and a directory

another.im runs no directory today: ejabberd's mod_vcard has `search:
false`, so Find people there shows the network sections only.
Turning it on (`mod_vcard: search: true`) makes ejabberd host
`vjud.<domain>`, which answers XEP-0055 with a form of vCard fields (user,
full name, nickname, email and so on); the client would then search it as
the "On another.im" section with no change, the text going into its full
name field with a `*` after it, so the search matches the start of a name.
Only accounts that publish a vCard are found, and ejabberd's
`allow_return_all` and `matches` options decide whether an empty search lists everyone and how many come back.
