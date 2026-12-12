# The app host: the shells' half

A webxdc app (XEP-0491), and later a gateway's web app, runs in an app
window of its own. That window holds our chrome page (`apphost.html`), and
the chrome holds the untrusted app in one cross-origin iframe. The UI half
(the chrome, the card, `webxdc.js`) is in `ui/`. This page covers the shells.

## Desktop (Tauri: `src-tauri/src/apphost.rs`, `apphost_logic.rs`)

| Command | Who may call it | What it does |
|---|---|---|
| `apphost_files {instance, files: [{name, mime, data}]}` | page windows | Keeps an xdc instance's files in memory: 64 MiB per instance, 256 MiB in total. |
| `apphost_open {instance, kind, title, url?, width?, height?}` → label | page windows | Opens the instance's window (`app-N`), or brings up the open one. |
| `apphost_send {label, message}` | the window that opened it | Sends a message down the chrome's channel. Messages wait until the chrome attaches. |
| `apphost_close {label}` | page windows | Closes the app window. |
| `apphost_attach {events: Channel}` | the chrome (`app-*`) | The channel the opener's messages come down. |
| `apphost_post {message}` | the chrome (`app-*`) | Sends a message to the opener as `apphost://message {label, message}`. |

When the window goes, the opener gets `apphost://closed {label}`. App windows
also close with their opener, and when the main window closes, hides or
quits.

`capabilities/apphost.json` grants `app-*` the last two commands and
nothing else: no `core:*` and no event permission. In Tauri 2.12 a JS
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
- The `profile` plugin's script (profile name, clock) runs in the main frame
  only (`js_init_script`), so the app's frame never gets it. `no-lookups`
  injects nothing.

## Android (`AppHosts.kt`, `AppHostActivity.kt`)

- Bridge calls: `AndroidShell.appHostFiles(json)`, `appHostOpen(json)` →
  `{label}`/`{error}`, `appHostSend(label, message)`, `appHostClose(label)`.
- Callbacks into the page: `window.__anotherAppHostMessage(label, message)`
  and `window.__anotherAppHostClosed(label)`.
- Each app gets its own activity and WebView. The chrome loads at
  `https://apphost.localhost/apphost.html`, served from the Rust side's UI
  bundle over JNI (`AppHosts.chromeAsset`/`chromeCsp`). The xdc files are at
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
| chrome: `tacky_send`, `tacky_ready`, `file_save`, `window.close`, `create_webview_window`, `apphost_open`, `apphost_send`, `event.emit` | refused by the ACL (tested here) | built, not run | built by cfg, not run |
| chrome: `event.listen` (backend frames, `apphost://message`) | refused; a backend frame emitted afterwards does not reach the chrome (tested here) | built, not run | built by cfg, not run |
| geolocation, notification, clipboard read | denied / denied / NotAllowedError (tested here) | built, not run | built by cfg, not run |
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

The iframe sandbox used is the design's
(`allow-scripts allow-forms allow-modals allow-same-origin`). The real
chrome (`ui/apphost.html`) must use the same attribute.

Android: built, not run (no device in the rig).
