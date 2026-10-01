# anotherim-web

**One UI, two shells.** A web client for another.im, and the Tauri desktop app
built from the same code. Both are hosts of the JSON protocol the Qt client
already speaks (README.md §4.5) — neither reimplements the backend.

```
             ui/              TypeScript + lit, no framework beyond it
              │               one Transport interface, three implementations
   ┌──────────┼──────────┐
   │          │          │
 mock      tauri       worker
in-page   libtacky.a   Tacky under Emscripten
(dev)     (desktop)    (browser — `make web`)
```

| | Status |
|---|---|
| The UI | **runs.** 1027 tests in 78 files, type-clean; at parity with anotherim-desktop's features ([docs/porting-from-qt.md](docs/porting-from-qt.md)), files, thumbnails and calls in the browser |
| Mock backend | **runs.** Answers the protocol in-page; a request for a method it does not have gets an `error` reply naming it, not silence |
| Tauri desktop shell | **runs.** Links `libtacky.a`, boots a real interpreter, connects to a real server; 6 tests against it |
| Push, notifications, PWA | **built.** Web Push through another-push-server, sealed summaries, installable; desktop notices over D-Bus and UnifiedPush for the closed app. [docs/push.md](docs/push.md) |
| Delivery check | **built.** On the first run, and in Preferences: will a message reach this device while the app is closed -- push, a background mode (Android's foreground service and battery exemption, the desktop's hide-on-close and autostart), or only while open -- with the fix for this platform. [docs/delivery.md](docs/delivery.md) |
| One client | **since 0.14.** The Estonian edition is gone: the organisation sign-in is one of every build's buttons, the profile screen and the contacts-first preference are everyone's, and a build for one deployment is `AUTH_SOURCES=sso SSO_BROKER_URL=…`. [docs/one-client.md](docs/one-client.md)
| Calls on Android | **built, untested on a phone.** A ringing call in the background or over the lock screen is a `CallStyle` notification with the call ringtone and a full-screen activity; a `voip` push rings before the backend has connected and is reconciled with the propose; a call that is up is a `phoneCall` foreground service with its own notification, audio focus and a speaker switch; Answer, Decline and Hang up reach the backend past a sleeping page. Telecom is a described follow-up. The web and desktop call UI is unchanged. [docs/android-calls.md](docs/android-calls.md) |
| Browser backend (wasm) | **runs.** Tacky itself — Tcl 9.0.3, its extensions, the sqlite3 Tcl package (plain SQLite, no codec) and the Rust core with the session's browser driver and the keyring — in a Web Worker; `make web` builds it, `make test-worker` runs its five exit tests under node, `make web-smoke` boots it in a browser |

## Build-time knobs: `AUTH_SOURCES` and `MODULES`

Two make variables shape a build, both passed down by the superproject's
`make another-im-web` and read by vite as `VITE_*`
(`ui/src/edition.ts`; anotherim-desktop takes the same two as CMake's
`ANOTHER_QT_AUTH_SOURCES` and `ANOTHER_QT_MODULES`), since 2026-09-25:

- **`AUTH_SOURCES`**: the sign-in buttons of the welcome card
  (`ui/src/views/signin-card.ts`, the flow both clients share), a comma
  list of `xmpp` (*Log in with Jabber* and *Create an account*: a username
  on a chosen server -- `another.im` by default, *Another server…* for any
  other -- a password, the in-band registration, the device-link code) and
  `sso` (*Sign in via SSO*: the sign-in through the
  build's broker, `SSO_BROKER_URL`, with *Another broker…* on the screen the
  way the Jabber screen chooses its server). **Both by default in every
  build.** A locked-down build for one deployment is `AUTH_SOURCES=sso
  SSO_BROKER_URL=https://sso.example.ee`; nothing on the release page is
  built that way.
- **`MODULES`**: the optional feature areas, a comma list out of `calls`,
  `transports`, `threads`, `secret`, `stickers`, `backup` and `lock`;
  **unset, every one**. WebXDC, MUC3 channels, the wallet and payments,
  and group calls with voice channels are on the `experimental` branch
  only (the superproject's docs/STABILIZE.md). A module that is off is
  not registered and not bundled (`ui/src/views/features.ts` imports it
  behind the `__MODULE_<NAME>__` define vite sets from the list), and
  the shared views hide its buttons and sections (`modules` in
  `edition.ts`). `stickers` names nothing in this client yet.

    make build AUTH_SOURCES=xmpp,sso MODULES=calls,backup,lock

## Why this shape

Two properties of the existing architecture were put there for exactly this:

- **The backend does not know what the UI is.** `anotherim-desktop` links
  `libtacky.a` and exchanges `["module","method",{args},token]` frames with
  it; `tackyd-json` speaks the same frames over a pipe, and the iOS client is
  moving onto the same archive (anotherim-swift/TACKY-MIGRATION.md). A browser
  window and a Tauri window are two more hosts of that protocol, not new
  protocols.
- **`tacky-xmpp` (the session crate) is sans-io.** Its `net` feature is optional, and
  RFC 7395 WebSocket framing (`Framing::Framed`) is already implemented and
  tested.

So the UI is written against *frames*, and which backend produces them is one
decision in one function (`ui/src/main.ts`). That is why the desktop app
existed before the browser backend did: the same UI, a different pipe.

## Tcl in the browser

Stage 5's question was whether Tcl's event loop can run in a browser thread.
It can. `worker/` holds the answer and the proof:

```sh
make worker        # build the event-loop spike with emcc (needs emscripten)
make test-worker   # the worker's five exit tests, under node: this spike,
                   # then boot, omemo, connect (against an in-process peer), host
make worker-serve  # the spike in a real Web Worker, in a browser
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

The spike is kept as the smallest reproduction of that result. The same
notifier now carries Tacky itself: `worker/src/tacky.c`, with Tcl's script
library, the extensions and the storage layer under `emcc` (stages 6 and 9
below).

**What "stored" means in the worker.** The store is the sqlite3 Tcl package
-- SQLCipher's amalgamation and its `tclsqlite.c` compiled under `emcc`
without the codec, the same two files the desktop's package is built from
(the superproject's `docs/LOCALSTORE.md` §2) -- and Tacky's own
`tackystorage.tcl` and history SQL run on it unchanged. `worker/js/fsync.js`
makes Emscripten's `fd_sync` a no-op (it is asynchronous and unwinds the
whole stack on every SQLite commit), so the store lives in MEMFS/IDBFS and
`tacky_persist_loop` in `worker/src/tacky.c` copies it to IndexedDB every
5 s. A commit is therefore in the file at once and on disk only after the
next copy. The ack follows the copy, not a guess: the core defers the
`<a h='N'/>` for every inbound stanza until the host says `durable`
(LOCALSTORE.md §4), and the worker says it after a copy that *succeeded* --
a receipt, so a stanza a closed tab may not have kept is never acked; a copy
that failed releases nothing. A memory-only session (no IndexedDB: a private
window, node) has nothing to copy and releases on the same timer, since
nothing later could make its store safer (`tacky.c`, "the persistence loop").

## Running it

### Building from a clean clone

This repository builds by itself: the backend is the nested submodule
`tacky/` (libtacky, pinned; `.gitmodules` has its URL), and `docker/` is this client's own build image. From a
clone and nothing beside it:

```sh
git clone --recurse-submodules ssh://git@dev.another.im:3022/another-im/anotherim-web.git
cd anotherim-web
make docker-build       # the backend, dist/web, the web tarball, the AppImage
```

`make docker-build` needs git and docker or podman on the machine and
nothing else. On this side it makes sure the backend's one third-party
submodule is there (`tacky/tacky-media/third_party/libdatachannel`, which a
recursive clone brings; `make tacky-media` is that step alone), then
runs `docker/in-image.sh` in the image `docker/run.sh` builds from
`docker/web.Dockerfile` (tagged `anotherim-web-build:web`, rebuilt when the
Dockerfile changes), with this checkout alone mounted at `/src`:

| Step | Target | Output |
|---|---|---|
| the backend | `make libtacky`, `make webrtc` | `build/backend/root/dist/libtacky.a`, `libtacky_webrtc.so` |
| the browser client | `make web-tar` | `dist/web/`, `dist/anotherim-web-<version>.tar.gz` |
| the desktop shell | `make appimage` (`docker/appimage.sh`) | `dist/another-im-tauri-<version>-x86_64.AppImage` |

The first run builds the image (Debian stable with Tcl 9, cmake and ninja,
emscripten, node, two Rusts -- 1.90 for everything native, 1.85.1 with
`wasm32-unknown-emscripten` for the worker -- WebKitGTK and the pinned
AppImage tools), then LibreSSL, tcl.mk's Tcl, the a/v stack and the
crates from source, and fetches the prebuilt libwebrtc (`webrtc.mk`); every
later run is incremental, with every build tree under `build/` (cargo's, npm's
and ccache's caches too). `JOBS=<n>` caps the parallelism; every core is the
default. The libc++ headers the webrtc wrapper compiles against come from
chromium.googlesource.com, which answers 503 for hours at a time; with
`WEBRTC_LIBCXX_SEED=<dir>` (and the directory mounted:
`ANOTHER_IM_RUN_MOUNTS=<dir>:<dir>:ro`) the three trees are copied from an
earlier build (`build/backend/webrtc/<release>`, or the superproject's
`third_party/webrtc/<release>`) instead. `make docker-shell` is a shell in the same image, where every target
below runs as it is:

```sh
make docker-shell
make ui-install test-ui check test-shell   # the UI's suites and the shell's own
make test-worker                           # the wasm worker's five suites, under node
make backend                               # libtacky, webrtc and the wasm backend
make test-embed                            # boots a real interpreter out of libtacky.a
```

`make backend` builds everything of the backend's through its own make
(`make -C tacky lib` with its build trees moved under `build/backend`: the
nested checkout is only read), and links `build/backend/root` for the shell
-- `embed/` from the checkout, `dist/` with the archive and the media backend
beside it; `src-tauri/build.rs` finds it there, or wherever `TACKY_ROOT`
says. `make` alone (`all`, `web`) is still the browser client and needs no
native backend at all: the worker compiles Tcl, the extensions and the crates
to wasm from the same sources, and fetches the Tcl, tcllib and LibreSSL
tarballs through the backend's make on first use (`make deps` does it up
front and is the one target that touches the network outside the image).

The backend is resolved in this order, in the Makefile, `worker/Makefile` and
`src-tauri/build.rs` alike: `TACKY_ROOT=<dir>` in the environment (or
`TACKY=<dir>` on the make command line), else `../libtacky` beside this
checkout (libtacky cloned next to it), else `../another-tacky` (the
superproject's layout, below), else the nested `tacky/`.

On the wire this client is `another.im (Js)`: the XMPP resource and XEP-0388 software name the backend is started with (`-client-name`; `worker/web/tacky-worker.js` for the browser, `src-tauri/src/app.rs` for the shell), plus `-client-form`: `web` in a browser, `pc` in the desktop shell, `phone` on Android -- the XEP-0030 identity type in its caps, drawn as a desktop, phone or globe glyph beside a contact's resources on the contact details sheet (another-tacky/README.md).

The apk builds here too, in a second image:

```sh
make docker-android     # the backend for bionic, its webrtc library, the apk
```

`make docker-android` makes sure of the same submodule, then runs
`docker/in-image-android.sh` in `anotherim-web-build:android`, which
`docker/run.sh android` builds from `docker/android.Dockerfile` *on top of*
the web image (so the web image comes first, and a change to either
Dockerfile rebuilds this one): a JDK 21, the Android NDK r29, the SDK
(platforms 35 and 36, build-tools 35 and 36; the app is arm64-v8a with API
30 as its floor) and Rust's Android targets. The backend's own cross builds
make its half, with every build tree under `build/backend/android` and the
LibreSSL and codec tarballs the native build fetched reused (Tcl's are
fetched again: tcl.mk builds inside the unpacked source, so the bionic pass
keeps a tree of its own):

| Step | Target | Output |
|---|---|---|
| the backend for bionic | `make libtacky-android` (`tacky/platforms/android.mk`) | `build/backend/root/dist/libtacky-android.a` |
| its libwebrtc media backend | `make webrtc-android` (`tacky/platforms/webrtc.mk android`) | `build/backend/root/dist/libtacky_webrtc-android.so`, `webrtc-android.jar` |
| the apk | `make apk` (`docker/apk.sh`: the UI, `cargo tauri android build`, gradle) | `dist/another-im-tauri-<version>.apk` |

The apk is signed with the project key when `ANOTHER_QT_ANDROID_KEYSTORE`,
`ANOTHER_QT_ANDROID_KEY_ALIAS` and `ANOTHER_QT_ANDROID_KEYSTORE_PASS` are in
the environment (anotherim-desktop's `release.env` has them; the keystore
is mounted read-only at `/keystore`), and left as
`another-im-tauri-<version>-unsigned.apk` otherwise;
`ANOTHER_IM_ANDROID_DEBUG=1` makes gradle's debug build instead, signed with
its debug key, as `-debug.apk`. Gradle's wrapper and the AndroidX
dependencies come from the network into `build/.gradle`. The backend's
`android-lib` also leaves a copy of its archive in `tacky/dist/` (ignored
there; it has no output variable for it), and the wrapper's
`third_party/` links are made inside `tacky/tacky-media/webrtc` as the Linux
build makes them; nothing tracked in the nested checkout changes.
`WEBRTC_LIBCXX_SEED` works here as above. `make bundle-android` is `make apk`
in the same image, and `make docker-shell PROFILE=android` a shell in it.

The Windows installer builds here too, in a third image:

```sh
make docker-windows     # the backend for MinGW, its webrtc DLL, the installer, the wine smoke
```

`docker/run.sh windows` builds `anotherim-web-build:windows` from
`docker/windows.Dockerfile` *on top of* the backend's own
`tacky/docker/windows.Dockerfile` (tagged here `windows-base`: Rocky 9 from a
vault snapshot, Fedora's MinGW-w64, a native Tcl 9, xwin, Rust 1.98.1 with
the `x86_64-pc-windows-gnu` std), adding node, NSIS 3.11, the tauri CLI 2.9.1
and wine -- one image, so the shell and the archive it links share one Rust
and one MinGW. `docker/in-image-windows.sh` then runs, with every tree under
`build/backend/windows` and `build/windows`:

| Step | Target | Output |
|---|---|---|
| the backend for Windows | `make libtacky-win` (`tacky/platforms/windows.mk`) | `build/backend/root/dist/libtacky-win.a` |
| its libwebrtc media backend | `make webrtc-win` (`tacky/platforms/webrtc.mk win-dll`; the MSVC CRT from xwin, Microsoft's licence) | `build/backend/root/dist/libtacky_webrtc-win.dll` |
| the installer | `make windows-setup` (`docker/tauri-windows.sh`: the UI, `cargo tauri build --target x86_64-pc-windows-gnu`, NSIS) | `dist/another-im-tauri-<version>-x86_64-setup.exe` |
| the smoke run | `make windows-smoke` (`docker/smoke-windows.sh`) | the installer's files checked, the embed test run against `libtacky-win.a` under wine, `anotherim.exe` started under wine on Xvfb |

The installer carries `anotherim.exe`, `WebView2Loader.dll`, the MinGW runtime
(`libstdc++-6.dll`, `libgcc_s_seh-1.dll`, `libwinpthread-1.dll`) and
`libtacky_webrtc.dll`; the WebView2 runtime itself is fetched by the installer
when the machine lacks it. `ANOTHER_IM_WIN_SMOKE=0` skips the smoke run. With
a `../libtacky` beside this checkout (or `TACKY_ROOT`), that checkout is
mounted instead of building the nested one, and its own `make docker-windows`
must have left `dist/libtacky-win.a` and `dist/libtacky_webrtc-win.dll`.

For UI work alone, with node on the machine:

```sh
make dev              # vite dev server, mock backend, http://localhost:5173
make check            # tsc --noEmit, then the language catalogues
make web-serve        # dist/web, served on http://localhost:8000
make web-smoke        # loads dist/web in headless Chromium and checks it boots
```

### From the superproject

The another-im superproject pins this repository beside `another-tacky` and
drives the same Makefile from its root, inside its build containers, with the
toolchain and the build trees it knows passed down (`build.mk`'s
`JS_MAKE_VARS`: `CARGO`, `WASM_CARGO`, `WASM_RUSTC`, `WASM_TARGET_DIR`,
`DEPS`, `LIBRESSL_DIR`), so nothing here is told twice:

```sh
make docker-shell                       # the linux image, the workspace at /src
make -f build.mk another-im-web         # this Makefile's `web`, after the backend's floor
make -f build.mk test-js                # `test`, after libtacky.a (so the embed test runs)
make -f build.mk another-im-web         # `web-serve` on localhost:8000
```

There the backend resolves to `../another-tacky`, beside this checkout, and
the nested `tacky/` is not used; `docker/in-image-tauri-appimage.sh` in the
superproject is its containerised AppImage. The apk has no workspace path of
its own any more: the superproject's `make docker-android-tauri` is
`make bundle-android` here, this clone's android image over the nested
`tacky/`.

`web-smoke` needs a Chromium on `PATH` (`CHROME=` names another). It is the
only test that runs a browser, and it is there for the one seam nothing else
reaches: `worker/web/tacky-worker.js`, module-worker loading, and whether the
Emscripten output finds its `.wasm` and `.data` where the build put them.

`dist/web` runs the backend in a Web Worker and needs no server of its own;
`tools/serve.py` exists because Python's `http.server` has no MIME type for
`.wasm`, which costs you streaming compilation and a confusing console warning.
`?backend=mock` falls back to the in-page stand-in.

`make app` rebuilds the UI first because the window loads `ui/dist` — there is
no dev server behind it, deliberately. A vite build takes under a second, and a
`devUrl` pointing at a server that is not running is how you get WebKit's
unhelpful "Operation was cancelled" instead of an app.

For UI work, `make dev` in a browser against the mock is faster than either.

### Its own store, and only one may hold it

The shell starts taco with `-transient 0`, `-app-name another-im-js` and
**no** `-config-dir`: taco keeps this product's profile under
`~/.config/libtacky/another-im-js` (data and cache under their XDG siblings,
`~/.local/share/libtacky/another-im-js` and `~/.cache/libtacky/another-im-js`;
on macOS `~/Library/Application Support/libtacky/another-im-js` and
`~/Library/Caches/libtacky/another-im-js`, on Windows `%APPDATA%\libtacky\another-im-js`
and `%LOCALAPPDATA%\libtacky\another-im-js`), since 0.14 every client's own --
the Qt client is under `libtacky/another-im-qt`, so the two no longer share
accounts; whoever had them shared logs in again (no migration, by the user's
ruling). On Android the same three directories are named outright under the
app's private storage, with the same `libtacky/another-im-js` segment. The
browser build's tree on IDBFS (`/store/...`) is unchanged.

**Upgrading from a build before the `libtacky` roots** (libtacky's
appdirs, 2026-09-29): the profile used to be under `tacky/` in the same
places (`~/.config/tacky/another-im-js` and its siblings) and nothing reads
or moves it -- the new build starts with no accounts and the old store sits
where it was. To keep it, quit the app and move the three directories
across before starting the new one, for example on Linux:

```
for d in ~/.config ~/.local/share ~/.cache; do
    [ -d "$d/tacky/another-im-js" ] && mkdir -p "$d/libtacky" &&
        mv "$d/tacky/another-im-js" "$d/libtacky/another-im-js"
done
```

(on Android the app's own `tacky/another-im-js` under its data and cache
directories, which only the app can reach -- there the accounts are added
again).

Two copies of this shell cannot run against the profile at the same time,
and since 2026-09-18 they no longer can by accident: taco takes an exclusive
lock on the profile directory when it opens one, so the second refuses to
start and says who holds it.

```
~/.config/libtacky/another-im-js is already open by another-im-js (pid 4711).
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
held for the life of the taco instance (`another-tcl-libs/aps/aps.c`), so the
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

An app opened from the Finder, the Dock or a launcher has no command line, so
the two flags that matter for a connection that will not come up also read
from the environment: `ANOTHERIM_DEBUG_LEVEL` stands in for `--debug-level`
and `ANOTHERIM_DEBUG_FILE` for `--debug-file` when the command line names
neither. On macOS:

```sh
# from a Terminal, for one run
ANOTHERIM_DEBUG_LEVEL=verbose ANOTHERIM_DEBUG_FILE=~/Desktop/anotherim.log \
    open -a "another.im"
# for every launch until logout
launchctl setenv ANOTHERIM_DEBUG_LEVEL verbose
launchctl setenv ANOTHERIM_DEBUG_FILE ~/Desktop/anotherim.log
```

`verbose` is the level at which the connection library itself talks: the
SRV lookup and its candidates, every address a host resolved to and how each
TCP connect fared, the STARTTLS upgrade, the resume or the fresh bind, the
bind's JID and features, the reason a connection ended and how long the next
wait is. Those lines come out of tacky-xmpp as `log` events, are
filed by the backend under the object `axs` with the endpoint in front, and
obey the same level as everything else -- so the Diagnostics card's "Log
level" and "Write a log file" switches turn them on from inside a running
window too, with the file's path shown on the card.

### A certificate that does not verify: the shells ask, the browser tab cannot

When an account's server presents a certificate that does not verify
(self-signed or from an unknown issuer, expired or not yet valid, for another
name), the backend fails the connect as before and says `account
<CertificateUntrusted>` with the server, the reason, the leaf's SHA-256 and
its validity (libtacky's account.tcl, CERTPIN). The page asks
(`views/certificate-prompt.ts`): "Trust this certificate" pins exactly that
one for that server until it is removed, "Ignore for 7 days" accepts any
failing certificate there for a week, and a certificate that changed under
a pin is announced as a possible attack before anything else. Account
settings lists what is held, each removable. The TLS handshake's own
signature is checked either way.

The same sheet asks in two more places. A sign-up (in-band registration)
whose server's certificate does not verify reports it with `registration`
and the domain as `acc`, since no account exists yet; the answer goes back
through the same account methods, the backend dials the sign-up again with
it (a fresh form follows) and the account then added on that server starts
with it. A request that belongs to no account -- the sign-in broker, the
directory lookup -- reports `setting <CertificateUntrusted>` instead, is
answered with `setting trust_certificate` or `setting
ignore_certificate_errors`, and is listed app-wide in the preferences'
Certificates card; nothing is retried there, the user repeats what they
were doing.

That is the Tauri shells, which run native Tacky and its own TLS. In a
browser tab it cannot be done: the page's WebSocket and fetches are the
browser's, which checks the certificate itself and neither shows it to the
page nor takes an answer about it, and the wasm backend drops any
overrides it is given. The event never comes there, and the account
settings card says instead that the certificate is accepted in the browser
(open the server's address in a tab) or in the desktop or Android app
(`state/certificates.ts`'s `certificatesByBrowser`).

### HTTP is Tacky's in the shells; the browser tab is the exception

In the Tauri shells, desktop and Android, the page makes no HTTP request of
its own. An upload into a XEP-0363 slot, the download of an attachment and
the SSO sign-in's token exchange go to the backend as `http upload`, `http
download` and `http request` (`ui/src/protocol/http.ts` routes to them when
`boot.ts` finds the Tauri transport; `state/sso.ts`'s `loopbackHost`), and
Tacky makes them with its own client, lib/tackyhttp over rustls, with
`http <Progress>` for the bars and `http cancel` for a tap on the cross. So
the certificate answers above hold for them too -- an account's attachment
host behind a self-signed certificate is asked about and answered like its
XMPP server -- with https only (plain http to this machine alone), an
upload's redirects kept to its origin and an automatic fetch's redirects to
the account's domain (`attachment_autofetch_foreign` aside). The bytes cross
through the shell's file bridge (`src-tauri/src/files.rs`: `file_put` for an
upload, `file_scratch` and `file_take` for a download), not through JSON.
The shell has no HTTP client of its own any more (`src/http.rs` and reqwest
went on 2026-09-30), `-transfer builtin` is on its backend's command line,
and `tauri.conf.json`'s `connect-src` no longer lists `https:`: nothing in
the window reaches a web server by itself. No server needs CORS headers for
the window's `tauri://` origin either.

The browser tab cannot do this. Its backend is the wasm worker, which has no
sockets (`-transfer none`); the page keeps `XMLHttpRequest` for uploads and
downloads and `fetch` for the token, under the browser's TLS and trust
store, and none of Tacky's certificate answers or redirect rules apply there.
It is the one host whose HTTP is not Tacky's.

`--debug-level debug` traces both paths (see *Running it*): `PUT: start
(backend)` / `GET: start (backend)` in the shell, `GET: answered ...
status=200` or `GET: transport error ... status=0` in a tab.

The shell's policy (`tauri.conf.json`) gained `style-src 'self' 'unsafe-inline'` on 2026-09-28. The
page's own policy (`ui/index.html`) had it from the start, because lit sets
`style=` attributes -- the XEP-0392 tint on an avatar and a room-mate's nick
(`--tint`), the aspect-ratio box a picture reserves, a picked wallpaper -- but
Tauri replaces that meta tag with the one from its config, which said nothing
about styles and so fell back to `default-src 'self'`: every inline style was
refused in the desktop shell and honoured in a browser. Contacts without a
picture were grey in Tauri and coloured everywhere else, and again nothing
said why. Styles cannot run code; the allowance is the same one the page has.

## Layout

```
ui/                     the client, and the only place any UI lives
  src/protocol/         the JSON protocol: frames, row types, the typed API
    frames.ts           the three inbound shapes and the two outbound ones
    backend.ts          tokens in, promises out; events fanned to subscribers
    api.ts              one typed method per backend method (96 of them)
    model.ts            the row types
    transport.ts        the seam: start / send / stop
    tauri-transport.ts  invoke + listen, to the desktop shell
    worker-transport.ts postMessage, to the Emscripten worker
    lenpipe.ts          <len>\n<json> framing, as tackyd-json writes it
    http.ts, media.ts, thumbs.ts  the page's HTTP (the backend's in the shell,
                        XMLHttpRequest in a tab), media and thumbnail halves
    mock/               an in-page backend, so the UI can be built and tested;
                        one file per feature, registered in features.ts
  src/state/store.ts    the core: events become view state; feature
                        controllers hang off store.feature()
  src/state/*.ts        one controller per feature (docs/porting-from-qt.md
                        says how one is added)
  src/state/calls.ts    the page's half of a call: the RTCPeerConnection,
                        fed SDP by the backend
  src/state/uploads.ts  the page's half of a file transfer
  src/state/attachments.ts  fetching, decrypting and caching what arrives
  src/push/             the service worker, the push envelope, its key store
  src/views/            lit components; sheets/ holds the sheet registry
  src/vendor/qrcodegen.ts  Nayuki's QR encoder, ported from the Qt tree
  src/styles/theme.css  the ten palettes, five light and five dark
  test/                 1027 tests: protocol, framing, controllers against a
                        fake transport, components under happy-dom, a full boot
src-tauri/              the desktop shell
  src/lib.rs            a safe binding over embed/tacky.h
  src/main.rs           the commands the page invokes and one event; no
                        business logic
  src/notify.rs         org.freedesktop.Notifications
  src/files.rs          bytes to and from the backend's disk (backups, uploads,
                        downloads)
  src/unifiedpush.rs, src/push_crypto.rs  the UnifiedPush connector
  src/shell_frames.rs, src/call_events.rs, src/native_calls.rs  the Android
                        call surface's Rust half: the shell's own requests to
                        the backend, and the call events handed to Kotlin
                        (docs/android-calls.md; the Kotlin half is under
                        gen/android/app/src/main/java/im/another/desktop/)
  dbus/                 the D-Bus activation service the .deb installs
  tests/embed.rs        boots a real interpreter out of libtacky.a
tacky/                  the backend (libtacky), a nested submodule
                        pinned by this repository; `make backend` builds it
                        into build/backend
docker/                 this clone's build image: web.Dockerfile, run.sh,
                        in-image.sh (`make docker-build`), appimage.sh
webrtc.mk               the libwebrtc media backend the shell ships
worker/                 the browser backend
  (tacky/tclemnotify/
                        the Tcl notifier for Emscripten: sleep instead of
                        select -- ours, but not this client's, so it lives
                        with the other Tcl C code, inside libtacky)
  src/spike.c           the event-loop exit test's C half
  src/tclboot.c         the same interpreter, with its script library, for
                        the tests to poke at
  src/tacky.c           the backend itself: boots tacky-embed.tcl behind
                        three globals
  tcl/stubs/            the place for refusing stubs, empty now (acurl left in 0.16, tclwuffs 2026-09-29)
  js/                   fsync and pthread_kill shims for emcc
  peer/                 the fake XMPP server the connect test dials
  test/                 spike, boot, omemo, connect, host -- `make test-worker`
  web/tacky-worker.js   the Web Worker, copied into dist/web/tacky/ by `make web`
  web/                  also the event-loop spike in a real Web Worker
flatpak/                the Flatpak manifest and its helpers
tools/                  serve.py, the two smoke tests, the icon scripts
```

Everything that belongs to another repository — the upstream changes this work
needed, the traps it turned up, and what is left of the browser backend — is in
the workspace's `README.md` (§7.6 for the plan, §9 for the traps, §10.26–28
for the decisions). There is no `TODO.md` here any more: a second list drifts
from the first.

## What was taken from where

The Converse.js fork `anotherim-web` (not part of this workspace) was a
source of three things and nothing else — its models, its plugins and its
Strophe stack are not used:

- **the form controls.** `ui/src/views/data-form.ts` follows Converse's
  `src/templates/form_*.js` — a label, a description as small print, a fieldset
  per checkbox, the XEP-0221 media field drawn above its answer box;
- **the call's states.** `ui/src/views/call-dock.ts` and `call-view.ts` keep
  `src/plugins/jingle/templates/call.js`'s `CALL_STATES`: five states, the
  same actions per state, the same habit of letting an ended call linger
  before it removes itself. What Converse's card does not have is the lock:
  the backend seals the DTLS fingerprint with OMEMO and opens the peer's
  (`calls.tcl`, "OMEMO-verified DTLS"), and `calls <Encryption>` tells the
  view which of the peer's devices sealed it and how far that device is
  trusted -- amber for a key not yet verified, plain for a trusted one;
- **the WebRTC shape.** Converse's `rtp.js` owns an `RTCPeerConnection` and
  `sdp.js` converts Jingle to SDP and back. Here `jinglesdp.tcl` already does
  the conversion, so `ui/src/state/calls.ts` is the peer-connection half
  alone, fed SDP by the backend (stage 6 below).

The **type-to-control mapping** in the form renderer is *not* Converse's. It is
`anotherim-desktop/DataForm.qml`'s, because that is what our backend's `form_field`
rows mean: `fixed` → prose, `boolean` → a tick, `text-multi` → a block,
`list-single` → a choice, `list-multi` → ticks, anything else → a line. An
unknown type draws a line rather than refusing the form: a form is the server's
questions, and refusing one we do not recognise would lock the user out of a
server we could otherwise register with.

The **palette** is `anotherim-desktop/Theme.qml`'s — the same ten names, the same
tokens, the same hex values, so a palette added there can be added here by
copying one block. `twilight` (Signal Desktop's dark, once `night`) is the
default in every edition (the user, 2026-09-28); the switch to follow
`prefers-color-scheme` picks `day` or `twilight`, as `Theme.qml` does.

## The plan, and where it stands

Dependency-ordered. Each stage has an exit test; nothing is "done" by
inspection.

1. **Toolchain.** `rustup target add wasm32-unknown-unknown` — **done**. No
   browser can dial a TCP XMPP port, so a browser account's service must offer
   RFC 7395 WebSocket; that is a deployment fact, not a task.
2. **Storage crate builds for wasm.** **Done 2026-09-18, superseded
   2026-09-29:** the storage crate is gone (the superproject's
   `docs/LOCALSTORE.md`). What the worker compiles for wasm now is
   `tacky-core` with the session's browser driver and `tacky-keyring` (pure
   Rust); the store is the sqlite3 Tcl package, below.
3. **Session over a browser WebSocket.** **Done 2026-09-18.** A second driver
   in `tacky-xmpp/src/browser.rs` behind a `browser` feature, beside
   `runner.rs` and sharing `src/api.rs` with it, rather than the new crate
   planned here — the `web-sys` isolation that would have justified one does
   not apply under `emcc`, and a separate crate would have duplicated ~800
   lines of transport-independent FFI glue (ROBOTS.md §10.31).
4. ~~**Browser storage backend.**~~ **Not needed.** SQLite compiles under
   `emcc` and runs — file-backed, WAL and all. Since 2026-09-29 it is the
   sqlite3 Tcl package, from the same SQLCipher amalgamation the desktop's
   is built from, without the codec (LOCALSTORE.md §2); Tacky's store and
   history SQL run on it as on the desktop. Persistence is a filesystem
   choice (IDBFS + an explicit `FS.syncfs`), not a second backend.
5. **Tacky under Emscripten — the crux.** **Done.** The event loop was spiked
   first (above): Tcl 9.0.3 runs in a Worker, `vwait forever` included, and a
   message from the page ends it. Tcl's script library, tcllib's five modules
   and taco's own scripts followed (`worker/src/tclboot.c`, `make -C worker
   test-boot`), and stage 9 put the backend itself behind the pipe.
6. **Extensions for wasm.** `sqlite3`, `tackykeyring`, `tackyxml`,
   `tackycore`, `tackyomemo`, `tclotr` and `tclcrypto` (`aps`,
   `axs`, `aomemo` and `axcrypto` until 2026-09-29) are built and driven
   (`tackyhttp` was one of them until 2026-09-29; it is Tcl now, from
   libtacky's lib/, and the worker never loads the `tackytls` under
   its https: the page moves the bytes, `-transfer none`) --
   `tclcrypto` so the registration hashcash (XEP-0158,
   `mod_register_pow`) is solved natively rather than by the pure-Tcl fallback;
   `acurl` and `tclwuffs` were refusing stubs in `worker/tcl/stubs`; acurl left
   Tacky in 0.16 and tclwuffs left it on 2026-09-29, when thumbnails became
   each host's job (the user's ruling). The crypto under
   `aomemo` is LibreSSL's libcrypto, the tree's library (ROBOTS.md §10.41),
   configured again for wasm by `worker/Makefile`.

   `aomemo` was the one that had to be compiled, because nothing in a browser
   is a double ratchet. `acurl` is not being replaced at all: rather than draw
   a libcurl shape around `fetch`, **the seam moved** (2026-09-18). The backend
   answers the half of a file transfer that is XMPP -- `message upload_slot`,
   which is disco plus the XEP-0363 IQ, plus the one thing only it knows,
   whether the chat wants the bytes encrypted -- and the page does the PUT, the
   GET, the XEP-0454 AES-GCM and the caching with `XMLHttpRequest`,
   `crypto.subtle` and the Cache API. `message send_file` then takes the
   finished URL, and every part of *sending a message* stays where it was.
   Nothing of the file crosses into the wasm heap.

   `rtc`/`rtcma` went the same way (2026-09-18): not a shim, a **media
   engine** switch in `calls.tcl`. Started with `-media remote`, as the worker
   starts it, the backend keeps every line of the signalling -- XEP-0353,
   Jingle, `jinglesdp.tcl`, XEP-0215 -- and sends the SDP across the pipe as
   `calls <MediaOpen>`/`<MediaRemote>`/`<MediaCandidate>`/`<MediaClose>`;
   `ui/src/state/calls.ts` holds the `RTCPeerConnection` and answers with
   `local_description`, `local_candidate`, `media_state`, `media_failed`. Audio
   and video both, and video *only* here: `rtcmv` has no source, so the native
   engine -- which the desktop shell keeps, since `libtacky.a` links it and
   Debian's WebKitGTK has no `RTCPeerConnection` -- is audio only (README.md
   §10.36). `make dev` has a loopback peer in the mock, so a call there really
   connects and you hear yourself. Thumbnails are no longer Tacky's at all (the
   user's ruling of 2026-09-29), and the browser always made its own with
   `createImageBitmap` and an `OffscreenCanvas` -- the ones that matter,
   though, are not derived at all: the client speaks **XEP-0385
   (SIMS)** with **XEP-0264** thumbnails carried as **XEP-0231** Bits of
   Binary, so a picture draws before any HTTP request exists. An encrypted
   share sends none, because SIMS sits outside the encryption (README.md
   §10.35).
9. **The host.** **Done 2026-09-18.** `worker/src/tacky.c` boots the
   interpreter, sources `another-tacky/bin/tacky-embed.tcl` verbatim, and
   carries lenpipe frames to the page over `postMessage`; `make web` copies the
   worker (`worker/web/tacky-worker.js`) and the Emscripten output into
   `dist/web/tacky/`, after vite has run, so the desktop bundle never carries
   them. The one thing that stood between it and a
   real connection -- an account had nowhere to keep a WebSocket URL, and
   `connection.tcl` configured the session with a host and a port -- closed
   on 2026-09-22: storage schema v5 gives `accounts` a `websocket_url` column,
   `account.tcl` stores it (`websocket_url`), `connection.tcl` hands it to the
   session as `-url`, and the sign-in sheet asks for it under "Advanced"
   (README.md §6 row 16). XEP-0156 discovery, so nobody has to type it, is
   still to come.
7. **The UI.** **Done**, and it came first rather than last, because it is
   the only stage that depends on nothing upstream. It speaks the methods
   anotherim-desktop calls -- 96 of them, typed, in `ui/src/protocol/api.ts` --
   and since 2026-09-23 it has the Qt client's features, item by item, in
   [docs/porting-from-qt.md](docs/porting-from-qt.md); what is not there is
   listed there too (pop-out windows, Ctrl+N/Ctrl+Tab).
8. **The Tauri shell.** Not in the original plan; added 2026-09-18 once the
   desktop app was decided. **Done**: it links `libtacky.a`, starts a real
   interpreter, and answers `["account","list",{},1]` with `["result",1,[]]`.

## Four things learned by running it

The first two belong upstream, and are recorded in ROBOTS.md §9:

- **The archive's symbols must not be exported.** `libtacky.a` carries tdom's
  bundled expat, so the binary exported 69 `XML_*` symbols, and
  `libfontconfig.so.1` bound to them during GTK startup instead of to
  `libexpat.so.1`. The window segfaulted before any of our code ran, with no
  message. `-Wl,--exclude-libs,ALL` fixes it here; anotherim-desktop exports the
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
  ROBOTS.md §10.16. The thin Rust+JS shape is the fallback, not the
  destination.
- **The Tauri shell embeds `libtacky.a`** (user, 2026-09-18) rather than
  reimplementing the protocol surface in Rust — the reasoning is README.md §1's:
  the backend is ~230 methods of working business logic, and replacing the
  floor under it was ten times smaller than rewriting it.
- **The UI lives here and serves both shells** (user, 2026-09-18): `ui/` plus
  `src-tauri/` in one tree, one browser build and one desktop app.
- **No test servers.** Verification is in process, always.

## Packaging the desktop shell

| | |
|---|---|
| Linux AppImage | `make docker-build` (or `make bundle-appimage`: `make appimage` in this clone's image) → `dist/` |
| Android apk | `make docker-android` (or `make bundle-android`: `make apk` in this clone's android image) → `dist/`; see "Building from a clean clone" |
| Linux Flatpak | `make bundle-flatpak`: `flatpak/build.sh` in this clone's flatpak image (`docker/flatpak.Dockerfile`, run `--privileged` for flatpak-builder's sandbox; the GNOME 50 sdk is installed into `build/.flatpak` at the commits `flatpak/runtime.pin` records), the backend built inside the sdk from the nested `tacky/` (`tools/flatpak-sources.py` lists its sources) and the libwebrtc media backend from the web image → `dist/another-im-tauri-<version>-x86_64.flatpak` |
| macOS | `make bundle-macos` on a Mac, after `make -f build.mk libtacky` in the workspace; or `make mac-tauri` from anywhere with ssh to one |
| Windows installer | `make docker-windows` (or `make bundle-windows`: `make windows-setup` in this clone's windows image, without the smoke run) → `dist/another-im-tauri-<version>-x86_64-setup.exe`; see "Building from a clean clone" |

DEPLOY.md's "The Tauri desktop shell" section has the details and the state of
each: the two Linux bundles have been built and the AppImage smoke-tested; the
Windows installer is cross-built and smoke-run under wine (never yet on a
Windows machine); the macOS bundle has not been built yet.

## Licence

anotherim-web is MPL-2.0 (`LICENSE`). The backend it embeds, libtacky (the
nested `tacky/`), is GPL-3.0, so a build that links it (the wasm worker, the
Tauri shells) is distributed under the GPL-3.0 terms as a whole; MPL-2.0 is
compatible with that.

The bundled typefaces, PT Sans and PT Sans Narrow (`ui/public/fonts/`, Google
Fonts' subsets as published, unmodified), are © 2010 ParaType Ltd. under the
SIL Open Font License 1.1 with the Reserved Font Names "PT Sans" and
"ParaType" (`ui/public/fonts/OFL.txt`).
