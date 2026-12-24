/*
 * Every feature module, imported for its side effects: the sheet kinds it
 * registers (`sheets/registry.ts`), the menu entries it contributes
 * (`menus.ts`) and the shortcuts it binds (`shortcuts.ts`).
 *
 * One line per feature. Two branches that each add one conflict on the
 * neighbouring lines; the resolution is always to keep both.
 *
 * The optional modules (`MODULES=`, `build-config.ts`) come in through
 * `virtual:optional-modules` (vite.config.ts): one static side-effect
 * import per module that is on, none of a module that is off, so the bundle
 * carries neither its registration nor the views it pulls in. Static, so
 * the graph is complete before anything that imports this file goes on.
 * (They were `if (__MODULE_<NAME>__) await import(...)` lines here: a
 * top-level await is ES2022 syntax the ES2020 build cannot carry.)
 */
import './common-actions.js';
import './account-fields.js';
import './preferences.js';
import './chat-actions.js';
import './local-delete.js';
import './contacts.js';
import './quiet-actions.js';
import './ephemeral-actions.js';
import './webapp-actions.js';
import './chat-keys.js';
import './notifications-sheet.js';
import './delivery-sheet.js';
import './media-browser.js';
import './contacts-first.js';
import './sealed-gates.js';
import './sso-signin.js';
import './rooms.js';
import './captcha-sheet.js';
import './workspace-editor-sheet.js';
import './mux.js';
import './wallpaper-sheet.js';
import './requires-gate.js';
import './voice-request.js';
import './room-call-bar.js';

import 'virtual:optional-modules';
