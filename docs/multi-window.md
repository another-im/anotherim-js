# Windows and the dock

The user, 2026-11-29: workspaces and New window are one thing. Docking
works as on Haiku: the 0.9 rail stays as the dock, and an another.im window
can be attached to it. What was one workspace is one another.im window,
with its own settings and filters. Windows can have names, and windows in
the dock form the workspaces. "Use workspaces" is "Use multi window
interface". A browser has none of it.

## A window

A window is a record in `ui/src/state/tags.ts` (`WsRecord`, drawn as a
`WindowTag`): an id, a name, and a filter that holds the window's look
(symbol, colour, theme, accent, avatar shape, wallpaper, description), its
notifications (`notify`), its pins and its rules (`state/tag-filter.ts`,
`tagMatches`). A record is docked (a tile of the main window's dock) unless
it is undocked, a desktop window of its own on the account it puts in front.

The records belong to the installation. They are kept as one JSON value of
the installation setting `windows`, `{ value, imported, undocked }`: the
records and the switch in the shape the sync store kept 0.9's workspaces
in, whether 0.9's were brought over, and the undocked ids with their
accounts. The dock's front tile is `tags_active`. Every page window reads
the value and hears `setting <Changed>`, so a change made in one window
shows in the others. A page ignores the echo of its own writes. Nothing of
this is synced: which windows a device has is up to that device.

The main record (`auto default`) shows every chat until its rules say
otherwise and always stays in the dock. It is made when there is no record;
it may be deleted while another is there, and the last record is never
deleted. No record is taken away by itself (0.9 swept empty workspaces).

A window's notification setting still reaches push: `state/workspace-mutes.ts`
mutes the chats a window silences with libtacky's own per-chat mutes.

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
- "New window" (the view menu, Ctrl+N, macOS's Dock menu) makes a record out
  of the dock with every chat. An account's "Open in new window" makes one
  with that account's chats alone, named after the account. Either one
  turns the switch on.

Android has one window. Its dock (the bar pulled up past the list's end)
works without undocking. A browser has tabs, so `allowWindows(false)` at
boot leaves the switch off, and Settings shows no row for it.

## From 0.9's workspaces

0.9 kept workspaces as libtacky's synced tags (the `workspaces` verbs,
tags.tcl). libtacky 1.3.0-rc8 dropped those verbs. Its one-time move, which
runs per account after that account's first connection, wrote the list into
each account's sync store under the well-known key `shared`/`workspaces`
(libtacky/docs/protocol/sync-0.md §7.2).

The first start without `windows` makes the main record alone, then looks
for that key (`Tags.#lookForOld`). It reads each account's key as the
accounts come, and it also takes a `sync <Changed>` of the key (the move, or
another device). The first value found becomes the records, once:

- Every workspace becomes a docked record, with the same id.
- Default becomes the main record.
- One an older version made by itself (an account's, a MUX room's) and that
  nobody changed is left out.
- The installation's `tag_online` and `tag_picked_on` are folded into the
  filters.
- The switch is the moved `enabled`.

If the user changes the records before the key arrives, the wait ends:
their records win (`imported` in `windows`). The key is never written; it
stays in the sync store as the move left it.
