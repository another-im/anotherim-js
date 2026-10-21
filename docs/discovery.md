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
people should be light and easy".

The user, 2026-10-21, a third pass: "find people is queuing only ejabberd
(vcards?). and about transports add contacts - we should do it in 'Add new
contact' procedure", and "imagine this is Estonian state messenger. I am
Toomas Akkerman and my friend is Riho Moisaar. I am queuing his name or his
number or his isikukood and the server returns a contact." So Find people
is the people directory alone, in the account menu beside Contacts; adding
someone on another network is Add contact's; linking a network is External
networks', under More › with Connection info, XML console and Service
discovery.

## Find people

Account menu › Find people. `ui/src/views/find-people-sheet.ts` over
`PeopleFinder` in `ui/src/state/people.ts`. One line saying what it
searches ("People on <domain> who chose to be listed: search by name, phone
number or personal code."), one field and Search, and whom the directory
answered, a row each with Open chat and Add. The directory is a service the
domain lists that answers `jabber:iq:search` (XEP-0055) and is no gateway:
the another.im directory at `people.<domain>` (identity directory/user), or
ejabberd's vjud. With none, the sheet says "This server has no people
directory." and nothing else.

The text goes into one field of the directory's form by its shape
(`queryShape`): exactly 11 digits is a personal code (`code`, the Estonian
isikukood), 7 to 15 digits with an optional leading + is a phone number
(`phone`, sent as digits with the + kept), anything else a name (`name`).
A form with none of those fields (vjud: user, fn, given, family…) gets the
text in its name field (`nameField`) with a `*` after it, as before.

## Add contact

New chat › Contacts › Add contact…. `ui/src/views/add-contact-sheet.ts`
over `ContactAdder` in `ui/src/state/add-contact.ts`. One field, "Address,
@username or phone number", a line under it naming what the server
reaches (its own addresses; Telegram @username only while the Telegram
gateway is linked; Matrix ID; phone, by the telephone gateway's name), and
what the text resolves to as it is typed, a row each with Add: an XMPP
address at once; a Matrix ID as mod_matrix_gw writes it; a Telegram
@username or id through `gateway translate` (XEP-0100) on the linked
gateway, after a short pause; a phone number through the telephone
gateway's translation. While Telegram is not linked it is not named and an
@username resolves to nothing.

## A network's tab in New chat

New chat (`ui/src/views/chat-picker.ts`, `ui/src/state/gateway-tab.ts`)
adds a tab after Rooms for each gateway the account is linked to (it has
commands, is not waiting to be linked and is not offline to us), titled by
its disco identity's name, else its domain's first label capitalised. On
it: the gateway's `<desc/>` in one line and its `<prompt/>` as the search
field's placeholder, both from one `gateway prompt` (jabber:iq:gateway get)
per gateway per session; the chats and contacts on the gateway's domain,
filtered by the text; and, when the text matches none of them, the text
sent as `gateway translate` (jabber:iq:gateway set) after a short pause, the
answer's JID a row named as typed, or the gateway's refusal in one line.
Start chat on that row opens the chat and adds nothing.

## External networks

More › External networks. `ui/src/views/networks-sheet.ts`. A row per
gateway the domain lists, with its icon and name and how it stands: "Not
linked" with Link…, which runs the gateway's `register` command (XEP-0050:
a passphrase, then the QR code or the phone, whatever it asks) in the
command sheet over this one; linked, with the gateway's status text and
Unlink… (`unregister`); "Through your server" for a gateway with no
commands (mod_matrix_gw, the telephone). Its other commands (Unlock,
Lock) and Look inside… (Service discovery on the gateway) are behind the
row's "…". The `transports` build module (MODULES) drops the item and the
networks from Add contact.

## Being listed

My profile, under the name: Phone number and Personal code (both
optional) and "Listed in the people directory", off by default
(`ui/src/state/directory-listing.ts`). On runs the directory's `list`
command (XEP-0050, a form of name, phone and code), off its `unlist`: the
wire has no call for an IQ of the host's own, so the commands stand in for
the `urn:another-im:directory:0` listing IQs. The switch moves when the
directory has answered. The phone and code are kept in the listing and in
the app's settings, never in the vCard.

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

another.im's directory is `people.<domain>`, a component beside ejabberd
(anotherim-server): only accounts that turned on "Listed in the people
directory" are found, by name, phone number or personal code. A server with
ejabberd's `mod_vcard: search: true` instead hosts `vjud.<domain>`, which
Find people searches the old way, the text in its full name field with a
`*` after it.
