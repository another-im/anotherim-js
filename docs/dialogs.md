# Dialogs: over the window or beside the chat

The user, 2026-10-27: "the unification of *ALL* modal dialogs - roster,
contact info, service discovery, xml console... WHATEVER. and all of these
dialogs - can be in two modes -- default (modal popups) or attached (like
the muc members or so on). and the mode depends on platform, resolution
and settings we have." And the same day: "No switch should be in 0.7.x --
only the design of this internally."

So 0.7 has the machinery and no switch. Every dialog opens, sizes, stacks
and closes as it did before; what changed is that one registry knows them
all, one state says which are over the window and which beside the chat,
and one function decides.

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
- **Attached**: a column beside the chat, in a slot: `details` (a
  conversation's page, a room's people) or `console` (the XML console, at
  the window's edge). At most one column per slot, kept in
  `ui.state.attached`. A column takes no focus and is put away by Esc and
  the back gesture after every sheet. Without room the details column
  waits out of sight and the console is drawn over the window instead.
- **Window**: on the desktop only. The policy never picks it: the
  console's Pop out does, and a call takes it as it appears (the `call`
  kind's surfaces are `modal` and `window`; `state/call-window.ts` opens
  the window, whose page draws the kind's renderer with `mode: 'window'`,
  the call screen without a sheet). With the remote engine, in a browser
  and on Android a call is the sheet.

## Who decides

`ui.open(kind, props)` is a sheet, always, as it has been. `ui.show(kind,
props)` asks the policy, `dialogMode` in `ui/src/state/dialogs.ts`, which
weighs the kind's meta, whose page it is, the platform, the window, the
room the shell measured beside the chat and the settings, then attaches or
opens, and says which it did.

In 0.7 the policy is the old placement, written down: the console docks
off Android and the phone while the room holds 320 px; the open
conversation's own page goes beside the chat with `details_pane` at
`sidebar` and room for 340 px; a room's people go there whatever that
preference says; anyone else's page is a sheet; every other kind is a
sheet everywhere. Only the openers of those three call `ui.show`; every
other opener calls `ui.open`. The table test
`ui/test/dialogs-policy.test.ts` holds the old rules cell by cell, so a
policy change shows which cells it moves.

A few old quirks are kept on purpose: the details column asks the window's
width and not whether this is the Android app (the console asks both); the
chat view's phone layout starts at 600 px while the sheet's starts at 720;
contact info's and the preferences' wide dialog never shows in the
Android app.

## What 0.8 adds

A setting (Auto, Popups, Beside the chat) that the policy reads, and
attached surfaces for more kinds (the Contacts window, the call log, the
media browser, service discovery and others), each a change to its meta
and a smoke scene. The sketch is §3b of the design note,
`/data/another-im/unified-dialogs-design.md`.
