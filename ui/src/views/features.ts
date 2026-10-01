/*
 * Every feature module, imported for its side effects: the sheet kinds it
 * registers (`sheets/registry.ts`), the menu entries it contributes
 * (`menus.ts`) and the shortcuts it binds (`shortcuts.ts`).
 *
 * One line per feature. Two branches that each add one conflict on the
 * neighbouring lines; the resolution is always to keep both.
 *
 * The optional modules (`MODULES=`, `edition.ts`) are imported behind their
 * `__MODULE_<NAME>__` define: a literal `false` there makes the branch dead
 * code, and the bundle carries neither the registration nor the views it
 * pulls in. Dynamic imports, awaited at the top level, so the graph is
 * complete before anything that imports this file goes on -- the same
 * order a static import would give.
 */
import './common-actions.js';
import './account-settings.js';
import './preferences.js';
import './chat-actions.js';
import './contacts.js';
import './quiet-actions.js';
import './chat-keys.js';
import './notifications-sheet.js';
import './delivery-sheet.js';
import './media-browser.js';
import './contacts-first.js';
import './sso-signin.js';
import './rooms.js';

if (__MODULE_LOCK__) await import('./app-lock.js');
if (__MODULE_BACKUP__) await import('./backup-sheet.js');
if (__MODULE_TRANSPORTS__) await import('./transports-sheet.js');
if (__MODULE_CALLS__) await import('./calls.js');
if (__MODULE_THREADS__) await import('./threads.js');
if (__MODULE_SECRET__) await import('./secret-chat-actions.js');
