# Tabs, workspaces and windows

## Three switches (2026-12-14)

Settings, Display, each this device's (`state/tabs.ts`):

- **Show a tab bar** (`ui_tabs`, on by default; desktop only). On, the
  main window has a tab bar over it (over the list on a phone): All chats,
  the docked workspaces and, with accounts side by side, one tab per
  account. Off, every workspace but All chats is a window of its own, and a
  new one opens as one. A phone and a browser have one window: the bar is
  always the way there.
- **Workspaces** (the records' own switch below). New workspace (the
  list's menu, the bar's "+", Ctrl+N, macOS's New Window) and Move to
  workspace › Create new… make one: a tab, or a window with the bar off.
- **Accounts side by side** (`accounts_side_by_side`, off by default). On
  with the bar, a tab per account (its chats alone, its own pins; no
  record behind it, `acc:<jid>`). On without the bar, an account's
  right-click in the drawer has Open in new window. Off, accounts are
  switched in the drawer as before.

The bar is drawn only with two tabs or more. Its order, the tabs closed
(middle-click or Close tab; a closed account tab signs nothing out and
comes back when the account is picked), the account tab in front and the
accounts open in windows of their own are kept in `tabs_state`, never
synced, and restored at start. Ctrl+Tab and Ctrl+Shift+Tab walk the tabs
(the chats without the bar), Ctrl+1…9 pick one. Closed tabs ›, or Closed
windows › with the bar off, in the list's menu brings one back.

The rest of this page is the records and their windows, as before; the
"dock" is the tab bar.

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
the installation setting `windows`, `{ value, undocked }`: the records and
the switch in the shape the sync store kept 0.9's workspaces in, and the
undocked ids with their accounts. The dock's front tile is `tags_active`. Every page window reads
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
- New workspace makes a record docked with the tab bar on, out of the dock
  with it off, and turns the switch on.

Android has one window. Its tab bar sits over the list and works without
undocking. A browser has tabs, so `allowWindows(false)` at
boot leaves the switch off, and Settings shows no row for it.

## From 0.9's workspaces

0.9's workspaces are not carried over (beta data, the owner's ruling of
2026-11-30): the first start makes the main record alone and the user
makes the other windows again. Nothing reads the `shared`/`workspaces` key
an rc8 libtacky's move left in a sync store.
