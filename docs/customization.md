# Customization: your own CSS

Settings › Advanced settings › **Custom CSS** takes a stylesheet of your own
and applies it to the whole app. **Edit custom CSS** opens the editor:
**Save** applies the text, **Cancel** closes it unchanged, **Reset to
defaults** fills it with the default theme and **Clear** empties it (both
only change the text until you Save). It is kept on this device only (the
browser's local storage), never synced to your other devices.

## Theme files

**Export CSS** saves the text as `<name>.another-theme.css`; **Import CSS**
takes such a file back, after a confirm, and **Undo import** restores what
you had. A theme file is plain CSS whose first line is its header:

```css
/* another.im theme v1; name: My blue; app: 0.10.0 */
```

A file without it is refused ("Not an another.im theme"), as is one over
64 KB or not plain text. What it brings goes through the same filter as
what you type (below).

[default.another-theme.css](default.another-theme.css) is the default
theme: every token with the value the app ships, every line a comment, so
applying it changes nothing. Take a line out of its comment to change it.

**Unsupported.** Class names, the markup inside components and most
properties are not an API: an update may change them and break your CSS
without notice. The custom properties and the `::part` names below are the
steadier hooks; prefer them.

## Where it applies

One stylesheet is adopted by the document and by every component's shadow
root, after the component's own styles, so a rule of yours wins a tie with
the app's. That means a selector reaches inside every component at once:

```css
/* every .row in every component */
.row { padding-block: 6px; }

/* only inside one component: name its tag with :host() */
:host(aim-preferences) .row { padding-block: 6px; }
```

Saved changes apply at once, to what is on screen and to what opens later.

## Remote resources are removed

Nothing in your CSS may load anything from the network: `@import` and every
`url()`, `image-set()` or `src()` that is not a `data:` URL (or a
`#fragment`) are removed, together with the declaration or rule holding
them, and the editor lists what was removed. Embed pictures as `data:`
URLs instead. Fonts: name one installed on the device in `font-family`;
the app's content policy loads no font file, a `data:` one included. The
text is capped at 64 KB.

## Safe mode

If your CSS makes the app unusable:

- **Clear**, then **Save**, in the editor empties it.
- In a browser, open the app with `?nocss` in the address
  (`https://…/?nocss`).
- On the desktop, start it with `--no-custom-css`, or with
  `ANOTHERIM_NO_CUSTOM_CSS=1` in the environment (the main window; a chat
  popped out into its own window still gets it).

In safe mode the text is kept but not applied ("Off for this start" under
the editor), so you can fix it. On Android, Clear and Save are the way out.

## Finding a component's name

Every component is a custom element whose tag starts with `aim-`
(`aim-chat-list`, `aim-message-row`, `aim-composer`, `aim-preferences`…).

- **Browser client:** the browser's developer tools (F12 or
  Ctrl+Shift+I), Inspect: the tag is the element's name; open its
  `#shadow-root` for the classes inside.
- **Desktop app:** release builds have no inspector. A debug build
  (`make app`) has WebKit's: Shift+right-click → Inspect Element (Linux).
  The browser client draws the same components with the same names, so
  that is the easy way to explore.
- **Android:** use the browser client, or Chrome's `chrome://inspect` on a
  debug build.

## Parts

A few elements carry `part` names, for `::part()` selectors that survive
changes to the markup around them:

| Component | Part | What |
|---|---|---|
| `aim-app-shell` | `sidebar` | the chat list's column (desktop) |
| `aim-chat-list` | `chat-row`, `chat-row-open` | one row of the chat list; `-open` the open chat's |
| `aim-chat-view` | `header` | the open chat's header bar |
| `aim-message-row` | `bubble`, `bubble-in`, `bubble-out` | a message's bubble; `-in` theirs, `-out` yours |
| `aim-composer` | `composer`, `composer-field` | the message bar, and its text field |

```css
aim-message-row::part(bubble-out) { border-radius: 14px; }
```

## Examples

Bigger, rounder bubbles:

```css
:root { --radius-bubble: 14px; }
aim-message-row::part(bubble) { font-size: 16px; padding: 8px 12px; }
```

A different accent. A colour picked in Settings › Appearance is written on
`<html>` itself, so pick the theme's own accent there, or add `!important`:

```css
:root {
    --accent: #e0457b !important;
    --accent-fill: #c2185b !important;
    --chat-accent: #e0457b !important;
    --bubble-out: #c2185b;
}
```

A compact chat list:

```css
aim-chat-list::part(chat-row) { padding-block: 2px; }
:host(aim-chat-list) button.row aim-avatar,
:host(aim-chat-list) button.row .face { --size: 30px; }
```

Rooms as rounded squares again (every avatar is round since 2026-12-14;
rooms, MUX rooms and channels were 28%):

```css
:root { --avatar-radius-room: 28%; }
```

No network badge on the pictures (as Settings › Appearance and chats ›
Network badges off does):

```css
:host(aim-avatar) .net { display: none; }
```

No author's picture in a forwarded message's header (always drawn since
2026-12-14):

```css
:host(aim-message-row) .fwd-face { display: none; }
```

The chat with yourself is "Saved messages" while the view in front holds one
account and an ordinary chat under your name while it holds several; that
rule has no switch and no CSS of its own.

Profile, members and lists over the window rather than beside the chat (the
side panel's setting is gone since 2026-12-14; `beside` keeps them beside it
at any width, unset is Auto: beside the chat where the window has room):

```css
:root { --side-panel: overlay; }
```

Night and Day separately:

```css
[data-theme='night'] { --background: #000; --surface: #0b0b0b; }
[data-theme='day'] { --chat-wallpaper-fill: #f5efe6; }
```

## Custom properties

The theme's tokens and the components' own properties. In the Day theme
the chat side (the conversation, its header, the composer, the details
panel) reads each colour from its `--chat-*` twin, so set both to change a
colour everywhere. "—" is a property a component sets for itself. The
table is generated: `make css-vars` (tools/css-vars.mjs) rewrites it from
the sources.

<!-- css-vars:start (tools/css-vars.mjs) -->
172 properties.

| Property | Night | Day | Used in |
|---|---|---|---|
| `--accent` | `#6091ef` | `#2c6bed` | audio-level-row, call-log-row, call-window-view, calls-sheet +59 |
| `--accent-deep` | `#3a76f0` | `#1d4fc4` | chat-list, chat-row-styles, chat-search-bar, chat-view +12 |
| `--accent-fill` | `#3270eb` | `#2c6bed` | avatar, call-view, chat-list, chat-picker +10 |
| `--accent-strong` | `#7fa6f5` | `#1d4fc4` | linkify, message-row |
| `--accent2` | `#7fa6f5` | `#5b8def` | signin-card, welcome |
| `--addr-min` | — | — | address-tag, chat-view |
| `--at` | — | — | voice-note |
| `--avatar` | `40px` | `40px` | avatar, corner-mark |
| `--background` | `#121212` | `#ffffff` | app, account-page, app-shell, call-view +19 |
| `--background2` | `#1b1b1b` | `#f6f6f6` | chat-view, signin-card, thread-pane, video-note |
| `--bubble-danger` | `#5a1f22` | `#fbe0de` | message-row |
| `--bubble-danger-text` | `#ffe1e1` | `#6e1410` | message-row |
| `--bubble-in` | `#2c2c2c` | `#e9e9e9` | bubble-styles, message-row |
| `--bubble-out` | `#2c6bed` | `#2c6bed` | bubble-styles, message-row |
| `--bubble-out-dim` | `#c9d8f8` | `#c9d8f8` | bubble-styles |
| `--bubble-out-text` | `#ffffff` | `#ffffff` | bubble-styles, call-log-row |
| `--call-disc` | — | — | call-view |
| `--call-disc-hover` | — | — | call-view |
| `--call-ground` | — | — | call-view |
| `--call-ink` | — | — | call-view |
| `--call-ink-dim` | — | — | call-view |
| `--chat-` | — | — | chat-side |
| `--chat-accent` | `var(--accent)` | `#387ab9` | — |
| `--chat-accent-deep` | `var(--accent-deep)` | `#2c6aa6` | — |
| `--chat-accent-fill` | `var(--accent-fill)` | `#387ab9` | — |
| `--chat-accent-strong` | `var(--accent-strong)` | `#2c6aa6` | — |
| `--chat-accent2` | `var(--accent2)` | `#6aa6dd` | — |
| `--chat-background` | `var(--background)` | `#ffffff` | wallpaper-sheet |
| `--chat-background2` | `var(--background2)` | `#f6f6f6` | — |
| `--chat-bubble-danger` | `var(--bubble-danger)` | `#fde2e0` | — |
| `--chat-bubble-danger-text` | `var(--bubble-danger-text)` | `#6b1813` | — |
| `--chat-bubble-in` | `var(--bubble-in)` | `#ffffff` | — |
| `--chat-bubble-out` | `var(--bubble-out)` | `#d7e6fb` | — |
| `--chat-bubble-out-dim` | `var(--bubble-out-dim)` | `#56636f` | — |
| `--chat-bubble-out-text` | `var(--bubble-out-text)` | `#29323d` | — |
| `--chat-field` | `var(--field)` | `#f4f7fb` | — |
| `--chat-fingerprint-l` | `var(--fingerprint-l)` | `35%` | — |
| `--chat-fingerprint-s` | `var(--fingerprint-s)` | `60%` | — |
| `--chat-hairline` | `var(--hairline)` | `#d7e0ec` | chat-side |
| `--chat-menu-hover` | `var(--menu-hover)` | `#e8f0f9` | — |
| `--chat-negative` | `var(--negative)` | `#c73a36` | — |
| `--chat-nick-c` | `var(--nick-c)` | `0.1` | — |
| `--chat-nick-l` | `var(--nick-l)` | `50%` | — |
| `--chat-positive` | `var(--positive)` | `#2fae8f` | chat-side |
| `--chat-quote` | `var(--quote)` | `#2c8a66` | — |
| `--chat-receipt` | `var(--receipt)` | `#2c6aa6` | — |
| `--chat-receipt-edge` | `var(--receipt-edge)` | `transparent` | — |
| `--chat-selection` | `var(--selection)` | `#a9cdf2` | — |
| `--chat-surface` | `var(--surface)` | `#ffffff` | — |
| `--chat-text-dim` | `var(--text-dim)` | `#5f6d7e` | — |
| `--chat-text-on-accent` | `var(--text-on-accent)` | `#ffffff` | — |
| `--chat-text-on-negative` | `var(--text-on-negative)` | `#ffffff` | — |
| `--chat-text-primary` | `var(--text-primary)` | `#29323d` | — |
| `--chat-text-selection` | `var(--text-selection)` | `#2c6aa6` | — |
| `--chat-text-selection-text` | `var(--text-selection-text)` | `#ffffff` | — |
| `--chat-wallpaper-fill` | `var(--wallpaper-fill)` | `#e8eefb` | — |
| `--chat-wallpaper-ink` | `var(--wallpaper-ink)` | `#2c6bed` | — |
| `--chat-warning` | `var(--warning)` | `#dda01f` | chat-side |
| `--column-width` | — | — | chat-view |
| `--columns` | — | — | fingerprint |
| `--console-width` | — | — | attached-columns |
| `--corner` | — | — | window-controls |
| `--corner-mark-max` | `24px` | `24px` | corner-mark |
| `--corner-mark-min` | `12px` | `12px` | corner-mark |
| `--corner-mark-offset` | — | — | avatar, chat-row-styles |
| `--corner-mark-ratio` | `0.3` | `0.3` | corner-mark |
| `--corner-mark-size` | — | — | corner-mark |
| `--csd-bar` | — | — | chat-view |
| `--csd-grip` | — | — | window-controls |
| `--csd-inset` | — | — | app, window-controls |
| `--csd-k` | — | — | app |
| `--details-width` | — | — | dialogs, attached-columns |
| `--dot-hole` | — | — | chat-row-styles |
| `--edge` | — | — | window-controls |
| `--edge-at` | — | — | window-controls |
| `--field` | `#272727` | `#f0f0f0` | audio-level-row, backup-sheet, captcha-sheet, chat-list +37 |
| `--fingerprint-l` | `68%` | `35%` | fingerprint, own-sessions |
| `--fingerprint-s` | `55%` | `60%` | fingerprint, own-sessions |
| `--fingerprint-size` | — | — | fingerprint |
| `--font` | `-webkit-system-font, "Segoe UI Variable Text"…` | `-webkit-system-font, "Segoe UI Variable Text"…` | app, shared-styles |
| `--font-emoji` | — | — | emoji-picker |
| `--font-mono` | `ui-monospace, "Cascadia Code", "Source Code P…` | `ui-monospace, "Cascadia Code", "Source Code P…` | call-view, certificate-prompt, command-sheet, e2e-key-sheet +13 |
| `--font-narrow` | `"Fira Sans Condensed", "Roboto Condensed", "U…` | `"Fira Sans Condensed", "Roboto Condensed", "U…` | chat-list |
| `--font-size` | `14px` | `14px` | app, call-view, chat-picker, device-test +4 |
| `--font-size-large` | `16px` | `16px` | call-view, chat-list, data-form, form-styles +6 |
| `--font-size-small` | `12px` | `12px` | account-fields, account-page, account-select, address-tag +91 |
| `--font-size-system` | `12px` | `12px` | chat-view, omemo-session-row, service-row, unreadable-row |
| `--font-size-tiny` | `11px` | `11px` | bubble-styles, call-log-row, call-view, chat-list +17 |
| `--gutter` | `16px` | `16px` | account-page, add-account, app-shell, bubble-styles +24 |
| `--h` | — | — | fingerprint, own-sessions |
| `--hairline` | `#2a2a2a` | `#e2e2e2` | attached-columns, audio-level-row, avatar, call-dock +56 |
| `--hairline-width` | `1px` | `1px` | attached-columns, audio-level-row, avatar, call-dock +54 |
| `--hat-h` | — | — | hats, room-hats |
| `--header-height` | `52px` | `52px` | call-window-view, chat-list, chat-view, xml-console |
| `--hover` | — | — | tag-editor-sheet |
| `--icon-button` | `32px` | `32px` | shared-styles |
| `--level` | — | — | composer |
| `--lift` | — | — | composer |
| `--line-height` | `1.45` | `1.45` | chat-view, shared-styles |
| `--list-gutter` | `12px` | `12px` | blocked-strangers-card, calls-sheet, chat-list, chat-row-styles +4 |
| `--list-width` | `320px` | `320px` | chat-list |
| `--lock-manual` | `#22c365` | `#15793f` | secret-lock |
| `--lock-matrix` | `#0dbd8b` | `#0dbd8b` | secret-lock |
| `--lock-otr` | `#4ec27b` | `#28874e` | secret-lock |
| `--lock-smp` | `#4290f0` | `#1167d0` | secret-lock |
| `--lock-telegram` | `#6091ef` | `#2c6bed` | secret-lock |
| `--lock-unverified` | `#f9b806` | `#8b6704` | chat-view, secret-lock |
| `--members-width` | — | — | attached-columns |
| `--mention-dim` | — | — | message-row |
| `--menu-hover` | `#2a2a2a` | `#f0f0f0` | account-select, audio-level-row, call-log-row, call-window-view +34 |
| `--negative` | `#f26d6d` | `#d93025` | account-fields, app-shell, audio-level-row, backend-notice +45 |
| `--net` | — | — | address-tag, avatar, network-marks |
| `--nick-c` | `0.12` | `0.1` | hats, message-row, muc-details, room-hats |
| `--nick-l` | `73%` | `50%` | hats, message-row, muc-details, room-hats |
| `--note-size` | — | — | video-note |
| `--on-swatch` | — | — | theme-picker |
| `--pad` | — | — | sheet |
| `--positive` | `#4ec27b` | `#28874e` | account-fields, call-dock, call-log-row, call-view +18 |
| `--presence-chat` | `color-mix(in srgb, var(--positive) 60%, #ffffff)` | `color-mix(in srgb, var(--positive) 60%, #ffffff)` | chat-row-styles, contact-info, muc-details, overlays +1 |
| `--presence-recent` | `color-mix(in srgb, var(--positive) 50%, var(-…` | `color-mix(in srgb, var(--positive) 50%, var(-…` | chat-row-styles, contact-info, overlays, preferences |
| `--presence-xa` | `color-mix(in srgb, var(--warning) 50%, var(--…` | `color-mix(in srgb, var(--warning) 50%, var(--…` | chat-row-styles, contact-info, muc-details, overlays +1 |
| `--pull` | — | — | message-row |
| `--quote` | `#7fa6f5` | `#1d4fc4` | styled |
| `--radius-bubble` | `5px` | `5px` | bubble-styles, message-row, call-invite-row, room-invite-row |
| `--radius-card` | `6px` | `6px` | call-view, chat-list, chat-search-bar, chat-view +17 |
| `--radius-control` | `4px` | `4px` | account-fields, account-select, audio-level-row, backend-notice +64 |
| `--radius-sheet` | `6px` | `6px` | add-account, call-view, call-window-view, overlays +1 |
| `--radius-small` | — | — | trust-list |
| `--reaction-ring` | — | — | message-row |
| `--read-eye-opacity` | — | — | message-row |
| `--receipt` | `#ffffff` | `#ffffff` | message-row |
| `--receipt-edge` | `#1d4fc4` | `#1d4fc4` | — |
| `--reveal-w` | — | — | chat-list |
| `--ring` | `var(--hairline)` | `var(--hairline)` | chat-list, corner-mark |
| `--ring-width` | `1px` | `1px` | chat-list, corner-mark |
| `--scrim` | `rgb(0 0 0 / 36%)` | `rgb(0 0 0 / 36%)` | add-account, overlays, sheet |
| `--selection` | `#2e2e2e` | `#e9e9e9` | chat-list, column-divider, emoji-picker, hats +7 |
| `--self-aspect` | — | — | call-view |
| `--shadow-raised` | `0 1px 3px rgb(0 0 0 / 18%)` | `0 1px 3px rgb(0 0 0 / 18%)` | backend-notice, call-notice, captcha-notice, chat-view +8 |
| `--shadow-sheet` | `0 8px 32px rgb(0 0 0 / 28%)` | `0 8px 32px rgb(0 0 0 / 28%)` | add-account, call-view, call-window-view, chat-list +5 |
| `--sheet-body` | — | — | sheet |
| `--sheet-height` | — | — | sheet |
| `--sheet-width` | — | — | sheet |
| `--shield-cut` | — | — | shield |
| `--shield-edge` | — | `color-mix(in srgb, currentColor 58%, #000)` | shield |
| `--size` | — | — | avatar, corner-mark |
| `--surface` | `#1b1b1b` | `#ffffff` | add-account, attached-columns, avatar, backend-notice +49 |
| `--surface-2` | — | — | own-sessions |
| `--swatch` | — | — | theme-picker |
| `--text-dim` | `#a3a3a3` | `#696969` | app, account-fields, account-page, account-select +104 |
| `--text-on-accent` | `#ffffff` | `#ffffff` | call-view, chat-list, chat-picker, chat-row-styles +11 |
| `--text-on-negative` | `#121212` | `#ffffff` | app-shell, call-dock, call-view, call-window-view +5 |
| `--text-primary` | `#e9e9e9` | `#1b1b1b` | app, account-select, audio-level-row, bookmark-pages +59 |
| `--text-selection` | `#8ab4f8` | `#1d4fc4` | app, shared-styles |
| `--text-selection-text` | `#121212` | `#ffffff` | app, shared-styles |
| `--thread-width` | — | — | chat-view, thread-pane |
| `--tint` | — | — | avatar, message-row, muc-details |
| `--tint-h` | — | — | message-row, muc-details |
| `--tone` | — | — | contact-info |
| `--tool-button` | `28px` | `28px` | shared-styles |
| `--traffic-lights` | — | — | call-dock, call-view, chat-list, chat-view +3 |
| `--typing-ink` | — | — | typing-dots |
| `--wallpaper-fill` | `#242424` | `#e8eefb` | chat-view |
| `--wallpaper-ink` | `#ffffff` | `#2c6bed` | — |
| `--warning` | `#f0b04b` | `#d98c00` | call-dock, call-view, chat-row-styles, chat-view +15 |
| `--window-outline` | `color-mix(in srgb, var(--text-primary) 7%, tr…` | `color-mix(in srgb, var(--text-primary) 7%, tr…` | app |
| `--window-radius` | `12px` | `12px` | app |
| `--z-account` | `10` | `10` | add-account |
| `--z-chip` | — | — | xml-console-chip |
| `--z-dialog` | `40` | `40` | overlays |
| `--z-menu` | `30` | `30` | overlays |
| `--z-sheet` | `20` | `20` | chat-view, sheet |
<!-- css-vars:end -->
