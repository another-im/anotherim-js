# UI primitives

Every dialog and every panel beside the chat is built from the same few
pieces, drawn once. The spec is the owner's UI kit of 2026-12-14 (round
notes `dialogs-1214`, design v3, `kit.css`): spacing, radii, states and
depth from it, colours from the theme's tokens (`ui/src/styles/theme.css`),
Day and Night.

## Tokens and depth

The kit's tokens are the theme's under their existing names: `--surface`,
`--field`, `--hair` = `--hairline`, `--hair2` = `--hairline2`, `--hover` =
`--menu-hover`, `--hover2`, `--pick`, `--text` = `--text-primary`, `--dim` =
`--text-dim`, `--accent`, `--fill` = `--accent-fill`, `--deep` =
`--accent-deep`, `--pos`/`--warn`/`--neg` = `--positive`/`--warning`/
`--negative`, the bubbles, `--scrim`, `--font`/`--font-mono`. Corners: 4
a small label (`--radius-label`), 6 a control (`--radius-control`), 8 a
surface or a bubble (`--radius-sheet`, `--radius-card`, `--radius-bubble`);
only avatars, presence dots, counters and the PIN keypad's keys
(`pin-pad.ts`) are round.

All depth hangs on one variable, `--fx` (1 on, 0 off): the dialog card's
top highlight and the scrim's blur, the primary button's and the switch's
highlight, the tiles', the counters' gradient, the bubbles' highlight and
drop, the open chat's light and accent bar. Settings › Appearance ›
Depth (`state/depth.ts`) sets `data-depth="off"` on <html>, which sets
`--fx` to 0. On by default, as the design shows it.

The chat wallpaper's pattern is 0.9's doodle tile (`styles/wallpaper-pattern.png`,
its alpha the drawing; the kit's redrawn tile was the default for a day and is
back to 0.9's since 2026-12-15): Night white ink at 8% on #242424, Day the accent
at 8% on #e8eefb (`--wallpaper-share`), drawn once per palette
(`state/wallpaper-tile.ts`), shipped with the app.

## Names

The kit's class names map onto ours where the code already had a name in
use across the app: `.sw` = `.switch`, `.cnt` = `.badge` (`unreadBadge()`),
`.cnt.mute` = `.badge--muted`, `.btn.pri` = `.btn`, `.btn.ghost` =
`.btn--quiet`, `.btn.danger` = `.btn--danger`, `.dlg` = `<aim-sheet>`'s card,
`.hd`/`.bd`/`.ft` = its header, body and `slot="actions"`, `.ft .note` =
`.foot .hint`, `.row.inset` = `.list .row`, `.hero` = profile-head.ts's
`.head`, `.crow` = the chat list's row. The rest (`.sec`, `.hr`, `.row`,
`.ic`, `.tx`, `.t1`, `.t2`, `.chev`, `.list`, `.check`, `.field`, `.lb`,
`.tiles`, `.tile`, `.chip`, `.chip.acc`, `.search`) are the kit's own.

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

`<aim-sheet>`: a card over a scrim on a desktop (an 8 px corner, a hairline,
the sheet shadow and, with depth, a top highlight and the scrim's blur), the whole window on a phone, a column beside the chat when
`inline`. Focus is trapped while it is modal, Esc and the scrim close it, the
focus goes back where it was.

- Header: 56 px, 16 px in at the start and 10 at the end, the title 16 px semibold, tools at its end, the close last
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
| `.row` | a row: 48 px at least, 16 px in, 14 px from glyph to words; `.ic` glyph, `.tx` > `.t1` + `.t2`, `.chev`; `.on` or `aria-pressed` picked |
| `.row.compact` | the compact variant: 40 px (`--row-height-compact`), no block padding; the side menu's entries, which all fit a phone. Settings rows stay full height |
| `.list` | the kit's inset rows: 56 px, 8 px in with 10 px padding, a 6 px corner, 2 px apart (a picker); `.one` hides the marks until picked |
| `check` | the 20 px mark at a picked row's end, a 5 px corner |
| `.field` | a caption (`.lb`) over a value, tools at the end |
| `.tiles > .tile` | equal buttons, a glyph over a word, 64 px high, on the field colour, a 6 px corner |
| `.switch` | the toggle, 36 x 20, a 5 px corner and a 14 px knob with a 3 px one; a `button[role=switch]` with `aria-checked`, or an `input.switch` checkbox |
| checkbox, radio | the engine's own, 16 px, in the accent |
| `.chip`, `.chip.acc` | a small label, a 4 px corner; `.acc` the accent's wash |
| `.search` | the search field: 38 px, the field colour, a 6 px corner, the accent's edge while typing |
| `.empty` | what a list says with nothing in it, centred, dim |
| `unreadBadge()` (`badge.ts`) | an unread count: the accent's; red with a mention of us; grey when muted, the same grey (the second hairline's, the words' colour) with or without a mention, the mention then a small grey "@" before the count. The chat list, the workspace rail and the feed's arrows use it |
| `chatBadge()`, `unreadDot()` (`badge.ts`) | what a chat's row shows of its unread: the count, or, marked unread here or on another device with nothing new in it (`ChatEntry.marked_unread`), a 10 px dot in the middle of a one-digit count's place, the accent's or a muted chat's grey. A folder's tab is a dot while its chats are only marked; a workspace counts a marked chat as one. The title and the app's icon count messages, so a mark adds nothing there. A count of a part (`ChatEntry.unread_more`: the archive may hold more) reads "11+" (`orMore()`), and so does every total with such a chat in it; the icon keeps its number |

Buttons (`shared-styles.ts`): `.btn` primary, `.btn--quiet` secondary,
`.btn--danger`, all 36 px; `.tool` a 28 px square glyph button, `.icon-btn`
a 32 px round one.

The PIN's screens (`pinScreenStyles` in `gate-card-styles.ts`): `.screen`, a
calm upper part (`.about`: a 36 px dim glyph over a 20 px title) and the
keypad or `.answers`, full-width buttons one under the other, at its foot.

Avatars: 22 px in a header's account chip, 40 px in a row, 88 px at the head
of a page.

`--pick`, `--hover2` and `--hairline2` are drawn from the palette in `:root`
rather than being tokens of their own.
