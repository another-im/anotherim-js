# anotherim-js

Another IM, an XMPP messenger: one interface in TypeScript for the browser,
Linux, Windows, macOS and Android. The protocol, the local store, encryption
and calls come from [libtacky](https://dev.another.im/another-im/libtacky).

Version 1.5.0-rc9, a release candidate; the release is 0.10.6. Licence MPL-2.0.

![A chat on the desktop in the Night theme](docs/screenshots/desktop-chat.png)

<img src="docs/screenshots/phone-room.png" alt="A group chat on a phone in the Day theme" width="300"> <img src="docs/screenshots/phone-chats.png" alt="The chat list on a phone in the Night theme" width="300">

The people are invented.

## Get it

| platform | from | needs |
|---|---|---|
| Android | the apk on the [releases page](https://dev.another.im/another-im/anotherim-js/releases) | Android 11, arm64 |
| Linux | our [Flatpak repository](docs/flatpak.md), or the AppImage | x86_64; glibc 2.34 for the AppImage |
| Windows | the installer or the portable zip, unsigned | Windows 10, WebView2 |
| Browser | serve it yourself: the tarball, or the image `dev.another.im/another-im/anotherim-js-web` ([how](docs/building.md#serving-the-browser-client)) | Chromium 97, Firefox 114, Safari 16 |
| macOS | build it on a Mac ([how](docs/macos.md)) | macOS 11, Apple silicon |

```sh
flatpak install --from https://flatpak.another.im/another-im.flatpakref        # the release
flatpak install --from https://flatpak.another.im/another-im-beta.flatpakref   # betas
```

## Features

- Several accounts; in the desktop and Android apps each goes directly or through
  Tor, I2P or a proxy
- One-to-one and group chats, history from the server, search
- Replies, edits, reactions, threads, pins, polls, stickers, albums
- Rooms with text and voice channels ([MUX](docs/mux.md))
- OMEMO, on by itself; keys checked by QR code
- OTR and Telegram secret chats, encrypted Matrix chats, OpenPGP and Delta
  Chat (the last two experimental, off until you turn them on)
- Files through the server or straight to the contact; photos go without place
  and camera data
- Voice and round video messages
- Audio and video calls, group calls, screen sharing
- Drafts, pins, mutes and read marks on all your devices
- Push while the app is closed: Google, UnifiedPush, Web Push ([docs/push.md](docs/push.md))
- The local store encrypted with the system's keyring; a PIN on Android
- Apps in chats (WebXDC) and Telegram bots' web apps, sealed off
- Other networks through gateways: Telegram, Matrix, mail
- Five languages, day and night, [your own CSS](docs/customization.md)

[docs/features.md](docs/features.md) has the whole list, with what has not been
tried on a real device yet.

## How it fits together

```
                ui/                 TypeScript + lit: views, state
                 │                  one Transport interface, JSON
     ┌───────────┼────────────┐
   mock        worker        tauri
  in-page    libtacky as     libtacky.a in the shell
  (tests)   wasm (browser)   (desktop, Android)
```

- `ui/` is the client. It speaks no XMPP itself.
- `src-tauri/` is the shell, in Rust: files, notices, push, tray, windows.
- `src-tauri/gen/android/` is the Kotlin side: push, notifications, calls.
- `worker/` runs libtacky in a browser worker.

[docs/tests.md](docs/tests.md) has the suites with their last results, the
lines of code and the coverage.

## Building

Everything builds in this repository's container images. The machine needs git
and podman or docker.

```sh
git clone --recurse-submodules https://dev.another.im/another-im/anotherim-js.git
cd anotherim-js
make docker-build             # backend, browser client, AppImage
make test-ui check test-shell # the tests that need no backend
make dev                      # http://localhost:5173 (DEV_BACKEND=mock: no backend)
```

| target | what it builds |
|---|---|
| `make web-tar` | the browser client |
| `make bundle-appimage`, `make bundle-flatpak` | Linux |
| `make bundle-windows` | Windows |
| `make bundle-android` | Android; Google push needs `ANOTHER_IM_GOOGLE_SERVICES=<file>` |
| `make bundle-macos` | macOS, on a Mac |
| `make help` | every target |

More in [docs/building.md](docs/building.md); distributions, Nix and a libtacky
built apart in [docs/packaging.md](docs/packaging.md).

## Docs

- For the person: [features](docs/features.md), [rooms with channels](docs/mux.md),
  [windows](docs/multi-window.md), [your own CSS](docs/customization.md),
  [Telegram links](docs/telegram-links.md), [the PIN on Android](docs/android-pin.md)
- For whoever runs a server: [push](docs/push.md), [discovery and
  gateways](docs/discovery.md), [serving the browser client](docs/building.md#serving-the-browser-client)
- For whoever changes the code: [how features are added](docs/porting-from-qt.md), [tests](docs/tests.md),
  [dialogs](docs/dialogs.md), [languages](docs/i18n.md), and the rest of [docs/](docs)

## Licence

Copyright (c) 2026 Another Foundation MTÜ

anotherim-js is MPL-2.0 ([LICENSE](LICENSE)). libtacky is GPL-3.0-only, so a
build as a whole is under the GPL-3.0-only. Settings, About lists every
component the app ships, with its licence.
