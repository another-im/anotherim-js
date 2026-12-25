# A bot's web apps behind a gateway

A bot behind a gateway can have web pages of its own: Telegram's mini apps,
through a Telegram gateway. libtacky speaks the wire (its mtproto module,
`docs/protocol/mtproto-1.md` "Web apps"); this client opens the page in the
same app host as webxdc apps (docs/webxdc.md, docs/webxdc-host.md).

## Where they come from

- **A button or a reply.** The gateway marks a message's XEP-0439 button
  or reply as a web app (`Message.actions[i].app`, `responses[i].app`, with
  an opaque `app_ref`), and only for a contact of a gateway the account is
  registered with (libtacky leaves `app` false for any other sender). Both
  are drawn in the message's bubble, as every XEP-0439 button is; such a
  button carries a small mark, and pressing it opens the app instead of
  sending the press, in the chat and in the thread pane. A web-app reply is
  pressable on any row, not only the chat's newest received one as a
  plain reply is: opening an app answers nothing. A row that came
  encrypted keeps the ordinary press (libtacky refuses its ref anyway).
- **The bot's app button and chat menu.** A 1:1 bot (`ChatEntry.bot`)
  whose gateway speaks `mtproto/1` (`mtproto_capable`) is asked `mtproto
  webapp_list` once a session, when its chat opens, behind the chat's
  drawing (a failed ask is asked again at the next opening). With a menu or
  a main app, a button at the composer's start, as Telegram's menu button,
  bears the menu button's own words ("Open app" without them) and opens the
  app; with both it opens the menu app, no chooser (for real bots both are
  usually the same page). The chat's header menu has both: "Open app" opens the main app, the menu button's own words the
  menu app.

## The first open

The first open of a bot's apps asks once per account and bot: "**{bot}**
opens its own web page. It will see your IP address and your name."
(Open / Cancel). Nothing is asked of the gateway before the user's yes.
The answer is kept in the page's localStorage (`anotherim.webappConsent`,
`state/webapp-consent.ts`) and goes with the account and with Start over.

## Opening

`state/webapps.ts`:

1. `mtproto webapp_open {acc, jid, ref | kind, theme}`, the theme being our
   colours as Telegram's 15 theme parameters (#RRGGBB).
2. A `bridge` other than `telegram` opens nothing: one short line, "This
   app is not supported here." So does an address that is not https.
3. `tgWebAppVersion` in the address's fragment is set to 8.0, as Telegram
   Web K does. Apps throw on an older version, and the bot's check covers
   tgWebAppData alone.
4. The app host opens kind `web` with the page's address. The webview's
   storage is the bot's own: its instance is `sha256("webapp|acc|bot")`, so
   its cookies and storage stay between opens and are shared with no other
   bot and no webxdc app. Desktop: a data directory per instance. Android:
   a WebView profile per instance (`MULTI_PROFILE`; without it, the default
   profile, its origin's storage alone). Browser tab: the browser's own
   origin rules.
5. While it is open, `mtproto webapp_keep` runs every `keep` seconds. A
   `gone` closes the app with "The app has closed."
6. The app closes on the user's close, on the page's `web_app_close`, after
   a reply keyboard app's data, and when the bot's chat or the account goes.

The page's address carries the user's login for the bot's site (a bearer
secret). It goes from libtacky's answer to the link's open (the shell's
`apphost_open`, or the pane's relay page) and to the frame as its `src`,
and nowhere else. It is never logged (the shells log a refused address,
window or download by its scheme and host alone), never put in an error,
a title or a store, and is dropped at close. `test/webapps.test.ts` checks the console.
The desktop shell puts it in the chrome's own address (`&frame=`), which
the frame cannot read (another origin, no referrer).

## Where it shows

The same places as webxdc apps:

- **Browser tab and mock:** the side pane.
- **Desktop:** on Linux over the side pane, "Open in a window" and "Dock
  window" moving it as it is (docs/webxdc-host.md "Attached and
  detached"): its address, which carries a login, is opened once. On
  Windows and macOS a window of its own.
- **Android:** the app's own activity.

In a browser tab the page frames its own origin alone (`frame-src 'self'`).
That is what keeps a webxdc app's frame from navigating to another site.
So the pane frames our relay page `web-frame.html`. It takes the app's
address from the chrome by postMessage, never from its own address, frames
the app with the same sandbox, and passes the bridge's messages both ways
along with their origin. The relay page has a policy of its own: in the web
image's nginx and in `tools/serve.py`, `frame-src https:` and
`frame-ancestors 'self'`. What a release ships (`public/web-frame.html` and `.js`)
frames https alone and names no loopback host. Only the mock and dev
builds get a copy that also frames the mock's demo app on loopback http,
which `vite.config.ts` writes over the release's from
`src/protocol/web-frame-mock.ts`. `test/web-frame-build.test.ts` fails if
the release's copy, or the servers' policy for it, names a loopback host.

## The frame

The frame is the app's https page, a foreign origin. As in Telegram Web K:

- `sandbox="allow-scripts allow-forms allow-modals allow-popups allow-same-origin allow-pointer-lock"`.
  `allow-same-origin` is dropped if the page would be the chrome's own
  origin. There is no top navigation.
- `allow=""`: no camera, microphone or location.
- `referrerpolicy="no-referrer"`.

`allow-popups` is kept so that a page's `window.open` does not throw. Every
shell refuses new windows (desktop `on_new_window` Deny, Android
`onCreateWindow` false), so such a popup goes nowhere. In a browser tab it
opens a tab of its own, still sandboxed. The way out of a page is
`web_app_open_link`, which we ask about.

The frame waits for the main page's init to name a bridge the chrome
speaks.

## The bridge (`apphost/telegram-bridge.ts`)

The page speaks telegram-web-app.js's events: `{eventType, eventData}` as
JSON strings, by postMessage. The chrome takes messages only from the
frame's own window. For a `same_origin` app it also checks the page's
origin.

Handled:

| From the page | What we do |
|---|---|
| `iframe_ready` | `viewport_changed`, `safe_area_changed`, `content_safe_area_changed` (zeros) |
| `web_app_ready` | the chrome marks the frame ready |
| `web_app_request_theme` | `theme_changed` (also sent whenever our colours change) |
| `web_app_request_viewport`, `web_app_expand` | `viewport_changed` (the frame's size, always expanded) |
| `web_app_request_safe_area`, `…_content_safe_area` | the safe areas, zeros |
| `web_app_setup_main_button`, `…_secondary_button` | drawn by the chrome under the page; text at most 64 characters, colours `#RRGGBB` only; a press sends `main_button_pressed` / `secondary_button_pressed` |
| `web_app_setup_back_button` | a Back in the chrome's header (or a bar, under a pane's header); `back_button_pressed` |
| `web_app_setup_closing_behavior` | the chrome's close asks "Close the app? Changes you made may not be saved." first |
| `web_app_close` | closed |
| `web_app_data_send` | only for a reply keyboard's app (`data`), once, 1 to 4096 bytes: `mtproto webapp_send_data`, then closed |
| `web_app_open_link` | http/https, at most one a second, through the "Open link?" question |
| `web_app_open_tg_link` | `https://t.me` + the path, the same way |
| `web_app_open_popup` | our popup: checked as Telegram's script checks it, 1 to 3 buttons, one at a time, three in three seconds (more: `popup_closed` at once); `popup_closed {button_id}` |

Declined with Telegram Web A's answer, so that a page waiting on it does
not hang:

| Request | Answer |
|---|---|
| `web_app_request_write_access` | `write_access_requested {status: cancelled}` |
| `web_app_request_phone` | `phone_requested {status: cancelled}` |
| `web_app_open_invoice` | `invoice_closed {slug, status: cancelled}` |
| `web_app_invoke_custom_method` (the bot's cloud storage too, D5) | `custom_method_invoked {req_id, error: UNSUPPORTED}` |
| `web_app_read_text_from_clipboard` | `clipboard_text_received {req_id, data: null}` |
| `web_app_biometry_get_info`, `…_request_access` | `biometry_info_received {available: false}` |
| `web_app_biometry_request_auth` / `…_update_token` | `biometry_auth_requested {status: failed}` / `biometry_token_updated {status: failed}` |
| `web_app_check_location` / `web_app_request_location` | `location_checked` / `location_requested {available: false}` |
| `web_app_device_storage_*` / `web_app_secure_storage_*` | `device_storage_failed` / `secure_storage_failed {req_id, error: UNSUPPORTED}` |
| `web_app_start_accelerometer` / `…_gyroscope` / `…_device_orientation` | `*_failed {error: UNSUPPORTED}` |
| `web_app_request_fullscreen` | `fullscreen_failed {error: UNSUPPORTED}` |
| `web_app_add_to_home_screen` / `web_app_check_home_screen` | `home_screen_failed {error: UNSUPPORTED}` / `home_screen_checked {status: unsupported}` |
| `web_app_set_emoji_status` / `web_app_request_emoji_status_access` | `emoji_status_failed {error: UNSUPPORTED}` / `emoji_status_access_requested {status: cancelled}` |
| `web_app_request_file_download` | `file_download_requested {status: cancelled}` |
| `web_app_open_scan_qr_popup` | `scan_qr_popup_closed` |
| `web_app_send_prepared_message` | `prepared_message_failed {error: UNSUPPORTED}` |
| `web_app_request_chat` | `requested_chat_failed {req_id, error: UNSUPPORTED}` |

Taken with no answer: haptics, header, background and bottom bar colours
(the chrome keeps ours), the settings button, swipe and orientation,
hiding the keyboard, the sensors' stops, share to story, inline query
switch, age verification. `oauth_request` gets no `oauth_supported`, so a
page learns there is no OAuth here. Anything unknown is dropped.

## What is not there

- Fullscreen, payments, the phone number, write access, the bot's cloud
  storage, biometry, location, home screen, emoji status, downloads, QR,
  prepared messages, peer requests: all declined, as above.
- Direct-link apps (`t.me/bot/app`), the attachment menu, inline-mode
  switch, join-request apps: the gateway does not bridge them (DESIGN §4.2).
- The pane's close (a browser tab) does not ask about a page that wants
  closing confirmation. The chrome's own close (a desktop window, Android)
  does.
- A page in WebKitGTK or Android WebView may have its cookies treated as
  third-party (the frame's top is our chrome), as in Safari. Pages
  generally rely on tgWebAppData and localStorage instead.

## In the log

With Settings › Advanced › Enable logging on, a web app's (and a webxdc
app's) console and network go into the day's log as `[webapp <name>]
<level> <event> <url> <status>: <message>` lines (`frontend.webapp`), so a
tester sends the log rather than opening DevTools: Android's WebView hooks,
WebView2's navigations, responses (X-Frame-Options, CSP frame-ancestors)
and console over the DevTools protocol, WebKitGTK's loads and resources
(no console: it has no signal for one), the chrome's frame load and ready
timeout everywhere (all a browser tab sees), webxdc.js's console hook.
Addresses lose their query and fragment, known secrets are masked, no body
or cookie is written; about 200 lines an app, then one "suppressed N"
(`ui/src/state/webapp-log.ts`, `src-tauri/src/webapp_log.rs`, `WebAppLog.kt`).

## The seal, observed (`make apphost-seal`, the real-chrome runs)

`tools/apphost-seal.sh` with `APPHOST_REAL=1` serves `src-tauri/tests/apphost-web/`
over https on 127.0.0.1 (`tools/apphost-web-server.py`). The certificate is
the run's own, and only a test build trusts it
(`apphost.rs` `seal_webkit`, `cfg(test)`:
`allow_tls_certificate_for_host`). The pages are opened in the real chrome
as kind `web` (`apphost_tests.rs` `apphost_web`):

- **A mini app** (Telegram's events, written here; telegram-web-app.js is
  not vendored) gets the 15 theme colours, a viewport and the safe areas.
  It sets a main button, which the chrome draws. The test presses it. The
  page's data then reaches the opener (`web-data`), and its address has
  tgWebAppVersion 8.0. The chrome's frame has the sandbox above and no
  referrer. The chrome's own commands without its token are refused.
- **A hostile page** finds no `__TAURI_INTERNALS__`. `parent.__TAURI_INTERNALS__`,
  `parent.document` and `parent.location` throw. Its referrer is empty, so
  the chrome's token is not readable. `opener` is null and `window.open` is
  null. `top.location =` throws, and the top stays the chrome. Unlike an xdc
  frame, which our CSP keeps off the `ipc:` scheme, the page does reach
  Tauri's `ipc://localhost/…`. Tauri answers 500 "missing Tauri-Invoke-Key
  header", or never answers a request with a made-up key. The WebKit IPC
  handler's posts (`tacky_send`, and `apphost_post` with a made-up token)
  reach neither the backend nor the opener.
  Geolocation and the camera are refused.
- **Storage:** one bot's localStorage is kept between its opens, and
  another bot on the same origin reads nothing of it. After
  `apphost_forget` it reads empty.

Windows (WebView2), macOS and Android: built, not run (no device or
desktop here).
