# Dialogs: over the window or beside the chat

The user, 2026-10-27: "the unification of *ALL* modal dialogs - roster,
contact info, service discovery, xml console... WHATEVER. and all of these
dialogs - can be in two modes -- default (modal popups) or attached (like
the muc members or so on). and the mode depends on platform, resolution
and settings we have." And the same day: "No switch should be in 0.7.x --
only the design of this internally."

So 0.7 got the machinery and no switch: one registry knows every dialog,
one state says which are over the window and which beside the chat, and
one function decides. 0.8 is the switch (the user, 2026-11-02: unified
dialogs go into 0.8.0-beta1): Settings › Appearance › "Where dialogs open",
Auto, Popups or Beside the chat.

## What a dialog is

A kind with a name (`contacts`, `disco`, `contact-info`, `xml-console`...)
registered by the view that owns it, `ui/src/views/sheets/registry.ts`:

- `registerDialog(kind, meta, render)`: the meta (`ui/src/state/dialogs.ts`,
  `DialogMeta`) says what the kind can be drawn as and how big its card is;
  the renderer draws its content wrapped in an `<aim-sheet>`.
- `registerSheet(kind, render)` is the same with a modal-only meta, which
  is what most kinds are.

The content is the same element whatever the mode. A renderer reads
`ctx.mode` and passes `?inline=${ctx.mode === 'attached'}` to its sheet;
nothing else about the content differs. Where the element lives is the
host's choice, never the content's.

## The two surfaces (and a third)

- **Modal**: a card over a scrim on a desktop, the whole window at 720 px
  and narrower, so always on a phone. `<aim-overlays>` draws these from
  `ui.state.sheets`; it sets the kind's registered `width`/`height` on the
  sheet's slot as `--sheet-width`/`--sheet-height`, which the card reads
  (an inline size on the kind's own `<aim-sheet>` still wins). A modal
  takes the focus, gives it back, and answers Esc and the Android back.
  Of modals stacked, the one drawn in front is the one awake: sheets
  under the menu under the confirm dialog, and of the same kind the one
  that came last, wherever it sits on the page; nothing under it takes a
  click or a key (`views/modal-layer.ts`, issue #241). A question that
  comes by itself (a contact's new device, the verify window a device of
  ours opens, a certificate, a Matrix request: `<aim-sheet unasked>`)
  while anything is up waits under all of it and comes to the front when
  that has gone, the first come the first; whenever it comes to the front
  its buttons ignore clicks and keys for half a second.
- **Attached**: a column beside the chat, in a slot: `details`, the right
  column (a conversation's page, a room's people, or another companion
  such as Contacts or service discovery) or `console` (the XML console, at
  the window's edge). The right column sits under the chat's header, in
  the chat view's slot `column`: it takes the chat's room down to the
  window's bottom, and the header with the window's buttons keeps the
  whole width (the user, 2026-11-12); the console takes the window's whole
  height. At most one column per slot, kept in
  `ui.state.attached`. A column takes no focus and is put away by Esc and
  the back gesture after every sheet (its own page back first). Without
  room, or once the setting or the window no longer allow columns, the
  details column waits out of sight, and the console and every other
  companion are drawn over the window instead; with room they come back.
  A companion moving between the two is the same element, drawn from its
  column's place, so it keeps its page, its fields and its path.
- **Window**: on the desktop only. The policy never picks it: the
  console's Pop out does, and a call takes it as it appears (the `call`
  kind's surfaces are `modal` and `window`; `state/call-window.ts` opens
  the window, whose page draws the kind's renderer with `mode: 'window'`,
  the call screen without a sheet). With the remote engine, in a browser
  and on Android a call is the sheet.

## Sizes

On a desktop window every modal card resizes (the user, 2026-11-29: all
modal dialogs, the roster, the side menu, the members, should be
resizable, as the chat list is): `<aim-sheet>` draws grips on its edges
and corners, the card stays centred, and the size is kept per kind in
this browser (`ui/src/state/sizes.ts`), found by the `data-kind` of the
overlay slot around it (or `size-key` for a sheet the shell draws). It is
set as `--sheet-width`/`--sheet-height` on the card itself, over the
kind's registered size; a double-click forgets it. The right column has
an `<aim-column-divider>` over its hairline, its width kept per page
(`details`, `members`) or per companion kind, within the room; the
drawer's inner edge is the same divider growing the other way, kept as
`drawer`. At 720 px and narrower, and in the Android app, nothing of
this is drawn or applied.

## Who decides

`ui.open(kind, props)` is a sheet, always, as it has been. `ui.show(kind,
props)` asks the policy, `dialogMode` in `ui/src/state/dialogs.ts`, which
weighs the kind's meta, whose page it is, the platform, the window, the
room the shell measured beside the chat and the settings, then attaches or
opens, and says which it did.

The policy (design §3b):

- A kind with no attached surface is transactional (a picker, add, join,
  invite, verify keys, profile edit, preferences, a prompt): modal always.
- A kind with one is a companion. At 720 px and narrower it is modal,
  whatever the setting. Otherwise: Popups, modal; Beside the chat,
  attached wherever the room holds its column; Auto (the default),
  attached with room -- the details pages, a room's people and the
  console at any width, as in 0.7, the companions attached since 0.8
  (Contacts, calls, media, service discovery, threads, OMEMO keys)
  only on a window 1100 px wide or more (the
  kind's meta says which: `autoAnyWidth`). The user's answers of
  2026-11-02.
- The Android app has no setting row and is always Auto, with the same
  widths: a tablet keeps the columns as in 0.7 and docks the XML console
  beside the chat as a desktop does (0.7 always drew it over the window
  there); a phone has popups.
- The details column's pages (contact info, a room's details, its people)
  go beside the chat only for the open conversation's own; anyone else's
  page, a room member's included, is a sheet.
- A companion of one chat (`chatBound`: threads, media, OMEMO keys)
  goes beside the chat only for the open chat, its
  heading naming it, and goes away when another chat or account comes to
  the front (`ui.chatChanged`), so nothing in the column acts on a chat
  that is not on screen. Over the window it is a dialog of its own.

The room is the panes less the list, its divider and the narrowest chat
(380 px), less a docked console; a column needs its width (340 px unless
the kind says). The table test `ui/test/dialogs-policy.test.ts` holds the
rules cell by cell.

Openers of a companion call `ui.show`; `ui.open` stays a sheet, always.
A companion that names no slot gets the right column, 340 px wide, drawn
over the window without room.

0.7's `details_pane` (a switch for the details column alone) is read once
and removed; both of its values leave Auto, under which the details sit
beside the chat on a wide window anyway. A room's members have no setting
row of their own (the settings review of 2026-10-27): the pane's close and
the People button remember them (`room_members`).

The add-account sheet, the certificate question and the new-device
question are drawn by the shell rather than the overlays; they are
registered as modal-only kinds all the same.

## Still to decide

A third slot left of the chat list (for Contacts) instead of the right
column is the user's layout choice, not built. A window surface for
Contacts and the preferences is possible with the page-window machinery
and out of scope until asked.
