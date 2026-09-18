# anotherim-js

**Status: target decided 2026-09-17 -- Tacky in the browser. Stage 1 in
progress; nothing here runs yet.**

An experimental browser client for the same backend the Qt and GTK clients
use: Tacky's Tcl under Emscripten in a Web Worker, the third host of the JSON
protocol. The thin shape below is kept only as the first milestone (stages 1-4)
and as the fallback if stage 5 fails its exit test.

## What this is, and what it is not

Not a redesign. Two properties of the existing architecture were put there for
exactly this:

- **The backend does not know what the UI is.** `anotherim-qt` links
  `libtacky.a`; `anotherim-gtk` spawns `tackyd-json`. Both speak the JSON
  protocol in PROJECT.md §4.5 (`["module","method",{args},token]`). A browser
  UI is the third host of that protocol, not a new protocol.
- **`another-xmpp-session` is sans-io.** Its `net` feature (blocking TCP, rustls,
  tungstenite) is optional, and the Cargo.toml comment names wasm as the reason
  to turn it off. The stream core is `feed(bytes)` / `take_output()` over
  either framing; RFC 7395 WebSocket framing (`Framing::Framed`) is already
  implemented and tested.

So **WebSocket support does not need to be added** to the protocol layer. In a
browser the WebSocket object belongs to JavaScript; what is needed is a shim of
roughly a hundred lines that passes received frames to `feed` and sends what
`take_output` yields. The byte-level API that PROJECT.md §7.3 rejects for the
Tcl binding is the right one here, because there is no other way to reach a
browser socket.

What *is* big is running Tacky's ~39,000 lines of Tcl in a browser. That is a
port, not a redesign, and it is the only genuinely uncertain part.

## Two possible shapes

| | Thin web client | Tacky in the browser |
|---|---|---|
| Backend | Rust wasm: session crate + a browser storage backend | Tcl 9 under Emscripten in a Web Worker, extensions ported, same `tackyd-json` protocol over `postMessage` |
| Business logic | reimplemented in JS/Rust, subset only | Tacky's, unchanged: MUC, MAM, carbons, roster, bookmarks, OMEMO glue, calls |
| Fits the project | no -- it rewrites what the project exists to keep | yes -- a third embedding of one backend |
| Risk | low; known tools | one hard unknown: Tcl's event loop under Emscripten (stage 5) |
| Recommended as | the first milestone (stages 1-4), useful either way | the target |

## Plan

Dependency-ordered. Each stage has an exit test; nothing is "done" by
inspection (PROJECT.md, opening note).

1. **Toolchain.** Not installed today: `emcc`, the Rust targets
   `wasm32-unknown-unknown` and `wasm32-unknown-emscripten`, `wasm-bindgen`.
   No browser can dial a TCP XMPP port, so the account's own service must
   offer RFC 7395 WebSocket.
   *Exit:* `cargo build --target wasm32-unknown-unknown` of an empty crate;
   `wscat -s xmpp -c wss://localhost:5281/xmpp-websocket` gets a stream open.

2. **Storage crate builds for wasm.** `another-xmpp-storage` depends on
   `rusqlite` with `bundled-sqlcipher` unconditionally, and the session crate
   depends on the storage crate for the `Storage` trait, so today *neither*
   builds for wasm32. Gate the `sqlite` module behind a default-on `sqlite`
   feature; the trait, models, ops and the `serde` feature stay unconditional.
   No behaviour change on desktop.
   *Exit:* `cargo build -p another-xmpp-session --no-default-features
   --target wasm32-unknown-unknown` succeeds; `cargo test --workspace` still
   47 passed.

3. **Session over a browser WebSocket.** A `web` transport (a module behind a
   `web` feature, or a sibling crate `another-xmpp-web`) over `web-sys`
   `WebSocket`, driving `Stream` with `Framing::Framed`, SCRAM via the
   existing `sasl` path (no channel binding: the browser owns TLS).
   *Exit:* a page reaches the `ready` event against a recorded WebSocket
   transcript replayed in-process and echoes a `<message/>` to itself. **Go/no-go for the rest.**

4. **Browser storage backend.** `impl Storage for IndexedDbStorage`. The trait
   is synchronous and `Send + Sync`; IndexedDB is asynchronous. Approach:
   in-memory state written through to an IndexedDB journal, with the
   durability watermark advancing on the IndexedDB commit callback, so ack
   gating (§5.1 of PROJECT.md) keeps its meaning. Cover accounts, `submit` /
   `watermark`, `module_state`, roster, PEP and the history calls.
   **There is no SQLCipher in a browser.** At-rest encryption, if wanted,
   is WebCrypto with a passphrase-derived key, later.
   *Exit:* the storage contract tests pass against the new backend under
   `wasm-bindgen-test`; a resume record survives a page reload.

5. **Tacky under Emscripten -- the crux; spike before anything below.**
   Build Tcl 9.0.3 (the tree zippy already downloads to
   `another-tacky/_build/deps/tcl9.0.3`) with `emcc`, in a Web Worker.
   The problem: Tacky is event-loop driven and `tackyd-json` sits in
   `vwait forever`; a browser thread cannot block. Two candidate fixes, try in
   this order: (a) a custom Tcl notifier whose "wait" returns to the worker's
   event loop and re-enters `Tcl_DoOneEvent` on the next JS event; (b)
   Emscripten Asyncify around the notifier's blocking call. Frames are the
   `tackyd-json` ones (`<len>\n<json>`), carried by `postMessage`.
   *Exit:* the worker answers `["account","list",{},1]` with
   `["result",1,[]]`. If neither fix works in reasonable effort, the web
   client falls back to the thin shape; stages 2-4 remain in use.

6. **Extensions for wasm.** Each keeps its Tcl command surface so the Tcl
   modules above it do not change:
   - `tclwuffs` -- pure C over wuffs/stb, compiles as is.
   - `aomemo` -- `another-omemo` + libomemo-c + OpenSSL under `emcc`; all
     three are known to build for Emscripten. Heavy but mechanical.
   - `axst`, and later `axs` -- the Rust FFI crate built for
     `wasm32-unknown-emscripten` (not `unknown-unknown`: it must link with
     the C Tcl), with the stage-4 storage backend behind it.
   - `acurl` -- reimplemented in JS (`EM_JS`) over `fetch`, same four commands,
     same result dict; files are Emscripten's virtual filesystem. `file.tcl`
     does not change.
   - `rtc` / `rtcma` -- a JS shim over `RTCPeerConnection` exposing the
     commands `calls.tcl` uses. `jinglesdp.tcl` already produces and consumes
     SDP, so signalling stays in Tcl and `another-rtc` is simply not built.
   *Exit:* `tests/run.tcl` inside the worker, one suite per worker; then a
   real OMEMO message to Conversations.

7. **The UI.** TypeScript (framework to be chosen), speaking the 49 methods
   `anotherim-qt` calls (the C++ side is the complete list, PROJECT.md §4.5).
   Same rules: every token gets a reply, `acc` is the account key,
   `storage.status` is checked early.

## Estimates and risk, honestly

- Stages 1-3 are a week-scale spike and are worth doing regardless of the
  decision below: they test the session crate against a real server for the
  first time and cost little.
- Stage 4 is a few days of careful work; its design (sync trait over async
  store) is the one place a shortcut would silently break ack gating.
- Stage 5 is unbounded until spiked. Budget the spike at a few days and stop
  at the exit test, pass or fail.
- Stage 6 is large but every piece is known technology; `aomemo` is the
  heaviest build, `rtc` the most JS.

## What does not change

Everything in PROJECT.md §2 and §10 stands. In particular Phase 2 for the
desktop clients (Rust owns the connection, Tcl gets stanza trees) proceeds as
designed; the wasm build shares the `axs` binding surface with it, which is
one more reason to keep that surface free of bytes and XML text.

## Layout, once code exists

```
anotherim-js/
  README.md          this file
  worker/            Tcl-under-Emscripten build, JS shims (acurl, rtc, rtcma)
  ui/                the TypeScript client
another-xmpp-web/    (sibling, Rust) web transport + IndexedDB storage backend
```

## Decision

**Tacky in the browser is the target** (user, 2026-09-17). The thin shape is
the first milestone, not the destination; stage 5 will be attempted.
Recorded in PROJECT.md §10.16.

## Stage 1 log

- 2026-09-17: the machine has Debian's `rustc` 1.95 without `rustup`, so no
  wasm target can be added without installing something (see the toolchain
  note below).
