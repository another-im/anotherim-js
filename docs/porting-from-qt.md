# Porting anotherim-desktop (the Qt client) to anotherim-js

The web client and the Tauri desktop app are meant to do everything the Qt
client does. This file is the map: how a feature is added to the JS UI, and,
feature by feature, what the Qt client does and which frames it uses to do it
-- taken from the C++, since QML reaches the backend only through the models.

The Qt tree has uncommitted work of a parallel session (`ForwardSheet.qml`,
`backend/VoiceRecorder.*` are untracked there as of 2026-09-23); features
marked **WIP** below follow that work and may still move. Their JS side is
done and on master.

## How a feature is added

The UI was one store and five views. It is now a small core and feature
modules that plug into it without editing the core, so features can be
written side by side:

| piece | file | what a feature does with it |
|---|---|---|
| controller | `store.feature(key, make)` | holds the feature's own backend state; made on first use |
| re-read rule | `store.onConnected(fn)` | ask again when an account reaches `connected` (`BackendBinding.h`) |
| store-open hook | `onStoreOpen(fn)` from `state/store.ts` | read what is stored rather than announced once the storage gate clears (`AppController::applyStoredPreferences`) |
| change feed | `Observable` in `state/observable.ts` | a controller's `subscribe`, and `errorText` for a reply's error in the backend's words |
| settings | `store.settings` | tacky's `setting` table, cached, with `<Changed>` |
| sheets | `registerSheet(kind, render)` in `views/sheets/registry.ts`; `store.ui.open(kind, props)` | a page over the panes: `<aim-sheet heading=...>` with `slot="actions"` |
| menus | `contribute(menu, order, fn)` in `views/menus.ts` | entries on `app`, `account`, `chat-row`, `chat-header`, `message` |
| dialogs | `store.ui.confirm()`, `store.ui.prompt()`, `store.ui.toast()`, `store.ui.copy()` | `ConfirmDialog.qml`, `TextPromptDialog.qml`, `CopiedNotice.qml` |
| shortcuts | `shortcut('Ctrl+F', fn)` in `views/shortcuts.ts` | window-wide keys; return `false` to pass |
| window layers | `registerShellLayer(fn)` in `views/shell-layers.ts` | something over the whole shell, storage gate included (the Estonian welcome screen); `null` draws nothing |
| composer gates | `registerComposerGate(fn)` in `views/composer-gates.ts` | a template in a chat's composer's place (`ChatPage.qml`'s `presenceGate`); `null` keeps the composer |
| editions | none since 0.14 (docs/one-client.md): one client, `AUTH_SOURCES` and `SSO_BROKER_URL` as build knobs | asked when drawing or acting, never at import, so one bundle serves a test of either product |
| icons | `icon(name)` from `views/icon.ts` | Lucide's outline set under the Qt client's icon names; add one in `tools/icons-from-lucide.mjs`'s `NAMES` and run it |
| avatars | `<aim-avatar .acc .jid .name>` | finds its own picture |
| mock backend | `mockHandler('module.method', fn)` in `protocol/mock/<feature>.ts` | answers the feature's methods in `make dev` and the view tests |
| registration | one import line in `views/features.ts` (and `protocol/mock/features.ts`) | the only shared files a feature touches |

`views/common-actions.ts` is the smallest complete example.

Rules the port keeps:

- **WebKit is the target that breaks.** The desktop shell draws with
  WebKitGTK. Run `make webkit-smoke` after any view change and add a screen
  to `tools/smoke-webkit.py` for any new sheet; no emoji or dingbats for UI
  symbols; spans that ellipsise need a block or flex box.
- Every feature has tests: the controller against `test/fake-transport.ts`
  (frames out, events in), the view mounted under happy-dom. The mock
  backend (`protocol/mock/`) answers what the dev server needs.
- The frames are the Qt client's, byte for byte. When this file and the C++
  disagree, the C++ wins and this file is fixed.
- Every string a person reads goes through `t()` / `tn()` from
  `src/i18n/index.ts`, and stays English in the source; `docs/i18n.md` says
  what to wrap, what not to, and how the catalogues are checked.

## What the Qt client does, and the frames

Event and argument names on the wire are bare (`"Update"`, not `"<Update>"`). Three exceptions are compared with the brackets in the Qt C++: `notify "<Notify>"`, `message "<OwnRead>"` and `video "<PreferredCamera>"`. Accept both spellings.

Timestamps are microseconds. `forward_date` is in seconds.

The Qt re-read rule (`BackendBinding.h`) applies everywhere: every model asks again on `conn State {acc, state:"connected"}`.

**JS API calls whose arguments differed from Qt's** (all fixed now; `register` with the accounts work, A4):

| JS today | Qt sends |
|---|---|
| `register form {host}`, `register media {host, cid}` | `register connect {token, host, port?}` first; then `form {token}` and `media {token, var}` (full flow in A4) |
| `audio set_volume {volume}` | `{kind:"capture"\|"playback", volume}` |
| `omemo set_enabled` and `omemo set_blind_trust` as requests | notifies (Qt also reads `omemo is_enabled`) |
| `conn pull {acc}` | `{acc, event:"State"}`; the rail also sends `{acc, event:"ConnError"}` |
| `message send` without `reply_to_ts` | `reply_to_ts` when replying |
| `message resend` without `plaintext` | `plaintext` (0/1) |
| `nick set` as a notify | a request, and the page waits for the reply |

---

## A. Accounts and settings

### A1. Account settings page — size M
- **Qt behaviour:** one page per account (rail menu → "Account details…"). It has:
  - an avatar card with Choose and Remove, plus a status line
  - read-only JID, password, and WebSocket URL ("takes effect next connect")
  - a "Your name" nick field
  - this device's OMEMO fingerprint (click to copy)
  - a "Trust new devices automatically" switch
  - a trust list of the account's other devices
  - Save and Cancel, with a "Saving / Saved / error" line
- **Qt files:** `AccountSettingsPage.qml`, `AccountSettingsWindow.qml`, `TrustList.qml`, `TrustPicker.qml`, `Fingerprint.qml`, `CopiedNotice.qml`, `backend/AccountSettings.{h,cpp}`, `backend/OmemoDevicesModel.{h,cpp}` (see F1).
- **Frames:**
  - Load: `account get {acc}` → map; reads `password` and `websocket_url` (missing means TCP). Nick: `nick get {acc, jid:acc}` → string.
  - Save sends only what changed:
    - URL: `account set {acc, websocket_url}`, trimmed; `""` means TCP. Notify.
    - Password: `account add {acc, password}`. Notify.
    - Nick: `nick set {acc, nick}` as a request; the save counts as done when it replies.
  - Events: `nick Changed {acc, jid}` → re-issue `nick get` when `jid == acc`. Also re-read on `conn State connected`.
- **JS:** missing. The rail's "Settings" button emits `open-settings`, which nothing handles. `accountGet`, `nickGet` and `accountSet` exist in the API but are unused.
- **Status:** done. `views/account-settings.ts` (sheet `account-settings`, props `{acc}`) over `state/account-settings.ts`; opened from the rail's account menu. Save writes only what changed and closes the sheet once `nick set` replies, as the Qt page closes on `saved()`. The OMEMO part is `<aim-trust-list own>` (F1). The sheet also carries "Link a device": `account link_device {acc}` (a request; `state/device-link.ts`) answers `{jid, token, ua, mech, ws, uri}` and the `uri` is drawn as a QR code with its text and Copy; the code leaves view with the sheet, the token stays valid server-side until used or expired. The other end is the welcome screen's scanner: its `qr-login` event carries the scanned text as `uri`, and the shell calls `Store.signInFromUri` (`account add_from_uri {uri}` → JID, then `account enable`); a refusal is a toast. Since 0.6.1 the page is one column of cards from `views/settings-rows.ts` (Profile, Account, Encryption, Link a device, Danger zone -- the rail menu's Disable/Enable and Remove, here too), the same card and row kinds as Preferences and as the Qt client's settings pages.

### A2. Avatar publish and remove — size S–M
- **Qt behaviour:** pick an image, crop it square, scale to 128×128, encode as PNG, publish. Progress text comes from the backend. Remove unpublishes. No success message: the new picture arriving via `avatar <Update>` is the confirmation.
- **Qt files:** `AccountSettingsPage.qml`, `backend/AccountSettings.cpp` (`setAvatar`, `clearAvatar`), `backend/QImageAvatarEncoder.{h,cpp}` (`kEdge = 128`).
- **Frames:**
  - `avatar publish {acc, data:<base64 PNG>, type:"image/png", width, height}` — request; empty reply means success.
  - `avatar disable {acc}` — request.
  - While a publish is out: `avatar Progress {acc, message}` → status text.
  - The error reply text is shown as the error.
- **JS:** missing. A canvas can do the square crop to 128 and `toDataURL('image/png')`.
- **Status:** done. `encodeAvatar` in `state/account-settings.ts` centre-crops on a canvas to 128x128 PNG (`createImageBitmap` honours EXIF orientation); publish/disable are requests, `avatar <Progress>` is the status line, and Remove is offered only while `avatars.hashFor(acc, acc)` is set.

### A3. App settings (Preferences) page — size M
- **Qt behaviour:** one global page:
  - **Images:** autofetch from everyone / contacts only / never; max size 1 MB / 5 MB / 25 MB / unlimited.
  - **Appearance:** palette chips plus "system"; "Show avatars in chats".
  - **Local storage:** encryption status and actions (A5).
  - **App lock:** none; the messages lock with the device (A6).
  - **Calls:** no choice; the shell is built for libwebrtc and says so ("Calls run on libwebrtc"), see ROBOTS.md §10.80. (Until 2026-09-24 this was a picker over `media_backend`.)
  - **Diagnostics:** write log file; log level verbose, debug, info, warning, error, off (`none`); "Log WebRTC internals"; open the log folder or share the log.
- **Qt files:** `AppSettingsPage.qml`, `AppSettingsWindow.qml`, `backend/AppSettings.{h,cpp}`, `backend/AppController.cpp` (log wiring).
- **Frames:**
  - `setting get {key}` → string (`""` means never written: keep the default).
  - `setting set {key, value}` — notify, applied optimistically.
  - Event `setting Changed {key, value}`.
  - Keys: `attachment_autofetch` (everyone|contacts|never), `attachment_autofetch_max` (bytes, `0` = unlimited), `chat_avatars` ("1"/"0"), `log_to_file` ("1"/"0"), `log_level`, `log_native` ("1"/"0").
  - Since 0.13.0 (MEDIA.md §5.3, §5.4): `attachment_autofetch_foreign` ("1"/"0", default off: an automatic fetch only from the account's own domain or a subdomain), `messages_from_strangers` ("1"/"0", default off; Tacky enforces it). No Wi-Fi switch here: a browser cannot tell. `keep_attachments_decrypted` ("1"/"0", default off): off, an `aesgcm://` file is kept as ciphertext, in the page's cache and in Tacky's store, and decrypted in memory when shown; on, it is decrypted once when downloaded and the plaintext is kept too (the page's cache `anotherim-attachments-plain`, deleted when it turns off; Tacky decrypts or reseals the files it holds). The earlier `attachment_decrypt_on_the_fly` is ignored; a stored value is not read.
  - Log controls, sent after storage is ready:
    - `log setenabled {enabled:bool}`
    - `log getfile {}` → path, or `""` when logging to stderr
    - `log setlevel {level}`
    - `log setnativelevel {level:"debug"|"none"}`
- **JS:** partial.
  - `state/attachments.ts` reads the two autofetch keys, but nothing lets the user change them.
  - The log level can be set only from a URL parameter or the console (`main.ts`).
  - No preferences view, no `setting Changed` listener, and none of the other keys.
- **Status:** done, with what a browser cannot use left out: "Write a log file" only in the Tauri shell, where the path is shown and copied on click (there is no "open the folder" or share); "Log WebRTC internals" only where `log getnativelevel` answers; the Calls card only with the `native` media engine. `?log=` in the URL wins over the stored level, as `--debug-level` does. `state/attachments.ts` now follows `setting <Changed>` (and `0` is unlimited). The palette pick stays in localStorage (K1). Not ported: the contacts-first switch (edition-specific, C18). Since 0.6.1 the sheet is one column of cards from `views/settings-rows.ts` -- Appearance, Chats, Calls, Privacy, Encryption, Backup, Certificates, Diagnostics, About (the version, from `package.json` at build time) -- in a few fixed row kinds (toggle, choice as segmented control or select, action, info, field, note); the palette chooser is `<aim-palette-picker>`: one round swatch per palette in its own colours, the one in force ringed with a check, the name and a two-bubble preview under it, with a "Follow the system" switch above.

### A3a. Media browser — size M (0.13.0, MEDIA.md §5.1)
- **Qt behaviour:** the details page of a contact or room has "Media, files and links"; the page lists the chat's pictures and videos, files, voice notes and links, newest first, in month sections, with a viewer that steps through the pictures.
- **Frames:** `message media {acc, chat, kind, limit, before?}` → the rows (`kind` is `media` for image-or-video, else one of `image|video|audio|file|link`; `chat` `""` spans the account; `before` pages back from a stamp); `message media_counts {acc, chat}` → `{kind: count}`. Nothing else: what a cell shows comes from `state/attachments.ts`, as in a bubble.
- **Status:** done. `state/media.ts` (`MediaList`: a tab at a time, 60 rows a page, `itemsOf` one item per attachment or link, `groupByMonth`; `MediaCountsCache` per chat) and `views/media-browser.ts` (sheet `media-browser`, props `{acc, jid, name}`; tabs Media, Files, Voice, Links; a grid with the sender's thumbnail or the fetched copy, a download glyph where the policy declined; file and voice rows with Save and "Show in chat"; the viewer with arrows and Escape). `<aim-media-entry>` is the row on the three details sheets, with the count once it has arrived. The mock answers both frames over its history (`protocol/mock/media.ts`).

### A4. Registration (in-band sign-up) — size M
- **Qt behaviour:** enter a server → "Asking X what it needs…" → a data form, with CAPTCHA images when present → Register → on success the account is added and signed in with the form's username and password.
- **Qt files:** `RegisterAccountSheet.qml`, `AddAccountSheet.qml`, `DataForm.qml`, `backend/RegistrationController.{h,cpp}`, `backend/FormRows.{h,cpp}`.
- **Frames:** everything is keyed by a client-chosen `token` string (Qt uses `"another_qt-<pid>-<n>"`).
  1. `register connect {token, host, port?}` — notify.
  2. On event `register Form {token}` → `register form {token}` request → XEP-0004 form map `{fields:[{var, type, label, required, value:[...], options, media?}], instructions}`.
  3. On event `register MediaReady {token, var}` → `register media {token, var}` request → base64; show as `data:<field.media.type || image/png>;base64,…`.
  4. Submit: `register submit {token, values:{var: string | [strings] for *-multi}}` — notify.
  5. Outcome events: `register Success {token}` or `register Error {token, message}`.
  6. Cancel, and when the sheet closes: `register cancel {token}`.
  7. On Success: the JID is `username` (or `username@host` when it has no `@`), then `account add {acc, password}` + `account enable {acc}`.
  - Hidden fields are not shown but stay in the form. Retry resends `register connect` with the same token.
- **JS:** partial and wrong. `add-account.ts` asks `register form {host}` (Qt's C++ never calls `form` without a token, and never skips `connect`) and draws `<aim-data-form>`. Submit does nothing, there is no `connect`, `MediaReady`, `Success` or `Error` handling, and `registerMedia(host, cid)` has the wrong arguments.
- **Status:** done. `state/registration.ts` runs the whole token flow (`another-im-js-<random>-<n>` tokens); `add-account.ts` draws it, and a WebSocket URL under Advanced goes out as `register connect {url}` (tacky's `-url`, the browser's only way in) and is kept by the new account. `<aim-data-form>` now reads a field's name from `var` (what the wire carries; `name` still works) and never draws `hidden` fields. A picture to read (XEP-0158) answered wrongly brings a new form at once, once per refusal; a new picture, that way or after the server closed the connection, is said at its box, which is empty and has the caret. Other refusals stand over Create account.

### A5. Storage gate and encryption lifecycle — size M
- **Qt behaviour:**
  - The gate blocks the app while `storage status` is `locked`, `pending-encrypt` or `pending-decrypt`:
    - locked: "Enter your passphrase"
    - pending-encrypt: "set a passphrase", with a no-recovery warning and "Show passphrase"
    - pending-decrypt: "Remove encryption", confirm only
  - The gate shows a progress bar and has Cancel (`cancel_pending`) and Retry.
  - Preferences shows encrypted or not, and offers "Encrypt local storage…", "Remove encryption…" or "Cancel pending…" (these take effect at next start).
  - Once the first non-gating status arrives, the gate is off for the rest of the session.
- **Qt files:** `StorageGate.qml`, `AppSettingsPage.qml`, `backend/StorageController.{h,cpp}`.
- **Frames:** all requests on module `storage`:
  - `status {}` → bare string (`locked`|`pending-encrypt`|`pending-decrypt`|…)
  - `unlock {passphrase}`
  - `encrypt {passphrase}` (answers pending-encrypt)
  - `decrypt {}` (answers pending-decrypt)
  - `request_encrypt {}`, `request_decrypt {}`, `cancel_pending {}`
  - After any action reply, re-ask `status`. Error text goes to `error`.
  - Events: `storage MigrateProgress {done, total}`; `storage Unlocked` and `storage MigrationComplete` → re-ask status.
- **JS:** partial. `app-shell.ts` handles **locked → unlock** only. For `pending-encrypt` and `pending-decrypt` it shows "Finishing a storage migration…" and never calls `encrypt` or `decrypt`, so the page would sit on that screen and never open. No progress bar and no Cancel. `store.ts` listens for `Unlocked`, `Status`, `Encrypted`, `Decrypted`; Qt listens for `MigrateProgress`, `Unlocked`, `MigrationComplete`. There is no Preferences UI for requesting encryption.
- **Status:** done. The gate is `views/storage-gate.ts`; actions, busy, error and progress are `state/storage.ts`; the status stays in the store, which now listens for `Unlocked`/`MigrationComplete`, re-reads after every action, and never shuts again once open (a `pending-*` requested from Preferences is for the next start). The progress bar is drawn, not a `<progress>`, which WebKitGTK paints with the GTK theme. `?storage=locked|pending-encrypt|pending-decrypt` starts the dev mock behind the gate.

### A6. PIN app lock — size M (client-side logic)
- **Qt behaviour:**
  - A six-digit PIN gate shows at startup and after time in the background.
  - Trivial PINs are refused: all the same digit, or ascending/descending runs with wrap (e.g. 654321, 012345).
  - After 3 free attempts the wait starts at 30 s and doubles, capped at 15 min.
  - Set, change (verify old, then new) or remove.
  - "Lock again after": leaving the app (0), 60, 300, 900 seconds, or only at start (−1).
  - "Forgot your PIN?" explains there is no recovery.
- **Qt files:** `WelcomeScreen.qml` (gate), `PinPad.qml` (digits, Backspace), `PinSetupSheet.qml`, `AppSettingsPage.qml`, `backend/AppLock.{h,cpp}`.
- **Frames:** only `setting get/set` and `setting Changed`.
  - Keys: `app_lock_pin`, `app_lock_timeout`, `app_lock_biometrics`, `app_lock_failures`, `app_lock_retry_at` (epoch seconds, `""` = none).
  - Record format: `pbkdf2-sha256$<iterations>$<b64 salt(16)>$<b64 key(32)>`, 100 000 iterations. Compare in constant time. WebCrypto PBKDF2 can produce this.
  - Clearing the PIN writes `app_lock_pin=""` and `app_lock_biometrics="0"`, and resets failures and retry.
- **JS:** missing.
- **Status:** removed (2026-10-25), not ported. The PIN went first (2026-10-12, for the system's own prompt), then the app lock altogether: the messages lock with the device (`state/device-lock.ts`, the store's main tier closed by the shell as the phone, the Mac or the PC locks, its key asked for again by the storage gate). The old keys (`app_lock_system`, `app_lock_timeout` and the PIN's above) are wiped at the first open, without a word.

### A7. SSO sign-in (Estonian edition only) — size M
- **Qt behaviour:** "Sign in with Estonian ID" opens the system browser to the broker.
  - Uses PKCE with a loopback redirect on desktop.
  - Exchanges the code at the broker, receives `{jid, credential:{type,secret}, display_name, given_name, family_name, photo?:{type,data}}`.
  - If `type == "password"`: `account add {acc, password}` + `enable`.
  - Then the Profile setup sheet (D6) opens with that profile.
- **Qt files:** `WelcomeScreen.qml`, `AddAccountSheet.qml`, `backend/SsoLogin.{h,cpp}`, `backend/AppController.cpp` (the `signedIn` hook).
- **Frames:** only `setting get {key:"sso_broker_url"}` and `setting Changed`. The rest is HTTP to the broker:
  - `GET <broker>/v1/authorize?client_id=another-im-qt&response_type=code&redirect_uri&state&code_challenge&code_challenge_method=S256&ui_locales`
  - `POST <broker>/v1/token {grant_type:authorization_code, client_id, code, code_verifier, redirect_uri}`
  - Default broker: `https://sso.gosplan.ee`.
- **JS:** missing. In a browser this would need a redirect page rather than a loopback listener.
- **Status:** done, for every broker sign-in since 0.14 ([one-client.md](one-client.md); the `-eesti` targets are gone). `state/sso.ts` is `SsoLogin.cpp`: S256, the authorize URL in Qt's parameter order, the redirect checked against our state, the token body field for field, `error_description` verbatim, a non-`password` credential refused. The redirect is the host's: the desktop shell listens on 127.0.0.1 (`src-tauri/src/sso.rs` over `src/loopback.rs`) and the backend makes the token POST (`http request`, Tacky's client over rustls), since the broker sends no CORS headers; a browser tab is its own redirect URI (`<page>?sso=callback`), the verifier in sessionStorage across the trip, which a deployment must register with the broker and allow CORS for. The welcome screen (`views/eesti/welcome.ts`) and the add-account sheet, which in this edition shows the state sign-in alone, start it; `views/eesti/index.ts` adds and enables the account and offers D6. `client_id` is `another-im-qt` unless `VITE_SSO_CLIENT_ID` says otherwise, `sso_websocket_url` gives a browser account its endpoint. `make dev-eesti` signs in through a stand-in broker (`protocol/mock/sso-broker.ts`).

### A8. Account rail actions — size S
- **Qt behaviour:**
  - Per-account menu: Account details…, Enable/Disable, Remove… (confirm: "deletes its local cache").
  - Status labels: checking, disabled, connected, sign-in failed, connection failed, reconnecting (`waiting`), offline, connecting, authenticating, binding.
  - A badge on the list header.
- **Qt files:** `AccountRail.qml`, `AccountBadge.qml`, `backend/AccountsModel.{h,cpp}`.
- **Frames:**
  - `account list {}` → bare JIDs; `account list {enabled:1}` (must be the integer 1) → the enabled ones.
  - `account enable|disable|remove {acc}` — notifies.
  - On attach: `conn pull {acc, event:"State"}` and `conn pull {acc, event:"ConnError"}`.
  - Events:
    - `account Added|Removed|Enabled|Disabled {acc}`
    - `conn State {acc, state}`
    - `conn AuthError {acc}` → state `auth-error`
    - `conn ConnError {acc}` → state `conn-error`
    - `conn Disconnected` (used by `ChatModel`) → offline
- **JS:** partial. Selecting an account, adding one and the connection dot exist. No enable/disable/remove menu, no enabled state, and `Enabled`/`Disabled` are not handled.
- **Status:** done, the list header's badge included (`chat-list.ts`: "Chats", the account, its avatar and dot; a click opens the account menu). `state/accounts.ts` holds enabled-ness (`account list {enabled:1}`), `auth-error`/`conn-error` as states, "checking" until known, and pulls `State` and `ConnError` on attach. The words are in the badge's tooltip and the menu's subtitle, since the rail is too narrow for them; clicking the account already shown opens its menu, the touch way in.

### A9. Backend notices and global errors — size S
- **Qt behaviour:** a banner when the backend cannot start or is reconnecting. Events on module `error` (`{message}`) are shown as a backend error.
- **Qt files:** `BackendNotice.qml`, `backend/AppController.cpp` (`onEvent`).
- **JS:** partial. `error MethodError` goes to `console.error` only.
- **Status:** done for `error` events: `state/notices.ts` + `views/backend-notice.ts`, six seconds or a tap. The "backend cannot start" case is the shell's existing `fatal` screen; "reconnecting to the backend" has no browser equivalent (the worker does not come back on its own).

---

## B. Chat list

### B1. Row context menu — size M
- **Qt behaviour:** right-click or long-press a row. Header: title and a room-status line ("Join failed: reason", "Joining…", "Not connected"). Entries:
  - Open chat
  - Open in new window (desktop)
  - Start call (1:1)
  - Join / Leave (rooms; by `autojoin`)
  - Force join request (rooms)
  - Add to contacts (1:1 with `source=="free"`)
  - Rename… or Edit name… (roster or room)
  - Remove… or Remove bookmark… (confirm)
  - Refresh avatar
  - Copy JID
- **Qt files:** `ChatRowMenu.qml`, `ConversationsPage.qml`, `TextPromptDialog.qml`, `ConfirmDialog.qml`, `backend/ChatListModel.{h,cpp}`.
- **Frames:** all notifies, because these writers never reply:
  - `roster add {acc, jid, name?}` (also requests subscription; leave `name` out when empty)
  - `roster item {acc, jid, name}` (rename)
  - `roster remove {acc, jid}`
  - `bookmarks item {acc, jid, autojoin:1, nick?, password?}` (join)
  - `bookmarks item {acc, jid, name}` (rename bookmark)
  - `bookmarks leave {acc, jid}`
  - `bookmarks force_join {acc, jid}`
  - `bookmarks remove {acc, jid}`
  - `avatar refresh {acc, jid}` (without `?join`)
- **JS:** missing.
- **Status:** done (`views/contacts.ts`, `state/chat-actions.ts`). Right-click or a 500 ms touch press on a row opens the `chat-row` menu with the title and the room status line; Open chat, Start call (`store.startCall`), Join (ticked by `autojoin`, unticking leaves), Force join request, Add to contacts, Rename/Edit name (prompt; blank or unchanged sends nothing), Remove/Remove bookmark (confirm). Deviation: "Open in new window" is not offered (no windows in a page). The bookmark verbs send the row's JID with its `?join`, as Qt does; tacky strips it.

### B2. Row fields, room state and previews — size S
- **Qt behaviour:**
  - Room title colour by `room_state`: error → negative, disconnected → warning, joining and idle → dim, and joining is also italic.
  - Unread badge (99+) with a separate mention mark.
  - Preview strings: "You: …", "nick: …" in rooms (from the part after `/` in `from_jid`), "Message deleted", "Photo", "<filename>", "%n attachments", and call phrases ("Missed call", "No answer", "Call declined [by contact]", "Call failed", "Answered on another device", "Outgoing/Incoming call"). Truncated with an ellipsis.
- **Qt files:** `ConversationsPage.qml`, `backend/ChatListModel.cpp` (`previewOf`).
- **Frames:** `chatlist get {acc}` → rows `{jid, name, source (roster|free|…), groupchat, autojoin, last_activity, subscription, room_state, room_reason, unread, unread_mentions, last_message}`. Events on `chatlist`:
  - `Item {acc, item}` — upsert and re-sort
  - `Remove {acc, jid}`
  - `Changed {acc}` — re-issue `chatlist get`
- **JS:** partial. Rows, unread and mention badges and previews exist. The JS `ChatEntry` type has no `source`, `subscription`, `room_state` or `room_reason`. `chatlist Remove` and `chatlist Changed` are not handled.
- **Status:** done. `ChatEntry` has `source`, `subscription`, `ask`, `room_state`, `room_reason`; room titles are coloured and a joining room italic; the store drops a row on `chatlist Remove` and re-reads on `chatlist Changed` (`store.refreshChats()`). Unread badge and previews were already there.

### B3. Sort and filter options, Refresh, overflow menu — size S
- **Qt behaviour:**
  - Sort by activity (the default) or by name. Name order is case-insensitive on the name, falling back to the JID, with the JID as tiebreak.
  - Filter matches a substring of the JID or name; Esc clears it.
  - The overflow menu offers New chat…, Join room…, Invite a contact…, the two sorts, Preferences…, New window, Refresh.
  - Refresh sends `roster request {acc}` + `bookmarks request {acc}` (notifies) and then `chatlist get`.
- **Qt files:** `ConversationsPage.qml`, `backend/ChatListFilter.{h,cpp}`, `backend/ChatListModel.cpp` (`reload`).
- **JS:** partial. Only the filter exists.
- **Status:** done. Sort by activity/name on the app menu (per page, not saved, as Qt keeps it per window), Esc clears the filter, New chat…, Join room…, Invite a contact… and Refresh (`roster request` + `bookmarks request` + `chatlist get`) on the `app` menu. Preferences… and New window are not this feature's.

### B4. Account-wide message search under the list — size M
- **Qt behaviour:** typing in the list's search box also searches message text across the account. A "Messages" section shows hits with bolded snippets and a "Load more" button. Clicking a hit opens that chat and jumps to the message with the match highlighted.
- **Qt files:** `MessageHits.qml`, `ConversationsPage.qml`, `backend/SearchModel.{h,cpp}`, `backend/MessageMarkup.cpp` (`searchSnippet`), `backend/AuthorNames.cpp` (names per result chat).
- **Frames:**
  - `message search {acc, query, limit:30, tag, source:"local"}`. Paging adds `before:<last>` and `before_chat_jid:<last_chat_jid>`.
  - Reply: `{messages:[msg + chat_jid, content.matches:[{offset,length}]], last, last_chat_jid, complete, error}`. `error` may arrive as the string "1".
  - Cancel: `message cancel {acc, tag}`. The tag must be unique per view (Qt uses `another_qt/search/<n>`).
- **JS:** missing.
- **Status:** done except the jump (`state/message-search.ts`, `views/message-hits.ts`): a "Messages" section under the list with bolded snippets, Load more, the Qt wording for empty/failed, a tag per view (`anotherim/search/<n>`) and `message cancel` before every search. A click opens the chat, then `store.history.highlightMatches` + `gotoTimestamp` land on the message with the match marked, as `ChatPage.jumpTo` does. Deviation: sender names come from the hit (`nick`, the `/nick` of `from_jid`, the chat's name), not from `author get`.

### B5. Contact-request card — see D2.

### B5. Pinned chats and the list's keys — size S
- **Qt behaviour (be07459):** "Pin chat" / "Unpin chat" on the row menu and the chat header's menu. Pinned rows sort first, in pin order, under either sort, with a pin glyph. Ctrl+Tab / Ctrl+Shift+Tab step through the list as shown (wrapping), Alt+1..Alt+9 open its first nine rows; the search box narrows what both reach.
- **Qt files:** `ChatRowMenu.qml`, `ConversationsPage.qml`, `ShellWindow.qml`, `backend/ChatListModel.cpp` (`pinChat`, `unpinChat`, `lessThan`), `backend/ChatListFilter.cpp` (`lessThan`, `stepRow`).
- **Frames:** `chatlist pin {acc, jid}` and `chatlist unpin {acc, jid}` as notifies (they reply, but with nothing the `<Item>` events do not say). Every `chat_entry` carries `pinned`: its 1-based place in the pinned run, 0 otherwise; every row whose place moved is re-emitted. Device-local (tacky's `chatlist_pinned` setting).
- **Status:** done. `chatActions.pin/unpin`, `byPin` ahead of either sort in `ordered()`, the glyph in `chat-list.ts`, the entry in `contacts.ts` on both menus. The keys are `state/keys.ts` (`stepChat`, `nthChat`, `ChatKeys`) bound in `views/chat-keys.ts` through the shell's existing `dispatchShortcut`; the list's filter now lives in `chatActions.filter` so the keys walk the rows the reader sees. Saved messages sits above even the pinned run (`selfFirst` ahead of `byPin`), under either sort and whenever the search finds it, by its JID or by the name its row shows. A browser may keep Ctrl+Tab and Alt+digit for its own tabs; the desktop shell delivers them.

Archive and mute: **the Qt client has none**, so there is no gap.

---

## C. Chat page

### C1. History paging, jump-to-latest, catch-up — size M–L
- **Qt behaviour:**
  - The window grows in both directions (50 rows per page), is culled at the far end, and shows an "older" pill (Loading, Offline, or error + Retry) and a "jump to latest" pill.
  - A failed direction stays quiet until Retry or reconnect.
  - Live `<New>` rows are dropped when the view is scrolled away from the newest messages, or while catch-up runs, then reconciled afterwards.
  - Moving to another chat cancels in-flight requests.
- **Qt files:** `ChatPage.qml` (feed, pills), `backend/ChatModel.{h,cpp}`.
- **Frames:**
  - `message history {acc, chat, limit:50, tag:"<chat>/<dir>", before?|after?}`. `dir` ∈ init|old|new|catchup; `before` for older, `after` for newer. Reply is a message array.
  - `message cancel {acc, tag:"<chat>/<dir>"}` for each in-flight direction on switch.
  - `conn pull {acc, event:"State"}` when a chat opens.
  - Events on `message` (all keyed by `jid == chat`):
    - `New {acc, jid, timestamp, message}`
    - `Edited {…, message}` (whole row)
    - `Status {acc, jid, timestamp, server_status?, remote_status?, fail_reason?}` (a key that is present wins even when empty)
    - `Reactions {…, reactions}`
    - `Confirmed {…, timestamp, newtimestamp, server_status}` (re-key the row when `newtimestamp` differs)
    - `Retracted {…, timestamp}`
    - `Tail {acc, jid, timestamp}` (the chat's newest timestamp; rejoin the live tail when reached)
    - `CatchupStarted {acc, jid}` and `CatchupDone {acc, jid}` (an empty `jid` is the account-wide bracket and applies to 1:1 chats only). After Done, if the newest row ≠ tail, fetch `history … after:<newest>` as dir `catchup` and apply it only when the page reaches the tail.
  - On `conn State connected`: retry failed directions (no reload).
- **JS:** partial. One `limit:100` page on open; no older or newer paging, no cancel, no Tail or catch-up handling, no pills.
- **Status:** done. `state/history.ts` (`store.history`) is `ChatModel`: pages of 50 tagged `<chat>/<dir>`, one per direction, `message cancel` on a switch, `conn pull` on open, `<Tail>`, the catch-up brackets and their reconcile, a failed direction quiet until Retry or the next `connected` (which no longer reloads the open chat). `chat-view.ts` pages as the reader scrolls (a screenful of slack above; newer only off the tail), keeps the top row in place when a page lands, and draws the older pill (Loading / Offline / error + Retry) and the jump-to-latest button (`resetToBottom` when the window left the tail). Deviation: no culling at the far end -- Qt's `cullOld`/`cullNew` exist but its QML never calls them either.

### C2. Replies — size M
- **Qt behaviour:** Reply from the bubble menu or the selection bar. A composer banner reads "Reply to X / You", with cancel. The bubble shows a quote block (author + one-line body). Tapping the quote jumps to the original (loading history if needed) and highlights it for 1.6 s.
- **Qt files:** `ChatPage.qml`, `ChatBubble.qml`, `backend/ChatSession.{h,cpp}` (`replyToMessage`, `sendDraft`), `backend/ChatModel.cpp` (`send`, `gotoReplyTarget`).
- **Frames:**
  - Send: `message send {acc, chat, body, reply_to_ts}`. The body stays unquoted; tacky builds the XEP-0461 reference and fallback.
  - Row fields: `reply_body`, `reply_author_jid`, `reply_id`, `reply_to`.
  - Jump: `message goto_reply {acc, chat, limit:50, tag:"<chat>/goto", reply_id, reply_to}` → `{anchor, messages}`. `anchor == 0` means not found. When the anchor is not already on screen, replace the window with `messages`.
- **JS:** partial. It shows "in reply to <time>" from `reply_to_ts` only. No reply action, no `reply_to_ts` on send, no preview, no jump.
- **Status:** done. Reply from the menu or the selection bar puts up the composer banner ("Reply to X" / "Reply to You"); the send carries `reply_to_ts`; the bubble draws the quote (author + one line) and a tap sends `message goto_reply` and tints the target for 1.6 s. A touch that drags the bubble left past 48 px (`replyCommit`) answers it too (`swipe-reply` in `message-row.ts`); a mouse drag stays text selection. Deviation: in a room the banner names the author, not the room as Qt's does.

### C3. Edit own message — size S
- **Qt behaviour:** "Edit" on your own non-retracted rows puts the body in the composer with an "Editing message" banner; sending sends an edit. The bubble shows "edited".
- **Frames:** `message edit {acc, chat, timestamp, body}` — notify. The result arrives as `message Edited {message}`.
- **Qt files:** `ChatBubble.qml`, `ChatPage.qml` (`startEdit`), `backend/ChatSession.cpp`, `backend/ChatModel.cpp`.
- **JS:** partial. It renders the `edited` flag and handles `<Edited>`, but there is no UI to edit.
- **Status:** done: Edit on own non-retracted rows (bubble menu and selection bar), "Editing message" banner, the displaced draft stashed and given back (`state/drafts.ts`). Composer keys as in be07459: Up in an empty field edits our newest editable message (`newestOwnEditable`, nothing while the window is off the tail), Down on the last line of an edit cancels it and restores the stash, Escape cancels the edit, else the reply. Down reads lines as typed, not as wrapped, which a textarea cannot report.

### C4. Delete (retract) — size S
- **Qt behaviour:** "Delete" on your own non-retracted messages, 1:1 chats only (hidden in rooms). A confirm dialog: "Delete this message? This cannot be undone." The tombstone reads "This message was deleted".
- **Frames:** `message retract {acc, chat, timestamp}` → `message Retracted`.
- **JS:** partial. It renders the tombstone but has no action.
- **Status:** done: own, non-retracted, 1:1 only, on the bubble menu and the selection bar; `store.ui.confirm`. Since 2026-10-25 a message is never deleted (the user: "we are never deleting messages in any protocol. Any retracting is just editing to 'Message retracted', but we keeping its history and can view if we wish"): the row reads "Message retracted" (also as a chat list preview), the confirm says it is retracted for everyone and kept here, and an edited or retracted row with kept forms (`has_history`) has "Edit history" in its menu (`views/sheets/message-history.ts`, `message revisions`: the original, each edit, the retraction). All of it is libtacky's `preserve_history`, the master switch (the user, 2026-10-25: "default is on, preserve"), shown as "Preserve complete history" in Privacy's History card: off, nothing is kept, Delete's confirm says so, and turning it off asks first and erases what was kept.

### C5. Reactions — size S
- **Qt behaviour:** a quick bar (👍 ❤️ 😂 😮 😢 🙏) opens with the context menu. Chips show counts with your own reactions outlined, and tapping a chip toggles it.
- **Frames:** `message react {acc, chat, timestamp, emoji}` toggles one emoji. `message react_clear {acc, chat, timestamp}` exists but Qt's QML never calls it. Result: `message Reactions {reactions: {emoji: {reactors:[], mine}}}`.
- **Qt files:** `ChatBubble.qml`, `backend/ChatModel.cpp`.
- **JS:** partial. It renders chips (not tappable) and has no picker.
- **Status:** done: the six-emoji quick bar rides on the message menu (`quick`), chips are buttons that toggle via `message react`.

### C6. Retry and send without encryption — size S
- **Qt behaviour:** a failed outgoing row offers "Retry":
  - `message retry_upload {acc, chat, timestamp}` when the first attachment has `direction=="upload" && state=="failed"`
  - otherwise `message resend {acc, chat, timestamp, plaintext:0}`
  - "Send without encryption" appears when `encryption=="omemo" && fail_reason=="encrypt"` and sends `resend … plaintext:1`.
- **Qt files:** `ChatPage.qml` (`retryMessage`, `canResendPlain`), `ChatBubble.qml`.
- **JS:** partial. It shows "!" with the `fail_reason` tooltip, but has no retry.
- **Status:** done: Retry (menu and selection bar) and Send without encryption. Deviation: the page gets no `file <Update>`, so "the first attachment is a failed upload" is read as an attachment with a local `path` and no `url` (a backend-carried upload that never landed); the page's own failed uploads have their own Retry on the upload row.

### C7. Forwarding — size S (**WIP**)
- **Qt behaviour:** "Forward…" → a sheet listing the account's chats, except the current one → pick a target → forward. The bubble shows "Forwarded from %1, %2".
- **Qt files:** `ForwardSheet.qml` (WIP, untracked), `ChatPage.qml`, `ChatBubble.qml`, `backend/ChatModel.cpp` (`forward`), plus the roles `ForwardAuthorRole` and `ForwardDateRole`.
- **Frames:** `message forward {acc, chat, timestamp, to:<target jid>}` — notify. Row fields: `forward_author` (string) and `forward_date` (seconds).
- **JS:** missing.
- **Status:** done: "Forward…" opens sheet kind `forward`, the chat picker (`views/chat-picker.ts`: search, an accounts row, the account's chats with Saved messages first, multi-select, one `message forward {acc, chat, timestamp, to}` per chat ticked in list order); the bubble reads "Forwarded from %1, %2" from `forward_author` / `forward_date` (seconds), and for a row with only `forward_from` the JID goes through the same names as a reply header ("You" for our own). The list previews a forward as "Forwarded: …" and a note as "Voice message" / "Video message" (e95c821).
- **A sealed file into a chat that is not encrypted, in a browser** (libtacky 1.5.0): the picker asks ("Send unencrypted"), libtacky writes the row and sends `message <UploadNeeded>` with `source`, the original's link with its key; the page fetches, opens and puts the file up as the chat goes and answers `message uploaded`, with an empty `url` for every failure (`Store.#forwardAnew`, `state/row-uploads.ts`). `source` goes into no log, state or message. The apps' libtacky does all of it itself.
- **Into a room whose members do not see each other's addresses** the author goes by a name alone; the bar over the composer says which ("Shown as {name}", `state/forward-names.ts`). `someone` with no address reads "Forwarded from a hidden author".

### C9. Threads (XEP-0201) — size M
- **Qt behaviour:** "Reply in thread" (or "Open thread" once the message roots one) on the bubble menu; a root row draws "%n replies in thread", which opens the thread; the chat header's menu offers "Threads…", a sheet of every thread of the chat. A thread opens in a chat window of its own (`AppWindows.thread`, a `FullScreenSheet` on mobile) with the root pinned above the replies; its composer sends into the thread, replies inside it name their own target, and the quote of the root itself is not drawn. The timeline pages without the threads' rows. THREADS.md at the workspace root is the contract.
- **Qt files:** `ChatPage.qml` (`openThread`, `showThread`, `threadRootStrip`, the `threadsEntry`), `ChatBubble.qml` (`threadEntry`, `threadChip`), `ThreadsSheet.qml`, `ChatWindow.qml`, `AppWindows.qml`, `backend/ChatModel.{h,cpp}` (`thread`, `threadParent`, the roles `thread`/`threadParent`/`threadReplies`/`replyToTs`, `threads()`, `refreshThreads`, `requestThreadId` → `threadIdReady`, `threadActivity`), `backend/ChatSession.{h,cpp}`, `backend/AppController.cpp` (`threadFor`).
- **Frames:**
  - Every page is scoped: `message history {…, thread:""}` on the timeline, `thread:<id>` in a thread window; `goto`/`goto_reply` the same. A `<New>`/`<Edited>` whose `message.thread` is not the window's scope is dropped (the timeline then re-asks the list); a `<Tail>` carries `thread` and one in another scope is ignored.
  - `message threads {acc, chat}` → `[{thread, parent, count, first_ts, last_ts, root_ts, root?}]`, newest activity first; `root` is the root's message row when stored.
  - `message thread_id {acc, chat, timestamp}` → `{thread, parent}`; `thread` is `""` for a message with no id yet, which opens nothing.
  - Send: `message send {acc, chat, body, thread, thread_parent?, reply_to_ts?}`. Row fields: `thread`, `thread_parent` (`""` on the timeline), and `server_id`/`origin_id`/`own_id`, one of which is the id of the thread the row roots.
- **JS:** `state/threads.ts` (`threads(store)`: the list, `countFor`, `open`/`openPane`/`close`, the pane's own text and reply, `send`; a second `ChatHistory` scoped on the thread), `views/thread-pane.ts` (`<aim-thread-pane>`, drawn by `chat-view.ts` over the page while a pane is open: the whole width on a phone, a right column from 960 px), `views/threads.ts` (the menu entries, the `threads` sheet), `message-row.ts` (`threadReplies` → `.thread`, `open-thread`), `state/history.ts` (the `thread` scope on `open`, pages, `<New>`/`<Edited>`/`<Tail>`).
- **Status:** done. Deviation: the pane's composer has no tray (files go to the timeline's composer); the pane's menu offers Reply, Forward…, Copy and View XML, not Edit/Delete/Retry.

### C8. Message styling (XEP-0393) and the search marks — size S
- **Qt behaviour:** the body is the text as sent, directives and all. A row with styling carries tacky's `styled` tree (`another-tacky/lib/taco/modules/styling.tcl`: blocks `plain`/`quote`/`pre`, runs with `styles` and `marker`; the `<unstyled/>` hint keeps it off), and `StyledText.qml` draws it while "Render message styling" (Preferences, Appearance; `message_styling`, default on) is on. The only rich text built over the body is the search's: `backend/MessageMarkup.{h,cpp}` washes `content.matches` (code-point offsets into the body) and the bubble draws that plain body with the wash on the row a search landed on, tree or no tree. No link detection.
- **Qt files:** `StyledText.qml`, `backend/ChatModel.cpp` (`styledOf`, `markupOf`), `backend/MessageMarkup.{h,cpp}`, `ChatBubble.qml`.
- **JS:** was partial (`message-row.ts` coloured lines that start with `>`), then a port of an earlier span layer (`content.formatting` over a body with the directives stripped) that tacky no longer sends.
- **Status:** done. `views/styled.ts` draws the tree: bold/italic/strike/mono spans as classes, `<pre>` in a frame with the language as a label, `<blockquote>` with a left rule, nested; directive runs dimmed (`.marker`), never hidden. `message-row.ts` draws the tree when the row has one and the reader's toggle (Appearance card) is on; a marked search hit draws the body as sent with `views/markup.ts`'s wash (`.m-match`, offsets by code point, touching marks one run); the chat list preview, reply quotes and search hits stay on the plain body. Mentions and emoji-only sizing do not exist in this client, so there is nothing for the tree to interact with. Deviation: addresses are links here, as Qt's are not (`views/linkify.ts`: http(s), bare `www.`, `mailto:`, `xmpp:`; never inside a code span or a `pre` block), laid over both the tree and the washed body, and a click leaves the app through the host's opener (`state/links.ts`: the shell's `link_open`, Android's `openLink` intent, or a new tab), an `xmpp:` one taking the deep link's path.

### C9. View message XML — size S
- **Qt behaviour:** "View XML" (bubble menu or selection bar) opens a viewer of tacky's stored stanza, pretty-printed one element per line with a Copy button. When there is none: "No stanza recorded for this message."
- **Qt files:** `MessageXmlPage.qml`, `MessageXmlWindow.qml`, `backend/MessageXml.{h,cpp}`, `backend/ChatModel.cpp` (`requestRawXml`).
- **Frames:** `message rawxml {acc, chat, timestamp}` → string.
- **JS:** missing.
- **Status:** done: sheet kind `message-xml` (`views/sheets/message-xml.ts`) reads `message rawxml`, lays it out one element a line (a text walk, since DOMParser would rename prefixes), Copy, and "No stanza recorded for this message."

### C10. Multi-select, copy, text selection — size M
- **Qt behaviour:**
  - Long-press or "Select" enters selection mode; the header shows "%n selected".
  - For exactly one selected message: Reply, Retry, Send without encryption, View XML.
  - Copy for any number: bodies joined by "\n", oldest first.
  - "Copy selection" copies words picked in a bubble.
  - Clicking outside closes the menu.
- **Qt files:** `ChatPage.qml` (`selectedRows`, `actOnLone`, `copySelected`), `ChatBubble.qml`, `backend/Clipboard.cpp`.
- **Frames:** none.
- **JS:** missing. There is no per-message menu at all.
- **Status:** done: `state/selection.ts`; long press arms a selection and opens the menu, "Select" in the menu, taps toggle in selection mode, the header shows "%n selected" with Reply, Retry, Send without encryption, View XML (one only) and Copy (oldest first); Esc clears. "Copy selection" copies the page's text selection.

### C11. In-chat search with hit stepping — size M
- **Qt behaviour:**
  - Search icon or Ctrl+F opens a search bar; a 250 ms debounce avoids searching on every keystroke.
  - An optional "Server" toggle is shown only when the archive supports full-text search.
  - Hit counter, previous and next.
  - Enter goes to the older hit, Shift+Enter the newer one; Esc closes.
  - Each hit jumps the feed to the message and marks the matched characters.
- **Qt files:** `ChatPage.qml` (`runSearch`, `jumpTo`, `stepFromKey`), `backend/SearchModel.cpp`, `backend/ChatModel.cpp` (`highlightMatches`, `gotoTimestamp`).
- **Frames:**
  - `mam fulltext_supported {acc, chat}` → bool.
  - `message search {acc, chat, query, limit:30, tag, source:"local"|"both"}`. The first page may use `both`; later pages are always `local` with `before`.
  - Jump: `message goto {acc, chat, limit:50, tag:"<chat>/goto", date:<ts>, source:"local"}` → `{anchor, messages}`.
- **JS:** missing. `messageGoto(acc, jid, date)` exists but lacks `limit`, `tag` and `source`.
- **Status:** done: `state/chat-search.ts` + `views/chat-search-bar.ts`; the search icon, the chat-header menu entry and Ctrl+F open it (Ctrl+F passes when no chat is open); `mam fulltext_supported` gates the Server leg; 250 ms debounce; 30-hit pages with `both` only on the first; Enter / Shift+Enter step; each hit marks its characters and jumps with `message goto {…, source:"local"}`. Tag `another_js/search/<n>`.

### C12. Read markers — size S
- **Qt behaviour:** marks read whenever the chat is visible, the app is focused and the view is at the newest message, and again on every new row while reading. It never sends a timestamp lower than or equal to the last one it sent. Desktop notifications for a chat are withdrawn when its read point moves (`<OwnRead>`).
- **Frames:** `message mark_own_read {acc, chat, timestamp:newest}`, plus `message mark_displayed {acc, chat, timestamp}` for 1:1 only (XEP-0333). Event `message "<OwnRead>" {acc, jid}` (bracketed in the Qt C++).
- **Qt files:** `ChatPage.qml` (`reading`), `backend/ChatModel.cpp` (`markRead`), `backend/NotificationController.cpp`.
- **JS:** partial. It sends `mark_own_read` once when a chat with `unread > 0` opens, with no `mark_displayed` and no ongoing marking.
- **Status:** done: `history.markRead()` sends `mark_own_read` (+ `mark_displayed` in a 1:1) for the newest row, never at or below the last one sent; the view asks whenever the chat is visible, the window focused and the view at the newest row -- on every update, scroll, focus and visibility change. `<OwnRead>` withdrawal is J1's.

### C13. Sender names and delivery status — size S
- **Qt behaviour:** sender names come from the backend's resolver (room nick, else roster name, else PEP nick, else JID), and "You" for your own. Delivery status: failed / pending / read / delivered / sent.
- **Qt files:** `backend/AuthorNames.{h,cpp}`, `ChatPage.qml` (`authorName`, `fmtStatus`).
- **Frames:** `author get {acc, chat}` → `{from_jid: name}`; event `author Changed {acc, chat, from, name}`; re-read on connected.
- **JS:** partial. Status ticks match Qt. Names use `m.nick` only, with no `author` module.
- **Status:** done: `state/authors.ts` (`author get`, `author Changed`, re-read on connected); room bubbles and reply quotes use it, "You" for our own.

### C14. Chat avatars in bubbles — size S
- **Qt behaviour:** with `chat_avatars == "1"`, shows one avatar per run of messages from the same sender, using the `from_jid` (room occupants as `room@muc/nick`).
- **Qt files:** `ChatPage.qml` (`avatarJid`), `ChatBubble.qml`, `Avatar.qml`.
- **JS:** missing. The WIP avatars code does not reach `message-row`.
- **Status:** done: behind `chat_avatars` (default "1", `store.settings`), one avatar at the foot of each sender's run, in a gutter on the bubble's own side, from `from_jid` (none for rows without one, as in Qt).

### C15. Attachments — size M
- **Qt behaviour:**
  - Composer tray of queued files (remove each); a file picker with multi-select; drag and drop on the whole page; Ctrl+V of files or an image.
  - One message per queued file, then the text.
  - Per-attachment states "Uploading… / Downloading… / Upload failed / Download failed / Tap to load", with a progress bar.
  - Menu: Open, Save as…, Show in folder, Delete from cache, Cancel.
  - Thumbnails are fetched automatically under the autofetch policy; your own sends are exempt.
- **Qt files:** `MessageAttachment.qml`, `ChatBubble.qml`, `ChatPage.qml`, `backend/ChatSession.cpp` (`attach`, `unattach`), `backend/ChatModel.cpp`, `backend/PickedFile.cpp`.
- **Frames (native file path):**
  - `message send_file {acc, chat, path}`
  - `file download {acc, url|path, auto:0|1, from:<from_jid>}` — notify for an automatic fetch; request for open or save → local path, `""` = failed
  - `file cancel {acc, id:<ts>}` for uploads, `{acc, url|path}` for downloads
  - `file uncache {acc, url|path}`
  - `message retry_upload`
  - Event `file Update {acc, id, url, direction:"upload"|"download", state:""|active|done|failed|idle, loaded, total, error, localpath}`
- **JS:** mostly present, by design different. The page uploads itself (`message upload_slot` + PUT + `message send_file {url,…}`) and downloads through `state/attachments.ts`. Gaps:
  - no pre-send tray: files go out immediately
  - no "Delete from cache"
  - no cancel of a download
  - no retry after a failed upload (it can only be dismissed)
  - "Show in folder" does not apply in a browser
- **Status:** done: the pre-send tray (picker, paste, drop anywhere on the chat page) is per chat in `state/drafts.ts` and sends one message per file, then the words; a failed page upload has Retry (`store.retryUpload`) beside Dismiss; the message menu has "Delete from cache" (the page's CacheStorage copy, `store.uncacheAttachment`) and "Cancel download"; a file row being fetched has Cancel. Left: "Save as…"/"Open" stay the row's own Save link and tap-to-open; "Show in folder" does not apply.

### C16. Voice notes (record and play) — size M (**WIP**)
- **Qt behaviour:** a hold-to-record mic button, shown only when the backend can record, with a level ring. Release sends; cancelling the press cancels. Voice notes in chat get play/pause, a position bar and m:ss length. Round video notes play in place.
- **Qt files:** `backend/VoiceRecorder.{h,cpp}` (untracked, WIP), `ChatPage.qml` (voice button, WIP), `MessageAttachment.qml` (player, WIP), `backend/ChatModel.cpp` (`sendVoice`, WIP).
- **Frames:**
  - `media capabilities {}` → list containing `"record_audio"`, or map `{record_audio:bool}`
  - `media recordStart {kind:"voice", path}` — notify
  - `media recordStop {}` — request → `{path, duration_ms}`
  - `media recordCancel {}` — notify
  - Event `media RecordLevel {level:0..1}`
  - Send: `message send_file {acc, chat, path, kind:"voice", duration:<ms>}`
  - Attachment fields: `kind` ∈ `voice` | `video_note`, `duration` in ms (or an `audio` type with `duration > 0`)
- **JS:** missing. The browser would record with MediaRecorder, then send through `upload_slot` + `send_file` with `kind` and `duration`. Whether the backend's `send_file` takes `kind`/`duration` alongside `url` has not been checked.
- **Status:** done in JS. `state/voice-recorder.ts` records with MediaRecorder (Ogg Opus, else WebM Opus, else MP4 AAC -- whatever the engine records), with a level ring; the composer's mic replaces Send while there is nothing to send: hold to record, release to send, slide away or Esc to cancel, a short tap locks the recording. It goes out as an upload through `send_file` with `kind:"voice"` and `duration` (tacky's `message.tcl` takes both beside `url`). Rows draw `<aim-voice-note>` (play/pause, seek, m:ss) for anything `isVoiceNote`, and play a `video_note` round in place. Differs from Qt: the page records, not the backend (`media recordStart`), so the desktop needs the webview's microphone; a note the engine cannot decode (Ogg on macOS) says Failed. Since 2026-10-01 the button also records video messages, Telegram's circles (`state/voice-recorder.ts` with `kind: 'video'`, the composer's record button, `views/video-note.ts`): a tap switches between the mic and the camera (Shift+Enter from the keyboard, remembered), hold records, release sends, slide up locks, slide away or Esc cancels; the container is the first the engine records of MP4 AAC / Ogg Opus / Opus in MP4 / WebM Opus for a voice message and MP4 H.264+AAC / WebM VP9 or VP8 for a circle, which is the camera's middle square drawn to a 384x384 canvas, at most a minute, from the call devices' picks; it goes out as `send_file` with `kind: "video_note"`, `duration`, `width` and `height` (XEP-0447 inline with XEP-0446 metadata, so other clients see a short square video). A circle autofetches under the picture policy, plays muted and looping while in view, and with its sound from a tap, with a ring for its progress; full screen goes on from where that stood and hands its last moment back, the circle paused there.

### C17. OMEMO padlock in the composer — see F2.

### C18. Presence gate (contacts-first edition only) — size S
- **Qt behaviour:** when `App.contactsFirst` is on and it is a 1:1 chat whose roster `subscription` is not to/both, the composer is replaced by "%1 is not a contact yet…" with a "Send request" button, or "Waiting for %1 to accept…" when `ask == "subscribe"`.
- **Frames:** `roster add {acc, jid, name?}`.
- **Qt files:** `ChatPage.qml` (`presenceGate`).
- **JS:** missing (edition-specific).
- **Status:** done, core since 0.14 (off until set, [one-client.md](one-client.md)). Qt made it a setting in a67918f: `contacts_first` (`AppSettings`), on by default in the edition, with "Ask to be a contact before messaging" in Preferences; and a `policy-violation` bounce on the newest decisive outgoing row (`ChatModel::strangerBounced`) asks even with the setting off. `state/presence-gate.ts` has the rule and the three lines; `views/eesti/index.ts` registers it through `views/composer-gates.ts`, which `chat-view.ts` asks before drawing `<aim-composer>`; `<aim-presence-gate>` sends `roster add {acc, jid, name?}`. Unlike Qt, the plain edition has no gate at all, bounce included.

### C19. Call notices in the chat — size S
- **Qt behaviour:** a call that fails to start shows a dismissible banner in that chat (the start error, or "Microphone access is off"), which disappears after 6 s.
- **JS:** partial. The call card shows state; the `calls start` error reply is only logged.
- **Status:** done. State and element from the calls work; `chat-view.ts` draws `<aim-call-notice>` under the header and `app-shell.ts` passes `noticeFor(s.callNotices, …)` and routes its dismiss.
  - `Calls.place` catches the `calls start` error reply (the backend's text, as `startFailed` carries it) and, where the page owns the media, reads `navigator.permissions` first so a microphone already refused rings nobody ("Microphone access is off for another.im."). Kept in `AppState.callNotices`, read with `noticeFor(state.callNotices, acc, jid)`, gone after `NOTICE_MS` (6 s) or `store.dismissCallNotice(acc, jid)`.
  - `<aim-call-notice .text .acc .jid>` (`views/call-notice.ts`) draws it and fires `dismiss-call-notice {acc, jid}`; it draws nothing while `text` is empty.
  - A `getUserMedia` refusal after the call has a sid is the card's "Call failed" line instead, in words (`mediaErrorText`), not a second notice.

### C20. WebXDC apps (XEP-0491) — on the `experimental` branch
- Not on master (the superproject's docs/STABILIZE.md): the card, the app sheet, the zip reader, the service worker's `xdc/` documents and the desktop shell's `webxdc:` scheme live on this repository's `experimental` branch with their tests. On master an `.xdc` is a plain file attachment.

Typing indicators and chat states: **the Qt client has none**, so there is no gap.

---

## D. Contacts

### D1. Contact details page — size M
- **Qt behaviour:** opened by tapping the chat header (1:1). Shows avatar, JID, the roster name, and a sharing note from `subscription`/`ask`: "You can each see…", "You see their status…", "They see your status…", "Waiting for them to approve…", "Neither…". Below that, their OMEMO devices (trust list with the "Compare a key…" hint) and this device's own fingerprint for comparison.
- **Qt files:** `ContactDetailsPage.qml`, `ContactDetailsWindow.qml`, `backend/OmemoDevicesModel.cpp`, `backend/ChatListModel.cpp` (`entryFor`).
- **Frames:** the roster fields come from `chatlist` rows; OMEMO frames as in F1, with `jid` = the contact.
- **JS:** missing. The "Details" button emits `show-details`, which nothing handles.
- **Status:** done as sheet kind `contact-details` `{acc, jid}` (`views/contact-details.ts`), opened by "Details…" on the `chat-header` menu for 1:1 chats. Avatar, JID, name, standing and sharing note (chat row first, roster as fallback), "Send contact request" / "Ask to see their status" while neither granted nor asked (the Qt page, and hand-off item 6), their devices as `<aim-trust-list .store .acc .jid>` and this device's key as `<aim-fingerprint .value>` from `omemo own_fingerprint`, re-read on connect. The two OMEMO elements are the trust-list feature's; this sheet only uses the tags.

### D2. Subscription requests card — size S
- **Qt behaviour:** a "Contact requests" card at the top of the list. Each row shows a name (from their public vCard when available) and the JID or "wants to be a contact", with Accept and Decline.
- **Qt files:** `RequestsCard.qml`, `backend/SubscriptionRequests.{h,cpp}`.
- **Frames:**
  - Event `roster Subscribe {acc, jid, type, nick, status, preauth}`:
    - `type == "subscribe"` and not `preauth` → add a row
    - `unsubscribe` or `unsubscribed` → remove the row
  - Name: `vcard fetch {acc, jid}` → `{fn, given, family, nickname}`
  - Accept: `roster approve {acc, jid}` + `roster add {acc, jid, name?}`
  - Decline: `roster deny {acc, jid}`
  - All writes are notifies.
- **JS:** missing.
- **Status:** done (`state/requests.ts`, `views/requests-card.ts`), at the top of the list's scroller. Requests are kept per account and only heard, never asked for; the card exists once the chat list has a store, so a `Subscribe` that arrived before the shell drew is missed (the server repeats open ones at login).

### D3. New chat — size S
- **Qt behaviour:** a sheet with a Jabber ID, an optional name, and an "Add to my contacts" checkbox → optional `roster add {acc, jid, name}`, then open the chat.
- **Qt files:** `NewChatSheet.qml`, `ConversationsPage.qml`.
- **JS:** missing.
- **Status:** done as sheet kind `new-chat` `{acc}`, the chat picker (`views/chat-picker.ts`: the account's chats and the contacts without one, single-select, and text shaped like an address adds a "Start a chat with …" row with the resolver's verdict and the roster tick); the JID is bare-lowercased and judged by `Jid.qml`'s rule (`views/jid.ts`).

### D4. Invitations (XEP-0379) — size S–M
- **Qt behaviour:** "Invite a contact…" makes a one-time `xmpp:` URI, shown as a QR code (SVG) with Copy link and New code. It also has "Received an invitation?" to paste a link and accept it, which shows "Contact request sent to %1."
- **Qt files:** `InviteSheet.qml`, `backend/InviteCode.{h,cpp}` (QR generation from `third_party`).
- **Frames:** `roster invite {acc}` → URI string. `roster accept_invite {acc, uri}` → bare JID string.
- **JS:** missing. It needs a JS QR library.
- **Status:** done as sheet kind `invite` `{acc, uri?}` (`views/invite-sheet.ts`, `state/invite.ts`). The QR code is `vendor/qrcodegen.ts`, the Qt tree's qrcodegen (Project Nayuki, MIT) ported to TypeScript and checked module for module against the C++; drawn as SVG by `<aim-qr-code>` the way `InviteCode::qrSvg` does. `uri` opens it on the accept half for an `xmpp:` link handed in from outside; nothing routes such links to it yet.

### D5. Find people (directory and gateways) — size M
- **Removed 2026-12-12:** the people directory left the server and the client (docs/discovery.md); gateways are Add contact's and Service discovery's. The notes below are history.
- **Qt behaviour:** lists the domain's directory services (a picker when there are several) and shows the service's search form. Results list JID and name; clicking one opens the chat, adding the contact first when chosen. Gateways are listed as "Telegram: link your account…" or "%1 gateway…" and open the ad-hoc command sheet (H1). "Invite someone in person…" goes to D4.
- **Qt files:** `FindPeopleSheet.qml`, `DataForm.qml`, `backend/PeopleSearch.{h,cpp}`, `backend/FormRows.cpp`.
- **Frames:**
  - `search services {acc}` → `[{jid, name, category, type, features[]}]`. Directories are the entries whose `features` include `jabber:iq:search`; gateways have `category=="gateway"`. Also event `search Services {acc, services}`, and re-read on connected.
  - `search form {acc, service}` → XEP-0004 form.
  - `search submit {acc, service, form:<form as received>, values:{var:answer}}` → `{rows:[{jid, fields:{…}}]}`. Name is the first of `fn`, `FN`, `nick`, `nickname`, `NICKNAME`, else first + last.
- **JS:** missing.
- **Status:** done as sheet kind `find-people` `{acc}` (`views/find-people-sheet.ts`, `state/people.ts`). The wire form keys fields by `var` and carries hidden ones; `state/forms.ts` adapts it for `<aim-data-form>` (which keys by `name`) and sends the form back as received with `values` shaped as `FormRows::answers` (a string, or a list for multi fields). The registration sheet will want the same adapter.
- **Gateways (gateways-0.6.1, GATEWAYS-CONTRACT.md):** `search services` rows carry `identities` (every disco#info identity); `state/gateways.ts` classifies a service as a gateway by its `gateway` identity (falling back to `category`/`type`), keeps the list per account for everything that must recognise one (`gateways(store)`), and reads each gateway's presence with `presence get`, re-read on `presence <Changed>`. The Find people row wears the network's icon (`telegram`, `matrix`, `sip` in `icons-extra.ts`), the identity's name, and the presence status text as the subtitle; a gateway that translates names into addresses (`jabber:iq:gateway`, XEP-0100) and is not offline to us opens the lookup sheet (kind `gateway-lookup`, `views/gateway-lookup-sheet.ts`: `gateway prompt` names the field, `gateway translate` answers the JID, offered as a chat to open and a contact to add through `startResolved`); else a gateway whose features include `http://jabber.org/protocol/commands` (Telegram) opens the command sheet, one without (Matrix, SIP) opens New chat pre-set to that network; a `locked` status shows an Unlock button running the `unlock` command. A "Transports…" row leads to the transports browser (below).

### D5a. New chat with a foreign address — size M
- **Frames:** `gateway resolve {acc, address}` → `{kind, jid, gateway, label, ok, error}` (module `search`), debounced as the user types and once more on submit when the text moved; a plausible bare JID resolves locally as `xmpp` at once; a `@name` with a linked Telegram gateway that translates (`jabber:iq:gateway`) goes to `gateway translate {acc, jid, address}` instead, whose answer is the JID (`gateways(store).telegramLookup`). Then `roster add {acc, jid}` whatever the kind (the Matrix calls, `matrix chat` and `matrix join`, went with tacky's Matrix module in 2026-09).
- **Status:** done in the chat picker's address row (`views/chat-picker.ts`) over `AddressResolver` and `startResolved` (`state/gateways.ts`). The resolution shows under the field ("+372 5550 0001 by telephone via sip.example", "No Telephone gateway on this server." on `ok 0`), with the network's icon. There is no per-network mode: a gateway that answers `jabber:iq:search` is searched from Find people's one field (its section), and the address row of the picker takes whatever the server resolves. Contact details hide "Send contact request" for a peer behind the Matrix gateway (`gateways(store).ofPeer`), name the network, and offer "Commands…" when their resources' caps (`presence resources`) -- or a service's `disco info` -- include commands. The requests card shows a gateway's own subscription knock with the network icon and name and says it is the gateway you linked.

### D5b. Transports browser — size M
- **Frames:** `search services`, `disco info {acc, jid}` → `{identities, features}`, `disco items {acc, jid}` → `[{jid, name, node}]`, `adhoc list`, `presence get`; `roster add` for an item.
- **Status:** done as sheet kind `transports` `{acc}` (`views/transports-sheet.ts`, `state/transports.ts`), from Find people and from the account settings' Account card. The server's own card first (its identities, the recognisable features, "Server commands…"), then a card per gateway with the network icon, disco name, presence status, the account's link state where the presence tells it (Telegram: Not linked / Linked / Linked, locked; Matrix and SIP: nothing to link), its commands as buttons (Link…, Unlock…, Lock, Unlink on Telegram) or "New … chat…" for an address-reached gateway, and a folded "Browse" section listing the gateway's disco#items (the Telegram gateway lists your chats as `<id>@telegram.<domain>`), each with Open and Add to contacts. The Account card also gained "Server commands", the command sheet on the account's own domain. Folded into Find people on 2026-10-21: each gateway is a section of it, the commands behind its "…" and the browse in Service discovery on the gateway (docs/discovery.md).

### D6. Profile setup after SSO (Estonian edition) — size S
- **Qt behaviour:** a "This is you" sheet with a photo (the broker's, or pick or remove one), a display name, and "List me in the directory".
- **Qt files:** `ProfileSetupSheet.qml`, `AccountRail.qml`, `backend/ProfileSetup.{h,cpp}`.
- **Frames:** all requests; the sheet closes when all have replied.
  - If listed and a name is set: `vcard set_name {acc, fn, given, family, nickname}`; otherwise `vcard clear_name {acc}`.
  - If a name is set: `nick publish {acc, nick}`.
  - If a photo is set: `avatar publish {acc, data:<b64>, type}`.
- **JS:** missing.
- **Status:** done, core since 0.14 (offered after every broker sign-in, once per account), as sheet kind `profile-setup` `{acc}` (`views/profile-setup-sheet.ts`; was `views/eesti/profile-setup-sheet.ts`, `state/profile-setup.ts`). Offered once per account, as Qt since a67918f: `begin` asks `setting get {acc, key:"profile_answered"}` and `vcard get {acc}` (a published FN prefills "listed", else it starts unlisted), and a Save whose every request answered writes `setting set {acc, key:"profile_answered", value:"1"}`. A picked picture goes through `encodeAvatar` and is published as `{data, type:"image/png"}`, the broker's as it came.

### D7. Roster management (rename and remove contact) — covered by B1.

---

## E. MUC (group chats)

### E1. Join room with room discovery — size M
- **Qt behaviour:** a sheet with room JID, nickname (pre-filled with the default nick), optional password, and a service field with "Discover" that lists the service's rooms (name and occupant count). Picking a room fills the JID.
- **Qt files:** `JoinRoomSheet.qml`, `backend/MucRoomsModel.{h,cpp}`, `backend/ChatListModel.cpp` (`joinRoom`).
- **Frames:**
  - `bookmarks default_nick {acc}` → string
  - `muc discover_rooms {acc, jid:<service>}` → `[{jid, name, occupants}]`
  - Join: `bookmarks item {acc, jid, autojoin:1, nick?, password?}` — notify. The row then arrives through `chatlist Item` with a `?join` suffix.
- **JS:** missing.
- **Status:** done as sheet kind `join-room` `{acc}` (`views/room-sheet.ts`, `state/room-discovery.ts`), on the app menu (`views/rooms.ts`).

### E2. Room details: occupants, subject, own status — size L
- **Qt behaviour:**
  - Header: avatar, name, "%n person(s)" or "Not joined", subject.
  - A "You in this room" card showing your role and affiliation, with a visitor hint.
  - Occupants grouped by role, sorted by nick without case, with a presence dot (show) and status text, and a filter ("%1 of %2", Esc clears).
  - A legend explaining roles, affiliations and dots.
- **Qt files:** `MucDetailsPage.qml`, `MucDetailsWindow.qml`, `backend/MucRoomModel.{h,cpp}`.
- **Frames:**
  - Requests `muc occupants`, `muc get_subject`, `muc my_nick`, `muc is_joined`, each `{acc, jid:<room without ?join>}`. Occupants are `[{nick, jid, role, affiliation, show, status, caps:{kick, ban, make_moderator, grant_voice, revoke_voice, grant_membership, revoke_membership}}]`.
  - Events `muc … {acc, jid:room}`:
    - `Presence {occupant}` → upsert by nick
    - `Unavailable {nick}`
    - `NickChanged {oldNick, newNick, self}`
    - `Joined` → re-read everything
    - `Left` and `Destroyed` → clear
    - `Subject {subject}`
  - Re-read on connected.
- **JS:** missing. The API's `mucOccupants`, `mucGetSubject`, `mucMyNick` and `mucIsJoined` are unused; the `Occupant` type has no `show` or `status`.
- **Status:** done as sheet kind `muc-details` `{acc, jid}` (`views/muc-details.ts`, `state/muc-room.ts`), opened by "Room details…" on the `chat-header` menu for rooms. `Occupant` has `show` and `status`. Occupant avatars ask for `room@muc/nick`.

### E3. Room actions and moderation (roles and affiliations) — size M
- **Qt behaviour:**
  - Room menu: Invite someone…, Change subject…, Change my nickname…, Request voice (visitors only), Delete room… (owner only, confirmed).
  - Occupant menu, each item gated by that occupant's `caps`: Kick…, Ban…, Make moderator, Grant voice, Revoke voice, Grant membership, Revoke membership. Copy address when their real JID is known.
  - A failed action shows its error.
- **Frames:**
  - Requests; the result is reported by presence, and an error reply means the action failed:
    - `muc kick {acc, jid, nick, reason?}`
    - `muc role {acc, jid, nick, role:"moderator"|"participant"|"visitor", reason?}`
    - `muc affiliation {acc, jid, target:<real jid>, affiliation:"outcast"|"member"|"none", reason?}` (Ban = outcast with a reason)
    - `muc destroy_room {acc, jid, reason?}`
  - Notifies:
    - `muc invite {acc, jid, to, reason?}`
    - `muc subject {acc, jid, body}`
    - `muc request_voice {acc, jid}`
    - `bookmarks nick {acc, jid, nick}` (change nick)
- **Qt files:** `MucDetailsPage.qml`, `backend/MucRoomModel.cpp`.
- **JS:** missing. `bookmarksNick` exists in the API but is unused.
- **Status:** done. Occupant menu gated by each row's `caps` (Kick…, Ban…, the roles, the memberships, Copy address when the real JID is known); room menu with Request voice for visitors and Delete room… (confirmed) for owners. Deviation: a refused action is a five-second toast "<action> failed: <reason>" rather than a dialog with OK.

### E4. Room configuration form — no gap
Qt never calls `muc config_get`, and neither does the JS client.

### E5. Bookmarks — covered by B1 and E1
Join, leave, force join, rename, remove.

#### Bookmarks in the JS client (checked 2026-09-25)

Tacky owns the bookmarks (XEP-0402, `bookmarks.tcl`): the list is fetched
on connect, every bookmark with `autojoin` is joined, `<Changed>` and
`<RoomState>` follow, and the chat list carries each bookmark as a row with
`source: "bookmarks"`, `autojoin` and `room_state`. The client never reads
the list itself; the list's Refresh sends `bookmarks request`.

What the client does with them:

- **Joining creates the bookmark with autojoin** — `bookmarks item {acc,
  jid, autojoin:1, nick?, password?}` from the join sheet (E1), the row
  menu's Join tick (B1), a deep link and an invitation. There is no join
  without a bookmark, which is how the Qt client and Tacky have it.
- **Leaving keeps the bookmark** — `bookmarks leave` sets `autojoin` off
  and leaves the room; the row stays in the list, unticked. **Remove
  bookmark…** (`bookmarks remove`) leaves and retracts it, and the row
  goes. Both on the row menu.
- **Bookmarked rooms are the chat list's room rows**; there is no separate
  Bookmarks section, as there is none in Qt.
- **Nickname** — `bookmarks nick` from the room's menu (E3), kept in the
  bookmark.
- **Added for 0.16** in `views/muc-details.ts`: a **Join automatically**
  switch on the room card (on: `bookmarks item -autojoin 1`, off:
  `bookmarks leave`, the switch follows the row's `autojoin`), and **Leave
  room** / **Join room** plus **Remove bookmark…** (confirmed) on the room
  menu, so the room's own page offers what the list row did.
- Not offered anywhere: XEP-0402 bookmark *notifications* preferences
  (`bookmarks notification_get/set`); the Qt client has no control for them
  either.

### E6. MUC3 channels — on the `experimental` branch
- Not on master (the superproject's docs/STABILIZE.md): the channel rows, the channel details sheet, the notices and invites, and the voice of a channel (group calls, voice channels) live on this repository's `experimental` branch with their tests. XEP-0045 rooms (E1-E5) are not behind any module on master; the join sheet's hint asks `disco info` whether the address is a room.

---

## F. OMEMO

### F1. Device trust list, fingerprints, trust picker, blind trust — size M
- **Qt behaviour:**
  - One row per device: fingerprint in 8-hex-character groups laid out in columns (click copies it with spaces), "(inactive)", a three-way picker (Trust / Undecided / Don't trust).
  - Compromised devices show "Compromised - key changed" and cannot be changed.
  - "Set all" appears when there is more than one changeable device.
  - When the subject is the account itself, this device is left out of the list and its fingerprint is shown separately.
- **Qt files:** `TrustList.qml`, `TrustPicker.qml`, `Fingerprint.qml`, `backend/OmemoDevicesModel.{h,cpp}`.
- **Frames:**
  - `omemo trust_list {acc, jid}` → `[{device, trust, fingerprint, active}]`
  - `omemo blind_trust {acc}` → bool
  - Own device only: `omemo own_fingerprint {acc}` → string, `omemo device_id {acc}` → int
  - Set: `omemo trust {acc, jid, device, state:"trusted"|"untrusted"|"undecided"}` — notify, one per device for "Set all"
  - `omemo set_blind_trust {acc, value:0|1}` — notify
  - Events: `omemo TrustList {acc, jid, trustList}`, `omemo BlindTrust {acc, value}`; re-read on connected.
- **JS:** missing. `omemoTrustList` and `omemoTrust` exist but are unused; `blind_trust`, `own_fingerprint` and `device_id` are absent.
- **Status:** done, then reshaped (2026-11-01, the OMEMO keys window after Gajim's key list): the three-way picker gave way to the trust word as a button opening a menu of Verified (`trusted`), Accepted (`trusted`, `blind: 1`) and Not trusted, with no Undecided; "Set all" became "Set all keys…" at the foot (`setAllLevel`, active keys only). `state/omemo.ts` (`omemoDevices(store, acc, jid)`, one controller per pair) and `views/trust-list.ts`: `<aim-trust-list .store .acc .jid ?own>`; `views/fingerprint.ts`: `<aim-fingerprint .value .note .ui ?colored>` (8-hex groups, in colour each by its first byte with `colored` in Qt's `columnsFor` columns, click copies with spaces, and fires `copy-fingerprint`). With `own`, this device's fingerprint, the blind-trust switch and "Other devices" head the list. The picker is tap-only (no drag).

### F2. Per-chat encryption switch — size S
- **Qt behaviour:** a padlock in the composer, 1:1 only. It is drawn only once the state is known. Tap toggles; long-press or right-click opens a menu with "OMEMO keys…" (the contact page). When encryption is on, keys are fetched in advance once per chat per session.
- **Qt files:** `ChatPage.qml` (`omemoToggle`), `backend/OmemoChat.{h,cpp}`.
- **Frames:**
  - `omemo is_enabled {acc, jid}` → bool
  - `omemo set_enabled {acc, jid, value:0|1}` — **notify**
  - `omemo prepare_chat {acc, jid}` — **notify only**: its reply shape blocks a request
  - Event `omemo Enabled {acc, jid, value}`; re-read on connected.
- **JS:** missing. It only draws a 🔒 on rows with `encryption=="omemo"`.
- **Status:** done: `state/omemo-chat.ts` (`is_enabled`, `set_enabled` and `prepare_chat` as notifies, once per chat per session, `<Enabled>`, re-read on connected); the padlock sits in the composer for a 1:1 once known, tap toggles, right-click or long press opens "OMEMO keys…" → `store.ui.open('contact-details', {acc, jid})` (that sheet kind is the contacts work's). Since 2026-11-01 the padlock is in the chat header and its gestures are the other way round: a tap opens the OMEMO keys window (`encryption-info`), a right click, a long press or the context-menu key a two-entry selector, OMEMO or No encryption (chat-view.ts `#lockSelector`); a chat that cannot be encrypted keeps the tap menu that says why.

---

## G. Calls

### G1. Call window with devices and volume — size M
- **Qt behaviour:**
  - A separate window per call with states Calling… / Ringing… / Incoming call / Connecting… / Connected / Call ended / Call failed.
  - Microphone and Speaker rows: device picker ("System default" = `""`), volume slider, mute (mute = volume 0, unmute restores the previous volume).
  - Camera on/off, "Call again", Hang up / Decline / Close. Esc leaves.
  - Remote video plus a mirrored local preview.
- **Qt files:** `CallWindow.qml`, `AudioLevelRow.qml`, `CallButton.qml`, `AppWindows.qml`, `backend/CallsModel.{h,cpp}`, `backend/AudioDevices.{h,cpp}`, `backend/CameraDevices.{h,cpp}`, `backend/VideoSurface.{h,cpp}`.
- **Frames:**
  - `calls start {acc, to, video:0|1}` — a request only so errors come back; the sid comes from `<Outgoing>`
  - Notifies with `{acc, sid}`: `calls accept`, `calls reject {reason?}`, `calls hangup {reason?}`, `calls set_video {on:0|1}`, `calls set_devices {input, output}` (Qt's QML never calls `set_devices`)
  - `calls list {acc}` → `[{sid, peer, direction, state, peer_ringing}]`, re-read on connected
  - Events on `calls`:
    - `Outgoing {acc, sid, to}`
    - `Incoming {acc, sid, from, video}` (`video` may be "1")
    - `Ringing`, `Active`, `Ended`
    - `Failed {reason}`, `Warning {reason}`
    - `VideoTrack`, `VideoPreview` (native shared-memory channel maps)
    - `VideoEnded`
  - Audio:
    - `audio enumerate_devices {}` → `{capture:[…], playback:[…]}`
    - `audio get_preferred_device {kind}`, `audio get_volume {kind}`
    - `audio set_preferred_device {kind, id}`, `audio set_volume {kind, volume:0..1}`
    - Events `audio PreferredDevice {kind, id}`, `audio Volume {kind, volume}`
  - Camera: `video enumerate_cameras`, `get_preferred_camera`, `set_preferred_camera {id}`, event `"<PreferredCamera>"`. No QML uses these.
- **JS:** partial, and a different design: `call-card.ts` inline with page WebRTC (`calls <Media*>` events, local mute and camera). Missing: device pickers and volume. With the `remote` engine this belongs to the browser (`enumerate_devices`/`setSinkId`); with `native` it needs the `audio` frames above, and JS `audioSetVolume` lacks `kind`. Also missing: "Call again" on the live card (the call log row has it). The native video channel maps do not apply to the browser.
- **Status:** done, with these deviations.
  - Devices: `state/call-devices.ts` (`callDevices(store)`). `native` sends the `audio`/`video` frames above exactly as `AudioDevices.cpp`/`CameraDevices.cpp` do and hears `PreferredDevice`, `Volume` and `PreferredCamera` (either spelling). `remote` lists `navigator.mediaDevices.enumerateDevices()` (unlabelled devices get "Microphone 2" etc. until permission), passes the pick to `getUserMedia` as an ideal `deviceId`, swaps it onto a live call with `RTCRtpSender.replaceTrack` (or says "used from the next call"), and hides the speaker picker where `HTMLMediaElement.setSinkId` is missing (WebKitGTK). Remote picks are kept in `localStorage`, not tacky's `audio_*` settings, since they name the browser's devices.
  - Mute is gain 0 with the level remembered, for the native microphone and speaker and the remote speaker. The **remote microphone has no gain slider**: the browser offers none without a WebAudio graph in front of the track; its mute stays the per-call `track.enabled`. With `native`, the card's mute button is the microphone gain, so it mutes every call at once, as in Qt.
  - The call is the `call` sheet (`views/call-view.ts` in `<aim-sheet minimize>`, the frame every other dialog has), opened by the dock the moment a call appears -- ours placed, or one ringing at us -- and showing every state: ringing out, ringing in (Answer/Decline), connected (mute, camera, hang up, the devices, the OMEMO verdict and the SAS), ended. **Esc, the scrim and the header's chevron minimize the sheet, not the call**: in Qt the window is the call, here the call lives on in a strip docked at the top of the window (`views/call-dock.ts`): peer and avatar, the state word as a live region with the clock beside it, green while live and red once over, quick Mute and Hang up (Answer and Decline while it rings at us), and a tap that restores the sheet. The strip is in the flow above the panes, so it is in view on the list, in a chat and under any sheet at every width and scale, and the composer is never covered. Only the red button ends a call. A call that is over is dismissed with its view after a few seconds; the strip goes with it.
  - The media never moves with the sheet: one `<audio>` and two `<video>` per call (`views/call-media.ts`) are made once and rest in the dock's hidden host; the sheet adopts the videos into its stage while it is up and parks them back on minimize, so the same elements keep playing (the test checks the instances). The speaker's volume and output are applied to the `<audio>` in the dock. The card that used to sit under the chat header, and play the peer, is gone with it.
  - "Call again" is in the sheet once the call is over (Qt: failed only, since its ended window closes itself); it redials with video if the call had it and the engine is `remote`.
  - Native video: with the `native` engine a call may be a video call; libwebrtc opens the camera inside the backend and publishes the peer's frames and the self-view on frame streams named by `VideoTrack`/`VideoPreview` (`name`), which the Tauri shell reads and serves on its `tackyvideo` scheme (`src-tauri/src/video_frames.rs`) and the page draws on canvases (`protocol/video-frames.ts`, `views/native-video.ts`); the camera button is `calls set_video`. Not used: `calls set_devices` (Qt's QML does not use it either).
  - `reject`/`hangup` now end the call locally as `CallsModel` does, so a sid the backend already forgot cannot ring for ever.

### G2. Incoming-call dialog — size S
- **Qt behaviour:** a modal "Incoming (video) call from <peer>" with Answer and Decline; Esc or closing rejects. One per call.
- **Qt files:** `IncomingCallDialog.qml`, `AppWindows.qml`.
- **JS:** partial. There is an incoming state on the call card, but no modal and no Esc handling.
- **Status:** done, as the same `call` sheet (G1): "Incoming (video) call from", "to <acc>" when there are several accounts, Answer and Decline, focus on arrival so Esc lands on it. Answer accepts and the sheet stays up as the call connects; Decline rejects. Deviations: **Esc and the scrim minimize rather than reject** -- the ringing call goes to the strip at the top of the window with Answer and Decline on it, so nothing is declined by a missed click or a reflex Esc, and nothing is lost either (`views/call-dock.ts`). The dev mock rings on demand with `anotherim.backend.notify('mock', 'incomingCall', {from, video})` and connects a call with `notify('mock', 'callActive', {sid})`.

Call-log rows in chat: JS has `call-log-row.ts`, equivalent to Qt `CallRow.qml`, so no gap.

---

## H. Ad-hoc commands (XEP-0050)

### H1. Command runner — size M
- **Qt behaviour:** opened from a gateway in Find people. It lists the service's commands ("This service offers nothing to do." when empty) and runs a multi-stage command:
  - each stage shows its form (DataForm) and its notes, coloured by type error / warn / info
  - buttons Next / Back / Finish / Run are taken from `actions`, with the default one highlighted
  - Cancel while executing, Close afterwards
  - an open session is cancelled when the sheet goes away
- **Qt files:** `CommandSheet.qml`, `DataForm.qml`, `backend/AdhocCommand.{h,cpp}`, `backend/FormRows.cpp`.
- **Frames:**
  - `adhoc list {acc, jid}` → `[{node, name}]`
  - `adhoc execute {acc, jid, node, sessionid?, action?, form?, values?}` — request.
    - First call: no `action`.
    - Later calls: `action` ∈ next | prev | complete | execute | cancel, plus `form` + `values` when a form is shown.
    - Reply: `{status:"executing"|"completed"|…, sessionid, node, actions[], default, notes:[{type, body}], form, media}`.
- **JS:** missing. `data-form.ts` can be reused.
- **Status:** done as sheet kind `adhoc` `{acc, jid, name, node?}` (`views/command-sheet.ts`, `state/adhoc.ts`), opened from a gateway in Find people, from Contact details ("Commands…"), from the Account card ("Server commands") and from the transports browser. `<aim-data-form>` gained a `bare` mode (no own buttons) and draws a `fixed` field's XEP-0231 image. Deviations: a forward action with a required field blank shows "Fill in the required fields first." instead of being disabled (the form reports no live completeness); closing the sheet cancels an executing session by notify, as Qt's destructor does, rather than by request.
- **gateways-0.6.1 (GATEWAYS-CONTRACT.md):** `adhoc list` rows carry the item's own `jid`, and `adhoc execute` goes to it. A stage whose `actions` is `{execute}` (or, from an older backend, empty) shows Run and completes on execute. A `type=result` form and the form of a completed stage are read-only (`<aim-data-form readonly>`), with `reported`/`items` drawn as a table; `jid-multi` and `text-multi` are multi-line fields (one value per line), `list-multi` is checkboxes, a `fixed` field shows its label and every value, `desc` shows under the label, and a required boolean counts only when ticked, both in the control and in `formComplete`. After completed, canceled or failed, "Back to the list" starts over (fetching the list when the sheet opened straight into a command). A Cancel or close while a request is in flight is remembered and sent when the reply lands (as a request, or as the notify when the sheet is gone), so two actions never race the same session. An error reply ends the session and shows its text with the condition (`bad-sessionid`, `session-expired`, ... parsed from tacky's "text (condition)" wording). The mock plays the real Telegram gateway: `register` (passphrase, then the QR as an inline BoB with the login link, then the two-factor password, then a note), `unlock`, `lock`, `unregister`, a `locked` presence until unlocked, and the server's own commands with a result table.

---

## I. Avatars (fetching and display)

### I1. AvatarController logic — size S
- **Qt behaviour:** the first time any view asks for a JID's hash, it sends `avatar visible {acc, jid}` once for that pair. The `?join` suffix is stripped, but a MUC occupant keeps its `/nick` resource. `invisible` is never sent.
  - Hashes arrive only as `avatar Update {acc, jid, hash}`; `hash == ""` means removed.
  - The bytes come from `avatar data {acc, hash}` → base64 of whatever was published, never resized (type must be sniffed).
  - `rev` is bumped on every update and on backend reconnect, which makes the views ask again.
  - The visible set is cleared when the backend process goes away.
  - Display: a circle with the picture on a neutral surface, otherwise a gradient disc with the first letter.
  - Refresh: `avatar refresh {acc, jid}`.
- **Qt files:** `Avatar.qml`, `backend/AvatarController.{h,cpp}`, `backend/AvatarImageProvider.cpp` (image URL `image://avatar/<acc>/<jid>/<hash>`), `backend/AvatarSink.h`.
- **JS:** partial at the time. `state/avatars.ts` mirrored this logic (`visible`, `Update`, `data`, a `data:` URL with MIME sniffing, `refresh`, `reset`), and `<aim-avatar .acc>` was being wired into the list, chat header, rail and call card.
- **Status:** done. Bubble avatars are C14's, occupant avatars E2's (`muc-details.ts` asks for `room@muc/nick`), "Refresh avatar" is on the row menu (`views/common-actions.ts` → `store.avatars.refresh`), publish is A2's. `reset()` exists and nothing calls it: neither backend restarts under the page (the worker does not come back, and the shell's backend lives as long as the window), so there is no event to hang it on.

---

## J. Notifications

### J1. Desktop notifications — size S
- **Qt behaviour:** one notification per chat, updated in place, showing nick or JID, body, unread count and mention. Clicking opens the chat in a shell window. It is withdrawn when that chat's read point moves anywhere, and all are withdrawn when the backend stops.
- **Qt files:** `backend/NotificationController.{h,cpp}`, `backend/FdoNotifier.cpp`, `backend/Notifier.h`, `AppWindows.qml` (`onActivated` → `showChat`).
- **Frames:**
  - Event module `notify`, name `"<Notify>"` (bracketed in the C++ and tests), args `{acc, jid, nick, body, unread, mention}`.
  - Withdraw on `message "<OwnRead>" {acc, jid}`.
  - The JS mock emits `notify Notify` without brackets, so accept both.
- **JS:** missing. It could use the Web Notifications API, with the notification tag set to `acc + jid`.
- **Status:** done in JS (`state/notifications.ts`): web notices through the service worker, desktop ones through `src-tauri/src/notify.rs`, and Web Push beyond the Qt client -- see docs/push.md.

---

## K. Theme and appearance

### K1. Palette picker and cycling — size S
- **Qt behaviour:** nine palettes (duck, mallard, ocean, rose, sage, wechat, conversations, midnight, plum) plus "system" (light → conversations, dark → midnight). Picking one by hand stops following the system. Ctrl+T cycles palettes in every window. The pick is not saved: "starts on the system setting each time".
- **Qt files:** `Theme.qml`, `AppSettingsPage.qml` (`ThemeChip`), `AppWindow.qml`, `CallWindow.qml`.
- **JS:** partial. The palettes are in `styles/theme.css` and `main.ts` follows the system or `localStorage['anotherim.theme']`, but there is no picker and no Ctrl+T.
- **Status:** done. `state/theme.ts` (palettes in `Theme.qml` order, system follow, `cyclePalette`); chips in Preferences, drawn in their own palettes; Ctrl+T in `views/preferences.ts`. Deviates on purpose: the pick is kept in localStorage, since a reload is not a restart. Since 2026-10-12 the palettes are two themes, Night (the default) and Day (the old `day` for the window, `ocean` for the chat side), with an accent colour over them -- a preset or Auto from the wallpaper's picture (`state/accent.ts`); the chooser is `<aim-theme-picker>`; a stored old palette maps to the theme of its kind.

### K2. Resizable list/chat divider — size S
- **Qt behaviour:** a draggable divider; list width limited to 220 px–50% of the window; single-pane stacked navigation below 720 px.
- **Qt files:** `AppShell.qml`.
- **JS:** partial. JS switches panes on narrow screens (`data-pane`) but has no divider.
- **Status:** done. `views/pane-divider.ts` sets `--list-width` on the shell (220px to half the window, arrow keys too), remembered in localStorage; hidden at phone width.

### K3. Chat wallpaper — size S
- **Qt behaviour:** `ChatPage`'s background is `ChatWallpaper.qml`, one of three that `App.wallpaper` (a device setting in preferences.ini, beside the language) names: `pattern`, one drawing (`wallpaper/generate.py`) tiled in the palette's `wallpaperInk` at a low opacity over its `wallpaperFill`, the accent or on a dark palette the wallpaper tinted with it, so the one drawing is every palette's own; `plain`, the gradient the page had before; `image`, a picture copied into the app's data directory and cropped to the page. Three rows on the Appearance card: the kind, "Choose a picture…", "Forget the picture".
- **Qt files:** `ChatWallpaper.qml`, `backend/Wallpaper.h`, `Theme.qml` (two keys per palette), `AppSettingsPage.qml`.
- **Status:** done. `state/wallpaper.ts` keeps the kind and the picture in localStorage, as the palette pick is (K1): the picture is this screen's, as the Qt client's is that device's, scaled to 1600 px across and kept as a JPEG data URL so a photo fits in what a browser allows. `views/chat-view.ts` draws it as a layer under the rows, the pattern as a CSS mask (`styles/wallpaper-pattern.png`, the same tile as the Qt client's) over `--wallpaper-fill` in `--wallpaper-ink`, the two tokens `styles/theme.css` carries per palette. The rows are in `views/preferences.ts`; the picture comes through a hidden file input, the only chooser either edition has.

---

## L. Keyboard shortcuts — size S

**Qt:**

| Key | Action | Where |
|---|---|---|
| Ctrl+N | New window | `ShellWindow.qml` |
| Ctrl+F | Search the open chat, else focus the list filter | `ShellWindow.qml`; `ChatWindow.qml` for pop-outs |
| Ctrl+Tab | Next chat in the list (wraps, follows the filter) | `ShellWindow.qml`, via `ChatListFilter.stepRow` |
| Ctrl+Shift+Tab (and Backtab) | Previous chat | `ShellWindow.qml` |
| Ctrl+T | Cycle theme | `AppWindow.qml`, `CallWindow.qml` |
| Esc | Leave the call window; reject the incoming call; close chat search; clear the list filter; clear the room occupant filter | respective windows and pages |
| Enter / Shift+Enter (search bar) | Older / newer hit | `ChatPage.qml` |
| Enter / Shift+Enter (composer) | Send / newline | `ChatPage.qml` |
| Ctrl+V (composer) | Paste files or image | `ChatPage.qml` |
| Digits, Backspace | PIN pad | `PinPad.qml` |

**JS:** Ctrl+F (C11, `views/shortcuts.ts`), Ctrl+T (K1), Enter / Shift+Enter in the search bar and the composer, Ctrl+V (C15), and Esc where Qt has it -- the call sheet (minimizes; it never hangs up or declines), chat search, the list filter, the occupant filter -- are done. Missing: Ctrl+N (no windows) and Ctrl+Tab / Ctrl+Shift+Tab. Beyond Qt, in the composer (as Telegram Desktop): Ctrl+Up (Cmd+Up too, since a Mac's Mission Control takes Ctrl+Up) replies to the newest message, again to each older one; Ctrl+Down steps back and past the newest drops the reply (`replyStep` in `views/chat-actions.ts`, the composer's `reply-step` event, in the chat and the thread pane).

---

## M. Multiple windows — size M, much of it not applicable to a browser
- **Qt behaviour:**
  - Several shell windows (Ctrl+N, "New window"), each with its own navigation.
  - Pop-out chat windows ("Open in new window", or the pop-out button in the chat header) share one session per (acc, jid): the same history window and the same draft.
  - Separate windows for account settings, preferences (single instance), contact details, room details, message XML, and one call window per call.
  - Clicking a notification raises the right shell.
- **Qt files:** `AppWindows.qml`, `ShellWindow.qml`, `ChatWindow.qml`, `*Window.qml`, `backend/AppController.cpp` (`chatFor` cache), `backend/ChatSession.{h,cpp}`.
- **JS:** missing. The browser equivalents would be overlay sheets for the detail pages, plus `window.open` or tabs for pop-outs. Two things are worth carrying over even with one window:
  - **the per-chat draft, reply and edit state kept per chat**; JS keeps no draft per chat
  - keeping the queued-file tray with the chat rather than the composer
- **Status:** the per-chat draft, reply, edit and queued-file tray are kept per (account, chat) in `state/drafts.ts`, so leaving a chat and coming back finds them as they were. Pop-outs and other windows are not done.

---

## N. Android-only (brief, out of scope)
- Backend runs in a separate service process reached over a socket (`AnotherQtBackendService.java`, `FrameRouter.java`, `Lenpipe.java`, `backend/SocketTransport.cpp`, `backend/jni/tacky_jni.c`).
- Biometric unlock of the PIN gate (`BiometricUnlock.java`, `AppLock::promptBiometrics`, the `app_lock_biometrics` key).
- Device-bound key hardening for the PIN (`DeviceKey.java`).
- Android notifications and permission request (`Notifications.java`).
- SSO redirect by custom scheme `im.another.qt://sso/callback` (`MainActivity.java`, `SsoCallback.java`).
- Share log via intent (`LogExport.java`, `App.shareLog`).
- `content://` file picks (`PickedDocument.java`, `backend/PickedFile.cpp`).
- Microphone and camera runtime permissions before calls (`CallsModel::withMicrophone`/`withCamera`).
- Back gesture unwinds navigation (`AppShell.handleBack`).
- Keyboard inset handling (`ChatPage.keyboardInset`).
- Native splash hiding.
- Full-screen sheets used instead of windows (`Theme.mobile`).

## O. Frames the iOS port added to the backend (2026-09-23)

Not the Qt client's, so not in the surface above, but a browser page has the
same needs at `pagehide`/`visibilitychange` and on `online`/`offline`. None
of them is sent by the page yet (`protocol/api.ts` has no method for any):

- `conn suspend {acc?}` / `conn resume {acc?}` / `conn network_changed {acc?}`
  / `conn set_active {active:0|1, acc?}` — notifies or requests; with no `acc`
  every live account, replying with the count reached. `suspend` drops the
  socket without a footer so the server keeps the session and delivers on
  `resume`; `set_active` is XEP-0352, remembered across reconnects. Event
  `conn Features {acc, features:[ns…]}` on every ready; `conn State` gains
  `suspended`.
- `calls history {acc, limit?:50, before?:<ts>}` → message rows whose
  `content.type == "call"`, newest first.
- `caps server_features {acc}` → list, `caps server_identities {acc}` → list of
  `{category, type, name}`; event `caps ServerFeatures {acc, features,
  identities}`.
- `account unregister {acc}` — XEP-0077 removal at the server; then
  `account remove`.
- `message clear_history {acc, chat?}` → rows removed; events
  `message Cleared {acc, jid}` and `chatlist Changed`.
- `message chat_state {acc, chat, state}` (XEP-0085, `send_chat_states`
  setting); event `message ChatState {acc, jid, state}`.
- XEP-0447/0448 shares are read and sent; nothing changes on the wire for a
  host, the attachment rows look the same. XEP-0490 read points are published
  from `mark_displayed` and applied from siblings without any new frame.

## W. Wallet and payments — on the `experimental` branch

Not on master (the superproject's docs/STABILIZE.md): the wallet, *Payment Required* and money between contacts live on this repository's `experimental` branch with their tests and the desktop shell's `wallet` feature. On master a send the server refuses with `payment-required` is an ordinary failed row, its reason and Retry on the row.
