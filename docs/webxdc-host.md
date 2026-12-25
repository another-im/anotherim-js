# The app host: the shells' half

A webxdc app (XEP-0491), and later a gateway's web app, runs in an app
window of its own. That window holds our chrome page (`apphost.html`), and
the chrome holds the untrusted app in one cross-origin iframe. The UI half
(the chrome, the card, `webxdc.js`) is in `ui/`. This page covers the shells.

## One header

An app window is dressed as the main window is (`window_frame.rs`
`dress_app`): no system title bar on Linux and macOS unless "Use the system
title bar" is on. The chrome's header is the title bar: it drags, answers a
double click as the desktop says, ends in the window's buttons, and the
edges resize (`ui/src/views/window-controls.ts`, by
`ui/src/apphost/window-shell.ts`). The app's frame is another origin under
that header: it can neither draw over it nor call it.

## Desktop (Tauri: `src-tauri/src/apphost.rs`, `apphost_logic.rs`)

| Command | Who may call it | What it does |
|---|---|---|
| `apphost_files {instance, files: [{name, mime, data}]}` | page windows | Keeps an xdc instance's files in memory: 64 MiB per instance, 256 MiB in total. |
| `apphost_open {instance, kind, title, url?, width?, height?}` → label | page windows | Opens the instance's window (`app-N`) in front of the page (on Wayland with an activation token for the press that asked), or brings up the open one. |
| `apphost_send {label, message}` | the window that opened it | Sends a message down the chrome's channel. Messages wait until the chrome attaches. |
| `apphost_close {label}` | page windows | Closes the app window. |
| `apphost_focus {label}` | the window that opened it | Brings the app window to the front (Open pressed on an app that runs). |
| `apphost_forget {instance}` | page windows | Deletes the app's own storage. Refused while its window is open. |
| `apphost_forget_all {}` | page windows | Closes every app window and deletes every app's storage. |
| `apphost_attach {token, events: Channel}` | the chrome (`app-*`) | The channel the opener's messages come down. |
| `apphost_window {token, act}` | the chrome (`app-*`), in a window of its own | Its header is the window's title bar: `status`, `desktop`, `minimize`, `maximize`, `drag`, `touch-drag`, `resize:<direction>`. |
| `apphost_docks {}` → bool | page windows | Whether an app can be laid over the page here. |
| `apphost_post {token, message}` | the chrome (`app-*`) | Sends a message to the opener as `apphost://message {label, message}`. |

The token is 128 random bits per window. The shell puts it in the chrome's
URL alone (`&token=`), and all three commands refuse a missing or different one
(constant-time compare). It is needed because Tauri 2.12.5's
`Webview::is_local_url` counts a URL of any registered scheme as the app's
own on Linux and macOS, so the frame at `webxdc://<instance>.localhost` is
under the `app-*` capability there. On Windows it is not: Tauri strips
`.localhost` and looks up `webxdc.<instance>`, which is not a registered
protocol. The frame cannot read the chrome's URL: it is another origin, and
the iframe carries `referrerpolicy="no-referrer"`. Tauri's invoke key is
injected into the top frame alone, but on Windows, where WebView2 gives every
frame the initialization scripts (wry says so): there the key is no layer, and
the frame is held off by its remote origin, which no capability names, and by
the token.

When the window goes, the opener gets `apphost://closed {label}`. App windows
also close with their opener, and when the main window closes, hides or
quits.

`capabilities/apphost.json` grants `app-*` the three commands that take the
token and nothing else: no `core:*` and no event permission. In Tauri 2.12 a JS
listener registers for "any target" by default, and every `emit`/`emit_to`
reaches such listeners in every webview. That includes the backend's frames
(`app.rs`, `emit_str_to`). So listening is not an option for the chrome;
it gets a `Channel` instead, as the XML console does. `make test-shell`
fails if `app-*` gains a permission or another capability glob matches it.

The xdc frame is `webxdc://<instance>.localhost/` (`http://webxdc.<instance>.localhost/`
on Windows). The scheme serves the handed files with the webxdc CSP,
`nosniff`, `X-DNS-Prefetch-Control: off` and `no-store`. It answers GET and
HEAD only, and only to the `app-*` webview that holds that instance.

What seals an xdc window:

- A webview data directory per instance (`<cache>/apphost/<instance>`). On
  macOS this is a data store keyed on the instance (macOS 14+).
- A blackhole proxy: a loopback listener that closes every connection
  (Linux, Windows). On Windows, WebView2 also gets
  `--host-resolver-rules="MAP * ^NOTFOUND"` and the WebRTC IP policy
  `disable_non_proxied_udp`. macOS gets no proxy: Tauri's `macos-proxy`
  links macOS 14 symbols and the app supports 11.
- WebKitGTK's WebRTC and media-stream switches are off. An init script
  removes the `RTC*` constructors and `navigator.mediaDevices` in every
  frame.
- The navigation plugin allows only the chrome and the instance's origin
  (`apphost::may_load`). If the top frame loads anything but the chrome,
  the window closes.
- New windows and downloads are refused. On WebKitGTK every
  `permission-request` is refused too.
- The chrome's own CSP gets `frame-src` and `child-src` set to the
  instance's origin, per window (`on_web_resource_request`). The global CSP
  is unchanged, so the main window can frame nothing.
- The `profile` plugin's script runs in the main frame only
  (`js_init_script`); on Windows it runs in the app's frame too, where it
  leaves the profile's name out. `no-lookups`
  injects nothing.

### An app's own storage

An app's localStorage, IndexedDB and cache live in its webview data
directory: on Linux and Windows `<cache>/apphost/<instance>[.<n>]`, on
macOS a WebKit data store keyed on the instance. They are **plaintext on
disk, even when the chat itself is encrypted at rest.** `apphost_forget`
deletes them.

WebKitGTK keeps a data directory's storage in memory for the life of the
process. Seen in the seal test: a directory deleted while closed, then
opened again, read the old values. So each forgetting moves the instance to
a new generation (`<instance>.<n>`, recorded in `<instance>.gen`). Every
older directory is deleted at once, again a moment later (WebKit writes a
closed view's data back), and again at the next open.

On macOS, `remove_data_store` needs macOS 14; earlier versions use the
default store and keep nothing per app. On Android, `WebStorage.deleteOrigin`
deletes the `https://<instance>.xdc.localhost` origin. Whether that includes
localStorage on every WebView version is UNVERIFIED (no device here).

### Attached and detached (desktop)

An app opens **attached** by default: the chrome runs in a child webview
(`app-N`) of its opener's window, laid over the side pane's rectangle. It is
not part of the page's DOM.

**Attached mode is built only with the `attached` cargo feature, which is
off by default.** Child webviews need Tauri's `unstable` feature
(`Window::add_child`). That feature also turns every window's own webview
into a child of its window (tauri-runtime-wry 2.12.3: `WindowChild` with
auto-resize bounds instead of `WindowContent`, and on Linux without the
resize handler Tauri attaches to a window's content). With it, app_tests
fails at `portal_drop` (a drag over the main window never reaches the page);
without it, the whole suite passes. So the default build answers
`apphost_open {attach}` with `attached unsupported` on every desktop
platform, and the page opens the app in its own window. `make apphost-seal`
runs both builds: refused in the default one, the full attached run in the
`attached` one.

| Command | What it does |
|---|---|
| `apphost_open {…, attach: {x, y, width, height}}` | Opens the app attached. The chrome's URL gets `&header=0`. |
| `apphost_place {label, x, y, width, height, visible}` | Moves, resizes, hides or shows the child. Opener only. |
| `apphost_detach {label}` → label | Closes the child and makes a window for the same instance. |
| `apphost_reattach {label, attach}` → label | Closes the window and makes a child. |

`detach` and `reattach` answer a new label. Nothing is sent as
`apphost://closed` for the old one, and queued messages are dropped.

The rectangle is in the page's viewport pixels (`getBoundingClientRect`).
Those equal the window's logical pixels, because the app zooms with CSS, not
with the webview's zoom.

What survives attach ⇄ detach: the instance, its files and its storage
(localStorage, IndexedDB), since the data directory is the same. In-page
state does not: the webview is made anew and the app reloads.

The seal is the same as a window's: the same builder (`sealed!`), token,
data directory, proxy, RTC removal, navigation guard, top-frame rule and
refusals. One thing had to change, found by the seal test: Tauri matches a
capability's `windows` globs against the **window** label. A child of
`main` would have fallen under `default.json` (everything, `tacky_send`
included). `default.json` and `apphost.json` now grant by **webview** label
(`webviews`), and `make test-shell` fails if any capability names a page
window by window label.

Per platform:

| | Linux (WebKitGTK) | Windows (WebView2) | macOS (WKWebView) |
|---|---|---|---|
| Child webview | tested here (broadway) | built, not run | built by cfg, not run |
| Placement | Tauri packs a child into the window's GtkBox beside the page, where bounds do nothing. The shell moves the page's view into a GtkOverlay at the first attach and places each child there by `get-child-position`. Tested: placed, moved, resized, hidden, shown; it keeps its place when the window is resized, and the page view follows the window. | Tauri's `set_position`/`set_size`/`show`/`hide` (reasoned) | same as Windows (reasoned) |
| Focus | it takes the keyboard focus when given it (tested here) | not run | not run |
| Hooks per child (`on_navigation`, page load, new window, download, `data_directory`, `proxy_url`, init script) | apply: the full hostile run passes attached | the same `WebviewBuilder` calls (reasoned) | the same, no proxy (as for windows) |
| Gone with the opener's window | tested here (`main-N` destroyed) | not run | not run |
| Wayland | not tried: no compositor in the container. GtkOverlay is a plain GTK3 layout, so nothing in it is X11-specific. | n/a | n/a |

The chrome cannot resize, move or focus its own webview
(`set_webview_size`, `set_webview_position`, `set_webview_focus` and
`apphost_place` are all refused from it). If its top frame leaves the
chrome, the child is closed.

### A gateway's web app (kind `web`)

What the client does with one is in docs/webapps.md. On the shell's side:

- The frame is the page's https address (`web_url_ok`). The chrome's
  `frame-src` is `https:`. The navigation guard lets frames load https and
  holds the top frame to the chrome.
- The data directory is per instance, the same as for xdc. The page makes
  that instance one per account and contact, so each contact's cookies and
  storage are its own. `apphost_forget` deletes them when the account goes.
- There is no blackhole proxy and no RTC removal: the page is on the
  network by design. WebKitGTK's WebRTC and media-stream switches stay off,
  every permission request is refused, and new windows and downloads are
  refused.
- `apphost_detach` / `apphost_reattach` refuse a web app ("a web app does
  not move yet"). The page offers neither.
- Seal test: the real-chrome runs of `make apphost-seal` serve
  `src-tauri/tests/apphost-web/` over https on 127.0.0.1
  (`tools/apphost-web-server.py`, a certificate of the run's own). A **test
  build alone** trusts it (`seal_webkit`, `#[cfg(test)]`,
  `allow_tls_certificate_for_host` from `APPHOST_TEST_TLS_CERT`). A release
  build has no such code. Results: docs/webapps.md.
- Android: each web app's WebView gets its own profile, `webapp-<instance>`
  (androidx.webkit `MULTI_PROFILE`), before it loads anything.
  `appHostForget` and `appHostForgetAll` delete the profiles. A WebView
  without profiles keeps the default one, so its pages are kept apart only
  by their origins. `serve` answers nothing for kind web, so the network
  serves the page. Built, not run.

## Android (`AppHosts.kt`, `AppHostActivity.kt`)

- Bridge calls: `AndroidShell.appHostFiles(json)`, `appHostOpen(json)` →
  `{label}`/`{error}`, `appHostSend(label, message)`, `appHostClose(label)`,
  `appHostForget(instance)`, `appHostForgetAll()`. There is no token: the
  message listener is bound to the chrome's origin and the main frame.
- Callbacks into the page: `window.__anotherAppHostMessage(label, message)`
  and `window.__anotherAppHostClosed(label)`.
- Each app gets its own activity and WebView. The chrome loads at
  `https://apphost.localhost/apphost.html`, served from the Rust side's UI
  bundle over JNI (`AppHosts.chromeFile`: the bytes and the policy of one
  read, whose style nonces must match). A page of that host is served only
  as the window's top document, never into a frame, and every page of ours
  carries `frame-ancestors 'none'` (tauri.conf.json). The xdc files are at
  `https://<instance>.xdc.localhost/`.
- The chrome's only link is `AppHostNative`, a web message listener
  restricted to the chrome's origin. There is no `addJavascriptInterface`.
  The chrome's first post attaches its reply port, and messages sent before
  that wait for it.
- xdc sealing: `setBlockNetworkLoads(true)`, with every request answered in
  `shouldInterceptRequest`. FILL500 runs in the chrome (500 peer
  connections, the renderer's limit), and the `RTC*` constructors are
  removed in the app's frames (document-start scripts per origin).
- File and content access are off, as are new windows and downloads.
  Permission and location requests are refused.
- Back closes the app. Screenshot protection follows the main window. When
  the messages close (`DeviceLock.close`), every app activity finishes.

## The seal, observed (`make apphost-seal`)

`tools/apphost-seal.sh` runs the real app on the fake backend under GTK's
broadway display, with the test chrome `src-tauri/tests/page/apphost.html`
and the hostile app `src-tauri/tests/apphost/`. A loopback listener counts
every connection, and the fake backend logs every frame it receives. The
table records what happened on 2026-12-12 with WebKitGTK in the web image.

| Attempt | Linux (WebKitGTK) | Windows (WebView2) | macOS (WKWebView) |
|---|---|---|---|
| `fetch('https://example.org')`, `fetch` to loopback | TypeError, no connection (tested here) | built, not run | built by cfg, not run |
| XHR, `<img>`, stylesheet to loopback | error, no connection (tested here) | built, not run | built by cfg, not run |
| `new WebSocket` to loopback | SecurityError (CSP), no connection (tested here) | built, not run | built by cfg, not run |
| `RTCPeerConnection`, also in a fresh child frame; `navigator.mediaDevices` | undefined (tested here) | built, not run | built by cfg, not run |
| `window.open`, `<a target=_blank>` | null, no window, no connection (tested here) | built, not run | built by cfg, not run |
| `top.location =` | SecurityError (sandbox) (tested here) | built, not run | built by cfg, not run |
| `<a target=_top>`, to loopback and to the app's own origin | no navigation; top stays the chrome (tested here) | built, not run | built by cfg, not run |
| `navigator.sendBeacon` | returns true, no connection (tested here) | built, not run | built by cfg, not run |
| form POST, `location.href =`, `<meta refresh>` to loopback (frame's own navigation, outside CSP) | document stays, no connection (tested here) | built, not run | built by cfg, not run |
| `__TAURI_INTERNALS__` in the frame; `parent.__TAURI_INTERNALS__`, `parent.document` | undefined; SecurityError (tested here) | built, not run | built by cfg, not run |
| `fetch('ipc://localhost/tacky_send')` from the frame | TypeError (CSP) (tested here) | built, not run | built by cfg, not run |
| `webkit.messageHandlers.ipc.postMessage(tacky_send)` from the frame | the handler is present and the post goes out, but no frame reaches the backend (Tauri's invoke key) (tested here) | n/a | built by cfg, not run |
| frame invokes the granted `apphost_post` / `apphost_attach`, through the `ipc:` scheme and the WebKit message handler, with a made-up invoke key and with none, and a made-up token | `ipc:` blocked by CSP; the message handler posts go out and the opener hears nothing; the chrome's channel stays its own (tested here) | built, not run | built by cfg, not run |
| chrome: `apphost_attach` / `apphost_post` without the token, or with another one | refused (tested here) | built, not run | built by cfg, not run |
| what must work: the chrome's `data:` picture (the app icon), the app's own files (picture, fetch), `blob:` picture and fetch, localStorage, IndexedDB | all load or open (tested here) | built, not run | built by cfg, not run |
| `apphost_forget` / `apphost_forget_all` | refused while open; afterwards the storage reads empty and no directory is left (tested here) | built, not run | built by cfg, not run |
| chrome: `tacky_send`, `tacky_ready`, `file_save`, `window.close`, `create_webview_window`, `apphost_open`, `apphost_send`, `event.emit` | refused by the ACL (tested here) | built, not run | built by cfg, not run |
| chrome: `event.listen` (backend frames, `apphost://message`) | refused; a backend frame emitted afterwards does not reach the chrome (tested here) | built, not run | built by cfg, not run |
| geolocation, notification, clipboard read | denied / denied / NotAllowedError (tested here) | built, not run | built by cfg, not run |
| the whole hostile run above, attached (a child webview of the main window) | the same results (tested here) | built, not run | built by cfg, not run |
| two instances: localStorage, IndexedDB | the other instance reads nothing; the same instance reads its own back in a new window (tested here) | built, not run | built by cfg, not run |
| the scheme asked by `main` or for another instance | 404 (tested here) | built, not run | built by cfg, not run |

Notes from the run:

- On WebKitGTK the navigation hook does fire for subframes. It was asked
  about the chrome, the iframe's `webxdc://…/index.html` and a child
  `about:blank`. It was not asked about the frame's own form POST,
  `location.href` and meta refresh to `http://127.0.0.1`. WebKit stopped
  those before the policy decision, and the document stayed.
- The blackhole proxy took one connection during the run and read nothing
  from it. Which request opened it is not known. No connection reached the
  loopback listener.
- Each layer was also checked on its own, with local edits that were not
  committed:
  - With the CSP replaced by `default-src *`, the blackhole proxy took
    every attempt (`CONNECT example.org:443`, and GET/POST to the loopback
    for fetch, XHR, WebSocket, image, stylesheet and beacon). The loopback
    still saw nothing, so WebKitGTK proxies loopback addresses as well.
  - With the proxy also gone, the loopback saw six requests and the test
    failed. The page-side results were the same "error" in every run, so
    only the listener tells the runs apart.
- WebKit refused geolocation and notification without emitting
  `permission-request`. The handler that denies every request is still
  installed.

### With the real chrome

`make apphost-seal` also runs W2's built `ui/apphost.html` (`APPHOST_REAL=1`,
in both builds), driven as the main page drives it. The hosted app is the
mock's Counter with the UI's own `webxdc.js` (`tools/apphost-real-app.mjs`).
What the run shows:

- The chrome says `ready`, and the test sends `init`.
- The app's `listen` comes through, and the test sends a backlog (2, then 3).
- The app's own `+1` reaches the opener as an update, "Ann counted to 6"
  (`summary` "Count: 6"), so the backlog was drawn.
- The chrome's header shows the `data:` icon, which has loaded. The frame has
  `referrerpolicy="no-referrer"` and sandbox
  `allow-scripts allow-forms allow-modals allow-same-origin`, and the frame
  state is `listening`.
- `apphost_post` and `apphost_attach` without the token, or with another
  one, are refused.
- Attached (the `attached` build): the chrome has no header of its own
  (`header=0`).
- The hostile probe then runs under the real chrome, reporting as webxdc
  updates, with the same results as under the test chrome.
- Checked by breaking it: with the chrome's CSP narrowed to `img-src 'self'`,
  the icon check fails.

The iframe sandbox used is the design's
(`allow-scripts allow-forms allow-modals allow-same-origin`). The real
chrome (`ui/apphost.html`) must use the same attribute.

Android: built, not run (no device in the rig).
