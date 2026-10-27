# anotherim-js

![A call in the desktop app](docs/screenshots/call.png)

![A chat in the desktop app](docs/screenshots/chat.png)

Another IM is an XMPP messenger. This repository holds its UI, written in
TypeScript with [lit](https://lit.dev), and the three hosts it runs in:

- **Browser.** libtacky compiled to wasm, in a Web Worker (`worker/`).
- **Desktop app** for Linux, Windows and macOS. A Tauri 2 shell
  (`src-tauri/`) that links `libtacky.a`.
- **Android app.** The same shell, plus a Kotlin part for push, calls and
  files (`src-tauri/gen/android/`).

The UI does not speak XMPP itself. Protocol, storage, encryption, calls and
file transfer all come from libtacky, through its JSON wire API.

Version 0.7.5-rc1. Breaking changes are still possible. Licence MPL-2.0.

## Features

Accounts
- Several accounts, one shown at a time
- Sign in by password or OAuth
- Organisation sign-in through an SSO broker
- Sign up in-band, with CAPTCHA or proof-of-work
- Log in from another device by QR code

Chats
- One-to-one chats with history from the server archive
- Delivery ticks, read markers, typing
- Reply, edit, react, forward, pin, multi-select
- Retracted messages kept, with edit history
- Threads
- Saved messages (a chat with yourself)
- Search in a chat or across an account
- Albums with captions
- Silent and scheduled messages (long press on Send)
- Polls, places, contact cards
- Stickers and sticker packs
- Message styling (bold, italic, code, quotes)

Group chats
- Join, discover, bookmark with autojoin
- Members with roles; kick, ban, invite
- @-mentions, rooms on "mentions only"

Contacts
- Contact requests, groups, blocking
- Last seen (XEP-0319)
- Invitation links and QR codes
- Find people: server directory, Telegram, Matrix
- A stranger's name shown with their address

Encryption
- OMEMO in chats and private group chats
- Key verification by QR code
- Telegram secret chats through the gateway (apps only)
- Local store encrypted by default with the system keyring
- Messages lock with the device (Android, macOS, Windows)
- Screenshot protection (Android, macOS)

Files and media
- HTTP upload, encrypted files
- Direct device-to-device transfer (apps only)
- Voice messages in Ogg Opus, round video messages
- Picture and video viewer, media browser per chat

Calls
- 1:1 audio and video calls
- Device pickers with level meter and camera preview

Gateways
- Link and unlink Telegram and other networks
- Network mark on a gateway contact's picture
- Bot commands from a gateway contact

Notifications
- One notice per chat, cleared when read
- Unread count in the title and the launcher
- Push while closed: Web Push, UnifiedPush, FCM
- Per-chat mute

App
- Night and Day themes, accent colour, wallpaper
- Seven languages
- Tray icon, own title bar on Linux and macOS
- Backup and restore (XEP-0227)
- Connection info and an XML console
- `--profile NAME` for several desktop instances

Not yet tried on a real device: round video messages, calls and FCM push
on a phone; the device lock on a phone, a Mac or a Windows PC; the macOS
app beyond its start. Tests run against a mock backend, not real servers.

More: [i18n](docs/i18n.md), [push](docs/push.md),
[delivery](docs/delivery.md), [discovery and gateways](docs/discovery.md),
[Android calls](docs/android-calls.md),
[Telegram secret chats](docs/telegram-secret-chats.md),
[macOS](docs/macos.md), [how features are added](docs/porting-from-qt.md).

## Architecture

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
| `ui/` | TypeScript | the client: views (38,749), state (21,390), protocol and the mock backend (8,270), the rest (1,704) | 70,113 | 74,307 | 99.8% |
| | JS | two boot scripts that catch an old browser | 73 | -- | not measured |
| `src-tauri/` | Rust | the shell: libtacky binding, files, notices, push, tray, windows | 7,683 | 5,330 | 97.2% (all of `src-tauri/src` on Linux) |
| `src-tauri/gen/android/` | Kotlin | push, notifications, calls, files, share target | 4,352 | 5,968 | 98.1% |
| `worker/` | JS | the worker, its OPFS store and file system | 880 | 1,997 | 99.9% |
| | C | the backend host compiled to wasm | 439 | -- | not measured |
| | Tcl | a package index for stubs | 4 | -- | not measured |
| **total** | TypeScript 70,113 · Rust 7,683 · Kotlin 4,352 · JS 953 · C 439 · Tcl 4 | | **83,544** | **87,602** | |
| everything else | make, sh, Python, JS | `tools/`, `docker/`, `flatpak/`, the Makefiles; not in the total | 7,708 | -- | -- |

Measured on 2026-10-27 at 9be1dbac, v0.7.5-rc1 (libtacky 2c5cf0ee, v1.1.5-rc1).

- *code*: non-blank, non-comment lines of the files git tracks, by the
  rules of libtacky's `tools/stats.py`. The generated wire API
  (`ui/src/protocol/generated/api.ts`, 14,588 lines), JSON, CSS, HTML and
  the language catalogues are not counted.
- *tests*: `ui/test/`, `src-tauri/tests/`, Rust `#[cfg(test)]` modules,
  Kotlin `src/test/` and `src/testGms/`, `worker/test/`.
- *coverage*: line coverage. `make coverage-ui` runs the UI tests under V8
  over every `ui/src` file but the generated API: 53,225 of 53,340 lines,
  90.9% of branches. `make coverage-shell-all` runs all of `src-tauri/src`
  on Linux under LLVM, with libtacky faked (feature `fake-tacky`): 97.2%.
  `make coverage-android` runs the Kotlin unit tests under JaCoCo with
  Robolectric: 2,719 of 2,773 lines (98.1%). `make coverage-worker` runs the
  worker's node suites: 873 of 874 lines. Measured 2026-10-27.

## Tests

| suite | command | files | cases | last run |
|---|---|---:|---:|---|
| UI (vitest, happy-dom) | `make test-ui` | 360 | 3,869 | 2026-10-27: 3,861 passed, 8 skipped |
| Types and catalogues | `make check` | -- | -- | 2026-10-27: passed, 1,994 strings in all seven languages |
| Shell, plain-std modules | `make test-shell` | 31 | 240 | 2026-10-27: all passed |
| Shell, whole crate with `libtacky.a` | `make test-embed` | 41 | 263 | not run for this count |
| Android JVM unit tests | gradle in the android image (`make coverage-android`) | 45 | 417 | 2026-10-27: all passed |
| wasm worker under node | `make test-worker` | 5 | -- | 2026-10-27: all passed |
| WebKitGTK layout smoke | `make webkit-smoke` | 1 | 4,412 checks | 2026-10-27: all passed |
| Chromium smoke of `dist/web` | `make web-smoke` | 1 | 1 | not run for this count |

## Platforms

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

Everything builds in this repository's container images. The host needs
git and podman (or docker). On the host, `make <goal>` starts the
container and runs the goal there. On macOS there is no image and targets
run on the Mac ([docs/macos.md](docs/macos.md)). `HOST=1` runs a target on
the host anyway.

```sh
git clone --recurse-submodules https://dev.another.im/another-im/anotherim-js.git
cd anotherim-js
make docker-build                 # backend, dist/web, web tarball, AppImage
make test-ui check test-shell     # tests that need no backend
```

| build | target | output |
|---|---|---|
| Browser | `make docker-build` or `make web-tar` | `dist/web/`, `dist/anotherim-js-<version>.tar.gz` |
| Linux AppImage | `make bundle-appimage` | `dist/another-im-tauri-<version>-x86_64.AppImage` |
| Linux Flatpak | `make bundle-flatpak` | `dist/another-im-tauri-<version>-x86_64.flatpak` |
| Windows | `make bundle-windows`, or `make docker-windows` with a wine smoke run | NSIS installer and portable zip |
| Android | `make bundle-android` | `dist/another-im-tauri-<version>.apk` (UnifiedPush, no Google code) |
| Android with FCM | `make bundle-android-gms ANOTHER_IM_GOOGLE_SERVICES=<file>` | `dist/another-im-tauri-<version>-gms.apk` |
| macOS | `make bundle-macos`, on a Mac | unsigned `.app` and `.dmg` |

The AppImage is built on Rocky Linux 9, with WebKitGTK and its stack
compiled from source. `docker/appimage.sh` refuses a bundle that needs
glibc above 2.35 or libstdc++ above 3.4.29. The first image build takes
about an hour.

The apk is signed when `ANOTHER_QT_ANDROID_KEYSTORE`,
`ANOTHER_QT_ANDROID_KEY_ALIAS` and `ANOTHER_QT_ANDROID_KEYSTORE_PASS` are
set.

Everyday targets:

| target | what it does |
|---|---|
| `make`, `make web` | the browser client in `dist/web` |
| `make backend` | `libtacky.a`, the media backend and the wasm backend, under `build/backend` |
| `make test` | `test-ui`, `test-shell`, `test-worker`, and `test-embed` when `libtacky.a` is built |
| `make check` | `tsc`, then `make i18n-check` |
| `make coverage` | `coverage-ui` and `coverage-shell`, reports in `build/coverage/` |
| `make webkit-smoke` | every screen drawn in WebKitGTK (`SMOKE_LANG=uk` for a language pack) |
| `make dev` | the UI on http://localhost:5173 with hot reload (`DEV_BACKEND=mock`: no backend) |
| `make app` | the desktop window, debug, after `make backend` |
| `make docker-shell` | a shell in the image (`PROFILE=android`, `windows`, `flatpak`, `appimage`) |
| `make help` | every target |

Build knobs: `AUTH_SOURCES` (`xmpp`, `sso`) picks the welcome screen's
ways in, `SSO_BROKER_URL` names the broker, `MODULES` (`calls`,
`transports`, `threads`, `backup`) leaves optional areas out of the bundle.

## Running

The apps keep their data under `~/.config/libtacky/another-im-js` and its
XDG siblings, or the platform's equivalent. The browser keeps it in the
Origin Private File System. One profile serves one app at a time.

Command-line options: `--config-dir`, `--data-dir`, `--cache-dir`,
`--debug-level`, `--debug-file` (or `ANOTHERIM_DEBUG_LEVEL`,
`ANOTHERIM_DEBUG_FILE`). On the desktop `--profile NAME` (or
`ANOTHER_IM_PROFILE`) runs a separate profile, so several instances can run
at once.

The app ID is `im.another.messenger`. It was `im.another.desktop` up to
0.4.6. The desktop moves the old data on first start. On Android the new ID
is a separate app: sign in again, then remove the old one.

## Serving the browser client

```sh
make web-up      # nginx with dist/web on 127.0.0.1:8080 (WEB_BIND, WEB_PORT)
make web-down
make systemd-unit > ~/.config/containers/systemd/anotherim-js.container   # podman Quadlet
```

Put a TLS proxy in front: the store, the service worker, the camera and the
microphone need https. The client finds the XMPP WebSocket through the
domain's host-meta, else at `wss://<domain>/xmpp-websocket`.

## The backend

libtacky is the submodule `libtacky/`, tracking its `develop` branch. The
build looks for it at `TACKY_ROOT`, then `../libtacky`, then the submodule.
To move the pin:

```sh
git submodule update --remote libtacky && git add libtacky
```

## Licence

anotherim-js is MPL-2.0 (`LICENSE`). libtacky is GPL-3.0, so a build as a
whole is distributed under the GPL-3.0. Bundled third-party parts:

- Fira Sans Condensed, SIL Open Font License 1.1 (`ui/public/fonts/OFL.txt`)
- Lucide icons, ISC, some from Feather, MIT (`ui/public/licenses/lucide.txt`)
- FFmpeg decoders for H.264, HEVC and AAC in the AppImage, LGPL-2.1+
  (patent-encumbered in some countries)

The two sounds are generated by `tools/sounds/make-sounds.py`.
