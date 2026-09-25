# The Estonian edition

The same application built as a second product, as another-im-qt builds
`another-im-qt` and `another-im-qt-eesti` from one tree (`ANOTHER_QT_ESTONIAN`,
another-im-qt `docs/android-features.md`). Here the switch is a set of
`-eesti` make targets over one Vite variable.

| | plain | eesti |
|---|---|---|
| sign in with a Jabber ID and a password, or register one in-band | yes | -- |
| "Sign in with Estonian ID" (riigi SSO through the broker) | -- | the one way in: on the welcome screen and in the add-account sheet |
| "Use custom SSO broker address" folded under that button | -- | yes; the address becomes the `sso_broker_url` setting |
| the welcome screen (the Eesti gradient, the another.im logo) | -- | until there is an account |
| "This is you" after a state sign-in (D6) | -- | once per account |
| contacts first: no composer for a stranger (C18) | -- | on by default, a switch in Preferences |

Everything Estonian asks `edition.eesti` (`ui/src/edition.ts`) when it draws
or acts, never at import time, which is `App.ssoAvailable` read at run time
in Qt. So both products carry the same code, and the plain one draws exactly
what it drew before the edition existed; `test/eesti.test.ts` and the plain
smoke screens hold it to that.

## Building each product

The edition is chosen by target, never by a variable on the command line:
every ordinary target builds the plain client, and the same name with
`-eesti` builds the Estonian edition. Nothing builds the Estonian edition
unless one of those is named, and the superproject's release targets build
only the plain browser client and desktop shell (the Estonian product of the
release is the Qt client's, `another-im-eesti`).

```sh
make build                   # plain UI into ui/dist
make build-eesti             # the Estonian UI into ui/dist-eesti
make web-eesti               # the Estonian web client, dist/web-eesti
make web-tar-eesti           # ... as dist/another-im-web-eesti-<version>.tar.gz
make dev-eesti               # vite dev server, mock backend, stand-in broker
make app-eesti               # the desktop window (debug), as the Eesti product
make bundle-eesti            # .deb and AppImage of "another.im eesti"
make bundle-macos-eesti
make webkit-smoke-eesti
```

The two editions keep apart on disk (`ui/dist` and `ui/dist-eesti`,
`dist/web` and `dist/web-eesti`; the Eesti Tauri overlay names
`../ui/dist-eesti` as its `frontendDist`), so one can be built after the
other without a clean. Inside the Makefile the `-eesti` targets run a
recursive make with `EDITION=eesti`, which the UI reads as `VITE_EDITION`
(`ui/src/edition.ts`); that variable is the mechanism, not the interface.
Three more variables are passed to the UI when set, as `VITE_SSO_*`:

| make | Vite | default | what |
|---|---|---|---|
| `SSO_BROKER_URL` | `VITE_SSO_BROKER_URL` | `https://sso.gosplan.ee` (in `make dev-eesti`: the stand-in at `/mock-sso`) | the broker, as Qt's `ANOTHER_QT_SSO_BROKER_URL` |
| `SSO_CLIENT_ID` | `VITE_SSO_CLIENT_ID` | `another-im-qt` | the `client_id` the broker knows this client by |
| `SSO_WEBSOCKET_URL` | `VITE_SSO_WEBSOCKET_URL` | none | the RFC 7395 endpoint a browser account made by a state sign-in dials |

At run time the settings `sso_broker_url` and `sso_websocket_url` win over
the build's values (`sso_broker_url` is the Qt client's own key; the desktop
shell shares its store, so one setting serves both).

## Which ways in a build offers

The edition says which product this is; three build-time switches say which
ways in it offers, and the edition only sets their defaults
(`ui/src/edition.ts`, `edition.auth`; another-im-qt's `ANOTHER_QT_AUTH_*`
are the same three):

| make | Vite | what | plain default | eesti default |
|---|---|---|---|---|
| `AUTH_PASSWORD=1\|0` | `VITE_AUTH_PASSWORD` | normal auth: a Jabber ID and a password, and the in-band registration (XEP-0077) that makes one | on | off |
| `AUTH_MODERN=1\|0` | `VITE_AUTH_MODERN` | modern auth: this device signed in with a code from one already signed in (SASL2 + FAST, the device link) | on | off |
| `AUTH_SSO=1\|0` | `VITE_AUTH_SSO` | gov.SSO: the state sign-in through the broker (below) | off | on |

Anything but `1`/`0` (`on`/`off`, `true`/`false`, `yes`/`no` are read too)
keeps the default. What follows from each:

- the plain first-run screen (`views/welcome.ts`) draws the Jabber ID pair
  with the password, the scanner with the device link, the state sign-in
  with gov.SSO, and the restore of a backup always (it is a way back, not a
  way in);
- the Estonian welcome screen leads with the state sign-in when it is on and
  offers "Use an XMPP account" under it when the password is on too;
- the add-account sheet is the form (with the state sign-in beside it when
  both are on), or the state sign-in alone without the password, or a line
  saying the build offers no way to add an account here;
- the sign-in wiring (`views/eesti/index.ts`) follows `auth.sso`, not the
  edition, so `make build AUTH_SSO=1` is a plain client that signs in through
  the broker too.

So `make build-eesti AUTH_PASSWORD=1` is the Estonian edition with the
Jabber ID form folded back in, as the Qt client's Estonian edition has it,
and the defaults are the two products described below.

## The one way in, and the custom broker

The Estonian edition signs in through the state and nothing else. The
welcome screen has "Sign in with Estonian ID" and no Jabber ID button; the
add-account sheet (the rail's "+", for a second account) has the same button
and neither the JID form nor the Register tab. The plain edition keeps both,
untouched. This is stricter than the Qt client, which folds "Use an XMPP
account" under the state sign-in in its Estonian edition too; the decision
for this client was that the Estonian product has no XMPP form at all
(2026-09-24).

Under the button, in both places, sits "Use custom SSO broker address", as
`AddAccountSheet.qml` and `WelcomeScreen.qml` have it: a fold with one field,
its placeholder the build's address (`SsoLogin.defaultBrokerUrl`, that is
`SSO_BROKER_URL` or `https://sso.gosplan.ee`). Typed there, the address
becomes the `sso_broker_url` setting the moment the sign-in starts, so it
stays for the next time; the fold opens by itself while the address in force
is not the build's, so what is set can be seen and undone. "Use the default
SSO broker" clears the setting for good (the Qt client only puts the default
back into the field). An address is accepted when it is https, or plain http
to this machine alone -- `localhost` as the whole host name, or a loopback
address (`SsoLogin::isAllowedBroker`): the token exchange brings the new
account's password back over it. Anything else greys the button and marks
the field, and the setting is left as it was. `SsoLogin.start` checks the
address in force the same way, so a build variable or an older setting that
names plain http fails with a message rather than sending a password in
clear; `make dev`'s stand-in at `http://localhost:<port>/mock-sso` passes.

The desktop product is `src-tauri/tauri.conf.json` with
`src-tauri/tauri.eesti.conf.json` merged over it (JSON merge patch, RFC 7396):
product name `another.im eesti`, identifier `im.another.desktop.eesti`,
binary `anotherim-eesti`, window title to match, and its own D-Bus service
(`dbus/im.another.desktop.eesti.service`) in the `.deb` in place of the plain
one, which the overlay removes with `null` -- so the two packages install
side by side and a UnifiedPush wake-up starts the product it was meant for.
`tauri build` takes it as `--config`; `make app` passes the same JSON as
`TAURI_CONFIG`, which tauri-build reads when it generates the context.

Both desktop products use tacky's store under `~/.config/tacky` like the Qt
clients, so they see the same accounts and cannot run at once: the profile
lock refuses the second (README, "only one may hold it").

## The sign-in, per host

The contract is another-im-qt `docs/sso-broker.md`; `ui/src/state/sso.ts` is
`SsoLogin.cpp` in TypeScript and is the same on every host up to where the
browser comes back:

1. `state` = base64url of 16 random bytes (22 characters), `code_verifier` =
   base64url of 32 (43 characters), `code_challenge` = base64url(SHA-256(verifier)).
2. `GET <broker>/v1/authorize?client_id=…&response_type=code&redirect_uri=…&state=…&code_challenge=…&code_challenge_method=S256&ui_locales=et|ru|en`,
   in that order.
3. The browser comes back to `redirect_uri` with `code` and our `state`, or
   `error` and `error_description`, which is shown verbatim. A return with any
   other state moves nothing.
4. `POST <broker>/v1/token` with `{grant_type: "authorization_code", client_id, code, code_verifier, redirect_uri}`
   as JSON. `200` gives `{jid, credential: {type, secret}, display_name, given_name, family_name, photo?}`;
   anything else shows the broker's `error_description`, else its `error`,
   else the status. A failed trade spends the code, so nothing retries it.
5. `type == "password"`: `account add {acc, password}` and `account enable {acc}`
   (plus `websocket_url` in a browser, below), then the profile screen if the
   account has not answered it before. Any other type is refused with "The
   sign-in service returned a … credential, which this build cannot use yet."

### Desktop (Tauri): a loopback redirect

As Qt's desktop does. The page asks the shell (`src-tauri/src/sso.rs`):

- `sso_listen {state}` binds `127.0.0.1` on a port of the system's choosing
  and answers `http://127.0.0.1:<port>/callback`, which the broker accepts
  exactly, any port (`util::redirect_uri_allowed` with
  `http://127.0.0.1:{port}/callback`; `localhost` is refused);
- `sso_open {url}` opens the system browser with the platform's opener
  (`xdg-open`, `open`, `rundll32 url.dll,FileProtocolHandler`): GovSSO's page
  belongs in a real browser, and this adds no crate;
- `sso_wait` resolves with the URL of the one request that carried our state,
  which gets "Signed in. You can close this page and return to another.im.";
  anything else gets "Nothing to do here" and changes nothing. The port is
  held at most 600 s, the broker's session lifetime;
- `sso_token {url, body}` does the POST from the shell: from
  `tauri://localhost` it would be a cross-origin request, and the broker
  sends no CORS headers.

The listener and the request parser are plain `std` in the library
(`src-tauri/src/loopback.rs`); `make test-shell` runs their tests with rustc,
needing neither the webview nor `libtacky.a`, and `cargo test --lib` runs
the same ones where the archive is built.

### Browser: the page is its own redirect URI

`redirect_uri` is the page itself with one parameter:
`<origin><path>?sso=callback` -- for a client at `https://chat.example.ee/`,
exactly `https://chat.example.ee/?sso=callback`. Before leaving, the page
keeps `{state, verifier, redirect_uri, broker, client_id}` in sessionStorage
(one tab's, gone with it). The broker appends `&code=…&state=…`; the page
that loads takes the query off the address bar at once (a reload cannot
trade the code twice), checks the state against what it kept, and trades the
code with `fetch`. The page's own query (`?backend=…`) is not carried across.

WebCrypto is needed for the challenge, so the page must be a secure context:
https, or `localhost`. Over plain http the button says so instead of failing.

### `make dev`: a stand-in broker

`make dev-eesti` points the page at `/mock-sso` on the dev server,
which `ui/src/protocol/mock/sso-broker.ts` answers (`apply: 'serve'`, so no
build carries it): `/v1/authorize` checked as the broker checks it, one
button for GovSSO's chooser, and `/v1/token` with PKCE, `redirect_uri`
equality and single use. It signs everyone in as Mari Maasikas, with a
photo, so the profile screen has something to show. The mock backend adds
a stranger, Kadri Kask, to meet the gate; in a built page
`anotherim.backend.notify('mock', 'stranger', {})` does the same.

## What a broker deployment needs for the web client

The desktop product needs nothing new: it registers the loopback URI the Qt
desktop client already does, under the same `client_id`.

The web client needs two things that are deployment configuration, and one
that today's broker cannot do:

1. **The redirect URI, exactly.** Add the page's
   `https://<host><path>?sso=callback` to `[app] redirect_uris` in the
   broker's `broker.toml` (the rig: `APP_REDIRECT_URIS`), beside
   `im.another.qt://sso/callback` and `http://127.0.0.1:{port}/callback`.
   Matching is exact string equality, so the scheme, host, port, path
   (including a trailing `/`) and `?sso=callback` must be what the page will
   send, and a client served at two addresses needs both.
2. **CORS on `POST /v1/token` for the page's origin.** The page trades the
   code with `fetch`, a cross-origin request with a JSON body, so the browser
   sends a preflight `OPTIONS /v1/token` and then reads the answer only if
   the broker's reply allows it. The broker has no CORS layer (its clients
   were native), so a deployment puts it in front: for the page's origin
   exactly, answer `OPTIONS /v1/token` with `204` and
   `Access-Control-Allow-Origin: https://<host>`,
   `Access-Control-Allow-Methods: POST`,
   `Access-Control-Allow-Headers: Content-Type`, and add
   `Access-Control-Allow-Origin: https://<host>` to the `POST` answer. Never
   `*`: the answer carries a password. With `RIG_MODE=public` the broker
   serves HTTPS itself, so there is no proxy to do it and the broker would
   need the layer (an `another-xmpp-server` change, not made here). Without it
   the sign-in reaches the broker, spends the code, and the page sees
   "The sign-in service could not be reached."
   `/v1/authorize` needs nothing: it is a navigation, not a fetch.
3. **A client of its own is not possible yet.** The broker registers one
   app client (`[app] client_id`, checked on both endpoints), so the web
   build uses `another-im-qt` by default and shares its registration. If the
   broker learns several clients, build the web client with
   `SSO_CLIENT_ID=another-im-js` and register that id with only the web
   redirect URI.

And, outside the broker: a browser has no TCP, so an account made by a state
sign-in in a browser needs the deployment's WebSocket endpoint --
`SSO_WEBSOCKET_URL` at build time or the `sso_websocket_url` setting -- until
XEP-0156 discovery exists. The desktop dials the domain as the Qt client does
and ignores both.

## Where it differs from Qt, and why

- **No Jabber ID form in the Estonian edition, folded or not.** Qt keeps
  "Use an XMPP account" (and registration, the device-link code and the
  backup restore) under the state sign-in; here the edition has one way in,
  by decision (above). Nothing of the JID form is compiled out: the plain
  product is the same bundle with `edition.eesti` false.
- **"Use the default SSO broker" clears the setting**, not just the field.
- **The welcome screen is the Estonian edition's only.** Qt shows it in both
  products; here the plain one keeps its old first screen, since the brief
  was that the plain build is unaffected. Qt's `locked` phase is not in it:
  the PIN gate is `<aim-app-lock>`, which already covers the window.
- **The bounce gate is the Estonian edition's only.** Qt's chat page asks
  after a `policy-violation` bounce even in the plain client; here the whole
  gate is registered by the edition, for the same reason.
- **No `$ANOTHERIM_SSO_BROKER`.** A page has no environment; the build
  variable and the setting cover both of its uses.
- **The browser redirect** is this client's own (Qt has none): the page as
  its redirect URI and sessionStorage across the trip.
- The contacts-first switch is in Preferences under "Chats", as in Qt, and
  only in the Estonian edition.

## Not tested

- Against a real broker, GovSSO or `sso.gosplan.ee`: never contacted. The
  flow is tested against fakes and the stand-in, whose checks follow
  `handlers.rs`.
- The desktop flow end to end: the loopback listener is tested on
  127.0.0.1 with a real socket, and the binary builds with the commands in it
  (both configs pass `cargo check --features desktop`), but no window has
  opened a system browser or run `sso_token`. The macOS and Windows openers
  are written, not run.
- The bundles: `make bundle-eesti` has not been run; the overlay is
  checked by tauri-build parsing it (`TAURI_CONFIG`), not by a built `.deb`.
- The browser round trip against the wasm backend, and the CORS setup of
  item 2 above.

> Since 2026-09-25 the Estonian product is a universal build: the welcome card is shared with the plain client (Log in with Jabber / Log in with SSO broker / Create an account, chosen by `AUTH_SOURCES`), the state sign-in is the broker screen with the state's broker compiled in, and the `-eesti` targets are the preset `AUTH_SOURCES=sso` plus the broker URL. What this document says about a separate Eesti welcome screen and a sign-in without a Jabber form describes the tree before that day; see the README "Build knobs".
