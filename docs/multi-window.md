# Windows and the dock

The user, 2026-11-29: workspaces and New window are one thing. Docking
works as on Haiku: the 0.9 rail stays as the dock, and an another.im window
can be attached to it. What was one workspace is one another.im window,
with its own settings and filters. Windows can have names, and windows in
the dock form the workspaces. "Use workspaces" is "Use multi window
interface" (now Use workspaces, in a browser too).

2026-12-14 (SPEC-2): two switches in Settings, Display, each this device's.
**Tabbed interface** (a desk's alone, `ui_tabs`) puts the dock at the
window's side as tabs: the docked workspaces while workspaces are on, then
one tab per account; it is drawn from two tabs up. **Use workspaces** is the
records' switch; off, the list is the account in front's chats, switched in
the drawer; on, Default is drawn "All chats" and the drawer has it above
the accounts, each of them that account's chats alone.

Since 2026-12-14 the records sync again across the account's devices: the
list less the switch goes to every account's sync store (ns `shared`, key
`workspaces`, sealed) and every copy read in step with the server is merged
in (per record the newer stamp; removals stamped). The switch, the records'
order here, which are windows of their own and the one in front stay this
device's. A device with the switch off keeps the records and deletes none.

## A window

A window is a record in `ui/src/state/tags.ts` (`WsRecord`, drawn as a
`WindowTag`): an id, a name, and a filter that holds the window's look
(symbol, colour, theme, accent, avatar shape, wallpaper, description), its
notifications (`notify`), its pins and its rules (`state/tag-filter.ts`,
`tagMatches`). A record is docked (a tile of the main window's dock) unless
it is undocked, a desktop window of its own on the account it puts in front.

The records are kept here as one JSON value of
the installation setting `windows`, `{ value, undocked }`: the records and
the switch in the shape the sync store kept 0.9's workspaces in, and the
undocked ids with their accounts. The dock's front tile is `tags_active`. Every page window reads
the value and hears `setting <Changed>`, so a change made in one window
shows in the others. A page ignores the echo of its own writes. Which windows a
device has is up to that device; the records themselves sync (above).

The pins are entries of their own (`state/workspace-pins.ts`): each is one key
`wspin/<record id>/<chat>` in the sync store of its own account, `{"weight": N}`
for its place or `{"off": true}` once unpinned. Two devices that pin apart
keep each other's pins, and a pin made before the store was read is only
added. The record's list stays for versions through 0.11-rc2, which know
nothing else: `pins_base` beside it tells what they changed from what they had
not seen. A list put here replaces one of theirs that is on its way, so it is
written only once the pins have been still (`MIRROR`): 10 s after a change
made on this device, 30 s after one that came, 10 minutes where only
`pins_base` is behind. What is left:

- a pin made on such a version in the one or two seconds a list needs to reach
  it, or while it is offline and a newer version pins after it, is lost
- a pin may come back: once at the update, where an old list still has it; when
  such a version edited the window and had not seen it unpinned; for a device
  away for more than 90 days

A list whose account is not in step yet when a newer record replaces it is
kept on the device (`aside` in `windows`) until it was taken in. A deleted
record's pins stay 30 days, since a later change on another device brings the
record back.

Pinned messages are kept the same way (`state/message-pins.ts`):
`msgpin/<chat>/<message id>` beside the list `pins/<chat>`. An older version
deletes that list with its last pin and does not say which it was. After a
list written here that is taken for the one pin there is only when it is told
within 20 s; else the pin comes back to it.

The main record (`auto default`) shows every chat until its rules say
otherwise and always stays in the dock. It is made when there is no record;
it may be deleted while another is there, and the last record is never
deleted. No record is taken away by itself (0.9 swept empty workspaces).

A window's notification setting still reaches push: `state/workspace-mutes.ts`
mutes the chats a window silences with libtacky's own per-chat mutes (a
device with Use workspaces off leaves them as they are). All messages puts
the window's rooms that are on mentions only on every message, and Default
puts them back; a room the user muted, made quiet or set back is left alone.

`state/workspaces.ts` draws the records for the chat list: `list` is every
record, `tiles` the docked ones, and `current` is the dock's front tile in
the main window or the window's own record in a window of its own. With the
switch off, `current` is the main record without its rules.

## Docked and undocked

`state/undocked.ts`:

- The main window owns the windows of their own. It opens a page window
  (`window_open` with `view`, `?window=N&view=<id>`) for every record out of
  the dock, at start too, so they come back as they were left.
- A tile comes out of the dock in two ways: "Open as a window" in its menu,
  or a drag 96 px or more past the dock's edge (`TEAR_OUT_PX`).
- A window of its own goes back in two ways: its view menu's "Dock window",
  which brings it to the front of the dock, or its close button. The shell
  tells the main window `page-window://gone`, and the record is docked
  again.
- A window of its own closes itself once its record is docked, deleted, or
  the switch is turned off. Its title is the record's name.
- The system's close of a page window (Alt+F4, Cmd+W, a system frame's
  button) with something open over the page (Settings, a sheet, a dialog, a
  menu) puts away the top one, as Esc does (`page_window.rs`
  `put_away_first`, `state/window-close.ts`); our own frame's close button
  closes the window.
- "New window" (the view menu, Ctrl+N, macOS's Dock menu) makes a record out
  of the dock with every chat and turns the switch on. An account's "Open
  in new window" is a window on that account's chats alone, no record.

Android has one window. Its dock (the bar pulled up past the list's end)
works without undocking; so does a browser's.

## From 0.9's workspaces

0.9's workspaces are not carried over (beta data, the owner's ruling of
2026-11-30): the first start makes the main record alone and the user
makes the other windows again. Nothing reads the `shared`/`workspaces` key
an rc8 libtacky's move left in a sync store.
