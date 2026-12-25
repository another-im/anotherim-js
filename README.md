# anotherim-js

Another IM is an XMPP messenger. This repository holds its client: one UI in
TypeScript with [lit](https://lit.dev), in a browser tab, a desktop app for
Linux, Windows and macOS (a Tauri 2 shell), and an Android app (the same
shell, plus Kotlin for push, calls and files).

Version 0.11-rc2, a release candidate; the release is 0.10.6. Data of the 0.9 betas (before 0.9.0-rc1) is not migrated.
Licence MPL-2.0.

![The desktop window in the Night theme over a wallpaper: the chat list with pictures, pins, unread and muted rooms, Telegram contacts; a 1:1 chat with OMEMO, a photo, a reply, a sticker, reactions](docs/screenshots/desktop-chat.png)

<img src="docs/screenshots/phone-room.png" alt="A group chat on a phone in the Day theme, with two @-mentions" width="300"> <img src="docs/screenshots/phone-chats.png" alt="The chat list on a phone in the Night theme: pinned chats, rooms with unread mentions, a muted room, Telegram contacts" width="300">

A chat on the desktop; a group chat with @-mentions and the chat list on a
phone. The people are invented: `make screenshots` draws them from the mock
backend.

## Features

- Several accounts; sign in by password, OAuth or an SSO broker; sign up with CAPTCHA or proof-of-work
- 1:1 and group chats with server history, replies, edits, reactions, threads, pins and search
- Delivery ticks and read markers; retracted messages kept, with edit history
- Albums with captions, silent messages, polls, places, stickers; a long text offered as a file; unsent words and files on all your devices
- Chat apps (webxdc) and a Telegram bot's mini apps, sealed off: beside the chat on Linux and in a browser, on Linux moved to a window of their own by a button; a window elsewhere
- @-mentions, rooms on "mentions only", roles and moderation
- OMEMO in chats and private rooms, keys verified by QR code; OpenPGP for one-to-one chats and Delta Chat contacts (experimental), both off until you turn them on
- Telegram and other networks through gateways, a Telegram group's topics as channels, Telegram secret chats in the apps
- Local store encrypted by default with the system keyring; on Android a PIN of the app's own beside the fingerprint
- HTTP upload and direct device-to-device transfer, voice and round video messages; photos go without the place and camera data in them
- 1:1 audio and video calls, in a browser with camera and screen together; group calls in rooms, voice channels and stages in MUX rooms
- Named windows with their own filters, docked together or apart on the desktop; every dialog resizes
- Push while closed: Web Push, UnifiedPush, FCM; muted chats filtered on the server, and on Android a mention in an encrypted room wakes the phone (both need our push module on your server: [docs/push.md](docs/push.md))
- Night and Day themes, five languages, backup and restore
- Your own CSS over the whole app, with safe mode: [docs/customization.md](docs/customization.md)

The whole list is in [docs/features.md](docs/features.md), with what has not
been tried on a real device yet. Tests run against a mock backend, not real
servers.

## Download

Builds of each release are on the
[releases page](https://dev.another.im/another-im/anotherim-js/releases):
the Android apk (Google push or UnifiedPush; the `-gms` one is the same file), the Linux AppImage
and Flatpak, the Windows installer and portable zip, and the browser client
as a tarball to serve yourself ([docs/building.md](docs/building.md#serving-the-browser-client));
it is also a container image, `dev.another.im/another-im/anotherim-js-web`.

On Linux the Flatpak also comes from our repository, which keeps it up to
date. Its beta branch is the way to test betas; its stable branch starts
with 0.8.19 ([docs/flatpak.md](docs/flatpak.md)):

```sh
flatpak install --from https://flatpak.another.im/another-im-beta.flatpakref
```

| platform | minimum |
|---|---|
| Chromium browsers | 97 (`'wasm-unsafe-eval'` in the CSP) |
| Firefox | 114 (module workers) |
| Safari, iOS | 16 |
| Android app | Android 11, arm64; WebView 80 |
| Linux AppImage | glibc 2.35, or EL9's 2.34; x86_64 |
| Linux Flatpak | GNOME 50 runtime, x86_64 |
| Windows | 10 or 11, x86_64, with WebView2 |
| macOS | 11, Apple silicon |

An engine too old for the bundle shows "This browser is too old" (or, on
Android, "Update Android System WebView") instead of a blank page.

## Build

Everything builds in this repository's container images. The host needs git
and podman (or docker); `make <goal>` runs the goal in the container. A Mac
builds on the Mac ([docs/macos.md](docs/macos.md)).

```sh
git clone --recurse-submodules https://dev.another.im/another-im/anotherim-js.git
cd anotherim-js
make docker-build             # backend, dist/web, web tarball, AppImage
make test-ui check test-shell # the tests that need no backend
make dev                      # the UI on http://localhost:5173 (DEV_BACKEND=mock: no backend)
```

`make release-check` runs `make check-pins` and `make audit`, the RustSec audit of `src-tauri/Cargo.lock`, before a release; `make check` stays offline ([docs/building.md](docs/building.md)).

| build | target |
|---|---|
| Browser | `make web-tar` |
| Linux | `make bundle-appimage`, `make bundle-flatpak` |
| Windows | `make bundle-windows` |
| Android | `make bundle-android ANOTHER_IM_GOOGLE_SERVICES=<file>` (without the file: no Google push) |
| macOS | `make bundle-macos`, on a Mac |

`make help` lists every target. Outputs, signing, build knobs, command-line
options and serving the browser client are in
[docs/building.md](docs/building.md).

### Building against a prebuilt libtacky

The app pins libtacky by version: [`LIBTACKY_VERSION`](LIBTACKY_VERSION)
names the release (and its C ABI and wire API), and `make check-pins` holds
the `libtacky/` submodule to it. A libtacky built apart -- its release
package `libtacky-<version>-<platform>.tar.zst` from the forge, unpacked, or
an installed prefix (libtacky's `make install PREFIX=/usr`) -- is used
instead of the submodule with `LIBTACKY_PREBUILT`:

```sh
make app LIBTACKY_PREBUILT=$HOME/libtacky-<version>-linux-x86_64   # an unpacked package
make HOST=1 build LIBTACKY_PREBUILT=pkg-config                       # the installed one (libtacky.pc)
LIBTACKY_PREBUILT=pkg-config cargo build --manifest-path src-tauri/Cargo.toml --release --locked --features desktop
make web LIBTACKY_PREBUILT=<dir>                                     # the browser client, on its share/libtacky/wasm
```

Nothing of libtacky is fetched or built then: no submodule, no `make
libtacky`, `make webrtc` or wasm backend. A package whose version, abi or
wire is not `LIBTACKY_VERSION`'s is refused; the About page names the
package's version and commit. A shell built against an installed libtacky
finds the media library where that package put it
(`<libdir>/libtacky/libtackymedia_webrtc.so`), so a distribution package
does not copy it. Which targets take it: `app`, `app-release`, `bundle`,
`test-embed`, `web`, `web-tar`, `worker-host`, `test-worker`, `appimage`
(whose glibc floor is then the package's). The release bundles --
`bundle-appimage` (Rocky 9's glibc 2.34 floor), `bundle-flatpak` (built
offline inside the GNOME SDK), `bundle-android` and `bundle-windows` --
keep building libtacky from the submodule. A distribution packages the two
apart: libtacky on its own (`make release-build`, then `make install
PREFIX=/usr DESTDIR=...`, offline over its `make vendor` tarball), and this
app against it, e.g. [docs/packaging.md](docs/packaging.md).

On NixOS (x86_64) the repository is a flake: `nix run
git+https://dev.another.im/another-im/anotherim-js` builds libtacky from the
submodule and the app, offline (docs/packaging.md, "Nix").

## How it fits together

The UI does not speak XMPP itself. Protocol, storage, encryption, calls and
file transfer all come from [libtacky](https://dev.another.im/another-im/libtacky),
through its JSON wire API.

```
                ui/                 TypeScript + lit: views, state, the wire API
                 │                  one Transport interface, three implementations
     ┌───────────┼────────────┐
   mock        worker        tauri
  in-page    libtacky as     libtacky.a in the Tauri shell
  (dev)     wasm (browser)   (desktop, Android)
```

| component | language | what it is | code | tests | coverage |
|---|---|---|---:|---:|---|
| `ui/` | TypeScript | the client: views (78,939), state (58,909), protocol and the mock backend (21,757), the rest (3,859) | 163,464 | 174,940 | 95.9% |
| | JS | two boot scripts that catch an old browser, the sign-in's callback page | 105 | -- | not measured |
| `src-tauri/` | Rust | the shell: libtacky binding, files, notices, push, tray, windows, the app host | 22,529 | 12,932 | 91.2% (all of `src-tauri/src` on Linux) |
| `src-tauri/gen/android/` | Kotlin | push, notifications, calls, files, share target, the app host, the PIN | 13,041 | 18,167 | 91.6% |
| `worker/` | JS | the worker, its OPFS store and file system | 1,136 | 2,619 | 98.3% |
| | C | the backend host compiled to wasm | 527 | -- | not measured |
| | Tcl | a package index for stubs | 4 | -- | not measured |
| **total** | TypeScript 163,464 · Rust 22,529 · Kotlin 13,041 · JS 1,241 · C 527 · Tcl 4 | | **200,806** | **208,658** | |
| everything else | make, sh, Python, JS, Tcl, Dockerfiles | `tools/` (the WebKit smoke 15,727 of it), `docker/`, `flatpak/`, the Makefiles; not in the total | 31,269 | -- | -- |

Counted on 2026-12-25 for 0.11-rc2 (libtacky 2e482bd1, v1.5.0-rc2). The table's runs and the coverages are of 25084da42, before the last mends of this version, Android's coverage of bf78c9a96, all of 2026-12-25.

- *code*: non-blank, non-comment lines of the files git tracks, by the
  rules of libtacky's `tools/stats.py`. The generated wire API
  (`ui/src/protocol/generated/api.ts`, 22,340 lines), JSON, CSS, HTML and
  the language catalogues are not counted.
- *tests*: `ui/test/`, `src-tauri/tests/`, `src-tauri/src/*_tests.rs`, Rust `#[cfg(test)]` modules,
  Kotlin `src/test/`, `worker/test/`.
- *coverage*: line coverage. `make coverage-ui` runs the UI tests under V8
  over every `ui/src` file but the generated API: 125,547 of 130,911 lines,
  92.1% of branches. `make coverage-shell-all` (in the build image) runs all of
  `src-tauri/src` on Linux under LLVM, with libtacky faked (feature
  `fake-tacky`): 19,350 of 21,206 source lines (91.2%).
  `make coverage-android` runs the Kotlin unit tests under JaCoCo with
  Robolectric: 8,093 of 8,837 lines (91.6%). `make coverage-worker` runs the
  worker's node suites: 975 of 992 lines.

### Tests

| suite | command | files | cases | last run |
|---|---|---:|---:|---|
| UI (vitest, happy-dom) | `make test-ui` | 718 | 9,565 | 2026-12-25: 9,556 passed, 9 skipped |
| Types and catalogues | `make check` | -- | -- | 2026-12-25: passed, 3,491 strings in all five languages |
| Shell, plain-std modules | `make test-shell` | 70 | 628 | 2026-12-25: all passed |
| Shell, whole crate with `libtacky.a` | `make test-embed` | 41 | 263 | not run for this count |
| Android JVM unit tests | gradle in the android image (`make coverage-android`) | 91 | 1,198 | 2026-12-25: all passed (one build, one suite) |
| wasm worker under node | `make test-worker` | 7 | -- | 2026-12-25: all passed |
| WebKitGTK layout smoke | `make webkit-smoke` | 1 | 33,320 checks | 2026-12-25: all passed but one timing check, over its bound on a busy machine as 0.11-rc1 is there |
| Chromium smoke of `dist/web` | `make web-smoke` | 1 | 1 | 2026-12-25: passed |

## Docs

- [features](docs/features.md): everything the client does, by area
- [windows and the dock](docs/multi-window.md), [dialogs over the window or beside the chat](docs/dialogs.md), [rooms with channels](docs/mux.md)
- [building and running](docs/building.md): builds, targets, knobs, data, serving
- [push](docs/push.md), [delivery](docs/delivery.md): how messages reach a closed app
- [discovery and gateways](docs/discovery.md), [Telegram secret chats](docs/telegram-secret-chats.md)
- [Android calls](docs/android-calls.md), [the app PIN on Android](docs/android-pin.md), [the device lane](docs/android.md), [Windows](docs/windows.md), [macOS](docs/macos.md)
- [apps in chats](docs/webxdc.md), [a bot's web apps](docs/webapps.md), [the window both run in](docs/webxdc-host.md)
- [i18n](docs/i18n.md): the language catalogues
- [customization](docs/customization.md): your own CSS (Settings › Advanced settings › Custom CSS), where it applies, its `::part` hooks and custom properties, examples, and safe mode
- [one client](docs/one-client.md), [how features are added](docs/porting-from-qt.md), [UI primitives](docs/ui-primitives.md): the pieces every dialog is built of

## Licence

Copyright (c) 2026 Another Foundation MTÜ

anotherim-js is MPL-2.0 (`LICENSE`). libtacky is GPL-3.0-or-later, so a build
as a whole is distributed under the GPL-3.0-or-later. Settings, Licenses lists every
third-party component the app and libtacky ship, with its licence's text
(`ui/public/licenses`, written by `make licenses`). Among them:

- Fira Sans, Fira Sans Condensed and Fira Mono, SIL Open Font License 1.1 (`ui/public/fonts/OFL.txt`)
- Lucide icons, ISC, some from Feather, MIT (`ui/public/licenses/lucide.txt`)
- FFmpeg decoders for H.264, HEVC and AAC in the AppImage, LGPL-2.1+
  (patent-encumbered in some countries)

The sounds, the call tones included, are generated by `tools/sounds/make-sounds.py`.
