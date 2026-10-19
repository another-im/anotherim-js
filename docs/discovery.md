# Finding people and services

The user, 2026-10-19: "we should also add command to discover people in
jabber", "there should be possibility to add for example telegram contact
if the transport supports needed XEP", and "Server commands should run into
service discovery as it does similar or same thing". The client had most of
this already, but nothing in the account menu led to it, so nobody knew.
There are four screens now, all under the account menu's More ›, each
standing on its own XEP.

## Find people

More › Find people (also Contacts › Find people…). `ui/src/views/find-people-sheet.ts`
over `ui/src/state/people.ts`.

Whatever service on the account's domain answers `jabber:iq:search`
(XEP-0055) is a people directory, whatever it calls itself: ejabberd's
`vjud.<domain>`, Prosody's mod_vjud. The sheet asks it for its form and
shows the form as it came -- the directory decides the fields -- and the
people it answers with; picking one adds them as a contact, opens the chat
and asks for their presence, which is what starting a conversation with a
stranger is here. Where the domain lists no directory, one dim line says so
("another.im has no people directory.") and the other ways in lead.

Below the search, each gateway the domain lists, worded by what it offers,
in the same verbs Transports uses:

| the gateway offers | the row says | it opens |
|---|---|---|
| XEP-0055 search | Find people on Telegram… | its own form, in this sheet |
| XEP-0100 `jabber:iq:gateway`, linked | Add a contact on Telegram… | the lookup sheet |
| XEP-0100, offline to us (not linked yet) | Add a contact on Telegram…, "Link your Telegram account first" | its Link… command |
| a Matrix gateway with none of these (mod_matrix_gw) | Add a contact on Matrix… | the lookup sheet, translating the Matrix ID itself |
| ad-hoc commands only | its name | its commands |
| none of these (a SIP gateway that does not translate) | Reached by address | nothing: the row is not a button |

Then an invitation to hand over in person, and Transports.

The lookup sheet (`gateway-lookup-sheet.ts`) is XEP-0100 as written: the
gateway says what to type and why (`gateway prompt`: its prompt is the
field's label, its description the text above it), and turns what was typed
into an address (`gateway translate`). The answer is a row with two
actions, Open chat and Add to my contacts. A refusal ("No Telegram user
@nobody_here") is shown as the gateway worded it. The Telegram gateway,
tackygram, implements both sides.

The Matrix gateway is ejabberd's mod_matrix_gw, which advertises neither
commands, XEP-0055 nor XEP-0100, so its row used to say Reached by address
and lead to New chat, which asked tacky's `gateway resolve` -- it knows
nothing of Matrix -- and failed (the user, 2026-10-19: "in find people
there is a button Matrix [New chat], and [New chat] goes into normal xmpp
chat open - whats the logic"). Its addresses are fixed, though (with the
default `matrix_id_as_jid: false`), so the client translates them itself
(`translatesLocally` and `matrixResolution` in `ui/src/state/gateways.ts`),
asking the gateway nothing and whatever its presence says (a component's
presence is often none or offline):

| typed | becomes | the sheet offers |
|---|---|---|
| `@alice:matrix.org` | `alice%matrix.org@matrix.another.im`, a person | Open chat, Add to my contacts |
| `#room:matrix.org` | `#room%matrix.org@matrix.another.im`, a MUC (the gateway is a MUC service too) | Join room: a bookmark with autojoin, as Join room does, and the room opens |
| anything else | -- | "That is not a Matrix ID." |

The lookup sheet then says what to type in one line and names the field
Matrix ID. New chat does the same for a Matrix ID typed there when the
account's domain lists a Matrix gateway: it resolves at once, with no
request ("@alice:matrix.org on Matrix via matrix.another.im"), and a room
is joined rather than added, so the roster tick goes. With no Matrix
gateway listed, the ID is asked of tacky as before.

## Transports

More › Transports. `ui/src/views/transports-sheet.ts` over
`ui/src/state/transports.ts`. Every gateway the server reaches (XEP-0100
gateways found by service discovery), with its presence and the account's
link state -- Linked, Linked, locked, Not linked, Reached by address -- and
its actions: the Telegram gateway's commands (Link…, Unlock…, Lock, Unlink),
"Add a contact on Telegram…" (the XEP-0100 lookup, shown but disabled with
"Link your account first." until the account is linked), "Find people on
…" where the gateway answers XEP-0055. The Matrix gateway's card offers
"Add a contact on Matrix…" too, enabled whatever its presence, since the
client translates Matrix IDs itself (above). A gateway that offers nothing
we can act on keeps only a dim line saying it does not say how to find
people on it; it has no button, New chat… included. A sentence under the
heading says what the screen is. The server's
own card keeps its identities and features and leads with "Look inside…"
into Service discovery, where its commands now live; a People row under it
offers "Find people on <domain>…" for every non-gateway service answering
XEP-0055, or says in one line that the server has no people directory.

## Service discovery

More › Service discovery. `ui/src/views/sheets/disco-browser.ts`. XEP-0030
as a browser: the server's identities, features and items, then whatever
item is tapped, a level down at a time. The server's ad-hoc commands
(XEP-0050) live here, as do any item's; "Server commands" used to be its own
entry in More and is not any more.

## Connection info

More › Connection info. `ui/src/views/sheets/server-info.ts`. What the
server offers this connection, read once: the transport, TLS, SASL and
stream management, the server's software and identities, a checklist of the
XEPs a client cares about, HTTP upload, push, the server's contact
addresses (XEP-0157) and what we advertise ourselves.

## another.im and a directory

another.im runs no directory today: ejabberd's mod_vcard has `search:
false`, so Find people there shows the gateways and the invitation only.
Turning it on (`mod_vcard: search: true`) makes ejabberd host
`vjud.<domain>`, which answers XEP-0055 with a form of vCard fields (user,
full name, nickname, email and so on); the client would then show that
form at the top of Find people with no change. Only accounts that publish a
vCard are found, and ejabberd's `allow_return_all` and `matches` options
decide whether an empty search lists everyone and how many come back.
