# Building and running

## In containers

Everything builds in this repository's container images. The host needs
git and podman (or docker). On the host, `make <goal>` starts the
container and runs the goal there. On macOS there is no image and targets
run on the Mac ([macos.md](macos.md)). `HOST=1` runs a target on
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
| Linux Flatpak, our repository | `make flatpak-repo`, then `make flatpak-publish` | the signed `stable` or `beta` branch in `FLATPAK_REPO`, uploaded to flatpak.another.im ([flatpak.md](flatpak.md)) |
| Windows | `make bundle-windows`, or `make docker-windows` with a wine smoke run | NSIS installer and portable zip (signing: docs/windows.md) |
| Android | `make bundle-android ANOTHER_IM_GOOGLE_SERVICES=<file>`, the Firebase project's `google-services.json` | `dist/another-im-tauri-<version>.apk`; signed, also a copy of the same bytes as `…-gms.apk`, the name the build with Google push had before 0.11 (both on the release page through 0.11.x, the copy gone in 0.12). Without the file the apk builds and offers no Google push |
| macOS | `make bundle-macos`, on a Mac | unsigned `.app` and `.dmg` |

The AppImage is built on Rocky Linux 9, with WebKitGTK and its stack
compiled from source. `docker/appimage.sh` refuses a bundle that needs
glibc above 2.35 or libstdc++ above 3.4.29. The first image build takes
about an hour.

The web image (`docker/web.Dockerfile`, which the Android one builds
on) carries emsdk's Emscripten 6.0.13 and one Rust, 1.99.1, with the
`wasm32-unknown-emscripten` standard library: the same compiler builds
the native parts and the wasm worker.

The apk is signed when `ANOTHER_QT_ANDROID_KEYSTORE`,
`ANOTHER_QT_ANDROID_KEY_ALIAS` and `ANOTHER_QT_ANDROID_KEYSTORE_PASS` are
set. A signed release without `ANOTHER_IM_GOOGLE_SERVICES` is refused: over
an app that pushes through Google it would end those pushes;
`ANOTHER_IM_NO_GOOGLE_PUSH=1` builds one without on purpose.

The apk's version code (`bundle.android.versionCode` in `tauri.conf.json`)
is counted from the version: `node tools/android-version-code.mjs
1.5.0-beta1` prints it, `make check` and the apk's build fail on another.
Android installs no apk whose code is below the installed one's. From 1.0 on
it is major, minor (2 digits), patch (3) and build (3): alphaN 100 + N,
betaN 300 + N, rcN 600 + N, the release 900.

| version | code |
|---|---|
| 1.5.0-beta1 | 105000301 |
| 1.5.0-rc1 | 105000601 |
| 1.5.0 | 105000900 |
| 1.5.1-beta1 | 105001301 |
| 2.0.0 | 200000900 |

Name it for a release too: Tauri's own for a config without one (1005000 for
1.5.0) is below the betas'. 0.11 had minor * 1000 + patch (0.11.0-betaN
10900 + N, rcN 10950 + N). 0.10's is counted by hand (0.10.6 is 9130, 0.10.7
9140) and stays below 10900. No build of an older line installs over a newer
line's app.

The other packages go by the version itself, and take 1.5.0-beta1 as newer
than 0.11.0-rc2 and older than 1.5.0: the Windows installer compares as
semver, Flatpak's branches move forward by `flatpak/build.sh`, and AppStream
needs the pre-release behind a tilde (`1.5.0~beta1` in the metainfo). Stop at
beta9 and rc9: to semver beta10 is older than beta2, and the Windows
installer then speaks of a newer version being installed.

Everyday targets:

| target | what it does |
|---|---|
| `make`, `make web` | the browser client in `dist/web` |
| `make backend` | `libtacky.a`, the media backend and the wasm backend, under `build/backend` |
| `make test` | `test-ui`, `test-shell`, `test-worker`, and `test-embed` when `libtacky.a` is built |
| `make check` | `tsc`, `make i18n-check`, `make log-words-check`, `make check-names` and `make check-version-code`; offline, no audit |
| `make release-check` | before every release: `make check-pins` (`libtacky/` is the pinned commit) and `make audit` (online) |
| `make audit` | `src-tauri/Cargo.lock` against the RustSec advisory database, fetched into `build/advisory-db` (`AUDIT_OFFLINE=1`: the cached copy). A vulnerability fails; unmaintained, unsound and yanked warn. `audit.toml` is the allow-list; each entry needs a reason and a date |
| `make coverage` | `coverage-ui` and `coverage-shell`, reports in `build/coverage/` |
| `make webkit-smoke` | every screen drawn in WebKitGTK (`SMOKE_LANG=uk` for a language pack, `SMOKE_ONLY="chat list,room"` for some screens, `SMOKE_JOBS=n` processes at once) |
| `make screenshots` | the README's pictures, from the mock's invented showcase world, into `docs/screenshots/` |
| `make dev` | the UI on http://localhost:5173 with hot reload (`DEV_BACKEND=mock`: no backend) |
| `make app` | the desktop window, debug, after `make backend` |
| `make docker-shell` | a shell in the image (`PROFILE=android`, `windows`, `flatpak`, `appimage`) |
| `make help` | every target |

Build knobs: `AUTH_SOURCES` (`xmpp`, `sso`) picks the welcome screen's
ways in, `SSO_BROKER_URL` names the broker, `MODULES` (`calls`,
`transports`, `threads`, `backup`) leaves optional areas out of the bundle,
`GUEST_SERVER` names the server the guest page signs guests in on (a web
app of its own deployment; web.another.im's is another.im).
`XML_LOG=1` (`make app XML_LOG=1`, `make bundle-appimage XML_LOG=1`, the
Flatpak and Windows goals alike) builds a test shell with the XML log
below; a build without it has none of that code, and the released builds
are made without it.

## Running


The apps keep their data under `~/.config/libtacky/another-im-js` and its
XDG siblings, or the platform's equivalent. The browser keeps it in the
Origin Private File System. One profile serves one app at a time.

Command-line options: `--config-dir`, `--data-dir`, `--cache-dir`,
`--debug-level`, `--debug-file` (or `ANOTHERIM_DEBUG_LEVEL`,
`ANOTHERIM_DEBUG_FILE`). On the desktop `--profile NAME` (or
`ANOTHER_IM_PROFILE`) runs a separate profile, so several instances can run
at once. Only these reach the backend (debug builds take `--webrtc-lib` and
`--media-backend` too), and options go before an `xmpp:` or `tg:` link: nothing
after the link, or after `--url`, is read as one.

`ANOTHERIM_XML_LOG=FILE` (desktop, a build with `XML_LOG=1`) writes every
account's XML console to FILE, one JSON object per element (`acc`, `dir`,
`ts`, `bytes`, `xml`; the backlog from before an account's console went on
carries `"backlog":1`), redacted as in the console window. For test sessions that keep the stanzas
as proof; it sets `xml_console_backlog` to 2000 so a session's start is
kept, and puts the earlier value back at a clean quit. A crash leaves it at
2000 (every later session keeping a backlog in memory); the next start with
the variable puts it back to unset when it quits.
The file is made readable by its owner only (it holds unencrypted message
bodies), its first line names the build (`{"xml_log":1,"version":...}`), the
shell log notes that it is on, and it stops at `ANOTHERIM_XML_LOG_MAX` bytes
(512 MiB unless set, 0 for no cap) with a last line saying so. In the
Flatpak: `flatpak run --env=ANOTHERIM_XML_LOG=FILE --filesystem=DIR`.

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

A deployment of its own names its servers in `site.json` beside the page
(`ui/src/state/site.ts`), its own domain first:

```json
[{"domain": "chat.example.org", "websocket": "wss://chat.example.org:5443/websocket"}]
```

The image serves the file mounted at `/usr/share/nginx/web/site.json`
(`-v ./site.json:/usr/share/nginx/web/site.json:ro`; in the Quadlet,
`Volume=/etc/another/site.json:/usr/share/nginx/web/site.json:ro`) and
answers 404 without one; another web server should too, and send it as
`application/json`: any other type is not read. The page asks for it
once a load, for at most 3 seconds, and starts meanwhile. A browser tab only;
the apps never ask.

- The first domain takes another.im's place as the provider of the sign-in
  and the sign-up; the further ones are in the provider's list.
- A new account of exactly one of these domains is given that address, so
  the domain needs no host-meta. An address the person typed, one in a
  sign-in code, `sso_websocket_url` and `SSO_WEBSOCKET_URL` go before it;
  it goes before host-meta. The account keeps it: when the file goes or
  changes, accounts already made stay at the old address, which can be
  changed in the account's settings. So keep an old address answering.
- The server's own sign-in page (OAuth) is looked for through that address
  too, and the account it makes keeps it.
- `GUEST_SERVER` goes before the first domain on the guest page.
- 20 entries at most, `wss://` addresses only. `ws://localhost` is taken too,
  but the image's Content-Security-Policy stops it on any port but the
  page's own.

#### A host for apps

Apps from chats (webxdc) run in a tab as one document, with no IndexedDB,
modules or workers, unless the deployment gives them a host
(docs/webxdc.md "An origin of its own"):

1. A wildcard name, `*.apps.example`, to the same front proxy, with a
   wildcard certificate, passing the `Host` header on. It must be under a
   registrable domain of its own (`apps-example.net`, not
   `apps.example.org` beside `chat.example.org`), used for nothing else: an
   app there can set cookies for the whole domain, and enough of them make a
   server refuse every request of that browser. A host on the Public Suffix
   List is free of that.
2. `docker/web-image.apps.conf` with the site's origin and the apps' host in
   it, mounted into `/etc/nginx/apps.d/`. Another web server answers
   `/xdc-app/boot.html`, `boot.js` and `sw.js` there with the same headers, and
   404 for all else; without `frame-ancestors` any site could empty an app's
   origin.
3. `"apps": "apps.example"` in the first entry of `site.json`.

Keep the host answering once apps have run there: what they keep is in the
browsers under that name, and an app that lives there does not open without it.

`make serve` and `make dev` answer `http://<name>.apps.localhost:8000` so too: a
`site.json` with `"apps": "apps.localhost:8000"` in `dist/web` tries it.

`make web` leaves a gzip copy (`x.gz`) beside each text and wasm file. The
image's nginx sends those as they are (`gzip_static`); another server should
do the same, or compress `tacky/tacky.data` itself: it is 9 MB of text.

## The backend (libtacky)

libtacky is the submodule `libtacky/`, tracking its `develop` branch. The
build looks for it at `TACKY_ROOT`, then `../libtacky`, then the submodule.
To move the pin:

```sh
git submodule update --remote libtacky && git add libtacky
```

and set `LIBTACKY_VERSION` to the new pin's release, abi and wire (`make
check-pins` fails until the two agree). `make log-words` then reads the
new log calls for the anonymous report; so it does after a log line of
the page or the shell is reworded (`make check` fails while the list
keeps a word no log call has any more). `LIBTACKY_PREBUILT` builds against
a libtacky built apart instead (docs/packaging.md, "Building against a prebuilt
libtacky"; [packaging.md](packaging.md)).
