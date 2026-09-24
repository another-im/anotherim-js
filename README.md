# another-im-js

**One UI, two shells.** A web client for another.im, and the Tauri desktop app
built from the same code. Both are hosts of the JSON protocol the Qt and GTK
clients already speak (PROJECT.md §4.5) — neither reimplements the backend.

```
             ui/              TypeScript + lit, no framework beyond it
              │               one Transport interface, three implementations
   ┌──────────┼──────────┐
   │          │          │
 mock      tauri       worker
in-page   libtacky.a   Tcl 9 under Emscripten
(dev)     (desktop)    (browser — the interpreter runs; Tacky next)
```

| | Status |
|---|---|
| The UI | **runs.** 154 tests, type-clean; files, thumbnails and calls in the browser |
| Mock backend | **runs.** Answers the protocol in-page, including for methods it does not have |
| Tauri desktop shell | **runs.** Links `libtacky.a`, boots a real interpreter, connects to a real server; 6 tests against it |
| Push, notifications, PWA | **built.** Web Push through another-fpush, sealed summaries, installable; desktop notices over D-Bus. [docs/push.md](docs/push.md) |
| Estonian edition | **built.** `make build EDITION=eesti` (and `web`, `app`, `bundle`): the state sign-in as the one way in (no JID form; a custom broker address folded under the button) -- a loopback redirect in the desktop shell, the page as its own redirect in a browser -- the welcome screen, the profile screen, the contacts-first gate; tested against a stand-in broker, not a real one. [docs/eesti-edition.md](docs/eesti-edition.md) |
| Browser backend (wasm) | **spiked, and it works.** Tcl 9.0.3 runs under Emscripten in a Web Worker without blocking it; `make test-worker`. Tacky on top of it is next |

## Why this shape

Two properties of the existing architecture were put there for exactly this:

- **The backend does not know what the UI is.** `another-im-qt` links
  `libtacky.a`; `anotherim-gtk` spawns `tackyd-json`. Both exchange
  `["module","method",{args},token]` frames. A browser window and a Tauri
  window are the third and fourth hosts of that protocol, not new protocols.
- **`another-xmpp-session` is sans-io.** Its `net` feature is optional, and
  RFC 7395 WebSocket framing (`Framing::Framed`) is already implemented and
  tested.

So the UI is written against *frames*, and which backend produces them is one
decision in one function (`ui/src/main.ts`). That is why the desktop app exists
before the browser backend does: the same UI, a different pipe.

## Tcl in the browser

Stage 5's question was whether Tcl's event loop can run in a browser thread.
It can. `worker/` holds the answer and the proof:

```sh
make worker        # build Tcl 9.0.3 with emcc (needs emscripten)
make test-worker   # the exit test, under node
make worker-serve  # the same thing in a real Web Worker, in a browser
```

```
 ok  interpreter created -- ok interpreter created, Tcl 9.0.3
 ok  eval returns a result -- ok 42
 ok  vwait returned -- ok vwait returned fired after 301ms
 ok  the timer actually waited -- 301ms
 ok  JS kept running during vwait -- 29 timer ticks while Tcl waited
 ok  vwait forever returned -- ok left vwait forever with stopped from JS
 ok  it was JS that ended it
 ok  JS kept running during vwait forever -- 19 ticks
```

The third-from-last line is the one that decides it. A busy-wait would satisfy
"after fires" and "vwait returns"; only a JS timer that keeps ticking *while*
`vwait` is on the C stack shows the thread was really handed back.

**How it works**, in two pieces, both small:

- `another-tcl-libs/tclemnotify/` replaces Tcl's notifier through `Tcl_SetNotifier` — the
  same public hook `tclXtNotify.c` uses, so Tcl itself is not patched. Where a
  Unix notifier blocks in `select`, this one calls `emscripten_sleep`, and
  Asyncify unwinds the whole C stack back to the JavaScript event loop for the
  duration.
- **Traffic is pulled, not pushed.** JavaScript cannot call into the
  interpreter while it is suspended, so anything the host wants Tcl to see is
  queued in JS and drained by a pump that the notifier runs on Tcl's own stack
  between waits.

Two things had to be learned by running it, and both are in the code as
comments because neither is guessable:

- **A `ccall` from a JS timer into a waiting interpreter never arrives.** The
  first version stopped `vwait forever` that way and hung. `spike.c` keeps that
  function, renamed `spike_stop_the_wrong_way`, as the thing not to do.
- **The pump must queue a Tcl event, not just set a variable.**
  `Tcl_DoOneEvent` in blocking mode does not return until it has processed
  something, and `vwait` only re-tests its variable between calls to it. Setting
  the variable from the pump left `vwait forever` waiting on a variable that was
  already set. `Tcl_QueueEvent` fixes it — the same shape `axs.c` uses to
  deliver stanzas.

What this does **not** yet do: run Tacky. That needs Tcl's script library, the
four extensions and the storage layer under `emcc` (plan stage 6). What it does
do is retire the risk that none of that would be worth building.

## Running it

Node 24 and npm are needed for the UI; the desktop app also needs Rust,
`libwebkit2gtk-4.1-dev`, and `another-tacky` built beside this checkout.

```sh
make ui-install       # once
make dev              # vite dev server, mock backend, http://localhost:5173
make test             # UI tests, the Tauri shell's, and the wasm worker's
make check            # tsc --noEmit
```

The web client — the UI with the wasm backend behind it, ready for any static
server. `emcc` is needed for this one:

```sh
make web              # -> dist/web, a self-contained static tree (~16MB)
make web-serve        # the same, served on http://localhost:8000
make web-smoke        # loads dist/web in headless Chromium and checks it boots
```

`web-smoke` needs a Chromium on `PATH` (`CHROME=` names another). It is the
only test that runs a browser, and it is there for the one seam nothing else
reaches: `worker/web/tacky-worker.js`, module-worker loading, and whether the
Emscripten output finds its `.wasm` and `.data` where the build put them.

`dist/web` runs the backend in a Web Worker and needs no server of its own;
`tools/serve.py` exists because Python's `http.server` has no MIME type for
`.wasm`, which costs you streaming compilation and a confusing console warning.
`?backend=mock` falls back to the in-page stand-in.

The desktop app:

```sh
make -C ../another-tacky lib     # produces dist/libtacky.a, if it is not there
make app                         # builds ui/dist, then runs the Tauri window
```

`make app` rebuilds the UI first because the window loads `ui/dist` — there is
no dev server behind it, deliberately. A vite build takes under a second, and a
`devUrl` pointing at a server that is not running is how you get WebKit's
unhelpful "Operation was cancelled" instead of an app.

For UI work, `make dev` in a browser against the mock is faster than either.

### It shares a store with another-im-qt, and only one may hold it

The shell starts taco with `-transient 0` and **no** `-config-dir`, which is
exactly what `another-im-qt` does: both use tacky's own store under
`~/.config/tacky`, so an account added in one is there in the other.

They cannot run against it at the same time, and since 2026-09-18 they no
longer can by accident: taco takes an exclusive lock on the profile directory
when it opens one, so the second client refuses to start and says who holds it.

```
~/.config/tacky is already open by another-im-qt (pid 4711).
This profile is shared, including the XMPP resource, so two would knock each
other offline. Close the other one, or start this with a profile of its own:
-config-dir DIR.
```

The collision it prevents is not self-correcting, which is why it is refused
rather than recovered from. taco keeps a stable per-account resource
(`tacky.<hex>`) in that store, so two clients sharing it connect as the same
full JID and the server kicks one session —

```
another.im:5222: stream error: conflict
another.im:5222: stream error: undefined-condition
```

— and taco's answer to `<conflict/>` is to mint a fresh resource and persist
it, *into the same shared store*, where the rival reads it. The two can never
diverge, so they knock each other off indefinitely. The lock is a `flock(2)`
held for the life of the taco instance (`another-tcl-libs/axst/axst.c`), so the
kernel releases it however the holder dies; there is no stale lock to clear.

Launching the app twice cannot happen (a second launch focuses the first
window and exits). Running it beside the Qt client is the deliberate case, and
wants its own store:

```sh
./src-tauri/target/debug/anotherim \
    --config-dir ~/.config/another-im-js \
    --data-dir   ~/.local/share/another-im-js \
    --cache-dir  ~/.cache/another-im-js
```

Anything on the command line is appended to taco's own options, so every flag
`tackyd-json` takes — `--debug-level`, `--debug-file`, `--transient 1` for a
throwaway session — works here too.

### The webview reaches `https:` for media, and nothing else new

`src-tauri/tauri.conf.json`'s `connect-src` lists `https:`, which it did not
until 2026-09-18. Attachments are fetched by the *page*, with
`XMLHttpRequest` (`ui/src/protocol/http.ts`), from whichever host the sender's
upload service happens to be -- discovered per account at runtime, so it cannot
be narrowed to a hostname here.

Without it every remote image, voice note and file silently failed to arrive in
the desktop shell, and nowhere obvious said why: a CSP-blocked request looks
exactly like an unreachable host, `status: 0` with no response line, and a
release webview has no devtools to show the violation. `img-src` already
allowed `https:`, so a plain `<img>` loaded while the fetch that feeds the
cache and the decryption did not -- which is what made it look like nothing was
happening rather than something failing.

Only `connect-src` changed, and only by `https:`. The XMPP connection itself is
not affected either way: it belongs to the backend, not the webview.

`--debug-level debug` traces this end to end (see *Running it*); a blocked
request shows as `GET: transport error ... status=0`, a working one as
`GET: answered ... status=200`.

## Layout

```
ui/                     the client, and the only place any UI lives
  src/protocol/         the JSON protocol: frames, row types, the typed API
    frames.ts           the three inbound shapes and the two outbound ones
    backend.ts          tokens in, promises out; events fanned to subscribers
    transport.ts        the seam: start / send / stop
    tauri-transport.ts  invoke + listen, to the desktop shell
    worker-transport.ts postMessage, to the Emscripten worker (stage 5)
    lenpipe.ts          <len>\n<json> framing, as tackyd-json writes it
    mock/               an in-page backend, so the UI can be built and tested
  src/state/store.ts    the one place events become view state
  src/state/calls.ts    the page's half of a call: the RTCPeerConnection,
                        fed SDP by the backend (stage 6)
  src/state/uploads.ts  the page's half of a file transfer (stage 6)
  src/state/attachments.ts  fetching, decrypting and caching what arrives
  src/views/            lit components
  src/styles/theme.css  the nine palettes, transcribed from Theme.qml
  test/                 154 tests: protocol, framing, components, a full boot,
                        and both page-side seams against a stub backend
src-tauri/              the desktop shell
  src/lib.rs            a safe binding over embed/tacky.h
  src/main.rs           two commands and one event; no business logic
  tests/embed.rs        boots a real interpreter out of libtacky.a
worker/                 the browser backend
  (../../another-tcl-libs/tclemnotify/  the Tcl notifier for Emscripten:
                        sleep instead of select -- ours, but not this
                        client's, so it lives with the other Tcl C code)
  src/spike.c           the event-loop exit test's C half
  src/tclboot.c         the same interpreter, with its script library
  test/spike.mjs        the event-loop exit test, under node
  test/boot.mjs         package require, and what the frontier still needs
  web/                  the event-loop test in a real Web Worker
```

Everything that belongs to another repository — the upstream changes this work
needed, the traps it turned up, and what is left of the browser backend — is in
the workspace's `PROJECT.md` (§7.6 for the plan, §9 for the traps, §10.26–28
for the decisions). There is no `TODO.md` here any more: a second list drifts
from the first.

## What was taken from where

The Converse.js fork in `../anotherim-web` is a source of three things and
nothing else — its models, its plugins and its Strophe stack are not used:

- **the form controls.** `ui/src/views/data-form.ts` follows Converse's
  `src/templates/form_*.js` — a label, a description as small print, a fieldset
  per checkbox, the XEP-0221 media field drawn above its answer box;
- **the call card.** `ui/src/views/call-card.ts` follows
  `src/plugins/jingle/templates/call.js` and its `CALL_STATES`: five states,
  the same actions per state, the same habit of letting an ended card linger
  before it removes itself. What Converse's card does not have is the lock:
  the backend seals the DTLS fingerprint with OMEMO and opens the peer's
  (`calls.tcl`, "OMEMO-verified DTLS"), and `calls <Encryption>` tells the
  card which of the peer's devices sealed it and how far that device is
  trusted -- amber for a key not yet verified, plain for a trusted one;
- **the WebRTC shape.** Converse's `rtp.js` owns an `RTCPeerConnection` and
  `sdp.js` converts Jingle to SDP and back. Here `jinglesdp.tcl` already does
  the conversion, so `ui/src/state/calls.ts` is the peer-connection half
  alone, fed SDP by the backend (plan stage 6).

The **type-to-control mapping** in the form renderer is *not* Converse's. It is
`another-im-qt/DataForm.qml`'s, because that is what our backend's `form_field`
rows mean: `fixed` → prose, `boolean` → a tick, `text-multi` → a block,
`list-single` → a choice, `list-multi` → ticks, anything else → a line. An
unknown type draws a line rather than refusing the form: a form is the server's
questions, and refusing one we do not recognise would lock the user out of a
server we could otherwise register with.

The **palette** is `another-im-qt/Theme.qml`'s — the same nine names, the same
twenty tokens, the same hex values, so a palette added there can be added here
by copying one block. `conversations` is the light default and `midnight` the
dark one, picked from `prefers-color-scheme`, as `Theme.qml` does.

## The plan, and where it stands

Dependency-ordered. Each stage has an exit test; nothing is "done" by
inspection.

1. **Toolchain.** `rustup target add wasm32-unknown-unknown` — **done**. No
   browser can dial a TCP XMPP port, so a browser account's service must offer
   RFC 7395 WebSocket; that is a deployment fact, not a task.
2. **Storage crate builds for wasm.** **Done 2026-09-18** (PROJECT.md §10.27):
   the SQLite backend is behind a default-on `sqlite` feature and the
   chat-history vocabulary moved to `another-xmpp-storage/src/history.rs`.
3. **Session over a browser WebSocket.** **Done 2026-09-18.** A second driver
   in `another-xmpp-session/src/browser.rs` behind a `browser` feature, beside
   `runner.rs` and sharing `src/api.rs` with it, rather than the new crate
   planned here — the `web-sys` isolation that would have justified one does
   not apply under `emcc`, and a separate crate would have duplicated ~800
   lines of transport-independent FFI glue (PROJECT.md §10.31).
4. ~~**Browser storage backend.**~~ **Not needed.** SQLite compiles under
   `emcc` and runs — file-backed, WAL and all — so the browser reuses the whole
   storage crate, history SQL included (PROJECT.md §10.30). Persistence is now
   a filesystem choice (IDBFS + an explicit `FS.syncfs`), not a second
   backend.
5. **Tacky under Emscripten — the crux.** **The event loop is spiked and
   works** (above): Tcl 9.0.3 runs in a Worker, `vwait forever` included, and a
   message from the page ends it. What is left is not research — it is Tcl's
   script library, taco's own scripts, and stage 6's extensions.
6. **Extensions for wasm.** `axst`, `axs` and `aomemo` are built and driven;
   `acurl` and `tclwuffs` are refusing stubs in `worker/tcl/stubs` and both are
   now unreachable from a browser rather than pending.

   `aomemo` was the one that had to be compiled, because nothing in a browser
   is a double ratchet. `acurl` is not being replaced at all: rather than draw
   a libcurl shape around `fetch`, **the seam moved** (2026-09-18). The backend
   answers the half of a file transfer that is XMPP -- `message uploadSlot`,
   which is disco plus the XEP-0363 IQ, plus the one thing only it knows,
   whether the chat wants the bytes encrypted -- and the page does the PUT, the
   GET, the XEP-0454 AES-GCM and the caching with `XMLHttpRequest`,
   `crypto.subtle` and the Cache API. `message sendFile` then takes the
   finished URL, and every part of *sending a message* stays where it was.
   Nothing of the file crosses into the wasm heap.

   `rtc`/`rtcma` went the same way (2026-09-18): not a shim, a **media
   engine** switch in `calls.tcl`. Started with `-media remote`, as the worker
   starts it, the backend keeps every line of the signalling -- XEP-0353,
   Jingle, `jinglesdp.tcl`, XEP-0215 -- and sends the SDP across the pipe as
   `calls <MediaOpen>`/`<MediaRemote>`/`<MediaCandidate>`/`<MediaClose>`;
   `ui/src/state/calls.ts` holds the `RTCPeerConnection` and answers with
   `localDescription`, `localCandidate`, `mediaState`, `mediaFailed`. Audio
   and video both, and video *only* here: `rtcmv` has no source, so the native
   engine -- which the desktop shell keeps, since `libtacky.a` links it and
   Debian's WebKitGTK has no `RTCPeerConnection` -- is audio only (PROJECT.md
   §10.36). `make dev` has a loopback peer in the mock, so a call there really
   connects and you hear yourself. `tclwuffs` is thumbnails, and the browser makes
   its own with `createImageBitmap` and an `OffscreenCanvas` -- the ones that
   matter, though, are not derived at all: the client speaks **XEP-0385
   (SIMS)** with **XEP-0264** thumbnails carried as **XEP-0231** Bits of
   Binary, so a picture draws before any HTTP request exists. An encrypted
   share sends none, because SIMS sits outside the encryption (PROJECT.md
   §10.35).
9. **The host.** **Done 2026-09-18.** `worker/src/tacky.c` boots the
   interpreter, sources `another-tacky/bin/tackyd-embed.tcl` verbatim, and
   carries lenpipe frames to the page over `postMessage`; `ui/public/tacky/`
   holds the worker and the wasm. The one thing that stood between it and a
   real connection -- an account had nowhere to keep a WebSocket URL, and
   `connection.tcl` configured the session with a host and a port -- closed
   on 2026-09-22: storage schema v5 gives `accounts` a `websocket_url` column,
   `account.tcl` stores it (`websocket_url`), `connection.tcl` hands it to the
   session as `-url`, and the sign-in sheet asks for it under "Advanced"
   (PROJECT.md §6 row 16). XEP-0156 discovery, so nobody has to type it, is
   still to come.
7. **The UI.** **Done enough to use**, and it came first rather than last,
   because it is the only stage that depends on nothing upstream. It speaks the
   49 methods another-im-qt calls, typed, in `ui/src/protocol/api.ts`.
8. **The Tauri shell.** Not in the original plan; added 2026-09-18 once the
   desktop app was decided. **Done**: it links `libtacky.a`, starts a real
   interpreter, and answers `["account","list",{},1]` with `["result",1,[]]`.

## Four things learned by running it

The first two belong upstream, and are recorded in PROJECT.md §9:

- **The archive's symbols must not be exported.** `libtacky.a` carries tdom's
  bundled expat, so the binary exported 69 `XML_*` symbols, and
  `libfontconfig.so.1` bound to them during GTK startup instead of to
  `libexpat.so.1`. The window segfaulted before any of our code ran, with no
  message. `-Wl,--exclude-libs,ALL` fixes it here; another-im-qt exports the
  same symbols and has the same latent exposure.
- **A message can arrive twice.** `message <New>` and a re-read of the history
  both report a row, and the store appended both, so a sent message showed up
  twice whenever a `conn <State> connected` re-read raced it. Messages are now
  merged by timestamp. A test pins it.
- **`taco_type`'s `-transient` defaults to 1.** A shell that starts the backend
  with no arguments therefore keeps every store in a temporary directory that
  vanishes with the process: the app looks like it works, and forgets the
  account, the roster and every message. `-transient 0` is not optional.
- **`storage.status` answers with a bare string**, not an object —
  `plaintext`, `unlocked`, `locked`, `pending-encrypt`, `pending-decrypt`. The
  first version of the gate read a `.state` property off it, which is
  `undefined` on a string, so the gate opened on a store that might still have
  been locked. `src-tauri/tests/embed.rs` now pins the shape against a real
  interpreter, which is where a mock could never have caught it.

## Decisions

- **Tacky in the browser is the target** (user, 2026-09-17), recorded in
  PROJECT.md §10.16. The thin Rust+JS shape is the fallback, not the
  destination.
- **The Tauri shell embeds `libtacky.a`** (user, 2026-09-18) rather than
  reimplementing the protocol surface in Rust — the reasoning is PROJECT.md §1's:
  the backend is ~230 methods of working business logic, and replacing the
  floor under it was ten times smaller than rewriting it.
- **The UI lives here and serves both shells** (user, 2026-09-18): `ui/` plus
  `src-tauri/` in one tree, one browser build and one desktop app.
- **No test servers.** Verification is in process, always.

## Packaging the desktop shell

| | |
|---|---|
| Linux AppImage | `make bundle-appimage` (in the workspace's `tauri` container) → `dist/` |
| Linux Flatpak | from the workspace: `make docker-flatpak FLATPAK_TARGETS=tauri`; the manifest and its helpers are in `flatpak/` |
| macOS | `make bundle-macos` on a Mac, after `make -f build.mk libtacky` in the workspace; or `make mac-tauri` from anywhere with ssh to one |
| Windows | `make bundle-windows` on Windows, with Rust's `x86_64-pc-windows-gnu` and `another-tacky/dist/libtacky-win.a` from `make docker-windows` |

BUILD.md's "The Tauri desktop shell" section has the details and the state of
each.
