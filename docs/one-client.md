# One client

Since 0.14 there is one product of this client: the Estonian edition
(`make build-eesti`, `EDITION=eesti`, `VITE_EDITION`, the Eesti Tauri
overlay, `dist-eesti`) is gone. The contract is the superproject's
`docs/ONE-CLIENT.md`; this page is the map of what it means here.

| what the edition was | what it is now |
|---|---|
| "Sign in with Estonian ID" as the one way in | *Sign in through your organisation*, one of the welcome card's buttons wherever a broker is configured (`ui/src/views/signin-card.ts`; the build's `SSO_BROKER_URL`, or the `sso_broker_url` setting; hidden without one since 0.4.6): the broker sign-in with that broker first and *Another broker…* for any other. A build for one deployment is `AUTH_SOURCES=sso SSO_BROKER_URL=https://sso.example.ee` |
| the Eesti gradient behind the welcome screen | gone; the page's background (`ui/src/views/welcome.ts`) |
| the profile screen after the state sign-in (D6) | every broker sign-in's, once per account (`ui/src/views/sso-signin.ts`, sheet `profile-setup`, `ui/src/views/profile-setup-sheet.ts`) |
| the contacts-first gate, on by default (C18) | the same gate on the same preference, off until set: Preferences → Chats → "Ask to be a contact before messaging" (`ui/src/state/presence-gate.ts`, drawn by `ui/src/views/contacts-first.ts`) |
| `edition.eesti`, the `eesti` module, `__MODULE_EESTI__`, `views/eesti/`, `mock/eesti.ts` | `build-config.ts` (was `edition.ts`) keeps `sources`, `auth`, `modules` and the broker; the two views live beside their peers; the mock's profile frames are `mock/profile.ts` |
| `src-tauri/tauri.eesti.conf.json`, the `-eesti` make targets, `tools/smoke-webkit.py --edition`, `docs/eesti-edition.md` | gone |

Whoever installed an Estonian-edition alpha installs the one client; a
backup (`.aimbak`) carries the account across.

The redirect URI the browser client registers with a broker is unchanged
(`state/sso.ts`, `pageRedirectUri`): the page itself with `?sso=callback`.

*Server discovery* -- the client asking a domain for its sign-in document,
branding and defaults -- was built for this release and moved to the
experimental line by the user's decision the same day; it lives on the
`discovery` branch of this repository.
