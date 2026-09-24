/*
 * Every feature module, imported for its side effects: the sheet kinds it
 * registers (`sheets/registry.ts`), the menu entries it contributes
 * (`menus.ts`) and the shortcuts it binds (`shortcuts.ts`).
 *
 * One line per feature. Two branches that each add one conflict on the
 * neighbouring lines; the resolution is always to keep both.
 */
import './common-actions.js';
import './account-settings.js';
import './app-lock.js';
import './preferences.js';
import './backup-sheet.js';
import './chat-actions.js';
import './contacts.js';
import './chat-keys.js';
import './rooms.js';
import './muc3.js';
import './notifications-sheet.js';
import './calls.js';
import './group-call-view.js';
import './threads.js';
import './webxdc.js';
import './wallet.js';
import './wallet-receive.js';
import './wallet-send.js';
import './payment-sheet.js';
import './send-money.js';
import './eesti/index.js';
import './secret-chat-actions.js';
import './media-browser.js';
