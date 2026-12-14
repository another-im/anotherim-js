# UI primitives

Every dialog and every panel beside the chat is built from the same few
pieces, drawn once. The look is the owner's design of 2026-12-14
(round notes `dialogs-1214`, design v2): spacing, radii and type from it,
colours from the theme's tokens (`ui/src/styles/theme.css`), Day and Night.

Where they live:

- `ui/src/views/primitives.ts`: `ui` (the CSS of all of them),
  `switchStyles` and `chipStyles` (for views that need only those), and
  two template helpers, `sec()` and `check`.
- `ui/src/views/shared-styles.ts`: buttons and tools, on every component.
- `ui/src/views/sheet.ts`: the dialog frame and its header.
- `ui/src/views/overlays.ts`: the popup menu and the confirm.

A view adopts `ui` after `sharedStyles`, writes its markup with the classes
below and keeps only the rules nobody else could use.

## The panes

Three docked panes: the chat list, the chat, and one side panel (a person's
or a room's page, a room's members, a companion such as Contacts) at the
window's right edge, the window's full height. The side panel's header lines
up with the chat's (`--header-height`); its width is dragged and kept per
page. At 720 px and narrower, and in the Android app, there is one pane at a
time and the side panel is a full-window sheet. `docs/dialogs.md` says who
decides which.

## The dialog

`<aim-sheet>`: a card over a scrim on a desktop (radius 6, a hairline, the
sheet shadow), the whole window on a phone, a column beside the chat when
`inline`. Focus is trapped while it is modal, Esc and the scrim close it, the
focus goes back where it was.

- Header: 56 px, the title 16 px semibold, tools at its end, the close last
  (`close-first` puts it before the title, as a picker has it).
- Body: `--pad` (16 px by default; pages that draw their own insets set 0).
- Footer (`slot="actions"`): 60 px, a hairline over it, buttons at the end.
  A `.foot` in it holds a dim `.hint` at the start, then Cancel
  (`.btn--quiet.cancel`) and the primary; on a phone the hint and Cancel go
  and the primary takes the width.

The confirm (`ui.confirm`, `ui.prompt`) is the same card at 380 px with the
same title and buttons.

## Popup menu

`ui.menu(...)` (`overlays.ts`): a list of items, a glyph and a label each
(two lines where an item says why), a hairline between groups, on the
dialog card's radius, edge and shadow; a title over it where it is about
someone.

## Pieces

| class | what |
|---|---|
| `.sec` / `sec(title, n)` | a section's heading: 12 px semibold, dim, 16 px in; `.n` its count after a dot |
| `.hr` | the hairline between sections, 16 px in from both sides |
| `.flat > .card` | settings-rows' cards drawn as flat sections (a person's, a room's page) |
| `.row` | a row: 46 px at least, 16 px in, 14 px from glyph to words; `.ic` glyph, `.tx` > `.t1` + `.t2`, `.chev`; `.on` or `aria-pressed` picked |
| `.list` | rows inset 6 px with rounded hovers, 12 px gaps (a picker); `.one` hides the marks until picked |
| `check` | the 20 px round mark at a picked row's end |
| `.field` | a caption (`.lb`) over a value, tools at the end |
| `.tiles > .tile` | equal buttons, a glyph over a word, 64 px high, on the field colour |
| `.switch` | the toggle, 36 x 20; a `button[role=switch]` with `aria-checked`, or an `input.switch` checkbox |
| checkbox, radio | the engine's own, 16 px, in the accent |
| `.chip`, `.chip.acc` | a small label; `.acc` the accent's wash |
| `.search` | the search field: 38 px, the field colour, the accent's edge while typing |
| `.empty` | what a list says with nothing in it, centred, dim |
| `unreadBadge()` (`badge.ts`) | an unread count: the accent's; red with a mention of us; grey when muted, the same grey with or without a mention, the mention then a small grey "@" before the count. The chat list, the workspace rail and the feed's arrows use it |

Buttons (`shared-styles.ts`): `.btn` primary, `.btn--quiet` secondary,
`.btn--danger`, all 36 px; `.tool` a 28 px square glyph button, `.icon-btn`
a 32 px round one.

Avatars: 22 px in a header's account chip, 40 px in a row, 88 px at the head
of a page.

Three shades are drawn from the palette rather than being tokens of their
own: `--pick` (a picked row), `--hover2` (a tile's hover) and `--hairline2`
(an unset switch's and check's edge).
