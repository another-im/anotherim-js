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
someone on another network is Add contact's; linking a network was External
networks', under More › with Connection info, XML console and Service
discovery, until the sixth pass folded it into Service discovery.

The user, 2026-10-22, a fourth pass: '"Find people" should be greyed
out/disabled if server not support it', and "contacts should be separate
thing and should be called from main menu -- that way it will have "Add
contact", move "Find people" here (if server supports), add "Manage
roster" - and XMPP bookmarks go here ... and in new chat we just fast
search in contacts bookmarks etc." So the account menu's Contacts opens
one Contacts window, which holds every way to someone new; New chat is one
search over the contacts and the rooms.

The user, 2026-10-25, a fifth pass: "too many buttons; not obvious how to
do; I guess we can merge the 'Contacts & Bookmarks' with 'Roster', and
'Find on telegram' is sick - remove it, possibility to add telegram contact
by @username should present in 'Add contact'", and "in single Contacts
window there should be contacts and bookmarks, and be technically roster -
we should have groups here and can multi select and move/delete for
example." So the roster and the bookmarks are one list, managed in place.

The user, 2026-10-25, a sixth pass: "Service discovery and External
networks. I guess we merge these two as a 'Gateways to external networks'
section in the Service discovery menu. All should be within standard XMPP.
In Service discovery, 'Identity' should be very short and should be on top
of service discovery result, just after XMPP URI and Node", "'Useful'
services (which is Group chats, Telegram transport etc) should be at
first. 'Commands' should be button in the popup window - just like in
Contacts." So External networks is a section of Service discovery, and the
commands sit behind a button in its bottom bar.

## Contacts

Account menu › Contacts. `ui/src/views/contacts-sheet.ts`. For the account
in front: a search field, filtering the contacts and the rooms by name or
address (a group it found no one in is hidden), then the list; and the
bar along the bottom, with the two ways in on its left in every mode --
Add contact… and Find people… (greyed where the domain lists no people
directory, `directories` in `ui/src/state/people.ts`, and while that is not
known; it stays focusable, "This server has no people directory." is its
hover text and description and a tap shows it in a toast) -- and Select on
its right. At phone width the two ways in are their glyphs, so the bar
stays one row.

The list is the roster by group, then No group (Contacts while there are
no groups), then Rooms, the account's bookmarks (`bookmarks get`,
`ui/src/state/bookmarks.ts`). Each heading folds its rows away on a tap and
counts them. A contact in two groups is under each. A contact's row has
its picture with the presence dot, the name and the address, and its
subscription in a word where it is not both ways ("Sees you", "You see
them", "Not subscribed", with ", asked" while a request is out); a tap opens
the chat, and "…" (or a right-click) holds Open chat, Start call (when
they can take one), Details…, Groups… (the groups ticked where they are in
one, then New group…), Rename…, the subscription's verbs that apply (Ask
for presence, Approve, Stop sharing presence, Stop receiving presence) and
Remove…. A group's "…" renames or deletes it (its contacts stay, without
it). A room's row says where its join stands; a tap opens it (joined
first, autojoin on, when we are not in it), and "…" holds Open chat, Join
automatically (a tick), Edit bookmark… and Remove bookmark…; the Rooms
heading's "…" holds Add bookmark….

Groups are changed with `roster item` and the contact's whole list of
groups. `roster item` reports nothing back, so a change the roster push
does not show within eight seconds is said to be refused, in one line over
the list.

Select starts a selection (the user, 2026-10-25: "The selectors should be
visible only after Select press"): every row gets a round check in place
of its "…", a tap on a row ticks it, a contact in two groups ticked once.
Each section's heading says on its right how many of its rows are ticked
and has a check of its own after that, in the column of the rows' checks,
that ticks every row of the section the search shows (or, all of them
ticked, lets them go); the headings' "…" give way to them. The bar's right
is Cancel and Actions: for the contacts the
subscription's verbs that apply to any of them, Move to group… and Add to
group… (the groups, then New group…), Remove from group, Delete from roster
and Unsubscribe and delete (one question naming the count); for the rooms
Remove bookmarks… (one question naming the count). Esc or the Android back
gesture leave the selection before the sheet.

The bookmark editor is a page inside the same sheet (the user, 2026-10-22:
"they should be like a internal menu"): its heading, a back arrow before
it, and Esc or the back gesture go back to the list before they close the
sheet (`ui/src/views/contacts-nav.ts`). It takes the room's address (fixed
once it is a bookmark), the name, the nick, a password and Join
automatically: Save is `bookmarks item` (`nick` first for a new nick in a
room we are in, `leave` when automatic joining is turned off); Remove asks,
then `bookmarks remove`. The editor shows no notification setting or pin:
a room's notifications (Mute…, Mentions only, Every message) and its pin
are the app's own, mirrored into the bookmark as XEP-0492 and XEP-0469
for other clients, and taken back when another client changes them
(`ui/src/state/room-mirror.ts`; the user, 2026-10-25, reversing
2026-10-22's ruling that left them alone).

## New chat

The account in front's alone, no account row and no tabs
(`ui/src/views/chat-picker.ts`): one search over Contacts (the roster, by
name), Rooms (the bookmarks, and any room the list holds besides) and Other
chats (conversations with someone in neither), and the address row "Start
a chat with …" with its resolver as before. Forward and Share keep their
account row.

## Find people

Contacts › Find people…, and the pencil's menu, both greyed out
without a directory. `ui/src/views/find-people-sheet.ts` over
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

Contacts › Add contact…. `ui/src/views/add-contact-sheet.ts`
over `ContactAdder` in `ui/src/state/add-contact.ts`. One field, "Address,
@username or phone number", a line under it naming what the server
reaches (its own addresses; Telegram @username only while the Telegram
gateway is linked; Matrix ID; phone, by the telephone gateway's name), and
what the text resolves to as it is typed, a row each with Add: an XMPP
address at once; a Matrix ID as mod_matrix_gw writes it; a Telegram
@username or id through `gateway translate` (XEP-0100) on the linked
gateway, after a short pause; a phone number through the telephone
gateway's translation. While Telegram is not linked it is not named and an
@username resolves to nothing; where the domain lists a Telegram gateway,
an @username then says "Link Telegram under Service discovery to add
Telegram contacts.", with a button that opens Service discovery over the
sheet, scrolled to its gateways, and once linked there the text is asked
again.

## Being listed

My profile, under the name: Phone number and Personal code (both
optional) and "Listed in the people directory", off by default
(`ui/src/state/directory-listing.ts`). On runs the directory's `list`
command (XEP-0050, a form of name, phone and code), off its `unlist`: the
wire has no call for an IQ of the host's own, so the commands stand in for
the `https://ns.another.im/directory/0` listing IQs. The switch moves when the
directory has answered. The phone and code are kept in the listing and in
the app's settings, never in the vCard.

## Service discovery

More › Service discovery. `ui/src/views/sheets/disco-browser.ts`. XEP-0030
as a browser, a level at a time. On top, one short line on what it is
(intro), then the address queried in a field with a node field beside it:
the server at first, an item's JID once it is tapped; Go asks whatever was
typed, and a bad address, or one where neither `disco info` nor `disco
items` answers, says so in one line with the level shown staying. Under
the fields, the identity in one line (`identityLine`: "Chat server ·
ejabberd", the raw category/type on hover) and "Features (n)" beside it,
unfolding the namespaces. Connection info reads the server's into words.

Then, on the server's own level, Gateways to external networks: a row per
gateway the domain lists (identity category `gateway`, XEP-0100), with
its icon and name and how it stands. A gateway that advertises
`jabber:iq:register` is asked its registration (XEP-0077, libtacky's
`gateway registration`) and stands by it: "Not linked" with Link… until it
says `<registered/>` (XEP-0100 4.2), linked with Unlink… after. Link… opens
the Link sheet (`views/sheets/gateway-register.ts`,
`state/gateway-register.ts`) over this one: the gateway's form, drawn as
any data form, its images inline, and Next, which sends it (`gateway
register`); a gateway whose linking takes more than one round (tackygram:
the phone, then the code Telegram sends, or a QR code to scan) answers
with the next form inside its refusal, as XEP-0077 3.3 has it, and the
sheet shows that form with the gateway's words above it ("wrong code"); a
stage only waited on (tackygram's `qr` and `wait` steps) goes again by
itself every 1.5 s, so the QR code stays current and the scan is
noticed. Linked, libtacky adds the gateway to the roster and approves its
subscription request (XEP-0100 4.1). Unlink… asks first, then sends
`<remove/>` (`gateway unregister`), after which libtacky takes the gateway
and its contacts out of the roster (4.3); a refusal is a toast with the
gateway's words. A gateway with ad-hoc commands and no `jabber:iq:register`
stands by its presence (offline to us until linked) and links by its
`register` and `unregister` commands in the command sheet, the fallback.
"Through your server" for a gateway that links neither way
(mod_matrix_gw, the telephone). The row,
and its chevron, look inside the gateway. Then the Services, each by what
it is in words (Group chats, People directory, File upload) over its
address -- Items, by the names they were listed by, deeper down -- each a
level down. The `transports` build module (MODULES) drops the gateways
section (the gateways are then plain services) and the networks from Add
contact.

The entity's own nodes are not listed among the services (`isOwnNode`):
an item with the same JID as the level and a node, at the entity's root
(ejabberd's API Commands, Announcements, Configuration), unless the entity
is a publishing service, whose nodes are what it holds. They and the
entity's XEP-0050 commands (`adhoc list`, asked when it advertises
http://jabber.org/protocol/commands) are behind Commands, the button in
the window's bottom bar: a page of the same window, headed Commands with a
back arrow (Esc and the Android back gesture go back to the level first),
the commands by name, each opening the command sheet straight into it,
then the Nodes, each a level down. Commands is greyed, its reason on hover
("<jid> offers no commands."), where the entity has neither.

Still custom in this flow: the multi-round linking (XEP-0077 has one form
and one answer; the next form in the refusal follows its 3.3 password
change), tackygram's `step` names that tell a waited-on stage from one to
fill (its docs/linking.md), and the ad-hoc commands for a gateway that does
not register.

## Connection info

My profile › More › Connection info (it left the account menu's More on
2026-10-25). `ui/src/views/sheets/server-info.ts`. What the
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
